import React from 'react'

import { Badge, Button } from '../../components/ui'
import { timeAgo } from '../../lib/format'
import type { CoordFormat, LngLat } from '../../map/geo'
import { type Origin, PointPlace, PopupHead } from '../map/Popups'
import { useNodeWindow } from './nodeContext'
import { formatSnr, hopsText, weatherText } from './util'

/** What the popup needs of a node: the general map knows less about it than the mesh pages. */
interface PopupNode {
    id: string
    long_name: string | null
    short_name: string | null
    last_heard: number | null
    hops: number | null
    snr: number | null
    via_mqtt?: number
    alt?: number | null
    temperature?: number | null
    humidity?: number | null
    pressure?: number | null
    env_time?: number | null
    /** bits of its position, where the page knows them */
    pos_precision?: number | null
}

interface Props {
    node: PopupNode
    at: LngLat
    /** This node itself: nothing to message, nothing "heard". */
    mine?: boolean
    format: CoordFormat
    origin?: Origin
    /** One more line, e.g. the links of the node in the time window. */
    note?: React.ReactNode
    onClose: () => void
}

/**
 * A mesh node on a map, the same on the general map and on the mesh map: when it was heard and how,
 * where it is (to copy), and the ways on: write to it, open everything about it.
 */
export const NodePopup: React.FC<Props> = ({ node, at, mine, format, origin, note, onClose }) => {
    const nodeWindow = useNodeWindow()
    const weather = weatherText({ ...node, temperature: node.temperature ?? null, humidity: node.humidity ?? null }, true)
    const heard = mine
        ? 'This node'
        : [
              node.last_heard ? `Heard ${timeAgo(node.last_heard)}` : 'Not heard yet',
              node.via_mqtt ? 'over MQTT' : hopsText(node.hops),
              node.snr !== null && !node.via_mqtt ? `SNR ${formatSnr(node.snr)}` : undefined
          ]
              .filter(Boolean)
              .join(' · ')
    return (
        <div className='popup'>
            <PopupHead
                lead={<Badge plain>{node.short_name || node.id.slice(-4)}</Badge>}
                title={node.long_name || node.short_name || node.id}
                onClose={onClose}
            />
            <div>{heard}</div>
            {weather && <div>Weather: {weather}</div>}
            {typeof node.alt === 'number' && node.alt !== 0 && <div className='dim small'>Altitude {Math.round(node.alt)} m</div>}
            <PointPlace
                at={at}
                format={format}
                origin={mine ? undefined : origin}
                label={mine ? undefined : node.long_name || node.short_name || node.id}
            />
            {note && <div className='dim small'>{note}</div>}
            <div className='popup-actions'>
                {!mine && (
                    <Button
                        icon='send'
                        onClick={() => nodeWindow.message(node)}
                    >
                        Message
                    </Button>
                )}
                <Button
                    icon='about'
                    onClick={() => nodeWindow.open(node.id)}
                >
                    Details
                </Button>
            </div>
        </div>
    )
}
