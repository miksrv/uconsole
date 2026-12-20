import React from 'react'

/**
 * A frequency that can be listened to: it looks like the coordinates in a line of text, a click opens the
 * SDR receiver tuned to it (`#/sdr/tune/<MHz>`; the receiver is not started by this, the page asks).
 * `bare`: the number alone, for a table column whose head says MHz.
 */
export const FreqLink: React.FC<{ mhz: number; bare?: boolean; digits?: number }> = ({ mhz, bare, digits = bare ? 2 : 3 }) => (
    <button
        type='button'
        className='freq-link'
        title={`Listen to ${mhz.toFixed(3)} MHz in the SDR receiver`}
        onClick={(e) => {
            e.stopPropagation() // a table row under it opens its own window
            window.location.hash = `#/sdr/tune/${mhz.toFixed(4)}`
        }}
    >
        {mhz.toFixed(digits)}
        {!bare && ' MHz'}
    </button>
)
