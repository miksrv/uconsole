import { readPrefs, writePrefs } from './prefs'

/*
 * The emoji the hub offers: the ones the Meshtastic firmware draws on a node's own screen
 * (`src/graphics/emotes.cpp`, master of 2026-12), so what is sent is seen there too and not only in the
 * phone apps. The code points are the firmware's, variation selector included: it compares them exactly.
 * The arrows are the plain ones: ⬆️ ➡️ are other characters, which that firmware does not draw.
 * The exceptions, which that firmware has no picture for: the digits, first in the list, as the mesh answers
 * a message with the number of hops it took, and ❌ 🎉, which people here often react with.
 * Left out: ♥ and ❣, the same picture as ❤️. A received emoji may be any, it is only text.
 */

export interface Emoji {
    char: string
    /** Unicode's name in short: the tooltip and the first thing the search looks in */
    name: string
    /** more words to find it by */
    words: string
}

/** In the picker's order: digits, faces, hands, signs, weather, the moon, directions, food and the rest. */
export const EMOJI: Emoji[] = `
    0️⃣|0|zero number digit hops direct
    1️⃣|1|one number digit hops
    2️⃣|2|two number digit hops
    3️⃣|3|three number digit hops
    4️⃣|4|four number digit hops
    5️⃣|5|five number digit hops
    6️⃣|6|six number digit hops
    7️⃣|7|seven number digit hops
    8️⃣|8|eight number digit hops
    9️⃣|9|nine number digit hops
    😀|grinning|smile happy
    😄|smiling eyes|smile happy grin laugh
    😁|beaming|smile happy grin teeth
    😆|laughing|lol haha happy squint
    😅|sweat smile|phew relief nervous hot
    😂|tears of joy|lol haha laugh funny
    🤣|rolling|rofl lol haha laugh funny
    🙂|slight smile|ok fine happy
    😊|blush|smile happy shy thanks
    😉|wink|joke
    😍|heart eyes|love like
    🥰|smile with hearts|love like thanks
    😎|cool|sunglasses
    🤠|cowboy|hat
    😭|crying|sad cry tears
    🤮|vomiting|sick ill bad disgusting
    😈|devil|evil horns
    🤡|clown|joke fool
    🤖|robot|bot auto test machine
    👻|ghost|halloween boo
    💀|skull|dead death lol
    💩|poo|poop bad shit
    👍|thumbs up|yes ok good like agree roger copy
    👎|thumbs down|no bad dislike disagree
    👋|wave|hi hello bye hand
    🙏|thanks|please pray thank you hands
    💪|strong|muscle arm power
    ✌️|peace|victory two hand
    🖖|vulcan|spock hand star trek
    🤷|shrug|unknown idk dunno
    👀|eyes|look see watching seen
    👁️|eye|look see watch
    ❤️|heart|love like red
    🧡|orange heart|love like
    💕|two hearts|love like
    💖|sparkling heart|love like
    💗|growing heart|love like
    💘|heart with arrow|love like cupid
    ✅|check|yes ok done good confirmed
    ✔️|check mark|yes ok done good
    ☑️|check box|yes ok done vote
    ❌|cross|no x wrong bad failed cancel
    ❓|question|what help
    ‼️|exclamation|important urgent alert
    ⚠️|warning|caution danger alert
    🔥|fire|hot burn flame
    ✨|sparkles|new clean stars
    🔔|bell|alert notification sound
    📋|clipboard|list copy plan
    🎧|headphones|listen music radio sound
    🏠|house|home base
    ☀️|sun|sunny clear day hot weather
    ⛅|partly cloudy|sun cloud weather
    ☁️|cloud|cloudy overcast weather
    🌦️|sun and rain|shower cloud weather
    🌧️|rain|wet cloud weather
    ⛈️|thunderstorm|storm lightning rain cloud weather
    🌩️|lightning|storm thunder cloud weather
    🌨️|snow|cloud cold winter weather
    ❄️|snowflake|snow cold ice winter frost weather
    🌫️|fog|mist haze smoke weather
    🌬️|wind|windy blow air weather
    🌡️|thermometer|temperature hot cold fever weather
    💧|drop|water rain humidity leak
    🌑|new moon|night dark
    🌒|waxing crescent|moon night
    🌓|first quarter|moon night half
    🌔|waxing gibbous|moon night
    🌕|full moon|night
    🌖|waning gibbous|moon night
    🌗|last quarter|moon night half
    🌘|waning crescent|moon night
    🌛|moon face|night sleep good night
    ↑|up|arrow north
    ↗|up right|arrow north east northeast
    →|right|arrow east
    ↘|down right|arrow south east southeast
    ↓|down|arrow south
    ↙|down left|arrow south west southwest
    ←|left|arrow west
    ↖|up left|arrow north west northwest
    🍪|cookie|food sweet
    🍰|cake|food sweet birthday
    🍑|peach|food fruit
    🍗|chicken leg|food meat turkey
    🦃|turkey|bird thanksgiving
    🎃|pumpkin|halloween
    🎉|party|tada congratulations celebrate hooray birthday
    🎳|bowling|game sport
    🕳️|hole|pit`
    .trim()
    .split('\n')
    .map((line) => {
        const [char, name, words = ''] = line.trim().split('|')
        return { char, name, words }
    })

const BY_CHAR = new Map(EMOJI.map((emoji) => [emoji.char, emoji]))

/** Every typed word must start a word of the name or the keywords; those found by name alone come first. */
export const searchEmoji = (query: string): Emoji[] => {
    const typed = query.toLowerCase().split(/\s+/).filter(Boolean)
    const has = (text: string) => typed.every((word) => ` ${text}`.includes(` ${word}`))
    const named = EMOJI.filter((emoji) => has(emoji.name))
    return [...named, ...EMOJI.filter((emoji) => !named.includes(emoji) && has(`${emoji.name} ${emoji.words}`))]
}

// What this browser used and when the last time.
const USED_KEY = 'hub.emoji'
type Used = Record<string, { last: number }>

/** Offered until enough of them were used. */
const FIRST = ['👍', '❤️', '😂', '👀', '🙏', '✅', '👋', '😭', '🔥']

export const recentEmoji = (limit: number): Emoji[] => {
    const used = Object.entries(readPrefs<Used>(USED_KEY, {})).sort(([, a], [, b]) => b.last - a.last)
    const chars = new Set([...used.map(([char]) => char), ...FIRST])
    return [...chars].flatMap((char) => BY_CHAR.get(char) ?? []).slice(0, limit)
}

export const emojiUsed = (char: string): void => writePrefs(USED_KEY, { ...readPrefs<Used>(USED_KEY, {}), [char]: { last: Date.now() } })
