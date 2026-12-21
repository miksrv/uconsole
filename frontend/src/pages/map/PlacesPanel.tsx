import React from 'react'

import { Icon } from '../../components/Icon'
import { Button, Empty, useConfirm, useToast } from '../../components/ui'
import { api, type Place, type PlaceCollection, type PlaceKind } from '../../lib/api'
import type { CoordFormat } from '../../map/geo'
import { KIND_COLOR } from '../../map/colors'
import { KIND_LABEL, measureOf } from './util'

interface Props {
    collection?: PlaceCollection
    selected?: number
    format: CoordFormat
    onSelect: (place: Place) => void
    onChanged: () => void
    onImport: () => void
}

const GROUPS: { kind: PlaceKind; title: string }[] = [
    { kind: 'point', title: 'Points' },
    { kind: 'route', title: 'Routes' },
    { kind: 'area', title: 'Areas' }
]

/** Everything the user put on the map, with import and export. */
export const PlacesPanel: React.FC<Props> = ({ collection, selected, format, onSelect, onChanged, onImport }) => {
    const confirm = useConfirm()
    const toast = useToast()
    const places = collection?.features ?? []

    return (
        <>
            <div className='pane-body'>
                <div className='row wrap'>
                    <Button
                        icon='upload'
                        title='Add points, routes, areas and tracks from a GPX, KML or GeoJSON file'
                        onClick={onImport}
                    >
                        Import
                    </Button>
                    <Button
                        icon='download'
                        href='/api/features/export?format=gpx'
                        title='Everything as one GPX file: for other navigators and apps'
                        disabled={!places.length}
                    >
                        GPX
                    </Button>
                    <Button
                        icon='download'
                        href='/api/features/export?format=geojson'
                        title='Everything as GeoJSON: an exact copy, areas included'
                    >
                        GeoJSON
                    </Button>
                </div>
                <div className='dim small'>
                    Right-click the map to save a point. Draw a route or an area with the tools on the left. GPX has no areas: they are
                    exported as closed routes.
                </div>
            </div>
            <div className='rows'>
                {GROUPS.map(({ kind, title }) => {
                    const items = places.filter((p) => p.properties.kind === kind)
                    if (!items.length) {
                        return null
                    }
                    return (
                        <React.Fragment key={kind}>
                            <div className='rows-title'>
                                {title} · {items.length}
                            </div>
                            {items.map((place) => (
                                <div
                                    key={place.id}
                                    className={`pick-row${selected === place.id ? ' active' : ''}`}
                                >
                                    <button
                                        type='button'
                                        className='pick'
                                        aria-pressed={selected === place.id}
                                        title='Show on the map'
                                        onClick={() => onSelect(place)}
                                    >
                                        <span className='row'>
                                            <i
                                                className='dot'
                                                style={{ background: place.properties.color || KIND_COLOR[kind] }}
                                            />
                                            <span className='ellipsis'>{place.properties.name}</span>
                                        </span>
                                        <span className='dim small ellipsis'>{measureOf(place, format)}</span>
                                    </button>
                                    <Button
                                        size='sm'
                                        href={`/api/features/export?format=gpx&ids=${place.id}`}
                                        title='Download as GPX'
                                    >
                                        GPX
                                    </Button>
                                    <Button
                                        variant='ghost'
                                        className='close-btn'
                                        aria-label={`Delete ${place.properties.name}`}
                                        title='Delete'
                                        onClick={async () => {
                                            if (
                                                await confirm({
                                                    title: `Delete this ${KIND_LABEL[kind].toLowerCase()}?`,
                                                    message: `"${place.properties.name}" is removed from the uConsole.`,
                                                    confirm: 'Delete',
                                                    danger: true,
                                                    icon: 'delete'
                                                })
                                            ) {
                                                try {
                                                    await api.places.remove(place.id)
                                                    onChanged()
                                                } catch (e) {
                                                    toast((e as Error).message, 'error')
                                                }
                                            }
                                        }}
                                    >
                                        <Icon name='delete' />
                                    </Button>
                                </div>
                            ))}
                        </React.Fragment>
                    )
                })}
                {collection && places.length === 0 && <Empty>Nothing saved yet.</Empty>}
            </div>
        </>
    )
}
