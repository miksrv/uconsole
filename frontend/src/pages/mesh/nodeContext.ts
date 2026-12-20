import { createContext, useContext } from 'react'

export interface NodeWindow {
    /** Open the window with everything about a node. */
    open: (id: string) => void
    /** Go to the direct chat with a node. */
    message: (node: { id: string; long_name?: string | null; short_name?: string | null }) => void
}

export const NodeWindowContext = createContext<NodeWindow>({ open: () => undefined, message: () => undefined })

/** The node window is one for the whole app: the map, the mesh map, the graph, tables and chats open the same one. */
export const useNodeWindow = (): NodeWindow => useContext(NodeWindowContext)

const names = new Map<string, string>()

/** The name a chat is opened under before its first message exists. */
export const rememberName = (id: string, name: string) => void names.set(id, name)
export const rememberedName = (id: string): string | undefined => names.get(id)
