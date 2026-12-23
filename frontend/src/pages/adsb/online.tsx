import React, { useEffect, useMemo, useState } from 'react'

import { api, type AdsbOnlineInfo, type AdsbPhoto, type AdsbRoute } from '../../lib/api'
import { readPrefs, writePrefs } from '../../lib/prefs'

const PHOTO_URL = 'https://api.planespotters.net/pub/photos/hex/'
const photos = new Map<string, Promise<AdsbPhoto | null>>()

// answers (also "no photo") are kept in the browser for a day: [when, photo]
const KEPT_KEY = 'hub.adsb.photos'
const KEEP_MS = 86400_000
const KEEP_MAX = 300
type Kept = Record<string, [number, AdsbPhoto | null]>

const keep = (hex: string, photo: AdsbPhoto | null) => {
    const now = Date.now()
    const kept = Object.entries(readPrefs<Kept>(KEPT_KEY, {})).filter(([key, [at]]) => key !== hex && now - at < KEEP_MS)
    kept.sort((a, b) => b[1][0] - a[1][0])
    writePrefs(KEPT_KEY, Object.fromEntries([[hex, [now, photo]], ...kept.slice(0, KEEP_MAX - 1)]))
}

/**
 * The photo of an airframe, asked by the browser itself (as tar1090 does): planespotters.net wants a
 * contact address in the User-Agent of a server, a browser is fine. The image is their large thumbnail:
 * the small one is blurred at the width of a card.
 */
const photoOf = (hex: string): Promise<AdsbPhoto | null> => {
    const known = readPrefs<Kept>(KEPT_KEY, {})[hex]
    if (known && Date.now() - known[0] < KEEP_MS) {
        return Promise.resolve(known[1])
    }
    let answer = photos.get(hex)
    if (!answer) {
        answer = fetch(PHOTO_URL + encodeURIComponent(hex), { referrerPolicy: 'no-referrer', credentials: 'omit' })
            .then((r) => {
                if (!r.ok) {
                    throw new Error(`HTTP ${r.status}`)
                }
                return r.json()
            })
            .then((body: { photos?: { thumbnail: { src: string }; thumbnail_large?: { src: string }; link?: string; photographer?: string }[] } | null) => {
                const p = body?.photos?.[0]
                const photo = p
                    ? {
                          src: (p.thumbnail_large ?? p.thumbnail).src,
                          link: p.link ?? null,
                          photographer: p.photographer ?? null,
                          source: 'planespotters.net'
                      }
                    : null
                keep(hex, photo)
                return photo
            })
            .catch(() => null) // no internet now: ask again next time
            .finally(() => photos.delete(hex))
        photos.set(hex, answer)
    }
    return answer
}

/**
 * What the internet knows about an airframe and a flight: a photo (planespotters.net, else the one on
 * airport-data.com that adsbdb.com points to) and facts, the route of a callsign (adsbdb.com). Asked only when the setting allows it; the hub caches the facts and routes.
 */
export const useOnlineAircraft = (hex: string | undefined, enabled: boolean) => {
    // photo undefined: planespotters.net has not answered yet, so the other photo does not flash before theirs
    const [state, setState] = useState<{ hex?: string; photo?: AdsbPhoto | null; info: AdsbOnlineInfo | null }>({ photo: null, info: null })
    useEffect(() => {
        if (!hex || !enabled || hex.startsWith('~')) {
            setState({ photo: null, info: null })
            return
        }
        let gone = false
        setState({ hex, info: null })
        api.adsb
            .onlineAircraft(hex)
            .then((answer) => !gone && setState((s) => ({ ...s, hex, info: answer.info })))
            .catch(() => undefined) // no answer: the window shows what the offline database has
        void photoOf(hex).then((photo) => !gone && setState((s) => ({ ...s, hex, photo })))
        return () => {
            gone = true
        }
    }, [hex, enabled])
    const other = state.info?.photo
    const photo = useMemo<AdsbPhoto | null>(
        () => (state.photo === null && other ? { ...other, photographer: null, source: 'airport-data.com' } : (state.photo ?? null)),
        [state.photo, other]
    )
    return state.hex === hex ? { photo, info: state.info } : { photo: null, info: null }
}

export const useRoute = (callsign: string | null | undefined, enabled: boolean): AdsbRoute | null => {
    const [route, setRoute] = useState<{ callsign?: string; route: AdsbRoute | null }>({ route: null })
    useEffect(() => {
        if (!callsign || !enabled || !/^[A-Z0-9]{2,8}$/.test(callsign)) {
            setRoute({ route: null })
            return
        }
        let gone = false
        api.adsb
            .onlineRoute(callsign)
            .then((answer) => !gone && setRoute({ callsign, route: answer.route }))
            .catch(() => !gone && setRoute({ callsign, route: null }))
        return () => {
            gone = true
        }
    }, [callsign, enabled])
    return route.callsign === callsign ? route.route : null
}

/** The photo, with the photographer and a link to the page it comes from (the sites ask for both). */
export const AircraftPhoto: React.FC<{ photo: AdsbPhoto | null; large?: boolean }> = ({ photo, large }) => {
    const [failed, setFailed] = useState(false)
    useEffect(() => setFailed(false), [photo])
    if (!photo || failed) {
        return null
    }
    return (
        <figure className={`ac-photo${large ? ' large' : ''}`}>
            <a
                href={photo.link ?? undefined}
                target='_blank'
                rel='noopener noreferrer'
                title={`Open on ${photo.source}`}
            >
                <img
                    src={photo.src}
                    alt='Photo of the aircraft'
                    loading='lazy'
                    referrerPolicy='no-referrer'
                    onError={() => setFailed(true)}
                />
            </a>
            <figcaption className='dim small'>
                {photo.photographer ? `© ${photo.photographer} · ${photo.source}` : `Photo: ${photo.source}`}
            </figcaption>
        </figure>
    )
}

const place = (a: AdsbRoute['origin']) => (a ? `${a.iata || a.icao || '?'}${a.city ? ` ${a.city}` : ''}` : '?')

/** "SFO San Francisco → LAX Los Angeles", with the airline when it is known. */
export const RouteLine: React.FC<{ route: AdsbRoute | null }> = ({ route }) =>
    route && (route.origin || route.destination) ? (
        <div className='ac-route'>
            <span title={route.origin?.name ?? undefined}>{place(route.origin)}</span>
            <span className='dim'> → </span>
            {route.midpoint && (
                <>
                    <span title={route.midpoint.name ?? undefined}>{place(route.midpoint)}</span>
                    <span className='dim'> → </span>
                </>
            )}
            <span title={route.destination?.name ?? undefined}>{place(route.destination)}</span>
            {route.airline && <span className='dim'> · {route.airline}</span>}
        </div>
    ) : null
