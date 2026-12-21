/**
 * What the hub knows about how far a message of ours got, opened by a click on its status in the chat.
 *
 * A channel message has no confirmation from its readers: the radio learns only that another node repeated
 * it (the firmware tells the first repeat, so at most one repeater is known). A reply or a reaction proves
 * that its author got it; the node a reply answers may also simply have been heard since. A direct
 * message is confirmed by its receiver, and the confirmation tells how it came back.
 */
import React, { useEffect, useState } from 'react'

import { Popover } from '../../components/Popover'
import { ErrorLine, KeyValue, Skeleton } from '../../components/ui'
import { api, type MeshDelivery, type MeshNodeRef } from '../../lib/api'
import { formatDuration, messageTime, timeAgo } from '../../lib/format'
import { NodeButton } from './NodeButton'
import { failText, formatSnr, hopsText } from './util'

/** "2.1 s", "45 s", "3 min", "2 h 5 min" after sending: a repeat comes within a second or two, so tenths count there */
const after = (from: number, to: number): string => {
    const s = Math.max(0, to - from)
    return s < 10 ? `${s.toFixed(1)} s` : formatDuration(s, 120)
}

const NodeLink: React.FC<{ node: MeshNodeRef; onNode: (id: string) => void }> = ({ node, onNode }) => (
    <NodeButton
        id={node.id}
        label={node.name}
        onNode={onNode}
    />
)

const Body: React.FC<{ d: MeshDelivery; onNode: (id: string) => void }> = ({ d, onNode }) => {
    const repeated = d.relay
    const noDetails = !d.relay && !d.ack && (d.status === 'delivered' || d.status === 'relayed')
    const t = d.target
    return (
        <>
            <KeyValue name='Sent'>{messageTime(d.time)}</KeyValue>
            {d.status?.startsWith('failed') && <KeyValue name='Failed'>{failText(d.status)}</KeyValue>}
            {repeated && (
                <KeyValue name='Repeated'>
                    {after(d.time, repeated.time)} after sending
                    {repeated.node ? (
                        <>
                            {' by '}
                            <NodeLink
                                node={repeated.node}
                                onNode={onNode}
                            />
                        </>
                    ) : repeated.byte !== null ? (
                        <span className='dim'> by a node whose number ends in {repeated.byte.toString(16).padStart(2, '0')}</span>
                    ) : (
                        <span className='dim'>, the radio does not say by whom</span>
                    )}
                </KeyValue>
            )}
            {d.ack && t && (
                <KeyValue name='Confirmed'>
                    by{' '}
                    <NodeLink
                        node={t}
                        onNode={onNode}
                    />{' '}
                    {after(d.time, d.ack.time)} after sending
                    <span className='dim'>
                        {' · '}
                        {hopsText(d.ack.hops)} back
                        {d.ack.snr !== null && ` · SNR ${formatSnr(d.ack.snr)}`}
                        {d.ack.via && d.ack.hops ? (
                            <>
                                {' · via '}
                                <NodeLink
                                    node={d.ack.via}
                                    onNode={onNode}
                                />
                            </>
                        ) : null}
                    </span>
                </KeyValue>
            )}
            {d.answers.length > 0 && (
                <KeyValue name='Answered'>
                    {d.answers.map((a, i) => (
                        <span key={i}>
                            {i > 0 && ', '}
                            {a.node ? (
                                <NodeLink
                                    node={a.node}
                                    onNode={onNode}
                                />
                            ) : (
                                'someone'
                            )}{' '}
                            {a.reaction ? a.text : <span className='dim'>(reply)</span>}
                        </span>
                    ))}
                </KeyValue>
            )}
            {t && !(d.ack && t.why === 'receiver') && (
                <KeyValue name={t.why === 'receiver' ? 'Receiver' : 'Replied to'}>
                    <NodeLink
                        node={t}
                        onNode={onNode}
                    />
                    {': '}
                    {t.answered ? (
                        <span className='ok'>answered it, so got it</span>
                    ) : t.heardSince > 0 && t.firstHeardAfter ? (
                        <>
                            heard since ({t.heardSince} {t.heardSince === 1 ? 'packet' : 'packets'}, first {after(d.time, t.firstHeardAfter)} after)
                        </>
                    ) : (
                        <span className='dim'>not heard since you sent it</span>
                    )}
                    <div className='dim small'>
                        {t.viaMqtt ? 'heard over MQTT' : hopsText(t.hops)}
                        {t.directTime ? ` · heard directly ${timeAgo(t.directTime)}` : ''}
                        {t.lastHeard ? ` · last heard ${timeAgo(t.lastHeard)}` : ''}
                    </div>
                </KeyValue>
            )}
            {noDetails && <p className='dim small'>Sent before the hub kept delivery details.</p>}
            {d.broadcast && !noDetails && (
                <p className='dim small'>
                    A channel has no confirmation from its readers: a repeat shows it reached the mesh, an answer shows who got it.
                </p>
            )}
        </>
    )
}

export const DeliveryPopover: React.FC<{
    id: number
    status: string | null
    anchor: HTMLElement
    onClose: () => void
    onNode: (id: string) => void
}> = ({ id, status, anchor, onClose, onNode }) => {
    const [d, setD] = useState<MeshDelivery>()
    const [error, setError] = useState<string>()
    // asked when opened and again when the status changes (a confirmation came while it is open)
    useEffect(() => {
        let live = true
        api.mesh
            .delivery(id)
            .then((answer) => live && setD(answer))
            .catch((e: Error) => live && setError(e.message))
        return () => {
            live = false
        }
    }, [id, status])
    return (
        <Popover
            anchor={anchor}
            className='info-pop'
            label='Delivery'
            onClose={onClose}
        >
            <h4>Delivery</h4>
            {d ? (
                <Body
                    d={d}
                    onNode={(node) => {
                        onClose()
                        onNode(node)
                    }}
                />
            ) : error ? (
                <ErrorLine error={error} />
            ) : (
                <div className='info-pop-wait'>
                    {[0, 1, 2, 3].map((i) => (
                        <Skeleton
                            key={i}
                            block
                            width='100%'
                        />
                    ))}
                </div>
            )}
        </Popover>
    )
}
