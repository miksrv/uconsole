import React, { useState } from 'react'

import { Icon } from '../../components/Icon'
import { Button, Empty, useConfirm, useToast } from '../../components/ui'
import { api, type Place, type PlaceCollection, type PlaceKind, type RouteSummary } from '../../lib/api'
import { timeAgo } from '../../lib/format'
import type { CoordFormat } from '../../map/geo'
import { KIND_COLOR } from '../../map/colors'
import { PlaceMark } from '../../map/placeIcons'
import { profileOf, routeFigures } from './useRoute'
import { KIND_LABEL, measureOf } from './util'

interface Props {
    collection?: PlaceCollection
    selected?: number
    format: CoordFormat
    onSelect: (place: Place) => void
    onChanged: () => void
    onImport: () => void
    /** the last routes made, the newest first; shown only when there are some */
    history: RouteSummary[]
    /** the one on the map now */
    active?: RouteSummary['id']
    onOpenRoute: (route: RouteSummary) => void
}

const GROUPS: { kind: PlaceKind; title: string }[] = [
    { kind: 'point', title: 'Points' },
    { kind: 'route', title: 'Routes' },
    { kind: 'area', title: 'Areas' }
]

/** Everything the user put on the map, with import and export. */
export const PlacesPanel: React.FC<Props> = ({ collection, selected, format, onSelect, onChanged, onImport, history, active, onOpenRoute }) => {
    const confirm = useConfirm()
    const toast = useToast()
    const places = collection?.features ?? []
    const [saving, setSaving] = useState<RouteSummary['id']>()

    const saveRoute = async (route: RouteSummary) => {
        setSaving(route.id)
        try {
            await api.route.save(route.id)
            onChanged()
            toast('Saved to Places')
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setSaving(undefined)
        }
    }

    return (
        <>
            <div className='pane-body'>
                <div className='tracks-actions'>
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
                        title='Everything as one GPX file: for other navigators and apps. GPX has no areas: they become closed routes'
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
                <div className='dim small'>Right-click the map, or press and hold it, to add a point.</div>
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
                                            {kind === 'point' ? (
                                                <PlaceMark
                                                    color={place.properties.color}
                                                    icon={place.properties.icon}
                                                />
                                            ) : (
                                                <i
                                                    className='dot'
                                                    style={{ background: place.properties.color || KIND_COLOR[kind] }}
                                                />
                                            )}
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
                                        size='sm'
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
                {history.length > 0 && <div className='rows-title'>Last routes · {history.length}</div>}
                {history.map((route) => (
                    <div
                        key={route.id}
                        className={`pick-row${route.id === active ? ' active' : ''}`}
                    >
                        <button
                            type='button'
                            className='pick'
                            aria-pressed={route.id === active}
                            title='Show on the map'
                            onClick={() => onOpenRoute(route)}
                        >
                            <span className='row'>
                                <Icon
                                    name={profileOf(route.profile).icon}
                                    size={14}
                                />
                                <span className='ellipsis'>{route.label}</span>
                            </span>
                            <span className='dim small ellipsis'>
                                {routeFigures(route)} · {timeAgo(route.created)}
                            </span>
                        </button>
                        <Button
                            size='sm'
                            busy={saving === route.id}
                            title='Keep it in Places as a route'
                            onClick={() => void saveRoute(route)}
                        >
                            Save
                        </Button>
                    </div>
                ))}
            </div>
        </>
    )
}
