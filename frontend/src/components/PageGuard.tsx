/**
 * Keeps one broken page from taking the whole app down.
 *
 * `lazyPage`: a page in its own chunk. After a deploy an open window still runs the old first script, whose
 * chunk names are gone from the uConsole (deploy.sh syncs with --delete): the import fails. The page then
 * reloads once to get the new script; a second failure within a minute is shown, not looped.
 *
 * `PageGuard`: an error boundary around the page. Without it any error while drawing a page unmounts the
 * whole React tree and leaves an empty background (seen with the Console after a deploy).
 */
import React from 'react'

import { Button, Notice } from './ui'

const RELOADED_KEY = 'hub.chunkReload'

const isChunkError = (e: unknown) =>
    e instanceof Error &&
    /dynamically imported module|Importing a module script failed|Unable to preload CSS|error loading dynamically/i.test(e.message)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const lazyPage = <T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>) =>
    React.lazy(() =>
        load().catch(async (e: unknown) => {
            const last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0)
            // with the hub away a reload would only end in the browser's own error page
            const answers = () => fetch('/api/me', { cache: 'no-store' }).then(() => true, () => false)
            if (isChunkError(e) && Date.now() - last > 60_000 && (await answers())) {
                sessionStorage.setItem(RELOADED_KEY, String(Date.now()))
                window.location.reload()
                return new Promise<{ default: T }>(() => undefined) // the reload takes over
            }
            throw e
        })
    )

interface State {
    error?: Error
}

export class PageGuard extends React.Component<{ children: React.ReactNode }, State> {
    state: State = {}

    static getDerivedStateFromError(error: Error): State {
        return { error }
    }

    componentDidCatch(error: Error, info: React.ErrorInfo) {
        console.error('Page failed:', error, info.componentStack)
    }

    render() {
        const { error } = this.state
        if (!error) {
            return this.props.children
        }
        const chunk = isChunkError(error)
        return (
            <div className='page'>
                <Notice
                    tone='error'
                    title={chunk ? 'This page could not be loaded' : 'This page stopped working'}
                    action={
                        <Button
                            variant='primary'
                            icon='refresh'
                            onClick={() => window.location.reload()}
                        >
                            Reload
                        </Button>
                    }
                >
                    {chunk ? 'The hub does not answer, or it was updated while this window was open. Reload when it is back.' : error.message}
                </Notice>
            </div>
        )
    }
}
