import React, { useState } from 'react'

import { Button, Card, Empty, ErrorLine, Field, Switch, useToast } from '../../components/ui'
import { api, type GpsStatus, type LocationState } from '../../lib/api'
import { formatDuration, timeAgo } from '../../lib/format'
import { hrefOf } from '../../lib/route'
import { useGpsLive } from '../../lib/useGpsLive'
import { useLocate } from '../../lib/useLocate'

const coord = (value: number, positive: string, negative: string) => `${Math.abs(value).toFixed(5)}° ${value >= 0 ? positive : negative}`

// The GPS is used only when asked, to save the battery: "idle" is the normal state, not a fault.
const STATE: Record<GpsStatus['state'], { text: string; tone: string; title: string }> = {
    asleep: {
        text: 'Idle',
        tone: 'idle',
        title: 'Saving power: the GPS wakes for Where am I, Live, a track, the GPS page and Sensors'
    },
    searching: { text: 'Looking for a fix', tone: 'warn', title: 'Awake: waiting for a position from the satellites' },
    following: { text: 'Awake for a page', tone: '', title: 'The GPS page keeps it awake' },
    held: { text: 'Awake for a service', tone: '', title: 'A running service keeps it awake (Sensors: each packet gets its place)' },
    live: { text: 'Live', tone: '', title: 'Awake until Live is turned off: every fix goes to the maps, ADS-B and the mesh' },
    recording: { text: 'Recording a track', tone: '', title: 'Awake while the track records' }
}

// "31s", not "31 s": the number and its unit never split across lines on a phone
const seconds = (s: number) => formatDuration(s, 120).replace(/ s$/, 's')

/** What the GPS is doing, in one line: the state is in the card's head, this is the detail (the whole text is the tooltip). */
const GpsStatusLine: React.FC<{ gps: GpsStatus; fixTime?: number }> = ({ gps, fixTime }) => {
    // A track, Live or the GPS page wake the GPS without a request: a fix newer than the last request
    // makes that request old news ("18 h ago: no fix" under a fix of 27 min ago).
    const request = gps.lastRequest && !(fixTime && fixTime > gps.lastRequest.done) ? gps.lastRequest : null
    let now = ''
    if (gps.searching) {
        now = `Looking now (${gps.searching.reason}), gives up in ${seconds(Math.max(0, gps.searching.until - Date.now() / 1000))}`
    } else if (gps.fix) {
        now = `Now: ${gps.mode} fix${gps.fix.accuracy ? `, ±${Math.round(gps.fix.accuracy)} m` : ''}`
    }
    // while it looks, the last request is old news
    const last = gps.searching
        ? ''
        : request
          ? `Last request ${timeAgo(request.done).replace(/^now$/, 'just now')} (${request.reason}): `
          : gps.lastRequest
            ? ''
            : 'No request since the hub started'
    const result = !request || gps.searching ? '' : request.result === 'fix' ? `fix in ${seconds(request.done - request.time)}` : `no fix in ${seconds(request.done - request.time)}`
    const kept = result && request?.result !== 'fix' ? ', kept the last known position' : ''
    const parts = [now, last + result + kept, gps.error ?? ''].filter(Boolean)
    if (!parts.length) return null
    return (
        <div
            className='small ellipsis'
            title={parts.join(' · ')}
        >
            {now && <span className='dim'>{now}</span>}
            {now && last && ' · '}
            {last && (
                <span className='dim'>
                    {last}
                    <span className={request?.result === 'fix' ? '' : 'warn-text'}>{result}</span>
                </span>
            )}
            {gps.error && (
                <>
                    {' · '}
                    <span className='warn-text'>{gps.error}</span>
                </>
            )}
        </div>
    )
}

/** The GPS and the position everything else uses (the position bus): what it knows, and what it is doing. */
export const LocationCard: React.FC = () => {
    const toast = useToast()
    // the live switch and this card read one poll
    const live = useGpsLive()
    const location = live.poll
    const { busy, locate } = useLocate((state) => location.setData(state))
    const [manual, setManual] = useState(false)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState<string>()
    const [lat, setLat] = useState('')
    const [lon, setLon] = useState('')
    const data: LocationState | undefined = location.data
    const saved = data?.saved
    const gps = data?.gps
    const searching = busy || gps?.state === 'searching'
    const valid = lat !== '' && lon !== '' && !isNaN(Number(lat)) && !isNaN(Number(lon))

    const save = async () => {
        setSaving(true)
        setError(undefined)
        try {
            const result = await api.location.set(Number(lat), Number(lon))
            location.setData(result)
            toast(result.applied.length ? `Saved. Restarted ${result.applied.join(', ')} to use it.` : 'Saved.')
            setManual(false)
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setSaving(false)
        }
    }

    return (
        <Card
            title='GPS'
            icon='location'
            color='amber'
            aside={
                gps && (
                    <span className='row'>
                        <span
                            className={`live ${searching ? 'warn' : STATE[gps.state].tone}`}
                            title={searching ? STATE.searching.title : STATE[gps.state].title}
                        >
                            {searching ? STATE.searching.text : gps.state === 'held' && gps.heldBy.length ? `Awake for ${gps.heldBy.join(', ')}` : STATE[gps.state].text}
                        </span>
                        <span title={live.state === 'recording' ? 'A track is recording: the GPS is live until it stops' : 'Keep the GPS awake and follow the position'}>
                            <Switch
                                on={live.state !== 'off'}
                                busy={live.busy}
                                label='Live position'
                                bare
                                onChange={() => void live.toggle()}
                            />
                        </span>
                    </span>
                )
            }
            foot={
                <>
                    <span>Used by {data?.consumers.join(', ') ?? 'the receivers'}, the maps and the mesh.</span>
                    <a href={hrefOf('gps')}>Open GPS</a>
                </>
            }
        >
            <div className='row between gps-head'>
                {saved ? (
                    <div className='stack'>
                        <div className='gps-coords'>
                            <span>{coord(saved.lat, 'N', 'S')},</span> <span>{coord(saved.lon, 'E', 'W')}</span>
                        </div>
                        <div className='dim small'>
                            {saved.source === 'gps' ? `GPS ${saved.mode ?? ''} fix${saved.accuracy ? `, ±${Math.round(saved.accuracy)} m` : ''}` : 'Entered by hand'}
                            {saved.alt !== null && ` · ${Math.round(saved.alt)} m`}
                            {` · ${timeAgo(saved.time)}`}
                        </div>
                    </div>
                ) : (
                    <Empty inline>{data ? 'No position yet: ask the GPS or enter one by hand.' : (location.error?.message ?? 'Loading…')}</Empty>
                )}
                <span className='row'>
                    <Button
                        size='sm'
                        variant='primary'
                        icon='locate'
                        busy={busy}
                        disabled={busy}
                        title='Wake the GPS for up to 90 seconds'
                        onClick={() => void locate()}
                    >
                        {busy ? 'Asking the GPS…' : 'Where am I'}
                    </Button>
                    <Button
                        size='sm'
                        disabled={saving}
                        onClick={() => setManual(!manual)}
                    >
                        {manual ? 'Cancel' : 'Enter by hand'}
                    </Button>
                </span>
            </div>
            {gps && (
                <GpsStatusLine
                    gps={gps}
                    fixTime={saved?.source === 'gps' ? saved.time : undefined}
                />
            )}
            {manual && (
                <form
                    className='form-grid'
                    onSubmit={(e) => {
                        e.preventDefault()
                        void save()
                    }}
                >
                    <Field label='Latitude (degrees)'>
                        <input
                            inputMode='decimal'
                            placeholder='37.12345'
                            value={lat}
                            onChange={(e) => setLat(e.target.value)}
                        />
                    </Field>
                    <Field label='Longitude (degrees)'>
                        <input
                            inputMode='decimal'
                            placeholder='-121.12345'
                            value={lon}
                            onChange={(e) => setLon(e.target.value)}
                        />
                    </Field>
                    <div className='form-actions'>
                        <Button
                            type='submit'
                            variant='primary'
                            busy={saving}
                            disabled={!valid || saving}
                        >
                            Save
                        </Button>
                    </div>
                </form>
            )}
            {/* what is shown may be old: the last answer stays while the hub does not answer */}
            <ErrorLine error={error ?? (data ? location.error?.message : undefined)} />
        </Card>
    )
}
