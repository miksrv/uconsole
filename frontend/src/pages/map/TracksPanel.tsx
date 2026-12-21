import React, { useState } from 'react'

import { Button, Empty, useToast } from '../../components/ui'
import { api, type MapLive, type Track } from '../../lib/api'
import { formatDistance } from '../../map/geo'
import { usePoll } from '../../lib/usePoll'
import { TrackSettings } from '../overview/TrackSettings'
import { TrackRow } from './TrackRow'
import { duration } from './util'

interface Props {
    live?: MapLive
    shown?: number
    onShow: (track?: Track) => void
    /** Goes up when tracks were imported: the list is read again. */
    version: number
    onImport: () => void
    /** What was heard along the shown track: drawn under its row. */
    heard?: React.ReactNode
}

export const TracksPanel: React.FC<Props> = ({ live, shown, onShow, version, onImport, heard }) => {
    const toast = useToast()
    // (`version`: the list is asked for again at once)
    const tracks = usePoll(api.tracks.list, 10000, undefined, [version])
    const recording = live?.gps.recording
    const [busy, setBusy] = useState(false)
    const [settings, setSettings] = useState(false)

    const toggle = async () => {
        setBusy(true)
        try {
            if (recording) {
                await api.tracks.stop()
            } else {
                // what the start did to the dongle's other users, or why the radio is not recorded
                ;(await api.tracks.start()).notes.forEach((note) => toast(note))
            }
            void tracks.refresh()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            {settings && <TrackSettings onClose={() => setSettings(false)} />}
            <div className='pane-body'>
                {/* the Recording / Not recording badge is in the window's head (pages/Map.tsx) */}
                <div className='tracks-actions'>
                    <Button
                        icon='settings'
                        title='What a track records: Wi-Fi, Bluetooth, the SDR dongle'
                        aria-label='Track settings'
                        onClick={() => setSettings(true)}
                    >
                        <span className='tool-label'>Settings</span>
                    </Button>
                    <Button
                        icon='upload'
                        title='Add tracks from a GPX file'
                        onClick={onImport}
                    >
                        Import
                    </Button>
                    <Button
                        variant={recording ? undefined : 'primary'}
                        icon='track'
                        busy={busy}
                        onClick={toggle}
                    >
                        {recording ? 'Stop' : 'Record'}
                    </Button>
                </div>
                {recording && (
                    <div className='dim small'>
                        {formatDistance(recording.distance)} · {duration(recording.started)}
                    </div>
                )}
            </div>
            <div className='rows'>
                {tracks.data?.map((t) => (
                    <React.Fragment key={t.id}>
                        <TrackRow
                            track={t}
                            active={shown === t.id}
                            onPick={() => onShow(shown === t.id ? undefined : t)}
                            onRemoved={() => {
                                if (shown === t.id) {
                                    onShow(undefined)
                                }
                                void tracks.refresh()
                            }}
                        />
                        {shown === t.id && heard}
                    </React.Fragment>
                ))}
                {tracks.data?.length === 0 && <Empty>No tracks yet.</Empty>}
            </div>
        </>
    )
}
