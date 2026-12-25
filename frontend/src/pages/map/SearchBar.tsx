/**
 * The search on the map: one field for everything. The things of the hub (saved places, nodes, aircraft, balloons,
 * sensors, tracks) are matched here, addresses and names of the map come from the hub: first the stored maps, then,
 * when they do not have it, the internet. The list is one: it never says where a line came from (the user's choice).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react'

import { Icon, type IconName } from '../../components/Icon'
import { Button } from '../../components/ui'
import { api, type FoundPlace, type MapLive, type PlaceCollection, type SensorDevice, type Track } from '../../lib/api'
import { useDebounced } from '../../lib/useDebounced'
import { COLORS } from '../../map/colors'
import { type CoordFormat, distance, formatCoord, formatDistance, type LngLat, parseCoord } from '../../map/geo'
import { anchorOf, KIND_LABEL } from './util'

/** What was picked: a thing of the hub by its id, or a spot of the map. */
export type SearchPick =
    | { kind: 'place'; id: number }
    | { kind: 'node' | 'aircraft'; id: string; at: LngLat }
    | { kind: 'sonde'; id: number; at: LngLat }
    | { kind: 'sensor'; id: number }
    | { kind: 'track'; track: Track }
    | { kind: 'found'; found: FoundPlace }
    | { kind: 'location'; at: LngLat }

interface Row {
    key: string
    icon: IconName
    color?: string
    name: string
    detail?: string
    at?: LngLat
    pick: SearchPick
}

interface Props {
    places?: PlaceCollection
    live?: MapLive
    format: CoordFormat
    /** the middle of the view: what is near comes first */
    center: () => LngLat
    /** where distances are told from */
    origin?: LngLat
    /** changes when "/" is pressed: back to the field */
    asked: number
    onPick: (pick: SearchPick) => void
    onClose: () => void
}

/** Rows of the hub's own things: a busy sky must not push the addresses out of the list. */
const OWN_ROWS = 8
/** Of these at most so many: the user's own things come first and are never cut by them. */
const EACH = 4
/** The internet is asked when the typing has really stopped. */
const ONLINE_MS = 700

const FOUND_ICON: Record<FoundPlace['kind'], IconName> = { house: 'house', street: 'route', city: 'city', place: 'location', water: 'location' }

const wordsOf = (text: string) => text.toLowerCase().split(/\s+/).filter(Boolean)

/** Every word is somewhere in the texts. */
const has = (words: string[], ...texts: (string | null | undefined)[]) => {
    const all = texts.filter(Boolean).join(' ').toLowerCase()
    return words.every((w) => all.includes(w))
}

/** "bus_station" as words. */
const kindText = (sub: string) => (sub ? sub[0].toUpperCase() + sub.slice(1).replace(/_/g, ' ') : '')

const detailOf = (r: FoundPlace) =>
    [r.approx && 'Approximate', r.kind === 'place' || r.kind === 'water' ? kindText(r.sub) : '', r.detail].filter(Boolean).join(' · ')

/** Addresses and names of the map for the words, and whether an answer is still on its way. */
const useFound = (text: string, center: () => LngLat): { found: FoundPlace[]; busy: boolean; fresh: boolean } => {
    const asked = useDebounced(text.trim(), 200)
    const [state, setState] = useState<{ text: string; found: FoundPlace[]; busy: boolean }>({ text: '', found: [], busy: false })
    const centerRef = useRef(center)
    centerRef.current = center
    useEffect(() => {
        if (asked.length < 2 || parseCoord(asked)) {
            setState({ text: asked, found: [], busy: false })
            return
        }
        let gone = false
        let timer = 0
        const at = centerRef.current()
        const end = (found: FoundPlace[]) => !gone && setState({ text: asked, found, busy: false })
        // the lines found before stay while the next ones come
        setState((was) => ({ ...was, busy: true }))
        api.search.stored(asked, at).then(
            ({ results, more }) => {
                if (gone || !more) {
                    end(results)
                    return
                }
                setState({ text: asked, found: results, busy: true })
                timer = window.setTimeout(() => {
                    api.search.online(asked, at).then(
                        (answer) => end(answer.results),
                        () => end(results)
                    )
                }, ONLINE_MS)
            },
            () => end([])
        )
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [asked])
    // `fresh`: these lines are for the words in the field, not for the ones before
    return { found: state.found, busy: state.busy || asked !== text.trim(), fresh: state.text === text.trim() }
}

export const SearchBar: React.FC<Props> = ({ places, live, format, center, origin, asked, onPick, onClose }) => {
    const [text, setText] = useState('')
    const [open, setOpen] = useState(true)
    // the row the arrows are on, by its key: the list may change under it. None: the first
    const [marked, setMarked] = useState<string>()
    // Enter was pressed before the answer came: its first line is taken when it does
    const [hasty, setHasty] = useState(false)
    const [tracks, setTracks] = useState<Track[]>([])
    const [sensors, setSensors] = useState<{ text: string; rows: SensorDevice[] }>({ text: '', rows: [] })
    const input = useRef<HTMLInputElement>(null)
    const list = useRef<HTMLDivElement>(null)
    const { found, busy, fresh } = useFound(text, center)
    const words = useMemo(() => wordsOf(text), [text])
    const typed = text.trim().length > 1

    useEffect(() => {
        if (asked) {
            input.current?.focus()
            input.current?.select()
        }
    }, [asked])

    useEffect(() => {
        api.tracks.list().then(setTracks, () => undefined)
    }, [])
    const sensorText = useDebounced(text.trim(), 200)
    useEffect(() => {
        if (sensorText.length < 2) {
            return
        }
        let gone = false
        api.sensors.page({ offset: 0, limit: 20, q: sensorText }).then(
            (page) => !gone && setSensors({ text: sensorText, rows: page.rows.filter((s) => s.places) }),
            () => undefined
        )
        return () => {
            gone = true
        }
    }, [sensorText])

    const rows = useMemo<Row[]>(() => {
        if (!typed) {
            return []
        }
        const spot = parseCoord(text)
        if (spot) {
            return [{ key: 'spot', icon: 'locate', name: formatCoord(spot[1], spot[0], format), at: spot, pick: { kind: 'location', at: spot } }]
        }
        const saved = places?.features ?? []
        const named = saved.filter(({ properties: p }) => has(words, p.name, p.note))
        const rowsOf = (list: typeof saved): Row[] =>
            list.map((place) => {
                const { id, name, kind, address } = place.properties
                return {
                    key: `place-${id}`,
                    icon: kind === 'route' ? 'route' : kind === 'area' ? 'area' : 'location',
                    color: COLORS[kind],
                    name,
                    detail: address || KIND_LABEL[kind],
                    at: anchorOf(place),
                    pick: { kind: 'place', id }
                }
            })
        const own = rowsOf(named)
        // found by the address alone: after the city or the street itself, which was more likely meant
        const there = rowsOf(saved.filter((place) => !named.includes(place) && has(words, place.properties.address))).slice(0, EACH)
        const others: Row[][] = [
            (live?.nodes ?? [])
                .filter((n) => has(words, n.long_name, n.short_name, n.id))
                .map((n) => ({
                    key: `node-${n.id}`,
                    icon: 'mesh',
                    color: COLORS.node,
                    name: n.long_name || n.short_name || n.id,
                    detail: 'Mesh node',
                    at: [n.lon, n.lat],
                    pick: { kind: 'node', id: n.id, at: [n.lon, n.lat] }
                })),
            (sensorText.length > 1 && sensors.text === sensorText ? sensors.rows : []).map((s) => ({
                key: `sensor-${s.id}`,
                icon: 'sensors',
                name: s.name || s.model,
                detail: s.name ? `Sensor · ${s.model}` : 'Sensor',
                pick: { kind: 'sensor', id: s.id }
            })),
            (live?.aircraft ?? [])
                .filter((a) => has(words, a.flight, a.reg, a.hex, a.type))
                .map((a) => ({
                    key: `aircraft-${a.hex}`,
                    icon: 'aircraft',
                    color: COLORS.aircraft,
                    name: a.flight.trim() || a.reg || a.hex.toUpperCase(),
                    detail: ['Aircraft', a.type].filter(Boolean).join(' · '),
                    at: [a.lon, a.lat],
                    pick: { kind: 'aircraft', id: a.hex, at: [a.lon, a.lat] }
                })),
            (live?.sondes ?? [])
                .filter((s) => has(words, s.serial, s.model))
                .map((s) => ({
                    key: `sonde-${s.id}`,
                    icon: 'sonde',
                    color: COLORS.sonde,
                    name: s.serial,
                    detail: 'Weather balloon',
                    at: [s.lon, s.lat],
                    pick: { kind: 'sonde', id: s.id, at: [s.lon, s.lat] }
                })),
            tracks
                .filter((t) => has(words, t.name))
                .map((t) => ({
                    key: `track-${t.id}`,
                    icon: 'track',
                    color: COLORS.track,
                    name: t.name,
                    detail: `Track · ${formatDistance(t.distance)}`,
                    pick: { kind: 'track', track: t }
                }))
        ]
        const mine = [...own, ...others.flatMap((group) => group.slice(0, EACH))].slice(0, OWN_ROWS)
        const spots: Row[] = found.map((r) => ({
            key: `found-${r.kind}-${r.name}-${r.lon}-${r.lat}`,
            icon: FOUND_ICON[r.kind],
            name: r.name,
            detail: detailOf(r),
            at: [r.lon, r.lat],
            pick: { kind: 'found', found: r }
        }))
        // "4307 Valley": an address is meant
        return /^\d+\w?\s+\D/.test(text.trim()) ? [...spots, ...mine, ...there] : [...mine, ...spots, ...there]
    }, [typed, text, words, format, places, live, sensors, sensorText, tracks, found])

    useEffect(() => {
        setMarked(undefined)
        setHasty(false)
    }, [text])
    const at = Math.max(
        0,
        rows.findIndex((row) => row.key === marked)
    )
    useEffect(() => {
        list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
    }, [at])

    const pick = (row: Row) => {
        setOpen(false)
        input.current?.blur() // a phone's keyboard goes away: the map is under it
        onPick(row.pick)
    }

    useEffect(() => {
        if (hasty && fresh && (rows.length > 0 || !busy)) {
            setHasty(false)
            if (rows[0]) {
                pick(rows[0])
            }
        }
    }, [hasty, fresh, busy, rows]) // eslint-disable-line react-hooks/exhaustive-deps

    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'Escape') {
            // the popup and the tools of the page listen to it too
            e.preventDefault()
            e.stopPropagation()
            if (text) {
                setText('')
                setOpen(true)
            } else {
                onClose()
            }
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
            setMarked(rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))]?.key)
        } else if (e.key === 'Enter' && typed) {
            e.preventDefault()
            if (rows[at] && (fresh || marked !== undefined)) {
                pick(rows[at])
            } else {
                setHasty(true)
            }
        }
    }

    const listed = open && typed
    return (
        <div
            className='map-search floating'
            role='search'
        >
            <div className='map-search-field'>
                <Icon
                    name={busy && typed ? 'loading' : 'search'}
                    className={busy && typed ? 'spin' : undefined}
                />
                <input
                    ref={input}
                    autoFocus
                    value={text}
                    type='text'
                    inputMode='search'
                    enterKeyHint='search'
                    autoComplete='off'
                    autoCorrect='off'
                    spellCheck={false}
                    placeholder='Address, place, node, sensor…'
                    role='combobox'
                    aria-label='Search on the map'
                    aria-expanded={listed}
                    aria-controls='map-search-list'
                    aria-activedescendant={listed && rows[at] ? `map-search-${at}` : undefined}
                    onChange={(e) => {
                        setText(e.target.value)
                        setOpen(true)
                    }}
                    onFocus={() => setOpen(true)}
                    onKeyDown={onKey}
                />
                <Button
                    variant='ghost'
                    className='close-btn'
                    aria-label='Close the search'
                    title='Close'
                    onClick={onClose}
                >
                    <Icon name='close' />
                </Button>
            </div>
            {listed && (rows.length > 0 || !busy) && (
                <div
                    ref={list}
                    id='map-search-list'
                    className='rows'
                    role='listbox'
                    aria-label='Found'
                >
                    {rows.map((row, i) => (
                        <button
                            key={row.key}
                            id={`map-search-${i}`}
                            type='button'
                            role='option'
                            tabIndex={-1}
                            aria-selected={i === at}
                            className='map-search-row'
                            onPointerMove={() => setMarked(row.key)}
                            onClick={() => pick(row)}
                        >
                            <span
                                className='map-search-icon'
                                style={row.color ? { color: row.color } : undefined}
                            >
                                <Icon name={row.icon} />
                            </span>
                            <span className='grow'>
                                <span className='ellipsis'>{row.name}</span>
                                {row.detail && <span className='ellipsis dim small'>{row.detail}</span>}
                            </span>
                            {row.at && origin && <span className='dim small'>{formatDistance(distance(origin, row.at))}</span>}
                        </button>
                    ))}
                    {rows.length === 0 && <div className='map-search-none dim'>Nothing found</div>}
                </div>
            )}
        </div>
    )
}
