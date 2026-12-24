import React from 'react'

import type { SondesStatus } from '../../lib/api'
import { mhzLabel } from '../../lib/format'
import { DecoderDialog } from '../sdr/DecoderView'
import { scopeSocket } from '../sdr/scopeData'

// one function for the life of the page: a new one would connect again
const onScope = scopeSocket('/api/sondes/scope')

/**
 * The Decoder window of the Sondes page: the same tool as next to the waterfall of the SDR page, fed by the
 * Sondes service. The pictures come while the service stays on a frequency; while it looks through the band
 * there is no one channel to show.
 */
export const SondesDecoder: React.FC<{ status?: SondesStatus; onClose: () => void }> = ({ status, onClose }) => {
    const s = status?.live ? status.status : null
    const searching = !s || s.mode === 'search' || s.mode === 'start'
    const named = s?.detected && status && status.now - s.detected.time < 120 && s.detected.freq === s.freq ? s.detected.model : null
    // the sonde of this frequency: the status keeps the last one for two minutes after the service moved on
    const sonde = s?.sonde && s.sonde.freq === s.freq ? s.sonde : null
    return (
        <DecoderDialog
            about={s?.freq && !searching ? `sondes · ${mhzLabel(s.freq)}` : 'sondes'}
            kind='sondes'
            onScope={onScope}
            resetKey={String(searching ? 'search' : s?.freq)}
            note={
                !s
                    ? (status?.status?.error ?? 'The service is starting.')
                    : searching
                      ? 'Looking through the band 400–406 MHz for a signal. The picture comes when the service stops on a frequency.'
                      : undefined
            }
            sonde={{
                snr: s && !searching && s.level !== null && s.noise !== null ? s.level - s.noise : null,
                model: sonde?.type ?? named,
                count: s?.frames ?? 0,
                // by the hub's clock; the status is written every two seconds and asked for every three
                fresh: Boolean(status && s?.last && sonde && status.now - s.last < 8),
                last:
                    sonde && s?.last
                        ? {
                              serial: sonde.serial,
                              model: sonde.type,
                              frame: sonde.frame,
                              time: s.last,
                              alt: sonde.alt,
                              velV: sonde.vel_v,
                              lat: sonde.lat,
                              lon: sonde.lon,
                              temp: sonde.temp ?? null,
                              humidity: sonde.humidity ?? null
                          }
                        : undefined
            }}
            onClose={onClose}
        />
    )
}
