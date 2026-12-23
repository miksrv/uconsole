import React, { useEffect, useState } from 'react'

import { Button, Card, Loading, Notice, SettingRow, Tabs, useToast, WithUnit } from '../../components/ui'
import { api, type SensorsSettings, type SensorsSettingsState } from '../../lib/api'
import { formatDuration, mhzLabel } from '../../lib/format'
import { PRESET_NOTES } from './fields'

const HOPS = [15, 30, 60, 120, 300, 600]
const KEEP = [0, 30, 90, 365] // 0: for good
type Mode = 'one' | 'turns'

/** What to listen to: one frequency, or several in turn; and how long readings are kept (0: for good). */
export const Settings: React.FC<{ running: boolean }> = ({ running }) => {
    const toast = useToast()
    const [state, setState] = useState<SensorsSettingsState>()
    const [draft, setDraft] = useState<SensorsSettings>()
    const [mode, setMode] = useState<Mode>('one')
    const [other, setOther] = useState('')
    const [busy, setBusy] = useState(false)

    const take = (answer: SensorsSettingsState) => {
        setState(answer)
        setDraft(answer.settings)
        setMode(answer.settings.frequencies.length > 1 ? 'turns' : 'one')
    }
    // a failed load stays on the page with a way to ask again, not a toast over "Loading…" for good
    const [error, setError] = useState<string>()
    const load = () => {
        setError(undefined)
        api.sensors.settings().then(take, (e: Error) => setError(e.message))
    }
    useEffect(load, []) // eslint-disable-line react-hooks/exhaustive-deps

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
    // the presets, and whatever else was saved
    const choices = [...new Set([...state.presets, ...saved.frequencies, ...draft.frequencies])].sort((a, b) => a - b)
    const freqs = mode === 'one' ? draft.frequencies.slice(0, 1) : draft.frequencies
    const changed = JSON.stringify([freqs, draft.hop]) !== JSON.stringify([saved.frequencies, saved.hop])
    const otherHz = Math.round(Number(other.replace(',', '.')) * 1e6)
    const otherValid = otherHz >= state.minFreq && otherHz <= state.maxFreq

    // `keep`: only what was saved is taken from the answer, the frequencies being picked stay as they are
    const save = async (patch: Partial<SensorsSettings>, keep = false) => {
        setBusy(true)
        try {
            const answer = await api.sensors.saveSettings(patch)
            if (keep) {
                setState(answer)
                setDraft((d) => (d ? { ...d, ...patch } : answer.settings))
            } else {
                take(answer)
            }
            toast(answer.restarted ? 'Saved. Sensors restarted on the new frequencies.' : 'Saved.')
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    const toggle = (hz: number, on: boolean) => {
        const next = on ? [...draft.frequencies, hz] : draft.frequencies.filter((f) => f !== hz)
        setDraft({ ...draft, frequencies: next.sort((a, b) => a - b) })
    }
    const addOther = () => {
        if (!otherValid) {
            toast(`A frequency between ${state.minFreq / 1e6} and ${state.maxFreq / 1e6} MHz`, 'error')
            return
        }
        setDraft({
            ...draft,
            frequencies: mode === 'one' ? [otherHz] : [...new Set([...draft.frequencies, otherHz])].sort((a, b) => a - b)
        })
        setOther('')
    }

    return (
        <div className='page-scroll stack-cards'>
            <Card
                title='Frequencies'
                icon='sensors'
                color='purple'
                pad={false}
                foot={
                    <div className='row'>
                        <Button
                            variant='primary'
                            disabled={!changed || freqs.length === 0 || (mode === 'turns' && freqs.length < 2)}
                            busy={busy}
                            onClick={() => void save({ frequencies: freqs, hop: draft.hop })}
                        >
                            Save
                        </Button>
                        <span className='dim small'>
                            {mode === 'turns' && freqs.length < 2
                                ? 'Pick two or more, or use one frequency.'
                                : changed && running
                                  ? 'Sensors restarts to take it.'
                                  : `Now: ${saved.frequencies.map(mhzLabel).join(', ')}${saved.frequencies.length > 1 ? `, ${formatDuration(saved.hop)} each` : ''}.`}
                        </span>
                    </div>
                }
            >
                <SettingRow
                    name='Listen to'
                    hint='The dongle hears one frequency at a time. In turn, it moves to the next one after a set time: a transmission sent while it listens elsewhere is missed.'
                >
                    <Tabs
                        label='Frequencies'
                        items={[
                            { value: 'one', label: 'One frequency' },
                            { value: 'turns', label: 'Several in turn' }
                        ]}
                        value={mode}
                        onChange={(next: Mode) => {
                            setMode(next)
                            if (next === 'one') {
                                setDraft({ ...draft, frequencies: draft.frequencies.slice(0, 1) })
                            }
                        }}
                    />
                </SettingRow>
                {choices.map((hz) => (
                    <SettingRow
                        key={hz}
                        label
                        name={mhzLabel(hz)}
                        hint={PRESET_NOTES[hz] ?? 'Your own'}
                        changed={freqs.includes(hz) !== saved.frequencies.includes(hz)}
                    >
                        <input
                            type={mode === 'one' ? 'radio' : 'checkbox'}
                            name='sensor-frequency'
                            aria-label={mhzLabel(hz)}
                            checked={freqs.includes(hz)}
                            onChange={(e) => (mode === 'one' ? setDraft({ ...draft, frequencies: [hz] }) : toggle(hz, e.target.checked))}
                        />
                    </SettingRow>
                ))}
                <SettingRow
                    name='Other frequency'
                    hint={`Any between ${state.minFreq / 1e6} and ${state.maxFreq / 1e6} MHz.`}
                >
                    <span className='input-join sensor-other'>
                        <WithUnit unit='MHz'>
                            <input
                                inputMode='decimal'
                                placeholder='868.3'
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
                            {mode === 'one' ? 'Use' : 'Add'}
                        </Button>
                    </span>
                </SettingRow>
                {mode === 'turns' && (
                    <SettingRow
                        name='Time on each frequency'
                        hint='Longer: fewer misses of sensors that send rarely. Shorter: every frequency is visited more often.'
                        changed={draft.hop !== saved.hop}
                    >
                        <select
                            aria-label='Time on each frequency'
                            value={draft.hop}
                            onChange={(e) => setDraft({ ...draft, hop: Number(e.target.value) })}
                        >
                            {[...new Set([...HOPS, draft.hop])]
                                .sort((a, b) => a - b)
                                .map((s) => (
                                    <option
                                        key={s}
                                        value={s}
                                    >
                                        {formatDuration(s)}
                                    </option>
                                ))}
                        </select>
                    </SettingRow>
                )}
            </Card>

            <Card
                title='History'
                icon='track'
                pad={false}
            >
                <SettingRow
                    name='Keep readings for'
                    hint='Readings are what the charts show. Sensors, every transmission and where it was heard are kept for good (until you forget a sensor).'
                >
                    <select
                        aria-label='Keep readings for'
                        value={saved.keepDays}
                        onChange={(e) => void save({ keepDays: Number(e.target.value) }, true)}
                    >
                        {[...new Set([...KEEP, saved.keepDays])]
                            .sort((a, b) => a - b)
                            .map((d) => (
                                <option
                                    key={d}
                                    value={d}
                                >
                                    {d === 0 ? 'For good' : `${d} days`}
                                </option>
                            ))}
                    </select>
                </SettingRow>
            </Card>
        </div>
    )
}
