import type { BadgeTone } from '../../components/ui'
import type { MeshLink, MeshLinkKind, MeshNode, MeshPosition } from '../../lib/api'
import { plural } from '../../lib/format'
import { bearing, distance, formatBearing, formatDistance } from '../../map/geo'

export type NodeIndex = Map<string, MeshNode>

export const indexNodes = (nodes: MeshNode[] | undefined): NodeIndex => new Map((nodes ?? []).map((n) => [n.id, n]))

export const nodeName = (node: MeshNode | undefined, id?: string | null): string =>
    node?.long_name || node?.short_name || node?.id || id || 'unknown'

export const nodeShort = (node: MeshNode | undefined, id?: string | null): string => node?.short_name || (id ?? node?.id ?? '?').slice(-4)

/** "Name (ABCD)" for a node id, "everyone" for a broadcast. */
export const whoIs = (nodes: NodeIndex, id: string | null | undefined): string =>
    !id ? 'unknown' : id === '^all' ? 'everyone' : nodeShort(nodes.get(id), id)

/** How good a signal is, in three steps. The limit of a LoRa receiver is around -12 dB (MediumFast). */
export const snrTone = (snr: number | null | undefined): BadgeTone =>
    snr === null || snr === undefined ? 'gray' : snr >= 0 ? 'green' : snr >= -10 ? 'amber' : 'red'

export const snrWord = (snr: number | null | undefined): string =>
    snr === null || snr === undefined ? 'unknown' : snr >= 0 ? 'good' : snr >= -10 ? 'fair' : 'weak'

export const formatSnr = (snr: number | null | undefined): string => (snr === null || snr === undefined ? '—' : `${snr > 0 ? '+' : ''}${snr} dB`)

export const hopsText = (hops: number | null | undefined): string =>
    hops === null || hops === undefined ? '—' : hops === 0 ? 'direct' : plural(hops, 'hop')

export const hasPosition = <T extends { lat: number | null; lon: number | null }>(item: T | null | undefined): item is T & { lat: number; lon: number } =>
    !!item && item.lat !== null && item.lon !== null

/** Metres between this node and another one, when both are known. */
const distanceTo = (me: MeshPosition | null | undefined, node: MeshNode | undefined): number | null =>
    me && hasPosition(node) ? distance([me.lon, me.lat], [node.lon, node.lat]) : null

export const rangeText = (me: MeshPosition | null | undefined, node: MeshNode | undefined): string => {
    const metres = distanceTo(me, node)
    if (metres === null || !me || !hasPosition(node)) {
        return '—'
    }
    return `${formatDistance(metres)} ${formatBearing(bearing([me.lon, me.lat], [node.lon, node.lat]))}`
}

export const PORTS: Record<string, { label: string; tone: BadgeTone }> = {
    TEXT_MESSAGE_APP: { label: 'Text', tone: 'green' },
    POSITION_APP: { label: 'Position', tone: 'blue' },
    NODEINFO_APP: { label: 'Node info', tone: 'purple' },
    TELEMETRY_APP: { label: 'Telemetry', tone: 'teal' },
    ROUTING_APP: { label: 'Routing', tone: 'gray' },
    TRACEROUTE_APP: { label: 'Traceroute', tone: 'amber' },
    NEIGHBORINFO_APP: { label: 'Neighbors', tone: 'amber' },
    WAYPOINT_APP: { label: 'Waypoint', tone: 'blue' },
    MAP_REPORT_APP: { label: 'Map report', tone: 'blue' },
    STORE_FORWARD_APP: { label: 'Store & forward', tone: 'gray' },
    RANGE_TEST_APP: { label: 'Range test', tone: 'amber' },
    ADMIN_APP: { label: 'Admin', tone: 'red' },
    ENCRYPTED: { label: 'Encrypted', tone: 'gray' }
}

export const portLabel = (port: string | null | undefined): string =>
    PORTS[port ?? '']?.label ??
    (port ?? 'Unknown')
        .replace(/_APP$/, '')
        .toLowerCase()
        .replace(/_/g, ' ')

export const LINK_KINDS: { kind: MeshLinkKind; label: string; note: string }[] = [
    { kind: 'direct', label: 'Heard directly', note: 'This node received the packet from its sender, no hop between.' },
    { kind: 'relay', label: 'Last relay', note: 'The node that handed a relayed packet to this one.' },
    { kind: 'path', label: 'One hop away', note: 'A sender one hop away and the relay that heard it. No signal figure.' },
    { kind: 'neighbor', label: 'Neighbor reports', note: 'What nodes say they hear themselves (Neighbor info module).' },
    { kind: 'trace', label: 'Traceroutes', note: 'Hops measured by a traceroute.' }
]

export const linkLabel = (kind: MeshLinkKind): string => LINK_KINDS.find((k) => k.kind === kind)?.label ?? kind

/** The strongest evidence first: what a pair of nodes is drawn as when several kinds connect them. */
const KIND_RANK: MeshLinkKind[] = ['direct', 'relay', 'trace', 'neighbor', 'path']

/** Both directions and every kind of evidence between two nodes, as one line on a map or graph. */
export interface Pair {
    key: string
    a: string
    b: string
    kind: MeshLinkKind
    snr: number | null
    count: number
    last: number
    links: MeshLink[]
}

export const pairLinks = (links: MeshLink[], kinds: ReadonlySet<MeshLinkKind>): Pair[] => {
    const pairs = new Map<string, Pair>()
    for (const link of links) {
        if (!kinds.has(link.kind)) {
            continue
        }
        const [a, b] = link.src < link.dst ? [link.src, link.dst] : [link.dst, link.src]
        const key = `${a}|${b}`
        const pair = pairs.get(key)
        if (!pair) {
            pairs.set(key, { key, a, b, kind: link.kind, snr: link.snr, count: link.count, last: link.last, links: [link] })
            continue
        }
        pair.links.push(link)
        pair.count += link.count
        pair.last = Math.max(pair.last, link.last)
        const better = KIND_RANK.indexOf(link.kind) < KIND_RANK.indexOf(pair.kind)
        if (better) {
            pair.kind = link.kind
        }
        // the weaker direction decides whether a link works both ways
        if (link.snr !== null && (better || pair.snr === null || (link.kind === pair.kind && link.snr < pair.snr))) {
            pair.snr = link.snr
        }
    }
    return [...pairs.values()]
}

export const WINDOWS: { hours: number; label: string }[] = [
    { hours: 1, label: '1 h' },
    { hours: 6, label: '6 h' },
    { hours: 24, label: '24 h' },
    { hours: 168, label: '7 d' },
    { hours: 720, label: '30 d' },
    { hours: 0, label: 'All' }
]

/** The reactions offered under a message, and the emoji the composer offers. No picker library: the hub works offline. */
export const REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🙏', '✅', '👋']

export const EMOJI = (
    '😀 😁 😂 🤣 😊 😉 😍 😎 🤔 😐 😴 😮 😢 😭 😡 🥶 🥵 🤒 ' +
    '👍 👎 👌 🙏 👏 💪 👋 🤝 ✌️ 🤞 👀 ' +
    '❤️ 🔥 ⭐ ✅ ❌ ⚠️ ❓ ❗ 💯 🎉 ' +
    '📡 📍 🗺️ 🧭 🔋 🔌 📶 ⛰️ 🏕️ 🚗 🚶 ⛈️ ☀️ 🌙 ❄️ 🌊'
).split(' ')

/** Why something sent did not arrive, in words. `status` is "failed: <REASON>" from the node. */
export const failText = (status: string | null | undefined): string => {
    const reason = (status ?? '').replace('failed: ', '')
    switch (reason) {
        case 'MAX_RETRANSMIT':
            return 'no node confirmed it'
        case 'NO_RESPONSE':
        case 'no answer':
            return 'no answer'
        case 'NO_CHANNEL':
            return 'the other node lacks this channel'
        case 'PKI_UNKNOWN_PUBKEY':
        case 'PKI_FAILED':
            return 'the key of the node is not known yet'
        case 'DUTY_CYCLE_LIMIT':
            return 'air time limit reached, try later'
        default:
            return reason.toLowerCase().replace(/_/g, ' ')
    }
}

const WEATHER_FRESH = 6 * 3600

/** What a node says about the weather, if it said so lately: "18.5 °C · 62%". */
export const weatherText = (
    node: { temperature: number | null; humidity: number | null; pressure?: number | null; env_time?: number | null; last_heard: number | null },
    full = false
): string | undefined => {
    const at = node.env_time ?? node.last_heard ?? 0
    if (node.temperature === null || Date.now() / 1000 - at > WEATHER_FRESH) {
        return undefined
    }
    return [
        `${node.temperature.toFixed(1)} °C`,
        node.humidity !== null && node.humidity > 0 ? `${Math.round(node.humidity)}%` : undefined,
        full && node.pressure ? `${Math.round(node.pressure)} hPa` : undefined
    ]
        .filter(Boolean)
        .join(' · ')
}
