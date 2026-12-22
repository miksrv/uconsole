import React from 'react'

import { Button, Empty, useConfirm, useToast } from '../../components/ui'
import { api } from '../../lib/api'
import { dateTime, formatBytes, mhz, minSec } from '../../lib/format'
import { usePoll } from '../../lib/usePoll'
import { MODE_LABEL, type SdrMode } from './receiver'

/**
 * What was recorded on the uConsole: play here, download, delete. The file being written now (`writing`, told
 * by the hub: this tab holds no line to the receiver) is only listed.
 */
export const Recordings: React.FC = () => {
    const list = usePoll(api.sdr.recordings, 5000)
    const confirm = useConfirm()
    const toast = useToast()

    const remove = async (name: string, title: string) => {
        const yes = await confirm({ title: 'Delete the recording?', message: title, confirm: 'Delete', danger: true, icon: 'delete' })
        if (yes) {
            await api.sdr.removeRecording(name).catch((e: Error) => toast(e.message, 'error'))
            void list.refresh()
        }
    }

    if (!list.data?.length) {
        return (
            <div className='page-scroll column'>
                <Empty pane>{list.data ? 'No recordings yet. Record on the Receiver tab: the audio, or the raw IQ of the span, is saved on the uConsole.' : (list.error?.message ?? 'Loading…')}</Empty>
            </div>
        )
    }
    return (
        <div className='page-scroll'>
            <div className='card sdr-recordings'>
                {list.data.map((r) => {
                    const iq = r.kind === 'iq'
                    // IQ: the span around its centre, not one channel
                    const what = iq ? `IQ around ${mhz(r.freq)} MHz, ${(r.rate ?? 0) / 1e6} MHz wide` : `${mhz(r.freq)} MHz ${MODE_LABEL[r.mode as SdrMode] ?? r.mode}`
                    const title = `${what}, ${dateTime(r.time)}`
                    const url = `/api/sdr/recordings/${r.name}`
                    return (
                        <div
                            key={r.name}
                            className='sdr-recorded'
                        >
                            <div className='grow'>
                                <strong>{what}</strong>
                                <div className='dim small'>
                                    {dateTime(r.time)} · {minSec(r.seconds)} · {formatBytes(r.size)}
                                    {r.writing ? ' · recording now' : ''}
                                </div>
                            </div>
                            {!r.writing && (
                                <>
                                    {!iq && (
                                        <audio
                                            controls
                                            preload='none'
                                            src={url}
                                        />
                                    )}
                                    <Button
                                        size='sm'
                                        icon='download'
                                        href={url}
                                        title={iq ? 'Download as a SigMF archive (.sigmf: a tar of the data and its description), for inspectrum, GNU Radio or Python' : 'Download'}
                                        aria-label='Download'
                                    />
                                    <Button
                                        size='sm'
                                        icon='delete'
                                        title='Delete'
                                        aria-label='Delete'
                                        onClick={() => void remove(r.name, title)}
                                    />
                                </>
                            )}
                        </div>
                    )
                })}
            </div>
        </div>
    )
}
