import React, { useEffect, useMemo, useState } from 'react'

import { Badge, Button, Empty, ErrorLine, Field, Notice, SettingGroup, SettingRow, Switch, useConfirm, useToast, WithUnit } from '../../components/ui'
import { api, type MeshChannel, type MeshConfig, type MeshField, type MeshStatus } from '../../lib/api'
import { usePoll } from '../../lib/usePoll'
import { formatCoord } from '../../map/geo'
import { ChannelDialog, ShareDialog, useDeleteChannel } from './Chats'
import { PrecisionHelp, precisionText } from './PrecisionHelp'

type Values = { [name: string]: unknown }

const SECTION_TITLES: Record<string, string> = {
    lora: 'Radio (LoRa)',
    device: 'Device',
    position: 'Position',
    power: 'Power',
    network: 'Network',
    display: 'Display',
    bluetooth: 'Bluetooth',
    security: 'Security',
    mqtt: 'MQTT',
    telemetry: 'Telemetry',
    neighbor_info: 'Neighbor info',
    store_forward: 'Store and forward',
    range_test: 'Range test',
    serial: 'Serial',
    external_notification: 'External notification',
    canned_message: 'Canned messages',
    detection_sensor: 'Detection sensor',
    ambient_lighting: 'Ambient lighting',
    paxcounter: 'Paxcounter',
    remote_hardware: 'Remote hardware',
    audio: 'Audio'
}

const SECTION_NOTES: Record<string, string> = {
    lora: 'Region, modem preset and frequency slot must match the other nodes, or this node hears nobody.',
    device: 'The role decides whether the node repeats packets of others.',
    position: 'How often and how precisely the node tells the mesh where it is.',
    security: 'Keys of this node and who may administer it.',
    mqtt: 'A bridge between the radio mesh and the internet. Needs a network.',
    neighbor_info: 'When on, the node tells the mesh which nodes it hears: that draws more links on the map of everyone.',
    telemetry: 'How often the node reports battery, air time and sensors.',
    network: 'On the uConsole the network belongs to Linux: most of this does nothing here.',
    bluetooth: 'meshtasticd on the uConsole has no Bluetooth of its own.',
    display: 'For nodes with their own screen.',
    power: 'For battery nodes. The uConsole manages its own power.'
}

/** Hints for the settings people actually change. The rest go by their name in the firmware. */
const HINTS: Record<string, string> = {
    'lora.use_preset': 'Off: bandwidth, spread factor and coding rate below are used instead.',
    'lora.modem_preset': 'Speed against range. Everyone on a mesh uses the same one.',
    'lora.region': 'Sets the legal band and power.',
    'lora.hop_limit': 'How many times a packet from this node may be repeated (3 is enough for most meshes, 7 at most).',
    'lora.tx_power': 'dBm. 0: the most the region allows.',
    'lora.channel_num': 'Frequency slot. 0: worked out from the name of the primary channel.',
    'lora.tx_enabled': 'Off: the node only listens.',
    'lora.ignore_mqtt': 'Drop packets that came to the mesh through an MQTT bridge.',
    'lora.config_ok_to_mqtt': 'Lets gateways pass packets of this node on to MQTT.',
    'device.role': 'CLIENT repeats when it helps, CLIENT_MUTE never does, ROUTER always does.',
    'device.rebroadcast_mode': 'Which packets of others the node repeats.',
    'device.node_info_broadcast_secs': 'How often the node announces its name.',
    'position.position_broadcast_secs': 'How often the position goes out when the node stands still.',
    'position.fixed_position': 'The node shares the position it was given instead of a GPS fix.',
    'position.gps_mode': 'The GPS of the uConsole belongs to gpsd: keep it off here.',
    'neighbor_info.enabled': 'Share which nodes this one hears.',
    'neighbor_info.update_interval': 'Seconds between reports (the firmware allows 14400 at least).',
    'telemetry.device_update_interval': 'Seconds between battery and air time reports.',
    'mqtt.enabled': 'Connect the node to an MQTT server.',
    'security.admin_key': 'Public keys allowed to administer this node remotely, base64, separated by commas.'
}

/** Words of the firmware's field names that are not plain words. */
const WORDS: Record<string, string> = {
    gps: 'GPS', tx: 'TX', rx: 'RX', mqtt: 'MQTT', gpio: 'GPIO', pwm: 'PWM', i2s: 'I2S', i2c: 'I2C', sx126x: 'SX126x',
    pa: 'PA', lna: 'LNA', fem: 'FEM', ip: 'IP', ipv4: 'IPv4', ipv6: 'IPv6', dns: 'DNS', ntp: 'NTP', wifi: 'Wi-Fi',
    ssid: 'SSID', psk: 'PSK', tls: 'TLS', json: 'JSON', id: 'ID', led: 'LED', ble: 'BLE', utc: 'UTC', udp: 'UDP',
    tcp: 'TCP', oled: 'OLED', tft: 'TFT', rf: 'RF', tcxo: 'TCXO', rxd: 'RXD', txd: 'TXD', ok: 'OK', ptt: 'PTT',
    adc: 'ADC', hal: 'HAL', num: 'number', ls: 'light sleep', sds: 'deep sleep', bt: 'Bluetooth', eth: 'Ethernet',
    dio2: 'DIO2', dio3: 'DIO3', '12h': '12 h', tzdef: 'time zone', ws: 'WS', scl: 'SCL', sda: 'SDA', din: 'DIN',
    sd: 'SD', sck: 'SCK', env: 'environment', pax: 'PAX', codec2: 'Codec 2', nmea: 'NMEA', ina: 'INA'
}

const UNITS: [RegExp, string][] = [
    [/_secs$/, 's'],
    [/_ms$/, 'ms'],
    [/_mins$/, 'min'],
    [/_interval$|_timeout$/, 's']
]

/** `position_broadcast_secs` -> "Position broadcast": the unit goes into the field. */
const label = (name: string) => {
    const words = name
        .replace(/_(secs|ms|mins)$/, '')
        .split('_')
        .map((word) => WORDS[word] ?? word)
        .join(' ')
    return words.charAt(0).toUpperCase() + words.slice(1)
}

const unitOf = (name: string) => UNITS.find(([pattern]) => pattern.test(name))?.[1]

/** 3600 s reads better with "1 h" next to it. */
const spoken = (value: unknown, unit?: string) => {
    const seconds = unit === 's' ? Number(value) : unit === 'min' ? Number(value) * 60 : 0
    if (!(seconds >= 60)) {
        return unit
    }
    const round = (n: number) => String(Math.round(n * 10) / 10)
    const text = seconds < 3600 ? `${round(seconds / 60)} min` : seconds < 86400 ? `${round(seconds / 3600)} h` : `${round(seconds / 86400)} d`
    return unit === 'min' && seconds < 3600 ? unit : `${unit} · ${text}`
}

const valuesOf = (fields: MeshField[]): Values => Object.fromEntries(fields.map((f) => [f.name, f.type === 'message' ? valuesOf(f.fields ?? []) : f.value]))

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// One setting -----------------------------------------------------------------------------------

interface FieldProps {
    field: MeshField
    path: string
    value: unknown
    stored: unknown
    onChange: (value: unknown) => void
}

/** An input that keeps what is typed as it is ("-", "0.", "a, ") while it tells the value that stands for. */
const TypedInput: React.FC<Omit<React.ComponentProps<'input'>, 'value' | 'onChange'> & { value: string; onText: (text: string) => void }> = ({
    value,
    onText,
    ...rest
}) => {
    const [typed, setTyped] = useState<string>()
    return (
        <input
            {...rest}
            value={typed ?? value}
            onChange={(e) => {
                setTyped(e.target.value)
                onText(e.target.value)
            }}
            onBlur={() => setTyped(undefined)}
        />
    )
}

const FieldInput: React.FC<FieldProps> = ({ field, path, value, stored, onChange }) => {
    const hint = HINTS[path]
    const changed = !same(value, stored)
    const name = label(field.name)
    if (field.repeated) {
        const list = (value ?? []) as (string | number)[]
        const numeric = field.type === 'int' || field.type === 'float'
        return (
            <SettingRow
                label
                wide={field.type === 'bytes'}
                name={name}
                hint={hint ?? 'Several values, separated by commas.'}
                changed={changed}
            >
                <TypedInput
                    className={field.type === 'bytes' ? 'mono' : ''}
                    value={list.join(', ')}
                    onText={(text) =>
                        onChange(
                            text
                                .split(',')
                                .map((part) => part.trim())
                                .filter(Boolean)
                                .map((part) => (numeric ? Number(part) || 0 : part))
                        )
                    }
                />
            </SettingRow>
        )
    }
    if (field.type === 'bool') {
        return (
            <SettingRow
                label
                name={name}
                hint={hint}
                changed={changed}
            >
                <Switch
                    on={Boolean(value)}
                    onChange={onChange}
                    label={name}
                />
            </SettingRow>
        )
    }
    if (field.type === 'enum') {
        return (
            <SettingRow
                label
                name={name}
                hint={hint}
                changed={changed}
            >
                <select
                    value={String(value)}
                    onChange={(e) => onChange(e.target.value)}
                >
                    {(field.options ?? []).map((option) => (
                        <option
                            key={option}
                            value={option}
                        >
                            {option}
                        </option>
                    ))}
                </select>
            </SettingRow>
        )
    }
    if (field.type === 'int' || field.type === 'float') {
        return (
            <SettingRow
                label
                name={name}
                hint={hint}
                changed={changed}
            >
                <WithUnit unit={spoken(value, unitOf(field.name))}>
                    <TypedInput
                        type='number'
                        step={field.type === 'float' ? 'any' : 1}
                        value={String(value ?? 0)}
                        onText={(text) => onChange(text === '' ? 0 : Number(text))}
                    />
                </WithUnit>
            </SettingRow>
        )
    }
    return (
        <SettingRow
            label
            wide={field.type === 'bytes'}
            name={name}
            hint={hint ?? (field.type === 'bytes' ? 'base64' : undefined)}
            changed={changed}
        >
            <input
                className={field.type === 'bytes' ? 'mono' : ''}
                value={String(value ?? '')}
                onChange={(e) => onChange(e.target.value)}
            />
        </SettingRow>
    )
}

/**
 * Settings the form does not show. meshtasticd here has no GPS of its own: the port belongs to gpsd and
 * `SerialPath` stays commented out in /etc/meshtasticd/config.yaml, so these change nothing and only mislead.
 * The node's position comes from the hub instead (the live switch above them). Uncomment a line to show it.
 */
const HIDDEN_FIELDS = new Set([
    'position.gps_enabled',
    'position.gps_mode',
    'position.gps_update_interval',
    'position.gps_attempt_time',
    'position.rx_gpio',
    'position.tx_gpio',
    'position.gps_en_gpio'
])

/** The settings of one message: plain ones first, each nested message as a group under its own heading. */
const Fields: React.FC<{ fields: MeshField[]; path: string; values: Values; stored: Values; onChange: (name: string, value: unknown) => void }> = ({
    fields,
    path,
    values,
    stored,
    onChange
}) => {
    const shown = fields.filter((f) => !HIDDEN_FIELDS.has(`${path}.${f.name}`))
    const plain = shown.filter((f) => f.type !== 'message')
    const groups = shown.filter((f) => f.type === 'message')
    return (
        <>
            {plain.length > 0 && (
                <SettingGroup>
                    {plain.map((field) => (
                        <FieldInput
                            key={field.name}
                            field={field}
                            path={`${path}.${field.name}`}
                            value={values[field.name]}
                            stored={stored[field.name]}
                            onChange={(value) => onChange(field.name, value)}
                        />
                    ))}
                </SettingGroup>
            )}
            {groups.map((group) => {
                const inner = (values[group.name] ?? {}) as Values
                return (
                    <SettingGroup
                        key={group.name}
                        title={label(group.name)}
                    >
                        <Fields
                            fields={group.fields ?? []}
                            path={`${path}.${group.name}`}
                            values={inner}
                            stored={(stored[group.name] ?? {}) as Values}
                            onChange={(name, value) => onChange(group.name, { ...inner, [name]: value })}
                        />
                    </SettingGroup>
                )
            })}
        </>
    )
}

/** The live switch: the node shares the hub's position as it changes. Read from the position bus: it never wakes the GPS. */
const LivePosition: React.FC<{ config: MeshConfig; onSaved: () => Promise<void> }> = ({ config, onSaved }) => {
    const toast = useToast()
    const confirm = useConfirm()
    const [busy, setBusy] = useState(false)
    const sending = config.channels.find((channel) => channel.precision > 0)

    const turn = async (on: boolean) => {
        if (on) {
            const yes = await confirm({
                title: 'Share the hub position on the mesh?',
                message: sending
                    ? `The node sends where the hub is on ${sending.name}, ${precisionText(sending.precision)}, and follows it as it changes.`
                    : 'No channel sends a position now (all are Not sent): the node knows it but tells nobody until a channel does.',
                confirm: 'Share',
                icon: 'location'
            })
            if (!yes) return
        }
        setBusy(true)
        try {
            await api.mesh.livePosition(on)
            toast(on ? 'The node now shares the hub position.' : 'The node no longer shares a position.')
            await onSaved()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <SettingGroup title='Position of this node'>
            <SettingRow
                name='Share the hub position'
                hint='The node sends the position the hub knows and follows it: again after 100 m, every 5 min at most. It never wakes the GPS.'
            >
                <Switch
                    on={config.livePosition}
                    busy={busy}
                    disabled={!config.livePosition && !config.hubLocation}
                    label='Share the hub position'
                    onChange={turn}
                />
            </SettingRow>
            <SettingRow
                name='Sent on'
                hint='The first channel whose position is on: set in Channels.'
            >
                {sending ? (
                    <span>
                        {sending.name}, {precisionText(sending.precision)}
                    </span>
                ) : (
                    <span className='dim'>no channel</span>
                )}
            </SettingRow>
        </SettingGroup>
    )
}

const Section: React.FC<{ section: MeshConfig['sections'][number]; config: MeshConfig; onSaved: () => Promise<void> }> = ({
    section,
    config,
    onSaved
}) => {
    const toast = useToast()
    const confirm = useConfirm()
    const stored = useMemo(() => valuesOf(section.fields), [section])
    // only what was edited: the rest follows the node, also while something is being edited
    const [edits, setEdits] = useState<Values>({})
    const draft = useMemo<Values>(() => ({ ...stored, ...edits }), [stored, edits])
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string>()

    const changed = Object.fromEntries(Object.entries(draft).filter(([name, value]) => !same(value, stored[name])))
    const dirty = Object.keys(changed).length > 0

    const save = async () => {
        if (section.name === 'lora') {
            const yes = await confirm({
                title: 'Change the radio settings?',
                message: 'With a region, preset or slot that differs from the other nodes this node drops off the mesh until it is set back. The node restarts to apply it.',
                confirm: 'Save'
            })
            if (!yes) {
                return
            }
        }
        setBusy(true)
        setError(undefined)
        try {
            await api.mesh.setConfig(section.name, changed)
            toast('Saved. The node may restart to apply it: it is back in a few seconds.')
            // the form follows the node again only once the saved values were read back: before that
            // it would show the old ones for a moment
            await onSaved()
            setEdits({})
        } catch (e) {
            setError((e as Error).message)
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            <div className='settings-head'>
                <div className='grow'>
                    <strong>{SECTION_TITLES[section.name] ?? label(section.name)}</strong>
                    {SECTION_NOTES[section.name] && <div className='dim small'>{SECTION_NOTES[section.name]}</div>}
                </div>
                {dirty && (
                    <Button
                        icon='undo'
                        onClick={() => setEdits({})}
                    >
                        Discard
                    </Button>
                )}
                <Button
                    variant='primary'
                    busy={busy}
                    disabled={!dirty}
                    onClick={save}
                >
                    Save
                </Button>
            </div>
            {error && (
                <div className='settings-error'>
                    <ErrorLine error={error} />
                </div>
            )}
            {section.name === 'position' && (
                <LivePosition
                    config={config}
                    onSaved={onSaved}
                />
            )}
            <Fields
                fields={section.fields}
                path={section.name}
                values={draft}
                stored={stored}
                onChange={(name, value) => setEdits((previous) => ({ ...previous, [name]: value }))}
            />
        </>
    )
}

// The node itself: name, position, restart --------------------------------------------------------

const NodePane: React.FC<{ config: MeshConfig; status?: MeshStatus; onSaved: () => void }> = ({ config, status, onSaved }) => {
    const toast = useToast()
    const confirm = useConfirm()
    const [long, setLong] = useState(config.owner.long ?? '')
    const [short, setShort] = useState(config.owner.short ?? '')
    const [busy, setBusy] = useState<string>()
    const [share, setShare] = useState(false)
    const longChanged = long.trim() !== (config.owner.long ?? '')
    const shortChanged = short.trim() !== (config.owner.short ?? '')
    const renamed = longChanged || shortChanged

    const run = async (name: string, action: () => Promise<unknown>, done: string) => {
        setBusy(name)
        try {
            await action()
            toast(done)
            onSaved()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(undefined)
        }
    }

    const sharePosition = async () => {
        const yes = await confirm({
            title: 'Share the location on the mesh?',
            message: 'The node gets the saved location of the hub as a fixed position and sends it on the one channel where the position is on, as precisely as that channel allows.',
            confirm: 'Share',
            icon: 'location'
        })
        if (yes) {
            await run('share', () => api.mesh.sharePosition(true), 'The node now shares this location.')
        }
    }

    const reset = async () => {
        const yes = await confirm({
            title: 'Clear the node list?',
            message: 'The node forgets every node it has heard, with their keys. They come back as they are heard again. What the hub has logged stays.',
            confirm: 'Clear',
            danger: true,
            icon: 'delete'
        })
        if (yes) {
            await run('reset', () => api.mesh.device('reset_nodedb'), 'Node list cleared.')
        }
    }

    return (
        <>
            <form
                onSubmit={(e) => {
                    e.preventDefault()
                    void run('owner', () => api.mesh.setOwner(long, short), 'Name saved.')
                }}
            >
                <div className='settings-head'>
                    <div className='grow'>
                        <strong>This node</strong>
                        <div className='dim small'>
                            {[status?.me?.id, `firmware ${config.firmware ?? 'unknown'}`, config.owner.hw?.toLowerCase(), config.preset].filter(Boolean).join(' · ')}
                        </div>
                    </div>
                    {renamed && (
                        <Button
                            icon='undo'
                            onClick={() => {
                                setLong(config.owner.long ?? '')
                                setShort(config.owner.short ?? '')
                            }}
                        >
                            Discard
                        </Button>
                    )}
                    <Button
                        type='submit'
                        variant='primary'
                        busy={busy === 'owner'}
                        disabled={!renamed || !long.trim() || !short.trim()}
                    >
                        Save name
                    </Button>
                </div>
                <SettingGroup title='Name'>
                    <SettingRow
                        label
                        name='Long name'
                        hint='What other nodes see in their lists.'
                        changed={longChanged}
                    >
                        <input
                            value={long}
                            maxLength={39}
                            onChange={(e) => setLong(e.target.value)}
                        />
                    </SettingRow>
                    <SettingRow
                        label
                        name='Short name'
                        hint='Up to 4 characters: the label on maps.'
                        changed={shortChanged}
                    >
                        <input
                            value={short}
                            maxLength={4}
                            onChange={(e) => setShort(e.target.value)}
                        />
                    </SettingRow>
                </SettingGroup>
            </form>

            <SettingGroup title='Position on the mesh'>
                <SettingRow
                    name='Shared now'
                    hint={config.position ? 'Every node on the channels of this one sees it.' : 'Other nodes do not know where this one is.'}
                >
                    {config.position ? <span className='mono'>{formatCoord(config.position.lat, config.position.lon)}</span> : <span className='dim'>nothing</span>}
                </SettingRow>
                <SettingRow
                    name='Hub location'
                    hint='The hub draws this node here either way. It is never sent by itself.'
                >
                    {config.hubLocation ? (
                        <span className='mono'>{formatCoord(config.hubLocation.lat, config.hubLocation.lon)}</span>
                    ) : (
                        <span>
                            no position yet: <a href='#/overview'>Overview, GPS</a>
                        </span>
                    )}
                </SettingRow>
                <SettingRow
                    name='Share the hub location'
                    hint={
                        config.livePosition
                            ? 'Live: the node follows the hub position as it changes (Settings, Position).'
                            : 'Tells the mesh where you are: do it only when others should see it.'
                    }
                >
                    {config.position && (
                        <Button
                            busy={busy === 'unshare'}
                            onClick={() => run('unshare', () => api.mesh.sharePosition(false), 'The node no longer shares a position.')}
                        >
                            Stop sharing
                        </Button>
                    )}
                    {!config.livePosition && (
                        <Button
                            icon='location'
                            busy={busy === 'share'}
                            disabled={!config.hubLocation}
                            onClick={sharePosition}
                        >
                            {config.position ? 'Share again' : 'Share'}
                        </Button>
                    )}
                </SettingRow>
            </SettingGroup>

            <SettingGroup title='Whole setup'>
                <SettingRow
                    name='Channels and radio as one link'
                    hint='Every channel, its key and the radio settings: a second node set up from it talks to this one.'
                >
                    <Button
                        icon='qr'
                        onClick={() => setShare(true)}
                    >
                        Show QR code
                    </Button>
                </SettingRow>
            </SettingGroup>

            <SettingGroup title='Maintenance'>
                <SettingRow
                    name='Restart the node'
                    hint='It is back in a few seconds.'
                >
                    <Button
                        icon='refresh'
                        busy={busy === 'reboot'}
                        onClick={() => run('reboot', () => api.mesh.device('reboot'), 'The node restarts: it is back in a few seconds.')}
                    >
                        Restart
                    </Button>
                </SettingRow>
                <SettingRow
                    name='Clear the node list'
                    hint='The node forgets every node it has heard. What the hub has logged stays.'
                >
                    <Button
                        icon='delete'
                        busy={busy === 'reset'}
                        onClick={reset}
                    >
                        Clear
                    </Button>
                </SettingRow>
            </SettingGroup>
            {share && (
                <ShareDialog
                    title='This node: channels and radio'
                    url={config.url}
                    note='Scanned with the Meshtastic app, it replaces the channels and radio settings of that node with these.'
                    onClose={() => setShare(false)}
                />
            )}
        </>
    )
}

const ChannelsPane: React.FC<{ config: MeshConfig; onSaved: () => void }> = ({ config, onSaved }) => {
    const toast = useToast()
    const deleteChannel = useDeleteChannel()
    const [editing, setEditing] = useState<MeshChannel | 'new'>()
    const [shared, setShared] = useState<MeshChannel>()
    // as it is now: printing goes by the index, and another client can delete a channel before it
    const sharing = shared && config.channels.find((channel) => channel.index === shared.index && channel.name === shared.name)
    const [link, setLink] = useState('')
    const [busy, setBusy] = useState(false)

    const remove = async (channel: MeshChannel) => {
        if (await deleteChannel(channel)) {
            onSaved()
        }
    }

    const importLink = async (event: React.FormEvent) => {
        event.preventDefault()
        setBusy(true)
        try {
            await api.mesh.importChannels(link.trim())
            toast('Channels added.')
            setLink('')
            onSaved()
        } catch (e) {
            toast((e as Error).message, 'error')
        } finally {
            setBusy(false)
        }
    }

    return (
        <>
            <div className='settings-head'>
                <div className='grow'>
                    <strong>Channels</strong>
                    <div className='dim small'>{config.channels.length} of 8. A channel is a name and a key: nodes that have both read it.</div>
                </div>
                <Button
                    variant='primary'
                    icon='add'
                    disabled={config.channels.length >= 8}
                    onClick={() => setEditing('new')}
                >
                    New channel
                </Button>
            </div>
            <div className='settings-rows'>
                {config.channels.map((channel) => (
                    <div
                        key={channel.index}
                        className='card-row'
                    >
                        <Badge plain>{channel.index}</Badge>
                        <div className='grow'>
                            <strong># {channel.name}</strong>
                            <div className='dim small'>
                                {channel.primary ? 'primary · ' : ''}
                                {channel.key === 'default' ? 'public key: anyone can read it' : channel.key === 'none' ? 'not encrypted' : 'private key'}
                                {channel.precision ? ` · position to ${channel.precision} bits ` : ' · no position sent '}
                                <PrecisionHelp bits={channel.precision} />
                                {channel.uplink || channel.downlink ? ' · MQTT' : ''}
                            </div>
                        </div>
                        <Button
                            size='sm'
                            icon='qr'
                            onClick={() => setShared(channel)}
                        >
                            Share
                        </Button>
                        <Button
                            size='sm'
                            onClick={() => setEditing(channel)}
                        >
                            Edit
                        </Button>
                        {!channel.primary && (
                            <Button
                                size='sm'
                                icon='delete'
                                title='Delete the channel'
                                aria-label={`Delete the channel ${channel.name}`}
                                onClick={() => remove(channel)}
                            />
                        )}
                    </div>
                ))}
            </div>
            <div className='settings-body'>
                <form
                    className='row'
                    onSubmit={importLink}
                >
                    <Field
                        label='Add channels from a link'
                        className='grow'
                        hint='A meshtastic.org/e/ link from another node. Its channels are added to free slots; the radio settings stay.'
                    >
                        <span className='row'>
                            <input
                                className='grow mono'
                                placeholder='https://meshtastic.org/e/#…'
                                value={link}
                                onChange={(e) => setLink(e.target.value)}
                            />
                            <Button
                                type='submit'
                                busy={busy}
                                disabled={!link.includes('#')}
                            >
                                Add
                            </Button>
                        </span>
                    </Field>
                </form>
            </div>
            {editing && (
                <ChannelDialog
                    channel={editing === 'new' ? undefined : editing}
                    onClose={() => setEditing(undefined)}
                    onSaved={() => {
                        setEditing(undefined)
                        onSaved()
                    }}
                />
            )}
            {sharing && (
                <ShareDialog
                    title={`Share ${sharing.name}`}
                    url={sharing.url}
                    channel={sharing}
                    note='Scan it with the Meshtastic app on another node: it adds this channel with its key.'
                    onClose={() => setShared(undefined)}
                />
            )}
        </>
    )
}

// The tab -----------------------------------------------------------------------------------------

export const Settings: React.FC<{ status?: MeshStatus; /** the section in the address: `#/mesh/settings/lora` */ section?: string }> = ({
    status,
    section: asked
}) => {
    const config = usePoll(api.mesh.config, 8000)
    // on a phone the list and the section are shown one at a time
    const [open, setOpen] = useState(Boolean(asked))
    useEffect(() => {
        if (asked) {
            setOpen(true)
        }
    }, [asked])
    const data = config.data
    const refresh = () => config.refresh()

    if (!data) {
        return (
            <div className='card fill-card'>
                <Empty>{config.error ? config.error.message : 'Reading the node…'}</Empty>
            </div>
        )
    }
    // the section is the one in the address, and picking one writes it there; a name the node
    // does not have (an old link, a typo) opens the first one
    const asksSection = data.sections.find((s) => s.name === asked)
    const selected = asked === 'channels' ? 'channels' : (asksSection?.name ?? 'node')
    const section = selected === asksSection?.name ? asksSection : undefined
    const item = (id: string, title: string) => (
        <button
            key={id}
            type='button'
            className={id === selected ? 'active' : ''}
            onClick={() => {
                window.location.hash = `#/mesh/settings/${id}`
                setOpen(true)
            }}
        >
            <span className='title'>{title}</span>
        </button>
    )

    return (
        <div className={`card pad0 fill-card chat settings${open ? ' thread-open' : ''}`}>
            <nav className='list'>
                {item('node', 'This node')}
                {item('channels', 'Channels')}
                <div className='list-label'>
                    <span>Settings</span>
                </div>
                {data.sections.filter((s) => s.group === 'device').map((s) => item(s.name, SECTION_TITLES[s.name] ?? label(s.name)))}
                <div className='list-label'>
                    <span>Modules</span>
                </div>
                {data.sections.filter((s) => s.group === 'module').map((s) => item(s.name, SECTION_TITLES[s.name] ?? label(s.name)))}
            </nav>
            <section className='thread settings-pane'>
                <Button
                    variant='ghost'
                    className='thread-back settings-back'
                    icon='back'
                    onClick={() => setOpen(false)}
                >
                    Sections
                </Button>
                {status && !status.connected && (
                    <Notice
                        tone='warn'
                        title='The node is not connected'
                    >
                        What is shown was read earlier. Changes cannot be saved until it is back.
                    </Notice>
                )}
                {selected === 'node' && (
                    <NodePane
                        key={data.owner.long}
                        config={data}
                        status={status}
                        onSaved={refresh}
                    />
                )}
                {selected === 'channels' && (
                    <ChannelsPane
                        config={data}
                        onSaved={refresh}
                    />
                )}
                {section && (
                    <Section
                        key={section.name}
                        section={section}
                        config={data}
                        onSaved={refresh}
                    />
                )}
            </section>
        </div>
    )
}
