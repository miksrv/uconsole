import React, { useMemo } from 'react'

import { api, type MeshPosition } from '../../lib/api'
import { usePoll } from '../../lib/usePoll'
import { indexNodes, type NodeIndex, nodeName, whoIs } from './util'

const NONE: NodeIndex = new Map()

/** The mesh nodes by id, for the names in tables and logs, and where this node is. Names change rarely: a slow poll. */
export const useNodeNames = (interval = 60000): { names: NodeIndex; me: MeshPosition | null | undefined } => {
    const nodes = usePoll(api.mesh.nodes, interval)
    const names = useMemo(() => indexNodes(nodes.data?.nodes), [nodes.data])
    return { names, me: nodes.data?.me }
}

/**
 * A node named in a table, a log or a popover: a click opens its window. A broadcast ("everyone") and an
 * unknown sender are plain gray text.
 */
export const NodeButton: React.FC<{
    id: string | null | undefined
    /** the nodes by id: the short name and the tooltip come from it */
    names?: NodeIndex
    /** the name, when the hub sent it with the id */
    label?: string
    onNode: (id: string) => void
}> = ({ id, names, label, onNode }) => {
    const text = label ?? whoIs(names ?? NONE, id)
    return id && id !== '^all' ? (
        <button
            type='button'
            className='plain-btn link-btn'
            onClick={() => onNode(id)}
            title={names ? nodeName(names.get(id), id) : 'About this node'}
        >
            {text}
        </button>
    ) : (
        <span className='dim'>{text}</span>
    )
}
