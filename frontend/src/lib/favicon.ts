/**
 * The browser tab's icon tells what waits, the way chat apps do it: the icon is there even when the
 * title is cut short or the tab is pinned. One dot at most, the more urgent one wins:
 * red for an emergency alert not read yet or something failed, green for unread mesh messages.
 */

type FaviconDot = 'red' | 'green' | null

const SIZE = 64
const ICON = '/icon.svg'
// Drawn on the dark tile of the icon at 16 px in a tab: brighter than the UI's status tokens on purpose
// (DESIGN.md: tokens are for the page; the tab icon is outside it). A pale ring cuts it from the tile.
const COLORS = { red: '#ff4d3d', green: '#34d35e' }
const RING = '#f7f6f2'

let plain: { href: string; type: string } | null = null
let last: FaviconDot | undefined
let image: HTMLImageElement | null = null

const link = (): HTMLLinkElement => {
    let el = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (!el) {
        el = document.createElement('link')
        el.rel = 'icon'
        document.head.appendChild(el)
    }
    return el
}

const withIcon = (draw: (img: HTMLImageElement) => void) => {
    if (image?.complete && image.naturalWidth > 0) {
        draw(image)
        return
    }
    if (!image) {
        image = new Image(SIZE, SIZE)
        image.src = ICON
    }
    image.addEventListener('load', () => draw(image!), { once: true })
}

export const setFaviconDot = (dot: FaviconDot): void => {
    if (dot === last) {
        return
    }
    last = dot
    const el = link()
    plain ??= { href: el.href, type: el.type }
    if (!dot) {
        el.type = plain.type
        el.href = plain.href
        return
    }
    withIcon((img) => {
        if (dot !== last) {
            return // another state came while the icon loaded
        }
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = SIZE
        const ctx = canvas.getContext('2d')
        if (!ctx) {
            return
        }
        ctx.drawImage(img, 0, 0, SIZE, SIZE)
        ctx.fillStyle = RING
        ctx.beginPath()
        ctx.arc(SIZE - 15, 15, 15, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = COLORS[dot]
        ctx.beginPath()
        ctx.arc(SIZE - 15, 15, 11, 0, Math.PI * 2)
        ctx.fill()
        el.type = 'image/png'
        el.href = canvas.toDataURL('image/png')
    })
}
