import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { Markdown } from '../components/Markdown'
import { Button, Card, Empty, ErrorLine, Notice, PageHead } from '../components/ui'
import { aiChat, useAiChat } from '../lib/aiChat'
import { api, type LlmModel } from '../lib/api'
import { useHub, useService } from '../lib/hub'

// a touch screen: its keyboard's Enter makes a new line, the button sends
const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

export const AiPage: React.FC = () => {
    const { service: ollama, running, busy: starting, start } = useService('ollama')
    const { offline } = useHub()

    const [models, setModels] = useState<LlmModel[]>()
    const [model, setModel] = useState<string>()
    // the chat and its request live in lib/aiChat: leaving the page does not stop an answer
    const { turns, busy } = useAiChat()
    const [input, setInput] = useState('')
    const [error, setError] = useState<string>()
    const listRef = useRef<HTMLDivElement>(null)
    const box = useRef<HTMLTextAreaElement>(null)

    // the field grows with the text, up to a few lines; then it scrolls
    useLayoutEffect(() => {
        const el = box.current
        if (!el) return
        el.style.height = 'auto'
        el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`
    }, [input])

    // the end stays in view while an answer grows, unless the reader scrolled up to read what came before
    const atEnd = useRef(true)
    useEffect(() => {
        if (atEnd.current) {
            listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
        }
    }, [turns])

    // while this page is open (and its tab visible) finished answers are not counted as unread
    useEffect(() => aiChat.open(), [])

    // the server needs a moment after start before it lists models
    useEffect(() => {
        if (!running) {
            setModels(undefined)
            return
        }
        let cancelled = false
        const load = async (attempt = 0) => {
            try {
                const list = await api.llm.models()
                if (!cancelled) {
                    setModels(list)
                    setModel((current) => current ?? list[0]?.name)
                    setError(undefined)
                }
            } catch (e) {
                if (!cancelled && attempt < 10) {
                    window.setTimeout(() => load(attempt + 1), 1500)
                } else if (!cancelled) {
                    setError((e as Error).message)
                }
            }
        }
        void load()
        return () => {
            cancelled = true
        }
    }, [running])

    const send = (event?: React.FormEvent) => {
        event?.preventDefault()
        if (!input.trim() || !model || busy) {
            return
        }
        atEnd.current = true
        void aiChat.send(model, input)
        setInput('')
        setError(undefined)
    }

    return (
        <div className='page fill'>
            <PageHead
                title='Local AI'
                sub='A small model on the device itself. Works offline; double-check facts that matter.'
            >
                {models && models.length > 0 && (
                    <select
                        className='filter'
                        aria-label='Model'
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                    >
                        {models.map((m) => (
                            <option
                                key={m.name}
                                value={m.name}
                            >
                                {m.name}
                                {m.parameters ? ` (${m.parameters})` : ''}
                            </option>
                        ))}
                    </select>
                )}
                <Button
                    icon='add'
                    disabled={busy || turns.length === 0}
                    onClick={() => aiChat.clear()}
                >
                    New chat
                </Button>
            </PageHead>
            <Card
                pad={false}
                className='fill-card thread'
            >
                <div
                    className='thread-body'
                    ref={listRef}
                    onScroll={(e) => {
                        const el = e.currentTarget
                        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
                    }}
                >
                    {!ollama && <Empty pane>{offline ? 'The uConsole does not answer.' : 'Loading…'}</Empty>}
                    {!running && ollama?.state === 'failed' && <Notice tone='error'>Ollama failed to start. Start it again; the Journal has the details.</Notice>}
                    {!running && ollama && (
                        <Empty pane>
                            <p>Ollama runs on demand to save memory and battery.</p>
                            <Button
                                variant='primary'
                                busy={starting}
                                onClick={() => void start()}
                            >
                                {starting ? 'Starting…' : 'Start Ollama'}
                            </Button>
                        </Empty>
                    )}
                    {running && turns.length === 0 && <Empty pane>Ask anything. A short answer takes a minute or two on this hardware.</Empty>}
                    {turns.map((t, i) => (
                        <div
                            key={i}
                            className={`bubble ${t.role === 'user' ? 'out' : 'in'}`}
                        >
                            {t.role === 'assistant' && t.content ? (
                                <Markdown
                                    text={t.content}
                                    streaming={busy && i === turns.length - 1}
                                />
                            ) : (
                                <div className='bubble-text'>{t.content || (busy && i === turns.length - 1 ? 'Thinking…' : '')}</div>
                            )}
                            {t.error && <div className='error small'>{t.error}</div>}
                            {t.stats && (
                                <div className='bubble-meta'>
                                    {t.stats.tokens} tokens · {t.stats.tokensPerSecond ?? '?'} tok/s · {t.stats.seconds} s
                                </div>
                            )}
                        </div>
                    ))}
                </div>
                <form
                    className='composer ai-composer'
                    onSubmit={send}
                >
                    <ErrorLine error={error} />
                    <div className='ai-composer-row'>
                        <textarea
                            ref={box}
                            rows={1}
                            aria-label='Message'
                            placeholder={running ? 'Ask the model…' : 'Start Ollama first'}
                            value={input}
                            disabled={!running}
                            onChange={(e) => setInput(e.target.value)}
                            onKeyDown={(e) => {
                                // Enter sends on a keyboard; a phone's Enter is a new line (it has the button)
                                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && !coarse) {
                                    e.preventDefault()
                                    send()
                                }
                            }}
                        />
                        {busy ? (
                            <Button
                                className='ai-send'
                                icon='stop'
                                aria-label='Stop the answer'
                                title='Stop the answer'
                                onClick={() => aiChat.stop()}
                            />
                        ) : (
                            <Button
                                type='submit'
                                variant='primary'
                                className='ai-send'
                                icon='send'
                                aria-label='Send'
                                title='Send (Enter)'
                                disabled={!running || !model || !input.trim()}
                            />
                        )}
                    </div>
                    <div className='ai-composer-hint dim desktop-only'>Enter to send · Shift+Enter for a new line</div>
                </form>
            </Card>
        </div>
    )
}
