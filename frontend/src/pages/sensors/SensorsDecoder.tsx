import React from 'react'

import { api } from '../../lib/api'
import type { SensorsStatus } from '../../lib/api'
import { usePoll } from '../../lib/usePoll'
import { DecoderDialog } from '../sdr/DecoderView'
import { eventFields } from './fields'

/**
 * The Decoder window of the Sensors page: the same tool as on the SDR page, with what this service has.
 * rtl_433 holds the dongle itself, so there is no picture of the signal: the steps and the last transmission,
 * asked for while the window is open.
 */
export const SensorsDecoder: React.FC<{ status?: SensorsStatus; onClose: () => void }> = ({ status, onClose }) => {
    const s = status?.live ? status.status : null
    // what this run decoded: an older transmission says nothing about the decoder now
    const latest = usePoll(() => api.sensors.log({ limit: 1 }), 2000).data?.[0]
    const last = latest && s && latest.time >= s.since ? latest : undefined
    const model = last && typeof last.event.model === 'string' ? last.event.model : 'Sensor'
    return (
        <DecoderDialog
            about='sensors'
            kind='sensors'
            resetKey='sensors'
            note={s ? undefined : 'The service is starting.'}
            sensor={{
                count: s?.packets ?? 0,
                fresh: Boolean(status && last && status.now - last.time < 15),
                last: last && {
                    title: last.name || model,
                    time: last.time,
                    freq: last.freq,
                    rssi: last.rssi,
                    fields: eventFields(last.event)
                }
            }}
            onClose={onClose}
        />
    )
}
