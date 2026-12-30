import React, { useEffect, useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, Dialog, Empty, Loading, useConfirm, useToast } from '../../components/ui'
import { api, type LabelSummary } from '../../lib/api'
import { timeAgo } from '../../lib/format'

import { type Template, TEMPLATES } from './templates'

/** The beginnings a label can be started from: a list that scrolls, a line each, as the saved labels are listed. */
export const NewLabel: React.FC<{ onPick: (template: Template) => void; onClose: () => void }> = ({ onPick, onClose }) => (
    <Dialog
        title='New label'
        icon='label'
        className='label-new'
        onClose={onClose}
    >
        <div className='label-saved'>
            {TEMPLATES.map((template) => (
                <div
                    key={template.key}
                    className='label-saved-row'
                >
                    <button
                        type='button'
                        className='label-begin'
                        onClick={() => onPick(template)}
                    >
                        <Icon
                            name={template.icon}
                            size={18}
                        />
                        <span>
                            <span className='label-saved-name'>{template.name}</span>
                            <span className='dim small'>{template.hint}</span>
                        </span>
                    </button>
                </div>
            ))}
        </div>
    </Dialog>
)

/** The saved labels: open one, or delete it. */
export const OpenLabel: React.FC<{ current?: string; onOpen: (id: string) => void; onRemoved: (id: string) => void; onClose: () => void }> = ({
    current,
    onOpen,
    onRemoved,
    onClose
}) => {
    const toast = useToast()
    const confirm = useConfirm()
    const [list, setList] = useState<LabelSummary[]>()
    useEffect(() => {
        api.labels.list().then(setList, (e: Error) => {
            toast(e.message, 'error')
            setList([])
        })
        // asked once, when the window opens
    }, [])
    const remove = async (label: LabelSummary) => {
        if (
            !(await confirm({
                title: `Delete "${label.name}"?`,
                message: 'The saved label is deleted from the uConsole.',
                confirm: 'Delete',
                danger: true
            }))
        ) {
            return
        }
        try {
            setList(await api.labels.remove(label.id))
            onRemoved(label.id)
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }
    return (
        <Dialog
            title='Open a label'
            icon='open'
            onClose={onClose}
        >
            {!list ? (
                <Loading />
            ) : list.length === 0 ? (
                <Empty>Nothing is saved yet. Save keeps the label of the page on the uConsole.</Empty>
            ) : (
                <div className='label-saved'>
                    {list.map((label) => (
                        <div
                            key={label.id}
                            className={`label-saved-row${label.id === current ? ' current' : ''}`}
                        >
                            <button
                                type='button'
                                onClick={() => onOpen(label.id)}
                            >
                                <span className='label-saved-name'>{label.name}</span>
                                <span className='dim small'>
                                    {label.blocks} {label.blocks === 1 ? 'element' : 'elements'} · {timeAgo(label.updated)}
                                    {label.id === current && ' · open now'}
                                </span>
                            </button>
                            <Button
                                size='sm'
                                variant='ghost'
                                icon='delete'
                                aria-label={`Delete ${label.name}`}
                                onClick={() => void remove(label)}
                            />
                        </div>
                    ))}
                </div>
            )}
        </Dialog>
    )
}

/** Under which name to save. */
export const SaveLabel: React.FC<{ name: string; busy: boolean; onSave: (name: string) => void; onClose: () => void }> = ({
    name: first,
    busy,
    onSave,
    onClose
}) => {
    const [name, setName] = useState(first)
    return (
        <Dialog
            title='Save the label'
            icon='save'
            onClose={onClose}
            foot={
                <>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant='primary'
                        icon='save'
                        busy={busy}
                        disabled={!name.trim()}
                        onClick={() => onSave(name.trim())}
                    >
                        Save
                    </Button>
                </>
            }
        >
            <form
                className='label-block-body'
                onSubmit={(e) => {
                    e.preventDefault()
                    if (name.trim() && !busy) {
                        onSave(name.trim())
                    }
                }}
            >
                <label className='field'>
                    <span className='field-label'>Name</span>
                    <input
                        type='text'
                        value={name}
                        maxLength={60}
                        autoFocus
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => setName(e.target.value)}
                    />
                </label>
            </form>
        </Dialog>
    )
}

/** Leaving the page with work that is not saved. */
export const LeaveLabel: React.FC<{ name: string; busy: boolean; onStay: () => void; onLeave: () => void; onSaveAndLeave: () => void }> = ({
    name,
    busy,
    onStay,
    onLeave,
    onSaveAndLeave
}) => (
    <Dialog
        title='The label is not saved'
        icon='label'
        onClose={onStay}
        foot={
            <>
                <Button onClick={onStay}>Stay</Button>
                <Button onClick={onLeave}>Leave</Button>
                <Button
                    variant='primary'
                    icon='save'
                    busy={busy}
                    onClick={onSaveAndLeave}
                >
                    Save
                </Button>
            </>
        }
    >
        <div className='label-block-body'>
            "{name}" has changes that are not saved. It stays on this page as it is until another label is started; saved, it is kept on the
            uConsole and can be opened from any device.
        </div>
    </Dialog>
)
