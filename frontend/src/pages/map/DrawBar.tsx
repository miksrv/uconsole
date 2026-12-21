import type { Map as MapLibre } from 'maplibre-gl'
import React, { useState } from 'react'

import { Button } from '../../components/ui'
import { usePointer } from '../../map/MapView'
import { plural } from '../../lib/format'
import type { Draft } from '../../map/draft'
import { bearing, formatArea, formatBearing, formatDistance, pathLength, ringArea } from '../../map/geo'

export type Tool = Draft

interface Props {
    map: MapLibre | null
    tool: Tool
    onUndo: () => void
    onCancel: () => void
    /** Keep what was drawn as a route or an area. */
    onSave: (name: string) => Promise<void>
}

/** The bar under the map while something is drawn: live figures, undo, save. */
export const DrawBar: React.FC<Props> = ({ map, tool, onUndo, onCancel, onSave }) => {
    const { kind, points, drawing } = tool
    const pointer = usePointer(map, drawing)
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)

    let figures: React.ReactNode
    if (kind === 'box') {
        figures = points.length ? 'Click the opposite corner.' : 'Click one corner of the area to store.'
    } else if (!points.length) {
        figures = kind === 'line' ? 'Click the map to start a line: distance and azimuth.' : 'Click the map to mark the corners of an area.'
    } else {
        const count = plural(points.length, 'point')
        let parts: React.ReactNode[]
        if (kind === 'line') {
            const azimuth = points.length === 2 && !drawing ? `azimuth ${formatBearing(bearing(points[0], points[1]))}` : undefined
            parts = [<strong key='d'>{formatDistance(pathLength(points))}</strong>, count, azimuth]
        } else {
            const all = drawing && pointer ? [...points, pointer] : points
            parts =
                all.length >= 3
                    ? [<strong key='a'>{formatArea(ringArea(all))}</strong>, `perimeter ${formatDistance(pathLength([...all, all[0]]))}`, count]
                    : [count, 'Click the next corner.']
        }
        figures = parts.filter(Boolean).flatMap((part, index) => (index ? [' · ', part] : [part]))
    }

    const enough = kind === 'line' ? points.length >= 2 : kind === 'area' ? points.length >= 3 : false

    return (
        <form
            className='map-drawbar floating'
            onSubmit={async (e) => {
                e.preventDefault()
                if (!enough) {
                    return
                }
                setBusy(true)
                try {
                    await onSave(name)
                } finally {
                    setBusy(false)
                }
            }}
        >
            <span className='drawbar-figures'>{figures}</span>
            <span className='row'>
                {enough && (
                    <>
                        <input
                            value={name}
                            className='drawbar-name'
                            placeholder={kind === 'line' ? 'Route name' : 'Area name'}
                            aria-label='Name'
                            onChange={(e) => setName(e.target.value)}
                        />
                        <Button
                            type='submit'
                            variant='primary'
                            busy={busy}
                        >
                            Save
                        </Button>
                    </>
                )}
                {points.length > 0 && kind !== 'box' && (
                    <Button
                        icon='undo'
                        title={tool.drawing ? 'Remove the last point (Esc)' : 'Remove the last point'}
                        onClick={onUndo}
                    >
                        Undo
                    </Button>
                )}
                <Button onClick={onCancel}>{enough ? 'Discard' : 'Cancel'}</Button>
            </span>
        </form>
    )
}
