import '@xterm/xterm/css/xterm.css'

import { FitAddon } from '@xterm/addon-fit'
import { Terminal } from '@xterm/xterm'
import React, { useCallback, useEffect, useRef, useState } from 'react'

import { Icon } from '../components/Icon'
import { PasswordForm } from '../components/Login'
import { Badge, Button, Tabs, useConfirm, useToast } from '../components/ui'
import { api } from '../lib/api'
import { useService } from '../lib/hub'
import { readPref, writePref } from '../lib/prefs'
import { usePoll } from '../lib/usePoll'

const FONT_KEY = 'hub.console.font'
const encoder = new TextEncoder()

// The terminal is dark in both themes: what runs in it expects a dark screen.
const THEME = {
    background: '#191817',
    foreground: '#e6e4df',
    cursor: '#e6e4df',
    cursorAccent: '#191817',
    selectionBackground: '#4a4842',
    black: '#262522',
    red: '#ef8a80',
    green: '#6cc784',
    yellow: '#e5a35f',
    blue: '#93a3f2',
    magenta: '#b9a0f2',
    cyan: '#6cc7c4',
    white: '#b4b1aa',
    brightBlack: '#8e8c85',
    brightRed: '#f4a69e',
    brightGreen: '#8fd9a3',
    brightYellow: '#e0c35c',
    brightBlue: '#b3bff7',
    brightMagenta: '#cfbdf7',
    brightCyan: '#93dad7',
    brightWhite: '#f4f2ed'
}

/** Keys a phone keyboard lacks. `ctrl` arms the next typed letter. */
const KEYS: { label: string; send?: string; ctrl?: boolean; title: string }[] = [
    { label: 'esc', send: '\x1b', title: 'Escape' },
    { label: 'tab', send: '\t', title: 'Tab' },
    { label: 'ctrl', ctrl: true, title: 'Control with the next key' },
    { label: '^C', send: '\x03', title: 'Interrupt' },
    { label: '^D', send: '\x04', title: 'End of input' },
    { label: '↑', send: '\x1b[A', title: 'Up' },
    { label: '↓', send: '\x1b[B', title: 'Down' },
    { label: '←', send: '\x1b[D', title: 'Left' },
    { label: '→', send: '\x1b[C', title: 'Right' },
    { label: '|', send: '|', title: 'Pipe' },
    { label: '/', send: '/', title: 'Slash' },
    { label: '-', send: '-', title: 'Dash' },
    { label: '~', send: '~', title: 'Tilde' }
]

type Link = 'connecting' | 'open' | 'reconnecting' | 'ended' | 'refused'

interface TerminalProps {
    session: string
    fontSize: number
    onEnded: () => void
    onSignedOut: () => void
}

const TerminalView: React.FC<TerminalProps> = ({ session, fontSize, onEnded, onSignedOut }) => {
    const host = useRef<HTMLDivElement>(null)
    const term = useRef<Terminal | null>(null)
    const fit = useRef<FitAddon | null>(null)
    const socket = useRef<WebSocket | null>(null)
    const ctrl = useRef(false)
    const [ctrlOn, setCtrlOn] = useState(false)
    const [link, setLink] = useState<Link>('connecting')
    const [reason, setReason] = useState('')
    const callbacks = useRef({ onEnded, onSignedOut })
    callbacks.current = { onEnded, onSignedOut }

    const send = useCallback((data: string) => {
        if (socket.current?.readyState === WebSocket.OPEN) {
            socket.current.send(encoder.encode(data))
        }
    }, [])

    useEffect(() => {
        let gone = false
        let retry = 0
        let timer = 0
        const terminal = new Terminal({
            fontFamily: "'JetBrains Mono', ui-monospace, Menlo, Consolas, monospace",
            fontSize,
            lineHeight: 1.2,
            cursorBlink: true,
            scrollback: 5000,
            theme: THEME,
            allowProposedApi: false
        })
        const fitter = new FitAddon()
        terminal.loadAddon(fitter)
        term.current = terminal
        fit.current = fitter

        terminal.onData((data) => {
            if (ctrl.current && data.length === 1) {
                // ctrl + letter: the letter's code with the top bits cleared
                data = String.fromCharCode(data.toUpperCase().charCodeAt(0) & 0x1f)
                ctrl.current = false
                setCtrlOn(false)
            }
            send(data)
        })
        terminal.onResize(({ cols, rows }) => {
            if (socket.current?.readyState === WebSocket.OPEN) {
                socket.current.send(JSON.stringify({ resize: [cols, rows] }))
            }
        })

        const connect = () => {
            if (gone) {
                return
            }
            const scheme = window.location.protocol === 'https:' ? 'wss' : 'ws'
            const ws = new WebSocket(
                `${scheme}://${window.location.host}/api/console/ws?id=${session}&cols=${terminal.cols}&rows=${terminal.rows}`
            )
            ws.binaryType = 'arraybuffer'
            socket.current = ws
            let first = true
            ws.onopen = () => {
                retry = 0
                setLink('open')
            }
            ws.onmessage = (event) => {
                if (first) {
                    // the session replays its last output on every attach: start from a clean screen
                    terminal.reset()
                    first = false
                }
                terminal.write(new Uint8Array(event.data as ArrayBuffer))
            }
            ws.onclose = (event) => {
                if (gone) {
                    return
                }
                if (event.code === 4000) {
                    setLink('ended')
                    callbacks.current.onEnded()
                } else if (event.code === 4401) {
                    callbacks.current.onSignedOut()
                } else if (event.code === 4409 || event.code === 4503) {
                    setReason(event.reason)
                    setLink('refused')
                } else {
                    // Wi-Fi dropped or the hub restarted: the session is still there
                    setLink('reconnecting')
                    retry = Math.min(retry + 1, 6)
                    timer = window.setTimeout(connect, retry * 1000)
                }
            }
        }

        // measure with the real font, or the grid is cut for the fallback one
        void document.fonts.load(`${fontSize}px 'JetBrains Mono'`).finally(() => {
            if (gone || !host.current) {
                return
            }
            terminal.open(host.current)
            fitter.fit()
            terminal.focus()
            connect()
        })
        const resize = new ResizeObserver(() => {
            if (host.current?.clientWidth) {
                fitter.fit()
            }
        })
        if (host.current) {
            resize.observe(host.current)
        }

        return () => {
            gone = true
            window.clearTimeout(timer)
            resize.disconnect()
            socket.current?.close()
            socket.current = null
            terminal.dispose()
        }
        // a new session is a new terminal; the font size is applied below without reconnecting
    }, [session, send]) // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
        if (term.current && term.current.options.fontSize !== fontSize) {
            term.current.options.fontSize = fontSize
            fit.current?.fit()
        }
    }, [fontSize])

    return (
        <div className='terminal'>
            {/* the padding is on the wrapper: xterm sizes its grid from the host's full height */}
            <div className='terminal-screen'>
                <div
                    className='terminal-host'
                    ref={host}
                />
            </div>
            {link !== 'open' && (
                <div className='terminal-state'>
                    {link === 'connecting' && 'Connecting…'}
                    {link === 'reconnecting' && 'Connection lost. The session keeps running; reconnecting…'}
                    {link === 'ended' && 'The session ended.'}
                    {link === 'refused' && (reason || 'Refused')}
                </div>
            )}
            <div
                className='keybar'
                role='toolbar'
                aria-label='Extra keys'
            >
                {KEYS.map((key) => (
                    <button
                        key={key.label}
                        type='button'
                        title={key.title}
                        className={key.ctrl && ctrlOn ? 'active' : ''}
                        aria-pressed={key.ctrl ? ctrlOn : undefined}
                        // keep the focus (and the phone keyboard) in the terminal
                        onPointerDown={(e) => e.preventDefault()}
                        onClick={() => {
                            if (key.ctrl) {
                                ctrl.current = !ctrl.current
                                setCtrlOn(ctrl.current)
                            } else if (key.send) {
                                send(key.send)
                            }
                            term.current?.focus()
                        }}
                    >
                        {key.label}
                    </button>
                ))}
            </div>
        </div>
    )
}

const readFont = (): number => {
    const saved = Number(readPref(FONT_KEY))
    return saved >= 10 && saved <= 20 ? saved : 13
}

export const ConsolePage: React.FC = () => {
    const confirm = useConfirm()
    const toast = useToast()
    const { service, running, busy: starting, start } = useService('console')
    const me = usePoll(api.me, 60000)
    const signedIn = me.data?.session
    const sessions = usePoll(() => (running && signedIn ? api.console.sessions() : Promise.resolve(undefined)), 5000, undefined, [running, signedIn])
    const [current, setCurrent] = useState('1')
    const [fontSize, setFontSize] = useState(readFont)
    // a new key remounts the terminal: a fresh attach after "session ended"
    const [attach, setAttach] = useState(0)

    useEffect(() => writePref(FONT_KEY, String(fontSize)), [fontSize])

    const open = sessions.data?.sessions.map((s) => s.id) ?? []
    const ids = [...new Set([...open, current])].sort()
    const max = sessions.data?.max ?? 4
    const free = ['1', '2', '3', '4', '5', '6', '7', '8'].find((id) => !ids.includes(id))

    const close = async () => {
        const yes = await confirm({
            title: `Close session ${current}?`,
            message: 'The shell and everything started in it are stopped.',
            confirm: 'Close session',
            danger: true,
            icon: 'console'
        })
        if (!yes) {
            return
        }
        try {
            await api.console.close(current)
            const rest = ids.filter((id) => id !== current)
            setCurrent(rest[0] ?? '1')
            setAttach((n) => n + 1)
            void sessions.refresh()
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    let body: React.ReactNode
    if (!service || !me.data) {
        body = (
            <div className='console-note'>
                <p>Loading…</p>
            </div>
        )
    } else if (!running) {
        body = (
            <div className='console-note'>
                <p>
                    The console is off. It gives a shell on the uConsole to whoever knows the hub password, so it runs only when you
                    start it, and is off again after a reboot.
                </p>
                <Button
                    variant='primary'
                    icon='console'
                    busy={starting}
                    onClick={() => void start()}
                >
                    {starting ? 'Starting…' : 'Start the console'}
                </Button>
            </div>
        )
    } else if (!signedIn) {
        body = (
            <div className='console-note'>
                <p>
                    The console needs the hub password, also on the uConsole itself: a shell can do more than the rest of the hub,
                    so it is never open without a sign-in.
                </p>
                <div className='login-card'>
                    <PasswordForm
                        onLogin={me.refresh}
                        submit='Unlock the console'
                    />
                </div>
            </div>
        )
    } else {
        body = (
            <TerminalView
                key={`${current}:${attach}`}
                session={current}
                fontSize={fontSize}
                onEnded={sessions.refresh}
                onSignedOut={me.refresh}
            />
        )
    }

    return (
        <div className='console-page dark-scope'>
            <div className='console-bar'>
                <h1>Console</h1>
                {running && signedIn && (
                    <>
                        <Tabs
                            items={ids.map((id) => ({ value: id, label: `Session ${id}` }))}
                            value={current}
                            onChange={setCurrent}
                            label='Sessions'
                        />
                        <Button
                            className='icon-btn'
                            title={free && ids.length < max ? 'New session' : `At most ${max} sessions`}
                            aria-label='New session'
                            disabled={!free || ids.length >= max}
                            onClick={() => free && setCurrent(free)}
                        >
                            <Icon name='add' />
                        </Button>
                        <span className='btn-group'>
                            <Button
                                title='Smaller text'
                                aria-label='Smaller text'
                                disabled={fontSize <= 10}
                                onClick={() => setFontSize((n) => n - 1)}
                            >
                                A−
                            </Button>
                            <Button
                                title='Larger text'
                                aria-label='Larger text'
                                disabled={fontSize >= 20}
                                onClick={() => setFontSize((n) => n + 1)}
                            >
                                A+
                            </Button>
                        </span>
                        <Button onClick={close}>
                            Close session
                        </Button>
                    </>
                )}
                {service && <Badge tone={running ? 'green' : undefined}>{running ? 'On' : 'Off'}</Badge>}
            </div>
            {body}
        </div>
    )
}
