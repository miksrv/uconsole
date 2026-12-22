import React, { useEffect, useRef, useState } from 'react'

import { Badge, Button, Dialog, Empty } from '../../components/ui'
import { hzLabel, mhz } from '../../lib/format'
import { MODE_LABEL, type Receiver, type SdrState, tuneTo } from './receiver'
import { guess, type Measured, measure, wikiSearch } from './signals'

const AVERAGE_ROWS = 20 // one second of waterfall
const FIRST_ROWS = 8 // enough for the first answer

/**
 * "What is this?" for a place on the waterfall: the signal there is measured on the rows of the last
 * second (its middle, width and strength, again every second), then matched against the band table
 * in `signals.ts`. With the receiver off nothing is measured: the guess is from the frequency alone.
 */
export const IdentifyWindow: React.FC<{ receiver: Receiver; state: SdrState; at: number; onClose: () => void }> = ({
    receiver,
    state,
    at,
    onClose
}) => {
    const [measured, setMeasured] = useState<Measured>()
    const latest = useRef(state)
    latest.current = state
    const live = !state.off && state.streaming

    useEffect(() => {
        setMeasured(undefined)
        if (!live) {
            return
        }
        const rows: Uint8Array[] = []
        let seq = -1
        let last = 0
        return receiver.onRow((row) => {
            if (row.seq !== seq) {
                rows.length = 0 // the span moved: start again
                seq = row.seq
            }
            rows.push(row.bins.slice())
            if (rows.length > AVERAGE_ROWS) {
                rows.shift()
            }
            const now = performance.now()
            if (rows.length < FIRST_ROWS || now - last < 1000) {
                return
            }
            last = now
            const sum = new Float32Array(row.bins.length)
            for (const r of rows) {
                for (let i = 0; i < r.length; i++) {
                    sum[i] += r[i]
                }
            }
            sum.forEach((v, i) => (sum[i] = v / rows.length))
            const s = latest.current
            // the place asked about must still be in the span
            if (Math.abs(at - s.center) < s.rate / 2) {
                setMeasured(measure(sum, s.center, s.rate, at, s.dbStep))
            }
        })
    }, [receiver, live, at])

    const found = measured?.width !== undefined
    const freq = found ? measured.freq : at
    const guesses = guess(freq, measured?.width, measured?.wider, live ? state.center : undefined)

    let about: string
    if (!live) {
        about = 'The receiver is off: guessed from the frequency alone.'
    } else if (!measured) {
        about = 'Measuring…'
    } else if (!found) {
        about = 'Nothing stands out from the noise here now: guessed from the frequency alone.'
    } else {
        about = `${measured.wider ? 'At least ' : ''}${hzLabel(measured.width!, 1)} wide, ${measured.snr.toFixed(0)} dB over the noise.`
    }

    return (
        <Dialog
            title='What is this?'
            icon='identify'
            onClose={onClose}
            foot={<span className='dim small grow'>A guess from the frequency and the width, by the US band plan. Nothing is decoded.</span>}
        >
            <div className='modal-body sdr-identify'>
                <div className='sdr-identify-head'>
                    <strong>{mhz(freq)} MHz</strong>
                    <span className='dim small'>{about}</span>
                </div>
                {guesses.length ? (
                    guesses.map((g) => (
                        <div
                            key={g.name}
                            className='sdr-guess'
                        >
                            <div className='sdr-guess-name'>
                                <Badge plain>{g.word}</Badge>
                                <strong>{g.name}</strong>
                            </div>
                            {g.signal && <div className='small dim'>{g.signal.modulation}</div>}
                            {g.signal && <p className='small'>{g.signal.text}</p>}
                            <div className='small dim'>Why: {g.why.join(', ')}.</div>
                            {g.signal && (
                                <div className='row sdr-guess-actions'>
                                    {g.signal.listen && (
                                        <Button
                                            size='sm'
                                            icon='volume'
                                            title={`Tune to ${mhz(freq)} MHz in ${MODE_LABEL[g.signal.listen]}`}
                                            onClick={() => {
                                                const mode = g.signal!.listen!
                                                tuneTo(receiver, { freq: Math.round(freq / 100) * 100, mode, bw: state.modes[mode].bw })
                                                onClose()
                                            }}
                                        >
                                            Listen in {MODE_LABEL[g.signal.listen]}
                                        </Button>
                                    )}
                                    <Button
                                        size='sm'
                                        icon='external'
                                        href={wikiSearch(g.signal)}
                                        external
                                        title='Search SigID Wiki (needs internet)'
                                    >
                                        SigID Wiki
                                    </Button>
                                </div>
                            )}
                        </div>
                    ))
                ) : (
                    <Empty inline>Nothing in the band table fits this frequency.</Empty>
                )}
            </div>
        </Dialog>
    )
}
