import React, { useEffect, useState } from 'react'

import { useDongleCost } from '../../components/ServiceBar'
import { ServiceState } from '../../components/sections'
import { Button, Card, Field, Notice, Switch, Tabs, useConfirm, useToast } from '../../components/ui'
import { api } from '../../lib/api'
import { dateTime, formatBytes } from '../../lib/format'
import { useService } from '../../lib/hub'
import { usePoll } from '../../lib/usePoll'
import { ADSB_IDLE_COST, type Units, useAdsbPrefs } from './util'

const KEEP = [3, 7, 14, 30, 90, 365]

/** The receiver, units, offline data, online lookups and how long the history is kept. */
export const Settings: React.FC = () => {
    const toast = useToast()
    const confirm = useConfirm()
    const [prefs, setPrefs] = useAdsbPrefs()
    const { service, running, busy: serviceBusy, start, stop } = useService('adsb')
    const cost = useDongleCost('adsb', 'ADS-B', ADSB_IDLE_COST)
    // an answer to a save or a download replaces the polled state at once
    // (a download's progress is the only thing here that changes by itself: asked often only while one runs)
    const [fast, setFast] = useState(false)
    const { data, error, setData } = usePoll(api.adsb.settings, fast ? 4000 : 30000)
    const [gain, setGain] = useState<string>()
    const [ppm, setPpm] = useState<string>()
    const [busy, setBusy] = useState<string>()

    const settings = data?.settings
    const gainValue = gain ?? (settings ? String(settings.gain) : 'auto')
    const ppmValue = ppm ?? (settings ? String(settings.ppm) : '0')
    const receiverChanged = settings && (gainValue !== String(settings.gain) || Number(ppmValue) !== settings.ppm)

    const save = async (patch: Parameters<typeof api.adsb.saveSettings>[0], what: string) => {
        setBusy(what)
        try {
            const answer = await api.adsb.saveSettings(patch)
            setData(answer)
            toast(answer.restarted ? 'Saved. The receiver restarted with the new settings.' : 'Saved.')
            return true
        } catch (e) {
            toast((e as Error).message, 'error')
            return false
        } finally {
            setBusy(undefined)
        }
    }

    const saveReceiver = async () => {
        const ok = await save(
            {
                gain: gainValue === 'auto' ? 'auto' : Number(gainValue),
                ppm: Math.round(Number(ppmValue) || 0)
            },
            'receiver'
        )
        if (ok) {
            setGain(undefined)
            setPpm(undefined)
        }
    }

    const download = async (name: string) => {
        setBusy(`data-${name}`)
        try {
            setData(await api.adsb.download(name))
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }

    const removeData = async (name: 'aircraft' | 'airports') => {
        const yes = await confirm({
            title: `Remove the ${data?.data[name].title.toLowerCase()}?`,
            message: 'It can be downloaded again while there is internet.',
            confirm: 'Remove',
            danger: true,
            icon: 'delete'
        })
        if (!yes) {
            return
        }
        try {
            setData(await api.adsb.removeData(name))
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    const forget = async () => {
        const yes = await confirm({
            title: 'Forget the ADS-B history?',
            message: 'Every aircraft heard, its passes and tracks, the range outline and the figures are deleted. Messages in memory stay until a reboot.',
            confirm: 'Forget',
            danger: true,
            icon: 'delete'
        })
        if (!yes) {
            return
        }
        try {
            await api.adsb.forget()
            toast('History forgotten.')
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    const cancelDownload = async () => {
        try {
            await api.adsb.cancelDownload()
        } catch (e) {
            toast((e as Error).message, 'error')
        }
    }

    const dl = data?.download
    const downloading = dl && !dl.done
    useEffect(() => setFast(Boolean(downloading)), [downloading])

    return (
        <div className='page-scroll stack-cards'>
            {error && !data && (
                <Notice
                    tone='error'
                    title='The settings could not be loaded'
                >
                    {error.message}. Trying again by itself.
                </Notice>
            )}
            <Card
                title='Offline data'
                icon='download'
                pad={false}
                foot='Downloaded once while there is internet, then used without it. Aircraft data: tar1090-db (Mictronics database); airports: OurAirports (public domain).'
            >
                {data &&
                    (['aircraft', 'airports'] as const).map((name) => {
                        const set = data.data[name]
                        const mine = dl?.name === name
                        return (
                            <div
                                key={name}
                                className='card-row data-row'
                            >
                                <div className='grow'>
                                    <strong>{set.title}</strong>
                                    <div className='dim small'>{set.note}</div>
                                    <div className='small'>
                                        {mine && downloading ? (
                                            dl.phase === 'import' ? (
                                                'Importing…'
                                            ) : (
                                                `Downloading… ${formatBytes(dl.bytes)}`
                                            )
                                        ) : mine && dl.phase === 'failed' ? (
                                            <span className='tone-red'>Failed: {dl.error}</span>
                                        ) : set.installed ? (
                                            `${(set.rows ?? 0).toLocaleString()} entries · ${formatBytes(set.size)} · updated ${dateTime(set.updated)}`
                                        ) : (
                                            <span className='dim'>Not downloaded</span>
                                        )}
                                    </div>
                                </div>
                                {mine && downloading ? (
                                    <Button onClick={() => void cancelDownload()}>Cancel</Button>
                                ) : (
                                    <>
                                        {set.installed && (
                                            <Button
                                                variant='ghost'
                                                icon='delete'
                                                aria-label={`Remove the ${set.title.toLowerCase()}`}
                                                title='Remove'
                                                onClick={() => void removeData(name)}
                                            />
                                        )}
                                        <Button
                                            icon='download'
                                            disabled={Boolean(downloading)}
                                            busy={busy === `data-${name}`}
                                            onClick={() => void download(name)}
                                        >
                                            {set.installed ? 'Update' : 'Download'}
                                        </Button>
                                    </>
                                )}
                            </div>
                        )
                    })}
            </Card>

            <div className='grid-2'>
                <div className='stack-cards'>
                    <Card
                        title='Receiver'
                        icon='radio'
                        color='sky'
                        aside={
                            service && (
                                <span className='row'>
                                    <ServiceState service={service} />
                                    <Button
                                        size='sm'
                                        busy={serviceBusy}
                                        disabled={!running && !!service.blockedBy}
                                        onClick={() => void (running ? stop() : start())}
                                    >
                                        {running ? 'Stop' : 'Start'}
                                    </Button>
                                </span>
                            )
                        }
                    >
                        <div className='dim small'>
                            readsb decodes 1090 MHz. {cost}
                        </div>
                        <div className='grid-2'>
                            <Field
                                label='Gain'
                                hint='Auto suits most places. Near an airport, lower it if there are many strong signals (Stats).'
                            >
                                <select
                                    value={gainValue}
                                    onChange={(e) => setGain(e.target.value)}
                                >
                                    <option value='auto'>Auto</option>
                                    {data?.gains.map((g) => (
                                        <option
                                            key={g}
                                            value={String(g)}
                                        >
                                            {g} dB
                                        </option>
                                    ))}
                                </select>
                            </Field>
                            <Field
                                label='Frequency correction'
                                hint='ppm; 0 for a dongle with a TCXO.'
                            >
                                <input
                                    type='number'
                                    min={-200}
                                    max={200}
                                    value={ppmValue}
                                    onChange={(e) => setPpm(e.target.value)}
                                />
                            </Field>
                        </div>
                        <div className='row'>
                            <Button
                                variant='primary'
                                disabled={!receiverChanged}
                                busy={busy === 'receiver'}
                                onClick={() => void saveReceiver()}
                            >
                                Save
                            </Button>
                            {running && receiverChanged && <span className='dim small'>The receiver restarts to take it.</span>}
                        </div>
                    </Card>

                    <Card
                        title='Online lookups'
                        icon='network'
                        aside={
                            settings && (
                                <Switch
                                    on={settings.online}
                                    busy={busy === 'online'}
                                    label='Online lookups'
                                    onChange={(online) => void save({ online }, 'online')}
                                />
                            )
                        }
                    >
                        <div className='small'>
                            With internet, the picked aircraft gets a photo from planespotters.net or airport-data.com and its route from adsbdb.com. Only the address and callsign
                            of an aircraft you open are sent. Answers are kept, so what was looked up once works offline; photos are not stored.
                        </div>
                    </Card>
                </div>
                <div className='stack-cards'>
                    <Card
                        title='Display'
                        icon='screen'
                    >
                        <Field
                            label='Units'
                            hint='Aviation: feet, knots, nautical miles. Metric: metres, km/h, kilometres.'
                        >
                            <Tabs
                                label='Units'
                                items={[
                                    { value: 'aviation', label: 'Aviation' },
                                    { value: 'metric', label: 'Metric' }
                                ]}
                                value={prefs.units}
                                onChange={(units: Units) => setPrefs({ units })}
                            />
                        </Field>
                        <div className='dim small'>Stored in this browser. Layers and trails are chosen on the map.</div>
                    </Card>

                    <Card
                        title='History'
                        icon='track'
                    >
                        <Field
                            label='Keep tracks for'
                            hint={`Aircraft, passes and figures are kept for good. Messages stay in memory for ${data?.packetsHours ?? 3} hours and are gone after a reboot.`}
                        >
                            <select
                                value={settings?.keepDays ?? 14}
                                onChange={(e) => void save({ keepDays: Number(e.target.value) }, 'keep')}
                            >
                                {KEEP.map((d) => (
                                    <option
                                        key={d}
                                        value={d}
                                    >
                                        {d} days
                                    </option>
                                ))}
                            </select>
                        </Field>
                        <div>
                            <Button
                                icon='delete'
                                onClick={() => void forget()}
                            >
                                Forget history
                            </Button>
                        </div>
                    </Card>
                </div>
            </div>
        </div>
    )
}
