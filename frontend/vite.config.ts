import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

// `npm run dev` proxies the API to the real device (override with HUB_TARGET).
const target = process.env.HUB_TARGET ?? 'http://clockworkpi.local'

const { version } = JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8')) as { version: string }

/**
 * A `.gz` next to every script and stylesheet of the build: the hub sends it as it is (`AppFiles` in
 * main.py), so the uConsole never compresses anything itself. The first script is 3 times smaller on the wire.
 */
const gzipAssets = (): Plugin => ({
    name: 'gzip-assets',
    apply: 'build',
    closeBundle() {
        const dir = join(import.meta.dirname, 'dist', 'assets')
        for (const name of readdirSync(dir)) {
            if (/\.(js|mjs|css)$/.test(name)) {
                writeFileSync(join(dir, `${name}.gz`), gzipSync(readFileSync(join(dir, name)), { level: 9 }))
            }
        }
    }
})

export default defineConfig({
    plugins: [react(), gzipAssets()],
    define: { __APP_VERSION__: JSON.stringify(version) },
    server: {
        proxy: {
            // ws: the Console page's terminal stream
            '/api': { target, ws: true },
            '/maps': target,
            '/map-assets': target
        }
    }
})
