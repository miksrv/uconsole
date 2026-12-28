import type { BlockType } from '../model'
import type { BlockPlugin } from '../plugin'

import { columnsPlugin } from './columns'
import { imagePlugin } from './image'
import { linePlugin } from './line'
import { listPlugin } from './list'
import { mapPlugin } from './map'
import { qrPlugin } from './qr'
import { spacePlugin } from './space'
import { textPlugin } from './text'

/**
 * The kinds of block a label can hold, in the order of the Block list of the bar. A new kind: its file here with
 * a `BlockPlugin`, a line in this list, its shape in `LabelBlock` (lib/api.ts), and the hub's side (`_CLEAN` in
 * hub/labels.py, `_DRAW` in hub/print_label.py).
 */
export const PLUGINS = [textPlugin, listPlugin, imagePlugin, qrPlugin, mapPlugin, linePlugin, spacePlugin, columnsPlugin] as const

const BY_TYPE = Object.fromEntries(PLUGINS.map((plugin) => [plugin.type, plugin])) as unknown as { [T in BlockType]: BlockPlugin<T> }

/** The plugin of a block's kind. The one place where the kind of a block and of its plugin are tied by hand. */
export const pluginOf = <T extends BlockType>(type: T): BlockPlugin<T> => BY_TYPE[type] as unknown as BlockPlugin<T>
