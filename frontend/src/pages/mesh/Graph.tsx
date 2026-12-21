import React, { useEffect, useMemo, useRef, useState } from 'react'

import { Empty, Loading } from '../../components/ui'
import type { NodeTone } from '../../map/meshLayers'
import { type Pair, snrTone } from './util'

export interface GraphNode {
    id: string
    label: string
    title: string
    tone: NodeTone
}

interface Point {
    x: number
    y: number
}

const SPRING = 70
const STEPS = 280

/**
 * Where each node goes: nodes push each other apart, links pull their ends together (Fruchterman
 * and Reingold). Run to the end before drawing: the picture does not move while it is read.
 */
const layout = (ids: string[], edges: [number, number][]): Point[] => {
    // a sunflower to start from: the same nodes always give the same picture
    const points = ids.map((_, i) => {
        const r = 24 * Math.sqrt(i + 0.5)
        return { x: r * Math.cos(i * 2.39996), y: r * Math.sin(i * 2.39996) }
    })
    const push = ids.map(() => ({ x: 0, y: 0 }))
    for (let step = 0; step < STEPS; step++) {
        const heat = 1 + 50 * (1 - step / STEPS)
        for (const p of push) {
            p.x = p.y = 0
        }
        for (let i = 0; i < points.length; i++) {
            for (let j = i + 1; j < points.length; j++) {
                const dx = points[i].x - points[j].x || 0.01
                const dy = points[i].y - points[j].y || 0.01
                const force = (SPRING * SPRING) / Math.max(dx * dx + dy * dy, 1)
                push[i].x += dx * force
                push[i].y += dy * force
                push[j].x -= dx * force
                push[j].y -= dy * force
            }
            // a pull to the middle keeps loose groups in the picture
            push[i].x -= points[i].x * 0.06
            push[i].y -= points[i].y * 0.06
        }
        for (const [a, b] of edges) {
            const dx = points[a].x - points[b].x
            const dy = points[a].y - points[b].y
            const force = Math.hypot(dx, dy) / SPRING
            push[a].x -= dx * force
            push[a].y -= dy * force
            push[b].x += dx * force
            push[b].y += dy * force
        }
        points.forEach((p, i) => {
            const length = Math.hypot(push[i].x, push[i].y) || 1
            p.x += (push[i].x / length) * Math.min(length, heat)
            p.y += (push[i].y / length) * Math.min(length, heat)
        })
    }
    return points
}

/** The mesh as a graph: every node that has a link, positioned or not. Drag to move, wheel to zoom. */
export const Graph: React.FC<{
    nodes: GraphNode[]
    pairs: Pair[]
    selected?: string
    /** the links were not read yet: no nodes does not mean none were heard */
    loading?: boolean
    onNode: (id: string) => void
}> = ({ nodes, pairs, selected, loading, onNode }) => {
    const host = useRef<HTMLDivElement>(null)
    const [size, setSize] = useState({ width: 800, height: 500 })
    const [view, setView] = useState({ x: 0, y: 0, zoom: 1 })
    const drag = useRef<{ x: number; y: number; moved: boolean }>(undefined)
    const pressed = useRef<string | undefined>(undefined)

    useEffect(() => {
        if (!host.current) {
            return
        }
        const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }))
        observer.observe(host.current)
        return () => observer.disconnect()
    }, [])

    // a new layout only when the set of nodes or links changes, not on every refresh of the figures
    const shape = `${nodes.map((n) => n.id).join()}|${pairs.map((p) => p.key).join()}`
    const placed = useMemo(() => {
        const index = new Map(nodes.map((n, i) => [n.id, i]))
        const edges = pairs.flatMap((p) => (index.has(p.a) && index.has(p.b) ? [[index.get(p.a)!, index.get(p.b)!] as [number, number]] : []))
        const points = layout(
            nodes.map((n) => n.id),
            edges
        )
        const xs = points.map((p) => p.x)
        const ys = points.map((p) => p.y)
        return {
            index,
            points,
            box: { x: Math.min(...xs, 0), y: Math.min(...ys, 0), w: Math.max(...xs, 0) - Math.min(...xs, 0) || 1, h: Math.max(...ys, 0) - Math.min(...ys, 0) || 1 }
        }
    }, [shape]) // eslint-disable-line react-hooks/exhaustive-deps

    // fit the layout into the pane, then the user's pan and zoom on top
    const pad = 46
    const fit = Math.min((size.width - pad * 2) / placed.box.w, (size.height - pad * 2) / placed.box.h, 2.2)
    const scale = fit * view.zoom
    const at = (p: Point) => ({
        x: size.width / 2 + (p.x - placed.box.x - placed.box.w / 2) * scale + view.x,
        y: size.height / 2 + (p.y - placed.box.y - placed.box.h / 2) * scale + view.y
    })
    const screen = placed.points.map(at)
    const point = (id: string) => screen[placed.index.get(id) ?? -1]

    // The pane is always there, empty or not: its size is measured once, when the graph is first drawn,
    // and that is before the first links arrive.
    return (
        <>
            <div
                ref={host}
                className='graph'
                onWheel={(e) => setView((v) => ({ ...v, zoom: Math.min(6, Math.max(0.4, v.zoom * (e.deltaY < 0 ? 1.15 : 0.87))) }))}
                onPointerDown={(e) => {
                    drag.current = { x: e.clientX, y: e.clientY, moved: false }
                    pressed.current = (e.target as Element).closest('[data-node]')?.getAttribute('data-node') ?? undefined
                    e.currentTarget.setPointerCapture(e.pointerId)
                }}
                onPointerMove={(e) => {
                    const from = drag.current
                    if (!from) {
                        return
                    }
                    const [dx, dy] = [e.clientX - from.x, e.clientY - from.y]
                    if (from.moved || Math.hypot(dx, dy) > 4) {
                        drag.current = { x: e.clientX, y: e.clientY, moved: true }
                        setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }))
                    }
                }}
                onPointerUp={() => {
                    const moved = drag.current?.moved
                    drag.current = undefined
                    if (!moved) {
                        // a click that did not drag: the node under it, if any
                        if (pressed.current) {
                            onNode(pressed.current)
                        }
                    }
                }}
            >
                <svg
                    width={size.width}
                    height={size.height}
                    role='img'
                    aria-label={`Graph of ${nodes.length} nodes and ${pairs.length} links`}
                >
                    {pairs.map((pair) => {
                        const [a, b] = [point(pair.a), point(pair.b)]
                        if (!a || !b) {
                            return null
                        }
                        return (
                            <line
                                key={pair.key}
                                className={`graph-edge tone-${snrTone(pair.snr)} ${pair.kind}${selected && (pair.a === selected || pair.b === selected) ? ' on' : ''}`}
                                x1={a.x}
                                y1={a.y}
                                x2={b.x}
                                y2={b.y}
                                strokeWidth={Math.min(1 + Math.log2(1 + pair.count) * 0.24, 2.8)}
                            />
                        )
                    })}
                    {nodes.map((node) => {
                        const p = point(node.id)
                        return (
                            <g
                                key={node.id}
                                data-node={node.id}
                                className={`graph-node ${node.tone}${node.id === selected ? ' on' : ''}`}
                                transform={`translate(${p.x} ${p.y})`}
                            >
                                <title>{node.title}</title>
                                <circle r={node.tone === 'me' ? 9 : 6.5} />
                                <text
                                    y={node.tone === 'me' ? 22 : 19}
                                    textAnchor='middle'
                                >
                                    {node.label}
                                </text>
                            </g>
                        )
                    })}
                </svg>
            </div>
            {nodes.length === 0 &&
                (loading ? (
                    <Loading pane />
                ) : (
                    <Empty pane>No links were heard in this time window yet. They add up while the uConsole listens.</Empty>
                ))}
        </>
    )
}
