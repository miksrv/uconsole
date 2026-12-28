import React, { type ButtonHTMLAttributes, createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import type { Tone } from '../lib/format'
import { useDismiss } from '../lib/useDismiss'
import { Icon, type IconName, Tile, type TileColor } from './Icon'
import { Popover } from './Popover'

/*
 * The shared vocabulary of the UI. Every page composes these instead of repeating the markup,
 * so a change here changes every screen at once.
 */

/** `start`: the green button that turns on something with a cost (the Receiver takes the SDR dongle); it sits where Stop is while it runs. */
type Variant = 'primary' | 'danger' | 'ghost' | 'start'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: Variant
    size?: 'sm'
    /**
     * An action in progress: the button is disabled and shows a turning spinner. It takes the place of the
     * icon (`icon`, or an Icon that is the whole content); a button of text only gets it before the text.
     */
    busy?: boolean
    /** Render as a link that looks like a button; `external` opens a new tab. */
    href?: string
    external?: boolean
    icon?: IconName
}

export const Button = ({ variant, size, busy, href, external, icon, className, type = 'button', children, ...rest }: ButtonProps) => {
    // a button named only by `aria-label` (an icon) gets the same words as its tooltip
    const title = rest.title ?? rest['aria-label']
    // an Icon passed as the whole content is the button's icon too: the spinner takes its size
    const iconOnly = !icon && React.isValidElement<{ size?: number }>(children) && children.type === Icon
    // only an icon: a square as high as the buttons with words, never stretched (`.btn.icon-only`)
    const square = iconOnly || (icon !== undefined && React.Children.toArray(children).length === 0)
    const classes = ['btn', variant, size, square ? 'icon-only' : '', busy ? 'busy' : '', className].filter(Boolean).join(' ')
    const spinner = (
        <Icon
            name='loading'
            size={iconOnly ? (children.props.size ?? 16) : 14}
            className='spin'
        />
    )
    const content = busy ? (
        <>
            {spinner}
            {!iconOnly && children}
        </>
    ) : (
        <>
            {icon && (
                <Icon
                    name={icon}
                    size={14}
                />
            )}
            {children}
        </>
    )
    if (href) {
        return (
            <a
                href={href}
                className={classes}
                title={title}
                aria-label={rest['aria-label']}
                {...(external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
            >
                {content}
            </a>
        )
    }
    return (
        <button
            type={type}
            className={classes}
            {...rest}
            title={title}
            disabled={rest.disabled || busy}
        >
            {content}
        </button>
    )
}

export const PageHead = ({ title, sub, children }: { title: string; sub?: ReactNode; children?: ReactNode }) => (
    <div className='page-head'>
        <div>
            <h1>{title}</h1>
            {sub && <div className='sub'>{sub}</div>}
        </div>
        {children && <div className='toolbar'>{children}</div>}
    </div>
)

interface CardProps {
    title?: ReactNode
    icon?: IconName
    color?: TileColor
    /** Right side of the head: a state, a switch, buttons. */
    aside?: ReactNode
    foot?: ReactNode
    /** Body padding; off for rows and tables that draw their own. */
    pad?: boolean
    className?: string
    children?: ReactNode
}

/** A card with a head (tile, title, something on the right), a body and an optional foot. */
export const Card = ({ title, icon, color, aside, foot, pad = true, className, children }: CardProps) => (
    <section className={`card pad0${className ? ` ${className}` : ''}`}>
        {(title || aside) && (
            <div className='card-head'>
                <span className='row'>
                    {icon && (
                        <Tile
                            icon={icon}
                            color={color}
                            small
                        />
                    )}
                    {title}
                </span>
                {aside && <span className='card-aside'>{aside}</span>}
            </div>
        )}
        {pad ? <div className='card-body'>{children}</div> : children}
        {foot && <div className='card-foot'>{foot}</div>}
    </section>
)

interface DialogProps {
    title: ReactNode
    icon?: IconName
    color?: TileColor
    /** Right side of the head, before the close button. */
    aside?: ReactNode
    foot?: ReactNode
    wide?: boolean
    /** extra class on the <dialog> (a size of its own: `xwide`) */
    className?: string
    onClose: () => void
    children?: ReactNode
}

/** A window over the page (native <dialog>). Escape, the close button or a click outside closes it. */
export const Dialog = ({ title, icon, color, aside, foot, wide, className, onClose, children }: DialogProps) => {
    const dialog = useRef<HTMLDialogElement>(null)
    // where the press began: a text selection dragged out of a field ends on the backdrop and must not close
    const pressed = useRef<EventTarget | null>(null)
    useEffect(() => {
        if (dialog.current && !dialog.current.open) {
            dialog.current.showModal()
        }
    }, [])
    return (
        <dialog
            ref={dialog}
            className={`modal${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`}
            onCancel={(e) => {
                e.preventDefault()
                onClose()
            }}
            onMouseDown={(e) => {
                pressed.current = e.target
            }}
            // the dialog has no padding: a click that lands on it is a click on the backdrop
            onClick={(e) => e.target === dialog.current && pressed.current === dialog.current && onClose()}
        >
            <div className='modal-head'>
                {icon && (
                    <Tile
                        icon={icon}
                        color={color}
                    />
                )}
                <h2 className='modal-title grow'>{title}</h2>
                {aside}
                <Button
                    variant='ghost'
                    className='close-btn'
                    aria-label='Close'
                    onClick={onClose}
                >
                    <Icon name='close' />
                </Button>
            </div>
            {children}
            {foot && <div className='modal-foot'>{foot}</div>}
        </dialog>
    )
}

/**
 * A value on its way: a pulsing bar where it will be, as wide as it will roughly be. Draw what is known
 * ahead (labels, the order of fields, the layout) at once and put a Skeleton only in place of the value,
 * so nothing jumps when the data comes. `block`: a whole area (a chart, a field).
 */
export const Skeleton = ({ width = '8ch', height, block }: { width?: string; height?: string; block?: boolean }) => (
    <span
        className={`skeleton${block ? ' block' : ''}`}
        style={{ width, height }}
        aria-hidden
    />
)

/** The value when there is one, else its Skeleton. */
export const orSkeleton = (value: ReactNode | undefined, width?: string): ReactNode => (value === undefined ? <Skeleton width={width} /> : value)

/** Table rows on their way: `rows` rows, a Skeleton of the given width in each cell. */
export const SkeletonRows = ({ rows = 3, widths }: { rows?: number; widths: string[] }) => (
    <>
        {Array.from({ length: rows }, (_, row) => (
            <tr
                key={row}
                aria-hidden
            >
                {widths.map((width, cell) => (
                    <td key={cell}>
                        <Skeleton width={width} />
                    </td>
                ))}
            </tr>
        ))}
    </>
)

export const Stat = ({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) => (
    <div className='stat'>
        <div className='label'>{label}</div>
        <div className='value'>{value}</div>
        {sub && <div className='dim small'>{sub}</div>}
    </div>
)

export const Meter = ({ value, tone = 'green', label }: { value: number; tone?: Tone | 'ink'; label?: string }) => (
    <div
        className={`meter-bar ${tone}`}
        role='meter'
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value)}
        aria-label={label}
    >
        <div
            className='meter-fill'
            style={{ width: `${Math.max(0, Math.min(100, value))}%` }}
        />
    </div>
)

/** Segmented control: one active value out of a few. */
interface TabsProps<T extends string> {
    /** `title`: the name of a tab that shows only an icon (its tooltip and what a screen reader says) */
    items: ReadonlyArray<{ value: T; label: ReactNode; disabled?: boolean; title?: string }>
    value: T
    onChange: (value: T) => void
    label?: string
    /** On a phone, a menu instead of the row: the current tab's name and a chevron, the others in a list under it (the tabs of a page head). */
    phoneMenu?: boolean
}

export const Tabs = <T extends string>({ items, value, onChange, label, phoneMenu }: TabsProps<T>) => {
    const row = (
        <div
            className={`tabs${phoneMenu ? ' desktop-only' : ''}`}
            role='tablist'
            aria-label={label}
        >
            {items.map((item) => (
                <button
                    key={item.value}
                    type='button'
                    role='tab'
                    aria-selected={value === item.value}
                    title={item.title}
                    aria-label={item.title}
                    className={value === item.value ? 'active' : ''}
                    disabled={item.disabled}
                    onClick={() => onChange(item.value)}
                >
                    {item.label}
                </button>
            ))}
        </div>
    )
    if (!phoneMenu) return row
    return (
        <>
            {row}
            <TabMenu
                items={items}
                value={value}
                onChange={onChange}
                label={label}
            />
        </>
    )
}

/** The phone's form of the tabs: the current one as plain text with a chevron; a tap lists them all, a pick goes there. */
export const TabMenu = <T extends string>({ items, value, onChange, label }: Omit<TabsProps<T>, 'phoneMenu'>) => {
    const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
    const current = items.find((item) => item.value === value)
    return (
        <>
            <button
                type='button'
                className='tab-menu mobile-only'
                aria-haspopup='menu'
                aria-expanded={!!anchor}
                aria-label={label ? `${label}: sections` : 'Sections'}
                onClick={(e) => setAnchor(anchor ? null : e.currentTarget)}
            >
                <span className='ellipsis'>{current?.label ?? label}</span>
                <Icon
                    name='dropdown'
                    size={16}
                />
            </button>
            {anchor && (
                <Popover
                    anchor={anchor}
                    label={label ?? 'Sections'}
                    className='menu-pop'
                    align='end'
                    onClose={() => setAnchor(null)}
                >
                    {items.map((item) => (
                        <button
                            key={item.value}
                            type='button'
                            className={item.value === value ? 'active' : ''}
                            aria-current={item.value === value || undefined}
                            disabled={item.disabled}
                            onClick={() => {
                                setAnchor(null)
                                if (item.value !== value) onChange(item.value)
                            }}
                        >
                            <span className='grow'>{item.label}</span>
                            {item.value === value && (
                                <Icon
                                    name='check'
                                    size={14}
                                />
                            )}
                        </button>
                    ))}
                </Popover>
            )}
        </>
    )
}

/** An on / off switch with its state in words next to it. */
export const Switch = ({
    on,
    onChange,
    busy,
    disabled,
    label,
    bare
}: {
    on: boolean
    onChange: (on: boolean) => void
    busy?: boolean
    disabled?: boolean
    label: string
    /** no On / Off word: the text next to it already names the state ("Alerts only") */
    bare?: boolean
}) => (
    <button
        type='button'
        role='switch'
        aria-checked={on}
        aria-label={label}
        className={`switch${on ? ' on' : ''}${busy ? ' busy' : ''}`}
        disabled={disabled || busy}
        onClick={() => onChange(!on)}
    >
        <span className='switch-track'>
            <span className='switch-thumb' />
        </span>
        {!bare && <span className='switch-text'>{busy ? '…' : on ? 'On' : 'Off'}</span>}
    </button>
)

export type BadgeTone = 'green' | 'amber' | 'red' | 'blue' | 'gray' | 'purple' | 'teal'

/** A pill; `plain` drops the dot (a tag, not a state); `count` is a number of things (unread, heard now). */
export const Badge = ({
    tone = 'gray',
    plain,
    count,
    pulse,
    title,
    children
}: {
    tone?: BadgeTone
    plain?: boolean
    count?: boolean
    pulse?: boolean
    title?: string
    children: ReactNode
}) => (
    <span
        className={`badge${count ? ' count' : ''} ${tone}${plain ? ' plain' : ''}${pulse ? ' pulse' : ''}`}
        title={title}
    >
        {children}
    </span>
)

/**
 * Nothing to show: a box for a part of a page; `pane`, in the middle of a whole pane (a list, a log,
 * a map with nothing on it; the pane is a flex column); `inline`, one dim line inside a card.
 */
export const Empty = ({ children, inline, pane }: { children: ReactNode; inline?: boolean; pane?: boolean }) =>
    pane ? (
        <div className='intro'>
            <div className='empty'>{children}</div>
        </div>
    ) : (
        <div className={inline ? 'dim small' : 'empty'}>{children}</div>
    )

/** Still loading: the same words in the same place as the empty state that may follow. */
export const Loading = ({ inline, pane, children = 'Loading…' }: { inline?: boolean; pane?: boolean; children?: ReactNode }) => (
    <Empty
        inline={inline}
        pane={pane}
    >
        {children}
    </Empty>
)

/**
 * A message about the page itself. Two looks:
 * - a card (default): on pages with a margin, between the head and the content;
 * - `bar`: a strip the whole width of a full-screen page (`page fill edge`), under its head bar and over the
 *   map or list, no margin, no rounded corners.
 * `action` (a button) sits on the right, centred on the title and text.
 */
export const Notice = ({
    tone = 'info',
    title,
    children,
    action,
    bar,
    onClose
}: {
    tone?: 'info' | 'warn' | 'error' | 'ok'
    title?: ReactNode
    children?: ReactNode
    action?: ReactNode
    bar?: boolean
    onClose?: () => void
}) => (
    <div
        className={`notice ${tone}${bar ? ' bar' : ''}`}
        role={tone === 'error' ? 'alert' : 'status'}
    >
        <Icon
            name={tone === 'info' || tone === 'ok' ? 'about' : tone === 'warn' ? 'warning' : 'alert'}
            size={15}
        />
        <div className='grow'>
            {title && <strong>{title}</strong>}
            {children && <div>{children}</div>}
        </div>
        {action && <div className='notice-side'>{action}</div>}
        {onClose && (
            <Button
                variant='ghost'
                className='close-btn'
                aria-label='Dismiss'
                onClick={onClose}
            >
                <Icon name='close' />
            </Button>
        )}
    </div>
)

export const ErrorLine = ({ error }: { error?: string | null }) => (error ? <div className='error small'>{error}</div> : null)

/** A label over a control; the hint is one short line. */
export const Field = ({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) => (
    <label className={`field${className ? ` ${className}` : ''}`}>
        <span className='field-label'>{label}</span>
        {children}
        {hint && <span className='dim small'>{hint}</span>}
    </label>
)

/**
 * One setting as a line: what it is (and a hint) on the left, its control on the right.
 * `label` makes the whole line the control's label (inputs, selects, switches); leave it off for
 * lines whose control is an action button. `changed` marks a value that is not saved yet.
 */
export const SettingRow = ({
    name,
    hint,
    label,
    changed,
    wide,
    children
}: {
    name: ReactNode
    hint?: ReactNode
    label?: boolean
    changed?: boolean
    /** A long value (a key, a list): the control gets a line of its own under the text. */
    wide?: boolean
    children?: ReactNode
}) => {
    const Tag = label ? 'label' : 'div'
    return (
        <Tag className={`setting-row${changed ? ' changed' : ''}${wide ? ' wide' : ''}`}>
            <span className='setting-text'>
                <span className='setting-name'>
                    {name}
                    {changed && <span className='setting-mark'>not saved</span>}
                </span>
                {hint && <span className='dim small'>{hint}</span>}
            </span>
            {children !== undefined && <span className='setting-control'>{children}</span>}
        </Tag>
    )
}

/** Settings lines under one small heading. */
export const SettingGroup = ({ title, children }: { title?: ReactNode; children: ReactNode }) => (
    <div className='setting-group'>
        {title && <h2>{title}</h2>}
        {children}
    </div>
)

/** An input with its unit written at the right end of the field. */
export const WithUnit = ({ unit, children }: { unit?: ReactNode; children: ReactNode }) =>
    unit ? (
        <span className='input-unit'>
            {children}
            <span className='unit'>{unit}</span>
        </span>
    ) : (
        <>{children}</>
    )

/**
 * A filter that picks several of a few things (types to show): looks like a `select.filter`, opens a
 * list of checkboxes with a count next to each. Closes on a click outside or Esc.
 */
export const CheckMenu = <T extends string>({
    label,
    items,
    value,
    onChange
}: {
    label: string
    /** `color`: a dot before the label (the colour the thing has elsewhere, e.g. on the map) */
    items: { value: T; label: string; count?: number; color?: string }[]
    value: T[]
    onChange: (next: T[]) => void
}) => {
    const [open, setOpen] = useState(false)
    const box = useRef<HTMLDivElement>(null)
    useDismiss(open, () => [box.current], () => setOpen(false))
    const all = value.length === items.length
    const shown = all ? 'All' : value.length === 0 ? 'None' : value.length === 1 ? (items.find((i) => i.value === value[0])?.label ?? '1') : `${value.length} of ${items.length}`
    const toggle = (v: T, on: boolean) => onChange(items.map((i) => i.value).filter((i) => (i === v ? on : value.includes(i))))
    return (
        <div
            className='check-menu'
            ref={box}
        >
            <button
                type='button'
                className='check-menu-btn'
                aria-haspopup='true'
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                {label}: {shown}
            </button>
            {open && (
                <div
                    className='check-menu-list'
                    role='group'
                    aria-label={label}
                >
                    {items.map((i) => (
                        <label
                            key={i.value}
                            className='check'
                        >
                            <input
                                type='checkbox'
                                checked={value.includes(i.value)}
                                onChange={(e) => toggle(i.value, e.target.checked)}
                            />
                            {i.color && (
                                <i
                                    className='dot'
                                    style={{ background: i.color }}
                                />
                            )}
                            <span className='grow'>{i.label}</span>
                            {i.count !== undefined && <span className='dim'>{i.count.toLocaleString()}</span>}
                        </label>
                    ))}
                    <div className='check-menu-foot'>
                        <button
                            type='button'
                            className='link'
                            onClick={() => onChange(all ? [] : items.map((i) => i.value))}
                        >
                            {all ? 'None' : 'All'}
                        </button>
                    </div>
                </div>
            )}
        </div>
    )
}

export const KeyValue = ({ name, children }: { name: string; children: ReactNode }) => (
    <div className='kv'>
        <span>{name}</span>
        <span>{children}</span>
    </div>
)

// Toasts and confirmations: one provider at the top, hooks anywhere ------------------------------

interface ConfirmOptions {
    title: string
    message: ReactNode
    confirm: string
    danger?: boolean
    icon?: IconName
}

type NoticeTone = 'ok' | 'error' | 'info'

/** A notification: a line of text that slides in at the corner of any page and goes away by itself. */
interface NoticeOptions {
    text: ReactNode
    /** Who or what it is about, in bold above the text. */
    title?: ReactNode
    tone?: NoticeTone
    icon?: IconName
    /** One thing to do about it; the notification closes when it is used. */
    action?: { label: string; href?: string; onClick?: () => void }
    /** Notifications with the same key replace each other (the latest message of a chat, not a pile). */
    key?: string
    /** Stays until closed: for what must not be missed. */
    sticky?: boolean
    /** Called when it leaves, however (closed, used, timed out, pushed out): the siren of an alert stops. */
    onClose?: () => void
}

interface Notice extends NoticeOptions {
    id: number
}

interface Feedback {
    notify: (options: NoticeOptions) => void
    toast: (text: string, tone?: 'ok' | 'error') => void
    confirm: (options: ConfirmOptions) => Promise<boolean>
}

const FeedbackContext = createContext<Feedback>({ notify: () => undefined, toast: () => undefined, confirm: async () => false })

const MAX_NOTICES = 4
const NOTICE_MS: Record<NoticeTone, number> = { ok: 3500, info: 7000, error: 8000 }

/** Notifications from anywhere in the app: `notify({ title, text, action })`. */
export const useNotify = () => useContext(FeedbackContext).notify
/** The short form: one line that an action worked, or why it failed. */
export const useToast = () => useContext(FeedbackContext).toast
/** Every destructive or disruptive action asks through this, never `window.confirm`. */
export const useConfirm = () => useContext(FeedbackContext).confirm

export const FeedbackProvider = ({ children }: { children: ReactNode }) => {
    const [notices, setNotices] = useState<Notice[]>([])
    const timers = useRef(new Map<number, number>())
    const nextId = useRef(1)
    const [question, setQuestion] = useState<ConfirmOptions & { resolve: (answer: boolean) => void }>()
    const dialog = useRef<HTMLDialogElement>(null)

    const closers = useRef(new Map<number, () => void>())
    const dismiss = useCallback((id: number) => {
        window.clearTimeout(timers.current.get(id))
        timers.current.delete(id)
        closers.current.get(id)?.()
        closers.current.delete(id)
        setNotices((list) => list.filter((n) => n.id !== id))
    }, [])

    const notify = useCallback<Feedback['notify']>(
        (options) => {
            const id = nextId.current++
            if (options.onClose) {
                closers.current.set(id, options.onClose)
            }
            setNotices((list) => {
                const kept = list.filter((n) => !options.key || n.key !== options.key)
                // the oldest gives way: the corner never fills the screen. An alert that stays until closed goes last
                while (kept.length >= MAX_NOTICES) {
                    kept.splice(Math.max(0, kept.findIndex((n) => !n.sticky)), 1)
                }
                const shown = [...kept, { ...options, id }]
                for (const gone of list) {
                    if (!shown.includes(gone) && closers.current.has(gone.id)) {
                        closers.current.get(gone.id)?.()
                        closers.current.delete(gone.id)
                    }
                }
                return shown
            })
            if (!options.sticky) {
                timers.current.set(
                    id,
                    window.setTimeout(() => dismiss(id), NOTICE_MS[options.tone ?? 'ok'] + (options.action ? 3000 : 0))
                )
            }
        },
        [dismiss]
    )

    useEffect(() => {
        if (question && dialog.current && !dialog.current.open) {
            dialog.current.showModal()
        }
    }, [question])

    const showToast = useCallback<Feedback['toast']>((text, tone = 'ok') => notify({ text, tone }), [notify])
    const confirm = useCallback<Feedback['confirm']>(
        (options) =>
            new Promise<boolean>((resolve) =>
                setQuestion((previous) => {
                    // a question asked over another one: the first is answered "no", or its caller waits forever
                    previous?.resolve(false)
                    return { ...options, resolve }
                })
            ),
        []
    )
    const answer = (value: boolean) => {
        question?.resolve(value)
        dialog.current?.close()
        setQuestion(undefined)
    }
    // an open dialog covers everything outside it: the notices go into the top one while it is open
    const [host, setHost] = useState<Element | null>(null)
    const showing = notices.length > 0
    useEffect(() => {
        if (!showing) {
            return
        }
        const look = () => setHost([...document.querySelectorAll('dialog[open]')].pop() ?? null)
        look()
        const observer = new MutationObserver(look)
        observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] })
        return () => observer.disconnect()
    }, [showing])
    const value = React.useMemo(() => ({ notify, toast: showToast, confirm }), [notify, showToast, confirm])

    return (
        <FeedbackContext.Provider value={value}>
            {children}
            {showing && createPortal(
                <div
                    className='notices'
                    aria-live='polite'
                >
                    {notices.map((notice) => (
                        <div
                            key={notice.id}
                            className={`notice-toast ${notice.tone ?? 'ok'}`}
                            role={notice.tone === 'error' ? 'alert' : 'status'}
                        >
                            {notice.icon && (
                                <Icon
                                    name={notice.icon}
                                    className='notice-icon'
                                />
                            )}
                            <div className='notice-text'>
                                {notice.title && <strong className='ellipsis'>{notice.title}</strong>}
                                <span className='clamp-2'>{notice.text}</span>
                            </div>
                            {notice.action &&
                                (notice.action.href ? (
                                    <a
                                        className='notice-action'
                                        href={notice.action.href}
                                        onClick={() => dismiss(notice.id)}
                                    >
                                        {notice.action.label}
                                    </a>
                                ) : (
                                    <button
                                        type='button'
                                        className='notice-action'
                                        onClick={() => {
                                            notice.action?.onClick?.()
                                            dismiss(notice.id)
                                        }}
                                    >
                                        {notice.action.label}
                                    </button>
                                ))}
                            <button
                                type='button'
                                className='notice-close'
                                aria-label='Close the notification'
                                title='Close the notification'
                                onClick={() => dismiss(notice.id)}
                            >
                                <Icon
                                    name='close'
                                    size={14}
                                />
                            </button>
                        </div>
                    ))}
                </div>,
                host?.isConnected ? host : document.body
            )}
            {question && (
                <dialog
                    ref={dialog}
                    className='modal'
                    onCancel={(e) => {
                        e.preventDefault()
                        answer(false)
                    }}
                >
                    <div className='modal-head'>
                        <Tile
                            icon={question.icon ?? 'warning'}
                            color={question.danger ? 'red' : 'amber'}
                        />
                        <h2 className='modal-title grow'>{question.title}</h2>
                        <Button
                            variant='ghost'
                            className='close-btn'
                            aria-label='Cancel'
                            onClick={() => answer(false)}
                        >
                            <Icon name='close' />
                        </Button>
                    </div>
                    <div className='modal-body'>{question.message}</div>
                    <div className='modal-foot'>
                        <Button
                            autoFocus
                            onClick={() => answer(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant={question.danger ? 'danger' : 'primary'}
                            onClick={() => answer(true)}
                        >
                            {question.confirm}
                        </Button>
                    </div>
                </dialog>
            )}
        </FeedbackContext.Provider>
    )
}
