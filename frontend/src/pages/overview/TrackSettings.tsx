import React, { useEffect, useState } from 'react'

import { useDongleCost } from '../../components/ServiceBar'
import { Button, Dialog, Field, Loading, Notice, SettingGroup, SettingRow, Switch, Tabs, useToast } from '../../components/ui'
import { api, type SurveyTarget, type TrackSettings as Settings, type TrackSettingsState } from '../../lib/api'
import { formatDuration, mhzLabel } from '../../lib/format'
import { useHub } from '../../lib/hub'
import { MyBluetooth } from './MyBluetooth'

const WALK = 1.4 // m/s
const same = (a: SurveyTarget, b: SurveyTarget) => a.from === b.from && a.to === b.to
const range = (t: SurveyTarget) =>
    t.to - t.from < 1e6
        ? `${mhzLabel((t.from + t.to) / 2)}, ${Math.round((t.to - t.from) / 1e3)} kHz wide`
        : `${+(t.from / 1e6).toFixed(3)} to ${mhzLabel(t.to)}`

/**
 * What a track records besides the position. Saved on the uConsole: a start from this page, the map
 * or the desktop widget records the same things.
 */
export const TrackSettings: React.FC<{ onClose: () => void }> = ({ onClose }) => {
    const toast = useToast()
    const hub = useHub()
    const [state, setState] = useState<TrackSettingsState>()
    const [draft, setDraft] = useState<Settings>()
    const [busy, setBusy] = useState(false)
    const [freq, setFreq] = useState('')
    const [width, setWidth] = useState('')
    const [failed, setFailed] = useState<string>()
    const service = draft?.radio === 'sensors' ? 'sensors' : 'survey'
    const cost = useDongleCost(service, service === 'sensors' ? 'Sensors' : 'the track', '')

    useEffect(() => {
        api.tracks.settings().then(
            (answer) => {
                setState(answer)
                setDraft(answer.settings)
            },
            (e: Error) => setFailed(e.message)
        )
    }, []) // eslint-disable-line react-hooks/exhaustive-deps

    if (!state || !draft) {
        return (
            <Dialog
                title='What a track records'
                icon='track'
                color='teal'
                wide
                className='track-settings-dialog'
                onClose={onClose}
            >
                <div className='modal-body'>{failed ? <Notice tone='error'>{failed}</Notice> : <Loading />}</div>
            </Dialog>
        )
    }

    const set = (patch: Partial<Settings>) => setDraft({ ...draft, ...patch })
    const changed = JSON.stringify(draft) !== JSON.stringify(state.settings)
    // the presets, then whatever else was added by hand
    const choices: (SurveyTarget & { note?: string })[] = [
        ...state.presets,
        ...[...state.settings.targets, ...draft.targets].filter(
            (t, i, all) => !state.presets.some((p) => same(p, t)) && all.findIndex((x) => same(x, t)) === i
        )
    ]
    const steps = (t: SurveyTarget) => Math.max(1, Math.ceil((t.to - t.from) / state.spanHz))
    const round = draft.targets.reduce((sum, t) => sum + steps(t), 0) * state.stepSeconds
    const every = Math.max(round, state.writeSeconds)
    const sensors = hub.services?.find((s) => s.id === 'sensors')
    const blockedBy = hub.services?.find((s) => s.id === service)?.blockedBy

    const toggle = (target: SurveyTarget, on: boolean) =>
        set({
            targets: on ? [...draft.targets, { name: target.name, from: target.from, to: target.to }] : draft.targets.filter((t) => !same(t, target))
        })

    const add = () => {
        const centre = Number(freq.replace(',', '.')) * 1e6
        const span = (Number(width.replace(',', '.')) || 25) * 1e3
        const target = { name: mhzLabel(centre), from: Math.round(centre - span / 2), to: Math.round(centre + span / 2) }
        if (!(target.from >= state.minHz && target.to <= state.maxHz)) {
            toast(`A frequency between ${state.minHz / 1e6} and ${state.maxHz / 1e6} MHz`, 'error')
            return
        }
        if (span > state.maxWidthHz) {
            toast(`At most ${state.maxWidthHz / 1e6} MHz wide`, 'error')
            return
        }
        if (!draft.targets.some((t) => same(t, target))) {
            set({ targets: [...draft.targets, target] })
        }
        setFreq('')
        setWidth('')
    }

    const save = async () => {
        setBusy(true)
        try {
            const answer = await api.tracks.saveSettings(draft)
            setState(answer)
            setDraft(answer.settings)
            answer.notes?.forEach((note) => toast(note))
            toast(answer.recording ? 'Saved. The track being recorded takes it now.' : 'Saved.')
            onClose()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog
            title='What a track records'
            icon='track'
            color='teal'
            wide
            className='track-settings-dialog'
            onClose={onClose}
            foot={
                <>
                    <span className='dim small grow'>
                        {state.recording
                            ? 'A track is being recorded: changes apply at once.'
                            : 'Used by every start: here, on the map, on the desktop.'}
                    </span>
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant='primary'
                        disabled={!changed || (draft.radio === 'survey' && draft.targets.length === 0)}
                        busy={busy}
                        onClick={() => void save()}
                    >
                        Save
                    </Button>
                </>
            }
        >
            <div className='modal-body track-settings'>
                <div className='dim small setting-note track-always'>
                    Always recorded: position and GPS quality every {state.intervals.gps} s, mesh packets while Meshtastic runs.
                </div>
                <SettingGroup title='Around'>
                    <SettingRow
                        label
                        name='Wi-Fi networks'
                        hint={`Every ${state.intervals.wifi} s, with signal. Paused while the hotspot is on.`}
                        changed={draft.wifi !== state.settings.wifi}
                    >
                        <Switch
                            label='Wi-Fi networks'
                            on={draft.wifi}
                            onChange={(wifi) => set({ wifi })}
                        />
                    </SettingRow>
                    <SettingRow
                        label
                        name='Bluetooth devices'
                        hint={`Every ${state.intervals.bluetooth} s, with signal. Turned on for the track if off.`}
                        changed={draft.bluetooth !== state.settings.bluetooth}
                    >
                        <Switch
                            label='Bluetooth devices'
                            on={draft.bluetooth}
                            onChange={(bluetooth) => set({ bluetooth })}
                        />
                    </SettingRow>
                </SettingGroup>
                <MyBluetooth />
                <SettingGroup title='SDR dongle'>
                    <div className='dim small'>The track takes the dongle at its start and gives it back at its end.</div>
                    <Tabs
                        label='SDR dongle'
                        items={[
                            { value: 'off', label: 'Leave as is' },
                            { value: 'sensors', label: 'Sensors' },
                            { value: 'survey', label: 'Radio survey' }
                        ]}
                        value={draft.radio}
                        onChange={(radio: Settings['radio']) => set({ radio })}
                    />
                    {draft.radio !== 'off' && (blockedBy || cost) && (
                        <Notice tone={blockedBy ? 'warn' : 'info'}>
                            {blockedBy
                                ? `The SDR dongle is in use by ${blockedBy} on the desktop: a track started now records without the radio.`
                                : cost}
                        </Notice>
                    )}
                    {draft.radio === 'off' && <div className='dim small'>The track does not touch the dongle: what runs on it keeps running.</div>}
                    {draft.radio === 'sensors' && (
                        <div className='dim small'>
                            Weather stations, tire pressure sensors, remotes. Frequencies in <a href='#/sensors/settings'>Sensors settings</a>
                            {sensors?.state === 'running' ? '. It runs now and keeps running after.' : '.'}
                        </div>
                    )}
                    {draft.radio === 'survey' && (
                        <>
                            <div className='dim small'>Noise floor, strongest signal and how busy, for each choice. Wide bands take longer.</div>
                            <div className='track-targets'>
                                {choices.map((t) => (
                                    <label
                                        key={`${t.from}-${t.to}`}
                                        className='check'
                                    >
                                        <input
                                            type='checkbox'
                                            checked={draft.targets.some((x) => same(x, t))}
                                            disabled={!draft.targets.some((x) => same(x, t)) && draft.targets.length >= state.maxTargets}
                                            onChange={(e) => toggle(t, e.target.checked)}
                                        />
                                        <span>
                                            <span className='track-target'>
                                                <strong>{t.name}</strong>
                                                <span className='dim small'>
                                                    {formatDuration(Math.max(1, Math.round(steps(t) * state.stepSeconds)))}
                                                </span>
                                            </span>
                                            <span className='dim small'>
                                                {range(t)}
                                                {t.note ? ` · ${t.note}` : ''}
                                            </span>
                                        </span>
                                    </label>
                                ))}
                            </div>
                            <div className='row track-other'>
                                <Field label='Other frequency, MHz'>
                                    <input
                                        inputMode='decimal'
                                        placeholder='e.g. 146.52'
                                        value={freq}
                                        onChange={(e) => setFreq(e.target.value)}
                                        onKeyDown={(e) => e.key === 'Enter' && freq && add()}
                                    />
                                </Field>
                                <Field label='Width, kHz'>
                                    <input
                                        inputMode='decimal'
                                        placeholder='25'
                                        value={width}
                                        onChange={(e) => setWidth(e.target.value)}
                                        onKeyDown={(e) => e.key === 'Enter' && freq && add()}
                                    />
                                </Field>
                                <Button
                                    icon='add'
                                    disabled={!freq || draft.targets.length >= state.maxTargets}
                                    onClick={add}
                                >
                                    Add
                                </Button>
                            </div>
                            <div className={draft.targets.length ? 'small' : 'warn-text small'}>
                                {draft.targets.length
                                    ? `One round takes about ${round < 10 ? round.toFixed(1) : Math.round(round)} s: a reading every ${Math.round(every)} s, about every ${Math.round(every * WALK)} m on foot.`
                                    : 'Pick at least one.'}
                            </div>
                        </>
                    )}
                </SettingGroup>
            </div>
        </Dialog>
    )
}
