import React, { useState } from 'react'

import { Badge, Button, Card, Empty, ErrorLine, useToast } from '../../components/ui'
import { api, type TrackLayers } from '../../lib/api'
import { hrefOf } from '../../lib/route'
import { usePoll } from '../../lib/usePoll'
import { formatDistance } from '../../map/geo'
import { TrackRow } from '../map/TrackRow'
import { duration } from '../map/util'
import { TrackSettings } from './TrackSettings'

/** What the track gets besides positions, in a line: "Wi-Fi 23 networks · Bluetooth 12 devices · Radio survey 40 readings". */
const layersLine = (layers?: TrackLayers): { text: string; problem: boolean } => {
    const parts: string[] = []
    let problem = false
    const scan = (name: string, unit: string, s?: TrackLayers['wifi']) => {
        if (!s) {
            return
        }
        problem ||= !!s.error
        parts.push(`${name} ${s.error ? `failed (${s.error})` : s.paused ? s.paused : s.count === undefined ? 'starting' : `${s.count} ${unit}`}`)
    }
    scan('Wi-Fi', 'networks', layers?.wifi)
    scan('Bluetooth', 'devices', layers?.bluetooth)
    const radio = layers?.radio
    if (radio?.mode === 'sensors') {
        parts.push('Sensors')
    } else if (radio) {
        problem ||= !radio.running || !!radio.error
        parts.push(`Radio survey ${radio.error ? `failed (${radio.error})` : radio.running ? `${radio.samples} readings` : 'not running'}`)
    }
    return { text: parts.join(' · '), problem }
}

// how many finished tracks the card lists: the last two (user's choice 2026-12-17; one before)
const RECENT = 2

/** Track recording: start and stop it here, see that it gets positions. Reading it does not wake the GPS. */
export const TrackCard: React.FC = () => {
    const current = usePoll(api.tracks.current, 10000)
    const tracks = usePoll(api.tracks.list, 60000)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string>()
    const [settings, setSettings] = useState(false)
    const toast = useToast()
    const track = current.data
    const also = layersLine(track?.layers)
    // the latest finished tracks, the same rows as in the map's Tracks window: a click shows the track on the map
    const recent = tracks.data?.filter((t) => t.ended).slice(0, RECENT) ?? []
    const more = (tracks.data?.filter((t) => t.ended).length ?? 0) - recent.length
    // a recording that gets no fixes: indoors, or the GPS lost the sky
    const stale = track && (track.gps.fix_age === null || track.gps.fix_age > 30)

    const toggle = async () => {
        setBusy(true)
        setError(undefined)
        try {
            if (track) {
                await api.tracks.stop()
            } else {
                // what the start did to the dongle's other users, or why the radio is not recorded
                ;(await api.tracks.start()).notes.forEach((note) => toast(note))
            }
            await Promise.all([current.refresh(), tracks.refresh()])
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setBusy(false)
        }
    }

    return (
        <Card
            title='Track'
            icon='track'
            color='teal'
            pad={false}
            aside={
                track ? (
                    <Badge
                        tone='red'
                        pulse
                    >
                        Recording
                    </Badge>
                ) : current.data === undefined ? undefined : (
                    <span className='live idle'>Not recording</span>
                )
            }
            foot={
                <>
                    <span>Keeps going after a reboot.</span>
                    <a href={`${hrefOf('map')}/tracks`}>{more > 0 ? `All tracks (${more} more)` : 'All tracks'}</a>
                </>
            }
        >
            <div className='pane-body'>
                {track && (
                    <div className='stack'>
                        <div className='hero-value small'>
                            {formatDistance(track.distance)} · {duration(track.started)}
                        </div>
                        <div className='dim small'>
                            {track.name} · {track.points} points
                            {track.gps.accuracy !== null && !stale && ` · ±${Math.round(track.gps.accuracy)} m`}
                        </div>
                        {also.text && <div className={`small ${also.problem ? 'warn-text' : 'dim'}`}>{also.text}</div>}
                        {stale && (
                            <div className='warn-text small'>
                                No GPS fix{track.gps.fix_age !== null ? ` for ${duration(Date.now() / 1000 - track.gps.fix_age)}` : ' yet'}: try near a window or outside.
                            </div>
                        )}
                    </div>
                )}
                {tracks.data && recent.length === 0 && !track && <Empty inline>No tracks yet.</Empty>}
                <ErrorLine error={error ?? current.error?.message ?? tracks.error?.message} />
                <div className='row'>
                    <Button
                        size='sm'
                        variant={track ? undefined : 'primary'}
                        icon='track'
                        busy={busy}
                        // not known yet whether a track records: the button would start a second one
                        disabled={current.data === undefined}
                        onClick={() => void toggle()}
                    >
                        {track ? 'Stop recording' : 'Record a track'}
                    </Button>
                    <Button
                        size='sm'
                        icon='settings'
                        title='What a track records: Wi-Fi, Bluetooth, the SDR dongle'
                        onClick={() => setSettings(true)}
                    >
                        Settings
                    </Button>
                </div>
                {settings && (
                    <TrackSettings
                        onClose={() => {
                            setSettings(false)
                            void current.refresh()
                        }}
                    />
                )}
            </div>
            {recent.map((t) => (
                <TrackRow
                    key={t.id}
                    track={t}
                    onPick={() => {
                        window.location.hash = `${hrefOf('map')}/track/${t.id}`
                    }}
                    onRemoved={() => void tracks.refresh()}
                />
            ))}
        </Card>
    )
}
