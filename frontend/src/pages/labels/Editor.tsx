import React, { useCallback, useEffect, useRef, useState } from 'react'

import { Icon, type IconName } from '../../components/Icon'
import { Popover } from '../../components/Popover'
import { PrintDialog } from '../../components/PrintButton'
import { Button, useConfirm, useToast } from '../../components/ui'
import { api, type Label, type LabelAlign, type LabelBlock } from '../../lib/api'
import { readPrefs, writePrefs } from '../../lib/prefs'
import { setLeaveGuard } from '../../lib/route'

import { pluginOf, PLUGINS } from './blocks'
import { Tool } from './controls'
import { LeaveLabel, NewLabel, OpenLabel, SaveLabel } from './dialogs'
import { body, EMPTY } from './model'
import { Panel } from './Panel'
import { usePictureUpload } from './picture'
import type { BarProps, BlockContext, BlockInsert } from './plugin'
import { Sheet } from './Sheet'
import { blank, type Template } from './templates'
import { blockAt, columnsAt, insertAt, leaves, MAX_BLOCKS, MAX_CELL, moveBy, moveTop, patchAt, type Path, removeAt } from './tree'

/** The label on the page lives in the browser until it is saved: a reload or a closed tab does not lose it. */
const DRAFT_KEY = 'hub.labels.draft'

const SIDES: Array<{ value: LabelAlign; icon: IconName; label: string }> = [
    { value: 'left', icon: 'alignLeft', label: 'To the left' },
    { value: 'center', icon: 'alignCenter', label: 'To the centre' },
    { value: 'right', icon: 'alignRight', label: 'To the right' }
]

// the list under Block: one line a kind, then what a kind offers besides (today's date)
const INSERTS: BlockInsert[] = [...PLUGINS.map((plugin) => plugin.inserts[0]), ...PLUGINS.flatMap((plugin) => plugin.inserts.slice(1))]
// the tools of the bar that kinds bring; kinds that share them (a text and a list) bring them once
const BARS = [...new Set(PLUGINS.map((plugin) => plugin.Bar as React.FC<BarProps<LabelBlock>> | undefined))].filter((Bar) => Bar !== undefined)

/** A name for a label that has none: its first words. */
const firstWords = (label: Label): string => {
    for (const block of leaves(label.blocks)) {
        const words = (pluginOf(block.type).words?.(block) ?? '').trim().split('\n')[0]
        if (words) {
            return words.slice(0, 40)
        }
    }
    return 'Label'
}

interface Draft {
    label: Label
    /** the label as it was saved, opened or started: what "changed" compares with */
    kept: string
}

/** A block this editor can show: of a kind it has, columns with their two lists. A draft kept by another version may hold others. */
const known = (block: LabelBlock, inner = false): boolean => {
    if (!block || typeof block !== 'object' || !PLUGINS.some((plugin) => plugin.type === block.type)) {
        return false
    }
    return block.type !== 'columns' || (!inner && Array.isArray(block.left) && Array.isArray(block.right) && [...block.left, ...block.right].every((b) => known(b, true)))
}

/** The block with every field of its kind: a draft kept by another version may lack some, and the page reads them all. */
const filled = <T extends LabelBlock>(block: T): T => {
    const full = { ...pluginOf(block.type).shape, ...block } as T
    return full.type === 'columns' ? { ...full, left: full.left.map(filled), right: full.right.map(filled) } : full
}

const startDraft = (): Draft => {
    const label = blank()
    return { label, kept: body(label) }
}

/**
 * The editor of labels, the user's own strips for the thermal printer. It stands by itself: the file of the label
 * (new, open, save), the sheet the label is put together on, the panel of its settings and the window of printing.
 * What a label can hold is not known here: every kind of block is a plugin of `blocks/` (see `plugin.ts`).
 */
export const LabelEditor: React.FC = () => {
    const toast = useToast()
    const confirm = useConfirm()
    const [{ label, kept }, setDraft] = useState<Draft>(() => {
        const saved = readPrefs<Partial<Draft>>(DRAFT_KEY, {})
        const blocks = saved.label?.blocks
        return saved.label && Array.isArray(blocks) && blocks.every((block) => known(block)) && typeof saved.kept === 'string'
            ? { label: { ...EMPTY, ...saved.label, blocks: blocks.map(filled) }, kept: saved.kept }
            : startDraft()
    })
    // what is picked on the sheet: a block, a block inside columns, or a column to put blocks into
    const [picked, pick] = useState<Path | null>(null)
    const [typeOver, setTypeOver] = useState(false)
    const setPicked = (path: Path | null, over = false) => {
        pick(path)
        setTypeOver(over)
    }
    const [copies, setCopies] = useState(1)
    const [window_, setWindow] = useState<'open' | 'new' | 'print' | 'save'>()
    const windowNow = useRef(window_)
    windowNow.current = window_
    // the list of blocks under the Block button of the bar
    const [menu, setMenu] = useState<HTMLElement | null>(null)
    const [leaving, setLeaving] = useState<{ go: () => void }>()
    const [saving, setSaving] = useState(false)
    const upload = usePictureUpload()
    const context: BlockContext = { choosePicture: upload.choose, uploading: upload.busy }
    // the sheet as it is now, for what ends after a wait (a picture that was chosen and sent)
    const now = useRef({ label, picked })
    now.current = { label, picked }

    useEffect(() => writePrefs(DRAFT_KEY, { label, kept }), [label, kept])

    const changed = body(label) !== kept
    const empty = label.blocks.length === 0
    const name = label.name.trim() || firstWords(label)

    // work that is not saved: leaving for another section asks first
    useEffect(() => {
        if (!changed) {
            return
        }
        setLeaveGuard((go) => setLeaving({ go }))
        return () => setLeaveGuard(null)
    }, [changed])

    const setLabel = useCallback((change: (label: Label) => Label) => setDraft((draft) => ({ ...draft, label: change(draft.label) })), [])
    const setBlocks = useCallback(
        (change: (blocks: LabelBlock[]) => LabelBlock[]) => setLabel((l) => ({ ...l, blocks: change(l.blocks) })),
        [setLabel]
    )
    const patch = (path: Path, change: Partial<LabelBlock>) => setBlocks((blocks) => patchAt(blocks, path, change))

    /** A new element goes under the picked one (into a picked column; at the end when nothing is picked) and is picked itself. */
    const insert = (block: LabelBlock, under: Path | null = now.current.picked) => {
        const put = insertAt(now.current.label.blocks, under, block)
        if (!put) {
            // the hub keeps no more: better said here than dropped there
            toast(under?.side === undefined ? `A label holds ${MAX_BLOCKS} blocks at most.` : `A column holds ${MAX_CELL} blocks at most.`, 'error')
            return
        }
        setBlocks(() => put[0])
        setPicked(put[1])
    }
    const add = async (one: BlockInsert) => {
        const block = await one.make(context)
        if (block) {
            insert(block)
        }
    }
    const move = (from: number, to: number) => {
        setBlocks((blocks) => moveTop(blocks, from, to))
        setPicked({ at: to })
    }
    const remove = (path: Path) => {
        const [next, then] = removeAt(label.blocks, path)
        setBlocks(() => next)
        setPicked(then)
    }

    const start = (next: Label, first: Path | null = null) => {
        setDraft({ label: next, kept: body(next) })
        setPicked(first, true)
        setWindow(undefined)
    }
    /** Putting another label on the page: asked only when this one holds work that is not saved. */
    const mayReplace = async () =>
        !changed || (await confirm({ title: 'Leave this label?', message: `"${name}" has changes that are not saved.`, confirm: 'Leave it' }))

    const pickTemplate = async (template: Template) => {
        if (!(await mayReplace())) {
            return
        }
        const next = await template.make(context)
        // a beginning can take a moment (a photo, the place of a stone): closing the window meanwhile gives it up
        if (next && windowNow.current === 'new') {
            // the words of a beginning are selected, to be typed over
            const first = next.blocks[0]
            start(next, first && pluginOf(first.type).typed ? { at: 0 } : null)
        }
    }

    const open = async (id: string) => {
        if (!(await mayReplace())) {
            return
        }
        try {
            start(await api.labels.get(id))
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    /** Keep the label on the uConsole; `as`: under this name, as a new label. True when it was kept. */
    const save = async (as?: string): Promise<boolean> => {
        if (saving) {
            return false
        }
        setSaving(true)
        const sent = body(label)
        try {
            const saved = await api.labels.save(as === undefined ? { ...label, name } : { ...label, id: undefined, name: as })
            // what was typed while the hub was saving stays on the sheet, as a change that is not saved yet
            setDraft((draft) => (body(draft.label) === sent ? { label: saved, kept: body(saved) } : { label: { ...draft.label, id: saved.id, name: saved.name }, kept: body(saved) }))
            setWindow(undefined)
            toast(`"${saved.name}" saved.`)
            return true
        } catch (e) {
            toast((e as Error).message, 'error')
            return false
        } finally {
            setSaving(false)
        }
    }

    const block = blockAt(label.blocks, picked)
    // moving and copying with a column picked are about its columns; removing them takes picking them, so that
    // Remove pressed again and again stops at an emptied column
    const acting: Path | null = picked && picked.side !== undefined && picked.in === undefined ? { at: picked.at } : picked
    const whole = blockAt(label.blocks, acting)
    const step = (by: -1 | 1) => {
        const moved = acting && moveBy(label.blocks, acting, by)
        if (moved) {
            setBlocks(() => moved[0])
            setPicked(moved[1])
        }
    }
    // the side of an element is set from the bar only, for every kind that has one
    const side = block && 'align' in block && (pluginOf(block.type).sided?.(block) ?? true) ? block.align : undefined
    const inverted = block && 'invert' in block ? block.invert : undefined
    const set = (change: Partial<LabelBlock>) => picked !== null && patch(picked, change)
    const dense = label.density !== 'medium' ? ` · ${label.density}` : ''
    return (
        <div className='page fill labels'>
            {/* the bars of a text editor: the file, then what is put on the sheet and how the picked element looks */}
            <div
                className='label-bar'
                role='toolbar'
                aria-label='The label as a file'
            >
                <Button
                    size='sm'
                    icon='newFile'
                    aria-label='New'
                    onClick={() => setWindow('new')}
                >
                    <span className='label-bar-word'>New</span>
                </Button>
                <Button
                    size='sm'
                    icon='open'
                    aria-label='Open'
                    onClick={() => setWindow('open')}
                >
                    <span className='label-bar-word'>Open</span>
                </Button>
                <Button
                    size='sm'
                    icon='save'
                    aria-label='Save'
                    busy={saving && !window_}
                    disabled={empty || (!changed && !!label.id)}
                    onClick={() => (label.id ? void save() : setWindow('save'))}
                >
                    <span className='label-bar-word'>Save</span>
                </Button>
                <Button
                    size='sm'
                    icon='copy'
                    aria-label='Save as'
                    disabled={empty}
                    onClick={() => setWindow('save')}
                >
                    <span className='label-bar-word'>Save as</span>
                </Button>
            </div>
            <div
                className='label-bar'
                role='toolbar'
                aria-label='How the picked element looks'
            >
                <Button
                    size='sm'
                    icon='add'
                    busy={upload.busy}
                    aria-haspopup='menu'
                    aria-expanded={!!menu}
                    title='Put a block on the label: under the picked one, or into the picked column'
                    onClick={(e) => setMenu(menu ? null : e.currentTarget)}
                >
                    Block
                    <Icon
                        name='dropdown'
                        size={14}
                    />
                </Button>
                {menu && (
                    <Popover
                        anchor={menu}
                        label='Blocks'
                        className='menu-pop label-menu'
                        align='start'
                        onClose={() => setMenu(null)}
                    >
                        {INSERTS.map((one) => (
                            <button
                                key={one.key}
                                type='button'
                                onClick={() => {
                                    setMenu(null)
                                    void add(one)
                                }}
                            >
                                <Icon
                                    name={one.icon}
                                    size={16}
                                />
                                {one.label}
                            </button>
                        ))}
                    </Popover>
                )}
                {BARS.map((Bar, index) => (
                    <Bar
                        key={index}
                        block={block && pluginOf(block.type).Bar === Bar ? block : undefined}
                        onChange={set}
                    />
                ))}
                {/* black and white changed over: a text white on black, a picture as its negative */}
                <span className='label-bar-group'>
                    <Tool
                        icon='invert'
                        label={(block && pluginOf(block.type).invertLabel) || 'White on black'}
                        on={inverted}
                        disabled={inverted === undefined}
                        onClick={() => set({ invert: !inverted })}
                    />
                </span>
                <span className='label-bar-group'>
                    {SIDES.map((one) => (
                        <Tool
                            key={one.value}
                            icon={one.icon}
                            label={one.label}
                            on={side === one.value}
                            disabled={!side}
                            onClick={() => set({ align: one.value })}
                        />
                    ))}
                </span>
                <span className='label-bar-group label-bar-end'>
                    <Tool
                        icon='up'
                        label='Move the element up'
                        disabled={!acting || !moveBy(label.blocks, acting, -1)}
                        onClick={() => step(-1)}
                    />
                    <Tool
                        icon='down'
                        label='Move the element down'
                        disabled={!acting || !moveBy(label.blocks, acting, 1)}
                        onClick={() => step(1)}
                    />
                    <Tool
                        icon='copy'
                        label='Make a copy of the element'
                        disabled={!whole}
                        onClick={() => whole && insert({ ...whole }, acting)}
                    />
                    <Tool
                        icon='delete'
                        label='Remove the element'
                        disabled={!block}
                        onClick={() => picked && remove(picked)}
                    />
                </span>
            </div>
            <div className='labels-body'>
                <Sheet
                    label={label}
                    picked={picked}
                    typeOver={typeOver}
                    hint={upload.busy ? 'Adding the picture…' : 'An empty sheet. Put something on it with Block in the bar above.'}
                    onPick={setPicked}
                    onAdd={(path, at) => {
                        setPicked(path)
                        setMenu(at)
                    }}
                    onPatch={patch}
                    onRemove={remove}
                    onMove={move}
                />
                {upload.input}
                <Panel
                    label={label}
                    name={name}
                    state={changed ? 'not saved' : label.id ? 'saved' : 'new'}
                    copies={copies}
                    block={block && pluginOf(block.type).container ? undefined : block}
                    columns={columnsAt(label.blocks, picked)}
                    place={JSON.stringify(picked)}
                    context={context}
                    onLabel={(change) => setLabel((l) => ({ ...l, ...change }))}
                    onCopies={setCopies}
                    onPatch={set}
                    onColumns={(change) => picked && patch({ at: picked.at }, change)}
                    onPrint={() => setWindow('print')}
                />
            </div>

            {window_ === 'new' && (
                <NewLabel
                    onPick={(template) => void pickTemplate(template)}
                    onClose={() => setWindow(undefined)}
                />
            )}
            {window_ === 'open' && (
                <OpenLabel
                    current={label.id}
                    onOpen={(id) => void open(id)}
                    onRemoved={(id) => id === label.id && setDraft((draft) => ({ label: { ...draft.label, id: undefined }, kept: '' }))}
                    onClose={() => setWindow(undefined)}
                />
            )}
            {window_ === 'save' && (
                <SaveLabel
                    name={label.id ? `${name} copy` : name}
                    busy={saving}
                    onSave={(as) => void save(as)}
                    onClose={() => setWindow(undefined)}
                />
            )}
            {window_ === 'print' && (
                <PrintDialog
                    title={name}
                    source={{
                        preview: () => api.labels.preview(label).then((answer) => answer.picture),
                        print: () => api.labels.print(label, copies),
                        note: `${copies === 1 ? '1 copy' : `${copies} copies`}${dense}`
                    }}
                    onClose={() => setWindow(undefined)}
                />
            )}
            {leaving && (
                <LeaveLabel
                    name={name}
                    busy={saving}
                    onStay={() => setLeaving(undefined)}
                    onLeave={leaving.go}
                    onSaveAndLeave={async () => (await save()) && leaving.go()}
                />
            )}
        </div>
    )
}
