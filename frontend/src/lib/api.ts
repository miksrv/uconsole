interface Battery {
    percent: number | null
    status: string
    voltage: number | null
    current: number | null
    acOnline: boolean
}

interface NetworkInterface {
    name: string
    up: boolean
    addresses: string[]
}

export interface SystemInfo {
    hostname: string
    time: number
    uptime: number
    load: number[]
    cpu: number | null
    cores: number
    temperature: number | null
    throttled: string[] | null
    memory: { total: number; available: number }
    disk: { total: number; free: number }
    battery: Battery | null
    network: {
        interfaces: NetworkInterface[]
        wifi: { ssid?: string; signal?: number } | null
        /** bytes per second over every interface, from the metrics sampler */
        rx: number | null
        tx: number | null
    }
}

export type MetricsRange = '15m' | '1h' | '6h' | '24h'
type Column = (number | null)[]

/** Columns of equal length; `t` is unix seconds, one point per `step` seconds. */
export interface Metrics {
    range: MetricsRange
    step: number
    seconds: number
    t: number[]
    cpu: Column
    memory: Column
    temperature: Column
    /** battery power, > 0 charging, < 0 discharging (older samples are unsigned) */
    watts: Column
    /** the hub's own charge count */
    battery: Column
    /** the AXP221's own percent, for comparison */
    chip: Column
    voltage: Column
    rx: Column
    tx: Column
}

export interface About {
    hostname: string
    model: string
    os: string
    kernel: string
    python: string
    cores: number
    hubStarted: number
    /** the card, and what the hub's own data takes on it, largest first */
    storage: { total: number; free: number; hub: number; items: { name: string; bytes: number }[] }
}

export interface ConsoleSessions {
    sessions: { id: string; created: number; clients: number }[]
    max: number
}

export type ServiceState = 'running' | 'stopped' | 'starting' | 'stopping' | 'partial' | 'failed'
export type ServiceAction = 'start' | 'stop' | 'restart'

interface ServiceUnit {
    name: string
    active: string
    sub: string
    enabled: string
}

/** A sensor rtl_433 heard (Sensors page): one per model + id + channel. */
/** What a sensor is (sensorsdb.KINDS on the hub) */
export type SensorKind = 'tpms' | 'weather' | 'security' | 'remote' | 'meter' | 'other'

/** Where a sensor was heard once: the GPS fix of that moment (`gps`) or its place on a recorded track (`track`) */
export interface SensorPlace {
    time: number
    lat: number
    lon: number
    /** m, of the GPS fix; null when placed on a track */
    accuracy: number | null
    rssi: number | null
    snr: number | null
    source: 'gps' | 'track' | 'saved'
}

export interface SensorDevice {
    id: number
    model: string
    ident: string | null
    channel: string | null
    protocol: number | null
    first: number
    last: number
    /** transmissions heard (repeats within a second count once) */
    count: number
    /** MHz, as measured */
    freq: number | null
    rssi: number | null
    snr: number | null
    /** the user's own label */
    name: string | null
    /** the numeric values of its last transmission (temperature_C, humidity, battery_ok...) */
    values: Record<string, number>
    /** its last transmission as rtl_433 decoded it */
    event: Record<string, unknown>
    kind: SensorKind
    /** how many of its transmissions have a place */
    places: number | null
}

export interface SensorsPage {
    rows: SensorDevice[]
    /** sensors that match */
    total: number
    /** sensors of each kind with the range and search, whatever kinds are picked */
    kinds: Record<SensorKind, number>
}

export interface SensorDetail extends SensorDevice {
    /** where it was heard strongest (the best guess of where it is), null before any place */
    place: SensorPlace | null
    /** one row a minute at most, thinned for long ranges; `step` seconds between rows */
    readings: { t: number[]; series: Record<string, Array<number | null>>; step: number }
}

export interface SensorsStatus {
    now: number
    /** the daemon writes its status (it runs and listens) */
    live: boolean
    status: {
        since: number
        frequencies: number[]
        hop: number
        /** Hz listened to now */
        freq: number
        tuned: number
        packets: number
        last: number | null
        heartbeat: number
        error: string | null
        stopped?: number
    } | null
    devices: number
    /** heard in the last 10 minutes */
    recent: number
    hour: number
    /** sensors heard since this run started */
    session: number
    latest: { id: number; model: string; name: string | null; last: number } | null
}

export interface SensorPacket {
    id: number
    time: number
    device: number | null
    freq: number | null
    rssi: number | null
    snr: number | null
    name: string | null
    event: Record<string, unknown>
    kind: SensorKind
}

export interface SensorsSettings {
    /** Hz: one, or several taken in turn */
    frequencies: number[]
    /** seconds on each frequency */
    hop: number
    keepDays: number
}

export interface SensorsSettingsState {
    settings: SensorsSettings
    presets: number[]
    minFreq: number
    maxFreq: number
    restarted?: boolean
}

// Sondes ------------------------------------------------------------------------------------------

/** A launch site of the reference list (hub/data/sonde_sites.json), seen from a point */
export interface SondeSite {
    id: string
    name: string
    lat: number
    lon: number
    alt: number | null
    /** model keys (RS41, DFM...) */
    models: string[]
    /** Hz */
    frequencies: number[]
    /** launch hours, UTC */
    hours: number[]
    /** m: where its sondes burst, on average */
    burst: number | null
    ascent: number | null
    descent: number | null
    /** m and degrees from the point asked for */
    dist?: number
    bearing?: number
}

export interface SondePlace {
    lat: number
    lon: number
    alt: number
}

/** Where a sonde comes down, computed by the hub from the flight's own frames */
export interface SondeForecast {
    lat: number
    lon: number
    alt: number
    /** unix seconds of the landing */
    time: number
    /** the frame it was computed from */
    from: number
    falling: boolean
    /** m: where it burst, or where it is expected to */
    burst: number
    /** m/s at sea level */
    rate: number
}

export type SondePhase = 'ascent' | 'descent' | 'lost'

/** One sonde heard = one flight (Sondes page) */
export interface SondeFlight {
    id: number
    serial: string
    type: string
    subtype: string | null
    /** the name to show: the subtype (RS41-SG) or the model */
    model: string
    /** Hz */
    freq: number | null
    first: number
    last: number
    frames: number
    maxAlt: number | null
    maxAltTime: number | null
    firstPlace: SondePlace | null
    lastPlace: SondePlace | null
    phase: SondePhase
    /** where it was launched, when it was first heard near a launch site */
    site: SondeSite | null
}

export interface SondeSeen {
    dist: number
    bearing: number
    elevation: number
    snr: number | null
    level: number | null
}

export interface SondeFlightDetail extends SondeFlight {
    forecast: SondeForecast | null
    /** the frames as columns, thinned for long flights */
    series: Record<
        | 'time'
        | 'lat'
        | 'lon'
        | 'alt'
        | 'temp'
        | 'humidity'
        | 'pressure'
        | 'vel_h'
        | 'heading'
        | 'vel_v'
        | 'snr'
        | 'level'
        | 'dist'
        | 'bearing'
        | 'elevation'
        | 'batt'
        | 'sats',
        Array<number | null>
    >
    /** where the last frame was seen from the station */
    seen: SondeSeen | null
    farthest: { dist: number; alt: number; elevation: number; time: number } | null
    /** where it burst, for a sonde heard rising and then falling. `heard`: false = the top itself was not
     *  heard, the height is worked out from the climb before the pause and the fall after it */
    burst: { alt: number; time: number; heard: boolean } | null
    /** the raw signal kept while it was heard */
    samples: SondeSamples[]
}

/** A file of raw signal kept by Sondes ("Keep the raw signal"): the 48 kHz channel around one frequency */
export interface SondeSamples {
    name: string
    /** unix seconds: the first and the last sample written */
    start: number
    end: number
    /** Hz */
    freq: number
    rate: number
    size: number
    /** of signal in it: only the moments with a signal are kept */
    seconds: number
    /** Sondes is writing to it now */
    writing: boolean
    /** the flights heard meanwhile (the list of every file) */
    flights?: { id: number; serial: string }[]
}

/** A sonde heard in the last minutes, for the maps */
export interface SondeInAir extends SondeFlight {
    lat: number
    lon: number
    alt: number
    velH: number | null
    heading: number | null
    velV: number | null
    temp: number | null
    humidity: number | null
    /** [lon, lat, alt] */
    path: [number, number, number][]
    forecast: SondeForecast | null
}

/** An old flight on the section's map: what the list tells of it, and its path thinned */
export interface SondePath extends Omit<SondeFlight, 'phase'> {
    /** [lon, lat, alt] */
    path: [number, number, number][]
}

export interface SondesStatus {
    now: number
    live: boolean
    status: {
        since: number
        frequencies: number[]
        scan: boolean
        gain: number
        /** search: looking through the band; listen: on a frequency; track: frames decode */
        mode: 'start' | 'search' | 'listen' | 'track' | 'stopped'
        /** Hz listened to now */
        freq: number | null
        frames: number
        last: number | null
        sonde: {
            serial: string
            type: string | null
            freq: number
            lat: number
            lon: number
            alt: number
            vel_v: number | null
            frame: number
            temp?: number | null
            humidity?: number | null
        } | null
        level: number | null
        noise: number | null
        /** the signals of the last look through the band */
        peaks: { freq: number; db: number; skipped: boolean }[]
        swept: number | null
        detected: { model: string; freq: number; time: number; decoder: boolean } | null
        heartbeat: number
        error: string | null
        stopped?: number
    } | null
    flights: number
    air: number
    frames: number
    latest: SondeFlight | null
}

export interface SondeFrame {
    id: number
    sonde: number
    time: number
    frame: number
    serial: string
    model: string | null
    freq: number | null
    lat: number
    lon: number
    alt: number
    vel_h: number | null
    heading: number | null
    vel_v: number | null
    temp: number | null
    humidity: number | null
    pressure: number | null
    batt: number | null
    sats: number | null
    level: number | null
    snr: number | null
    dist: number | null
    bearing: number | null
    elevation: number | null
    sondeTime: string | null
}

export interface SondesSettings {
    /** Hz: none to eight */
    frequencies: number[]
    /** look through the whole band for sondes on other frequencies */
    scan: boolean
    gain: number
    keepSamples: boolean
}

export interface SondesSettingsState {
    settings: SondesSettings
    minFreq: number
    maxFreq: number
    maxFrequencies: number
    /** the launch sites around the station, the nearest first */
    sites: SondeSite[]
    /** the station's position is known */
    located: boolean
    /** launch sites in the reference list, the whole world */
    sitesTotal: number
    /** when the list was fetched from SondeHub, unix seconds */
    sitesUpdated: number | null
    restarted?: boolean
}

/** A recording of the Receiver page on the uConsole: the audio (WAV) or the raw IQ of the span (SigMF). */
export interface SdrRecording {
    name: string
    kind: 'audio' | 'iq'
    time: number
    /** Hz: listened to (audio), the centre of the span when the recording started (IQ) */
    freq: number
    /** the mode listened with; 'iq' for IQ */
    mode: string
    /** bytes, both files of an IQ recording */
    size: number
    seconds: number
    /** IQ: samples a second (the width of the span) */
    rate?: number
    /** written to in the last seconds: the recording that runs now */
    writing: boolean
}

export interface ServiceInfo {
    id: string
    name: string
    url: string | null
    uses: string[]
    /** runs again after a reboot (it was running, or Meshtastic on a new card) */
    restores: boolean
    /** false: never started at boot (the web console) */
    restore: boolean
    fallback: boolean
    /** run by something else of the hub (the radio survey of a track): not in the lists of services */
    hidden: boolean
    /** false: no row in the desktop widget (its height is fixed) */
    widget: boolean
    disabled: boolean
    blockedBy: string | null
    /** its hardware does not work (the SDR dongle is gone or receives nothing): what the Health card says */
    problem: string | null
    state: ServiceState
    units: ServiceUnit[]
}

export interface MeshMe {
    id: string
    num: number
    longName: string
    shortName: string
}

interface MeshReaction {
    emoji: string
    from: string | null
    mine: boolean
    name: string
    /** of one's own reaction: sent, delivered, failed... */
    status?: string | null
    id?: number
}

export interface MeshMessage {
    id: number
    packetId: number | null
    time: number
    direction: 'in' | 'out'
    from: string | null
    fromName: string | null
    fromShort: string | null
    to: string | null
    channel: number
    conversation: string
    text: string
    snr: number | null
    rssi: number | null
    hops: number | null
    viaMqtt: boolean
    status: string | null
    read: boolean
    replyId: number | null
    /** an incoming channel message that answers one of ours or names this node */
    mention?: boolean
    /** it answers a message of ours */
    replyToMe?: boolean
    /** in `MeshStatus.last` only: the chat is muted */
    muted?: boolean
    reactions?: MeshReaction[]
    reply?: { id: number; from: string; text: string } | null
}

export interface MeshNodeRef {
    id: string
    name: string
    short: string | null
}

/** How far a message of ours got (`/api/mesh/messages/<id>/delivery`). */
export interface MeshDelivery {
    id: number
    time: number
    status: string | null
    conversation: string
    broadcast: boolean
    /** the first repeat our radio heard; `node` when the radio named the repeater and only one node fits */
    relay: { time: number; node: MeshNodeRef | null; byte: number | null } | null
    /** a direct message's confirmation from its receiver */
    ack: { time: number; hops: number | null; snr: number | null; via: MeshNodeRef | null } | null
    /** replies and reactions to it: each proves its author got it */
    answers: { node: MeshNodeRef | null; reaction: boolean; text: string; time: number }[]
    /** the receiver, or the author of the message this one replies to */
    target:
        | (MeshNodeRef & {
              why: 'receiver' | 'replied'
              lastHeard: number | null
              hops: number | null
              snr: number | null
              directTime: number | null
              viaMqtt: boolean
              heardSince: number
              firstHeardAfter: number | null
              answered: boolean
          })
        | null
}

export interface MeshChannel {
    index: number
    /** What to show: an unnamed primary channel goes by its modem preset. */
    name: string
    rawName: string
    primary: boolean
    key: 'none' | 'default' | 'custom'
    psk: string
    uplink: boolean
    downlink: boolean
    precision: number
    url: string
}

export interface MeshStatus {
    daemon: boolean
    connected: boolean
    me: MeshMe | null
    channels: MeshChannel[]
    /** unread that asks for attention: all of a chat that is not muted, mentions only in a muted one */
    unread: number
    /** every unread message, muted chats included */
    unreadAll?: number
    last: MeshMessage | null
    /** the newest message worth a notification: not of a muted chat, unless it answers or names this node */
    attention?: MeshMessage | null
    /** what was asked of a node in the last minutes (Ask position / telemetry / node info) and how it ended */
    requests?: MeshRequest[]
}

export interface MeshRequest {
    /** the request's packet id */
    id: number
    time: number
    node: string
    name: string | null
    what: 'position' | 'telemetry' | 'nodeinfo'
    channel: number | null
    /** delivered: the node got it, no answer yet; refused: it has nothing to give on that channel; timeout: no answer in 3 min */
    status: 'pending' | 'delivered' | 'answered' | 'refused' | 'failed' | 'timeout'
    done: number | null
    /** the answer as one line (`38.5767, -121.4934, 9 m`), or the routing error */
    result: string | null
}

export interface MeshConversation {
    id: string
    title: string
    kind: 'channel' | 'dm' | 'archive'
    unread: number
    /** unread messages that answer one of ours or name this node */
    mentions: number
    firstUnread: number | null
    muted: boolean
    lastTime: number | null
    last: MeshMessage | null
}

export interface MeshNode {
    id: string
    num: number
    long_name: string | null
    short_name: string | null
    hw: string | null
    role: string | null
    first_seen: number | null
    last_heard: number | null
    direct_time: number | null
    snr: number | null
    rssi: number | null
    hops: number | null
    via_mqtt: number
    lat: number | null
    lon: number | null
    alt: number | null
    pos_time: number | null
    battery: number | null
    voltage: number | null
    channel_util: number | null
    air_util: number | null
    uptime: number | null
    temperature: number | null
    humidity: number | null
    pressure: number | null
    env_time: number | null
    has_key: number
    favorite: number
    ignored: number
    packets: number
    last_port: string | null
}

export interface MeshPosition {
    lat: number
    lon: number
    alt: number | null
    /** `node`: the node shares it on the mesh; `hub`: the hub's saved location, known only here. */
    source: 'node' | 'hub'
}

export type MeshLinkKind = 'direct' | 'relay' | 'path' | 'neighbor' | 'trace'

/** `dst` heard `src`, summed over a time window. */
export interface MeshLink {
    src: string
    dst: string
    kind: MeshLinkKind
    count: number
    snr: number | null
    snrMin: number | null
    snrMax: number | null
    rssi: number | null
    last: number
    first: number
}

export interface MeshPacket {
    id: number
    time: number
    packet_id: number | null
    direction: 'in' | 'out'
    from_id: string | null
    to_id: string | null
    port: string | null
    channel: number | null
    hops: number | null
    hop_start: number | null
    snr: number | null
    rssi: number | null
    relay: string | null
    via_mqtt: number
    size: number | null
    summary: string | null
}

export interface MeshGraph {
    hours: number
    me: string | null
    mePosition: MeshPosition | null
    /** while the node holds a position from the hub: the channel it sends it on and that channel's precision (0: on none) */
    meShare: { channel: string | null; precision: number } | null
    links: MeshLink[]
    nodes: MeshNode[]
}

interface MeshRouteHop {
    id: string
    name?: string
    snr: number | null
}

export interface MeshTraceroute {
    id: number
    time: number
    status: string
    doneTime: number | null
    route: { towards: MeshRouteHop[]; back: MeshRouteHop[] | null } | null
}

export interface MeshTelemetry {
    time: number
    kind: 'device' | 'environment' | 'power' | 'local'
    batteryLevel?: number
    voltage?: number
    channelUtilization?: number
    airUtilTx?: number
    temperature?: number
    relativeHumidity?: number
    barometricPressure?: number
}

export interface MeshNodeDetail {
    node: MeshNode
    telemetry: MeshTelemetry[]
    positions: { time: number; lat: number; lon: number; alt: number | null }[]
    links: MeshLink[]
    packets: MeshPacket[]
    traceroutes: MeshTraceroute[]
}

export interface MeshRecord {
    src: string
    dst: string
    km: number
    kind?: MeshLinkKind
    snr?: number | null
    count?: number
    hops?: number | null
}

export interface MeshStats {
    hours: number
    bucket: number
    series: { t: number; ports: Record<string, number> }[]
    ports: Record<string, number>
    hops: Record<string, number>
    talkers: { id: string; packets: number; snr: number | null; hops: number | null }[]
    relays: { id: string; packets: number; nodes: number }[]
    totals: { packets: number; nodes: number; mqtt: number; direct: number }
    records: {
        farthestDirect: MeshRecord | null
        farthestHeard: MeshRecord | null
        longestLink: MeshRecord | null
        directNodes: number
        medianDirectKm: number | null
    }
    utilization: { t: number; channelUtilization?: number; airUtilTx?: number }[]
}

type MeshValue = string | number | boolean | (string | number)[]

/** One setting of the node, as the firmware describes it. */
export interface MeshField {
    name: string
    type: 'bool' | 'int' | 'float' | 'string' | 'enum' | 'bytes' | 'message'
    repeated: boolean
    options?: string[]
    value?: MeshValue
    fields?: MeshField[]
}

export interface MeshConfig {
    time: number
    owner: { long: string | null; short: string | null; hw: string | null; role: string; hasKey: boolean }
    firmware: string | null
    preset: string
    /** The link that carries every channel and the radio settings. */
    url: string
    sections: { name: string; group: 'device' | 'module'; fields: MeshField[] }[]
    channels: MeshChannel[]
    /** The position the node shares on the mesh, if any. */
    position: MeshPosition | null
    hubLocation: { lat: number; lon: number } | null
    /** The node follows the hub's position as it changes (the live switch). */
    livePosition: boolean
}

export type MeshNodeAction = 'traceroute' | 'position' | 'telemetry' | 'nodeinfo' | 'favorite' | 'unfavorite' | 'ignore' | 'unignore' | 'remove'

export interface StationLocation {
    lat: number
    lon: number
    alt: number | null
    source: 'gps' | 'manual'
    time: number
    accuracy?: number | null
    mode?: string
    satellites?: { visible: number; used: number } | null
    samples?: number
}

export interface DisplayState {
    on: boolean
    brightness: number
    max: number
    /** minutes without a key or the trackball after which the screen goes off; 0 = never */
    idleMinutes: number
    /** minutes without input after which the desktop asks for the password; 0 = never */
    lockMinutes: number
}

/** The speaker: the default PipeWire output of the desktop user, 0..1 */
export interface AudioState {
    volume: number
    muted: boolean
}

/** The printer of Settings (hub/printer.py). Nothing of printing shows or runs until one is added and turned on. */
export interface PrinterState {
    added: boolean
    on: boolean
    name: string | null
    model: string | null
    /** the last contact with the printer; the battery is an estimate from its voltage */
    last: { time: number; ok: boolean; percent: number | null; low: boolean; error?: string } | null
}

/** A Bluetooth device found by the search for a printer; `printer`: it looks like one */
export interface PrinterFound {
    address: string
    name: string
    signal: number | null
    paired: boolean
    printer: boolean
}

/** The teletype: which events print by themselves */
export interface TeletypeState {
    on: boolean
    radio: boolean
    alerts: boolean
    quakes: boolean
    /** the messages the Mesh section notifies of */
    mesh: boolean
    /** events that were not printed since the last strip */
    missed: number
    last: { time: number; ok: boolean; error?: string } | null
    perHour: number
}

/** A label of the Labels page: blocks one under another, a frame, how dark it is printed (hub/labels.py). */
export type LabelAlign = 'left' | 'center' | 'right'
export type LabelLeaf =
    | { type: 'text'; text: string; size: number | 'fit'; bold: boolean; italic: boolean; underline: boolean; invert: boolean; align: LabelAlign; font: 'sans' | 'serif' | 'mono' }
    /** every line of `text` is an item with a mark before it; `indent`: dots of white at the left */
    | { type: 'list'; text: string; style: 'disc' | 'square' | 'dash' | 'check' | 'number'; indent: number; size: number; bold: boolean; italic: boolean; underline: boolean; font: 'sans' | 'serif' | 'mono' }
    | {
          type: 'image'
          /** the picture's id on the hub */
          image: string
          mode: 'photo' | 'pattern' | 'ink'
          brightness: number
          contrast: number
          /** percent of the width of its place: the label, or its column */
          width: number
          rotate: 0 | 90 | 180 | 270
          invert: boolean
          align: LabelAlign
      }
    | {
          type: 'qr'
          /** what the code holds, made by the page from `kind` and `fields` */
          text: string
          kind: string
          fields: Record<string, string>
          caption: string
          side: 'below' | 'beside'
          /** dots a square of the code; 0: as large as fits */
          module: 0 | 3 | 4 | 5 | 6 | 8
          align: LabelAlign
      }
    /** the streets around a point, from the stored maps; `wide`: km across the label, `height` in dots */
    | { type: 'map'; lat: number; lon: number; wide: number; height: number; name: string; icon: string; mark: string }
    | { type: 'line'; style: 'solid' | 'bold' | 'double' | 'dashed' | 'dotted' }
    | { type: 'space'; height: number }

/** Two columns side by side, blocks one under another in each; `split`: the left one's share of the width, percent */
export interface LabelColumns {
    type: 'columns'
    split: 25 | 33 | 50 | 67 | 75
    valign: 'top' | 'middle' | 'bottom'
    left: LabelLeaf[]
    right: LabelLeaf[]
}

export type LabelBlock = LabelLeaf | LabelColumns

/** Where a block came out on the paper, in dots; a text also tells the size and the line step it was set in. */
export interface LabelPlace {
    x: number
    y: number
    w: number
    h: number
    size?: number
    step?: number
    pad?: number
}

export interface Label {
    /** set once the label is saved on the hub */
    id?: string
    name: string
    frame: 'none' | 'thin' | 'bold' | 'double' | 'round' | 'dashed'
    density: 'light' | 'medium' | 'dark'
    blocks: LabelBlock[]
    updated?: number
}

export interface LabelSummary {
    id: string
    name: string
    updated: number
    blocks: number
}

/** What a print answers: the battery of the printer, when it told it */
export interface PrintResult {
    percent: number | null
    low: boolean
}

export interface PowerState {
    battery: {
        /** the hub's own charge count */
        percent: number | null
        /** what the AXP221 says (stays at 100 for hours) */
        chipPercent: number | null
        status: string
        acOnline: boolean
        voltage: number
        /** amps, > 0 charging, < 0 discharging */
        current: number
        watts: number
        wattsAverage: number
        energyWh: number | null
        capacityWh: number | null
        hoursLeft: number | null
        hoursToFull: number | null
        warning: boolean
        warnPercent: number
        shutdownPercent: number
        warnVolts: number
        shutdownVolts: number
        shuttingDown: boolean
    } | null
    saver: { on: boolean; governor: string; bluetooth: boolean | null; screen: boolean; screenOffAfter: number; lockAfter: number }
}

export interface HotspotState {
    available: boolean
    on: boolean
    ssid: string | null
    password: string | null
    address: string | null
    clients: number
}

export interface LlmModel {
    name: string
    size: number | null
    parameters: string | null
}

export interface ChatTurn {
    role: 'user' | 'assistant'
    content: string
}

export interface Alert {
    id: number
    received: number
    header: string
    event: string
    name: string
    level: 'warning' | 'watch' | 'statement' | 'test'
    originator: string
    areas: { code: string; label: string }[]
    issued: number | null
    expires: number | null
    sender: string
    frequency: number
    read: boolean
    active: boolean
}

export interface AlertsStatus {
    watching: boolean
    frequency: number
    scan: { time: number; channels: { frequency: number; snr: number | null }[] } | null
    /** not read yet, tests left out */
    unread: number
    /** weekly / monthly tests not read yet */
    unreadTests: number
    /** everything not read yet, tests too, newest first (at most 10): a notification each */
    fresh: Alert[]
    active: Alert[]
    lastHeader: { time: number; raw: string } | null
    /** the newest weekly or monthly test: proof that the chain works */
    lastTest: { name: string; time: number } | null
    startedAt: number | null
    /** how the station is heard now, from the audio (null while not listening) */
    reception: { state: 'none' | 'weak' | 'clear'; quality: number; rms: number } | null
    /** pages that play the broadcast */
    listeners: number
    total: number
}

export type JournalSource = 'mesh' | 'noaa' | 'adsb' | 'sondes' | 'hazards' | 'power' | 'gps' | 'track' | 'services' | 'system'

/** Hazards from the internet (hub/hazards.py): weather alerts, earthquakes, wildfires of the state. */
export type HazardLevel = 'alert' | 'warning' | 'notice'
export type HazardKind = 'alert' | 'radio' | 'quake' | 'fire'
export type HazardSource = 'nws' | 'quakes' | 'fires'

export interface HazardSettings {
    /** ask the internet at all */
    online: boolean
    /** an earthquake this strong, this close, is told as near */
    quakeMagnitude: number
    quakeKm: number
    /** a wildfire this close is told as near */
    fireKm: number
}

/** Something near the device right now: a line of the Overview banner. */
export interface HazardNear {
    /** `a-…` weather alert, `r-…` heard on the weather radio, `q-…` earthquake, `f-…` wildfire */
    id: string
    kind: HazardKind
    level: HazardLevel
    title: string
    text: string
    time: number | null
    until: number | null
    /** a weather alert: when it was first told, so the same one coming again later is another */
    since?: number
    link: string
}

/** Something told a moment ago: a notification and its sound, once. */
interface HazardNews {
    id: string
    time: number
    kind: HazardKind
    level: HazardLevel
    near: boolean
    title: string
    text: string
    link: string
    sound: 'siren' | 'notice' | null
}

export interface HazardStatus {
    settings: HazardSettings
    /** why nothing is asked right now, null while it asks */
    reason: 'starting' | 'off' | 'offline' | 'no-position' | 'outside' | 'counties' | null
    state: string | null
    /** the county shapes are on the device (radio alerts can be drawn) */
    counties: boolean
    sources: Record<HazardSource, { time: number | null; count: number; error: string | null }>
    near: HazardNear[]
    news: HazardNews[]
    now: number
}

export interface HazardMap {
    alerts: GeoJSON.FeatureCollection
    quakes: GeoJSON.FeatureCollection
    fires: GeoJSON.FeatureCollection
    perimeters: GeoJSON.FeatureCollection
    times: Record<HazardSource, number | null>
    counties: boolean
}

/** A weather alert with its texts (the map popup). */
export interface HazardAlert {
    id: string
    event: string
    severity: string
    urgency: string
    headline: string
    description: string
    instruction: string
    areas: string
    sender: string | null
    sent: number | null
    onset: number | null
    until: number | null
}
type JournalLevel = 'info' | 'notice' | 'warning' | 'alert'

/** One line of the event journal (hub/journal.py). */
export interface JournalEvent {
    id: number
    time: number
    source: JournalSource
    level: JournalLevel
    title: string
    text: string | null
    /** a hash link to where it happened (`#/mesh/chats/ch:0`) */
    link: string | null
}

/** A notification the hub gives the desktop (hub/journal.py `news`), with the sound it makes there. */
interface JournalNewsEvent {
    id: number
    time: number
    source: JournalSource | 'test'
    level: JournalLevel
    title: string
    text: string | null
    link: string | null
    sound: 'message' | 'mention' | 'notice' | 'warning' | 'siren' | null
}

export interface JournalNews {
    last: number
    events: JournalNewsEvent[]
    passingLast: number
}

export interface JournalStatus {
    /** the last event shown on the Journal page */
    seen: number
    last: number
    seenAt: number | null
    /** after `seen`: the sidebar badge */
    warnings: number
    alerts: number
    /** after `seen`, per source */
    new: Partial<Record<JournalSource, number>>
}

/** gpsd's reports as the GPS page shows them (hub/gps.py `debug`). */
export interface GpsSatellite {
    PRN: number
    el?: number
    az?: number
    ss?: number
    used: boolean
    gnssid?: number
    svid?: number
}

export interface GpsLine {
    seq: number
    time: number
    kind: 'nmea' | 'json'
    text: string
}

export interface GpsDebug {
    /** the hub's clock: ages are counted against it */
    now: number
    connected: boolean
    connectedAt: number | null
    error: string | null
    device: { path?: string; driver?: string; bps?: number; activated?: string; cycle?: number } | null
    tpv: {
        mode: number
        time?: string
        lat?: number
        lon?: number
        alt?: number
        altMSL?: number
        altHAE?: number
        speed?: number
        track?: number
        climb?: number
        eph?: number
        epv?: number
        eps?: number
        ept?: number
        epx?: number
        epy?: number
        received: number
    } | null
    sky: {
        hdop?: number
        vdop?: number
        pdop?: number
        tdop?: number
        gdop?: number
        nSat?: number
        uSat?: number
        satellites?: GpsSatellite[]
        received: number
    } | null
    sentences: Record<string, { count: number; last: number }>
    lastNmea: number | null
    seq: number
    lines: GpsLine[]
    recording: boolean
}

export type HealthState = 'ok' | 'warn' | 'fail' | 'off' | 'unknown'

/** One line of the system health checklist (hub/health.py). */
export interface HealthCheck {
    id: string
    label: string
    state: HealthState
    text: string
    link: string | null
}

export interface MapRegion {
    name: string
    title?: string
    size: number
    bbox: [number, number, number, number]
    maxzoom: number
    build?: string
    downloaded?: number
    /** `missing`: a part of it is still to be fetched, the hub does it by itself when there is internet */
    roads?: 'ready' | 'missing'
}

/** The whole-world map the hub fetches from the internet while the device is online. */
export interface MapOnline {
    build: string
    maxzoom: number
}

export interface MapDownload {
    name: string
    title: string
    total: number
    done: number
    state: 'running' | 'done' | 'failed' | 'cancelled'
    error: unknown
    /** unix seconds: tells one download from the next */
    started: number
}

/** A raster map service the hub caches (hub/tiles.py). */
export interface TileSource {
    id: string
    title: string
    note?: string
    maxzoom: number
    attribution: string
    /** Areas may be stored ahead of time; otherwise it is cached while browsing only. */
    bulk: boolean
    /** Not a map but heights for the relief (`terrain`): never offered as a basemap. */
    overlay?: boolean
    custom: boolean
    tiles: number
    size: number
}

/** An area of a raster source stored ahead of time. */
export interface TileArea {
    id: number
    source: string
    title: string
    bbox: [number, number, number, number]
    minzoom: number
    maxzoom: number
    tiles: number
    complete: boolean
    time: number
}

export interface TileDownload {
    source: string
    title: string
    total: number
    done: number
    failed: number
    state: 'running' | 'done' | 'failed' | 'cancelled'
    error: unknown
    /** unix seconds: tells one download from the next */
    started: number
}

export interface TileAreaRequest {
    source: string
    bbox: number[]
    maxzoom: number
    minzoom?: number
    title?: string
    /** the heights of the same area too (relief over the map) */
    terrain?: boolean
}

export type PlaceKind = 'point' | 'route' | 'area'

export interface PlaceProps {
    id: number
    kind: PlaceKind
    name: string
    note: string
    color: string
    /** of a point: a name of map/placeIcons.tsx, empty for none */
    icon: string
    /** of a point: null while it is not known, empty when there is none */
    address: string | null
    /** what the hub computed for a route; null for a drawn one */
    route: { profile: RouteProfile; time_s: number; ascend_m: number; from?: [number, number]; to?: [number, number] } | null
    created: number
    updated: number
}

/** A point, route or area the user put on the map: a GeoJSON feature. */
export interface Place {
    type: 'Feature'
    id: number
    geometry:
        { type: 'Point'; coordinates: number[] } | { type: 'LineString'; coordinates: number[][] } | { type: 'Polygon'; coordinates: number[][][] }
    properties: PlaceProps
}

export interface PlaceCollection {
    type: 'FeatureCollection'
    features: Place[]
}

/** An address or a name of the map (hub/search.py). */
export interface FoundPlace {
    kind: 'house' | 'street' | 'city' | 'place' | 'water'
    /** what kind of place: supermarket, peak, station */
    sub: string
    name: string
    /** its city; from the internet also the state or the country */
    detail: string
    lon: number
    lat: number
    /** west, south, east, north of a street or a city */
    box: [number, number, number, number] | null
    /** the map does not have the house: about where it stands */
    approx: boolean
}

export type RouteProfile = 'foot' | 'bike' | 'car'

/** A route the hub computed (hub/routing.py), as the history lists it: without its line. */
export interface RouteSummary {
    id: number
    profile: RouteProfile
    from: [number, number]
    to: [number, number]
    label: string
    created: number
    length_m: number
    time_s: number
    /** null: a line drawn by hand or from a file, nobody computed it */
    ascend_m: number | null
    /** the same route among the places */
    place?: number
    /** a part of the line is outside every stored area */
    outside: boolean
}

export interface HubRoute extends RouteSummary {
    coords: [number, number][]
}

export interface RouteJob {
    state: 'running' | 'failed' | 'cancelled' | 'done'
    stage: 'roads' | 'computing'
    /** unix seconds: tells one job from the next */
    started: number
    /** seconds */
    elapsed: number
    code?: 'not_stored' | 'no_route' | 'timeout' | 'download' | 'failed' | null
    error?: string | null
    profile: RouteProfile
    from: [number, number]
    to: [number, number]
    label: string
}

export interface RouteState {
    active: HubRoute | null
    job: RouteJob | null
    history: RouteSummary[]
}

export interface RouteRequest {
    to: [number, number]
    label: string
    profile: RouteProfile
    /** none: the live GPS position; without a fix the hub answers 409 `no_fix` */
    from?: [number, number]
}

export interface ImportResult {
    point: number
    route: number
    area: number
    skipped: number
    tracks: number
}

export interface Track {
    id: number
    name: string
    started: number
    ended: number | null
    points: number
    distance: number
}

interface GpsFix {
    lat: number
    lon: number
    alt: number | null
    speed: number | null
    track: number | null
    accuracy: number | null
    mode: number
    received: number
}

/** The track being recorded, with what the GPS does for it (a recording that gets no fixes is visible). */
export interface CurrentTrack extends Track {
    gps: { connected: boolean; mode: number; error: string | null; fix_age: number | null; accuracy: number | null; skipped: number }
    layers: TrackLayers
}

/** A piece of spectrum the radio survey measures. */
export interface SurveyTarget {
    name: string
    from: number
    to: number
}

/** Something heard along a track, placed on it by time (lon / lat null: no fix near that moment). */
interface Placed {
    time: number
    lon: number | null
    lat: number | null
}

export interface HeardTransmission extends Placed {
    device: number
    model: string
    ident: string | null
    channel: string | null
    name: string | null
    /** rtl_433's `type`: TPMS, ... */
    type: string | null
    /** the hub's type of the sensor (sensorsdb.kind) */
    kind: SensorKind
    rssi: number | null
    snr: number | null
    values: Record<string, number>
    heardBefore: number
}

/** What a Bluetooth device says about itself (hub/btinfo.py `describe`); empty when it said nothing. */
export interface BtDescription {
    maker?: string
    /** the kind of device: 'Find My beacon', 'AirPods or Beats', 'phone'... */
    what?: string
    /** paired with the uConsole */
    own?: boolean
    /** a random address: the same device comes back under another one */
    changing?: boolean
}

/** One scan: Bluetooth items are [address, name, dBm, BtDescription], Wi-Fi items [BSSID, SSID, channel, signal 0..100, security]. */
export interface HeardScan extends Placed {
    n: number
    items: Array<Array<string | number | null | BtDescription>>
}

/** A Bluetooth device kept off a track's map (hub/companions.py): the user's own, or one that moved with the user. */
export interface BtCompanion extends BtDescription {
    address: string
    name: string | null
    why: 'mine' | 'paired' | 'moving'
    /** how far, how long and in how many scans it came along (moving ones) */
    meters?: number
    seconds?: number
    scans?: number
}

export interface TrackHeard {
    track: number
    sensors: HeardTransmission[]
    /** without the devices in `companions` */
    bluetooth: HeardScan[]
    companions: BtCompanion[]
    wifi: HeardScan[]
}

/** My Bluetooth devices: kept off the maps (hub/companions.py). */
export interface BtMine {
    /** paired with the uConsole (from BlueZ), then the ones the user added */
    devices: Array<BtDescription & { address: string; name: string | null; paired?: boolean; added?: number }>
    /** fixed addresses that moved with the user on several tracks */
    suggested: Array<BtDescription & { address: string; name: string | null; tracks: number; last: number }>
    lastTrack: { id: number; moving: number } | null
    rule: { meters: number; scans: number; share: number; tracks: number }
}

/** `tpms`: tire sensors, apart from the rest of the sensors (they ride around town) */
export type HeatKind = 'wifi' | 'bluetooth' | 'sensor' | 'tpms'

/** A Wi-Fi network, Bluetooth device or sensor heard somewhere, at the place where it was strongest (hub/heard.py). */
export interface HeardThing {
    id: number
    kind: HeatKind
    /** BSSID, Bluetooth address, or the sensor's id on the Sensors page */
    key: string
    name: string | null
    /** Wi-Fi: channel, security; Bluetooth: BtDescription; sensor: model, ident, channel, type */
    info: { channel?: number | string | null; security?: string; model?: string; ident?: string | null; type?: SensorKind } & BtDescription
    first: number
    last: number
    /** scans or transmissions it was in */
    seen: number
    /** the strongest signal: Wi-Fi 0..100, Bluetooth dBm, sensors dB */
    best: number | null
    lat: number
    lon: number
}

/** The heat map of a map view. */
export interface HeardHeat {
    /** zoom level of the cells */
    level: number
    /** [lon, lat, different things heard in that cell] */
    cells: Array<[number, number, number]>
    max: number
    /** different things in the view, of the kinds asked for */
    inView: Partial<Record<HeatKind, number>>
    /** all of them, everywhere */
    total: Record<HeatKind, number>
    /** null until the map is close enough */
    things: HeardThing[] | null
    /** there are more things in the view than were sent */
    more: boolean
    /** scans the hub has not counted yet: ask again */
    pending: number
}

/** What a track records besides the position. */
export interface TrackSettings {
    wifi: boolean
    bluetooth: boolean
    radio: 'off' | 'sensors' | 'survey'
    targets: SurveyTarget[]
    gain: number
}

export interface TrackSettingsState {
    settings: TrackSettings
    /** What can be measured, with the time one pass over it takes. */
    presets: (SurveyTarget & { note: string; seconds: number })[]
    stepSeconds: number
    spanHz: number
    writeSeconds: number
    minHz: number
    maxHz: number
    maxWidthHz: number
    maxTargets: number
    recording: boolean
    intervals: { gps: number; wifi: number; bluetooth: number }
    notes?: string[]
}

/** One scan kind of the track being recorded: how many were stored, and what the last one saw. */
interface TrackScan {
    samples: number
    count?: number
    error?: string
    /** No scans now, for a good reason ("paused while the hotspot is on"). */
    paused?: string
}

export interface TrackLayers {
    gps?: TrackScan
    wifi?: TrackScan
    bluetooth?: TrackScan
    radio?: { mode: 'sensors' | 'survey'; running?: boolean; error?: string | null; samples?: number; round?: number | null; targets?: string[] }
}

/** What the GPS does: asleep until asked; searching for a request; following for a map; recording a track. */
export interface GpsStatus {
    state: 'asleep' | 'searching' | 'following' | 'held' | 'live' | 'recording'
    /** the services that keep the GPS awake while they run (Sensors) */
    heldBy: string[]
    /** the live position: on until turned off; `failed` = when it gave up for want of a first fix */
    live: { on: boolean; since: number | null; gotFix: boolean; failed: number | null }
    recording: boolean
    connected: boolean
    mode: string
    fix: GpsFix | null
    searching: { since: number; until: number; reason: string } | null
    lastRequest: { time: number; done: number; reason: string; result: 'fix' | 'timeout'; error: string | null } | null
    error: string | null
}

export interface LocationState {
    /** the last known position (the position bus): from the GPS or entered by hand */
    saved: StationLocation | null
    gps: GpsStatus
    consumers: string[]
}

export interface MapLive {
    gps: { connected: boolean; mode: number; fix: GpsFix | null; error: string | null; recording: Track | null }
    station: StationLocation | null
    nodes: {
        id: string
        long_name: string | null
        short_name: string | null
        lat: number
        lon: number
        alt: number | null
        last_heard: number | null
        hops: number | null
        snr: number | null
        via_mqtt: number
        role: string | null
        temperature: number | null
        humidity: number | null
        pressure: number | null
        env_time: number | null
    }[]
    aircraft: {
        hex: string
        flight: string
        reg: string | null
        type: string | null
        lat: number
        lon: number
        alt: number | null
        ground: boolean
        track: number | null
        speed?: number | null
        /** when the position was heard, seconds of the uConsole's clock */
        posAt?: number | null
        category?: string | null
        emergency?: string | null
    }[]
    /** the sondes heard in the last minutes (Sondes) */
    sondes: {
        id: number
        serial: string
        model: string
        lat: number
        lon: number
        alt: number
        velV: number | null
        phase: SondePhase
        last: number
    }[]
}

// ADS-B -------------------------------------------------------------------------------------------

export interface AdsbCountry {
    name: string
    code: string
}

interface AdsbReceiver {
    gain: number | null
    signal: number | null
    noise: number | null
    peak: number | null
    strong: number | null
    rate: number
    withPos: number | null
    withoutPos: number | null
    maxDistance: number | null
}

interface AdsbEmergency {
    hex: string
    flight: string | null
    reg: string | null
    squawk: string | null
    emergency: string
    lat: number | null
    lon: number | null
    alt: number | null
}

export interface AdsbStatus {
    daemon: boolean
    feed: boolean
    rate: number
    heartbeat: number
    readsb: boolean
    aircraft: number
    positions: number
    receiver: AdsbReceiver | null
    emergencies: AdsbEmergency[]
    station: boolean
}

/** One aircraft in the air now, from readsb with what the offline database knows. Altitudes in feet, speeds in knots. */
export interface AdsbAircraft {
    hex: string
    flight: string | null
    reg: string | null
    type: string | null
    desc: string | null
    owner: string | null
    military: boolean
    interesting: boolean
    category: string | null
    source: string | null
    alt: number | null
    ground: boolean
    altGeom: number | null
    gs: number | null
    ias: number | null
    tas: number | null
    mach: number | null
    track: number | null
    heading: number | null
    vrate: number | null
    squawk: string | null
    emergency: string | null
    navAlt: number | null
    navHeading: number | null
    navQnh: number | null
    wind: [number, number] | null
    oat: number | null
    version: number | null
    seen: number
    seenPos: number | null
    /** when the position was heard, seconds of the uConsole's clock */
    posAt: number | null
    rssi: number | null
    messages: number
    country: AdsbCountry | null
    lat: number | null
    lon: number | null
    /** km from the saved location, and the bearing to it */
    dist: number | null
    dir: number | null
    sighting?: number
    /** origin and destination codes, when the route was looked up before */
    route?: [string, string]
}

/** [lon, lat, alt (ft) | null, ground 0 | 1] */
type AdsbTrailPoint = [number, number, number | null, number]

export interface AdsbLive {
    now: number
    station: { lat: number; lon: number } | null
    aircraft: AdsbAircraft[]
    trails: Record<string, AdsbTrailPoint[]>
    rate: number
    daemon: boolean
    /** online lookups (photos, routes) are allowed */
    online: boolean
}

interface AdsbInfo {
    reg: string | null
    type: string | null
    desc: string | null
    owner: string | null
    year: string | null
    military: boolean
    interesting: boolean
    pia: boolean
    ladd: boolean
}

/** An aircraft heard at some time (the history). */
export interface AdsbHeard {
    hex: string
    first_seen: number
    last_seen: number
    callsign: string | null
    squawk: string | null
    category: string | null
    source: string | null
    sightings: number
    messages: number
    positions: number
    max_alt: number | null
    min_dist: number | null
    max_dist: number | null
    max_rssi: number | null
    last_lat: number | null
    last_lon: number | null
    last_alt: number | null
    reg: string | null
    type: string | null
    desc: string | null
    owner: string | null
    military: boolean
    country: AdsbCountry | null
}

/** One pass of an aircraft over the station. */
export interface AdsbSighting {
    id: number
    hex: string
    start: number
    end: number
    callsign: string | null
    squawk: string | null
    emergency: string | null
    messages: number
    positions: number
    min_alt: number | null
    max_alt: number | null
    min_dist: number | null
    max_dist: number | null
    max_gs: number | null
    max_rssi: number | null
    last_lat: number | null
    last_lon: number | null
}

export interface AdsbAircraftDetail {
    hex: string
    aircraft: Omit<AdsbHeard, 'reg' | 'type' | 'desc' | 'owner' | 'military' | 'country'> | null
    info: AdsbInfo | null
    country: AdsbCountry | null
    sightings: AdsbSighting[]
    callsigns: string[]
    online: boolean
}

export interface AdsbTrackPoint {
    time: number
    lat: number
    lon: number
    alt: number | null
    ground: number
    gs: number | null
    track: number | null
}

export interface AdsbPhoto {
    src: string
    link: string | null
    photographer: string | null
    /** the site it comes from */
    source: string
}

export interface AdsbOnlineInfo {
    type: string | null
    icaoType: string | null
    manufacturer: string | null
    registration: string | null
    owner: string | null
    ownerCountry: string | null
    operatorFlag: string | null
    /** on airport-data.com: shown when planespotters.net has none */
    photo?: { src: string; link: string } | null
}

interface AdsbAirportRef {
    icao: string | null
    iata: string | null
    name: string | null
    city: string | null
    country: string | null
    lat: number | null
    lon: number | null
}

export interface AdsbRoute {
    callsign: string | null
    airline: string | null
    airlineIcao: string | null
    origin: AdsbAirportRef | null
    midpoint: AdsbAirportRef | null
    destination: AdsbAirportRef | null
}

export interface AdsbPacket {
    id: number
    time: number
    hex: string | null
    df: number
    kind: string
    text: string
    rssi: number | null
    raw: string
    callsign: string | null
    reg: string | null
}

export interface AdsbStatsRow {
    id?: number
    hex: string
    callsign: string | null
    start?: number
    end?: number
    max_dist?: number | null
    max_alt?: number | null
    sightings?: number
    last?: number
    squawk?: string | null
    emergency?: string | null
    reg: string | null
    type: string | null
    desc: string | null
    owner: string | null
    military: boolean
    country: AdsbCountry | null
}

export interface AdsbStats {
    hours: number
    series: { hour: number; messages: number; aircraft: number; positions: number; max_dist: number | null }[]
    totals: { sightings: number; aircraft: number; messages: number | null; positions: number | null; max_dist: number | null }
    allTime: { aircraft: number; since: number | null; max_dist: number | null }
    farthest: AdsbStatsRow[]
    highest: AdsbStatsRow[]
    frequent: AdsbStatsRow[]
    emergencies: AdsbStatsRow[]
    types: { type: string; count: number; desc: string | null }[]
    operators: { owner: string; count: number }[]
    military: number
    known: number
}

interface AdsbCoveragePoint {
    sector: number
    band: number
    dist: number
    lat: number
    lon: number
    alt: number | null
    hex: string | null
    time: number | null
}

export interface AdsbCoverage {
    bands: { band: number; label: string; points: AdsbCoveragePoint[] }[]
}

export interface AdsbAirport {
    ident: string
    type: string
    name: string
    lat: number
    lon: number
    elev: number | null
    iata: string | null
    icao: string | null
    city: string | null
    country: string | null
    scheduled: number
}

export interface AdsbRunway {
    airport: string
    le_lat: number
    le_lon: number
    he_lat: number
    he_lon: number
    le_ident: string | null
    he_ident: string | null
    length: number | null
    surface: string | null
}

export interface AdsbAirportDetail extends AdsbAirport {
    region: string | null
    gps: string | null
    wiki: string | null
    home: string | null
    frequencies: { type: string; description: string | null; mhz: number | null }[]
    runways: {
        le_ident: string | null
        he_ident: string | null
        length: number | null
        width: number | null
        surface: string | null
        lighted: number | null
        closed: number | null
    }[]
}

export interface AdsbSettings {
    gain: 'auto' | number
    ppm: number
    keepDays: number
    online: boolean
}

interface AdsbDataSet {
    title: string
    note: string
    installed: boolean
    size: number
    rows: number | null
    updated: number | null
}

interface AdsbDownload {
    name: string
    phase: 'download' | 'import' | 'done' | 'failed' | 'cancelled'
    bytes: number
    error: string | null
    done: boolean
    rows?: number
}

export interface AdsbSettingsState {
    settings: AdsbSettings
    gains: number[]
    data: Record<'aircraft' | 'airports', AdsbDataSet>
    download: AdsbDownload | null
    packetsHours: number
    restarted?: boolean
}

const queryOf = (options: Record<string, string | number | boolean | undefined | null>): string =>
    Object.entries(options)
        .filter(([, value]) => value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
        .join('&')

export class UnauthorizedError extends Error {}

/** Throws for an answer that is not a success: `UnauthorizedError` for a lost session, else the hub's own words. */
async function check(response: Response, session = true): Promise<void> {
    if (response.status === 401 && session) {
        throw new UnauthorizedError('Not logged in')
    }
    if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(body.detail ?? `${response.status} ${response.statusText}`)
    }
}

/** How long a read may take. Writes have no limit: a mesh command waits up to 90 s for the node. */
const GET_TIMEOUT = 15000

/**
 * `fetch` that gives up on a read after `GET_TIMEOUT`: off Wi-Fi a request would otherwise hang until the
 * browser's own TCP timeout, and the polls (which wait for the request before them) would stand still.
 */
async function hubFetch(path: string, init?: RequestInit): Promise<Response> {
    const read = !init?.method || init.method.toUpperCase() === 'GET'
    const limit = read && !init?.signal ? AbortSignal.timeout(GET_TIMEOUT) : undefined
    try {
        return await fetch(path, limit ? { ...init, signal: limit } : init)
    } catch (e) {
        if (limit?.aborted) {
            throw new Error('The uConsole does not answer')
        }
        throw e
    }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await hubFetch(path, {
        ...init,
        headers: { 'Content-Type': 'application/json', ...init?.headers }
    })
    // a wrong password and the console's own sign-in answer 401 too: those are errors of the form, not a lost session
    await check(response, path !== '/api/login' && !path.startsWith('/api/console'))
    return response.json() as Promise<T>
}

const snapshots = new Map<string, { etag: string; value: unknown }>()

/**
 * A large answer that is polled (node list, graph). The hub says "304, the same" when nothing changed:
 * then the very same object is returned, so nothing is parsed again and React has nothing to redraw.
 */
async function snapshot<T>(path: string): Promise<T> {
    const have = snapshots.get(path)
    const response = await hubFetch(path, { headers: have ? { 'If-None-Match': have.etag } : undefined, cache: 'no-store' })
    if (response.status === 304 && have) {
        return have.value as T
    }
    await check(response)
    const value = (await response.json()) as T
    const etag = response.headers.get('ETag')
    if (etag) {
        if (snapshots.size > 12) {
            snapshots.clear()
        }
        snapshots.set(path, { etag, value })
    }
    return value
}

export const api = {
    me: () => request<{ ok: boolean; local: boolean; session: boolean }>('/api/me'),
    about: () => request<About>('/api/about'),
    metrics: (range: MetricsRange) => request<Metrics>(`/api/metrics?range=${range}`),
    console: {
        sessions: () => request<ConsoleSessions>('/api/console'),
        close: (id: string) => request<{ ok: boolean }>(`/api/console/${id}`, { method: 'DELETE' })
    },
    login: (password: string) => request<{ ok: boolean }>('/api/login', { method: 'POST', body: JSON.stringify({ password }) }),
    logout: () => request<{ ok: boolean }>('/api/logout', { method: 'POST' }),
    system: () => request<SystemInfo>('/api/system'),
    services: () => request<ServiceInfo[]>('/api/services'),
    control: (id: string, action: ServiceAction) =>
        request<{ stopped: string[]; services: ServiceInfo[] }>(`/api/services/${id}/${action}`, { method: 'POST' }),
    maps: {
        list: () => request<{ regions: MapRegion[]; download: MapDownload | null; online: MapOnline | null }>('/api/maps'),
        estimate: (bbox: number[], maxzoom: number) =>
            request<{ build: string; bytes: number }>('/api/maps/estimate', {
                method: 'POST',
                body: JSON.stringify({ bbox, maxzoom })
            }),
        download: (body: { name: string; title: string; bbox: number[]; maxzoom: number }) =>
            request<MapDownload>('/api/maps/download', { method: 'POST', body: JSON.stringify(body) }),
        cancel: () => request('/api/maps/download/cancel', { method: 'POST' }),
        remove: (name: string) => request(`/api/maps/${name}`, { method: 'DELETE' })
    },
    map: {
        /** `follow`: the map follows the uConsole, which keeps the GPS awake */
        live: (follow = false) => snapshot<MapLive>(`/api/map/live${follow ? '?follow=true' : ''}`)
    },
    tiles: {
        list: () => request<{ sources: TileSource[]; areas: TileArea[]; download: TileDownload | null }>('/api/tiles'),
        addSource: (body: { title: string; url: string; maxzoom: number; attribution: string }) =>
            request<{ id: string }>('/api/tiles/sources', { method: 'POST', body: JSON.stringify(body) }),
        removeSource: (id: string) => request(`/api/tiles/sources/${id}`, { method: 'DELETE' }),
        estimate: (body: TileAreaRequest) =>
            request<{ tiles: number; bytes: number; limit: number; maxzoom: number }>('/api/tiles/estimate', {
                method: 'POST',
                body: JSON.stringify(body)
            }),
        download: (body: TileAreaRequest) => request<TileDownload>('/api/tiles/download', { method: 'POST', body: JSON.stringify(body) }),
        cancel: () => request('/api/tiles/download/cancel', { method: 'POST' }),
        /** `tiles`: its tiles go too, except those another stored area still covers (the heights of an offline map) */
        removeArea: (id: number, tiles = false) => request(`/api/tiles/areas/${id}${tiles ? '?tiles=true' : ''}`, { method: 'DELETE' }),
        clear: (source: string) => request(`/api/tiles/cache/${source}`, { method: 'DELETE' })
    },
    route: {
        get: () => snapshot<RouteState>('/api/route'),
        start: (body: RouteRequest) => request<RouteJob>('/api/route', { method: 'POST', body: JSON.stringify(body) }),
        /** a route of the places becomes the active one; `profile` for a drawn one */
        follow: (place: number, profile?: RouteProfile) =>
            request<{ id: RouteSummary['id'] }>('/api/route/follow', { method: 'POST', body: JSON.stringify({ place, profile }) }),
        /** stops a running job; one that failed is put away */
        cancel: () => request('/api/route/cancel', { method: 'POST' }),
        end: () => request<{ id: RouteSummary['id'] }>('/api/route/end', { method: 'POST' }),
        open: (id: RouteSummary['id']) => request(`/api/route/${id}/open`, { method: 'POST' }),
        save: (id: RouteSummary['id']) => request<{ id: number }>(`/api/route/${id}/save`, { method: 'POST' })
    },
    places: {
        list: () => request<PlaceCollection>('/api/features'),
        create: (body: { kind: PlaceKind; name: string; geometry: Place['geometry']; note?: string; color?: string }) =>
            request<Place>('/api/features', { method: 'POST', body: JSON.stringify(body) }),
        update: (id: number, body: Partial<Pick<PlaceProps, 'name' | 'note' | 'color' | 'icon'>>) =>
            request<Place>(`/api/features/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
        remove: (id: number) => request(`/api/features/${id}`, { method: 'DELETE' }),
        /** A GPX, KML or GeoJSON file: points, routes and areas go to the map, tracks to the tracks. */
        importFile: (file: File) =>
            request<ImportResult>('/api/geo/import', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } })
    },
    search: {
        /** what the stored maps have; `more`: the internet may know better, ask `online` */
        stored: (q: string, [lon, lat]: [number, number]) =>
            request<{ results: FoundPlace[]; more: boolean }>(`/api/search?${queryOf({ q, lon: lon.toFixed(4), lat: lat.toFixed(4) })}`),
        online: (q: string, [lon, lat]: [number, number]) =>
            request<{ results: FoundPlace[] }>(`/api/search/online?${queryOf({ q, lon: lon.toFixed(4), lat: lat.toFixed(4) })}`)
    },
    heard: {
        heat: (bbox: [number, number, number, number], zoom: number, kinds: HeatKind[]) =>
            request<HeardHeat>(
                `/api/heard/heat?${queryOf({ bbox: bbox.map((v) => v.toFixed(6)).join(','), zoom: zoom.toFixed(2), kinds: kinds.join(',') })}`
            )
    },
    bluetooth: {
        mine: () => request<BtMine>('/api/bluetooth/mine'),
        change: (address: string, action: 'add' | 'remove' | 'dismiss', name?: string | null) =>
            request<BtMine>('/api/bluetooth/mine', { method: 'POST', body: JSON.stringify({ address, action, name }) })
    },
    tracks: {
        list: () => request<Track[]>('/api/tracks'),
        get: (id: number) => request<Track & { coordinates: number[][] }>(`/api/tracks/${id}`),
        heard: (id: number) => request<TrackHeard>(`/api/tracks/${id}/heard`),
        start: (name?: string) => request<Track & { notes: string[] }>('/api/tracks/start', { method: 'POST', body: JSON.stringify({ name }) }),
        settings: () => request<TrackSettingsState>('/api/tracks/settings'),
        saveSettings: (patch: Partial<TrackSettings>) =>
            request<TrackSettingsState>('/api/tracks/settings', { method: 'POST', body: JSON.stringify(patch) }),
        stop: () => request<Track | null>('/api/tracks/stop', { method: 'POST' }),
        current: () => request<CurrentTrack | null>('/api/tracks/current'),
        remove: (id: number) => request(`/api/tracks/${id}`, { method: 'DELETE' })
    },
    gps: {
        debug: (after: number) => request<GpsDebug>(`/api/gps/debug?after=${after}`)
    },
    health: () => request<{ state: 'ok' | 'warn' | 'fail'; checks: HealthCheck[] }>('/api/health'),
    journal: {
        page: (offset: number, limit: number, sources: JournalSource[], important: boolean) =>
            request<{ rows: JournalEvent[]; total: number }>(`/api/journal?${queryOf({ offset, limit, important, source: sources.join(',') })}`),
        status: () => request<JournalStatus>('/api/journal/status'),
        seen: (upTo: number) => request<JournalStatus>(`/api/journal/seen?upTo=${upTo}`, { method: 'POST' }),
        /** what the desktop widget is told (without `after`: only the cursors); never waits here */
        news: (after?: number, passing?: number) => request<JournalNews>(`/api/journal/news?${queryOf({ after, passing, wait: 0 })}`)
    },
    hazards: {
        status: () => request<HazardStatus>('/api/hazards/status'),
        map: () => snapshot<HazardMap>('/api/hazards/map'),
        alert: (id: string) => request<HazardAlert>(`/api/hazards/alert/${id}`),
        settings: (changes: Partial<HazardSettings>) =>
            request<HazardStatus>('/api/hazards/settings', { method: 'POST', body: JSON.stringify(changes) }),
        check: () => request<{ ok: boolean }>('/api/hazards/check', { method: 'POST' })
    },
    alerts: {
        list: () => request<{ status: AlertsStatus; alerts: Alert[] }>('/api/alerts'),
        status: () => request<AlertsStatus>('/api/alerts/status'),
        read: () => request<{ ok: boolean }>('/api/alerts/read', { method: 'POST' }),
        frequency: (frequency: number) => request('/api/alerts/frequency', { method: 'POST', body: JSON.stringify({ frequency }) }),
        scan: () => request('/api/alerts/scan', { method: 'POST' })
    },
    sdr: {
        recordings: () => request<SdrRecording[]>('/api/sdr/recordings'),
        removeRecording: (name: string) => request(`/api/sdr/recordings/${name}`, { method: 'DELETE' })
    },
    llm: {
        models: () => request<LlmModel[]>('/api/llm/models')
    },
    power: {
        get: () => request<PowerState>('/api/power'),
        saver: (on: boolean) => request<PowerState['saver']>('/api/power/saver', { method: 'POST', body: JSON.stringify({ on }) }),
        bluetooth: (on: boolean) => request<{ on: boolean | null }>('/api/power/bluetooth', { method: 'POST', body: JSON.stringify({ on }) }),
        action: (action: 'shutdown' | 'reboot') => request<{ ok: boolean }>(`/api/power/${action}`, { method: 'POST' })
    },
    printer: {
        get: () => request<PrinterState>('/api/printer'),
        /** a Bluetooth search, about 10 s */
        search: () => request<{ devices: PrinterFound[] }>('/api/printer/search', { method: 'POST' }),
        add: (address: string, name: string) => request<PrinterState>('/api/printer', { method: 'POST', body: JSON.stringify({ address, name }) }),
        remove: () => request<PrinterState>('/api/printer', { method: 'DELETE' }),
        on: (on: boolean) => request<PrinterState>('/api/printer/on', { method: 'POST', body: JSON.stringify({ on }) }),
        /** ask the printer for its state now */
        check: () => request<PrinterState>('/api/printer/check', { method: 'POST' }),
        teletype: () => request<TeletypeState>('/api/printer/teletype'),
        setTeletype: (patch: Partial<Pick<TeletypeState, 'on' | 'radio' | 'alerts' | 'quakes' | 'mesh'>>) =>
            request<TeletypeState>('/api/printer/teletype', { method: 'POST', body: JSON.stringify(patch) }),
        test: () => request<PrintResult>('/api/printer/test', { method: 'POST' }),
        /** The strip `what` (`cards/node/<id>`, `presets/summary?hours=24`...) as it would be printed: a PNG 384 dots wide. */
        preview: async (what: string): Promise<Blob> => {
            const [path, query] = what.split('?')
            const response = await hubFetch(`/api/printer/${path}.png${query ? `?${query}` : ''}`, { cache: 'no-store' })
            await check(response)
            return response.blob()
        },
        print: (what: string) => request<PrintResult>(`/api/printer/${what}`, { method: 'POST' })
    },
    labels: {
        list: () => request<LabelSummary[]>('/api/printer/labels'),
        get: (id: string) => request<Label>(`/api/printer/labels/${id}`),
        save: (label: Label) => request<Label>('/api/printer/labels', { method: 'POST', body: JSON.stringify(label) }),
        remove: (id: string) => request<LabelSummary[]>(`/api/printer/labels/${id}`, { method: 'DELETE' }),
        /** The label as it would be printed (a PNG 384 dots wide) and where each of its blocks came out. */
        preview: async (label: Label, signal?: AbortSignal, width?: number): Promise<{ picture: Blob; layout: Array<LabelPlace | null> }> => {
            // `width`: the blocks are drawn this many dots wide (one block, as wide as its place on the sheet)
            const response = await hubFetch(`/api/printer/labels/preview${width ? `?width=${width}` : ''}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(label),
                signal
            })
            await check(response)
            let layout: Array<LabelPlace | null> = []
            try {
                layout = JSON.parse(response.headers.get('X-Label-Layout') ?? '[]') as Array<LabelPlace | null>
            } catch {
                // no layout: the paper still shows, nothing on it can be picked
            }
            return { picture: await response.blob(), layout }
        },
        print: (label: Label, copies: number) =>
            request<PrintResult>(`/api/printer/labels/print?copies=${copies}`, { method: 'POST', body: JSON.stringify(label) }),
        /** A picture for a label, already made small by the page. Its id on the hub. */
        addImage: async (picture: Blob): Promise<string> => {
            const response = await hubFetch('/api/printer/labels/images', { method: 'POST', headers: { 'Content-Type': picture.type }, body: picture })
            await check(response)
            return ((await response.json()) as { id: string }).id
        },
        imageUrl: (id: string) => `/api/printer/labels/images/${id}`,
        /** a face of the labels (sans, sans-bold, serif...): the file the print service draws with */
        fontUrl: (name: string) => `/api/printer/labels/fonts/${name}`
    },
    hotspot: {
        get: () => request<HotspotState>('/api/hotspot'),
        set: (on: boolean) => request<HotspotState>('/api/hotspot', { method: 'POST', body: JSON.stringify({ on }) })
    },
    display: {
        get: () => request<DisplayState>('/api/display'),
        set: (body: { on?: boolean; brightness?: number; idleMinutes?: number; lockMinutes?: number }) => request<DisplayState>('/api/display', { method: 'POST', body: JSON.stringify(body) })
    },
    audio: {
        get: () => request<AudioState>('/api/audio'),
        set: (body: { volume?: number; muted?: boolean }) => request<AudioState>('/api/audio', { method: 'POST', body: JSON.stringify(body) })
    },
    location: {
        get: () => request<LocationState>('/api/location'),
        /** where am I now: answers within 90 s, `precise` false = no fix, the last known position */
        request: () => request<LocationState & { precise: boolean; position: StationLocation | null }>('/api/location/request', { method: 'POST' }),
        set: (lat: number, lon: number) =>
            request<LocationState & { applied: string[] }>('/api/location', { method: 'POST', body: JSON.stringify({ lat, lon }) }),
        /** the live position: the GPS stays awake until turned off (or gives up without a first fix in 90 s) */
        live: (on: boolean) => request<LocationState>(`/api/location/live?on=${on}`, { method: 'POST' })
    },
    adsb: {
        status: () => request<AdsbStatus>('/api/adsb/status'),
        live: (options: { trails?: 'none' | 'selected' | 'all'; minutes?: number; selected?: string }) =>
            request<AdsbLive>(`/api/adsb/live?${queryOf(options)}`),
        coverage: (days: number) => snapshot<AdsbCoverage>(`/api/adsb/coverage?days=${days}`),
        aircraft: (options: { q?: string; sort?: string; limit?: number; offset?: number; hours?: number }) =>
            snapshot<{ aircraft: AdsbHeard[]; total: number }>(`/api/adsb/aircraft?${queryOf(options)}`),
        detail: (hex: string) => snapshot<AdsbAircraftDetail>(`/api/adsb/aircraft/${encodeURIComponent(hex)}`),
        sighting: (id: number) => snapshot<{ sighting: AdsbSighting; points: AdsbTrackPoint[] }>(`/api/adsb/sightings/${id}`),
        packets: (options: { after?: number; before?: number; kind?: string; hex?: string; q?: string; limit?: number }) =>
            request<AdsbPacket[]>(`/api/adsb/packets?${queryOf(options)}`),
        stats: (hours: number) => snapshot<AdsbStats>(`/api/adsb/stats?hours=${hours}`),
        forget: () => request<{ ok: boolean }>('/api/adsb/history', { method: 'DELETE' }),
        airports: (bbox: number[], types: string[]) =>
            request<{ airports: AdsbAirport[]; runways: AdsbRunway[]; available: boolean }>(
                `/api/adsb/airports?bbox=${bbox.map((v) => v.toFixed(4)).join(',')}&types=${types.join(',')}`
            ),
        airport: (ident: string) => request<AdsbAirportDetail>(`/api/adsb/airports/${encodeURIComponent(ident)}`),
        onlineAircraft: (hex: string) =>
            request<{ info: AdsbOnlineInfo | null; offline: boolean }>(`/api/adsb/online/aircraft/${encodeURIComponent(hex)}`),
        onlineRoute: (callsign: string) =>
            request<{ route: AdsbRoute | null; offline: boolean }>(`/api/adsb/online/route/${encodeURIComponent(callsign)}`),
        settings: () => request<AdsbSettingsState>('/api/adsb/settings'),
        saveSettings: (patch: Partial<AdsbSettings>) =>
            request<AdsbSettingsState>('/api/adsb/settings', { method: 'POST', body: JSON.stringify(patch) }),
        download: (name: string) => request<AdsbSettingsState>(`/api/adsb/data/${name}`, { method: 'POST' }),
        cancelDownload: () => request<{ ok: boolean }>('/api/adsb/data/cancel', { method: 'POST' }),
        removeData: (name: string) => request<AdsbSettingsState>(`/api/adsb/data/${name}`, { method: 'DELETE' })
    },
    sensors: {
        status: () => request<SensorsStatus>('/api/sensors/status'),
        page: (options: { offset: number; limit: number; hours?: number; q?: string; kinds?: SensorKind[] }) =>
            request<SensorsPage>(
                `/api/sensors/devices-page?${queryOf({ ...options, kinds: options.kinds ? options.kinds.join(',') || 'none' : undefined })}`
            ),
        places: (id: number) => request<SensorPlace[]>(`/api/sensors/devices/${id}/places`),
        device: (id: number, hours: number) => snapshot<SensorDetail>(`/api/sensors/devices/${id}?hours=${hours}`),
        rename: (id: number, name: string) =>
            request<{ ok: boolean }>(`/api/sensors/devices/${id}`, { method: 'POST', body: JSON.stringify({ name }) }),
        forget: (id: number) => request<{ ok: boolean }>(`/api/sensors/devices/${id}`, { method: 'DELETE' }),
        log: (options: { before?: number; after?: number; device?: number; limit?: number; q?: string; kinds?: SensorKind[] }) =>
            request<SensorPacket[]>(
                `/api/sensors/log?${queryOf({ ...options, kinds: options.kinds ? options.kinds.join(',') || 'none' : undefined })}`
            ),
        settings: () => request<SensorsSettingsState>('/api/sensors/settings'),
        saveSettings: (patch: Partial<SensorsSettings>) =>
            request<SensorsSettingsState>('/api/sensors/settings', { method: 'POST', body: JSON.stringify(patch) })
    },
    sondes: {
        status: () => request<SondesStatus>('/api/sondes/status'),
        page: (options: { offset: number; limit: number; q?: string }) =>
            request<{ rows: SondeFlight[]; total: number }>(`/api/sondes/flights-page?${queryOf(options)}`),
        flight: (id: number) => snapshot<SondeFlightDetail>(`/api/sondes/flights/${id}`),
        forget: (id: number) => request<{ ok: boolean }>(`/api/sondes/flights/${id}`, { method: 'DELETE' }),
        air: () => snapshot<{ station: { lat: number; lon: number } | null; sondes: SondeInAir[] }>('/api/sondes/air'),
        paths: (limit = 30) => snapshot<SondePath[]>(`/api/sondes/paths?limit=${limit}`),
        log: (options: { before?: number; after?: number; sonde?: number; limit?: number; q?: string }) =>
            request<SondeFrame[]>(`/api/sondes/log?${queryOf(options)}`),
        samples: () => request<SondeSamples[]>('/api/sondes/samples'),
        removeSamples: (name: string) => request<{ ok: boolean }>(`/api/sondes/samples/${name}`, { method: 'DELETE' }),
        settings: () => request<SondesSettingsState>('/api/sondes/settings'),
        updateSites: () => request<SondesSettingsState>('/api/sondes/sites/update', { method: 'POST' }),
        saveSettings: (patch: Partial<SondesSettings>) =>
            request<SondesSettingsState>('/api/sondes/settings', { method: 'POST', body: JSON.stringify(patch) })
    },
    mesh: {
        status: () => request<MeshStatus>('/api/mesh/status'),
        conversations: () => request<MeshConversation[]>('/api/mesh/conversations'),
        /** The newest `limit` messages, or the `limit` before the message `before`; oldest first. */
        messages: (conversation: string, before?: number, limit = 50) =>
            request<MeshMessage[]>(`/api/mesh/messages?${queryOf({ conversation, limit, before: before || undefined })}`),
        /** The nodes that wrote in a chat, the one that wrote last first, `time`: its last message. */
        senders: (conversation: string) => request<(MeshNodeRef & { time: number })[]>(`/api/mesh/senders?${queryOf({ conversation })}`),
        /** Mark a chat read up to the message `upTo` (all of it without one). */
        read: (conversation: string, upTo?: number) =>
            request<{ ok: boolean }>(`/api/mesh/read?${queryOf({ conversation, upTo: upTo || undefined })}`, {
                method: 'POST'
            }),
        mute: (conversation: string, muted: boolean) =>
            request<{ ok: boolean }>(`/api/mesh/mute?${queryOf({ conversation, muted })}`, { method: 'POST' }),
        forget: (conversation: string) => request<{ deleted: number }>(`/api/mesh/conversations?${queryOf({ conversation })}`, { method: 'DELETE' }),
        send: (conversation: string, text: string, replyTo?: number) =>
            request<MeshMessage & { replaces?: number }>('/api/mesh/send', { method: 'POST', body: JSON.stringify({ conversation, text, replyTo }) }),
        /** Send again: the message moves to the end of the chat under the returned new id. */
        resend: (id: number) => request<{ ok: boolean; id: number }>(`/api/mesh/messages/${id}/resend`, { method: 'POST' }),
        delivery: (id: number) => request<MeshDelivery>(`/api/mesh/messages/${id}/delivery`),
        react: (conversation: string, message: number, emoji: string) =>
            request<{ ok: boolean }>('/api/mesh/react', { method: 'POST', body: JSON.stringify({ conversation, message, emoji }) }),
        nodes: () => snapshot<{ nodes: MeshNode[]; me: MeshPosition | null }>('/api/mesh/nodes'),
        nodesPage: (params: { q?: string; which: string; sort: string; down: boolean; offset: number; limit: number }) =>
            snapshot<{ nodes: MeshNode[]; total: number; all: number; me: MeshPosition | null }>(`/api/mesh/nodes-page?${queryOf(params)}`),
        node: (id: string) => snapshot<MeshNodeDetail>(`/api/mesh/nodes/${encodeURIComponent(id)}`),
        nodeAction: (id: string, action: MeshNodeAction) =>
            request<{ id?: number; channel?: number }>(`/api/mesh/nodes/${encodeURIComponent(id)}/action`, {
                method: 'POST',
                body: JSON.stringify({ action })
            }),
        graph: (hours: number) => snapshot<MeshGraph>(`/api/mesh/graph?hours=${hours}`),
        packets: (options: { after?: number; before?: number; node?: string; port?: string; q?: string; limit?: number } = {}) =>
            request<MeshPacket[]>(`/api/mesh/packets?${queryOf(options)}`),
        stats: (hours: number) => snapshot<MeshStats>(`/api/mesh/stats?hours=${hours}`),
        config: () => snapshot<MeshConfig>('/api/mesh/config'),
        setConfig: (section: string, values: Record<string, unknown>) =>
            request<{ changed: boolean }>(`/api/mesh/config/${section}`, { method: 'POST', body: JSON.stringify({ values }) }),
        setOwner: (long: string, short: string) => request<MeshMe>('/api/mesh/owner', { method: 'POST', body: JSON.stringify({ long, short }) }),
        setChannel: (body: { name: string; key: string; index?: number; uplink?: boolean; downlink?: boolean; precision?: number }) =>
            request<{ index: number; cleared: string[] }>('/api/mesh/channels', { method: 'POST', body: JSON.stringify(body) }),
        deleteChannel: (index: number) => request<{ archived: string }>(`/api/mesh/channels/${index}`, { method: 'DELETE' }),
        importChannels: (url: string) => request('/api/mesh/channels/import', { method: 'POST', body: JSON.stringify({ url }) }),
        sharePosition: (share: boolean) => request(`/api/mesh/position?share=${share}`, { method: 'POST' }),
        livePosition: (on: boolean) => request(`/api/mesh/live-position?on=${on}`, { method: 'POST' }),
        device: (action: 'reboot' | 'reset_nodedb') => request(`/api/mesh/device/${action}`, { method: 'POST' })
    }
}
