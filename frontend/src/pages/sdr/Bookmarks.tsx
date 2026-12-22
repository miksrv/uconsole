import React, { useRef, useState } from 'react'

import { Button, Dialog, Empty, Field, useConfirm, useToast } from '../../components/ui'
import { mhz, plural } from '../../lib/format'
import { download, parseBookmarks, toCsv, toJson } from './bookmarkFiles'
import { type Bookmark, MODE_LABEL, MODES, type Receiver, type SdrMode, type SdrState, tuneTo } from './receiver'

type Mark = Omit<Bookmark, 'id'>
type Draft = { id?: number; name: string; mhz: string; mode: SdrMode }

/**
 * Every saved frequency: tune, add, rename, remove, and move the list between devices as a file.
 * `builtIn` are the places the hub offers itself; they are listed after the user's own.
 */
export const BookmarksWindow: React.FC<{ receiver: Receiver; state: SdrState; builtIn: Mark[]; onClose: () => void }> = ({
    receiver,
    state,
    builtIn,
    onClose
}) => {
    const toast = useToast()
    const confirm = useConfirm()
    const file = useRef<HTMLInputElement>(null)
    const [query, setQuery] = useState('')
    const [draft, setDraft] = useState<Draft>()

    const own = state.bookmarks
    const q = query.trim().toLowerCase()
    const matches = (b: Mark) => !q || b.name.toLowerCase().includes(q) || mhz(b.freq, 5).includes(q) || MODE_LABEL[b.mode].toLowerCase() === q
    const tuned = (b: Mark) => b.freq === state.freq && b.mode === state.mode
    const strip = (b: Mark): Mark => ({ name: b.name, freq: b.freq, mode: b.mode, bw: b.bw })

    const save = () => {
        if (!draft) {
            return
        }
        const freq = Math.round(Number(draft.mhz.replace(',', '.')) * 1e6)
        if (!draft.name.trim() || !(freq >= state.minFreq && freq <= state.maxFreq)) {
            toast(`Give it a name and a frequency from ${state.minFreq / 1e6} to ${state.maxFreq / 1e6} MHz`, 'error')
            return
        }
        const old = own.find((b) => b.id === draft.id)
        receiver.send({
            bookmark: { id: draft.id, name: draft.name.trim(), freq, mode: draft.mode, ...(old && old.mode === draft.mode ? { bw: old.bw } : {}) }
        })
        setDraft(undefined)
    }

    const load = async (chosen: File) => {
        try {
            const marks = parseBookmarks(await chosen.text())
            const known = new Set(own.map((b) => `${b.freq}/${b.mode}`))
            const fresh = marks.filter((m) => !known.has(`${m.freq}/${m.mode}`) && known.add(`${m.freq}/${m.mode}`))
            if (fresh.length) {
                receiver.send({ bookmarks: [...own.map(strip), ...fresh] })
            }
            toast(`${plural(fresh.length, 'bookmark')} added${marks.length > fresh.length ? `, ${marks.length - fresh.length} already here` : ''}`)
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    const clear = async () => {
        const yes = await confirm({
            title: 'Remove every bookmark?',
            message: `${plural(own.length, 'bookmark')} of your own. Export them first if you may want them back.`,
            confirm: 'Remove all',
            danger: true,
            icon: 'delete'
        })
        if (yes) {
            receiver.send({ bookmarks: [] })
        }
    }

    const row = (b: Mark, id?: number) => (
        <div
            key={id ?? b.name}
            className={`sdr-book${tuned(b) ? ' active' : ''}`}
        >
            <button
                type='button'
                className='sdr-book-main'
                title='Tune'
                onClick={() => {
                    tuneTo(receiver, b)
                    onClose()
                }}
            >
                <span className='ellipsis'>{b.name}</span>
                <span className='mono'>{mhz(b.freq, b.freq % 100 ? 5 : 4)} MHz</span>
                <span className='dim'>{MODE_LABEL[b.mode]}</span>
            </button>
            {id !== undefined && (
                <>
                    <Button
                        size='sm'
                        variant='ghost'
                        onClick={() => setDraft({ id, name: b.name, mhz: mhz(b.freq, 5), mode: b.mode })}
                    >
                        Edit
                    </Button>
                    <Button
                        size='sm'
                        variant='ghost'
                        icon='delete'
                        aria-label={`Remove ${b.name}`}
                        title='Remove'
                        onClick={() => receiver.send({ unbookmark: id })}
                    />
                </>
            )}
        </div>
    )

    const shownOwn = own.filter(matches)
    const shownBuiltIn = builtIn.filter(matches)

    return (
        <Dialog
            title='Bookmarks'
            icon='bookmark'
            color='rose'
            wide
            onClose={onClose}
            foot={
                <>
                    <span className='row grow wrap'>
                        <Button
                            size='sm'
                            icon='upload'
                            title='Add bookmarks from a JSON or CSV file (this hub, CHIRP)'
                            onClick={() => file.current?.click()}
                        >
                            Import
                        </Button>
                        <Button
                            size='sm'
                            icon='download'
                            disabled={!own.length}
                            onClick={() => download('uconsole-bookmarks.json', toJson(own), 'application/json')}
                        >
                            Export JSON
                        </Button>
                        <Button
                            size='sm'
                            icon='download'
                            disabled={!own.length}
                            onClick={() => download('uconsole-bookmarks.csv', toCsv(own), 'text/csv')}
                        >
                            Export CSV
                        </Button>
                        {own.length > 0 && (
                            <Button
                                size='sm'
                                variant='ghost'
                                onClick={() => void clear()}
                            >
                                Remove all
                            </Button>
                        )}
                    </span>
                    <Button
                        variant='primary'
                        icon='add'
                        onClick={() => setDraft({ name: '', mhz: mhz(state.freq, 5), mode: state.mode })}
                    >
                        Add
                    </Button>
                    <input
                        ref={file}
                        type='file'
                        accept='.json,.csv,.txt,application/json,text/csv'
                        hidden
                        onChange={(e) => {
                            const chosen = e.target.files?.[0]
                            e.target.value = ''
                            if (chosen) {
                                void load(chosen)
                            }
                        }}
                    />
                </>
            }
        >
            <div className='modal-body sdr-books'>
                {draft ? (
                    <form
                        className='form-grid'
                        onSubmit={(e) => {
                            e.preventDefault()
                            save()
                        }}
                    >
                        <Field
                            label='Name'
                            className='wide'
                        >
                            <input
                                autoFocus
                                maxLength={40}
                                value={draft.name}
                                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                            />
                        </Field>
                        <Field label='Frequency, MHz'>
                            <input
                                inputMode='decimal'
                                value={draft.mhz}
                                onChange={(e) => setDraft({ ...draft, mhz: e.target.value })}
                            />
                        </Field>
                        <Field label='Mode'>
                            <select
                                value={draft.mode}
                                onChange={(e) => setDraft({ ...draft, mode: e.target.value as SdrMode })}
                            >
                                {MODES.map((m) => (
                                    <option
                                        key={m}
                                        value={m}
                                    >
                                        {MODE_LABEL[m]}
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <div className='form-actions row'>
                            <Button onClick={() => setDraft(undefined)}>Cancel</Button>
                            <Button
                                variant='primary'
                                type='submit'
                            >
                                {draft.id === undefined ? 'Add bookmark' : 'Save'}
                            </Button>
                        </div>
                    </form>
                ) : (
                    <>
                        <input
                            type='search'
                            placeholder='Search by name, frequency or mode'
                            aria-label='Search bookmarks'
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                        />
                        <div className='sdr-book-list'>
                            {shownOwn.map((b) => row(b, b.id))}
                            {!own.length && !q && <Empty inline>Nothing saved yet. Add the frequency you are on, or import a list.</Empty>}
                            {shownBuiltIn.length > 0 && <div className='list-label'>Built in</div>}
                            {shownBuiltIn.map((b) => row(b))}
                            {q && !shownOwn.length && !shownBuiltIn.length && <Empty inline>Nothing matches.</Empty>}
                        </div>
                    </>
                )}
            </div>
        </Dialog>
    )
}
