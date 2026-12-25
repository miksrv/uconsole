/**
 * The decoder of the receiver, as it comes. Outside 400-406 MHz: what rtl_433 makes of the samples of the span
 * (hub/sdr_decode.py), stored like the Sensors service stores it: the sensor's window (a click on a row) has the
 * same transmissions, readings and places. Inside it: the frames of the weather balloon on the tuned frequency
 * (hub/sdr_sondes.py), stored like the Sondes service stores them. The frequency picks, not the user.
 */
import React from 'react'

import { FreqLink } from '../../components/FreqLink'
import { Icon } from '../../components/Icon'
import { Badge } from '../../components/ui'
import { clockTime, mhz, plural, signedDb } from '../../lib/format'
import { KindChip } from '../sensors/KindChip'
import { fieldInfo, formatValue, mainValues, sensorIdentity, sensorTitle } from '../sensors/fields'
import { useSensorWindow } from '../sensors/sensorContext'
import { openFlight } from '../sondes/util'
import { formatClimb, formatHeight } from '../sondes/util'
import { isFrame } from './receiver'
import type { DecodedFrame, DecodedPacket, SdrState } from './receiver'


/** The name of what is decoded: a link that opens the Decoder view next to the waterfall. */
const ViewLink: React.FC<{ viewOpen: boolean; onView: () => void; children: React.ReactNode }> = ({ viewOpen, onView, children }) => (
    <button
        type='button'
        className='plain-btn sdr-decode-title'
        aria-pressed={viewOpen}
        title={viewOpen ? 'Close the decoder view' : 'Show what the decoder sees: the signal, its bits, the steps of the decoding'}
        onClick={onView}
    >
        <strong>{children}</strong>
        <Icon
            name={viewOpen ? 'forward' : 'back'}
            size={13}
        />
    </button>
)

interface ViewProps {
    viewOpen: boolean
    onView: () => void
}

const SondesPanel: React.FC<{ state: SdrState; frames: DecodedFrame[] } & ViewProps> = ({ state, frames, viewOpen, onView }) => {
    const decode = state.decode
    const sonde = decode?.sonde
    if (!decode) {
        return null
    }
    return (
        <div className='sdr-decode'>
            <div className='sdr-decode-head'>
                <i className='listen-dot' />
                <ViewLink
                    viewOpen={viewOpen}
                    onView={onView}
                >
                    Decoding sondes
                </ViewLink>
                <span className='dim'>
                    {mhz(sonde?.freq ?? state.freq, 3)} MHz · {plural(decode.count, 'frame')}
                    {sonde?.model ? ` · ${sonde.serial ? '' : 'looks like '}${sonde.model}` : ''}
                    {sonde && sonde.snr !== null ? ` · signal ${signedDb(sonde.snr)}` : ''}
                    {state.scan ? ' · waits while the scan runs' : ''}
                    {decode.dropped > 0 ? ` · ${decode.dropped} blocks skipped (the uConsole is busy)` : ''}
                </span>
                {decode.error && <Badge tone='red'>{decode.error}</Badge>}
                <span className='grow' />
                <a
                    className='dim'
                    href='#/sondes'
                >
                    All flights
                </a>
            </div>
            <div className='sdr-decode-rows'>
                {frames.length === 0 && (
                    <div className='dim sdr-decode-empty'>
                        Nothing yet. A weather balloon sends a frame a second for the two hours of its flight. Only the tuned frequency is decoded:
                        put it on the signal.
                    </div>
                )}
                {frames.map((f) => (
                    <div
                        role='button'
                        tabIndex={0}
                        key={`${f.time} ${f.packet}`} // the numbers start again with the decoder
                        className='sdr-decode-row'
                        title='Open the flight: its path, what it measured'
                        onClick={() => f.sonde && openFlight(f.sonde)}
                        onKeyDown={(e) => {
                            if (f.sonde && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault()
                                openFlight(f.sonde)
                            }
                        }}
                    >
                        <span className='dim mono'>{clockTime(f.time, true)}</span>
                        <span className='ellipsis'>
                            <strong>{f.serial}</strong> <span className='dim small'>{f.model}</span>
                        </span>
                        <span className='sdr-decode-values grow ellipsis'>
                            <span>
                                <span className='dim'>Frame</span> {f.frame}
                            </span>
                            <span>
                                <span className='dim'>Height</span> {formatHeight(f.alt)}
                            </span>
                            <span>
                                <span className='dim'>Climb</span> {formatClimb(f.velV)}
                            </span>
                        </span>
                        <span className='dim mono nowrap'>{f.snr !== null ? `${f.snr.toFixed(1)} dB` : ''}</span>
                    </div>
                ))}
            </div>
        </div>
    )
}

export const DecodePanel: React.FC<{ state: SdrState; packets: (DecodedPacket | DecodedFrame)[] } & ViewProps> = ({
    state,
    packets: all,
    viewOpen,
    onView
}) => {
    const sensorWindow = useSensorWindow()
    const decode = state.decode
    if (!decode) {
        return null
    }
    if (decode.kind === 'sondes') {
        return (
            <SondesPanel
                state={state}
                frames={all.filter(isFrame)}
                viewOpen={viewOpen}
                onView={onView}
            />
        )
    }
    const packets = all.filter((p): p is DecodedPacket => !isFrame(p))
    const from = mhz(state.center - state.rate / 2, 3)
    const to = mhz(state.center + state.rate / 2, 3)
    return (
        <div className='sdr-decode'>
            <div className='sdr-decode-head'>
                <i className='listen-dot' />
                <ViewLink
                    viewOpen={viewOpen}
                    onView={onView}
                >
                    Decoding sensors
                </ViewLink>
                <span className='dim'>
                    {from} to {to} MHz · {decode.count.toLocaleString()} heard
                    {state.scan ? ' · waits while the scan runs' : ''}
                    {decode.dropped > 0 ? ` · ${decode.dropped} blocks skipped (the uConsole is busy)` : ''}
                </span>
                {decode.error && <Badge tone='red'>{decode.error}</Badge>}
                <span className='grow' />
                <a
                    className='dim'
                    href='#/sensors'
                >
                    All sensors
                </a>
            </div>
            <div className='sdr-decode-rows'>
                {packets.length === 0 && (
                    <div className='dim sdr-decode-empty'>
                        Nothing yet. A weather station speaks about once a minute, a tire sensor while the car moves. Everything in the span is
                        decoded, not only the tuned frequency.
                    </div>
                )}
                {packets.map((p) => (
                    // not a <button>: the frequency inside is a link of its own
                    <div
                        role='button'
                        tabIndex={0}
                        key={p.packet}
                        className='sdr-decode-row'
                        title='Open the sensor: its readings over time, its places'
                        onClick={() => sensorWindow.open(p.device)}
                        onKeyDown={(e) => {
                            // only the row's own keys, not the ones of the link in it
                            if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault()
                                sensorWindow.open(p.device)
                            }
                        }}
                    >
                        <span className='dim mono'>{clockTime(p.time, true)}</span>
                        <KindChip kind={p.kind} />
                        <span className='ellipsis'>
                            <strong>{sensorTitle(p)}</strong> <span className='dim small'>{sensorIdentity(p, Boolean(p.name))}</span>
                        </span>
                        <span className='sdr-decode-values grow ellipsis'>
                            {mainValues(p.values)
                                .slice(0, 5)
                                .map(([key, value]) => (
                                    <span key={key}>
                                        <span className='dim'>{fieldInfo(key).label}</span> {formatValue(key, value)}
                                    </span>
                                ))}
                        </span>
                        {p.count === 1 && <Badge tone='blue'>new</Badge>}
                        <span className='dim mono nowrap'>
                            {p.freq ? (
                                <FreqLink
                                    mhz={p.freq}
                                    digits={2}
                                />
                            ) : null}
                            {p.rssi !== null ? ` · ${p.rssi.toFixed(0)} dB` : ''}
                        </span>
                        <span
                            className={p.placed ? 'sdr-decode-placed' : 'dim'}
                            title={p.placed ? 'Stored with the place where it was heard' : 'No GPS fix at that moment: stored without a place'}
                        >
                            <Icon
                                name='locate'
                                size={13}
                            />
                        </span>
                    </div>
                ))}
            </div>
        </div>
    )
}
