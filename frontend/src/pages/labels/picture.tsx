import React, { useCallback, useEffect, useRef, useState } from 'react'

import { useToast } from '../../components/ui'
import { api } from '../../lib/api'

const MAX_SIDE = 768 // twice the dots of the paper: enough for the hub to make a fine picture of it
const MAX_BYTES = 430 * 1024

/**
 * A photo as the hub takes it: turned as it was shot, on white, no wider than the printer can use, a JPEG of a few
 * hundred kilobytes. A phone photo of 5 to 10 MB never travels over the hotspot.
 */
export const preparePicture = async (file: Blob): Promise<Blob> => {
    let bitmap: ImageBitmap
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
        throw new Error('This file is not a picture the browser can read.')
    }
    try {
        let scale = Math.min(1, MAX_SIDE / bitmap.width, (MAX_SIDE * 4) / bitmap.height)
        for (const quality of [0.86, 0.72, 0.6, 0.5]) {
            const canvas = document.createElement('canvas')
            canvas.width = Math.max(1, Math.round(bitmap.width * scale))
            canvas.height = Math.max(1, Math.round(bitmap.height * scale))
            const context = canvas.getContext('2d')
            if (!context) {
                break
            }
            context.fillStyle = '#fff' // paper: a logo with a clear background stays black on white
            context.fillRect(0, 0, canvas.width, canvas.height)
            context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
            const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
            if (blob && blob.size <= MAX_BYTES) {
                return blob
            }
            scale *= 0.85
        }
    } finally {
        bitmap.close()
    }
    throw new Error('The picture could not be made small enough.')
}

/**
 * The one way a picture comes into a label: `choose()` opens the file window, makes the chosen photo small and
 * sends it to the hub; the answer is its id there (nothing when no file was taken or it failed, which is said in
 * a toast). `input` is the unseen file field: it must be rendered once by whoever uses the hook.
 */
export const usePictureUpload = (): { busy: boolean; choose: () => Promise<string | undefined>; input: React.ReactNode } => {
    const toast = useToast()
    const [busy, setBusy] = useState(false)
    const field = useRef<HTMLInputElement>(null)
    const waiting = useRef<((id: string | undefined) => void) | undefined>(undefined)
    const answer = (id: string | undefined) => {
        waiting.current?.(id)
        waiting.current = undefined
    }

    const choose = useCallback(
        () =>
            new Promise<string | undefined>((resolve) => {
                answer(undefined) // a question nobody answered (a browser that does not tell of a closed window)
                waiting.current = resolve
                field.current?.click()
            }),
        []
    )

    // the file window closed with nothing chosen (React has no prop for this event of a file field)
    useEffect(() => {
        const element = field.current
        const cancel = () => answer(undefined)
        element?.addEventListener('cancel', cancel)
        return () => {
            element?.removeEventListener('cancel', cancel)
            answer(undefined)
        }
    }, [])

    const input = (
        <input
            ref={field}
            type='file'
            accept='image/*'
            hidden
            onChange={async (e) => {
                const file = e.target.files?.[0]
                e.target.value = ''
                if (!file) {
                    answer(undefined)
                    return
                }
                setBusy(true)
                try {
                    answer(await api.labels.addImage(await preparePicture(file)))
                } catch (error) {
                    toast((error as Error).message, 'error')
                    answer(undefined)
                } finally {
                    setBusy(false)
                }
            }}
        />
    )
    return { busy, choose, input }
}
