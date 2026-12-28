"""The measures of a label, in dots: what the hub plans by (hub/labels.py) and the print service draws by
(hub/print_label.py). No Pillow here: the hub imports it. The page repeats them in pages/labels/model.ts and
tree.ts: change all together."""
WIDTH = 384             # the paper
# white (or the frame) at both sides of a label; 'none' is the edge the head does not print to
INSET = {'none': 3, 'thin': 14, 'bold': 18, 'double': 20, 'round': 18, 'dashed': 14}
BETWEEN = 4             # between two blocks
GAP = 8                 # between two columns
MIN_ROOM = 32           # the narrowest a block is asked to be drawn


def column_widths(width: int, split: int) -> tuple[int, int]:
    """How wide the two columns are in `width` dots; `split`: the left one's share, percent. A half goes up."""
    left = int((width - GAP) * min(80, max(20, split)) / 100 + 0.5)
    return left, width - GAP - left


def room(frame, asked=None) -> int:
    """How wide the blocks of a label are drawn: the paper inside the frame, or narrower when asked."""
    most = WIDTH - 2 * INSET.get(frame if isinstance(frame, str) else 'none', INSET['none'])
    return min(most, max(MIN_ROOM, asked)) if isinstance(asked, int) and not isinstance(asked, bool) else most


def placed(blocks, width: int):
    """Every block drawn by itself with the width it is drawn at, those inside columns too."""
    for block in blocks or []:
        if not isinstance(block, dict):
            continue
        if block.get('type') != 'columns':
            yield block, width
            continue
        try:
            split = int(block.get('split') or 50)
        except (TypeError, ValueError):
            split = 50
        for side, wide in zip(('left', 'right'), column_widths(width, split)):
            yield from ((inner, wide) for inner in block.get(side) or [] if isinstance(inner, dict))
