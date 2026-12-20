/**
 * Copy text from a click. The hub is usually opened over plain HTTP on the local network, where
 * browsers hide `navigator.clipboard`; the old `execCommand` way still works there.
 */
export const copyText = async (text: string): Promise<boolean> => {
    if (window.isSecureContext && navigator.clipboard) {
        try {
            // a browser that asks for permission may never answer: do not wait for it
            const done = await Promise.race([
                navigator.clipboard.writeText(text).then(() => true),
                new Promise<boolean>((resolve) => window.setTimeout(() => resolve(false), 800))
            ])
            if (done) {
                return true
            }
        } catch {
            // refused: try the other way
        }
    }
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0'
    // inside an open <dialog> or popup the focus must stay within it
    const host = document.querySelector('dialog[open]') ?? document.body
    host.appendChild(area)
    area.select()
    let ok = false
    try {
        ok = document.execCommand('copy')
    } catch {
        ok = false
    }
    area.remove()
    return ok
}
