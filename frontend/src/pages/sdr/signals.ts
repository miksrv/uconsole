import { hzLabel } from '../../lib/format'
import type { SdrMode } from './receiver'

/**
 * "What is this signal": an offline guess from the frequency and the measured width.
 *
 * The table is the hub's own, written from the US band plan for what an RTL-SDR hears (24 MHz to
 * 1.7 GHz). The idea comes from INTERCEPT's Signal ID; its database (Artemis-DB, from SigID Wiki) is
 * not used: neither gives a license for its text. SigID Wiki is only linked, as a search, for when
 * the device is online.
 *
 * A guess is never certain: the words are "likely", "possibly", "could be".
 */
interface SignalType {
    name: string
    /** MHz: where it is found */
    ranges: Array<[number, number]>
    /** MHz: the fixed channels, when the service uses a short list */
    channels?: number[]
    /** kHz: the width it takes on the waterfall, narrowest and widest */
    bw: [number, number]
    /** what it is on the air */
    modulation: string
    /** the mode to hear it with, when there is anything to hear */
    listen?: SdrMode
    text: string
    /** search words on SigID Wiki */
    wiki?: string
}

const steps = (from: number, to: number, step: number): number[] => {
    const list: number[] = []
    for (let f = from; f <= to + 1e-9; f += step) {
        list.push(Math.round(f * 1e4) / 1e4)
    }
    return list
}

const TV = '8VSB (ATSC): a flat block 6 MHz wide, a pilot tone at its lower edge'
const PHONE = 'LTE / 5G: a flat wall of noise 5 to 20 MHz wide'
const LMR = 'Narrow FM, or digital (P25, DMR, NXDN): a steady buzz'

const SIGNALS: SignalType[] = [
    {
        name: 'CB radio',
        ranges: [[26.96, 27.41]],
        bw: [2.5, 8],
        modulation: 'AM, some SSB',
        listen: 'am',
        text: 'Citizens band: 40 channels anyone may use. Truckers, off-road, local chatter. Channel 9 (27.065) is for emergencies, 19 (27.185) for highway traffic.',
        wiki: 'Citizens Band'
    },
    {
        name: '10 m ham band',
        ranges: [[28, 29.7]],
        bw: [0.1, 16],
        modulation: 'CW, SSB; FM near 29.6',
        listen: 'usb',
        text: 'Amateur radio. Opens to far countries when the sun is active. FM calling and repeaters at 29.52 to 29.68 MHz.'
    },
    {
        name: 'Low-band VHF two-way radio',
        ranges: [[30, 49.6]],
        bw: [6, 16],
        modulation: LMR,
        listen: 'nfm',
        text: 'The older land mobile band: some fire departments, highway patrols, forestry, farms. Carries far over hills.'
    },
    {
        name: 'Baby monitors and toys (49 MHz)',
        ranges: [[49.8, 49.9]],
        bw: [8, 20],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Unlicensed low power: older baby monitors, walkie-talkie toys, old cordless phones. The range is short, so it is close by.'
    },
    {
        name: '6 m ham band',
        ranges: [[50, 54]],
        bw: [0.1, 16],
        modulation: 'SSB, CW, FM',
        listen: 'usb',
        text: 'Amateur radio. Sudden openings over thousands of km in summer. Beacons at 50.0 to 50.1, SSB calling 50.125, FM calling 52.525.'
    },
    {
        name: 'Digital TV (channels 2 to 6)',
        ranges: [[54, 88]],
        bw: [5300, 6000],
        modulation: TV,
        text: 'ATSC television. Wider than the widest span here and flat on top. Cannot be watched with this receiver.',
        wiki: 'ATSC'
    },
    {
        name: 'Radio-controlled models',
        ranges: [
            [72.0, 73.0],
            [75.4, 76.0]
        ],
        bw: [5, 20],
        modulation: 'FM with pulse coding',
        listen: 'nfm',
        text: 'Older model aircraft (72 MHz), cars and boats (75 MHz). A steady buzz while the model is switched on.'
    },
    {
        name: 'Aircraft marker beacon',
        ranges: [[74.95, 75.05]],
        channels: [75],
        bw: [2, 10],
        modulation: 'AM tone in dashes and dots: 400, 1300 or 3000 Hz',
        listen: 'am',
        text: 'Beacons under the approach to a runway, beaming straight up. Heard only close to one.'
    },
    {
        name: 'FM broadcast station',
        ranges: [[87.5, 108]],
        channels: steps(87.9, 107.9, 0.2),
        bw: [130, 420],
        modulation: 'Wide FM, stereo',
        listen: 'wfm',
        text: 'Radio stations on odd tenths of a MHz (88.1, 88.3 ...). Flat shoulders on both sides, 130 to 200 kHz out (about 400 kHz in all), are its HD Radio part.',
        wiki: 'FM Broadcast'
    },
    {
        name: 'HD Radio sideband',
        ranges: [[87.5, 108]],
        bw: [50, 110],
        modulation: 'OFDM: a flat block beside an FM station',
        text: 'The digital part of a hybrid FM station: two flat blocks, 130 to 200 kHz either side of the analogue signal. Not decoded here.',
        wiki: 'HD Radio'
    },
    {
        name: 'VOR / ILS navigation beacon',
        ranges: [[108, 117.95]],
        bw: [8, 30],
        modulation: 'AM: a Morse identifier and navigation tones',
        listen: 'am',
        text: 'Ground beacons aircraft steer by. Each sends its three-letter name in Morse every few seconds; some VORs also carry recorded weather.',
        wiki: 'VOR'
    },
    {
        name: 'Airband voice',
        ranges: [[118, 137]],
        bw: [5, 10],
        modulation: 'AM',
        listen: 'am',
        text: 'Pilots and air traffic control: tower, approach and center each on their own frequency. ATIS is a loop of the airport weather.',
        wiki: 'Airband'
    },
    {
        name: 'Air emergency (Guard)',
        ranges: [[121.49, 121.51]],
        channels: [121.5],
        bw: [5, 10],
        modulation: 'AM',
        listen: 'am',
        text: 'The air distress frequency, watched by airliners and ATC. A sweeping tone is an emergency locator beacon (ELT); tests are allowed only in the first 5 minutes of an hour.'
    },
    {
        name: 'ACARS',
        ranges: [[129, 131.6]],
        channels: [129.125, 130.025, 130.425, 130.45, 131.125, 131.55],
        bw: [4, 9],
        modulation: 'AM with 2400 baud MSK data bursts',
        listen: 'am',
        text: 'Short data bursts between airliners and their companies: position, fuel, delays. A chirping burst. Decoder: acarsdec.',
        wiki: 'ACARS'
    },
    {
        name: 'VDL Mode 2',
        ranges: [[136.6, 137]],
        channels: [136.65, 136.7, 136.725, 136.775, 136.8, 136.875, 136.975],
        bw: [8, 16],
        modulation: 'D8PSK data bursts, 31.5 kbit/s',
        text: 'The newer aircraft datalink that replaces ACARS. Short noisy bursts. Decoder: dumpvdl2.',
        wiki: 'VDL Mode 2'
    },
    {
        name: 'Orbcomm satellite',
        ranges: [[137.2, 137.8]],
        bw: [3, 15],
        modulation: 'Narrow data downlink (SDPSK)',
        text: 'Messaging satellites for trucks, ships and machines. A thin trace that drifts in frequency as the satellite passes (Doppler), for about ten minutes.',
        wiki: 'Orbcomm'
    },
    {
        name: 'Meteor-M weather satellite',
        ranges: [[137, 138]],
        channels: [137.1, 137.9],
        bw: [90, 170],
        modulation: 'LRPT: QPSK, about 120 kHz wide',
        text: 'Russian weather satellites sending cloud pictures. A flat hump that lasts about ten minutes during a pass. Decoder: SatDump.',
        wiki: 'LRPT'
    },
    {
        name: '2 m ham band',
        ranges: [[144, 148]],
        bw: [2.5, 16],
        modulation: 'FM voice; SSB and CW at the bottom',
        listen: 'nfm',
        text: 'Amateur radio. Repeaters at 145.1 to 145.5 and 146.6 to 147.4 MHz, simplex calling 146.52. In a disaster hams are the ones still talking.'
    },
    {
        name: 'APRS',
        ranges: [[144.38, 144.4]],
        channels: [144.39],
        bw: [8, 16],
        modulation: 'AFSK 1200 baud packets on FM',
        listen: 'nfm',
        text: 'Amateur position and message packets: cars, weather stations, digipeaters. A short modem screech every few seconds. Decoder: multimon-ng or direwolf.',
        wiki: 'APRS'
    },
    {
        name: 'Space station and amateur satellites',
        ranges: [[145.8, 146]],
        channels: [145.8, 145.825],
        bw: [8, 16],
        modulation: 'FM voice, SSTV pictures, APRS',
        listen: 'nfm',
        text: 'Downlinks of amateur satellites and the ISS, about ten minutes a pass, shifting with Doppler. APRS through the ISS on 145.825.'
    },
    {
        name: 'VHF two-way radio',
        ranges: [
            [148, 156],
            [157.45, 160.6],
            [162.6, 174]
        ],
        bw: [6, 16],
        modulation: LMR,
        listen: 'nfm',
        text: 'Businesses, public works, police and fire in many towns; federal agencies above 162.6 MHz. Voice, or a harsh buzz when digital.'
    },
    {
        name: 'MURS',
        ranges: [
            [151.81, 151.95],
            [154.56, 154.61]
        ],
        channels: [151.82, 151.88, 151.94, 154.57, 154.6],
        bw: [8, 20],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Five license-free channels: farms, stores, drive-throughs, wireless driveway alarms (154.57 and 154.6).',
        wiki: 'MURS'
    },
    {
        name: 'Pagers (VHF)',
        ranges: [
            [152.0, 152.25],
            [157.7, 158.75]
        ],
        bw: [8, 25],
        modulation: 'POCSAG or FLEX: a rasping two-tone data sound',
        listen: 'nfm',
        text: 'Hospital, fire department and business paging. Decoder: multimon-ng.',
        wiki: 'POCSAG'
    },
    {
        name: 'Railroad radio',
        ranges: [[160.2, 161.6]],
        bw: [6, 12],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Train crews and dispatchers. Defect detectors read out axle counts and temperatures in a robot voice as a train passes.'
    },
    {
        name: 'Marine VHF',
        ranges: [
            [156, 157.45],
            [160.6, 162.05]
        ],
        bw: [8, 16],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Ships, harbours, bridges, the Coast Guard. Channel 22A (157.1) is the Coast Guard working channel.',
        wiki: 'Marine VHF'
    },
    {
        name: 'Marine channel 16 (distress and calling)',
        ranges: [[156.79, 156.81]],
        channels: [156.8],
        bw: [8, 16],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Every ship listens here. Mayday and Pan-pan calls, then the Coast Guard moves traffic to a working channel.'
    },
    {
        name: 'Marine DSC (channel 70)',
        ranges: [[156.515, 156.535]],
        channels: [156.525],
        bw: [8, 16],
        modulation: 'FSK 1200 baud data bursts',
        listen: 'nfm',
        text: 'Digital selective calling: a ship radio sends its identity, and in distress its position, as a short burst. No voice here.',
        wiki: 'DSC'
    },
    {
        name: 'AIS',
        ranges: [[161.96, 162.04]],
        channels: [161.975, 162.025],
        bw: [10, 25],
        modulation: 'GMSK 9600 baud data bursts',
        text: 'Ships report name, position, course and speed every few seconds to minutes, on two channels. Decoder: AIS-catcher.',
        wiki: 'AIS'
    },
    {
        name: 'NOAA Weather Radio',
        ranges: [[162.39, 162.56]],
        channels: steps(162.4, 162.55, 0.025),
        bw: [8, 16],
        modulation: 'Narrow FM; alerts start with SAME data bursts and a 1050 Hz tone',
        listen: 'nfm',
        text: 'Weather around the clock in a synthetic voice. The NOAA section of the hub listens for its alerts.',
        wiki: 'NOAA Weather Radio'
    },
    {
        name: 'Digital TV (channels 7 to 13)',
        ranges: [[174, 216]],
        bw: [5300, 6000],
        modulation: TV,
        text: 'ATSC television. Wider than the widest span here and flat on top.',
        wiki: 'ATSC'
    },
    {
        name: '1.25 m ham band',
        ranges: [[222, 225]],
        bw: [8, 16],
        modulation: 'FM voice',
        listen: 'nfm',
        text: 'Amateur radio, mostly repeaters; simplex calling 223.5. Quieter than 2 m.'
    },
    {
        name: 'Military air',
        ranges: [[225, 400]],
        bw: [5, 10],
        modulation: 'AM; some digital and encrypted',
        listen: 'am',
        text: 'Military aircraft, tankers, air bases, the Coast Guard in the air.'
    },
    {
        name: 'Military air emergency (243)',
        ranges: [[242.99, 243.01]],
        channels: [243],
        bw: [5, 10],
        modulation: 'AM',
        listen: 'am',
        text: 'UHF guard: the military twin of 121.5. Emergency locator beacons sound here too.'
    },
    {
        name: 'Military UHF satellite',
        ranges: [[243, 270]],
        bw: [5, 30],
        modulation: 'FM or digital, 5 and 25 kHz channels',
        listen: 'nfm',
        text: 'Downlinks of military communication satellites (UFO, FLTSATCOM). Strong carriers that stay put day and night.'
    },
    {
        name: 'Garage door and gate remote',
        ranges: [
            [300, 320],
            [389.8, 390.2]
        ],
        bw: [10, 80],
        modulation: 'OOK bursts',
        text: 'A short burst while a button is held. Older openers at 300 to 318 MHz, many newer ones at 315 and 390 MHz.'
    },
    {
        name: 'Car key fob or tire pressure sensor (315 MHz)',
        ranges: [[314.7, 315.3]],
        channels: [315],
        bw: [10, 100],
        modulation: 'OOK or FSK bursts',
        text: 'US key fobs, tire pressure sensors (a burst from each wheel while driving), alarm sensors. Decoder: rtl_433.',
        wiki: 'TPMS'
    },
    {
        name: 'Home alarm sensors (319.5 MHz)',
        ranges: [[319.4, 319.6]],
        bw: [10, 60],
        modulation: 'OOK bursts',
        text: 'Door, window and motion sensors of Interlogix (GE) alarms: a burst on every change and a check-in every hour or so. Decoder: rtl_433.'
    },
    {
        name: 'Home alarm sensors (345 MHz)',
        ranges: [[344.85, 345.15]],
        bw: [10, 60],
        modulation: 'OOK bursts',
        text: 'Door, window and motion sensors of Honeywell and similar alarms: a burst on every change and a regular check-in. Decoder: rtl_433.'
    },
    {
        name: 'Weather balloon (radiosonde)',
        ranges: [[400.15, 406]],
        bw: [5, 20],
        modulation: 'GFSK telemetry, a packet a second',
        text: 'Launched twice a day (about 11:00 and 23:00 UTC) from weather offices; sends position, temperature, humidity and pressure up to 30 km. Decoder: radiosonde_auto_rx.',
        wiki: 'Radiosonde'
    },
    {
        name: 'Distress beacon (406 MHz)',
        ranges: [[406, 406.1]],
        bw: [2, 8],
        modulation: 'BPSK, a half-second burst every 50 seconds',
        text: 'Emergency beacons of ships (EPIRB), aircraft (ELT) and people (PLB), received by satellites. A real one nearby means someone may be in trouble.',
        wiki: 'COSPAS-SARSAT'
    },
    {
        name: 'Federal UHF radio',
        ranges: [[406.1, 420]],
        bw: [6, 16],
        modulation: LMR,
        listen: 'nfm',
        text: 'US government agencies, often digital and encrypted.'
    },
    {
        name: '70 cm ham band',
        ranges: [[420, 450]],
        bw: [2.5, 16],
        modulation: 'FM, SSB, digital voice',
        listen: 'nfm',
        text: 'Amateur radio. Repeaters at 442 to 450, simplex calling 446.0, SSB at 432.1, satellites at 435 to 438.'
    },
    {
        name: '433 MHz sensors and remotes',
        ranges: [[433.05, 434.79]],
        channels: [433.92],
        bw: [10, 250],
        modulation: 'OOK or FSK bursts',
        text: 'Weather stations, thermometers, doorbells, remote sockets. Each sensor sends a burst every half minute or so. Decoder: rtl_433.'
    },
    {
        name: 'UHF two-way radio',
        ranges: [
            [450, 462.5],
            [462.75, 467.5],
            [467.75, 470]
        ],
        bw: [6, 16],
        modulation: LMR,
        listen: 'nfm',
        text: 'Businesses, schools, security, hotels, transit, many police and fire departments.'
    },
    {
        name: 'FRS / GMRS walkie-talkies',
        ranges: [
            [462.54, 462.74],
            [467.54, 467.74]
        ],
        channels: [...steps(462.55, 462.725, 0.0125), ...steps(467.5625, 467.7125, 0.025), ...steps(467.55, 467.725, 0.025)],
        bw: [8, 25],
        modulation: 'Narrow FM',
        listen: 'nfm',
        text: 'Radios anyone can buy: families, hikers, events. GMRS repeaters take 467.55 to 467.725 and send on 462.55 to 462.725.',
        wiki: 'FRS'
    },
    {
        name: 'Train end-of-train device',
        ranges: [
            [452.93, 452.95],
            [457.93, 457.95]
        ],
        channels: [452.9375, 457.9375],
        bw: [5, 15],
        modulation: 'FSK 1200 baud data bursts',
        text: 'The box on the last car reports brake pressure and motion to the locomotive (457.9375) and is answered from the front (452.9375).',
        wiki: 'EOT'
    },
    {
        name: 'Digital TV (UHF)',
        ranges: [[470, 608]],
        bw: [5300, 6000],
        modulation: TV,
        text: 'ATSC television, channels 14 to 36. Wider than the widest span here and flat on top.',
        wiki: 'ATSC'
    },
    {
        name: 'Wireless microphone',
        ranges: [
            [470, 608],
            [614, 616],
            [653, 657]
        ],
        bw: [100, 250],
        modulation: 'Wide FM',
        listen: 'wfm',
        text: 'Theatres, churches, TV crews, in the gaps between TV channels. Sounds like the room it is in.'
    },
    {
        name: 'Mobile network (600 MHz)',
        ranges: [[617, 652]],
        bw: [1400, 20000],
        modulation: PHONE,
        text: 'Phone towers (band 71). Wider than the span: a flat wall.'
    },
    {
        name: 'Mobile network (700 MHz)',
        ranges: [[728, 768]],
        bw: [1400, 20000],
        modulation: PHONE,
        text: 'Phone towers (bands 12, 13, 14 and 17; 758 to 768 MHz is FirstNet for first responders).'
    },
    {
        name: 'Public safety radio (700 MHz)',
        ranges: [
            [769, 775],
            [799, 805]
        ],
        bw: [6, 12.5],
        modulation: 'P25 digital trunking',
        text: 'Police, fire and EMS systems. A channel that never stops is the control channel.',
        wiki: 'P25'
    },
    {
        name: 'Trunked radio (800 MHz)',
        ranges: [[851, 869]],
        bw: [6, 12.5],
        modulation: 'P25, DMR or analogue FM; a control channel always on',
        listen: 'nfm',
        text: 'Public safety and utilities on shared systems. A channel that never stops and buzzes is the control channel.',
        wiki: 'P25'
    },
    {
        name: 'Mobile network (850 MHz)',
        ranges: [[869, 894]],
        bw: [1400, 20000],
        modulation: PHONE,
        text: 'Phone towers (band 5).'
    },
    {
        name: 'LoRa (Meshtastic, LoRaWAN)',
        ranges: [[902, 928]],
        bw: [60, 520],
        modulation: 'Chirps: diagonal lines on the waterfall',
        text: 'Long-range low-power radio: Meshtastic nodes (like this uConsole), LoRaWAN sensors. A packet is a stack of rising chirps 125 to 500 kHz wide.',
        wiki: 'LoRa'
    },
    {
        name: 'Utility meter (ERT)',
        ranges: [[910, 920]],
        bw: [20, 100],
        modulation: 'OOK bursts, hopping in frequency',
        text: 'Gas, water and power meters sending their readings for drive-by reading: short bursts hopping across 910 to 920 MHz. Decoder: rtlamr.'
    },
    {
        name: '915 MHz sensors and devices',
        ranges: [[902, 928]],
        bw: [10, 250],
        modulation: 'FSK or OOK bursts',
        text: 'Weather stations, Z-Wave home devices (908.42 and 916 MHz), cordless phones, baby monitors. Decoder: rtl_433.'
    },
    {
        name: 'Pagers (900 MHz)',
        ranges: [[929, 932]],
        bw: [8, 25],
        modulation: 'POCSAG or FLEX: hard data noise that rarely stops',
        listen: 'nfm',
        text: 'Commercial and hospital paging. Decoder: multimon-ng.',
        wiki: 'FLEX'
    },
    {
        name: 'DME / TACAN',
        ranges: [[960, 1215]],
        bw: [100, 1000],
        modulation: 'Pulse pairs',
        text: 'Aircraft measuring their distance to ground beacons: pairs of pulses, speckled noise across a channel.',
        wiki: 'DME'
    },
    {
        name: 'UAT (978 MHz)',
        ranges: [[977, 979]],
        channels: [978],
        bw: [700, 1500],
        modulation: '1 Mbit/s FSK bursts',
        text: 'US-only ADS-B for small aircraft below 18 000 ft, plus weather and traffic sent from the ground. Decoder: dump978.',
        wiki: 'UAT'
    },
    {
        name: 'Radar interrogation (1030 MHz)',
        ranges: [[1029, 1031]],
        channels: [1030],
        bw: [500, 3000],
        modulation: 'Pulses',
        text: 'Ground radars and aircraft asking transponders to answer. The answers come back on 1090.'
    },
    {
        name: 'ADS-B / Mode S (1090 MHz)',
        ranges: [[1089, 1091]],
        channels: [1090],
        bw: [800, 3000],
        modulation: 'Pulses, 1 Mbit/s',
        text: 'Aircraft transponders: identity, altitude, position. The hub’s ADS-B section decodes it.',
        wiki: 'ADS-B'
    },
    {
        name: 'Long-range radar',
        ranges: [[1215, 1390]],
        bw: [500, 3000],
        modulation: 'Pulses that sweep by',
        text: 'Air route surveillance radar: a burst every few seconds as the antenna turns toward you.'
    },
    {
        name: '23 cm ham band',
        ranges: [[1240, 1300]],
        bw: [2.5, 16],
        modulation: 'FM, SSB, digital',
        listen: 'nfm',
        text: 'Amateur radio: repeaters, weak-signal work, amateur TV.'
    },
    {
        name: 'Inmarsat satellite',
        ranges: [[1525, 1559]],
        bw: [0.6, 25],
        modulation: 'Narrow PSK carriers',
        text: 'Geostationary satellites for ships and aircraft: safety messages and weather warnings for ships (STD-C), aircraft data. Needs an antenna aimed south.',
        wiki: 'Inmarsat'
    },
    {
        name: 'Navigation satellites (GPS, Galileo, GLONASS)',
        ranges: [[1559, 1610]],
        bw: [2000, 10000],
        modulation: 'Spread spectrum below the noise',
        text: 'Weaker than the noise: nothing shows on a waterfall without a special antenna. A visible signal here is more likely something else.',
        wiki: 'GPS'
    },
    {
        name: 'Iridium satellite',
        ranges: [[1616, 1626.5]],
        bw: [25, 45],
        modulation: 'QPSK bursts',
        text: 'Satellite phones and pagers: short bursts that come and go as the satellites pass. Decoder: gr-iridium.',
        wiki: 'Iridium'
    },
    {
        name: 'Weather balloon (1680 MHz)',
        ranges: [[1668.4, 1700]],
        bw: [5, 300],
        modulation: 'FM telemetry',
        text: 'Older US weather balloon systems. Most offices moved to 400 to 406 MHz.',
        wiki: 'Radiosonde'
    },
    {
        name: 'GOES weather satellite',
        ranges: [[1690, 1695]],
        channels: [1694.1],
        bw: [600, 1500],
        modulation: 'HRIT: BPSK, about 1 MHz wide',
        text: 'Whole-Earth pictures and weather data from 36 000 km. Needs a dish. Decoder: SatDump or goestools.',
        wiki: 'GOES'
    }
]

/** The dongle's own spurs: harmonics of its 28.8 MHz crystal, and the spike at the centre of the span. */
const CRYSTAL = 28.8e6

export interface Measured {
    /** Hz: the middle of the signal */
    freq: number
    /** Hz; undefined: nothing stands out */
    width?: number
    /** the signal runs off the edge of the span: it is at least `width` wide */
    wider?: boolean
    /** dB above the noise */
    snr: number
}

interface Guess {
    name: string
    /** 0..100 */
    score: number
    word: 'Likely' | 'Possibly' | 'Could be'
    signal?: SignalType
    /** why: the reasons that moved the score */
    why: string[]
}

const word = (score: number): Guess['word'] => (score >= 75 ? 'Likely' : score >= 50 ? 'Possibly' : 'Could be')

/**
 * What the signal at `hz` could be, best first. `width` (Hz) is what was measured on the waterfall,
 * `wider` when it ran off the span. `center` is the middle of the span (its spike is not a signal).
 */
export const guess = (hz: number, width?: number, wider = false, center?: number): Guess[] => {
    const mhzValue = hz / 1e6
    const result: Guess[] = []
    const narrow = width !== undefined && width <= 3000
    if (center !== undefined && Math.abs(hz - center) <= 3000 && (width === undefined || narrow)) {
        result.push({ name: 'The dongle’s centre spike', score: 80, word: 'Likely', why: ['in the middle of the span, where every RTL-SDR shows a spike'] })
    }
    const harmonic = Math.round(hz / CRYSTAL) * CRYSTAL
    if (Math.abs(hz - harmonic) <= 5000 && (width === undefined || narrow)) {
        result.push({
            name: 'The dongle’s own spur',
            score: width === undefined ? 45 : 65,
            word: word(width === undefined ? 45 : 65),
            why: [`${(harmonic / 1e6).toFixed(1)} MHz is a multiple of the dongle’s 28.8 MHz crystal`]
        })
    }
    const tolerance = Math.max((width ?? 0) / 2, 2500) / 1e6
    for (const signal of SIGNALS) {
        if (!signal.ranges.some(([from, to]) => mhzValue >= from - tolerance && mhzValue <= to + tolerance)) {
            continue
        }
        let score = 40
        const why: string[] = []
        if (signal.channels) {
            const nearest = Math.min(...signal.channels.map((c) => Math.abs(c - mhzValue))) * 1e6
            if (nearest <= Math.max(3000, (width ?? 0) * 0.3)) {
                score += 30
                why.push('on one of its channels')
            } else {
                score -= 10
                why.push('in its band, off its channels')
            }
        } else {
            const span = Math.max(...signal.ranges.map(([from, to]) => to - from))
            score += span <= 0.5 ? 25 : span <= 3 ? 15 : span <= 20 ? 8 : 0
            why.push('in its band')
        }
        if (width !== undefined) {
            const [low, high] = [signal.bw[0] * 1000, signal.bw[1] * 1000]
            if (wider ? high >= width : width >= low * 0.7 && width <= high * 1.3) {
                score += 20
                why.push(`${wider ? 'at least ' : ''}${hzLabel(width, 1)} wide fits`)
            } else if (!wider && width >= low / 2.5 && width <= high * 2.5) {
                why.push(`${hzLabel(width, 1)} wide is unusual for it`)
            } else {
                score -= 30
                why.push(`${wider ? 'at least ' : ''}${hzLabel(width, 1)} wide does not fit (${hzLabel(low, 1)} to ${hzLabel(high, 1)})`)
            }
        }
        score = Math.min(Math.max(score, 0), 100)
        result.push({ name: signal.name, score, word: word(score), signal, why })
    }
    return result
        .filter((g) => g.score >= 20)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5)
}

/**
 * The signal near `hz` on a waterfall row averaged over a second (bytes: `dbStep` dB each). Finds the
 * strongest bin within ±25 kHz (at least 3 bins), then its edges: where the level falls 12 dB under the
 * top, or to 4 dB over the noise (the level a quarter of the bins are below).
 */
export const measure = (row: Float32Array, center: number, rate: number, hz: number, dbStep: number): Measured => {
    const bins = row.length
    const per = rate / bins
    const start = center - rate / 2
    const at = Math.round((hz - start) / per - 0.5)
    const reach = Math.max(3, Math.round(25000 / per))
    let top = -1
    for (let i = Math.max(at - reach, 0); i <= Math.min(at + reach, bins - 1); i++) {
        if (top < 0 || row[i] > row[top]) {
            top = i
        }
    }
    const sorted = Float32Array.from(row).sort()
    const noise = sorted[Math.floor(bins / 4)]
    if (top < 0) {
        return { freq: hz, snr: 0 }
    }
    const snr = (row[top] - noise) * dbStep
    if (snr < 6) {
        return { freq: hz, snr }
    }
    const edge = Math.max(noise + 4 / dbStep, row[top] - 12 / dbStep)
    // a single bin under the edge does not end the signal (the FFT ripples)
    const above = (i: number) => i >= 0 && i < bins && (row[i] >= edge || (row[i - 1] >= edge && row[i + 1] >= edge))
    let left = top
    let right = top
    while (above(left - 1)) {
        left--
    }
    while (above(right + 1)) {
        right++
    }
    return {
        freq: start + ((left + right + 1) / 2) * per,
        width: (right - left + 1) * per,
        wider: left === 0 || right === bins - 1,
        snr
    }
}

export const wikiSearch = (signal: SignalType): string =>
    `https://www.sigidwiki.com/index.php?search=${encodeURIComponent(signal.wiki ?? signal.name)}`
