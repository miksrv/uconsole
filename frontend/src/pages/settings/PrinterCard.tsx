import React, { useCallback, useEffect, useState } from 'react'

import { Button, Card, Dialog, Empty, Loading, Notice, SettingRow, Switch, useConfirm, useToast } from '../../components/ui'
import { api, type PrinterFound, type PrinterState, type TeletypeState } from '../../lib/api'
import { timeAgo } from '../../lib/format'
import { useHub } from '../../lib/hub'
import { printedText } from '../../lib/print'

/** What is known of the printer from the last contact with it, in one line. */
const stateLine = ({ on, last }: PrinterState): string => {
    if (!on) {
        return 'Off: nothing of printing is shown or run.'
    }
    if (!last) {
        return 'Not asked yet.'
    }
    const battery = last.percent === null ? undefined : `Battery ${last.percent} %${last.low ? ', charge it' : ''}`
    const answer = last.ok ? `answered ${timeAgo(last.time)}` : `did not answer ${timeAgo(last.time)}`
    const line = [battery, answer].filter(Boolean).join(' · ')
    return line[0].toUpperCase() + line.slice(1)
}

/**
 * The search for a printer and the pairing with it: done once. The search starts with the window, so the
 * only thing to do is to pick the printer.
 */
const AddPrinter: React.FC<{ onClose: () => void; onAdded: (printer: PrinterState) => void }> = ({ onClose, onAdded }) => {
    const toast = useToast()
    const [found, setFound] = useState<PrinterFound[]>()
    const [failed, setFailed] = useState<string>()
    const [searching, setSearching] = useState(false)
    const [everything, setEverything] = useState(false)
    const [adding, setAdding] = useState<string>()

    const search = useCallback(async () => {
        setSearching(true)
        setFailed(undefined)
        try {
            setFound((await api.printer.search()).devices)
        } catch (e) {
            setFailed((e as Error).message)
        } finally {
            setSearching(false)
        }
    }, [])
    useEffect(() => {
        void search()
    }, [search])

    const add = async (device: PrinterFound) => {
        setAdding(device.address)
        setFailed(undefined)
        try {
            onAdded(await api.printer.add(device.address, device.name))
            toast(`${device.name} added.`)
            onClose()
        } catch (e) {
            setFailed((e as Error).message)
        } finally {
            setAdding(undefined)
        }
    }

    const printers = found?.filter((d) => d.printer) ?? []
    const others = (found?.length ?? 0) - printers.length
    const list = everything ? (found ?? []) : printers
    return (
        <Dialog
            title='Add a printer'
            icon='printer'
            color='gray'
            onClose={onClose}
            foot={
                <>
                    <span className='grow'>
                        {others > 0 && !everything && (
                            <Button
                                variant='ghost'
                                onClick={() => setEverything(true)}
                            >
                                Show {others} more
                            </Button>
                        )}
                    </span>
                    <Button
                        icon='refresh'
                        busy={searching}
                        disabled={!!adding}
                        onClick={() => void search()}
                    >
                        Search again
                    </Button>
                </>
            }
        >
            {failed && (
                <div className='modal-body'>
                    <Notice tone='error'>{failed}</Notice>
                </div>
            )}
            {!found && searching && (
                <div className='modal-body'>
                    <Loading>Searching. Switch the printer on and put it next to the uConsole.</Loading>
                </div>
            )}
            {found && list.length === 0 && (
                <div className='modal-body'>
                    <Empty inline>No printer found. Is it on and near? A printer connected to a phone does not show up.</Empty>
                </div>
            )}
            <div className='modal-list'>
                {list.map((device) => (
                    <SettingRow
                        key={device.address}
                        name={device.name}
                        hint={[device.signal === null ? undefined : `${device.signal} dBm`, device.paired ? 'paired before' : undefined].filter(Boolean).join(' · ')}
                    >
                        <Button
                            icon='add'
                            busy={adding === device.address}
                            disabled={!!adding || searching}
                            onClick={() => void add(device)}
                        >
                            Add
                        </Button>
                    </SettingRow>
                ))}
            </div>
        </Dialog>
    )
}

/**
 * The thermal printer (hub/printer.py): the only place where printing shows before a printer is added.
 * Once one is added and on, the Print buttons appear on the pages; they stay while the printer itself is
 * switched off or away.
 */
const EVENTS: { key: 'radio' | 'alerts' | 'quakes' | 'mesh'; name: string; hint?: string }[] = [
    { key: 'radio', name: 'NOAA Weather Alerts' },
    { key: 'alerts', name: 'Weather alerts here' },
    { key: 'quakes', name: 'Earthquakes nearby' },
    { key: 'mesh', name: 'Meshtastic messages', hint: 'The chats that notify.' }
]

/**
 * The teletype: the events that print the moment they come. Every switch is saved as it is turned. Off until the
 * user turns it on: nothing else prints by itself.
 */
const Teletype: React.FC<{ onClose: () => void; onChange: (state: TeletypeState) => void }> = ({ onClose, onChange }) => {
    const toast = useToast()
    const [state, setState] = useState<TeletypeState>()
    const [failed, setFailed] = useState<string>()
    useEffect(() => {
        api.printer.teletype().then(setState, (e: Error) => setFailed(e.message))
    }, [])
    const set = (patch: Parameters<typeof api.printer.setTeletype>[0]) => {
        // shown at once, put right by the answer
        setState((now) => now && { ...now, ...patch })
        api.printer.setTeletype(patch).then(
            (saved) => {
                setState(saved)
                onChange(saved)
            },
            (e: Error) => {
                toast(e.message, 'error')
                api.printer.teletype().then(setState, () => undefined)
            }
        )
    }
    return (
        <Dialog
            title='Teletype'
            icon='bell'
            onClose={onClose}
            aside={
                state && (
                    <Switch
                        label='Teletype'
                        on={state.on}
                        onChange={(on) => set({ on })}
                    />
                )
            }
            foot={<Button onClick={onClose}>Done</Button>}
        >
            {failed ? (
                <Notice tone='error'>{failed}</Notice>
            ) : !state ? (
                <Loading />
            ) : (
                <div className={state.on ? undefined : 'teletype-off'}>
                    {EVENTS.map((event) => (
                        <SettingRow
                            key={event.key}
                            name={event.name}
                            hint={event.hint}
                        >
                            <Switch
                                bare
                                label={event.name}
                                on={state[event.key]}
                                disabled={!state.on}
                                onChange={(on) => set({ [event.key]: on })}
                            />
                        </SettingRow>
                    ))}
                    <div className='dim small teletype-note'>
                        {state.perHour} strips an hour at most.
                        {state.missed > 0 && ` Not printed since the last strip: ${state.missed}.`}
                    </div>
                </div>
            )}
        </Dialog>
    )
}

export const PrinterCard: React.FC = () => {
    const hub = useHub()
    const toast = useToast()
    const confirm = useConfirm()
    const [busy, setBusy] = useState<'on' | 'check' | 'test' | 'remove'>()
    const [adding, setAdding] = useState(false)
    const [teletype, setTeletype] = useState<TeletypeState>()
    // asked for by its address (`#/settings/printer`, the "Teletype on" of Overview): the card comes into view
    const known = hub.printer !== undefined
    useEffect(() => {
        if (window.location.hash === '#/settings/printer') {
            document.querySelector('.printer-card')?.scrollIntoView({ block: 'start' })
        }
    }, [known])
    const [choosing, setChoosing] = useState(false)
    const printer = hub.printer
    const shown = !!printer?.added && printer.on
    useEffect(() => {
        if (shown) {
            api.printer.teletype().then(setTeletype, () => undefined)
        }
    }, [shown])

    const run = async (what: NonNullable<typeof busy>, action: () => Promise<string | void>) => {
        setBusy(what)
        try {
            const said = await action()
            if (said) {
                toast(said)
            }
        } catch (e) {
            toast((e as Error).message, 'error')
            // what the failed contact left (did not answer, when)
            hub.refreshPrinter()
        } finally {
            setBusy(undefined)
        }
    }
    const remove = async () => {
        const sure = await confirm({
            title: 'Remove the printer?',
            message: `${printer?.name ?? 'The printer'} is forgotten and everything about printing leaves the interface.`,
            confirm: 'Remove',
            danger: true,
            icon: 'delete'
        })
        if (sure) {
            await run('remove', async () => hub.setPrinter(await api.printer.remove()))
        }
    }

    const test = async () => {
        const sure = await confirm({
            title: 'Print a test strip?',
            message: `${printer?.name ?? 'The printer'} prints a very short strip. Switch it on first.`,
            confirm: 'Print',
            icon: 'printer'
        })
        if (sure) {
            await run('test', async () => {
                const result = await api.printer.test()
                hub.refreshPrinter()
                return printedText(result)
            })
        }
    }

    return (
        <Card
            title='Printer'
            icon='printer'
            className='printer-card'
            color='gray'
            pad={false}
            aside={
                printer?.added && (
                    <Switch
                        label='Printing'
                        on={printer.on}
                        busy={busy === 'on'}
                        disabled={!!busy}
                        onChange={(on) => void run('on', async () => hub.setPrinter(await api.printer.on(on)))}
                    />
                )
            }
        >
            {!printer?.added ? (
                <SettingRow
                    name='Thermal printer'
                    hint='A Bluetooth CTP500. Added once, then every page gets its Print button.'
                >
                    <Button
                        icon='add'
                        disabled={!printer}
                        onClick={() => setAdding(true)}
                    >
                        Add
                    </Button>
                </SettingRow>
            ) : (
                // one line: the printer, what is known of it, and the three things to do with it (icons alone on a phone)
                <SettingRow
                    name={printer.name}
                    hint={stateLine(printer)}
                >
                    <span className='row'>
                        {printer.on && (
                            <Button
                                icon='refresh'
                                aria-label='Ask the printer'
                                title='Ask the printer'
                                busy={busy === 'check'}
                                disabled={!!busy}
                                onClick={() => void run('check', async () => hub.setPrinter(await api.printer.check()))}
                            />
                        )}
                        {printer.on && (
                            <Button
                                icon={teletype?.on ? 'bell' : 'bellOff'}
                                aria-label='Teletype'
                                title={teletype?.on ? 'Teletype is on: chosen events print as they come' : 'Teletype: print chosen events as they come'}
                                disabled={!!busy}
                                onClick={() => setChoosing(true)}
                            >
                                <span className='desktop-only'>Teletype</span>
                            </Button>
                        )}
                        {printer.on && (
                            <Button
                                icon='printer'
                                aria-label='Test print'
                                title='Print a very short strip'
                                busy={busy === 'test'}
                                disabled={!!busy}
                                onClick={() => void test()}
                            >
                                <span className='desktop-only'>Test</span>
                            </Button>
                        )}
                        <Button
                            variant='danger'
                            icon='delete'
                            aria-label='Remove the printer'
                            title='Remove the printer'
                            busy={busy === 'remove'}
                            disabled={!!busy}
                            onClick={() => void remove()}
                        >
                            <span className='desktop-only'>Remove</span>
                        </Button>
                    </span>
                </SettingRow>
            )}
            {choosing && (
                <Teletype
                    onClose={() => setChoosing(false)}
                    onChange={setTeletype}
                />
            )}
            {adding && (
                <AddPrinter
                    onClose={() => setAdding(false)}
                    onAdded={hub.setPrinter}
                />
            )}
        </Card>
    )
}
