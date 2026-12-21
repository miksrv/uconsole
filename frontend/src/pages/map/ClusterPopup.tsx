/**
 * The popup of a cluster (map/cluster.ts): what sits on that spot, one row each. A row opens the thing's own
 * popup in its place.
 */
import React, { useEffect, useState } from 'react'

import { Skeleton } from '../../components/ui'
import { PopupHead } from './Popups'

export interface ClusterRow {
    id: string
    name: string
    /** gray, on the right: when it was heard, what kind it is */
    note?: string
    /** its colour on the map */
    color: string
}

export const ClusterPopup: React.FC<{
    title: string
    /** how many rows to draw as skeletons while the list loads */
    count: number
    /** the rows, in the order to show them; called again when `id` changes */
    load: () => Promise<ClusterRow[]>
    /** the cluster: a new one loads its rows */
    id: string
    onPick: (id: string) => void
    onClose: () => void
}> = ({ title, count, load, id, onPick, onClose }) => {
    const [rows, setRows] = useState<ClusterRow[]>()
    useEffect(() => {
        let live = true
        setRows(undefined)
        load().then(
            (found) => live && setRows(found),
            () => live && setRows([])
        )
        return () => {
            live = false
        }
    }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

    return (
        <div className='popup'>
            <PopupHead
                title={title}
                onClose={onClose}
            />
            <div className='cluster-list'>
                {rows === undefined
                    ? Array.from({ length: Math.min(count, 6) }, (_, i) => (
                          <div
                              key={i}
                              className='cluster-row'
                          >
                              <Skeleton width='60%' />
                          </div>
                      ))
                    : rows.map((row) => (
                          <button
                              key={row.id}
                              type='button'
                              className='cluster-row'
                              onClick={() => onPick(row.id)}
                          >
                              <i
                                  className='dot'
                                  style={{ background: row.color }}
                              />
                              <span className='cluster-name'>{row.name}</span>
                              {row.note && <span className='cluster-note dim small'>{row.note}</span>}
                          </button>
                      ))}
                {rows?.length === 0 && <div className='dim'>Zoom in to see them apart.</div>}
            </div>
        </div>
    )
}
