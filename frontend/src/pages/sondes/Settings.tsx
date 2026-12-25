import React, { useEffect, useState } from 'react'

import { Button, Card, Empty, Loading, Notice, SettingRow, Switch, useToast, WithUnit } from '../../components/ui'
import { api, type SondeSamples, type SondeSite, type SondesSettings, type SondesSettingsState } from '../../lib/api'
import { dateOnly, mhzLabel } from '../../lib/format'
import { useLocate } from '../../lib/useLocate'
import { Samples } from './Samples'
import { formatBearing, formatDistance, formatHeight, launchTimes, siteName } from './util'

const GAINS = [20, 30, 35, 40, 45, 49.6]

const siteLine = (site: SondeSite): string =>
    [
        site.dist !== undefined && `${formatDistance(site.dist)} ${formatBearing(site.bearing)}`,
        site.models.join(', '),
        site.hours.length > 0 && `launches about ${launchTimes(site.hours)}`
    ]
        .filter(Boolean)
        .join(' · ')

/**
 * What to listen to: the frequencies of the launch sites around (from the reference list, by the saved
 * position) or any other, and whether the whole band is searched for sondes on other frequencies.
 */
export const Settings: React.FC<{ running: boolean }> = ({ running }) => {
    const toast = useToast()
    const [state, setState] = useState<SondesSettingsState>()
    const [draft, setDraft] = useState<SondesSettings>()
    const [other, setOther] = useState('')
    const [busy, setBusy] = useState(false)
    const [updating, setUpdating] = useState(false)
    // a new position: the sites around are asked for again, what is being picked stays
    const { busy: locating, locate } = useLocate(() => void api.sondes.settings().then(setState, () => undefined))

    const take = (answer: SondesSettingsState) => {
        setState(answer)
        setDraft(answer.settings)
    }
    // a failed load stays on the page with a way to ask again, not a toast over "Loading…" for good
    const [error, setError] = useState<string>()
    const load = () => {
        setError(undefined)
        api.sondes.settings().then(take, (e: Error) => setError(e.message))
    }
    useEffect(load, []) // eslint-disable-line react-hooks/exhaustive-deps
    // the raw signal kept so far
    const [files, setFiles] = useState<SondeSamples[]>([])
    const loadFiles = () => void api.sondes.samples().then(setFiles, () => undefined)
    useEffect(loadFiles, [])

    if (!state || !draft) {
        return (
            <div className='page-scroll column'>
                {error ? (
                    <Notice
                        tone='error'
                        title='The settings could not be loaded'
                        action={
                            <Button
                                icon='refresh'
                                onClick={load}
                            >
                                Try again
                            </Button>
                        }
                    >
                        {error}
                    </Notice>
                ) : (
                    <Loading pane />
                )}
            </div>
        )
    }
    const saved = state.settings
    // whose frequency it is: the nearest site that uses it
    const owner = (hz: number) => state.sites.find((site) => site.frequencies.includes(hz))
    const known = state.sites.flatMap((site) => site.frequencies)
    const choices = [...new Set([...known, ...saved.frequencies, ...draft.frequencies])].sort((a, b) => a - b)
    const changed = JSON.stringify([draft.frequencies, draft.scan]) !== JSON.stringify([saved.frequencies, saved.scan])
    const nothing = draft.frequencies.length === 0 && !draft.scan
    const otherHz = Math.round(Number(other.replace(',', '.')) * 1e6)
    const otherValid = otherHz >= state.minFreq && otherHz <= state.maxFreq

    // `keep`: only what was saved is taken from the answer, the frequencies being picked stay as they are
    const save = async (patch: Partial<SondesSettings>, keep = false) => {
        setBusy(true)
        try {
            const answer = await api.sondes.saveSettings(patch)
            if (keep) {
                setState(answer)
                setDraft((d) => (d ? { ...d, ...patch } : answer.settings))
            } else {
                take(answer)
            }
            toast(answer.restarted ? 'Saved. Sondes restarted to take it.' : 'Saved.')
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    const updateSites = async () => {
        setUpdating(true)
        try {
            const answer = await api.sondes.updateSites()
            setState(answer)
            toast(`The list is up to date: ${answer.sitesTotal.toLocaleString()} launch sites.`)
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setUpdating(false)
        }
    }

    const toggle = (hz: number, on: boolean) => {
        const next = on ? [...draft.frequencies, hz] : draft.frequencies.filter((f) => f !== hz)
        if (next.length > state.maxFrequencies) {
            toast(`At most ${state.maxFrequencies} frequencies`, 'error')
            return
        }
        setDraft({ ...draft, frequencies: [...new Set(next)].sort((a, b) => a - b) })
    }
    const addOther = () => {
        if (!otherValid) {
            toast(`A frequency between ${state.minFreq / 1e6} and ${state.maxFreq / 1e6} MHz`, 'error')
            return
        }
        toggle(Math.round(otherHz / 1000) * 1000, true)
        setOther('')
    }

    return (
        <div className='page-scroll stack-cards'>
            <Card
                title='What to listen to'
                icon='sonde'
                color='blue'
                pad={false}
                foot={
                    <div className='row'>
                        <Button
                            variant='primary'
                            disabled={!changed || nothing}
                            busy={busy}
                            onClick={() => void save({ frequencies: draft.frequencies, scan: draft.scan })}
                        >
                            Save
                        </Button>
                        <span className='dim small'>
                            {nothing
                                ? 'Pick a frequency or switch the search on.'
                                : changed && running
                                  ? 'Sondes restarts to take it.'
                                  : `Now: ${[...saved.frequencies.map(mhzLabel), ...(saved.scan ? ['the whole band'] : [])].join(', ')}.`}
                        </span>
                    </div>
                }
            >
                <SettingRow
                    name='Search the band'
                    hint='Looks through 400 to 406 MHz, the band of weather balloons everywhere in the world, every few seconds and listens to every signal that looks like a sonde. Needs no list of frequencies.'
                    changed={draft.scan !== saved.scan}
                >
                    <Switch
                        label='Search the band'
                        on={draft.scan}
                        onChange={(on) => setDraft({ ...draft, scan: on })}
                    />
                </SettingRow>
                {choices.map((hz) => {
                    const site = owner(hz)
                    return (
                        <SettingRow
                            key={hz}
                            label
                            name={mhzLabel(hz)}
                            hint={site ? siteName(site) : 'Your own'}
                            changed={draft.frequencies.includes(hz) !== saved.frequencies.includes(hz)}
                        >
                            <input
                                type='checkbox'
                                aria-label={mhzLabel(hz)}
                                checked={draft.frequencies.includes(hz)}
                                onChange={(e) => toggle(hz, e.target.checked)}
                            />
                        </SettingRow>
                    )
                })}
                <SettingRow
                    name='Other frequency'
                    hint={`Any between ${state.minFreq / 1e6} and ${state.maxFreq / 1e6} MHz. A chosen frequency is listened to every round, also when its signal is too weak to stand out in the search.`}
                >
                    <span className='input-join sensor-other'>
                        <WithUnit unit='MHz'>
                            <input
                                inputMode='decimal'
                                placeholder='404.0'
                                aria-label='Other frequency, MHz'
                                value={other}
                                onChange={(e) => setOther(e.target.value)}
                                onKeyDown={(e) => e.key === 'Enter' && addOther()}
                            />
                        </WithUnit>
                        <Button
                            icon='add'
                            disabled={!other}
                            onClick={addOther}
                        >
                            Add
                        </Button>
                    </span>
                </SettingRow>
            </Card>

            <Card
                title='Launch sites around'
                icon='location'
                pad={false}
                foot={
                    <div className='row wrap'>
                        <Button
                            size='sm'
                            icon='locate'
                            busy={locating}
                            title='Ask the GPS where the uConsole is now and show the launch sites around that place'
                            onClick={() => void locate()}
                        >
                            {locating ? 'Asking the GPS…' : 'Where am I'}
                        </Button>
                        <Button
                            size='sm'
                            icon='download'
                            busy={updating}
                            title='Fetch the whole list from SondeHub. Nothing about the position is sent.'
                            onClick={() => void updateSites()}
                        >
                            Update the list
                        </Button>
                        <span className='dim small'>
                            {state.sitesTotal.toLocaleString()} sites of the world
                            {state.sitesUpdated ? `, updated ${dateOnly(state.sitesUpdated)}` : ''}
                            {' · '}
                            <a
                                href='https://sondehub.org'
                                target='_blank'
                                rel='noopener noreferrer'
                                title='The list is by SondeHub and its contributors, licence CC BY-SA 2.0'
                            >
                                SondeHub
                            </a>
                            , CC BY-SA 2.0
                        </span>
                    </div>
                }
            >
                {state.sites.length === 0 ? (
                    <Empty inline>
                        {state.located
                            ? 'No launch site within 400 km in the reference list. The band search still finds a sonde that comes by.'
                            : 'The position of the uConsole is not known yet: ask the GPS or enter one (Overview, GPS) to see the launch sites around.'}
                    </Empty>
                ) : (
                    state.sites.map((site) => (
                        <SettingRow
                            key={site.id}
                            name={siteName(site)}
                            hint={[siteLine(site), site.burst ? `bursts at about ${formatHeight(site.burst)}` : ''].filter(Boolean).join(' · ')}
                        >
                            <span className='dim small nowrap'>
                                {site.frequencies.length ? site.frequencies.map(mhzLabel).join(', ') : 'frequency not listed'}
                            </span>
                        </SettingRow>
                    ))
                )}
            </Card>

            <Card
                title='Receiver'
                icon='radio'
                pad={false}
            >
                <SettingRow
                    name='Gain'
                    hint='Of the dongle’s tuner. Higher hears a weaker sonde; too high and a strong signal nearby drowns it.'
                >
                    <WithUnit unit='dB'>
                        <select
                            aria-label='Gain'
                            value={saved.gain}
                            disabled={busy}
                            onChange={(e) => void save({ gain: Number(e.target.value) }, true)}
                        >
                            {[...new Set([...GAINS, saved.gain])]
                                .sort((a, b) => a - b)
                                .map((gain) => (
                                    <option
                                        key={gain}
                                        value={gain}
                                    >
                                        {gain}
                                    </option>
                                ))}
                        </select>
                    </WithUnit>
                </SettingRow>
            </Card>

            <Card
                title='Raw signal'
                icon='record'
                pad={false}
            >
                <SettingRow
                    label
                    name='Keep the raw signal'
                    hint='The samples of every moment with a signal are stored on the uConsole (about 700 MB an hour, up to 3 GB a run), to look into a sonde that was heard but not decoded. A flight’s page offers what was kept of it. Off for everyday use.'
                >
                    <Switch
                        label='Keep the raw signal'
                        on={saved.keepSamples}
                        disabled={busy}
                        onChange={(on) => void save({ keepSamples: on }, true)}
                    />
                </SettingRow>
                <Samples
                    files={files}
                    flights
                    onDeleted={loadFiles}
                />
            </Card>
        </div>
    )
}
