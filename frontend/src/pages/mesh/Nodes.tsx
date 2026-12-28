import React, { useMemo, useState } from 'react'

import { Icon, type IconName } from '../../components/Icon'
import { LineChart } from '../../components/Chart'
import { PrintButton } from '../../components/PrintButton'
import {
    Badge,
    Button,
    Card,
    Dialog,
    Empty,
    KeyValue,
    Notice,
    orSkeleton,
    Skeleton,
    SkeletonRows,
    Stat,
    Tabs,
    useConfirm,
    useToast
} from '../../components/ui'
import { useHub } from '../../lib/hub'
import { api, type MeshNode, type MeshNodeAction, type MeshPosition, type MeshTelemetry, type MeshTraceroute } from '../../lib/api'
import type { LineSpec } from '../../lib/charts'
import { dateTime, formatDuration, messageTime, timeAgo } from '../../lib/format'
import { useDebounced } from '../../lib/useDebounced'
import { usePaged } from '../../lib/usePaged'
import { usePoll } from '../../lib/usePoll'
import { CoordsInline } from '../map/Popups'
import { formatValue } from '../sensors/fields'
import { useNodeNames } from './NodeButton'
import { failText, formatSnr, hasPosition, hopsText, linkLabel, nodeName, nodeShort, portLabel, rangeText, snrTone, whoIs } from './util'

type SortKey = 'name' | 'heard' | 'hops' | 'snr' | 'distance' | 'battery' | 'util' | 'packets'
type Filter = 'day' | 'week' | 'all' | 'direct' | 'position' | 'favorite' | 'mqtt'

const FILTERS: { value: Filter; label: string }[] = [
    { value: 'day', label: 'Heard in 24 h' },
    { value: 'week', label: 'Heard in 7 days' },
    { value: 'direct', label: 'Heard directly' },
    { value: 'position', label: 'With a position' },
    { value: 'favorite', label: 'Favorites' },
    { value: 'mqtt', label: 'Over MQTT' },
    { value: 'all', label: 'All nodes' }
]

const roleText = (role: string | null) => (role ?? 'CLIENT').toLowerCase().replace(/_/g, ' ')

/** A marker for what kind of node it is: infrastructure stands out from handhelds. */
const isInfra = (role: string | null) => /ROUTER|REPEATER/.test(role ?? '')

export const Nodes: React.FC<{ me?: string; onOpen: (id: string) => void }> = ({ me, onOpen }) => {
    const [typed, setTyped] = useState('')
    const query = useDebounced(typed.trim())
    const [filter, setFilter] = useState<Filter>('day')
    const [sort, setSort] = useState<{ key: SortKey; down: boolean }>({
        key: 'heard',
        down: true
    })
    const [meta, setMeta] = useState<{ all: number; me: MeshPosition | null }>()
    const origin = meta?.me

    // searched, filtered and sorted on the hub; a page at a time while the table is scrolled
    const list = usePaged<MeshNode>(
        async (offset, limit) => {
            const answer = await api.mesh.nodesPage({
                q: query,
                which: filter,
                sort: sort.key,
                down: sort.down,
                offset,
                limit
            })
            setMeta({ all: answer.all, me: answer.me })
            return { rows: answer.nodes, total: answer.total }
        },
        JSON.stringify([query, filter, sort]),
        (n) => n.id
    )
    const shown = list.rows

    const head = (key: SortKey, label: string, title?: string) => (
        <th
            aria-sort={sort.key === key ? (sort.down ? 'descending' : 'ascending') : undefined}
            title={title}
        >
            <button
                type='button'
                className='plain-btn sort-btn'
                onClick={() =>
                    setSort({
                        key,
                        down: sort.key === key ? !sort.down : key !== 'name' && key !== 'hops' && key !== 'distance'
                    })
                }
            >
                {label}
                {sort.key === key && <span aria-hidden>{sort.down ? ' ↓' : ' ↑'}</span>}
            </button>
        </th>
    )

    return (
        <Card
            pad={false}
            className='fill-card'
        >
            <div className='card-band'>
                <input
                    className='grow'
                    type='search'
                    placeholder='Search by name, id, hardware'
                    aria-label='Search nodes'
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                />
                <select
                    className='filter'
                    aria-label='Which nodes'
                    value={filter}
                    onChange={(e) => setFilter(e.target.value as Filter)}
                >
                    {FILTERS.map((f) => (
                        <option
                            key={f.value}
                            value={f.value}
                        >
                            {f.label}
                        </option>
                    ))}
                </select>
                <span className='dim small nowrap'>{list.loaded ? `${list.total} of ${meta?.all ?? 0}` : ''}</span>
            </div>
            <div
                className={`card-scroll${shown.length ? '' : ' column'}${list.pending ? ' pending' : ''}`}
                ref={list.scroller}
            >
                {shown.length === 0 && <Empty pane>{list.loaded ? 'No nodes match.' : list.error ? list.error.message : 'Loading…'}</Empty>}
                <table
                    className='rows-table clickable'
                    hidden={shown.length === 0}
                >
                    <thead>
                        <tr>
                            {head('name', 'Node')}
                            {head('heard', 'Heard')}
                            {head('hops', 'Hops')}
                            {head('snr', 'Signal', 'Of packets heard directly: relayed ones carry the signal of the last relay')}
                            {head('distance', 'Distance', origin ? 'From this node' : 'Needs the position of this node')}
                            {head('battery', 'Battery')}
                            {head('util', 'Channel', 'Channel utilization the node reports')}
                            {head('packets', 'Packets', 'Received from it since the hub logs packets')}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((n) => (
                            <tr
                                key={n.id}
                                tabIndex={0}
                                onClick={() => onOpen(n.id)}
                                onKeyDown={(e) => e.key === 'Enter' && onOpen(n.id)}
                            >
                                <td className='col-main'>
                                    <span className='row'>
                                        <Badge
                                            plain
                                            tone={n.id === me ? 'amber' : isInfra(n.role) ? 'blue' : 'gray'}
                                        >
                                            {nodeShort(n)}
                                        </Badge>
                                        <strong className='ellipsis'>{nodeName(n)}</strong>
                                        {n.favorite === 1 && (
                                            <span
                                                className='row-mark'
                                                title='Favorite'
                                            >
                                                <Icon
                                                    name='star'
                                                    size={13}
                                                    className='warn-text icon-filled'
                                                />
                                            </span>
                                        )}
                                    </span>
                                    <div className='dim small'>
                                        {n.id === me ? 'this node · ' : ''}
                                        {roleText(n.role)}
                                        {n.hw && n.hw !== 'UNSET' ? ` · ${n.hw.toLowerCase().replace(/_/g, ' ')}` : ''}
                                        {n.via_mqtt === 1 ? ' · MQTT' : ''}
                                    </div>
                                </td>
                                <td className='nowrap'>{n.id === me ? '—' : timeAgo(n.last_heard)}</td>
                                <td className='nowrap'>{hopsText(n.hops)}</td>
                                <td className='nowrap'>
                                    {n.snr !== null ? (
                                        <Badge tone={snrTone(n.snr)}>
                                            {formatSnr(n.snr)}
                                            {n.rssi !== null ? ` · ${n.rssi}` : ''}
                                        </Badge>
                                    ) : (
                                        '—'
                                    )}
                                </td>
                                <td className='nowrap'>{n.id === me ? '—' : rangeText(origin, n)}</td>
                                <td className='nowrap'>{n.battery !== null ? (n.battery > 100 ? 'powered' : `${n.battery}%`) : '—'}</td>
                                <td className='nowrap'>{n.channel_util !== null ? `${n.channel_util.toFixed(1)}%` : '—'}</td>
                                <td>{n.packets || '—'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
                {!list.ended && list.loaded && (
                    <div
                        ref={list.sentinel}
                        className='dim small packet-more'
                    >
                        Loading more nodes…
                    </div>
                )}
            </div>
        </Card>
    )
}

// One node ----------------------------------------------------------------------------------------

const Route: React.FC<{ trace: MeshTraceroute }> = ({ trace }) => {
    const leg = (hops: { id: string; name?: string; snr: number | null }[]) =>
        hops.map((hop, i) => (
            <React.Fragment key={i}>
                {i > 0 && (
                    <span className='dim'>
                        {' '}
                        → {hop.snr !== null ? <span className={`tone-${snrTone(hop.snr)}`}>{formatSnr(hop.snr)}</span> : ''}{' '}
                    </span>
                )}
                <strong>{hop.id === '!ffffffff' ? '?' : (hop.name ?? hop.id)}</strong>
            </React.Fragment>
        ))
    return (
        <div className='route'>
            <div className='dim small'>
                {messageTime(trace.time)} ·{' '}
                {trace.status === 'pending' ? (
                    'waiting for the answer…'
                ) : trace.status === 'done' ? (
                    `${(trace.route?.towards.length ?? 2) - 2} relays, answered in ${Math.round((trace.doneTime ?? trace.time) - trace.time)} s`
                ) : (
                    <span className='error'>{failText(trace.status)}</span>
                )}
            </div>
            {trace.route && <div>{leg(trace.route.towards)}</div>}
            {trace.route?.back && <div>{leg(trace.route.back)}</div>}
        </div>
    )
}

type NodeTab = 'overview' | 'charts' | 'links' | 'packets'

const CHART_RANGES = [
    { value: '24', label: '24 h' },
    { value: '168', label: '7 days' }
]

/** The weather a node with a sensor reports: its column, its telemetry field, and the sensors' field name (for the units). */
const WEATHER = [
    { key: 'temperature_C', label: 'Temperature', node: 'temperature', field: 'temperature' },
    { key: 'humidity', label: 'Humidity', node: 'humidity', field: 'relativeHumidity' },
    { key: 'pressure_hPa', label: 'Pressure', node: 'pressure', field: 'barometricPressure' }
] as const

// telemetry comes every half an hour or so, over the mesh often less: a longer pause is a gap in the line
const TELEMETRY_STEP = 3 * 3600

/**
 * The charts of the Charts tab, those with something to draw: the weather (temperature left and humidity right,
 * pressure on its own: its scale is far from theirs), then battery and channel use.
 */
const nodeCharts = (telemetry: MeshTelemetry[], hours: number): { key: string; label: string; spec: LineSpec }[] => {
    const since = Date.now() / 1000 - hours * 3600
    const recent = telemetry.filter((p) => p.time >= since)
    const base = { step: TELEMETRY_STEP, seconds: hours * 3600, fit: true }
    const charts: { key: string; label: string; spec: LineSpec }[] = []

    const env = recent.filter((p) => p.kind === 'environment')
    const values = (field: (typeof WEATHER)[number]['field']) => env.map((p) => p[field] ?? null)
    const has = (field: (typeof WEATHER)[number]['field']) => values(field).some((v) => v !== null)
    const [temperature, humidity, pressure] = WEATHER
    if (has(temperature.field) || has(humidity.field)) {
        const both = has(temperature.field) && has(humidity.field)
        const first = has(temperature.field) ? temperature : humidity
        charts.push({
            key: 'weather',
            label: both ? 'Temperature, °C (left) and humidity, % (right)' : first === temperature ? 'Temperature, °C' : 'Humidity, %',
            spec: {
                ...base,
                t: env.map((p) => p.time),
                min: 'data',
                format: (v) => formatValue(first.key, v),
                series: [
                    { label: first.label, slot: 1, values: values(first.field), format: (v) => formatValue(first.key, v) },
                    ...(both
                        ? [
                              {
                                  label: humidity.label,
                                  slot: 2,
                                  values: values(humidity.field),
                                  axis: 1 as const,
                                  format: (v: number) => formatValue(humidity.key, v)
                              }
                          ]
                        : [])
                ],
                right: both ? { format: (v) => formatValue(humidity.key, v), min: 'data' } : undefined
            }
        })
    }
    if (has(pressure.field)) {
        charts.push({
            key: 'pressure',
            label: 'Pressure, hPa',
            spec: {
                ...base,
                t: env.map((p) => p.time),
                min: 'data',
                // a few hPa matter here: a falling line is the weather turning
                format: (v) => `${v.toFixed(1)} hPa`,
                series: [{ label: pressure.label, slot: 4, values: values(pressure.field) }]
            }
        })
    }

    const device = recent.filter((p) => p.kind === 'device')
    if (device.length >= 2) {
        charts.push({
            key: 'device',
            label: 'Battery and channel use, %',
            spec: {
                ...base,
                t: device.map((p) => p.time),
                max: 100,
                format: (v) => `${Math.round(v)}%`,
                series: [
                    { label: 'Battery', slot: 3, values: device.map((p) => (p.batteryLevel === undefined ? null : Math.min(p.batteryLevel, 100))) },
                    { label: 'Channel use', slot: 1, values: device.map((p) => p.channelUtilization ?? null) },
                    { label: 'Air time, TX', slot: 2, values: device.map((p) => p.airUtilTx ?? null) }
                ]
            }
        })
    }
    return charts
}

export const NodeDialog: React.FC<{
    id: string
    me?: string
    onClose: () => void
    /** Open another node: a row of the links. */
    onOpen: (id: string) => void
    onMessage: (node: MeshNode) => void
    onShowOnMap: (node: MeshNode) => void
}> = ({ id, me, onClose, onOpen, onMessage, onShowOnMap }) => {
    const toast = useToast()
    const confirm = useConfirm()
    const { mesh, printing } = useHub()
    const channels = mesh?.channels
    const detail = usePoll(() => api.mesh.node(id), 4000)
    const { names, me: origin } = useNodeNames(30000)
    const [busy, setBusy] = useState<MeshNodeAction>()
    const node = detail.data?.node
    const mine = id === me
    const [tab, setTab] = useState<NodeTab>('overview')
    const [hours, setHours] = useState('24')

    const act = async (action: MeshNodeAction, done: string) => {
        setBusy(action)
        try {
            const answer = await api.mesh.nodeAction(id, action)
            // a request says on which channel it went; its answer comes later as a notification
            const channel = answer?.channel !== undefined ? channels?.find((c) => c.index === answer.channel)?.name : undefined
            toast(channel ? `${done.replace(/\.$/, '')} on ${channel}.` : done)
            await detail.refresh()
            return true
        } catch (e) {
            toast((e as Error).message, 'error')
            return false
        } finally {
            setBusy(undefined)
        }
    }

    const remove = async () => {
        const yes = await confirm({
            title: `Remove ${nodeName(node, id)}?`,
            message: 'The node is removed from the list of this node and from the table here. It comes back when it is heard again.',
            confirm: 'Remove',
            danger: true,
            icon: 'delete'
        })
        if (yes && (await act('remove', 'Node removed.'))) {
            onClose()
        }
    }

    // the telemetry of the range picked on the Charts tab (the hub sends the last 7 days)
    const charts = useMemo(() => nodeCharts(detail.data?.telemetry ?? [], Number(hours)), [detail.data, hours])

    const links = useMemo(() => [...(detail.data?.links ?? [])].sort((a, b) => b.last - a.last), [detail.data])
    const packets = detail.data?.packets ?? []

    // a phone: the icon only, the word is its label and tooltip
    const action = (name: MeshNodeAction, icon: IconName, label: string, done: string) => (
        <Button
            icon={icon}
            aria-label={label}
            busy={busy === name}
            disabled={!node}
            onClick={() => act(name, done)}
        >
            <span className='desktop-only'>{label}</span>
        </Button>
    )

    // what can be done with another's node: the foot of the window
    const actions = (
        <>
            <Button
                icon='delete'
                aria-label='Remove'
                disabled={!node}
                onClick={remove}
            >
                <span className='desktop-only'>Remove</span>
            </Button>
            <Button
                icon={node?.ignored ? 'eye' : 'eyeOff'}
                aria-label={node?.ignored ? 'Stop ignoring' : 'Ignore'}
                busy={busy === 'ignore' || busy === 'unignore'}
                disabled={!node}
                onClick={() =>
                    act(node?.ignored ? 'unignore' : 'ignore', node?.ignored ? 'Node is heard again.' : 'Node ignored: its packets are dropped.')
                }
            >
                <span className='desktop-only'>{node?.ignored ? 'Stop ignoring' : 'Ignore'}</span>
            </Button>
            {/* a favorite: filled star on the primary button, as Message */}
            <Button
                icon='star'
                variant={node?.favorite ? 'primary' : undefined}
                className={node?.favorite ? 'icon-filled' : undefined}
                aria-label={node?.favorite ? 'Unfavorite' : 'Favorite'}
                busy={busy === 'favorite' || busy === 'unfavorite'}
                disabled={!node}
                onClick={() => act(node?.favorite ? 'unfavorite' : 'favorite', node?.favorite ? 'Removed from favorites.' : 'Added to favorites.')}
            >
                <span className='desktop-only'>{node?.favorite ? 'Unfavorite' : 'Favorite'}</span>
            </Button>
            <span className='grow' />
            <Button
                variant='primary'
                icon='send'
                disabled={!node}
                onClick={() => node && onMessage(node)}
            >
                Message
            </Button>
        </>
    )

    return (
        <Dialog
            title={node ? nodeName(node) : detail.error ? id : <Skeleton width='18ch' />}
            icon='mesh'
            color={mine ? 'amber' : 'green'}
            wide
            onClose={onClose}
            aside={
                node ? (
                    <span className='row'>
                        <Badge plain>{nodeShort(node)}</Badge>
                    </span>
                ) : (
                    !detail.error && <Skeleton width='5ch' />
                )
            }
            foot={
                // the user's own node has nothing to do but to be printed
                (!mine || (printing && !!node)) && (
                    <>
                        {node && (
                            <PrintButton
                                what={`cards/node/${encodeURIComponent(id)}`}
                                title={`Node ${nodeName(node)}`}
                            >
                                <span className='desktop-only'>Print</span>
                            </PrintButton>
                        )}
                        {mine && <span className='grow' />}
                        {!mine && actions}
                    </>
                )
            }
        >
            <div className='modal-body node-detail'>
                {detail.error && !node && <Notice tone='error'>{detail.error.message}</Notice>}
                {/* what one looks for first, the weather too when the node has a sensor */}
                <div className='node-now'>
                    <Stat
                        label='Heard'
                        value={mine ? 'this node' : orSkeleton(node && timeAgo(node.last_heard), '9ch')}
                        sub={mine ? undefined : node ? node.via_mqtt ? 'over MQTT' : hopsText(node.hops) : <Skeleton width='5ch' />}
                    />
                    {!node &&
                        [0, 1].map((i) => (
                            <div
                                key={i}
                                className='stat'
                            >
                                <div className='label'>
                                    <Skeleton width='7ch' />
                                </div>
                                <div className='value'>
                                    <Skeleton
                                        width='8ch'
                                        height='22px'
                                    />
                                </div>
                                <div className='dim small'>
                                    <Skeleton width='6ch' />
                                </div>
                            </div>
                        ))}
                    {node && node.snr !== null && (
                        <Stat
                            label='Signal'
                            value={`SNR ${formatSnr(node.snr)}`}
                            sub={node.rssi !== null ? `RSSI ${node.rssi} dBm` : undefined}
                        />
                    )}
                    {node && node.battery !== null && (
                        <Stat
                            label='Battery'
                            value={node.battery > 100 ? 'powered' : `${node.battery}%`}
                            sub={node.voltage ? `${node.voltage.toFixed(2)} V` : undefined}
                        />
                    )}
                    {node &&
                        WEATHER.map(
                            (w) =>
                                node[w.node] !== null &&
                                node[w.node] !== undefined && (
                                    <Stat
                                        key={w.key}
                                        label={w.label}
                                        value={formatValue(w.key, node[w.node]!)}
                                        sub={w.node === 'temperature' && node.env_time ? timeAgo(node.env_time) : undefined}
                                    />
                                )
                        )}
                </div>

                <Tabs
                    label='Node'
                    items={[
                        { value: 'overview', label: 'Overview' },
                        { value: 'charts', label: 'Charts' },
                        { value: 'links', label: <TabCount count={links.length}>Links</TabCount> },
                        { value: 'packets', label: <TabCount count={packets.length}>Packets</TabCount> }
                    ]}
                    value={tab}
                    onChange={setTab}
                />

                {/* the tab's content scrolls by itself: the figures above and the tabs stay */}
                <div className='node-tab'>
                    {tab === 'overview' && (
                        <>
                            <div className='grid-2'>
                                <div>
                                    <KeyValue name='Id'>
                                        <span className='mono'>{id}</span> · {orSkeleton(node && roleText(node.role), '6ch')}
                                    </KeyValue>
                                    <KeyValue name='Hardware'>
                                        {orSkeleton(node && (node.hw?.toLowerCase().replace(/_/g, ' ') ?? '—'), '14ch')}
                                    </KeyValue>
                                    <KeyValue name='First seen'>{orSkeleton(node && dateTime(node.first_seen), '16ch')}</KeyValue>
                                    <KeyValue name='Path'>
                                        {orSkeleton(
                                            node &&
                                                `${mine ? '—' : hopsText(node.hops)}${node.direct_time ? ` · last heard directly ${timeAgo(node.direct_time)}` : ''}`,
                                            '20ch'
                                        )}
                                    </KeyValue>
                                    <KeyValue name='Encryption'>
                                        {orSkeleton(
                                            node && (node.has_key ? 'public key known: direct messages are private' : 'no public key yet'),
                                            '26ch'
                                        )}
                                    </KeyValue>
                                    <KeyValue name='Packets'>
                                        {orSkeleton(
                                            node && `${node.packets}${node.last_port ? ` · last: ${portLabel(node.last_port).toLowerCase()}` : ''}`,
                                            '16ch'
                                        )}
                                    </KeyValue>
                                </div>
                                <div>
                                    <KeyValue name='Position'>
                                        {orSkeleton(node && (hasPosition(node) ? <CoordsInline at={[node.lon, node.lat]} /> : 'not shared'), '18ch')}
                                    </KeyValue>
                                    <KeyValue name='Altitude'>
                                        {orSkeleton(
                                            node &&
                                                `${hasPosition(node) && node.alt ? `${Math.round(node.alt)} m` : '—'}${node.pos_time ? ` · position from ${timeAgo(node.pos_time)}` : ''}`,
                                            '20ch'
                                        )}
                                    </KeyValue>
                                    <KeyValue name='Distance'>{orSkeleton(node && (mine ? '—' : rangeText(origin, node)), '8ch')}</KeyValue>
                                    <KeyValue name='Channel use'>
                                        {orSkeleton(
                                            node &&
                                                `${node.channel_util !== null ? `${node.channel_util.toFixed(1)}%` : '—'}${node.air_util !== null ? ` · air time TX ${node.air_util.toFixed(1)}%` : ''}`,
                                            '20ch'
                                        )}
                                    </KeyValue>
                                    <KeyValue name='Uptime'>{orSkeleton(node && (node.uptime ? formatDuration(node.uptime) : '—'), '8ch')}</KeyValue>
                                </div>
                            </div>

                            {!mine && (
                                <div className='toolbar'>
                                    {action('traceroute', 'graph', 'Traceroute', 'Traceroute sent. The answer can take a minute.')}
                                    {action('position', 'location', 'Ask position', 'Asked for the position.')}
                                    {action('telemetry', 'usage', 'Ask telemetry', 'Asked for telemetry.')}
                                    {action('nodeinfo', 'about', 'Ask node info', 'Asked for node info.')}
                                    {node && hasPosition(node) && (
                                        <Button
                                            icon='map'
                                            aria-label='Show on map'
                                            onClick={() => onShowOnMap(node)}
                                        >
                                            <span className='desktop-only'>Show on map</span>
                                        </Button>
                                    )}
                                </div>
                            )}

                            {(detail.data?.traceroutes.length ?? 0) > 0 && (
                                <>
                                    <h2>Traceroutes</h2>
                                    {detail.data?.traceroutes.map((trace) => (
                                        <Route
                                            key={trace.id}
                                            trace={trace}
                                        />
                                    ))}
                                </>
                            )}
                        </>
                    )}

                    {tab === 'charts' && (
                        <>
                            <div className='row node-charts-head'>
                                <span className='grow dim small'>What the node reported about itself</span>
                                <Tabs
                                    label='Range'
                                    items={CHART_RANGES}
                                    value={hours}
                                    onChange={setHours}
                                />
                            </div>
                            {!node && (
                                <div className='node-chart-block'>
                                    <Skeleton width='24ch' />
                                    <div className='node-chart'>
                                        <LineChart label='Values' />
                                    </div>
                                </div>
                            )}
                            {node && charts.length === 0 && (
                                <Empty inline>
                                    No telemetry from this node in this range. Ask telemetry on the Overview tab, or wait: nodes send it every half an
                                    hour or so.
                                </Empty>
                            )}
                            {charts.map((chart) => (
                                <div
                                    key={chart.key}
                                    className='node-chart-block'
                                >
                                    <div className='small dim'>{chart.label}</div>
                                    <div className='node-chart'>
                                        <LineChart
                                            spec={chart.spec}
                                            label={chart.label}
                                        />
                                    </div>
                                </div>
                            ))}
                        </>
                    )}

                    {tab === 'links' && (
                        <>
                            <p className='dim small'>Who heard whom over the last 7 days.</p>
                            {node && links.length === 0 && <Empty inline>Nothing heard about its links yet.</Empty>}
                            {/* the tables scroll sideways on their own: the window does not */}
                            {(!node || links.length > 0) && (
                                <div className='table-scroll'>
                                    <table className='compact'>
                                        <tbody>
                                            {!node && <SkeletonRows widths={['22ch', '10ch', '4ch', '10ch']} />}
                                            {links.map((link) => {
                                                const other = link.src === id ? link.dst : link.src
                                                return (
                                                    <tr key={`${link.src}${link.dst}${link.kind}`}>
                                                        <td>
                                                            {link.src === id ? 'heard by ' : 'hears '}
                                                            <button
                                                                type='button'
                                                                className='plain-btn'
                                                                title='Open this node'
                                                                onClick={() => onOpen(other)}
                                                            >
                                                                <strong>{whoIs(names, other)}</strong>
                                                                <span className='dim'> {nodeName(names.get(other), other)}</span>
                                                            </button>
                                                        </td>
                                                        <td className='dim nowrap'>{linkLabel(link.kind).toLowerCase()}</td>
                                                        <td className='nowrap'>
                                                            {link.snr !== null ? <Badge tone={snrTone(link.snr)}>{formatSnr(link.snr)}</Badge> : ''}
                                                        </td>
                                                        <td className='dim nowrap'>
                                                            {link.count}× · {timeAgo(link.last)}
                                                        </td>
                                                    </tr>
                                                )
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </>
                    )}

                    {tab === 'packets' && (
                        <>
                            <p className='dim small'>
                                The last 40 packets of the last 7 days that it sent, that were sent to it, or that it relayed.
                            </p>
                            {node && packets.length === 0 && <Empty inline>No packets logged yet.</Empty>}
                            <div className='table-scroll'>
                                <table className='compact'>
                                    <tbody>
                                        {!node && <SkeletonRows widths={['10ch', '16ch', '9ch', '24ch', '6ch']} />}
                                        {packets.map((p) => (
                                            <tr key={p.id}>
                                                <td className='dim nowrap'>{messageTime(p.time)}</td>
                                                <td className='nowrap'>
                                                    {whoIs(names, p.from_id)} → {whoIs(names, p.to_id)}
                                                </td>
                                                <td className='nowrap'>{portLabel(p.port)}</td>
                                                <td className='ellipsis-cell'>{p.summary}</td>
                                                <td className='dim nowrap'>
                                                    {p.direction === 'out' ? 'sent' : p.via_mqtt ? 'MQTT' : hopsText(p.hops)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </>
                    )}
                </div>
            </div>
        </Dialog>
    )
}

/** A tab's name and, gray, how many rows it holds. */
const TabCount: React.FC<{ count: number; children: React.ReactNode }> = ({ count, children }) => (
    <>
        {children}
        {count > 0 && <span className='dim'> {count}</span>}
    </>
)
