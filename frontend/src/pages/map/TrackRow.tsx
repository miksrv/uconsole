import React from 'react'

import { Icon } from '../../components/Icon'
import { PrintButton } from '../../components/PrintButton'
import { Button, useConfirm, useToast } from '../../components/ui'
import { api, type Track } from '../../lib/api'
import { formatDistance } from '../../map/geo'
import { duration } from './util'

/**
 * One recorded track, the same row wherever tracks are listed (the map's Tracks window, the Track card
 * of the Overview): name, distance, time and points; a click shows it on the map; GPX; delete.
 */
export const TrackRow: React.FC<{
    track: Track
    /** shown on the map now */
    active?: boolean
    onPick: () => void
    /** after the track was deleted */
    onRemoved: () => void
}> = ({ track, active, onPick, onRemoved }) => {
    const confirm = useConfirm()
    const toast = useToast()
    const remove = async () => {
        const sure = await confirm({
            title: 'Delete this track?',
            message: `"${track.name}" is removed from the uConsole.`,
            confirm: 'Delete',
            danger: true,
            icon: 'delete'
        })
        if (sure) {
            try {
                await api.tracks.remove(track.id)
                onRemoved()
            } catch (e) {
                toast((e as Error).message, 'error')
            }
        }
    }
    return (
        <div className={`pick-row${active ? ' active' : ''}`}>
            <button
                type='button'
                className='pick'
                aria-pressed={active}
                title='Show on the map'
                onClick={onPick}
            >
                <span className='ellipsis'>{track.name}</span>
                <span className='dim small'>
                    {formatDistance(track.distance)} · {duration(track.started, track.ended)} · {track.points} points
                    {!track.ended && ' · recording'}
                </span>
            </button>
            <Button
                size='sm'
                href={`/api/tracks/${track.id}/gpx`}
                title='Download as GPX'
            >
                GPX
            </Button>
            <PrintButton
                what={`cards/track/${track.id}`}
                title={track.name}
                size='sm'
                ghost
            />
            <Button
                variant='ghost'
                size='sm'
                aria-label={`Delete ${track.name}`}
                title='Delete'
                onClick={() => void remove()}
            >
                <Icon name='delete' />
            </Button>
        </div>
    )
}
