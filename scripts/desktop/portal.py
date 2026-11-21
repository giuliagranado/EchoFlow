"""Ubuntu Wayland worker. JSON lines on stdin/stdout; no shell commands."""
import base64
from io import BytesIO
import json
import os
import struct
import sys
import time
import uuid
import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

Gst.init(None)
BUS = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
RD = 'org.freedesktop.portal.RemoteDesktop'
SC = 'org.freedesktop.portal.ScreenCast'

BUTTONS = {'left': 272, 'right': 273, 'middle': 274}
SPECIAL_KEYS = {
    'enter': 0xff0d, 'tab': 0xff09, 'escape': 0xff1b, 'backspace': 0xff08,
    'delete': 0xffff, 'left': 0xff51, 'up': 0xff52, 'right': 0xff53, 'down': 0xff54,
    'home': 0xff50, 'end': 0xff57, 'control': 0xffe3, 'shift': 0xffe1, 'alt': 0xffe9,
    'space': 0x0020, ' ': 0x0020,
}

def resolve_keysym(k, canonicalize=False):
    if not isinstance(k, str):
        raise ValueError(f'Unsupported key: {k}')
    low = k.lower()
    if low in SPECIAL_KEYS:
        return SPECIAL_KEYS[low]
    if len(k) == 1:
        return ord(low if canonicalize else k)
    raise ValueError(f'Unsupported key: {k}')

def parse_capture_options(a, default_settle_ms=150):
    fmt = a.get('format', 'png')
    if fmt not in ('png', 'jpeg'):
        raise ValueError('format must be png or jpeg')
    quality = a.get('quality', 80)
    if isinstance(quality, bool) or not isinstance(quality, int) or not 1 <= quality <= 100:
        raise ValueError('quality must be an integer between 1 and 100')
    scale = a.get('scale', 1.0)
    if isinstance(scale, bool) or not isinstance(scale, (int, float)) or not 0 < scale <= 1:
        raise ValueError('scale must be > 0 and <= 1')
    settle_ms = a.get('settleMs', default_settle_ms)
    if isinstance(settle_ms, bool) or not isinstance(settle_ms, int) or not 0 <= settle_ms <= 5000:
        raise ValueError('settleMs must be an integer between 0 and 5000')
    return fmt, quality, float(scale), settle_ms

def encode_image(data, orig_w, orig_h, fmt='png', quality=80, scale=1.0):
    if fmt == 'png' and scale == 1.0:
        return data, orig_w, orig_h
    from PIL import Image
    img = Image.open(BytesIO(data))
    out_w, out_h = orig_w, orig_h
    if scale != 1.0:
        out_w = max(1, int(round(orig_w * scale)))
        out_h = max(1, int(round(orig_h * scale)))
        if (out_w, out_h) != img.size:
            img = img.resize((out_w, out_h), Image.Resampling.BILINEAR)
    buf = BytesIO()
    if fmt == 'jpeg':
        if img.mode != 'RGB':
            img = img.convert('RGB')
        img.save(buf, format='JPEG', quality=quality)
    else:
        img.save(buf, format='PNG')
    return buf.getvalue(), out_w, out_h

class Desktop:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.session = None
        self.monitors = []
        self.selected = 0
        self.fd = None
        self.held_buttons = set()
        self.held_keys = []

    def call(self, interface, method, signature, args, path=PATH):
        return self.bus.call_sync(BUS, path, interface, method, GLib.Variant(signature, args),
                                  None, Gio.DBusCallFlags.NONE, 5000, None).unpack()

    def request(self, interface, method, signature, args):
        token = 'echoflow_' + uuid.uuid4().hex
        args[-1]['handle_token'] = GLib.Variant('s', token)
        sender = self.bus.get_unique_name()[1:].replace('.', '_')
        path = PATH + '/request/' + sender + '/' + token
        loop, response = GLib.MainLoop(), []
        def received(*signal):
            response.append(signal[-2].unpack())
            loop.quit()
        subscription = self.bus.signal_subscribe(BUS, 'org.freedesktop.portal.Request', 'Response',
                                                path, None, Gio.DBusSignalFlags.NONE, received, None)
        timer = GLib.timeout_add_seconds(45, lambda: (loop.quit(), False)[1])
        try:
            self.call(interface, method, signature, tuple(args))
            if not response:
                loop.run()
            if not response:
                try:
                    self.call('org.freedesktop.portal.Request', 'Close', '()', (), path)
                except GLib.Error:
                    pass
                raise RuntimeError('Portal consent timed out; open again and accept the Ubuntu dialog')
            code, result = response[0]
            if code != 0:
                raise RuntimeError(f'Portal permission cancelled or denied (response {code})')
            return result
        finally:
            self.bus.signal_unsubscribe(subscription)
            if GLib.MainContext.default().find_source_by_id(timer):
                GLib.source_remove(timer)

    def open(self, monitor_index=0, fmt='png', quality=80, scale=1.0, settle_ms=0):
        self.close()
        try:
            self.session = self.request(RD, 'CreateSession', '(a{sv})', [{
                'session_handle_token': GLib.Variant('s', 'echoflow_' + uuid.uuid4().hex)}])['session_handle']
            self.request(RD, 'SelectDevices', '(oa{sv})', [self.session, {'types': GLib.Variant('u', 3)}])
            self.request(SC, 'SelectSources', '(oa{sv})', [self.session, {
                'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', True),
                'cursor_mode': GLib.Variant('u', 2)}])
            result = self.request(RD, 'Start', '(osa{sv})', [self.session, '', {}])
            self.devices = result.get('devices', 0)
            streams = result.get('streams', [])
            if not streams:
                raise RuntimeError('No monitor was granted by the portal')
            reply, fds = self.bus.call_with_unix_fd_list_sync(BUS, PATH, SC, 'OpenPipeWireRemote',
                GLib.Variant('(oa{sv})', (self.session, {})), None, Gio.DBusCallFlags.NONE, 5000, None, None)
            self.fd = fds.get(reply.unpack()[0])
            for index, (node, props) in enumerate(streams):
                size = props.get('logical_size', props.get('size'))
                if not size or len(size) != 2 or min(size) <= 0:
                    raise RuntimeError('Portal monitor has no valid logical size')
                monitor = {'id': index, 'node': node, 'size': size,
                           'position': props.get('position'), 'pixels': None,
                           'sourceId': props.get('id')}
                self.monitors.append(monitor)
                pipeline = Gst.parse_launch(f'pipewiresrc fd={self.fd} path={node} do-timestamp=true keepalive-time=100 ! videoconvert ! video/x-raw,format=RGB ! pngenc ! appsink name=frame sync=false max-buffers=1 drop=true')
                monitor['pipeline'] = pipeline
                monitor['sink'] = pipeline.get_by_name('frame')
                pipeline.set_state(Gst.State.PLAYING)
            self.select(monitor_index)
            if settle_ms > 0:
                time.sleep(settle_ms / 1000.0)
            return self.capture(fmt=fmt, quality=quality, scale=scale)
        except Exception:
            self.close()
            raise

    def select(self, index):
        if isinstance(index, bool) or not isinstance(index, int) or not 0 <= index < len(self.monitors):
            raise ValueError('Unknown monitor; use IDs from list_monitors in this session')
        self.selected = index
        return self.monitors[index]

    def metadata(self):
        return [{'id': m['id'], 'streamId': m['node'], 'sourceId': m['sourceId'],
                 'position': m['position'], 'logicalWidth': m['size'][0], 'logicalHeight': m['size'][1],
                 'width': m['pixels'][0] if m['pixels'] else None,
                 'height': m['pixels'][1] if m['pixels'] else None}
                for m in self.monitors]

    def capture(self, fmt='png', quality=80, scale=1.0):
        if not self.monitors:
            raise RuntimeError('Call open first')
        monitor = self.monitors[self.selected]
        sink = monitor['sink']
        # Drain any queued frame, then wait for a newly delivered frame.
        sink.emit('try-pull-sample', 0)
        sample = sink.emit('try-pull-sample', 5 * Gst.SECOND)
        if sample is None:
            raise RuntimeError('No fresh PipeWire frame within 5 seconds')
        buf = sample.get_buffer()
        data = buf.extract_dup(0, buf.get_size())
        if len(data) < 24:
            raise RuntimeError('Invalid PNG frame from PipeWire')
        pixels = struct.unpack('>II', data[16:24])
        if monitor['pixels'] is not None and pixels != monitor['pixels']:
            raise RuntimeError('Monitor resolution changed; reopen the portal session')
        monitor['pixels'] = pixels
        out_data, out_w, out_h = encode_image(data, pixels[0], pixels[1], fmt=fmt, quality=quality, scale=scale)
        return {'image': base64.b64encode(out_data).decode(), 'width': out_w, 'height': out_h,
                'imageWidth': out_w, 'imageHeight': out_h,
                'coordinateWidth': pixels[0], 'coordinateHeight': pixels[1],
                'logicalWidth': monitor['size'][0], 'logicalHeight': monitor['size'][1],
                'scale': scale, 'format': fmt,
                'mimeType': 'image/jpeg' if fmt == 'jpeg' else 'image/png',
                'monitor': self.selected, 'monitors': self.metadata(),
                'coordinateSpace': 'screenshot-pixels', 'backend': 'xdg-desktop-portal',
                'grantedDevices': self.devices, 'inputGranted': self.devices & 3 == 3}

    def notify(self, method, suffix, values):
        if not self.session:
            raise RuntimeError('Call open first')
        self.call(RD, method, '(oa{sv}' + suffix + ')', (self.session, {}, *values))

    def validate_point(self, index, x, y):
        self.select(index)
        monitor = self.monitors[index]
        if monitor['pixels'] is None:
            self.capture()
        w, h = monitor['pixels']
        if not (0 <= x < w and 0 <= y < h):
            raise ValueError('Coordinates outside the selected monitor screenshot')
        return monitor

    def move(self, x, y, index=None):
        if index is None:
            index = self.selected
        monitor = self.validate_point(index, x, y)
        w, h = monitor['pixels']
        self.notify('NotifyPointerMotionAbsolute', 'udd',
                    [monitor['node'], x*monitor['size'][0]/w, y*monitor['size'][1]/h])

    def key(self, sym, down):
        self.notify('NotifyKeyboardKeysym', 'iu', [sym, int(down)])

    def release_inputs(self):
        if self.session:
            for sym in reversed(self.held_keys):
                try:
                    self.key(sym, False)
                except Exception:
                    pass
            for btn in list(self.held_buttons):
                try:
                    self.notify('NotifyPointerButton', 'iu', [btn, 0])
                except Exception:
                    pass
        self.held_keys.clear()
        self.held_buttons.clear()

    def action(self, a):
        action = a['action']
        if action == 'open':
            fmt, quality, scale, settle_ms = parse_capture_options(a, default_settle_ms=0)
            return self.open(a.get('monitor', 0), fmt=fmt, quality=quality, scale=scale, settle_ms=settle_ms)
        if action == 'close':
            self.close()
            return {'closed': True}
        if action == 'stop':
            self.close()
            return {'stopped': True, 'closed': True}
        if action in ('elements', 'click_mark') or a.get('marks'):
            raise RuntimeError('elements/marks are implemented only on Windows (UI Automation); AT-SPI pending')
        if not self.monitors:
            raise RuntimeError('Call open first')
        fmt, quality, scale, settle_ms = parse_capture_options(a, default_settle_ms=150)
        self.select(a.get('monitor', self.selected))
        if action not in ('screenshot', 'wait', 'list_monitors', 'select_monitor') and self.devices & 3 != 3:
            raise RuntimeError('Input permission not granted. Reopen and enable remote control in the Ubuntu dialog')
        if action == 'drag':
            origin = self.selected
            self.validate_point(a.get('toMonitor', origin), a['toX'], a['toY'])
            self.select(origin)
        if action in ('click', 'double_click', 'right_click', 'move', 'drag') or (action == 'scroll' and 'x' in a and 'y' in a):
            self.move(a['x'], a['y'])
        if action == 'move_relative':
            self.notify('NotifyPointerMotion', 'dd', [float(a['dx']), float(a['dy'])])
        elif action in ('mouse_down', 'mouse_up'):
            btn_name = a.get('button', 'left')
            if btn_name not in BUTTONS:
                raise ValueError(f'Unsupported button: {btn_name}')
            btn = BUTTONS[btn_name]
            down = action == 'mouse_down'
            self.notify('NotifyPointerButton', 'iu', [btn, 1 if down else 0])
            if down:
                self.held_buttons.add(btn)
            else:
                self.held_buttons.discard(btn)
        elif action in ('click', 'double_click', 'right_click', 'drag'):
            button = 273 if action == 'right_click' else 272
            for _ in range(2 if action == 'double_click' else 1):
                self.notify('NotifyPointerButton', 'iu', [button, 1])
                try:
                    if action == 'drag':
                        # Activate the client's/compositor's drag threshold before crossing streams.
                        time.sleep(.03)
                        w, _ = self.monitors[self.selected]['pixels']
                        nudge = 8 if a['x'] + 8 < w else -min(8, a['x'])
                        self.move(a['x'] + nudge, a['y'])
                        time.sleep(.05)
                        self.move(a['toX'], a['toY'], a.get('toMonitor', self.selected))
                    time.sleep(.05)
                finally:
                    self.notify('NotifyPointerButton', 'iu', [button, 0])
        elif action == 'type':
            for char in a['text']:
                code = ord(char)
                sym = 0xff0d if char == '\n' else (code if code <= 255 else 0x01000000 | code)
                self.key(sym, True)
                self.key(sym, False)
        elif action == 'key':
            symbols = [resolve_keysym(k) for k in a['keys']]
            pressed = []
            try:
                for sym in symbols:
                    self.key(sym, True)
                    pressed.append(sym)
            finally:
                for sym in reversed(pressed):
                    self.key(sym, False)
        elif action in ('key_down', 'key_up'):
            keys_list = a.get('keys')
            if not isinstance(keys_list, list) or len(keys_list) != 1:
                raise ValueError(f'{action} requires keys with exactly 1 key')
            sym = resolve_keysym(keys_list[0], canonicalize=True)
            down = action == 'key_down'
            self.key(sym, down)
            if down:
                if sym not in self.held_keys:
                    self.held_keys.append(sym)
            else:
                if sym in self.held_keys:
                    self.held_keys.remove(sym)
        elif action == 'scroll':
            dx, dy = float(a.get('dx', 0)), float(a.get('dy', 0))
            self.call(RD, 'NotifyPointerAxis', '(oa{sv}dd)', (self.session, {'finish': GLib.Variant('b', True)}, dx, dy))
            if dy:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [0, 1 if dy > 0 else -1])
            if dx:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [1, 1 if dx > 0 else -1])
        elif action == 'wait':
            time.sleep(a.get('ms', 250)/1000)
        if settle_ms > 0:
            time.sleep(settle_ms / 1000.0)
        return self.capture(fmt=fmt, quality=quality, scale=scale)

    def close(self):
        self.release_inputs()
        for monitor in self.monitors:
            if monitor.get('pipeline'):
                monitor['pipeline'].set_state(Gst.State.NULL)
        self.monitors = []
        self.selected = 0
        if self.fd is not None:
            os.close(self.fd)
            self.fd = None
        if self.session:
            try:
                self.call('org.freedesktop.portal.Session', 'Close', '()', (), self.session)
            except GLib.Error:
                pass
            self.session = None

if __name__ == '__main__':
    desktop = Desktop()
    try:
        for line in sys.stdin:
            try:
                result = desktop.action(json.loads(line))
                print(json.dumps({'ok': True, **result}), flush=True)
            except Exception as exc:
                desktop.close()
                print(json.dumps({'ok': False, 'error': str(exc)}), flush=True)
    finally:
        desktop.close()
