import { useSyncExternalStore } from 'react'

import type { ChatTurn } from './api'
import { readPref, writePrefs } from './prefs'

/*
 * The Local AI chat lives here, not in the page: an answer takes minutes, and leaving the page must
 * not drop it. The request runs until the answer is complete or Stop is pressed; the page only shows
 * the state. Closing the tab or window still ends the request: what is left is marked as cut short.
 */

export interface Turn extends ChatTurn {
    stats?: { tokens: number; tokensPerSecond: number | null; seconds: number }
    error?: string
}

interface State {
    turns: Turn[]
    busy: boolean
    /** answers that ended while the AI page was not in view: a badge in the sidebar */
    unread: number
}

const STORAGE_KEY = 'hub.ai.chat'

const load = (): Turn[] => {
    let turns: Turn[] = []
    try {
        const saved: unknown = JSON.parse(readPref(STORAGE_KEY) ?? '[]')
        turns = Array.isArray(saved) ? (saved as Turn[]) : []
    } catch {
        return []
    }
    // nothing is running yet: an answer without its end was cut short by a closed page
    const last = turns[turns.length - 1]
    if (last?.role === 'assistant' && !last.stats && !last.error) {
        turns = [...turns.slice(0, -1), { ...last, error: last.content ? 'Cut short: the page was closed.' : 'No answer: the page was closed before it came.' }]
    }
    return turns
}

let state: State = { turns: load(), busy: false, unread: 0 }
// the AI page is open and its tab visible: a finished answer is seen at once
let pageOpen = false
const inView = () => pageOpen && document.visibilityState === 'visible'
let controller: AbortController | undefined
const listeners = new Set<() => void>()

// when the chat was last written to the store
let stored = 0

const set = (patch: Partial<State>) => {
    state = { ...state, ...patch }
    // While an answer streams every token lands here: the whole chat is written with the first one (a page
    // closed now finds "Cut short" text on its next load), then every 2 s at most, and when the answer ends.
    if ((patch.turns || patch.busy === false) && (!state.busy || patch.busy || Date.now() - stored >= 2000)) {
        // a full or closed store (private mode) must not end the answer: the chat then lasts until the page is closed
        writePrefs(STORAGE_KEY, state.turns)
        stored = Date.now()
    }
    listeners.forEach((l) => l())
}

/** Adds to the answer being written: text is appended, the rest replaced. */
const updateLast = (patch: Partial<Turn>) => {
    const turns = [...state.turns]
    const last = turns[turns.length - 1]
    turns[turns.length - 1] = { ...last, ...patch, content: last.content + (patch.content ?? '') }
    set({ turns })
}

export const aiChat = {
    subscribe(listener: () => void) {
        listeners.add(listener)
        return () => listeners.delete(listener)
    },

    get: () => state,

    async send(model: string, text: string) {
        if (state.busy || !text.trim()) {
            return
        }
        const history: Turn[] = [...state.turns, { role: 'user', content: text.trim() }]
        set({ turns: [...history, { role: 'assistant', content: '' }], busy: true })
        // the first token is written at once
        stored = 0
        controller = new AbortController()
        try {
            const response = await fetch('/api/llm/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ model, messages: history.map(({ role, content }) => ({ role, content })) }),
                signal: controller.signal
            })
            if (!response.ok || !response.body) {
                throw new Error(`${response.status} ${response.statusText}`)
            }
            const reader = response.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ''
            for (;;) {
                const { value, done } = await reader.read()
                if (done) {
                    break
                }
                buffer += decoder.decode(value, { stream: true })
                const lines = buffer.split('\n')
                buffer = lines.pop() ?? ''
                // {"wait": true} lines only keep the connection alive while the model reads the prompt
                for (const line of lines.filter(Boolean)) {
                    const chunk = JSON.parse(line)
                    if (chunk.token) {
                        updateLast({ content: chunk.token })
                    } else if (chunk.error) {
                        updateLast({ error: chunk.error })
                    } else if (chunk.done) {
                        updateLast({ stats: chunk.stats })
                    }
                }
            }
            const last = state.turns[state.turns.length - 1]
            if (!last.stats && !last.error) {
                updateLast({ error: 'The answer ended early.' })
            }
        } catch (e) {
            updateLast({ error: (e as Error).name === 'AbortError' ? 'Stopped.' : (e as Error).message })
        } finally {
            controller = undefined
            set({ busy: false, unread: inView() ? 0 : state.unread + 1 })
        }
    },

    stop() {
        controller?.abort()
    },

    /** The AI page calls this while it is open: answers shown there are not unread. */
    open() {
        pageOpen = true
        const seen = () => {
            if (inView() && state.unread) {
                set({ unread: 0 })
            }
        }
        seen()
        document.addEventListener('visibilitychange', seen)
        return () => {
            pageOpen = false
            document.removeEventListener('visibilitychange', seen)
        }
    },

    clear() {
        if (!state.busy) {
            set({ turns: [] })
        }
    }
}

export const useAiChat = () => useSyncExternalStore(aiChat.subscribe, aiChat.get)
