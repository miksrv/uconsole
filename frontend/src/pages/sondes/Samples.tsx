import React from 'react'

import { Button, useConfirm, useToast } from '../../components/ui'
import { api, type SondeSamples } from '../../lib/api'
import { dateTime, formatBytes, formatDuration, mhzLabel } from '../../lib/format'
import { flightHref } from './util'

/**
 * The files of raw signal kept on the uConsole ("Keep the raw signal" of the Settings): when, how long, how
 * large, download, delete. `flights`: name the flights heard meanwhile (the Settings' list; a flight's own
 * page does not need it).
 */
export const Samples: React.FC<{ files: SondeSamples[]; flights?: boolean; onDeleted: () => void }> = ({ files, flights, onDeleted }) => {
    const toast = useToast()
    const confirm = useConfirm()

    const remove = async (file: SondeSamples) => {
        const yes = await confirm({
            title: 'Delete this raw signal?',
            message: `${dateTime(file.start)}, ${mhzLabel(file.freq)}, ${formatBytes(file.size)}. The flight and its frames stay.`,
            confirm: 'Delete',
            danger: true,
            icon: 'delete'
        })
        if (yes) {
            try {
                await api.sondes.removeSamples(file.name)
                onDeleted()
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        }
    }

    return (
        <>
            {files.map((file) => (
                <div
                    key={file.name}
                    className='sdr-recorded'
                >
                    <div className='grow'>
                        <strong>
                            {dateTime(file.start)} · {mhzLabel(file.freq)}
                        </strong>
                        <div className='dim small'>
                            {formatDuration(file.seconds)} of signal · {formatBytes(file.size)}
                            {file.writing ? ' · being written now' : ''}
                            {flights &&
                                (file.flights?.length
                                    ? file.flights.map((f) => (
                                          <React.Fragment key={f.id}>
                                              {' · '}
                                              <a href={flightHref(f.id)}>{f.serial}</a>
                                          </React.Fragment>
                                      ))
                                    : ' · nothing decoded')}
                        </div>
                    </div>
                    <Button
                        size='sm'
                        icon='download'
                        href={`/api/sondes/samples/${file.name}`}
                        title={`Download as a WAV file: I and Q as two channels, 16 bit, ${file.rate / 1000} kHz, the sonde in the middle. For SDR programs and the decoders.`}
                        aria-label='Download'
                    />
                    {!file.writing && (
                        <Button
                            size='sm'
                            icon='delete'
                            title='Delete'
                            aria-label='Delete'
                            onClick={() => void remove(file)}
                        />
                    )}
                </div>
            ))}
        </>
    )
}
