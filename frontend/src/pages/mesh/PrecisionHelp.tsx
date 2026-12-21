/** What the position precision of a channel means: a "?" next to it opens a table of bits and distances. */
import type React from 'react'

import { HelpButton } from '../../components/HelpButton'
import { formatMeters } from '../../lib/format'

/** The precisions offered: the ones the Meshtastic apps offer, from a town to exact. */
export const PRECISIONS = [12, 13, 14, 15, 16, 17, 18, 19, 32]

/**
 * How far off a position sent with these bits may be. The firmware keeps the top `bits` bits of the
 * latitude and longitude (units of 1e-7 degree) and sends the middle of the cell: half a cell is the error.
 */
export const errorMeters = (bits: number): number => 2 ** (31 - bits) * 1e-7 * 111_320

/** A precision in words: what a reader needs instead of the bits. */
export const precisionText = (bits: number): string =>
    bits === 0 ? 'not sent on this channel' : bits >= 32 ? 'exact: the GPS position as it is' : `about ${formatMeters(errorMeters(bits))}`

export const PrecisionHelp: React.FC<{ bits: number }> = ({ bits }) => (
    <HelpButton
        title='Position precision'
        label='What the position precision means'
        hint='What the bits mean'
    >
        <table className='compact precision-table'>
            <thead>
                <tr>
                    <th>Bits</th>
                    <th>Position is off by up to</th>
                </tr>
            </thead>
            <tbody>
                <tr className={bits === 0 ? 'current' : undefined}>
                    <td>0</td>
                    <td>{precisionText(0)}</td>
                </tr>
                {PRECISIONS.map((b) => (
                    <tr
                        key={b}
                        className={b === bits ? 'current' : undefined}
                    >
                        <td>{b}</td>
                        <td>{precisionText(b)}</td>
                    </tr>
                ))}
            </tbody>
        </table>
        <p className='dim small'>
            A node sends its position on one channel only: the first one, by number, whose precision is not 0. The hub keeps it to one: a position set
            on a channel is turned off on the others. Exact for trusted nodes only: a channel with a private key at 32 bits. Other nodes need the same
            on their side.
        </p>
    </HelpButton>
)
