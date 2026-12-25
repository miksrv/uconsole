// Screenshots for the README, with invented data only (demo.mjs).
//
//     cd frontend && npm run build && cd ..
//     ssh -f -N -L 8765:127.0.0.1:80 uconsole      # a hub, only for its map files
//     node tools/screenshots/shoot.mjs [name...]   # all, or the ones named -> docs/images/*.webp
//
// It serves the built frontend on 127.0.0.1, answers /api from demo.mjs and passes only map files (and the public
// airport list) on from the hub: no answer that can hold a place, a chat or a node of the real device ever gets here.
// Needs Node 22+ and Google Chrome (CHROME=<path> for another one).
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join, normalize } from 'node:path'

import { answer, sdrState } from './demo.mjs'

const ROOT = join(import.meta.dirname, '..', '..')
const DIST = join(ROOT, 'frontend', 'dist')
const OUT = join(ROOT, 'docs', 'images')
const HUB = process.env.HUB ?? 'http://localhost:8765'
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 8799

const ALL = { places: true, nodes: true, aircraft: true, sondes: true, tracks: true }
const mapPrefs = (center, zoom, extra = {}) => ({ 'hub.map': { view: { center, zoom }, ...extra } })
const quiet = { places: true, nodes: false, aircraft: false, sondes: false, tracks: false }

const DESKTOP = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844, mobile: true }

/** name, page, what the demo hub says, what the browser remembers, `run`: JavaScript before the picture */
const SHOTS = [
    { name: 'map', hash: '#/map', route: true, prefs: mapPrefs([-122.4385, 37.796], 12.75, { show: { ...ALL, nodes: false }, relief: { hillshade: true, contours: false, relief: false } }), wait: 7 },
    { name: 'overview', hash: '#/', dongle: 'noaa' },
    { name: 'mesh-chat', hash: '#/mesh/chats/ch:1' },
    { name: 'mesh-map', hash: '#/mesh/map', prefs: { 'hub.mesh.map': { view: { center: [-122.405, 37.782], zoom: 11 }, at: { center: [-122.405, 37.782], zoom: 11 } } }, wait: 7 },
    { name: 'adsb', hash: '#/adsb', dongle: 'adsb', prefs: { 'hub.adsb': { at: { center: [-122.42, 37.76], zoom: 8.7 } } }, wait: 7 },
    { name: 'sdr', hash: '#/sdr', dongle: 'sdr', wait: 9 },
    { name: 'sensors', hash: '#/sensors', dongle: 'sensors' },
    { name: 'sondes', hash: '#/sondes/flight/12', dongle: 'sondes', wait: 7 },
    { name: 'phone-map', hash: '#/map', view: PHONE, theme: 'light', route: true, prefs: mapPrefs([-122.434, 37.797], 11.35, { show: quiet }), wait: 7 },
    { name: 'phone-mesh', hash: '#/mesh/chats/ch:1', view: PHONE, theme: 'light' },
    { name: 'phone-overview', hash: '#/', view: PHONE, theme: 'light', dongle: 'noaa' }
]

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.webmanifest': 'application/json' }
const PASS = [/^\/maps\//, /^\/map-assets\//, /^\/tiles\//, /^\/api\/adsb\/airports$/]

const missing = new Set()

const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://demo')
    // several pages are open at once: each says which picture it is for
    const shot = SHOTS.find((s) => s.name === req.headers['x-shot']) ?? {}
    const send = (status, body, type = 'application/json') => res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body)
    try {
        if (PASS.some((p) => p.test(url.pathname))) {
            const from = await fetch(HUB + req.url, { headers: req.headers.range ? { Range: req.headers.range } : {} })
            const headers = Object.fromEntries(['content-type', 'content-range', 'accept-ranges', 'etag'].flatMap((h) => (from.headers.has(h) ? [[h, from.headers.get(h)]] : [])))
            return res.writeHead(from.status, headers).end(Buffer.from(await from.arrayBuffer()))
        }
        if (url.pathname === '/api/maps' || url.pathname === '/api/tiles') {
            const list = await (await fetch(HUB + url.pathname)).json()
            for (const item of [...(list.regions ?? []), ...(list.areas ?? [])]) item.title = 'San Francisco Bay'
            return send(200, JSON.stringify({ ...list, download: null }))
        }
        if (url.pathname.startsWith('/api/')) {
            const value = req.method === 'GET' ? answer(url.pathname, url.searchParams, shot) : { ok: true }
            if (value === undefined) {
                missing.add(url.pathname)
                return send(404, '{}')
            }
            return send(200, JSON.stringify(value))
        }
        const file = join(DIST, normalize(url.pathname === '/' ? '/index.html' : url.pathname))
        return existsSync(file) ? send(200, readFileSync(file), TYPES[extname(file)] ?? 'application/octet-stream') : send(404, '')
    } catch (error) {
        return send(502, String(error))
    }
})

/** Runs in the page before its own scripts: preferences, and a receiver that draws an invented band. */
const inPage = (theme, prefs, state) => {
    localStorage.clear()
    localStorage.setItem('hub.theme', theme)
    for (const [key, value] of Object.entries(prefs)) localStorage.setItem(key, JSON.stringify(value))
    // [offset from the centre in Hz, dB over the noise, half width in Hz, share of the time on]
    const signals = [[-75000, 46, 6500, 1], [-50000, 17, 6000, 1], [0, 9, 5500, 1], [25000, 13, 6000, 1], [75000, 25, 6000, 1], [-310000, 30, 5000, 0.3], [-228000, 22, 4500, 0.2], [212000, 34, 5000, 0.25], [337000, 19, 4000, 0.4], [150000, 12, 700, 1]]
    class DemoSocket extends EventTarget {
        static OPEN = 1
        readyState = 1
        constructor() {
            super()
            const on = signals.map(() => true)
            let row = 0
            setTimeout(() => {
                this.onopen?.({})
                this.onmessage?.({ data: JSON.stringify({ state }) })
                setInterval(() => {
                    row += 1
                    const data = new ArrayBuffer(10 + state.bins)
                    const head = new DataView(data)
                    head.setUint8(0, 0x57)
                    head.setUint32(1, state.seq, true)
                    head.setFloat32(5, -52, true)
                    head.setUint8(9, 1)
                    const bins = new Uint8Array(data, 10)
                    if (row % 14 === 0) signals.forEach((s, i) => (on[i] = Math.random() < s[3]))
                    const talk = 0.55 + 0.45 * Math.abs(Math.sin(row / 5) * Math.sin(row / 13))
                    for (let i = 0; i < bins.length; i++) {
                        const hz = (i / bins.length - 0.5) * state.rate
                        const edge = 7 * Math.max(0, Math.abs(hz) / (state.rate / 2) - 0.86) * 7
                        let db = -101 - edge + 3.2 * (Math.random() + Math.random() - 1)
                        signals.forEach(([at, level, wide], k) => {
                            const x = Math.abs(hz - at) / (wide * talk)
                            if (on[k] && x < 3) db = Math.max(db, -101 + level * Math.exp(-(x ** 2) / 1.6) + 5 * (Math.random() - 0.5))
                        })
                        bins[i] = Math.max(0, Math.min(255, (db - state.dbFloor) / state.dbStep))
                    }
                    this.onmessage?.({ data })
                }, 22)
            }, 50)
        }
        send() {}
        close() {}
    }
    window.WebSocket = DemoSocket
}

const connect = async (profile) => {
    const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`, '--hide-scrollbars', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--no-first-run', '--use-angle=metal', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] })
    const address = await new Promise((resolve, reject) => {
        let text = ''
        chrome.stderr.on('data', (d) => {
            text += d
            const found = /ws:\/\/\S+/.exec(text)
            if (found) resolve(found[0])
        })
        chrome.on('exit', () => reject(new Error('Chrome did not start')))
    })
    const socket = new WebSocket(address)
    await new Promise((resolve) => (socket.onopen = resolve))
    const waiting = new Map()
    let id = 0
    socket.onmessage = ({ data }) => {
        const m = JSON.parse(data)
        if (m.id) {
            const { resolve, reject } = waiting.get(m.id)
            waiting.delete(m.id)
            m.error ? reject(new Error(m.error.message)) : resolve(m.result)
        } else if (m.method === 'Runtime.exceptionThrown') {
            console.log('  page error:', m.params.exceptionDetails.exception?.description?.slice(0, 300))
        }
    }
    const send = (method, params = {}, sessionId) =>
        new Promise((resolve, reject) => {
            waiting.set(++id, { resolve, reject })
            socket.send(JSON.stringify({ id, method, params, sessionId }))
        })
    return { chrome, send }
}

const wanted = process.argv.slice(2)
mkdirSync(OUT, { recursive: true })
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve))
const profile = mkdtempSync(join(tmpdir(), 'uconsole-shots-'))
const { chrome, send } = await connect(profile)
try {
    const take = async (shot) => {
        const { width, height, mobile = false } = shot.view ?? DESKTOP
        const { browserContextId } = await send('Target.createBrowserContext')
        const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
        const page = (method, params) => send(method, params, sessionId)
        await page('Runtime.enable')
        await page('Page.enable')
        await page('Network.enable')
        await page('Network.setExtraHTTPHeaders', { headers: { 'X-Shot': shot.name } })
        await page('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile })
        await page('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${JSON.stringify(shot.theme ?? 'dark')}, ${JSON.stringify(shot.prefs ?? {})}, ${JSON.stringify(sdrState)})` })
        await page('Page.navigate', { url: `http://127.0.0.1:${PORT}/${shot.hash}` })
        await new Promise((resolve) => setTimeout(resolve, (shot.wait ?? 3) * 1000))
        if (shot.run) await page('Runtime.evaluate', { expression: shot.run, awaitPromise: true })
        const { data } = await page('Page.captureScreenshot', { format: 'webp', quality: 82 })
        const image = Buffer.from(data, 'base64')
        writeFileSync(join(OUT, `${shot.name}.webp`), image)
        console.log(`${shot.name}.webp  ${Math.round(image.length / 1024)} KB`)
        await send('Target.disposeBrowserContext', { browserContextId })
    }
    const queue = SHOTS.filter((s) => !wanted.length || wanted.includes(s.name))
    const worker = async () => {
        while (queue.length) await take(queue.shift())
    }
    await Promise.all([worker(), worker(), worker()])
    if (missing.size) console.log('no demo answer for:', [...missing].join(' '))
} finally {
    chrome.kill()
    server.close()
    await new Promise((resolve) => setTimeout(resolve, 500))
    rmSync(profile, { recursive: true, force: true })
}
