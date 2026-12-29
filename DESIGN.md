# uConsole Hub: design principles

How the hub (web UI) and the desktop widget look and behave. Follow this when adding or changing UI. The source of truth for values is `frontend/src/styles.css` (tokens at the top) and `frontend/src/components/ui.tsx` (shared components); this file explains the rules behind them.

## 1. What the interface is for

- A field tool. It is read at a glance, on a 5" 1280×720 screen, on a phone over the hotspot, in sunlight and at night. Clear beats pretty.
- One screen answers one question. What is secondary (charts, settings, history) is one click away, not on the main view.
- Works without a network. Nothing in the UI may depend on a CDN, web font service or online icon set.
- Calm. No decoration, no motion for its own sake. Colour means something or is not used.

## 2. Tokens only

- Colours, radii and shadows come from the CSS variables in `styles.css`. No raw hex values in components or page styles.
- A new token is defined in both themes (light `:root` and dark `[data-theme='dark']`).
- Three exceptions, each documented where it lives: paint on the map (`frontend/src/map/colors.ts`, must read on any basemap), chart series (`--chart-N`) and the waterfall colour scale of the Receiver (`frontend/src/pages/sdr/Scope.tsx`: signal strength as colour, on a scope that is dark in both themes).
- Three more places keep fixed colours because the theme does not apply to them: the terminal of the web console (`.terminal` in `styles.css` and the xterm palette in `pages/Console.tsx`: dark in both themes, like any terminal), the tab icon (`lib/favicon.ts`: drawn on a canvas, outside the page's CSS) and the QR code (`.qr` in `styles.css`: a white plate so a camera reads it in the dark theme too).
- The widget (`widget/uconsole-widget.py`) looks like the system, not like the hub's pages (the user, 2026-12-29): the panel's grey for the card, the windows' corner radius (5 px), the system font (Inter), neutral greys for text and controls. It repeats by value only the state colours and the pills of the dark tokens. When one of those changes, change it there too.

## 3. Colour

- Surfaces: `--bg` (page, with a dot grid), `--surface` (cards, windows), `--surface-2` and `--surface-3` (insets, hover, selected rows).
- Text: `--text` (main), `--text-2` (secondary), `--text-dim` (labels, hints). Never lighter than `--text-dim` for something meant to be read.
- Ink (`--ink` / `--on-ink`): the single strongest element on a view. Primary button, the active tool, notifications. One primary action per view.
- Status colours carry state, always with a word or icon next to them, never colour alone:
  - green: running, connected, good
  - amber: needs attention, paused, degraded
  - red: failed, danger, active alert, recording
  - blue: in progress, links
  - gray: off, unknown
- Destructive actions are red only in the confirmation dialog, not in lists.
- Both themes must be checked for every change. A dark element on a dark surface with a dark border is a bug: an element needs either a different surface step or a visible border (`--border-strong`, `--field-border` for inputs).

## 4. Typography

- One family everywhere in the hub: JetBrains Mono (bundled); the widget uses the system's font, Inter. Hierarchy comes from size and weight, not from other fonts.
- Sizes: 13 px body, 12 to 12.5 px controls and lists, 11 to 11.5 px hints, 10.5 px uppercase section labels with letter spacing. Big figures 20 to 24 px, weight 600.
- Sentence case. Uppercase only for small section labels.
- Numbers carry their unit (`4.9 W`, `±15 m`, `047° NE`). Long text truncates with an ellipsis in one-line rows and wraps in notes.

## 5. Shape

- Two radii, by the size of the thing:
  - `--radius-sm` (6 px): buttons, inputs, chips, status pills, notifications, any control or control-sized label.
  - `--radius` (10 px): cards, windows, dialogs, popups.
- A field and the controls on its line (a button, a select, a filter menu) have the same height and the same radius, on every screen size, not only on a phone. A field whose font changes with the screen (16 px on a phone) sets its line height in px so its height does not change with it (the Local AI composer: 22 px line, 40 px field and button).
- A block of joined controls (zoom buttons, a button with a select docked to it, a field with a copy button, tabs) is one shape:
  - the block has the outline, the outer radius and the shadow; it clips its content (`overflow: hidden`)
  - the parts inside have `border-radius: 0`, no border of their own and no shadow; a 1 px hairline (`--border`) separates them
  - sides that touch are straight; never two rounded corners facing each other
  - every part has the same height, and blocks stacked in a column have the same width and the same left edge (map blocks: 34 px buttons, 36 px with the outline)
- Watch out: in `styles.css` every bare `<button>` gets the full button look (`button, .btn { ... }`: radius, border, shadow, centred content). A custom button that is part of something else (a row, a tile, a part of a block, a link in text) must reset what it does not want: `border`, `border-radius`, `box-shadow`, `background`, `display`, `text-align`.
- Third-party widgets (MapLibre controls and popups) ship their own CSS that loads after ours. Restyle them to these rules in `styles.css`; their selectors have the same weight, so the overrides need `!important`. Check the result in the browser, not in the stylesheet.
- Borders are 1 px hairlines: `--border` inside a surface, `--border-strong` around floating things and controls.
- Shadows are soft and only on things that float (`--shadow`, `--shadow-lg` for dialogs and popups).

## 6. Layout and spacing

- Spacing steps: 4, 6, 8, 12, 16 px. Gaps between cards 12 px (`--card-gap`). Floating elements sit 12 px from the edge of their area.
- The page margin is one value on all four sides and on every page: `--page-pad` (20 px, 12 px on a phone). A page with a head bar (`page fill edge`) gives the same margin to its scrolling content (`page-scroll`); its content adds no margin of its own. Lists and maps that run edge to edge under a head bar have none.
- Pages are a column of cards. Full-height tools (map, console, chat) fill the page and put their controls on top as floating elements.
- Everything must fit 1280×720 without the browser scrolling sideways. Windows and dialogs never grow taller than the screen: their body scrolls, head and foot stay.
- Phone (narrow) layout: grids collapse to one or two columns, side windows become bottom sheets, button labels may hide if the icon and tooltip are enough. The tabs of a page head become a menu on the title's line (`Tabs phoneMenu`: the current tab as text with a chevron, the others in a list under it; Journal's source filter is a `TabMenu` in its head).

## 7. Components

- Sidebar badges: one per item. A coloured count means something needs the owner (green unread, blue an answer of the Local AI not read yet, amber new, red an emergency or an alert); gray is a plain count of what is live (aircraft heard now). The coloured one wins.
- A click on a sidebar item always closes the phone drawer; on the section one is already in it goes back to the section's start (its address, first tab, nothing open: `goSectionHome` builds the page and the node / aircraft windows anew). The Console is the exception: its shell stays.
- Use the shared components (`Button`, `Card`, `Dialog`, `Tabs`, `Switch`, `Field`, `Badge`, `Meter`, `Empty`, `Notice`) before writing new markup. If something is needed twice, it becomes a component.
- Icons: one icon per concept, from the `ICONS` map in `components/Icon.tsx` (Lucide, 1.75 stroke). The same thing has the same icon everywhere. An icon-only button has an `aria-label` and a `title`.
- Buttons: default (outline), `primary` (ink, one per view), `ghost` (close and other quiet actions), `danger` (confirmation only), `start` (green: the explicit start of every service that takes the SDR dongle: in the head bar where its Stop is while it runs (SDR), or in the bar that says the section is off (`ServiceOffBar`: ADS-B, Sensors, NOAA)). A button that is on shows it with `aria-pressed` and the primary look.
- Button sizes (the user's rule 2026-12-23): `Button` decides them, pages do not. All buttons of one size have one height (`--btn-h`: 32 px, `sm` 26 px; on a phone 34 and 30 px), whether they hold an icon, words or both, and buttons on one line are of one size. A button with only an icon is a square (`Button` sets `.icon-only`) and is never stretched; only buttons with words may fill a row. A special button sets `--btn-h`, never a width and a height. Where a phone hides the words (`.tool-label`) the button becomes such a square.
- Help next to a thing (what a setting or a value means): `HelpButton` (`components/HelpButton.tsx`): a small `help` icon button that opens a card (`Popover`, `info-pop`) with a heading and whatever facts it is given. Example: `PrecisionHelp` next to each channel in Mesh > Settings > Channels. Not a long `title` tooltip, not a hint line that makes a bar wrap.
- Lists: rows with a hairline between them; the row itself is the click target; secondary actions are small buttons at the right end.
- A field with a button docked to its right (a name and its Save with the `save` icon) is one control: `.input-join`, the touching sides straight, no label above it when the window says what it is (a `title` and an `aria-label` instead).
- Charts: two values of one thing (temperature and humidity) share one chart, a scale on each side (`LineSpec.right`, the series with `axis: 1`); each axis's labels take the colour of its line. Three or more values get a chart each.
- Forms: label above the field, hint below, the error next to what caused it. Settings (a list of things to switch or set, not a form to fill) are lines: `SettingRow`, the name and a one-line hint on the left, the control on the right; on/off is a `Switch`, never a checkbox; the unit sits inside the field; a value changed and not saved is marked.

## 8. Feedback

- Busy: `Button busy` is the one look of an action in progress. The button is disabled (not faded like an unusable one) and a turning `loading` spinner takes the place of its icon (`icon`, or an `Icon` that is the whole content); a text-only button gets the spinner before its text. No other "…" or cursor-only signs.

- Loading: draw what is known ahead at once (the window, its head, the labels and the order of the fields, the layout of the charts) and put a `Skeleton` (`components/ui.tsx`) only where a value will come, about as wide as the value: nothing jumps when the data arrives. `orSkeleton(value, width)` gives the value or its skeleton; `Skeleton block` stands for an area; a chart without data is its own skeleton (`.chart-wait`). A spinner or "Loading…" text is for a whole pane whose shape is not known yet.

- Every action answers. Quick result: a notification. Running: the button shows it is busy. Failed: a notification with the reason, in words the user can act on.
- Notifications: `useNotify()` or `useToast()` from `components/ui.tsx`. One stack, bottom right, at most four. Success leaves after a few seconds; errors stay longer; things that must not be missed (alert, low battery) stay until closed and give way last. Over an open dialog the stack is shown inside it. One optional action per notification.
- A message about the page itself (a service is off, something is not set up) is a `Notice`, in one of two looks: a card on pages with a margin, or `bar` on full-screen pages (`page fill edge`, like Mesh and ADS-B): a strip the whole width under the head bar, no margin, no rounded corners. Its action (`action`, one button) sits on the right, centred on the title and text.
- Background events (a mesh message, an alert, low battery) are raised in one place, `components/HubNotifications.tsx`, and not for what the open page already shows.
- Questions before destructive or disruptive actions go through `useConfirm()`. Never `window.confirm` or `window.alert`.
- Empty states say what is missing and what to do about it. When an empty state stands in for a whole pane (a list, a log, a map with nothing on it), it sits in the middle of that pane, vertically too, not under the head: `<div className='intro'><Empty>…</Empty></div>` in a flex column (a scrolling pane gets `page-scroll column`). `Empty inline` is for a small empty part inside a card or a window.

## 9. The map

- The map fills the page. Controls float over it in fixed places:
  - top left: status chip, then the zoom block, then the drawing block
  - top right: tool buttons and the window they open
  - bottom left: scale bar; bottom centre: the bar of the tool in use
- The pointer is a crosshair: a click asks "what is here". Dragging shows the grab hand.
- Each kind of thing on the map has its own colour (`COLORS` in `map/colors.ts`); no two layers share one. The same colour is used for its dot in lists and legends.
- Marks have an edge (white or black, by basemap) so they read on any map, light, dark or a photo. Labels have a halo.
- A popup is a small card anchored to the place: title, figures, at most a few actions.
- No attribution control on the screen (private device). Credits for map data are in `README.md` ("Credits").

## 10. Words

- English, short, plain. Say what a thing is and what happens: "Stored while browsing only", not "Caching policy restricted".
- Buttons are verbs ("Download", "Save", "Record"). No "OK" where a verb fits.
- No em dashes in UI text. Use a colon, a comma or a new sentence.
- The same thing has one name everywhere (for example "Saved location" on the map and in Settings).

## 11. Accessibility and motion

- Everything works from the keyboard; focus is visible (`:focus-visible`).
- Text contrast at least 4.5:1, control edges and meaningful marks at least 3:1, in both themes.
- Motion is short (about 0.2 s) and only explains a change. `prefers-reduced-motion` turns it off.
- State is never shown by colour alone: add a word, an icon or a shape.

## 12. Before shipping a UI change

1. Light and dark theme both look right.
2. Fits 1280×720; check the phone width if the page is used there.
3. Only tokens and shared components; radii follow section 5. Joined controls: square inside, one outline, same sizes.
4. Every action gives feedback; errors are readable.
5. Screenshot from the device (see `CLAUDE.md`) or the headless browser, not just the build passing.

## 13. Sensor types

Every sensor the Sensors logger hears has a type (`kind` from `hub/sensorsdb.py`). Each type has one colour, the same on the map (dots along a track) and on the Sensors page (the type chip in the table and the log, the dots of the Types filter). The values live in `SENSOR_COLORS` (`frontend/src/map/colors.ts`): map paint, so raw hex is allowed there; pages take them from there, never repeat them.

| Type (`kind`) | Label | Colour |
| --- | --- | --- |
| `tpms` | Tire pressure | `#d4a72c` gold |
| `weather` | Weather | `#c026d3` magenta |
| `security` | Alarm | `#6366f1` indigo |
| `remote` | Remote | `#84cc16` lime |
| `meter` | Meter | `#06b6d4` cyan |
| `other` | Other | `#db2777` pink |

- The colour is never alone: the chip (`KindChip` in `pages/sensors/KindChip.tsx`) is a dot and the word, on a neutral `--surface-2` chip, so it reads in both themes.
- These are not status colours: an Alarm sensor is not an alarm. Do not use red, green or amber for a type.
- A new type gets a colour here and in `SENSOR_COLORS` at the same time, far from the others and from the map layers in `COLORS`.

