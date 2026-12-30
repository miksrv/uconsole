import React, { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { EmojiPicker } from '../../components/EmojiPicker'
import { Icon } from '../../components/Icon'
import { PrintButton } from '../../components/PrintButton'
import { Qr } from '../../components/Qr'
import { Badge, Button, Dialog, Empty, ErrorLine, Field, useConfirm, useToast } from '../../components/ui'
import { api, type MeshChannel, type MeshConversation, type MeshMessage, type MeshStatus } from '../../lib/api'
import { copyText } from '../../lib/clipboard'
import { messageTime, timeAgo } from '../../lib/format'
import { useHub } from '../../lib/hub'
import { usePoll } from '../../lib/usePoll'
import { CHANNEL_LINK, type LinkedChannel, parseChannelLink } from './channelLink'
import { DeliveryPopover } from './Delivery'
import { isObvious, matchSenders, mentionAt, MentionList, mentionOptionId, mentionText, type Sender } from './Mentions'
import { PRECISIONS, precisionText } from './PrecisionHelp'
import { openChat } from './openChat'
import { useMedia } from '../../lib/useMedia'
import { failText, hopsText } from './util'

const TEXT_MAX_BYTES = 200
/** messages a page: the first load and each older page while scrolling up */
const PAGE = 50
/** A click on a quote loads earlier messages up to the quoted one: this many a request, and no more than this many in all. */
const JUMP_PAGE = 500
const JUMP_MAX = 2000
/** how long the message a quote led to stays marked, seconds (the `quote-flash` animation in styles.css) */
const FLASH_TIME = 1.6
const encoder = new TextEncoder()

interface Delivery {
    text: string
    className: string
    /** what the state means, for the tooltip */
    title: string
}

/** A node answers within about a minute; after that "sent" means nobody confirmed. */
const ACK_WAIT = 90

/**
 * How far something we sent got. In a channel nobody confirms a message by name: the most the radio
 * learns is that another node repeated it ("on the mesh"). A direct message is confirmed by its receiver.
 */
const deliveryOf = (conversation: string, status: string | null | undefined, time: number): Delivery => {
    const broadcast = conversation.startsWith('ch:')
    switch (status) {
        case 'pending':
            return {
                text: 'sending…',
                className: '',
                title: 'Waiting for the radio.'
            }
        case 'sent':
            return Date.now() / 1000 - time < ACK_WAIT
                ? {
                      text: 'sent, waiting…',
                      className: '',
                      title: 'On the air. Waiting to hear another node repeat it.'
                  }
                : {
                      text: 'sent, not confirmed',
                      className: 'warn-text',
                      title: 'It went on the air, but no confirmation came back.'
                  }
        case 'relayed':
            return {
                text: 'on the mesh, not confirmed',
                className: '',
                title: 'Another node repeated it. The receiver has not confirmed yet.'
            }
        case 'delivered':
            return broadcast
                ? {
                      text: '✓ on the mesh',
                      className: 'ok',
                      title: 'Another node repeated it, so it reached the mesh. A channel has no per-reader confirmation.'
                  }
                : {
                      text: '✓✓ delivered',
                      className: 'ok',
                      title: 'The receiver confirmed it.'
                  }
        case 'failed: MAX_RETRANSMIT':
            return broadcast
                ? {
                      text: '✕ no node repeated it',
                      className: 'error',
                      title: 'Sent three times, and no other node was heard repeating it: probably nobody received it.'
                  }
                : {
                      text: '✕ not delivered',
                      className: 'error',
                      title: 'Sent three times with no confirmation from the receiver.'
                  }
        default:
            return {
                text: `✕ ${failText(status)}`,
                className: 'error',
                title: 'The radio refused or dropped it.'
            }
    }
}

const statusLabel = (message: MeshMessage): Delivery | null =>
    message.direction === 'out' ? deliveryOf(message.conversation, message.status, message.time) : null

/**
 * One of ours can be sent again when it failed, or when nobody confirmed it in time: no node repeated it,
 * or (direct message) the receiver did not answer. It then moves to the end of the chat.
 */
const canResend = (m: MeshMessage): boolean =>
    m.direction === 'out' &&
    (Boolean(m.status?.startsWith('failed')) ||
        ((m.status === 'sent' || (m.status === 'relayed' && !m.conversation.startsWith('ch:'))) && Date.now() / 1000 - m.time >= ACK_WAIT))

const LINK = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g

/** The node's channels and a way to add one, for the channel links in messages. */
const ChannelLinks = createContext<{
    channels: MeshChannel[]
    connected: boolean
    add: (channel: LinkedChannel) => void
} | null>(null)

/**
 * A link in a message. A Meshtastic channel link opens the new channel window filled in from it (name, key);
 * any other link opens in a new tab. The text can still be selected and copied.
 */
const ChatLink: React.FC<{ url: string }> = ({ url }) => {
    const links = useContext(ChannelLinks)
    const toast = useToast()
    const parsed = useMemo(() => (CHANNEL_LINK.test(url) ? parseChannelLink(url) : null), [url])
    const open = (e: React.MouseEvent) => {
        if (!links || !parsed) {
            return
        }
        e.preventDefault()
        const missing = parsed.channels.find((ch) => !links.channels.some((c) => c.rawName === ch.name && c.psk === ch.psk))
        if (!missing) {
            toast(`Channel ${parsed.channels.map((c) => c.name || 'unnamed').join(', ')} is already on this node.`)
        } else if (!links.connected) {
            toast('The node is not connected: the channel cannot be added now.', 'error')
        } else if (links.channels.length >= 8) {
            toast('All 8 channels are in use: delete one first.', 'error')
        } else {
            links.add(missing)
        }
    }
    return (
        <a
            href={url}
            target='_blank'
            rel='noopener noreferrer'
            title={parsed ? 'Meshtastic channel: click to add it to this node' : undefined}
            onClick={open}
        >
            {url}
        </a>
    )
}

/** Message text with its links made clickable. */
const Linked: React.FC<{ text: string }> = ({ text }) => (
    <>
        {text.split(LINK).map((part, index) =>
            index % 2 ? (
                <ChatLink
                    key={index}
                    url={part}
                />
            ) : (
                part
            )
        )}
    </>
)

const KEY_LABEL: Record<MeshChannel['key'], string> = {
    default: 'public key',
    none: 'not encrypted',
    custom: 'private key'
}

// Channels: create, share --------------------------------------------------------------------------

const keyOf = (psk: string): string => (psk === '' ? 'none' : psk === 'AQ==' ? 'default' : 'custom')

export const ChannelDialog: React.FC<{
    channel?: MeshChannel
    /** a new channel filled in from a channel link */
    initial?: LinkedChannel
    onClose: () => void
    onSaved: (index: number) => void
}> = ({ channel, initial, onClose, onSaved }) => {
    const toast = useToast()
    const [name, setName] = useState(channel?.rawName ?? initial?.name ?? '')
    const [key, setKey] = useState<string>(channel ? 'keep' : initial ? keyOf(initial.psk) : 'random')
    const [custom, setCustom] = useState(initial && keyOf(initial.psk) === 'custom' ? initial.psk : '')
    const [precision, setPrecision] = useState(channel?.precision ?? 0)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string>()
    const tooLong = encoder.encode(name).length > 11

    const save = async (event: React.FormEvent) => {
        event.preventDefault()
        setBusy(true)
        setError(undefined)
        try {
            const saved = await api.mesh.setChannel({
                name: name.trim(),
                key: key === 'custom' ? custom.trim() : key,
                index: channel?.index,
                uplink: channel?.uplink ?? initial?.uplink,
                downlink: channel?.downlink ?? initial?.downlink,
                precision
            })
            toast(
                (channel ? 'Channel saved.' : `Channel ${name.trim()} created.`) +
                    (saved.cleared.length ? ` The position is no longer sent on ${saved.cleared.join(', ')}.` : '')
            )
            onSaved(saved.index)
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog
            title={channel ? `Channel ${channel.name}` : 'New channel'}
            icon='mesh'
            color='green'
            onClose={onClose}
        >
            <form onSubmit={save}>
                <div className='modal-body stack'>
                    {initial && (
                        <div className='dim small'>From a channel link: the name and key are filled in. Check them and create the channel.</div>
                    )}
                    <Field
                        label='Name'
                        hint={
                            channel?.primary
                                ? 'Empty: the channel goes by the name of the modem preset.'
                                : 'Up to 11 characters. Nodes need the same name and the same key to talk.'
                        }
                    >
                        <input
                            autoFocus
                            value={name}
                            aria-invalid={tooLong}
                            onChange={(e) => setName(e.target.value)}
                        />
                    </Field>
                    <Field
                        label='Key'
                        hint={
                            key === 'random'
                                ? 'A new 256-bit key. Share the channel by its QR code or link.'
                                : key === 'default'
                                  ? 'The key every Meshtastic node knows: anyone can read the channel.'
                                  : key === 'none'
                                    ? 'Sent in the clear.'
                                    : undefined
                        }
                    >
                        <select
                            value={key}
                            onChange={(e) => setKey(e.target.value)}
                        >
                            {channel && <option value='keep'>Keep the current key ({KEY_LABEL[channel.key]})</option>}
                            <option value='random'>New private key</option>
                            <option value='default'>Public key (default)</option>
                            <option value='none'>No encryption</option>
                            <option value='custom'>Enter a key</option>
                        </select>
                    </Field>
                    {key === 'custom' && (
                        <Field
                            label='Key, base64'
                            hint='16 or 32 bytes, or 1 byte for a simple key (some links carry one).'
                        >
                            <input
                                className='mono'
                                value={custom}
                                onChange={(e) => setCustom(e.target.value)}
                            />
                        </Field>
                    )}
                    <Field
                        label='Position'
                        hint={
                            precision
                                ? 'This node sends its position on one channel only: saving turns it off on the other channels.'
                                : 'This node sends no position here. Positions of other nodes are received either way.'
                        }
                    >
                        <select
                            value={precision}
                            onChange={(e) => setPrecision(Number(e.target.value))}
                        >
                            <option value={0}>Not sent</option>
                            {[...new Set([...PRECISIONS, precision])]
                                .filter((bits) => bits > 0)
                                .sort((a, b) => a - b)
                                .map((bits) => (
                                    <option
                                        key={bits}
                                        value={bits}
                                    >
                                        {bits >= 32 ? 'Exact (32 bits)' : `${bits} bits: ${precisionText(bits)}`}
                                    </option>
                                ))}
                        </select>
                    </Field>
                    <ErrorLine error={error} />
                </div>
                <div className='modal-foot'>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        type='submit'
                        variant='primary'
                        busy={busy}
                        disabled={tooLong || (!channel && !name.trim()) || (key === 'custom' && !custom.trim())}
                    >
                        {channel ? 'Save' : 'Create'}
                    </Button>
                </div>
            </form>
        </Dialog>
    )
}

/**
 * Deleting a channel, the same from its chat and from the settings: it asks first and tells how it went.
 * Answers true when the channel is gone.
 */
export const useDeleteChannel = () => {
    const toast = useToast()
    const confirm = useConfirm()
    return async (channel: MeshChannel): Promise<boolean> => {
        const yes = await confirm({
            title: `Delete the channel ${channel.name}?`,
            message: 'The node forgets the channel and its key and stops receiving it. Its messages stay in Chats as a read-only history.',
            confirm: 'Delete channel',
            danger: true,
            icon: 'delete'
        })
        if (!yes) {
            return false
        }
        try {
            await api.mesh.deleteChannel(channel.index)
            toast(`Channel ${channel.name} deleted.`)
            return true
        } catch (e) {
            toast((e as Error).message, 'error')
            return false
        }
    }
}

export const ShareDialog: React.FC<{
    title: string
    url: string
    note: string
    /** The channel shared, by its index: it can be printed. Without it (the whole node) there is no Print button. */
    channel?: { index: number; name: string }
    onClose: () => void
}> = ({ title, url, note, channel, onClose }) => {
    const toast = useToast()
    return (
        <Dialog
            title={title}
            icon='qr'
            color='blue'
            onClose={onClose}
        >
            <div className='modal-body stack center'>
                <Qr
                    text={url}
                    label={title}
                    size={220}
                />
                <div className='dim small'>{note}</div>
                <div className='row wide'>
                    <input
                        className='mono grow'
                        readOnly
                        value={url}
                        aria-label='Channel link'
                        onFocus={(e) => e.target.select()}
                    />
                    <Button
                        icon='copy'
                        onClick={async () => toast((await copyText(url)) ? 'Link copied.' : 'Could not copy.', undefined)}
                    >
                        Copy
                    </Button>
                    {channel && (
                        <PrintButton
                            what={`cards/channel/${channel.index}`}
                            title={`Channel ${channel.name}`}
                        >
                            Print
                        </PrintButton>
                    )}
                </div>
            </div>
        </Dialog>
    )
}

// One chat ----------------------------------------------------------------------------------------

/**
 * One message. Memoized, and every handler it gets is the same function for every message and every
 * drawing of the chat (they take the message or its id): a chat holds up to 500 of these, and only the
 * ones that changed are drawn again.
 */
const Bubble = React.memo<{
    message: MeshMessage
    canAnswer: boolean
    /** The wait for a confirmation is over. Not read here: its change draws the bubble again, with the new status. */
    late: boolean
    /** a click on a quote led here: marked for a moment */
    flash: boolean
    onReply: (message: MeshMessage) => void
    /** show the message a quote is of (by its id) */
    onQuote: (id: number) => void
    onReact: (id: number, emoji: string) => void
    /** send a failed message or reaction (by its id) once more */
    onResend: (id: number) => void
    onNode: (id: string) => void
}>(({ message: m, canAnswer, flash, onReply, onQuote, onReact, onResend, onNode }) => {
    const status = statusLabel(m)
    const [details, setDetails] = useState(false)
    const statusButton = useRef<HTMLButtonElement>(null)
    /** the React button while its emoji are open */
    const [reactAt, setReactAt] = useState<HTMLElement>()
    // the same emoji from several people is one chip with a count
    const reactions = useMemo(() => {
        const groups = new Map<string, { names: string[]; mine: boolean; state?: Delivery; failed?: number }>()
        for (const r of m.reactions ?? []) {
            const group = groups.get(r.emoji) ?? { names: [], mine: false }
            group.names.push(r.name)
            group.mine ||= r.mine
            if (r.mine) {
                group.state = deliveryOf(m.conversation, r.status, m.time)
                group.failed = r.status?.startsWith('failed') ? r.id : undefined
            }
            groups.set(r.emoji, group)
        }
        return [...groups.entries()]
    }, [m.reactions, m.conversation, m.time])
    const answerable = canAnswer && m.packetId !== null
    const react = (emoji: string) => {
        const mine = reactions.find(([char, group]) => char === emoji && group.mine)?.[1]
        // one's own reaction goes on the air once more only if it failed
        if (mine?.failed) onResend(mine.failed)
        else if (!mine) onReact(m.id, emoji)
    }

    return (
        <div
            className={`bubble-row ${m.direction}`}
            data-id={m.id}
        >
            <div className={`bubble ${m.direction}${status?.className === 'error' ? ' failed' : ''}${m.mention ? ' mention' : ''}${flash ? ' flash' : ''}`}>
                {m.direction === 'in' && (
                    <span className='bubble-head'>
                        <button
                            type='button'
                            className='bubble-from plain-btn'
                            title='About this node'
                            onClick={() => m.from && onNode(m.from)}
                        >
                            {m.fromName}
                            {m.fromShort && m.fromShort !== m.fromName && <span className='dim'> · {m.fromShort}</span>}
                        </button>
                        {m.mention && (
                            <span
                                className='mention-tag'
                                title={m.replyToMe ? 'A reply to your message' : 'Mentions this node by name'}
                            >
                                <Icon
                                    name='mention'
                                    size={11}
                                />
                                {m.replyToMe ? 'reply to you' : 'you'}
                            </span>
                        )}
                    </span>
                )}
                {m.reply && (
                    // not a <button>: WebKit centres what is in one, and the text left its line on the left
                    <div
                        className='bubble-quote'
                        role='button'
                        tabIndex={0}
                        title='Show this message'
                        aria-label={`Show the message this one answers: ${m.reply.from}, ${m.reply.text}`}
                        onClick={() => m.reply && onQuote(m.reply.id)}
                        onKeyDown={(e) => {
                            if (m.reply && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault()
                                onQuote(m.reply.id)
                            }
                        }}
                    >
                        <strong>{m.reply.from}</strong>
                        <span className='ellipsis'>{m.reply.text}</span>
                    </div>
                )}
                <div className='bubble-text'>
                    <Linked text={m.text} />
                </div>
                <div className='bubble-meta'>
                    {messageTime(m.time)}
                    {m.direction === 'in' && m.viaMqtt && ' · MQTT'}
                    {m.direction === 'in' && m.hops !== null && ` · ${hopsText(m.hops)}`}
                    {m.direction === 'in' && m.snr !== null && !m.viaMqtt && ` · SNR ${m.snr}`}
                    {status && (
                        <>
                            {' · '}
                            <button
                                ref={statusButton}
                                type='button'
                                className={`plain-btn delivery-btn ${status.className}`}
                                title={`${status.title} Click for details.`}
                                aria-expanded={details}
                                onClick={() => setDetails(!details)}
                            >
                                {status.text}
                            </button>
                        </>
                    )}
                    {details && statusButton.current && (
                        <DeliveryPopover
                            id={m.id}
                            status={m.status}
                            anchor={statusButton.current}
                            onClose={() => setDetails(false)}
                            onNode={onNode}
                        />
                    )}
                    {canResend(m) && (
                        <button
                            type='button'
                            className='plain-btn retry'
                            title='Send again: the message moves to the end of the chat'
                            aria-label='Send this message again'
                            onClick={() => onResend(m.id)}
                        >
                            <Icon
                                name='refresh'
                                size={13}
                            />
                        </button>
                    )}
                </div>
            </div>
            {answerable && (
                <div className='bubble-actions'>
                    <Button
                        variant='ghost'
                        size='sm'
                        title='Reply'
                        aria-label='Reply'
                        onClick={() => onReply(m)}
                    >
                        <Icon
                            name='reply'
                            size={14}
                        />
                    </Button>
                    <Button
                        variant='ghost'
                        size='sm'
                        title='React'
                        aria-label='React'
                        aria-expanded={Boolean(reactAt)}
                        onClick={(e) => setReactAt(reactAt ? undefined : e.currentTarget)}
                    >
                        <Icon
                            name='smile'
                            size={14}
                        />
                    </Button>
                    {reactAt && (
                        <EmojiPicker
                            anchor={reactAt}
                            label='React'
                            short
                            onPick={react}
                            onClose={() => setReactAt(undefined)}
                        />
                    )}
                </div>
            )}
            {reactions.length > 0 && (
                <div className='reactions'>
                    {reactions.map(([emoji, group]) => (
                        <button
                            key={emoji}
                            type='button'
                            className={`reaction${group.mine ? ' mine' : ''}${group.state?.className === 'error' ? ' failed' : ''}`}
                            title={`${group.names.join(', ')}${group.state ? `. Yours: ${group.state.text}. ${group.state.title}` : ''}${group.failed ? ' Click to send it again.' : ''}`}
                            disabled={!group.failed && (!answerable || group.mine)}
                            onClick={() => (group.failed ? onResend(group.failed) : onReact(m.id, emoji))}
                        >
                            {emoji}
                            {group.names.length > 1 && <span>{group.names.length}</span>}
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
})
Bubble.displayName = 'Bubble'

/** What was typed and not sent, by chat: it is there again when the chat is opened again. */
const drafts = new Map<string, string>()

/**
 * The line a message is written in. The text being typed lives here, not in the chat above it: a key
 * pressed redraws this form only, not every message of the chat.
 */
const Composer = React.memo<{
    id: string
    title: string
    replyTo?: MeshMessage
    /** a channel: "@" offers the nodes that wrote in it */
    mentions: boolean
    inputRef: React.RefObject<HTMLInputElement | null>
    onCancelReply: () => void
    /** The hub took the message. `replaces`: the unconfirmed message with the same text it was sent in place of. */
    onSent: (replaces?: number) => Promise<void>
}>(({ id, title, replyTo, mentions, inputRef, onCancelReply, onSent }) => {
    const [text, setText] = useState(drafts.get(id) ?? '')
    useEffect(() => void drafts.set(id, text), [id, text])
    /** the Emoji button while its picker is open */
    const [emojiAt, setEmojiAt] = useState<HTMLElement>()
    const [sending, setSending] = useState(false)
    const [error, setError] = useState<string>()
    const bytes = encoder.encode(text).length
    // "@" and what follows it at the caret: the list of nodes to name (pages/mesh/Mentions.tsx)
    const [mention, setMention] = useState<{ start: number; query: string } | null>(null)
    const asked = useRef(0)
    const answered = useRef(0)
    /** undefined until the first answer */
    const [senders, setSenders] = useState<Sender[]>()
    /** the row the arrows or the mouse chose, by its node: a new answer may change the order */
    const [chosen, setChosen] = useState<string>()
    /** the "@" whose list Escape closed: it stays closed for that one */
    const dismissed = useRef<number | null>(null)
    const offered = useMemo(() => (mention ? matchSenders(senders ?? [], mention.query) : []), [mention, senders])
    // the chosen row, else the first when its name starts with what is typed; -1: none, Enter sends the message
    const chosenAt = offered.findIndex((s) => s.id === chosen)
    const active = chosenAt < 0 && mention && offered.length > 0 && isObvious(offered[0], mention.query) ? 0 : chosenAt
    const mentionOpen = mention !== null
    const listId = `mentions-${useId()}`

    // asked with the chat, so the list is there at the first "@", and each time it opens: who wrote last changes
    useEffect(() => {
        if (!mentions) {
            return
        }
        const nr = ++asked.current
        void api.mesh
            .senders(id)
            .then((list) => {
                // an answer that came after a newer one is old news; one still awaited is not thrown away
                if (nr > answered.current) {
                    answered.current = nr
                    setSenders(list)
                }
            })
            // no answer: the line works without the list
            .catch(() => setSenders((was) => was ?? []))
    }, [mentions, mentionOpen, id])

    useEffect(() => setChosen(undefined), [mention?.query, mention?.start])

    const lookForMention = (value: string, caret: number | null) => {
        let next = mentions && caret !== null ? mentionAt(value, caret) : null
        if (next && next.start === dismissed.current) {
            next = null
        } else {
            dismissed.current = null
        }
        setMention((was) => (was?.start === next?.start && was?.query === next?.query ? was : next))
    }

    const pickMention = (sender: Sender) => {
        const input = inputRef.current
        if (!mention) {
            return
        }
        const end = mention.start + 1 + mention.query.length
        const word = mentionText(sender) + (text[end] === ' ' ? '' : ' ')
        const caret = mention.start + word.length + (text[end] === ' ' ? 1 : 0)
        setText(text.slice(0, mention.start) + word + text.slice(end))
        setMention(null)
        requestAnimationFrame(() => {
            input?.focus()
            input?.setSelectionRange(caret, caret)
        })
    }

    const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        // a composed character (IME) ends with Enter too; Shift+Tab goes back as everywhere
        if (!mention || event.nativeEvent.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) {
            return
        }
        if (event.key === 'Escape') {
            event.preventDefault()
            dismissed.current = mention.start
            setMention(null)
        } else if (offered.length === 0) {
            // the names are still on their way: a half-typed one must not go on the air
            if (event.key === 'Enter' && !senders) {
                event.preventDefault()
            }
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            const next = event.key === 'ArrowDown' ? active + 1 : active <= 0 ? offered.length - 1 : active - 1
            setChosen(offered[next % offered.length].id)
        } else if (event.key === 'Tab' || (event.key === 'Enter' && active >= 0)) {
            // Enter names the node, it does not send the message
            event.preventDefault()
            pickMention(offered[Math.max(active, 0)])
        }
    }

    const send = async (event: React.FormEvent) => {
        event.preventDefault()
        if (!text.trim() || bytes > TEXT_MAX_BYTES) {
            return
        }
        setMention(null)
        dismissed.current = null
        setSending(true)
        setError(undefined)
        try {
            const sent = await api.mesh.send(id, text.trim(), replyTo?.id)
            // what was typed while it was being sent stays
            setText((now) => (now === text ? '' : now))
            await onSent(sent.replaces)
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setSending(false)
        }
    }

    const insertEmoji = (emoji: string) => {
        const input = inputRef.current
        const at = input?.selectionStart ?? text.length
        setText(text.slice(0, at) + emoji + text.slice(input?.selectionEnd ?? at))
        requestAnimationFrame(() => {
            input?.focus()
            input?.setSelectionRange(at + emoji.length, at + emoji.length)
        })
    }

    return (
        <form
            className='composer'
            onSubmit={send}
        >
            {mention && offered.length > 0 && (
                <MentionList
                    id={listId}
                    senders={offered}
                    active={active}
                    onActive={(index) => setChosen(offered[index].id)}
                    onPick={pickMention}
                />
            )}
            <ErrorLine error={error} />
            {replyTo && (
                <div className='reply-bar'>
                    <Icon
                        name='reply'
                        size={14}
                    />
                    <span className='ellipsis grow'>
                        <strong>{replyTo.direction === 'out' ? 'You' : (replyTo.fromShort ?? replyTo.fromName)}</strong> {replyTo.text}
                    </span>
                    <Button
                        variant='ghost'
                        className='close-btn'
                        aria-label='Cancel the reply'
                        onClick={onCancelReply}
                    >
                        <Icon
                            name='close'
                            size={14}
                        />
                    </Button>
                </div>
            )}
            <div className='row'>
                <Button
                    title='Emoji'
                    aria-label='Emoji'
                    aria-expanded={Boolean(emojiAt)}
                    onClick={(e) => setEmojiAt(emojiAt ? undefined : e.currentTarget)}
                >
                    <Icon name='smile' />
                </Button>
                {emojiAt && (
                    <EmojiPicker
                        anchor={emojiAt}
                        label='Emoji'
                        onPick={insertEmoji}
                        onClose={() => setEmojiAt(undefined)}
                    />
                )}
                <input
                    ref={inputRef}
                    className='grow'
                    placeholder={`Message ${title}`}
                    aria-label='Message'
                    aria-invalid={bytes > TEXT_MAX_BYTES}
                    value={text}
                    role={mentions ? 'combobox' : undefined}
                    aria-autocomplete={mentions ? 'list' : undefined}
                    aria-expanded={mentions ? Boolean(mention && offered.length) : undefined}
                    aria-controls={mention && offered.length ? listId : undefined}
                    aria-activedescendant={mention && active >= 0 ? mentionOptionId(listId, active) : undefined}
                    onChange={(e) => {
                        setText(e.target.value)
                        lookForMention(e.target.value, e.target.selectionStart)
                    }}
                    // the caret moved by a click or an arrow
                    onSelect={(e) => lookForMention(e.currentTarget.value, e.currentTarget.selectionStart)}
                    onKeyDown={onKeyDown}
                    onBlur={() => setMention(null)}
                />
                <span
                    className={`counter ${bytes > TEXT_MAX_BYTES ? 'error' : 'dim'}`}
                    title='Bytes left in one Meshtastic message'
                >
                    {TEXT_MAX_BYTES - bytes}
                </span>
                <Button
                    type='submit'
                    variant='primary'
                    icon='send'
                    busy={sending}
                    disabled={!text.trim() || bytes > TEXT_MAX_BYTES}
                >
                    Send
                </Button>
            </div>
        </form>
    )
})
Composer.displayName = 'Composer'

const Thread: React.FC<{
    conversation: MeshConversation
    channel?: MeshChannel
    onBack: () => void
    onNode: (id: string) => void
    onChanged: () => void
    onGone: () => void
}> = ({ conversation, channel, onBack, onNode, onChanged, onGone }) => {
    const id = conversation.id
    const toast = useToast()
    const confirm = useConfirm()
    const deleteChannel = useDeleteChannel()
    // The hub's polls also draw the thread again every few seconds (the bubbles themselves only when they
    // changed): that is what turns "sent, waiting…" into "not confirmed" in time, see `late`.
    const hub = useHub()
    // The newest messages are polled; the window is big enough at the start to hold every unread one,
    // so the "new messages" line is in it. Older pages load while scrolling up and stay.
    const limit = useRef(Math.min(500, Math.max(PAGE, conversation.unread + 20)))
    const poll = usePoll(() => api.mesh.messages(id, undefined, limit.current), 3000)
    const [store, setStore] = useState<Map<number, MeshMessage>>(() => new Map())
    const [older, setOlder] = useState<'more' | 'loading' | 'done'>('more')
    const [ready, setReady] = useState(false)
    // the "new messages" line sits above this message; it fades once everything under it was seen
    const [divider, setDivider] = useState<number | null>(null)
    const [dividerFading, setDividerFading] = useState(false)
    // the newest message that was on the screen: everything up to it is read
    const [seenUpTo, setSeenUpTo] = useState(0)
    const seenRef = useRef(0)
    const sentRead = useRef(0)
    const [atBottom, setAtBottom] = useState(true)
    const atBottomRef = useRef(true)
    const lastIdRef = useRef(0)
    const anchor = useRef<{ height: number; top: number } | null>(null)
    const initialScroll = useRef(true)
    const [muted, setMuted] = useState(conversation.muted)
    const [replyTo, setReplyTo] = useState<MeshMessage>()
    // the message a click on a quote led to, marked for a moment
    const [flash, setFlash] = useState<number | null>(null)
    /** the quoted message to show once the earlier messages loaded for it are drawn */
    const jump = useRef<number | null>(null)
    const flashRef = useRef<number | null>(null)
    /** the quoted message asked for while an older page was loading: looked for once that page is here */
    const wanted = useRef<number | null>(null)
    /** the chat is still open */
    const live = useRef(true)
    useEffect(() => {
        live.current = true
        return () => {
            live.current = false
        }
    }, [])
    const [dialog, setDialog] = useState<'share' | 'edit'>()
    const listRef = useRef<HTMLDivElement>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    const list = useMemo(() => [...store.values()].sort((a, b) => a.id - b.id), [store])
    const writable = conversation.kind !== 'archive'
    const unseen = list.filter((m) => m.direction === 'in' && m.id > seenUpTo).length

    useEffect(() => setMuted(conversation.muted), [conversation.muted])

    // a polled page replaces what the store holds from its first message on (a message sent again
    // moved away from there); older pages stay as they are
    useEffect(() => {
        const page = poll.data
        if (!page) {
            return
        }
        const whole = page.length < limit.current
        const from = whole || !page.length ? -Infinity : page[0].id
        // more came while the tab was hidden than a page holds: what is between is not known, so the list starts over
        const gap = ready && !whole && list.length > 0 && page[0].id > list[list.length - 1].id
        if (gap) {
            setOlder('more')
        }
        setStore((previous) => {
            const next = new Map(gap ? [] : previous)
            for (const key of previous.keys()) {
                if (key >= from) {
                    next.delete(key)
                }
            }
            for (const m of page) {
                // a message that did not change stays the same object: its bubble is not drawn again
                const old = previous.get(m.id)
                next.set(m.id, old && JSON.stringify(old) === JSON.stringify(m) ? old : m)
            }
            return next
        })
        if (!ready) {
            const first = page.find((m) => m.direction === 'in' && !m.read)
            const seen = first ? (page[page.indexOf(first) - 1]?.id ?? first.id - 1) : (page.at(-1)?.id ?? 0)
            seenRef.current = sentRead.current = seen
            setSeenUpTo(seen)
            setDivider(first?.id ?? null)
            if (whole) {
                setOlder('done')
            }
            setReady(true)
        }
    }, [poll.data]) // eslint-disable-line react-hooks/exhaustive-deps

    const drop = useCallback(
        (messageId: number) =>
            setStore((previous) => {
                const next = new Map(previous)
                next.delete(messageId)
                return next
            }),
        []
    )

    // what is on the screen counts as read: the lowest message whose top is in view
    const checkSeen = useCallback(() => {
        const el = listRef.current
        if (!el || document.visibilityState !== 'visible') {
            return
        }
        const bottom = el.getBoundingClientRect().bottom
        const rows = el.querySelectorAll<HTMLElement>('[data-id]')
        for (let i = rows.length - 1; i >= 0; i--) {
            if (rows[i].getBoundingClientRect().top < bottom - 12) {
                const seen = Number(rows[i].dataset.id)
                if (seen > seenRef.current) {
                    seenRef.current = seen
                    setSeenUpTo(seen)
                }
                return
            }
        }
    }, [])

    const loadingOlder = useRef(false)
    const loadOlder = async () => {
        const first = list[0]
        if (older !== 'more' || !first || loadingOlder.current) {
            return
        }
        loadingOlder.current = true
        setOlder('loading')
        const page = await api.mesh.messages(id, first.id, PAGE).catch(() => null)
        loadingOlder.current = false
        if (!page) {
            setOlder('more')
            return
        }
        const el = listRef.current
        anchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null
        setStore((previous) => {
            const next = new Map(previous)
            for (const m of page) {
                next.set(m.id, m)
            }
            return next
        })
        setOlder(page.length < PAGE ? 'done' : 'more')
    }

    // A click on a quote shows the quoted message in the middle of the view and marks it for a moment.
    // False when the chat does not hold it (yet).
    const showMessage = useCallback((messageId: number, smooth: boolean) => {
        const el = listRef.current
        const bubble = el?.querySelector<HTMLElement>(`[data-id="${messageId}"] > .bubble`)
        if (!el || !bubble) {
            return false
        }
        const box = bubble.getBoundingClientRect()
        const view = el.getBoundingClientRect()
        const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        el.scrollTo({ top: el.scrollTop + box.top - view.top - Math.max(12, (el.clientHeight - box.height) / 2), behavior: smooth && !still ? 'smooth' : 'auto' })
        flashRef.current = messageId
        setFlash(messageId)
        return true
    }, [])

    useEffect(() => {
        if (flash === null) {
            return
        }
        const timer = window.setTimeout(() => {
            flashRef.current = null
            setFlash(null)
        }, FLASH_TIME * 1000)
        return () => window.clearTimeout(timer)
    }, [flash])

    // The quoted message may be earlier than what is loaded: then the pages up to it are loaded first.
    const firstId = useRef(0)
    firstId.current = list[0]?.id ?? 0
    const olderRef = useRef(older)
    olderRef.current = older
    const toQuoted = useCallback(
        async (messageId: number) => {
            wanted.current = null
            if (showMessage(messageId, true)) {
                return
            }
            if (loadingOlder.current) {
                wanted.current = messageId
                return
            }
            const gone = () => toast('That message is no longer in this chat.')
            if (olderRef.current === 'done' || !firstId.current || messageId > firstId.current) {
                // everything is loaded, or it would be among the loaded ones: it was deleted or sent again
                gone()
                return
            }
            loadingOlder.current = true
            setOlder('loading')
            const got: MeshMessage[] = []
            let before = firstId.current
            let end = false
            let failed = false
            while (!end && before > messageId && got.length < JUMP_MAX) {
                const page = await api.mesh.messages(id, before, JUMP_PAGE).catch(() => null)
                if (!live.current) {
                    return
                }
                if (!page) {
                    failed = true
                    break
                }
                got.unshift(...page)
                end = page.length < JUMP_PAGE
                before = page[0]?.id ?? before
            }
            loadingOlder.current = false
            const found = got.some((m) => m.id === messageId)
            if (failed) {
                toast('The earlier messages did not load.', 'error')
            } else if (!found) {
                if (end || before <= messageId) {
                    gone()
                } else {
                    toast('That message is too far back: scroll up to it.')
                }
            }
            // what was loaded stays, as pages loaded by scrolling do: the view keeps its place, or goes to the message
            const el = listRef.current
            anchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : null
            jump.current = found ? messageId : null
            setStore((previous) => {
                const next = new Map(previous)
                for (const m of got) {
                    if (!next.has(m.id)) {
                        next.set(m.id, m)
                    }
                }
                return next
            })
            setOlder(end ? 'done' : 'more')
        },
        [id, showMessage, toast]
    )

    useEffect(() => {
        if (older !== 'loading' && wanted.current !== null) {
            void toQuoted(wanted.current)
        }
    }, [older, toQuoted])

    // the user scrolls by hand: the view is no longer held at the quoted message
    const letGo = () => {
        flashRef.current = null
    }

    const onScroll = () => {
        const el = listRef.current
        if (!el) {
            return
        }
        const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        atBottomRef.current = openChat.atBottom = bottom
        setAtBottom(bottom)
        if (el.scrollTop < 400) {
            void loadOlder()
        }
        checkSeen()
    }

    // where the view goes when the list changes: an older page keeps the view where it was, the first
    // load shows the "new messages" line at the top (or the end), the end stays in view while it was
    useLayoutEffect(() => {
        const el = listRef.current
        if (!el || !ready) {
            return
        }
        const last = list.at(-1)
        if (anchor.current) {
            el.scrollTop = anchor.current.top + (el.scrollHeight - anchor.current.height)
            anchor.current = null
            // also when a page loaded by scrolling came while the view was on its way to a quoted message
            const quoted = jump.current ?? flashRef.current
            if (quoted !== null) {
                showMessage(quoted, false)
                jump.current = null
            }
        } else if (initialScroll.current) {
            initialScroll.current = false
            const line = el.querySelector<HTMLElement>('.unread-line')
            el.scrollTop = line ? line.offsetTop - 12 : el.scrollHeight
        } else if (atBottomRef.current || (last && last.id > lastIdRef.current && last.direction === 'out')) {
            el.scrollTop = el.scrollHeight
        }
        lastIdRef.current = last?.id ?? 0
        const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        // new messages that came while away from the end, or while the tab was hidden, get the line;
        // one that arrives in view of a reader at the end does not
        const firstUnseen = list.find((m) => m.direction === 'in' && m.id > seenRef.current)
        if (firstUnseen && divider === null && (away.current || !atBottomRef.current)) {
            setDivider(firstUnseen.id)
            setDividerFading(false)
        }
        if (document.visibilityState === 'visible') {
            away.current = false
        }
        atBottomRef.current = openChat.atBottom = bottom
        setAtBottom(bottom)
        checkSeen()
        // a short chat does not fill the view: nothing to scroll, so load the next page now
        if (el.scrollHeight <= el.clientHeight + 400 && older === 'more') {
            void loadOlder()
        }
    }, [list, ready]) // eslint-disable-line react-hooks/exhaustive-deps

    // the chat on the screen, for the chime
    useEffect(() => {
        openChat.id = id
        return () => {
            openChat.id = null
        }
    }, [id])

    // a tab that comes back sees what is on the screen; while hidden, what arrives is not seen
    const away = useRef(false)
    useEffect(() => {
        const onVisible = () => {
            if (document.visibilityState === 'hidden') {
                away.current = true
            } else {
                checkSeen()
            }
        }
        document.addEventListener('visibilitychange', onVisible)
        window.addEventListener('focus', onVisible)
        return () => {
            document.removeEventListener('visibilitychange', onVisible)
            window.removeEventListener('focus', onVisible)
        }
    }, [checkSeen])

    // tell the hub what was read, up to the message last seen
    useEffect(() => {
        if (seenUpTo <= sentRead.current || !list.some((m) => m.direction === 'in' && !m.read && m.id <= seenUpTo)) {
            return
        }
        sentRead.current = seenUpTo
        void api.mesh
            .read(id, seenUpTo)
            .then(() => {
                hub.refreshMesh()
                onChanged()
            })
            .catch(() => {
                sentRead.current = 0
            })
    }, [seenUpTo, list]) // eslint-disable-line react-hooks/exhaustive-deps

    // the line goes once everything under it was seen
    const lastIn = list.reduce((top, m) => (m.direction === 'in' && m.id > top ? m.id : top), 0)
    useEffect(() => {
        if (divider === null || seenUpTo < lastIn) {
            setDividerFading(false)
            return
        }
        const fade = window.setTimeout(() => setDividerFading(true), 2000)
        const gone = window.setTimeout(() => {
            setDivider(null)
            setDividerFading(false)
        }, 2400)
        return () => {
            window.clearTimeout(fade)
            window.clearTimeout(gone)
        }
    }, [divider, seenUpTo, lastIn])

    const toEnd = () => {
        const el = listRef.current
        el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    }

    const toggleMute = async () => {
        const next = !muted
        setMuted(next)
        try {
            await api.mesh.mute(id, next)
            toast(next ? `${conversation.title} muted: no sound or badge, except replies to you and your name.` : `${conversation.title}: sound on.`)
            hub.refreshMesh()
            onChanged()
        } catch (e) {
            setMuted(!next)
            toast((e as Error).message, 'error')
        }
    }

    // The handlers of the composer and of the bubbles keep their identity (both are memoized).
    const refresh = poll.refresh
    const sent = useCallback(
        async (replaces?: number) => {
            if (replaces) {
                drop(replaces)
                toast('The same text got no confirmation: it is sent again and moved to the end.')
            }
            setReplyTo(undefined)
            atBottomRef.current = true
            await refresh()
            onChanged()
        },
        [drop, toast, refresh, onChanged]
    )

    const cancelReply = useCallback(() => setReplyTo(undefined), [])

    const reply = useCallback((message: MeshMessage) => {
        setReplyTo(message)
        inputRef.current?.focus()
    }, [])

    const resend = useCallback(
        async (messageId: number) => {
            try {
                await api.mesh.resend(messageId)
                drop(messageId)
                await refresh()
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        },
        [drop, toast, refresh]
    )

    const react = useCallback(
        async (messageId: number, emoji: string) => {
            try {
                await api.mesh.react(id, messageId, emoji)
                await refresh()
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        },
        [id, toast, refresh]
    )

    const forget = async () => {
        const isChannel = conversation.kind === 'channel'
        const yes = await confirm({
            title: isChannel ? `Clear ${conversation.title}?` : `Delete the chat with ${conversation.title}?`,
            message: 'The messages are removed from this uConsole. Nothing is sent to the mesh, other nodes keep their copies.',
            confirm: isChannel ? 'Clear' : 'Delete',
            danger: true,
            icon: 'delete'
        })
        if (!yes) {
            return
        }
        try {
            await api.mesh.forget(id)
            onGone()
        } catch (e) {
            // the chat is still there: stay in it
            toast((e as Error).message, 'error')
        }
    }

    const removeChannel = async () => {
        if (channel && (await deleteChannel(channel))) {
            onGone()
        }
    }

    const sub =
        conversation.kind === 'channel'
            ? `channel ${channel?.index ?? ''} · ${channel ? KEY_LABEL[channel.key] : ''}`
            : conversation.kind === 'dm'
              ? 'direct message'
              : 'deleted channel, read only'

    return (
        <section className='thread'>
            <header className='thread-head'>
                <Button
                    variant='ghost'
                    className='close-btn thread-back'
                    aria-label='Back to chats'
                    onClick={onBack}
                >
                    <Icon name='back' />
                </Button>
                <strong className='ellipsis'>
                    {conversation.kind === 'channel' ? '# ' : ''}
                    {conversation.title}
                </strong>
                <span className='dim small ellipsis grow'>{sub}</span>
                <span className='thread-tools'>
                    {conversation.kind !== 'archive' && (
                        <Button
                            size='sm'
                            icon={muted ? 'bellOff' : 'bell'}
                            aria-pressed={muted}
                            title={muted ? 'Muted: no sound or badge, except replies to you and your name. Click to unmute.' : 'Mute this chat'}
                            aria-label={muted ? 'Unmute this chat' : 'Mute this chat'}
                            onClick={toggleMute}
                        />
                    )}
                    {channel && (
                        <>
                            <Button
                                size='sm'
                                icon='qr'
                                onClick={() => setDialog('share')}
                            >
                                Share
                            </Button>
                            <Button
                                size='sm'
                                onClick={() => setDialog('edit')}
                            >
                                Edit
                            </Button>
                        </>
                    )}
                    {conversation.kind === 'dm' && (
                        <Button
                            size='sm'
                            icon='about'
                            onClick={() => onNode(id.slice(3))}
                        >
                            Node
                        </Button>
                    )}
                    {channel && !channel.primary && (
                        <Button
                            size='sm'
                            icon='delete'
                            title='Delete the channel'
                            aria-label='Delete the channel'
                            onClick={removeChannel}
                        />
                    )}
                    {(!channel || channel.primary) && list.length > 0 && (
                        <Button
                            size='sm'
                            icon='delete'
                            title={channel ? 'Clear the history' : 'Delete the chat'}
                            aria-label={channel ? 'Clear the history' : 'Delete the chat'}
                            onClick={forget}
                        />
                    )}
                </span>
            </header>
            <div className='thread-view'>
                <div
                    className='thread-body'
                    ref={listRef}
                    onScroll={onScroll}
                    onWheel={letGo}
                    onTouchStart={letGo}
                    onPointerDown={letGo}
                >
                    {list.length === 0 && <Empty>{ready ? 'No messages yet.' : poll.error ? poll.error.message : 'Loading…'}</Empty>}
                    {older === 'loading' && <div className='thread-more dim small'>Loading earlier messages…</div>}
                    {older === 'done' && list.length >= PAGE && <div className='thread-more dim small'>The start of the chat</div>}
                    {list.map((m) => (
                        <React.Fragment key={m.id}>
                            {m.id === divider && (
                                <div
                                    className={`unread-line${dividerFading ? ' fading' : ''}`}
                                    role='separator'
                                >
                                    <span>New messages</span>
                                </div>
                            )}
                            <Bubble
                                message={m}
                                canAnswer={writable}
                                late={m.direction === 'out' && Date.now() / 1000 - m.time >= ACK_WAIT}
                                flash={m.id === flash}
                                onReply={reply}
                                onQuote={toQuoted}
                                onReact={react}
                                onResend={resend}
                                onNode={onNode}
                            />
                        </React.Fragment>
                    ))}
                </div>
                {!atBottom && (
                    <Button
                        className='thread-down'
                        title='To the newest message'
                        aria-label={unseen ? `${unseen} new messages: to the newest` : 'To the newest message'}
                        onClick={toEnd}
                    >
                        <Icon name='down' />
                        {unseen > 0 && (
                            <Badge
                                count
                                tone='green'
                            >
                                {unseen}
                            </Badge>
                        )}
                    </Button>
                )}
            </div>
            {writable && (
                <Composer
                    id={id}
                    title={conversation.title}
                    replyTo={replyTo}
                    mentions={conversation.kind === 'channel'}
                    inputRef={inputRef}
                    onCancelReply={cancelReply}
                    onSent={sent}
                />
            )}
            {dialog === 'share' && channel && (
                <ShareDialog
                    title={`Share ${channel.name}`}
                    url={channel.url}
                    channel={channel}
                    note='Scan it with the Meshtastic app on another node: it adds this channel with its key.'
                    onClose={() => setDialog(undefined)}
                />
            )}
            {dialog === 'edit' && channel && (
                <ChannelDialog
                    channel={channel}
                    onClose={() => setDialog(undefined)}
                    onSaved={() => {
                        setDialog(undefined)
                        onChanged()
                    }}
                />
            )}
        </section>
    )
}

// The tab -----------------------------------------------------------------------------------------

export const Chats: React.FC<{
    status?: MeshStatus
    /** A chat asked for from elsewhere (a node's "Message" button). */
    target?: { id: string; title: string }
    onNode: (id: string) => void
}> = ({ status, target, onNode }) => {
    const conversations = usePoll(api.mesh.conversations, 5000)
    // The chat on the screen is the one in the address (`#/mesh/chats/!a1b2c3d4`, `ch:0`, `old:<name>`), and
    // picking a chat writes it there. So a link to a chat always changes the address and opens it, also the
    // chat that was open a moment ago ("Message" in a node window). No chat in the address: the first one.
    const selected = target?.id
    const pick = useCallback((id?: string) => {
        const name = id?.startsWith('dm:') ? id.slice(3) : id
        window.location.hash = name ? `#/mesh/chats/${name.replace(/[/?#%]/g, encodeURIComponent)}` : '#/mesh/chats'
    }, [])
    // on a phone the list and the thread are shown one at a time
    const [threadOpen, setThreadOpen] = useState(Boolean(target))
    const narrow = useMedia('(max-width: 900px)')
    const refreshList = conversations.refresh
    const changed = useCallback(() => void refreshList(), [refreshList])
    const [creating, setCreating] = useState(false)
    const [fromLink, setFromLink] = useState<LinkedChannel>()
    const channelLinks = useMemo(
        () => ({
            channels: status?.channels ?? [],
            connected: Boolean(status?.connected),
            add: setFromLink
        }),
        [status?.channels, status?.connected]
    )

    useEffect(() => {
        if (selected) {
            setThreadOpen(true)
        }
    }, [selected])

    const list = useMemo(() => {
        const known = conversations.data ?? []
        // a direct chat that has no messages yet
        if (target?.id.startsWith('dm:') && !known.some((c) => c.id === target.id)) {
            return [
                ...known,
                {
                    id: target.id,
                    title: target.title,
                    kind: 'dm',
                    unread: 0,
                    mentions: 0,
                    firstUnread: null,
                    muted: false,
                    lastTime: null,
                    last: null
                } satisfies MeshConversation
            ]
        }
        return known
    }, [conversations.data, target])
    const current = list.find((c) => c.id === selected) ?? list[0]
    const channelOf = (c: MeshConversation) => (c.kind === 'channel' ? status?.channels.find((ch) => `ch:${ch.index}` === c.id) : undefined)
    const freeSlots = 8 - (status?.channels.length ?? 8)

    return (
        <div className={`card pad0 fill-card chat${threadOpen ? ' thread-open' : ''}`}>
            <nav className='list'>
                {list.map((c, i) => (
                    <React.Fragment key={c.id}>
                        {(i === 0 || list[i - 1].kind !== c.kind) && (
                            <div className='list-label'>
                                <span>{c.kind === 'channel' ? 'Channels' : c.kind === 'dm' ? 'Direct messages' : 'Deleted channels'}</span>
                                {c.kind === 'channel' && (
                                    <Button
                                        size='sm'
                                        icon='add'
                                        disabled={freeSlots <= 0 || !status?.connected}
                                        title={freeSlots > 0 ? 'Create a channel' : 'All 8 channels are in use'}
                                        onClick={() => setCreating(true)}
                                    >
                                        New
                                    </Button>
                                )}
                            </div>
                        )}
                        <button
                            type='button'
                            className={c.id === current?.id ? 'active' : ''}
                            onClick={() => {
                                pick(c.id)
                                setThreadOpen(true)
                            }}
                        >
                            <span className='row between'>
                                <span className='title ellipsis'>
                                    {c.kind === 'channel' ? '# ' : ''}
                                    {c.title}
                                    {c.muted && (
                                        <span
                                            className='chat-muted'
                                            title='Muted'
                                        >
                                            <Icon
                                                name='bellOff'
                                                size={12}
                                            />
                                        </span>
                                    )}
                                </span>
                                {c.unread > 0 ? (
                                    <span className='chat-marks'>
                                        {c.mentions > 0 && (
                                            <Badge
                                                count
                                                tone='blue'
                                                title={`${c.mentions} ${c.mentions === 1 ? 'reply or mention' : 'replies or mentions'} for you`}
                                            >
                                                @
                                            </Badge>
                                        )}
                                        <Badge
                                            count
                                            tone={c.muted ? 'gray' : 'green'}
                                            title={`${c.unread} unread${c.muted ? ', muted' : ''}`}
                                        >
                                            {c.unread}
                                        </Badge>
                                    </span>
                                ) : (
                                    <span className='dim small nowrap'>{c.lastTime ? timeAgo(c.lastTime) : ''}</span>
                                )}
                            </span>
                            <span className='desc ellipsis'>
                                {c.last
                                    ? `${c.last.direction === 'out' ? 'You' : (c.last.fromShort ?? c.last.fromName)}: ${c.last.text}`
                                    : 'no messages yet'}
                            </span>
                        </button>
                    </React.Fragment>
                ))}
                {list.length === 0 && (
                    <Empty>{conversations.data ? 'No chats yet.' : conversations.error ? conversations.error.message : 'Loading…'}</Empty>
                )}
                <div className='list-note dim small'>
                    <Badge
                        tone='gray'
                        plain
                    >
                        tip
                    </Badge>{' '}
                    A direct message starts from a node: Nodes, then Message.
                </div>
            </nav>
            {/* a thread that is not on the screen is not mounted: it has no height, so it would load every page and count as read */}
            {narrow && !threadOpen ? null : current ? (
                <ChannelLinks.Provider value={channelLinks}>
                    <Thread
                        key={current.id}
                        conversation={current}
                        channel={channelOf(current)}
                        onBack={() => setThreadOpen(false)}
                        onNode={onNode}
                        onChanged={changed}
                        onGone={() => {
                            pick(undefined)
                            setThreadOpen(false)
                            changed()
                        }}
                    />
                </ChannelLinks.Provider>
            ) : (
                <Empty pane>{conversations.data ? 'Pick a chat.' : conversations.error ? conversations.error.message : 'Loading…'}</Empty>
            )}
            {fromLink && (
                <ChannelDialog
                    initial={fromLink}
                    onClose={() => setFromLink(undefined)}
                    onSaved={(index) => {
                        setFromLink(undefined)
                        pick(`ch:${index}`)
                        changed()
                    }}
                />
            )}
            {creating && (
                <ChannelDialog
                    onClose={() => setCreating(false)}
                    onSaved={(index) => {
                        setCreating(false)
                        pick(`ch:${index}`)
                        changed()
                    }}
                />
            )}
        </div>
    )
}
