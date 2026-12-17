import {
    AudioWaveform,
    CloudLightning,
    Bell,
    BellOff,
    AtSign,
    ArrowDown,
    Bookmark,
    ChevronRight,
    ChevronDown,
    Circle,
    Square,
    Keyboard,
    Minus,
    HeartPulse,
    HouseWifi,
    Satellite,
    Navigation,
    Globe,
    Volume2,
    VolumeX,
    VolumeOff,
    MonitorOff,
    Activity,
    ScrollText,
    BatteryMedium,
    Bot,
    ChevronLeft,
    ChevronsLeft,
    ChevronsRight,
    Check,
    CircleAlert,
    Siren,
    Flame,
    Copy,
    Mountain,
    LoaderCircle,
    Save,
    Cpu,
    Download,
    ExternalLink,
    Eye,
    EyeOff,
    Gauge,
    HardDrive,
    Info,
    CircleHelp,
    Expand,
    Layers,
    LayoutDashboard,
    Leaf,
    LocateFixed,
    LogOut,
    type LucideIcon,
    Map,
    MapPin,
    Maximize,
    MemoryStick,
    Menu,
    Minimize,
    MessagesSquare,
    Monitor,
    Moon,
    Palette,
    Pentagon,
    Plane,
    Plus,
    Power,
    QrCode,
    RefreshCw,
    Reply,
    ScanSearch,
    Search,
    Smile,
    Star,
    Waypoints,
    RadioTower,
    Route,
    Ruler,
    SendHorizontal,
    Server,
    Play,
    Settings,
    SquareTerminal,
    Sun,
    Thermometer,
    Trash2,
    TriangleAlert,
    Undo2,
    Upload,
    Wifi,
    X,
    Zap
} from 'lucide-react'

/** One icon per concept, used by the sidebar, tiles and card heads alike, so the same thing always looks the same. */
const ICONS = {
    overview: LayoutDashboard,
    journal: ScrollText,
    health: HeartPulse,
    satellite: Satellite,
    services: Server,
    console: SquareTerminal,
    map: Map,
    mesh: MessagesSquare,
    // the SDR section and its Receiver; NOAA weather radio alerts have their own
    radio: RadioTower,
    noaa: CloudLightning,
    // wireless sensors around (rtl_433): weather stations, alarms, tire pressure
    sensors: HouseWifi,
    receiver: AudioWaveform,
    ai: Bot,
    power: Zap,
    network: Wifi,
    settings: Settings,
    // resources
    battery: BatteryMedium,
    cpu: Cpu,
    memory: MemoryStick,
    temperature: Thermometer,
    disk: HardDrive,
    usage: Activity,
    gauge: Gauge,
    // things on the device
    screen: Monitor,
    screenOff: MonitorOff,
    saver: Leaf,
    shutdown: Power,
    location: MapPin,
    locate: LocateFixed,
    track: Route,
    aircraft: Plane,
    hotspot: RadioTower,
    theme: Palette,
    about: Info,
    help: CircleHelp,
    fit: Expand,
    // controls
    menu: Menu,
    close: X,
    back: ChevronLeft,
    forward: ChevronRight,
    dropdown: ChevronDown,
    volume: Volume2,
    volumeOff: VolumeOff,
    minus: Minus,
    keys: Keyboard,
    mute: VolumeX,
    // a chat's sound: on, muted; a mention of us; jump to the newest message
    bell: Bell,
    bellOff: BellOff,
    mention: AtSign,
    down: ArrowDown,
    record: Circle,
    // the Receiver: what a signal on the waterfall could be
    identify: ScanSearch,
    play: Play,
    stop: Square,
    bookmark: Bookmark,
    add: Plus,
    external: ExternalLink,
    send: SendHorizontal,
    download: Download,
    upload: Upload,
    copy: Copy,
    // map relief: hillshade, contours, colour by height
    relief: Mountain,
    // turns (.spin) while something loads: Button busy
    loading: LoaderCircle,
    save: Save,
    check: Check,
    undo: Undo2,
    reply: Reply,
    smile: Smile,
    star: Star,
    refresh: RefreshCw,
    search: Search,
    qr: QrCode,
    graph: Waypoints,
    // map tools
    layers: Layers,
    follow: Navigation,
    globe: Globe,
    ruler: Ruler,
    area: Pentagon,
    delete: Trash2,
    warning: TriangleAlert,
    // hazards from the internet: weather alerts, earthquakes, wildfires
    hazard: Siren,
    quake: Activity,
    fire: Flame,
    alert: CircleAlert,
    logout: LogOut,
    sun: Sun,
    moon: Moon,
    eye: Eye,
    eyeOff: EyeOff,
    fullscreen: Maximize,
    exitFullscreen: Minimize,
    collapse: ChevronsLeft,
    expand: ChevronsRight
} satisfies Record<string, LucideIcon>

export type IconName = keyof typeof ICONS

export const Icon = ({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) => {
    const Component = ICONS[name]
    return (
        <Component
            size={size}
            className={className}
            strokeWidth={1.75}
            aria-hidden
        />
    )
}

export type TileColor = 'green' | 'blue' | 'amber' | 'purple' | 'teal' | 'gray' | 'red' | 'sky' | 'gold' | 'rose'

/** The pastel square in front of a card title or a list row. */
export const Tile = ({ icon, color = 'gray', small }: { icon: IconName; color?: TileColor; small?: boolean }) => (
    <span
        className={`tile ${color}${small ? ' sm' : ''}`}
        aria-hidden
    >
        <Icon name={icon} />
    </span>
)
