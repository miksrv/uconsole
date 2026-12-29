#!/usr/bin/python3
"""uConsole Hub desktop widget.

A card on the desktop layer (wlr-layer-shell, labwc) in the system's look (the panel's grey, the windows' corners, the system font): how to reach the hub from
another device, the hotspot switch with its QR code, messages, alerts, the track, services, power.
All data comes from the hub API on localhost (local requests need no password).

It is also the device's notifier: one request to the hub waits for the next journal event worth telling
(a mesh message, a NOAA alert, an aircraft emergency, low battery...), shows it as a desktop notification and
plays its sound through the speakers unless the output is muted. That request sleeps in the kernel, so it
runs with the screen off too, when the card itself asks for nothing.
"""

import array
import ctypes
import json
import math
import os
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path

import gi

gi.require_version('Gtk', '3.0')
gi.require_version('GtkLayerShell', '0.1')
from gi.repository import Gdk, GdkPixbuf, Gio, GLib, Gtk, GtkLayerShell, Pango  # noqa: E402

HUB = 'http://127.0.0.1'
# Idle cost matters more than freshness here: a click refreshes at once anyway
REFRESH_SECONDS = 10
BACKLIGHT = '/sys/class/backlight/backlight@0/brightness'
APP_COMMAND = ['/usr/local/bin/uconsole-hub-app']
_LIBC = ctypes.CDLL(None)
HOTSPOT_URL = 'http://10.42.0.1'
WIDTH = 304
# Sounds are made once per login into RAM: no sound files in the repo
SOUND_DIR = Path(os.environ.get('XDG_RUNTIME_DIR', '/tmp')) / 'uconsole-hub-sounds'
SOUND_RATE = 22050
NEWS_WAIT = 50          # seconds the hub holds the request for the next event
NOTIFICATIONS = ('org.freedesktop.Notifications', '/org/freedesktop/Notifications', 'org.freedesktop.Notifications')

# The look of the system, not of the hub's pages (the user, 2026-12-29): the panel's grey, the windows' corner
# radius, the system font (Inter), neutral greys. The state colours and the pills are the hub's dark tokens, the
# same the desktop icons are drawn with: when one of those changes in frontend/src/styles.css, change it here too.
CSS = b"""
* { font-family: "Inter", "PibotoLt", sans-serif; }
.card {
    background-color: rgba(61, 62, 63, 0.97);
    border: 1px solid #5a5b5d;
    border-radius: 5px;
    padding: 13px 14px;
    color: #e4e4e7;
    font-size: 9.5pt;
}
.title { font-weight: 600; font-size: 11pt; }
.dim { color: #a2a2a8; }
.small { font-size: 8.5pt; }
.text2 { color: #c8c8cf; }
.strong { font-weight: 600; }
.link { color: #a9b6f5; font-weight: 600; }
.eyebrow { color: #a2a2a8; font-size: 7pt; letter-spacing: 1.5px; margin-top: 8px; }
.green { color: #6cc784; }
.amber { color: #e5a35f; }
.red { color: #ef8a80; }
.gray { color: #a2a2a8; }
.blue { color: #a9b6f5; }
.pill { border-radius: 999px; padding: 0 8px; font-size: 8.5pt; background-color: #4b4c4e; color: #c8c8cf; }
.pill.green { background-color: #1b2f22; color: #6cc784; }
.pill.amber { background-color: #352617; color: #e5a35f; }
.pill.red { background-color: #3a1f1c; color: #ef8a80; }
.pill.blue { background-color: #1f2440; color: #93a3f2; }
.qr { background-color: #ffffff; border-radius: 5px; padding: 5px; }
separator { background-color: #525355; min-height: 1px; margin: 6px 0 0 0; }
button {
    padding: 1px 9px; min-height: 0; min-width: 0;
    background-image: none; background-color: #4b4c4e;
    border: 1px solid #636466; border-radius: 5px; box-shadow: none; text-shadow: none;
    color: #e4e4e7; font-size: 9pt;
}
button:hover { background-color: #58595b; }
button:disabled { color: #8a8a90; }
button.primary { background-color: #e4e4e7; border-color: #e4e4e7; color: #1d1d1f; font-weight: 600; }
button.primary:hover { background-color: #cfcfd4; }
button.row { background-color: transparent; border-color: transparent; padding: 1px 0; }
button.row:hover { background-color: #4b4c4e; }
switch {
    min-width: 34px; min-height: 18px; border-radius: 999px;
    background-image: none; background-color: #4b4c4e; border: 1px solid #7c7d80; box-shadow: none;
}
switch:checked { background-color: #6cc784; border-color: #6cc784; }
switch slider {
    min-width: 14px; min-height: 14px; margin: 1px; border-radius: 999px;
    background-image: none; background-color: #b4b4ba; border: none; box-shadow: none;
}
switch:checked slider { background-color: #1d1d1f; }
switch image { color: transparent; }
"""

STATE = {
    'running': ('Running', 'green'), 'stopped': ('Stopped', ''), 'starting': ('Starting', 'blue'),
    'stopping': ('Stopping', 'blue'), 'partial': ('Partial', 'amber'), 'failed': ('Failed', 'red'),
}
TONES = ('green', 'amber', 'red', 'blue', 'gray')

# The section icons the desktop shows, next to the services' names. Small enough not to make a row taller.
ICON_DIR = '/usr/share/uconsole-hub/icons'
ICON_SIZE = 16
SERVICE_ICONS = {'meshtastic': 'mesh', 'noaa': 'noaa', 'adsb': 'adsb', 'sdr': 'sdr', 'sensors': 'sensors',
                 'sondes': 'sondes', 'ollama': 'ai'}
_icons: dict[str, GdkPixbuf.Pixbuf | None] = {}


def icon(name: str) -> Gtk.Image:
    """A section's icon; an empty place of the same size when the file is missing, so the names stay in a column."""
    if name not in _icons:
        try:
            _icons[name] = GdkPixbuf.Pixbuf.new_from_file_at_size(f'{ICON_DIR}/{name}.svg', ICON_SIZE, ICON_SIZE)
        except GLib.Error:
            _icons[name] = None
    image = Gtk.Image.new_from_pixbuf(_icons[name]) if _icons[name] else Gtk.Image()
    image.set_size_request(ICON_SIZE, ICON_SIZE)
    image.set_valign(Gtk.Align.CENTER)
    return image


def api(path: str, method: str = 'GET', body: dict | None = None):
    data = json.dumps(body).encode() if body is not None else None
    request = urllib.request.Request(HUB + path, method=method, data=data,
                                     headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=90 if method == 'POST' else 5) as response:
        return json.load(response)


def spawn(command: list[str]) -> subprocess.Popen:
    """Start a program and forget it: a thread waits for its end, so it does not stay as a zombie."""
    child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    threading.Thread(target=child.wait, daemon=True).start()
    return child


def _retry(seconds: int) -> str:
    # swayidle says each thing once per idle period, and the hub may be restarting just then
    return f'--retry 20 --retry-delay 1 --retry-all-errors --retry-max-time {seconds}'


def _idle_command(what: str) -> str:
    # above all "resume" must not be lost, or no key wakes the screen
    return (f"curl -s -m 5 {_retry(40 if what == 'resume' else 15)} -o /dev/null -H 'Content-Type: application/json' "
            f"-d '{{\"idle\":\"{what}\"}}' {HUB}/api/display")


def _die_with_parent() -> None:
    # PR_SET_PDEATHSIG = 1: the child gets SIGTERM when the widget ends, however it ends
    _LIBC.prctl(1, signal.SIGTERM)


# The lock screen when idle: swaylock's ring (the user, 2026-12-29, after seeing both: the ring here, the login
# window at the boot), in the system's greys, always shown so a dark screen says it waits for the password.
# Ctrl+Alt+L is the system's own key and shows Raspberry Pi's other look of the same program (`swaylock -p`).
# One at a time. It asks for the desktop user's password (PAM), not the hub's.
LOCK_COMMAND = ('pgrep -x swaylock >/dev/null || swaylock -f -c 1d1d1f --font Inter --indicator-idle-visible --indicator-radius 60 '
                '--ring-color 5a5b5d --inside-color 26262a --line-color 00000000 --separator-color 00000000 --text-color e4e4e7 '
                '--key-hl-color 93a3f2 --bs-hl-color e5a35f --ring-clear-color e5a35f --inside-clear-color 26262a --text-clear-color e4e4e7 '
                '--ring-ver-color 93a3f2 --inside-ver-color 26262a --text-ver-color e4e4e7 '
                '--ring-wrong-color ef8a80 --inside-wrong-color 26262a --text-wrong-color ef8a80')


def _lock_if_due() -> str:
    # the hub says no while something on the screen is watched (hub/display.py, lock_due)
    asked = (f"curl -s -m 5 {_retry(15)} -H 'Content-Type: application/json' -d '{{\"idle\":\"lock\"}}' {HUB}/api/display")
    return f"case \"$({asked})\" in *'\"lockNow\":true'*) {LOCK_COMMAND} ;; esac"


def start_idle_timer(minutes: int, lock_minutes: int) -> subprocess.Popen:
    """swayidle of this session: after `minutes` without a key or the trackball it tells the hub, which turns the
    screen off, and tells it again at the next input. The hub decides what that means (hub/display.py).
    After `lock_minutes` it locks the screen, if the hub agrees. 0 = without that timer."""
    timers = []
    if minutes > 0:
        timers += ['timeout', str(minutes * 60), _idle_command('off'), 'resume', _idle_command('resume')]
    if lock_minutes > 0:
        timers += ['timeout', str(lock_minutes * 60), _lock_if_due()]
    child = subprocess.Popen(['swayidle', '-w', *timers],
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             preexec_fn=_die_with_parent)
    threading.Thread(target=child.wait, daemon=True).start()
    return child


def optional(path: str):
    try:
        return api(path)
    except (urllib.error.URLError, OSError, ValueError):
        return None


def error_text(e: Exception) -> str:
    if isinstance(e, urllib.error.HTTPError):
        try:
            return json.load(e).get('detail', str(e))
        except ValueError:
            pass
    return str(e)


def one_line(text: str) -> str:
    """What came by radio, without its line breaks: each would make the card taller."""
    return ' '.join(text.split())


def label(text: str = '', css: str = '', xalign: float = 0.0) -> Gtk.Label:
    widget = Gtk.Label(label=text, xalign=xalign)
    widget.set_ellipsize(Pango.EllipsizeMode.END)
    for cls in css.split():
        widget.get_style_context().add_class(cls)
    return widget


def set_tone(widget: Gtk.Widget, tone: str) -> None:
    """One of the state colours on a label or pill (empty: the default)."""
    style = widget.get_style_context()
    for cls in TONES:
        style.remove_class(cls)
    if tone:
        style.add_class(tone)


def button(text: str, on_click, css: str = '', tip: str = '') -> Gtk.Button:
    widget = Gtk.Button(label=text)
    for cls in css.split():
        widget.get_style_context().add_class(cls)
    if tip:
        widget.set_tooltip_text(tip)
    widget.connect('clicked', lambda *_: on_click())
    return widget


def row(*start: Gtk.Widget, end: Gtk.Widget | None = None) -> Gtk.Box:
    """Widgets from the left, the first one takes the free width; one widget at the right edge."""
    box = Gtk.Box(spacing=8)
    for index, widget in enumerate(start):
        box.pack_start(widget, index == 0, index == 0, 0)
    if end is not None:
        end.set_valign(Gtk.Align.CENTER)
        box.pack_end(end, False, False, 0)
    return box


class Toggle(Gtk.Switch):
    """A switch that tells a click from a state set by a refresh."""

    def __init__(self, on_toggle):
        super().__init__()
        self._quiet = False
        self._on_toggle = on_toggle
        self.connect('state-set', self._changed)

    def _changed(self, _switch, state: bool) -> bool:
        if not self._quiet:
            self._on_toggle(state)
        return False

    def show_state(self, on: bool) -> None:
        self._quiet = True
        self.set_active(on)
        self._quiet = False


class Widget(Gtk.Window):
    def __init__(self):
        super().__init__(title='uConsole Hub widget')
        self.busy: set[str] = set()
        self.links: dict[int, str] = {}     # notification id -> hub page it opens
        # the siren of each alert notification still open: closing one silences its own
        self.sirens: dict[int, subprocess.Popen] = {}
        self.loading = False
        self.track_state = None
        self.join_window: Gtk.Window | None = None
        self.hotspot_state_data: dict | None = None
        self.offline = False
        self.hotspot_on = False
        # the screen's idle timer: ((minutes to off, minutes to lock) it was started with, swayidle)
        self.idle_minutes = (0, 0)
        self.idle_timer: subprocess.Popen | None = None

        GtkLayerShell.init_for_window(self)
        GtkLayerShell.set_namespace(self, 'uconsole-widget')
        GtkLayerShell.set_layer(self, GtkLayerShell.Layer.BOTTOM)
        GtkLayerShell.set_anchor(self, GtkLayerShell.Edge.TOP, True)
        GtkLayerShell.set_anchor(self, GtkLayerShell.Edge.RIGHT, True)
        GtkLayerShell.set_margin(self, GtkLayerShell.Edge.TOP, 12)
        GtkLayerShell.set_margin(self, GtkLayerShell.Edge.RIGHT, 12)
        GtkLayerShell.set_keyboard_mode(self, GtkLayerShell.KeyboardMode.NONE)

        # transparent window, the card draws its own background
        visual = self.get_screen().get_rgba_visual()
        if visual:
            self.set_visual(visual)
        self.set_app_paintable(True)

        provider = Gtk.CssProvider()
        provider.load_from_data(CSS)
        Gtk.StyleContext.add_provider_for_screen(
            Gdk.Screen.get_default(), provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3)
        card.get_style_context().add_class('card')
        card.set_size_request(WIDTH, -1)
        self.add(card)

        def add(widget: Gtk.Widget) -> Gtk.Widget:
            card.pack_start(widget, False, False, 0)
            return widget

        def section(name: str) -> None:
            add(Gtk.Separator())
            add(label(name.upper(), 'eyebrow'))

        # head: the device, whether the hub answers, the hub window
        self.title = label('uConsole', 'title')
        self.status = label('Connecting…', 'dim small')
        head = Gtk.Box(orientation=Gtk.Orientation.VERTICAL)
        head.pack_start(self.title, False, False, 0)
        head.pack_start(self.status, False, False, 0)
        add(row(head, end=button('Open hub', lambda: spawn(APP_COMMAND), 'primary',
                                 'Open the hub on this screen')))

        # web access: where a phone or laptop opens the hub
        section('Web access')
        self.network = label('', 'text2')
        self.url = label('', 'link')
        add(self.network)
        add(self.url)
        self.hotspot = label('Hotspot', 'strong')
        self.hotspot_state = label('', 'pill')
        self.hotspot_switch = Toggle(self.toggle_hotspot)
        self.hotspot_switch.set_tooltip_text('Wi-Fi hotspot for the field: the phone joins it and opens the hub')
        # while the hotspot is on the two lines above name its network and address, and this button opens
        # the QR codes in a window of their own: the card keeps its height
        self.qr_button = button('QR', self.show_join, tip='QR codes: join the hotspot and open the hub')
        self.qr_button.set_valign(Gtk.Align.CENTER)
        self.qr_button.set_no_show_all(True)
        hotspot_row = row(self.hotspot, self.hotspot_state, end=self.hotspot_switch)
        hotspot_row.pack_end(self.qr_button, False, False, 0)
        add(hotspot_row)

        # activity: each line opens its page in the hub
        section('Activity')
        self.mesh = label('Mesh: …')
        add(self.page_row(self.mesh, '#/mesh'))
        self.alerts = label('Alerts: …', 'dim')
        self.alerts_page = '#/noaa'
        add(self.page_row(self.alerts, lambda: self.alerts_page))
        self.track = label('Track: …', 'text2')
        self.track_button = button('Record', self.toggle_track)
        add(row(self.page_row(self.track, '#/map'), end=self.track_button))

        section('Services')
        self.services_box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=3)
        add(self.services_box)

        # power: the panel already shows the battery icon, here is what it does not (time left, watts)
        # and the saver for the backpack: the hub keeps working with the screen off
        section('Power')
        self.battery = label('', 'text2')
        self.saver_switch = Toggle(self.toggle_saver)
        self.saver_switch.set_tooltip_text('Power saver: slower CPU, Bluetooth and screen off')
        saver = label('Power saver', 'dim small')
        saver.set_valign(Gtk.Align.CENTER)
        power = row(self.battery, end=self.saver_switch)
        power.pack_end(saver, False, False, 0)
        add(power)

        self.error = label('', 'amber small')
        self.error.set_line_wrap(True)
        self.error.set_ellipsize(Pango.EllipsizeMode.NONE)
        self.error.set_no_show_all(True)
        add(self.error)

        self.show_all()
        self.refresh()
        GLib.timeout_add_seconds(REFRESH_SECONDS, self.tick)
        self.start_notifier()

    # notifications -----------------------------------------------------------

    def start_notifier(self):
        try:
            self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        except GLib.Error as e:
            print(f'no session bus, no notifications: {e}', flush=True)
            return
        for name, handler in (('ActionInvoked', self.on_action), ('NotificationClosed', self.on_closed)):
            self.bus.signal_subscribe(NOTIFICATIONS[0], NOTIFICATIONS[2], name, NOTIFICATIONS[1], None,
                                      Gio.DBusSignalFlags.NONE, handler)
        threading.Thread(target=self.follow_news, daemon=True).start()

    def follow_news(self):
        """One request that the hub answers when there is something to tell. What is in the journal when the
        widget starts is not news."""
        for name in SOUNDS:
            sound_file(name)
        # `passing`: the cursor of what the hub tells without recording it (a hazard far away, an advisory)
        after = passing = None
        while True:
            try:
                query = f'?wait={NEWS_WAIT}' + (f'&after={after}&passing={passing or 0}' if after is not None else '')
                with urllib.request.urlopen(f'{HUB}/api/journal/news{query}', timeout=NEWS_WAIT + 20) as response:
                    news = json.load(response)
                events, after, passing = news['events'], news['last'], news.get('passingLast')
            except Exception:          # also an answer cut short: this thread must not end
                time.sleep(10)     # the hub restarts (a deploy) or is not up yet
                continue
            played: set[str] = set()   # several messages at once ring once, as in the browser
            for event in events:
                try:
                    self.tell(event, event.get('sound') not in played)
                    played.add(event.get('sound'))
                except Exception as e:
                    print(f'notification failed: {e}', flush=True)

    def tell(self, event: dict, play: bool = True):
        alert = event['level'] == 'alert'
        result = self.bus.call_sync(
            *NOTIFICATIONS, 'Notify',
            GLib.Variant('(susssasa{sv}i)', (
                'uConsole Hub', 0, 'dialog-warning' if event['level'] in ('warning', 'alert') else 'dialog-information',
                event['title'], GLib.markup_escape_text(event.get('text') or ''),
                ['default', 'Open'] if event.get('link') else [],
                # critical stays until closed; the rest leaves by itself
                {'urgency': GLib.Variant('y', 2 if alert else 1)}, -1)),
            GLib.VariantType('(u)'), Gio.DBusCallFlags.NONE, 5000, None)
        note = result.unpack()[0]
        if event.get('link'):
            self.links[note] = event['link']
        sound = event.get('sound')
        if play and sound in SOUNDS and not output_muted():
            player = spawn(['pw-play', sound_file(sound)])
            if sound == 'siren':
                self.sirens[note] = player

    def on_action(self, _bus, _sender, _path, _interface, _signal, parameters):
        link = self.links.get(parameters.unpack()[0])
        if link:
            spawn(APP_COMMAND + [link])

    def on_closed(self, _bus, _sender, _path, _interface, _signal, parameters):
        """Closing the alert's notification silences its siren."""
        note = parameters.unpack()[0]
        self.links.pop(note, None)
        player = self.sirens.pop(note, None)
        if player and player.poll() is None:
            player.terminate()

    def page_row(self, child: Gtk.Label, page) -> Gtk.Button:
        """`page`: a hub address, or a function that gives the one to open now."""
        widget = Gtk.Button()
        widget.set_relief(Gtk.ReliefStyle.NONE)
        widget.get_style_context().add_class('row')
        widget.connect('clicked', lambda *_: spawn(APP_COMMAND + [page() if callable(page) else page]))
        widget.add(child)
        return widget

    # data -------------------------------------------------------------------

    def refresh(self) -> bool:
        # one reading at a time: a slow hub (a deploy, a busy CPU) must not pile up threads
        if not self.loading:
            self.loading = True
            threading.Thread(target=self._read, daemon=True).start()
        return True

    def _read(self):
        try:
            self._load()
        finally:
            self.loading = False

    def tick(self) -> bool:
        """The periodic refresh. With the screen off (backpack) nobody reads the card: ask for nothing."""
        try:
            with open(BACKLIGHT) as f:
                dark = f.read().strip() == '0'
        except OSError:
            dark = False
        if not dark:
            self.refresh()
        return True

    def _load(self):
        try:
            system, services = api('/api/system'), api('/api/services')
        except (urllib.error.URLError, OSError, ValueError) as e:
            GLib.idle_add(self.render_offline, str(e))
            return
        GLib.idle_add(self.render, system, services)
        GLib.idle_add(self.render_power, optional('/api/power'))
        GLib.idle_add(self.render_hotspot, optional('/api/hotspot'))
        GLib.idle_add(self.render_mesh, optional('/api/mesh/status'))
        GLib.idle_add(self.render_alerts, optional('/api/alerts/status'), optional('/api/hazards/status'))
        GLib.idle_add(self.render_track, optional('/api/tracks/current'))

    def call(self, what: str, path: str, body: dict | None = None, after=None):
        """POST in the background; an error is shown on the card, then everything is read again."""
        def work():
            try:
                api(path, method='POST', body=body if body is not None else {})
                GLib.idle_add(self.show_error, None)
            except (urllib.error.URLError, OSError, ValueError) as e:
                GLib.idle_add(self.show_error, f'{what}: {error_text(e)}')
            if after:
                GLib.idle_add(after)
            self.refresh()
        threading.Thread(target=work, daemon=True).start()

    def control(self, service_id: str, action: str):
        self.busy.add(service_id)
        self.call(f'{service_id} {action}', f'/api/services/{service_id}/{action}',
                  after=lambda: self.busy.discard(service_id))

    def toggle_track(self):
        self.track_button.set_sensitive(False)
        self.call('track', f"/api/tracks/{'stop' if self.track_state else 'start'}",
                  after=lambda: self.track_button.set_sensitive(True))

    def toggle_hotspot(self, on: bool):
        self.hotspot_switch.set_sensitive(False)
        self.hotspot_state.set_text('Starting…' if on else 'Stopping…')
        set_tone(self.hotspot_state, 'blue')
        self.busy.add('hotspot')
        self.call('hotspot', '/api/hotspot', {'on': on}, after=lambda: self.busy.discard('hotspot'))

    def toggle_saver(self, on: bool):
        self.saver_switch.set_sensitive(False)
        self.busy.add('saver')
        self.call('power saver', '/api/power/saver', {'on': on}, after=lambda: self.busy.discard('saver'))

    # view -------------------------------------------------------------------

    def show_error(self, text: str | None):
        if text:
            self.error.set_text(text)
            self.error.show()
        else:
            self.error.hide()

    def render_offline(self, reason: str):
        self.status.set_text('● Hub not responding')
        set_tone(self.status, 'red')
        self.offline = True
        self.show_error(reason)

    def render(self, system, services):
        self.title.set_text(system['hostname'])
        self.status.set_text(f"● Live · up {uptime_text(system['uptime'])}")
        set_tone(self.status, 'green')
        if self.offline:
            self.offline = False
            self.show_error(None)

        wifi = system['network'].get('wifi') or {}
        self.addresses = [a for i in system['network']['interfaces'] if i['up']
                          for a in i['addresses'] if ':' not in a]
        if self.hotspot_on:
            self.render_access()
        elif wifi.get('ssid'):
            signal = f" · {wifi['signal']} dBm" if 'signal' in wifi else ''
            self.network.set_text(f"Wi-Fi {wifi['ssid']}{signal}")
        elif self.addresses:
            self.network.set_text('Connected')
        else:
            self.network.set_text('No network. Turn the hotspot on:')
        if not self.hotspot_on:
            self.url.set_text(f'http://{self.addresses[0]}' if self.addresses else '')
            self.url.set_visible(bool(self.addresses))
        self.render_services(services)

    def render_access(self):
        """The two Web access lines while the hotspot is on: its network with the password, and the hub's address there."""
        state = self.hotspot_state_data or {}
        self.network.set_text(f"Hotspot {state.get('ssid', '')} · {state.get('password', '')}")
        self.url.set_text(HOTSPOT_URL)
        self.url.show()

    def show_join(self):
        """The QR codes of the hotspot in a window over the desktop: one joins the phone, one opens the hub."""
        state = self.hotspot_state_data
        if self.join_window or not state or not state.get('on'):
            return
        window = Gtk.Window(title='uConsole Hub hotspot')
        GtkLayerShell.init_for_window(window)
        GtkLayerShell.set_namespace(window, 'uconsole-widget-qr')
        GtkLayerShell.set_layer(window, GtkLayerShell.Layer.OVERLAY)  # no anchors: the middle of the screen
        GtkLayerShell.set_keyboard_mode(window, GtkLayerShell.KeyboardMode.ON_DEMAND)
        visual = window.get_screen().get_rgba_visual()
        if visual:
            window.set_visual(visual)
        window.set_app_paintable(True)
        card = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=10)
        card.get_style_context().add_class('card')
        card.pack_start(row(label('Hotspot', 'title'), end=button('Close', window.destroy)), False, False, 0)
        codes = Gtk.Box(spacing=18)
        for step, payload, lines in (
                ('1. Join the Wi-Fi', wifi_qr(state['ssid'], state['password']), (state['ssid'], state['password'])),
                ('2. Open the hub', HOTSPOT_URL, (HOTSPOT_URL,))):
            column = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=4)
            column.pack_start(label(step, 'strong'), False, False, 0)
            image = Gtk.Image()
            image.get_style_context().add_class('qr')
            pixbuf = qr_pixbuf(payload, 220)
            if pixbuf:
                image.set_from_pixbuf(pixbuf)
            column.pack_start(image, False, False, 0)
            for line in lines:
                text = label(line, 'text2')
                text.set_selectable(True)
                column.pack_start(text, False, False, 0)
            codes.pack_start(column, False, False, 0)
        card.pack_start(codes, False, False, 0)
        window.add(card)
        window.connect('key-press-event', lambda _w, e: e.keyval == Gdk.KEY_Escape and window.destroy())
        window.connect('destroy', lambda *_: setattr(self, 'join_window', None))
        self.join_window = window
        window.show_all()

    def render_services(self, services):
        for child in self.services_box.get_children():
            self.services_box.remove(child)
        for service in services:
            if service.get('hidden') or service.get('widget') is False:
                continue  # run by the hub itself (the radio survey of a track), or left out of the card (the web console)
            self.services_box.pack_start(self.service_row(service), False, False, 0)
        self.services_box.show_all()

    def service_row(self, service: dict) -> Gtk.Box:
        state = service['state']
        text, tone = STATE.get(state, (state, ''))
        blocked = service.get('blockedBy') if state == 'stopped' else None
        if blocked:
            text, tone = f'In {blocked}', 'amber'
        elif state == 'stopped' and service.get('fallback') and not service.get('disabled'):
            text, tone = 'Paused', 'amber'
        problem = service.get('problem')
        if problem and not blocked:
            text, tone = 'Dongle', 'amber'
        pill = label(text, 'pill')
        set_tone(pill, tone)
        if problem:
            pill.set_tooltip_text(problem)

        busy = service['id'] in self.busy or state in ('starting', 'stopping')
        action = 'start' if state in ('stopped', 'failed') else 'stop'
        control = button('…' if busy else action.capitalize(),
                         lambda: self.control(service['id'], action),
                         tip=f'SDR dongle is used by {blocked}' if blocked else f"{action.capitalize()} {service['name']}")
        control.set_sensitive(not busy and not blocked)
        control.set_size_request(52, -1)
        line = row(label(service['name']), pill, end=control)
        mark = icon(SERVICE_ICONS.get(service['id'], ''))
        line.pack_start(mark, False, False, 0)
        line.reorder_child(mark, 0)
        return line

    def render_power(self, power):
        battery = (power or {}).get('battery')
        if not battery or battery.get('percent') is None:
            self.battery.set_text('Battery: no data')
            set_tone(self.battery, 'gray')
        else:
            percent = battery['percent']
            if battery.get('warning'):
                note = f"LOW · off at {battery['shutdownPercent']}%"
            elif battery['status'] == 'Discharging':
                left = battery.get('hoursLeft')
                note = f'{hours_text(left)} left' if left is not None else 'on battery'
                note += f" · {battery['wattsAverage']:.1f} W"
            else:
                note = 'charging' if battery['status'] == 'Charging' else 'on AC'
            self.battery.set_text(f'{percent}% · {note}')
            set_tone(self.battery, 'red' if percent <= 15 else 'amber' if percent <= 30 else '')

        saver = (power or {}).get('saver')
        if saver and 'saver' not in self.busy:
            self.saver_switch.show_state(bool(saver['on']))
            self.saver_switch.set_sensitive(True)
        if saver:
            self.set_idle_timer((int(saver.get('screenOffAfter') or 0), int(saver.get('lockAfter') or 0)))

    def set_idle_timer(self, minutes: tuple[int, int]):
        """Keeps swayidle in step with the times set on the Power page; both 0 = no timer, no process."""
        gone = self.idle_timer is not None and self.idle_timer.poll() is not None
        if minutes == self.idle_minutes and not gone:
            return
        if self.idle_timer is not None and not gone:
            self.idle_timer.terminate()
        self.idle_timer, self.idle_minutes = None, minutes
        if any(minutes):
            try:
                self.idle_timer = start_idle_timer(*minutes)
            except OSError as e:
                # no swayidle: asked again at the next change, not every 10 s
                print(f'idle timer: {e}', flush=True)

    def render_hotspot(self, state):
        if not state or not state.get('available'):
            self.hotspot_state.set_text('Not set up')
            set_tone(self.hotspot_state, '')
            self.hotspot_switch.set_sensitive(False)
            self.qr_button.hide()
            return
        if 'hotspot' not in self.busy:
            self.hotspot_switch.show_state(state['on'])
            self.hotspot_switch.set_sensitive(True)
            clients = state['clients']
            self.hotspot_state.set_text(f"{clients} client{'' if clients == 1 else 's'}" if state['on'] else 'Off')
            set_tone(self.hotspot_state, 'green' if state['on'] else '')
        was_on = self.hotspot_on
        self.hotspot_on = state['on']
        self.hotspot_state_data = state
        self.qr_button.set_visible(state['on'])
        if state['on']:
            self.render_access()
        else:
            if self.join_window:
                self.join_window.destroy()
            if was_on:
                self.network.set_text('Hotspot off: connecting…')
                self.url.hide()

    def render_mesh(self, mesh):
        set_tone(self.mesh, '')
        if not mesh or not mesh.get('connected'):
            self.mesh.set_text('Mesh: not connected')
            set_tone(self.mesh, 'amber')
            return
        last = mesh.get('last') or {}
        who = 'You' if last.get('direction') == 'out' else last.get('fromShort') or last.get('fromName') or ''
        if mesh['unread']:
            set_tone(self.mesh, 'green')
            self.mesh.set_text(one_line(f"Mesh: {mesh['unread']} new · {who}: {last.get('text', '')}"))
        elif last:
            self.mesh.set_text(one_line(f"Mesh: {who}: {last['text']}"))
        else:
            self.mesh.set_text('Mesh: listening, no messages yet')

    def render_alerts(self, status, hazards=None):
        """Like the Alerts card of the Overview: what the weather radio heard and, from the internet, what is
        near the device (an alert or a warning; advisories are left to the card)."""
        active = [a['name'] for a in (status or {}).get('active') or []]
        near = [h['title'] for h in (hazards or {}).get('near') or [] if h.get('level') in ('alert', 'warning')]
        names = active + near
        # the radio's alerts are on the NOAA page, the rest in the Alerts card of the Overview
        self.alerts_page = '#/' if near else '#/noaa'
        if names:
            more = f' (+{len(names) - 1})' if len(names) > 1 else ''
            self.alerts.set_text(f'ALERT: {names[0]}{more}')
            set_tone(self.alerts, 'red')
        elif not status:
            self.alerts.set_text('Alerts: no data')
            set_tone(self.alerts, 'gray')
        else:
            where = f"listening {status['frequency']:.3f} MHz" if status.get('watching') else 'not listening'
            self.alerts.set_text(f'Alerts: none · {where}')
            set_tone(self.alerts, 'gray')

    def render_track(self, track):
        self.track_state = track
        if track:
            km = track['distance'] / 1000
            minutes = int((time.time() - track['started']) // 60)
            gps = track.get('gps') or {}
            age = gps.get('fix_age')
            no_fix = age is None or age > 30
            clock = f'{minutes // 60}:{minutes % 60:02d}'
            # no room for both: without a fix the distance is not growing anyway
            self.track.set_text(f'Track: no GPS fix · {clock}' if no_fix and not track['points']
                                else f"Track: {km:.2f} km · {clock}{' · no fix' if no_fix else ''}")
            set_tone(self.track, 'amber' if no_fix else 'red')
            self.track_button.set_label('Stop')
        else:
            self.track.set_text('Track: not recording')
            set_tone(self.track, '')
            self.track_button.set_label('Record')


def output_muted() -> bool:
    """The speakers are muted (the panel's volume icon or the mute key): then nothing is played at all."""
    try:
        out = subprocess.run(['wpctl', 'get-volume', '@DEFAULT_AUDIO_SINK@'], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return False
    return 'MUTED' in out.stdout


# The same formulas, rate and level as the browser's (frontend/src/lib/sound.ts): a sound is the same on both.
SOUND_LEVEL = 0.7


def _notes(notes: list[tuple[float, float]], length: float, level: float) -> list[float]:
    """Sine notes (frequency, start) that ring out, mixed."""
    samples = [0.0] * int((max(start for _, start in notes) + length) * SOUND_RATE)
    for frequency, start in notes:
        first = int(start * SOUND_RATE)
        for i in range(int(length * SOUND_RATE)):
            t = i / SOUND_RATE
            samples[first + i] += level * min(1.0, t / 0.01) * math.exp(-t * 11) * math.sin(2 * math.pi * frequency * t)
    return samples


def _beeps(frequency: float, count: int, length: float, gap: float, level: float) -> list[float]:
    samples: list[float] = []
    n = int(length * SOUND_RATE)
    for _ in range(count):
        for i in range(n):
            edge = min(1.0, i / 200, (n - i) / 200)
            samples.append(level * edge * math.sin(2 * math.pi * frequency * i / SOUND_RATE))
        samples += [0.0] * int(gap * SOUND_RATE)
    return samples


def _siren(phrases: int, level: float) -> list[float]:
    """The US emergency alert attention signal (WEA / EAS, 47 CFR 10.520): 853 + 960 Hz together, a phrase of a
    2 s tone and two 1 s tones with 0.5 s between them; phrases 0.5 s apart. Both tones sit where the small
    speakers are loudest."""
    gap = [0.0] * int(0.5 * SOUND_RATE)

    def tone(seconds: float) -> list[float]:
        n = int(seconds * SOUND_RATE)
        return [level * min(1.0, i / 200, (n - i) / 200)
                * (math.sin(2 * math.pi * 853 * i / SOUND_RATE) + math.sin(2 * math.pi * 960 * i / SOUND_RATE)) / 2
                for i in range(n)]

    phrase = tone(2) + gap + tone(1) + gap + tone(1)
    samples: list[float] = []
    for k in range(phrases):
        samples += (gap if k else []) + phrase
    return samples


# message: two rising notes; mention: three (a reply to us or our name in a channel); warning: two beeps; siren:
# a real NOAA alert or a hazard near the device; notice: two falling notes, a lesser hazard or one far away
SOUNDS = {
    'message': lambda: _notes([(880, 0.0), (1319, 0.11)], 0.4, SOUND_LEVEL),
    'mention': lambda: _notes([(784, 0.0), (1047, 0.11), (1319, 0.22)], 0.4, SOUND_LEVEL),
    'notice': lambda: _notes([(659, 0.0), (494, 0.2)], 0.62, SOUND_LEVEL),
    'warning': lambda: _beeps(740, 2, 0.22, 0.13, SOUND_LEVEL),
    'siren': lambda: _siren(4, SOUND_LEVEL),
}
# a new version of the sounds gets new files: the old ones of this login are not played again
SOUND_VERSION = 4


def sound_file(name: str) -> str:
    path = SOUND_DIR / f'{name}-v{SOUND_VERSION}.wav'
    if not path.exists():
        SOUND_DIR.mkdir(parents=True, exist_ok=True)
        samples = SOUNDS[name]()
        # every sound peaks at the same level (overlapping notes and the siren's two tones add up)
        scale = SOUND_LEVEL / max(abs(v) for v in samples)
        data = array.array('h', (int(max(-1.0, min(1.0, v * scale)) * 32767) for v in samples))
        part = path.with_suffix('.part')
        with wave.open(str(part), 'wb') as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(SOUND_RATE)
            out.writeframes(data.tobytes())
        part.rename(path)
    return str(path)


def hours_text(value: float) -> str:
    h, m = divmod(round(value * 60), 60)
    return f'{h} h {m:02d} min' if h else f'{m} min'


def uptime_text(seconds: float) -> str:
    days, hours, minutes = int(seconds // 86400), int(seconds % 86400 // 3600), int(seconds % 3600 // 60)
    if days:
        return f'{days}d {hours}h'
    return f'{hours}h {minutes}m' if hours else f'{minutes}m'


def wifi_qr(ssid: str, password: str) -> str:
    def esc(s: str) -> str:
        for ch in '\\;,:"':
            s = s.replace(ch, '\\' + ch)
        return s
    return f'WIFI:T:WPA;S:{esc(ssid)};P:{esc(password)};;'


def qr_pixbuf(payload: str, size: int = 104):
    """QR code as a GdkPixbuf, via an SVG (python3-qrcode, no PIL needed)."""
    try:
        import io
        import qrcode
        import qrcode.image.svg
        from gi.repository import GdkPixbuf
        buf = io.BytesIO()
        qrcode.make(payload, image_factory=qrcode.image.svg.SvgPathFillImage, border=1).save(buf)
        loader = GdkPixbuf.PixbufLoader.new_with_type('svg')
        loader.set_size(size, size)
        loader.write(buf.getvalue())
        loader.close()
        return loader.get_pixbuf()
    except Exception as e:
        print(f'QR code failed: {e}', flush=True)
        return None


def main():
    Widget()
    Gtk.main()


if __name__ == '__main__':
    main()
