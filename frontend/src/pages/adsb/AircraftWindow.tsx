import React, { useCallback, useState } from 'react'

import { PrintButton } from '../../components/PrintButton'
import { Badge, Button, Dialog, Empty, KeyValue, Notice, orSkeleton, Skeleton, SkeletonRows } from '../../components/ui'
import { lazyPage } from '../../components/PageGuard'
import { api } from '../../lib/api'
import { dateTime, formatDuration, messageTime, timeAgo } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { AircraftPhoto, RouteLine, useOnlineAircraft, useRoute } from './online'
import { altColor, CATEGORIES, flag, formatAlt, formatDist, formatRssi, SOURCES, useAdsbPrefs } from './util'

// MapLibre is large: the map of a pass loads when a pass is first shown
const PassMap = lazyPage(() => import('./PassMap'))

const FLAG_LABELS: ['military' | 'interesting' | 'pia' | 'ladd', string][] = [
    ['military', 'military'],
    ['interesting', 'interesting'],
    ['pia', 'privacy address (PIA)'],
    ['ladd', 'not displayed (LADD)']
]

/**
 * Everything known about one aircraft: what the offline database and the internet say, every pass heard
 * and the track of each pass on a map.
 */
export const AircraftDialog: React.FC<{ hex: string; onClose: () => void }> = ({ hex, onClose }) => {
    const [prefs] = useAdsbPrefs()
    const units = prefs.units
    const detail = usePoll(() => api.adsb.detail(hex), 15000)
    const location = usePoll(api.location.get, 600000)
    const data = detail.data
    const online = useOnlineAircraft(hex, data?.online ?? false)
    const lastCallsign = data?.callsigns[0] ?? data?.aircraft?.callsign ?? null
    const route = useRoute(lastCallsign, data?.online ?? false)
    const [picked, setPicked] = useState<number>()
    const passes = data?.sightings ?? []
    // the newest pass with a track is shown first
    const shown = picked ?? passes.find((s) => s.positions > 1)?.id
    const track = usePoll(() => (shown ? api.adsb.sighting(shown) : Promise.resolve(undefined)), 20000, undefined, [shown])
    // only the track of the pass shown: the one before stays in the poll until the answer for this one comes
    const shownTrack = track.data?.sighting.id === shown ? track.data : undefined

    const info = data?.info
    const heard = data?.aircraft
    const live = heard && Date.now() / 1000 - heard.last_seen < 90
    const name = lastCallsign || info?.reg || online.info?.registration || hex.toUpperCase()
    const typeText = [
        info?.type ?? online.info?.icaoType,
        info?.desc ?? (online.info ? `${online.info.manufacturer ?? ''} ${online.info.type ?? ''}`.trim() : null)
    ]
        .filter(Boolean)
        .join(' · ')
    const flags = FLAG_LABELS.filter(([key]) => info?.[key]).map(([, label]) => label)
    const go = useCallback(
        (hash: string) => {
            onClose()
            window.location.hash = hash
        },
        [onClose]
    )

    return (
        <Dialog
            title={data || detail.error ? name : <Skeleton width='10ch' />}
            icon='aircraft'
            color='sky'
            wide
            onClose={onClose}
            aside={
                <span className='row'>
                    {live && <Badge tone='green'>in the air now</Badge>}
                    <Badge plain>{hex.toUpperCase()}</Badge>
                </span>
            }
            foot={
                <>
                    {/* printing stands first in the foot; a phone keeps its icon only */}
                    <PrintButton
                        what={`cards/aircraft/${hex}`}
                        title={`Aircraft ${name}`}
                    >
                        <span className='desktop-only'>Print</span>
                    </PrintButton>
                    {live && (
                        <Button
                            icon='map'
                            onClick={() => go(`#/adsb/map/${hex}`)}
                        >
                            Show on map
                        </Button>
                    )}
                    <Button
                        icon='usage'
                        onClick={() => go(`#/adsb/packets/${hex}`)}
                    >
                        Messages
                    </Button>
                    <span className='grow' />
                    <Button onClick={onClose}>Close</Button>
                </>
            }
        >
            <div className='modal-body ac-detail'>
                {detail.error && !data && <Notice tone='error'>{detail.error.message}</Notice>}
                <div className={`ac-head${online.photo ? ' with-photo' : ''}`}>
                    <AircraftPhoto
                        photo={online.photo}
                        large
                    />
                    <div>
                        <KeyValue name='Registration'>{orSkeleton(data && (info?.reg ?? online.info?.registration ?? '—'), '8ch')}</KeyValue>
                        <KeyValue name='Type'>{orSkeleton(data && (typeText || '—'), '22ch')}</KeyValue>
                        <KeyValue name='Owner'>{orSkeleton(data && (info?.owner ?? online.info?.owner ?? '—'), '18ch')}</KeyValue>
                        {info?.year && <KeyValue name='Built'>{info.year}</KeyValue>}
                        <KeyValue name='Country'>
                            {orSkeleton(
                                data && (data.country ? `${flag(data.country)} ${data.country.name}` : (online.info?.ownerCountry ?? '—')),
                                '14ch'
                            )}
                        </KeyValue>
                        <KeyValue name='Address'>
                            <span className='mono'>{hex.toUpperCase()}</span>
                            {heard?.source ? ` · ${SOURCES[heard.source] ?? heard.source}` : ''}
                        </KeyValue>
                        {heard?.category && <KeyValue name='Category'>{`${heard.category}: ${CATEGORIES[heard.category] ?? 'unknown'}`}</KeyValue>}
                        {data && data.callsigns.length > 0 && <KeyValue name='Callsigns'>{data.callsigns.join(', ')}</KeyValue>}
                        {flags.length > 0 && <KeyValue name='Marked'>{flags.join(', ')}</KeyValue>}
                        {route && (
                            <KeyValue name={`Route of ${lastCallsign}`}>
                                <RouteLine route={route} />
                            </KeyValue>
                        )}
                    </div>
                </div>
                {data && !info && !online.info && (
                    <div className='dim small'>
                        Not in the offline aircraft database
                        {data.online ? '' : ', and online lookups are off'}. Download the database in ADS-B &gt; Settings.
                    </div>
                )}

                {data && !heard ? (
                    <Empty inline>Not heard by this receiver yet.</Empty>
                ) : (
                    <div className='grid-2'>
                        <div>
                            <KeyValue name='First heard'>{orSkeleton(heard && dateTime(heard.first_seen), '16ch')}</KeyValue>
                            <KeyValue name='Last heard'>
                                {orSkeleton(heard && `${dateTime(heard.last_seen)} (${timeAgo(heard.last_seen)})`, '24ch')}
                            </KeyValue>
                            <KeyValue name='Passes'>{orSkeleton(heard?.sightings, '3ch')}</KeyValue>
                            <KeyValue name='Messages'>{orSkeleton(heard?.messages.toLocaleString(), '6ch')}</KeyValue>
                        </div>
                        <div>
                            <KeyValue name='Highest'>{orSkeleton(heard && formatAlt(heard.max_alt, units), '9ch')}</KeyValue>
                            <KeyValue name='Closest'>{orSkeleton(heard && formatDist(heard.min_dist, units), '8ch')}</KeyValue>
                            <KeyValue name='Farthest'>{orSkeleton(heard && formatDist(heard.max_dist, units), '8ch')}</KeyValue>
                            <KeyValue name='Strongest signal'>{orSkeleton(heard && formatRssi(heard.max_rssi), '8ch')}</KeyValue>
                        </div>
                    </div>
                )}

                {(!data || passes.length > 0) && (
                    <>
                        <h2>Passes</h2>
                        {(!data || shown) && (
                            <div className='pass-map-box'>
                                {shownTrack && shownTrack.points.length > 1 ? (
                                    <React.Suspense fallback={<Skeleton
                                        block
                                        width='auto'
                                        height='auto'
                                    />}>
                                        <PassMap
                                            key={shown}
                                            points={shownTrack.points}
                                            station={location.data?.saved}
                                        />
                                    </React.Suspense>
                                ) : shownTrack || track.error ? (
                                    <Empty>{shownTrack ? 'This pass has no track: positions were not heard.' : track.error?.message}</Empty>
                                ) : (
                                    <Skeleton
                                        block
                                        width='auto'
                                        height='auto'
                                    />
                                )}
                            </div>
                        )}
                        <div className='table-scroll'>
                            <table className='compact pass-table clickable'>
                                <thead>
                                    <tr>
                                        <th>When</th>
                                        <th>How long</th>
                                        <th>Callsign</th>
                                        <th>Altitude</th>
                                        <th>Closest</th>
                                        <th>Farthest</th>
                                        <th>Track</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {!data && <SkeletonRows widths={['14ch', '6ch', '7ch', '12ch', '7ch', '7ch', '8ch']} />}
                                    {passes.map((s) => (
                                        <tr
                                            key={s.id}
                                            className={s.id === shown ? 'active' : ''}
                                            tabIndex={0}
                                            onClick={() => setPicked(s.id)}
                                            onKeyDown={(e) => e.key === 'Enter' && setPicked(s.id)}
                                        >
                                            <td className='nowrap'>{messageTime(s.start)}</td>
                                            <td className='nowrap'>{formatDuration(s.end - s.start)}</td>
                                            <td className='nowrap'>
                                                {s.callsign ?? '—'}
                                                {s.emergency && (
                                                    <>
                                                        {' '}
                                                        <Badge tone='red'>{s.emergency}</Badge>
                                                    </>
                                                )}
                                            </td>
                                            <td className='nowrap'>
                                                {s.max_alt !== null && (
                                                    <i
                                                        className='dot'
                                                        style={{ background: altColor(s.max_alt) }}
                                                    />
                                                )}{' '}
                                                {s.min_alt !== null && s.max_alt !== null && s.min_alt !== s.max_alt
                                                    ? `${formatAlt(s.min_alt, units)} to ${formatAlt(s.max_alt, units)}`
                                                    : formatAlt(s.max_alt, units)}
                                            </td>
                                            <td className='nowrap'>{formatDist(s.min_dist, units)}</td>
                                            <td className='nowrap'>{formatDist(s.max_dist, units)}</td>
                                            <td className='nowrap dim'>{s.positions > 1 ? `${s.positions} points` : 'none'}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </>
                )}
            </div>
        </Dialog>
    )
}
