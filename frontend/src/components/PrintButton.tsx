import React, { useCallback, useEffect, useState } from 'react'

import { api, type PrintResult } from '../lib/api'
import { useHub } from '../lib/hub'
import { printedText } from '../lib/print'

import { Button, Dialog, Notice, Skeleton, Tabs, useToast } from './ui'

/** 8 dots of the printer make a millimetre of paper. */
const DOTS_A_CM = 80

interface PrintProps {
    /** The strip, as the hub names it: `cards/node/!1a2b3c4d`, `cards/track/21`, `presets/summary`. */
    what: string
    /** What is printed, in a few words: the head of the preview. */
    title: string
    /** A strip over a time: the preview lets one choose it (a day at first). */
    periods?: boolean
}

/** A strip the page made itself (a label): how it is drawn and how it is printed, in place of the hub's name for it. */
export interface PrintSource {
    preview: () => Promise<Blob>
    print: () => Promise<PrintResult>
    /** said under the head, e.g. "3 copies · dark" */
    note?: string
}

const PERIODS = [
    { value: '24', label: '24 h' },
    { value: '72', label: '3 days' },
    { value: '168', label: 'Week' }
]

/**
 * The strip as it will come out, dot for dot, and the button that prints it. Nothing reaches the printer before
 * that button is pressed; the printer is only asked whether it is there, and until it answers the button waits.
 */
export const PrintDialog: React.FC<
    Pick<PrintProps, 'title' | 'periods'> & { what?: string; source?: PrintSource; onClose: () => void; onPrinted?: () => void }
> = ({ what: named = '', title, periods, source, onClose, onPrinted }) => {
    const toast = useToast()
    const [hours, setHours] = useState('24')
    const what = periods ? `${named}?hours=${hours}` : named
    // one way to the strip, whoever made it: the hub by its name, or the page itself
    const strip: PrintSource = source ?? { preview: () => api.printer.preview(what), print: () => api.printer.print(what) }
    const [picture, setPicture] = useState<string>()
    const [failed, setFailed] = useState<string>()
    const [dots, setDots] = useState<number>()
    const [printing, setPrinting] = useState(false)
    const hub = useHub()
    // the printer is asked once when the window opens (and again by hand): Print waits for its answer
    const [link, setLink] = useState<'asking' | 'ok' | { error: string }>('asking')
    const ask = useCallback(() => {
        setLink('asking')
        api.printer.check().then(
            (state) => {
                hub.setPrinter(state)
                setLink('ok')
            },
            (e: Error) => {
                hub.refreshPrinter()
                setLink({ error: e.message })
            }
        )
        // the hub's setters do not change
    }, [])
    useEffect(ask, [ask])
    const battery = hub.printer?.last?.percent

    useEffect(() => {
        let url: string | undefined
        let gone = false
        setPicture(undefined)
        setFailed(undefined)
        setDots(undefined)
        strip
            .preview()
            .then((blob) => {
                if (!gone) {
                    url = URL.createObjectURL(blob)
                    setPicture(url)
                }
            })
            .catch((e: Error) => !gone && setFailed(e.message))
        return () => {
            gone = true
            if (url) {
                URL.revokeObjectURL(url)
            }
        }
        // a source is the label as it was when the window opened
    }, [what])

    const print = async () => {
        setPrinting(true)
        try {
            toast(printedText(await strip.print()))
            onPrinted?.()
            onClose()
        } catch (e) {
            toast((e as Error).message, 'error')
            setPrinting(false)
        }
    }

    return (
        <Dialog
            title={title}
            icon='printer'
            className='print-dialog'
            onClose={onClose}
            aside={dots !== undefined && <span className='dim small'>{(dots / DOTS_A_CM).toFixed(1)} cm</span>}
            foot={
                <>
                    {/* the time the strip covers: on the left of the foot, away from the two buttons */}
                    {periods && (
                        <Tabs
                            label='The time the strip covers'
                            items={PERIODS}
                            value={hours}
                            onChange={setHours}
                        />
                    )}
                    {source?.note && <span className='dim small'>{source.note}</span>}
                    <span className='grow' />
                    <Button onClick={onClose}>Cancel</Button>
                    <Button
                        variant='primary'
                        icon='printer'
                        busy={printing}
                        disabled={!picture || link !== 'ok'}
                        onClick={() => void print()}
                    >
                        Print
                    </Button>
                </>
            }
        >
            <div className='print-paper'>
                {failed ? (
                    <Notice tone='error'>{failed}</Notice>
                ) : picture ? (
                    <img
                        src={picture}
                        alt={`The strip that will be printed: ${title}`}
                        onLoad={(e) => setDots(e.currentTarget.naturalHeight)}
                    />
                ) : (
                    <Skeleton
                        block
                        width='384px'
                    />
                )}
            </div>
            <div className={`print-link${typeof link === 'object' ? ' failed' : ''}`}>
                {link === 'asking' ? (
                    <span className='dim small'>Looking for the printer…</span>
                ) : link === 'ok' ? (
                    <span className='dim small'>
                        {hub.printer?.name ?? 'The printer'} is ready
                        {typeof battery === 'number' && ` · battery ${battery} %`}
                    </span>
                ) : (
                    <>
                        <span className='small'>{link.error}</span>
                        <Button
                            size='sm'
                            icon='refresh'
                            onClick={ask}
                        >
                            Again
                        </Button>
                    </>
                )}
            </div>
        </Dialog>
    )
}

/**
 * Prints the thing it stands next to: opens the preview, which has the Print button. Not there at all until a
 * printer is added and turned on in Settings. With `children` it is a button with words, without them an icon.
 */
export const PrintButton: React.FC<PrintProps & { size?: 'sm'; ghost?: boolean; children?: React.ReactNode }> = ({ what, title, periods, size, ghost, children }) => {
    const { printing } = useHub()
    const [open, setOpen] = useState(false)
    if (!printing) {
        return null
    }
    return (
        <>
            <Button
                size={size}
                variant={ghost ? 'ghost' : undefined}
                icon='printer'
                aria-label={children ? undefined : 'Print'}
                title='Print on paper'
                onClick={() => setOpen(true)}
            >
                {children}
            </Button>
            {open && (
                <PrintDialog
                    what={what}
                    title={title}
                    periods={periods}
                    onClose={() => setOpen(false)}
                />
            )}
        </>
    )
}
