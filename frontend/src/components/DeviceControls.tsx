/**
 * Screen and speaker of the uConsole at a glance: two icons in the sidebar foot (next to the version) and in the
 * phone's top bar. Crossed out when the level is at zero (the screen off, the speaker muted or at 0 %): the
 * owner sees whether a message or an alert would be heard. A click opens a small popover with a slider; its
 * icon button turns the screen off / on, or mutes / unmutes.
 */
import React, { useEffect, useRef, useState } from 'react'

import { api, type AudioState, type DisplayState } from '../lib/api'
import { useHub } from '../lib/hub'
import { usePoll } from '../lib/usePoll'
import { Icon, type IconName } from './Icon'
import { Popover } from './Popover'
import { Button, useToast } from './ui'

/** Sends the latest value only: while a request is out, newer values wait and the last of them goes next. */
const useLatest = <V, R>(send: (value: V) => Promise<R>, done: (answer: R) => void, failed: (e: Error) => void) => {
    const busy = useRef(false)
    const next = useRef<{ value: V }>(undefined)
    const ref = useRef({ send, done, failed })
    ref.current = { send, done, failed }
    const run = async (value: V) => {
        busy.current = true
        try {
            ref.current.done(await ref.current.send(value))
        } catch (e) {
            ref.current.failed(e as Error)
        }
        const queued = next.current
        next.current = undefined
        if (queued) {
            await run(queued.value)
        } else {
            busy.current = false
        }
    }
    return (value: V) => {
        if (busy.current) {
            next.current = { value }
        } else {
            void run(value)
        }
    }
}

interface ControlProps {
    className?: string
    size: number
}

interface ControlView {
    label: string
    icon: IconName
    /** the slider, 0..max */
    value: number
    max: number
    step: number
    text: string
    /** the text for a slider position not sent yet */
    textOf: (value: number) => string
    /** what the icon button in the popover does */
    toggleLabel: string
    toggleIcon: IconName
}

const Control: React.FC<ControlProps & { view: ControlView; title: string; onSlide: (value: number) => void; onToggle: () => void }> = ({
    className,
    size,
    view,
    title,
    onSlide,
    onToggle
}) => {
    const button = useRef<HTMLSpanElement>(null)
    const [open, setOpen] = useState(false)
    // while the slider is held it moves on its own; the value is sent once, when it is let go (sending every
    // step made it jump back to the answers of the earlier steps)
    const [draft, setDraft] = useState<number>()
    const commit = () => {
        if (draft !== undefined) {
            if (draft !== view.value) {
                onSlide(draft)
            }
            setDraft(undefined)
        }
    }
    return (
        <span
            ref={button}
            className='ctl'
        >
            <Button
                variant='ghost'
                className={[className, open ? 'active' : ''].filter(Boolean).join(' ')}
                title={title}
                aria-label={title}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
            >
                <Icon
                    name={view.icon}
                    size={size}
                />
            </Button>
            {open && button.current && (
                <Popover
                    anchor={button.current}
                    className='ctl-pop'
                    label={view.label}
                    onClose={() => setOpen(false)}
                >
                    <Button
                        variant='ghost'
                        className='ctl-toggle'
                        title={view.toggleLabel}
                        aria-label={view.toggleLabel}
                        onClick={onToggle}
                    >
                        <Icon
                            name={view.toggleIcon}
                            size={16}
                        />
                    </Button>
                    <input
                        type='range'
                        aria-label={view.label}
                        min={0}
                        max={view.max}
                        step={view.step}
                        value={draft ?? view.value}
                        onChange={(e) => setDraft(Number(e.target.value))}
                        onPointerUp={commit}
                        onKeyUp={commit}
                        onBlur={commit}
                    />
                    <span className='ctl-value'>{draft === undefined ? view.text : view.textOf(draft)}</span>
                </Popover>
            )}
        </span>
    )
}

type DisplayBody = { on?: boolean; brightness?: number }
type AudioBody = { volume?: number; muted?: boolean }

export interface DeviceControls {
    screen?: DisplayState
    sound?: AudioState
    setScreen: (body: DisplayBody, shown: DisplayState) => void
    setSound: (body: AudioBody, shown: AudioState) => void
}

const SCREEN_CHANGED = 'hub:screen-changed'

/** Something else of the page turned the screen on or off (the Power page): the screen icon asks again at once. */
export const screenChanged = () => window.dispatchEvent(new Event(SCREEN_CHANGED))

/** One poll for both places (the sidebar foot and the phone's top bar are in the page together). */
export const useDeviceControls = (): DeviceControls => {
    const toast = useToast()
    const { refreshPower } = useHub()
    const screen = usePoll(api.display.get, 10000)
    const refreshScreen = screen.refresh
    useEffect(() => {
        const again = () => void refreshScreen()
        window.addEventListener(SCREEN_CHANGED, again)
        return () => window.removeEventListener(SCREEN_CHANGED, again)
    }, [refreshScreen])
    const sound = usePoll(api.audio.get, 10000)
    const sendScreen = useLatest(
        (body: DisplayBody) => api.display.set(body),
        (answer: DisplayState) => {
            screen.setData(answer)
            // the Power page's Screen switch reads the same state from the power poll
            refreshPower()
        },
        (e) => toast(`Screen: ${e.message}`, 'error')
    )
    const sendSound = useLatest(
        (body: AudioBody) => api.audio.set(body),
        (answer: AudioState) => sound.setData(answer),
        (e) => toast(`Sound: ${e.message}`, 'error')
    )
    return {
        screen: screen.data,
        // the helper does not answer (no desktop session): no speaker icon
        sound: sound.error ? undefined : sound.data,
        setScreen: (body, shown) => {
            screen.setData(shown)
            sendScreen(body)
        },
        setSound: (body, shown) => {
            sound.setData(shown)
            sendSound(body)
        }
    }
}

/** The screen: the backlight 0..max (0 = off; the brightness-up key on the device turns it on again). */
export const ScreenControl: React.FC<ControlProps & { ctl: DeviceControls }> = ({ ctl, ...props }) => {
    const data = ctl.screen
    if (!data) {
        return null
    }
    const off = data.brightness === 0
    return (
        <Control
            {...props}
            title={off ? 'Screen: off' : `Screen: brightness ${data.brightness} of ${data.max}`}
            view={{
                label: 'Screen brightness',
                icon: off ? 'screenOff' : 'screen',
                value: data.brightness,
                max: data.max,
                step: 1,
                text: off ? 'Off' : `${data.brightness}/${data.max}`,
                textOf: (value) => (value === 0 ? 'Off' : `${value}/${data.max}`),
                toggleLabel: off ? 'Turn the screen on' : 'Turn the screen off',
                toggleIcon: off ? 'screenOff' : 'screen'
            }}
            onSlide={(brightness) => ctl.setScreen({ brightness }, { ...data, brightness, on: brightness > 0 })}
            // on again at the level it had: the hub remembers it
            onToggle={() => ctl.setScreen({ on: off }, off ? data : { ...data, brightness: 0, on: false })}
        />
    )
}

/** The speaker: the volume of the default PipeWire output, as the desktop shows it. */
export const SoundControl: React.FC<ControlProps & { ctl: DeviceControls }> = ({ ctl, ...props }) => {
    const data = ctl.sound
    if (!data) {
        return null
    }
    const percent = Math.round(data.volume * 100)
    const silent = data.muted || percent === 0
    return (
        <Control
            {...props}
            title={data.muted ? `Sound: muted (${percent} %)` : percent === 0 ? 'Sound: 0 %' : `Sound: ${percent} %`}
            view={{
                label: 'Speaker volume',
                icon: silent ? 'volumeOff' : 'volume',
                value: data.muted ? 0 : percent,
                max: 100,
                step: 5,
                text: data.muted ? 'Muted' : `${percent} %`,
                textOf: (value) => (data.muted && value === 0 ? 'Muted' : `${value} %`),
                toggleLabel: silent ? 'Unmute' : 'Mute',
                toggleIcon: silent ? 'volumeOff' : 'volume'
            }}
            // moving the slider of a muted speaker unmutes it: the slider shows what will be heard
            onSlide={(value) =>
                ctl.setSound(data.muted && value > 0 ? { volume: value / 100, muted: false } : { volume: value / 100 }, {
                    volume: value / 100,
                    muted: data.muted && value === 0
                })
            }
            // unmuting a speaker at 0 % gives it a level that is heard
            onToggle={() =>
                silent
                    ? ctl.setSound(
                          { muted: false, volume: percent === 0 ? 0.3 : undefined },
                          { volume: percent === 0 ? 0.3 : data.volume, muted: false }
                      )
                    : ctl.setSound({ muted: true }, { ...data, muted: true })
            }
        />
    )
}
