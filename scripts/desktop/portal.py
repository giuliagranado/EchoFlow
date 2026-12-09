"""Ubuntu Wayland worker. JSON lines on stdin/stdout; no shell commands."""
import atexit
import base64
import ctypes
import json
import math
import os
import signal
import struct
import subprocess
import sys
import threading
import time
import uuid
import zlib
import gi


def _arm_pdeathsig():
    if sys.platform != 'linux':
        return
    try:
        ctypes.CDLL('libc.so.6').prctl(1, signal.SIGTERM, 0, 0, 0)
    except Exception:
        pass


def _parse_owner_pids():
    raw = os.environ.get('ECHOFLOW_OWNER_PIDS', '')
    pids = []
    self_pid = os.getpid()
    for part in raw.split(','):
        part = part.strip()
        if not part:
            continue
        try:
            pid = int(part)
        except ValueError:
            continue
        if pid > 1 and pid != self_pid and pid not in pids:
            pids.append(pid)
    return pids


def _is_pid_alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _any_owner_dead(pids):
    return any(not _is_pid_alive(pid) for pid in pids)


def _write_abort_file(reason='abortedByUser'):
    abort_path = os.environ.get('ECHOFLOW_ABORT_FILE', '').strip()
    if not abort_path:
        return
    try:
        parent = os.path.dirname(abort_path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        with open(abort_path, 'w', encoding='utf-8') as f:
            f.write(f'{reason}\n')
    except OSError:
        pass


_arm_pdeathsig()

gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

Gst.init(None)
BUS = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
RD = 'org.freedesktop.portal.RemoteDesktop'
SC = 'org.freedesktop.portal.ScreenCast'
NOTIFICATIONS_BUS = 'org.freedesktop.Notifications'
NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
THUMB_WIDTH = 96


def encode_png_rgb(width, height, stride, data):
    """Stdlib PNG (filter 0, zlib level 1): fast enough per capture, no PIL needed."""
    row_len = width * 3
    raw = b''.join(b'\x00' + data[r * stride:r * stride + row_len] for r in range(height))

    def chunk(tag, body):
        return struct.pack('>I', len(body)) + tag + body + struct.pack('>I', zlib.crc32(tag + body) & 0xffffffff)
    return (PNG_SIGNATURE + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 1)) + chunk(b'IEND', b''))


def coord_space(native_w, native_h, a):
    """Output screenshot size for scale/maxWidth; they only ever shrink."""
    s = 1.0
    if a and a.get('scale') is not None:
        s = min(1.0, float(a['scale']))
    if a and a.get('maxWidth') is not None:
        s = min(s, float(a['maxWidth']) / native_w)
    if s >= 1.0:
        return native_w, native_h
    return max(1, round(native_w * s)), max(1, round(native_h * s))


def roi_to_native(frame, roi, coord_wh=None):
    """Map screenshot-space roi {x, y, width, height} into native frame bounds (nx, ny, nw, nh)."""
    coord_w = coord_wh[0] if coord_wh else frame['width']
    s = coord_w / frame['width'] if coord_w else 1.0
    nx, ny = int(int(roi['x']) / s), int(int(roi['y']) / s)
    if nx < 0 or ny < 0 or nx >= frame['width'] or ny >= frame['height']:
        raise ValueError('roi origin is outside the selected monitor screenshot')
    nw = max(1, min(math.ceil(int(roi['width']) / s), frame['width'] - nx))
    nh = max(1, min(math.ceil(int(roi['height']) / s), frame['height'] - ny))
    return nx, ny, nw, nh


def thumb_of(frame, roi=None, coord_wh=None):
    """96xN green-channel grid (or <=48x48 grid of roi) of a raw frame."""
    if roi is not None:
        nx, ny, nw, nh = roi_to_native(frame, roi, coord_wh)
        tw = max(1, min(48, nw))
        th = max(1, min(48, nh))
        if frame.get('raw') is None:
            from io import BytesIO
            from PIL import Image
            img = Image.open(BytesIO(frame['data'])).convert('RGB').crop((nx, ny, nx + nw, ny + nh))
            raw = img.tobytes()
            st = nw * 3
            out = bytearray(tw * th)
            for ty in range(th):
                row = (ty * nh // th) * st
                for tx in range(tw):
                    out[ty * tw + tx] = raw[row + (tx * nw // tw) * 3 + 1]
            return bytes(out)
        stride, data = frame['stride'], frame['raw']
        out = bytearray(tw * th)
        for ty in range(th):
            row = (ny + (ty * nh // th)) * stride
            for tx in range(tw):
                out[ty * tw + tx] = data[row + (nx + (tx * nw // tw)) * 3 + 1]
        return bytes(out)
    if frame.get('raw') is None:
        return frame['data']
    w, h, stride, data = frame['width'], frame['height'], frame['stride'], frame['raw']
    th = max(1, round(THUMB_WIDTH * h / w))
    out = bytearray(THUMB_WIDTH * th)
    for ty in range(th):
        row = (ty * h // th) * stride
        for tx in range(THUMB_WIDTH):
            out[ty * THUMB_WIDTH + tx] = data[row + (tx * w // THUMB_WIDTH) * 3 + 1]
    return bytes(out)


def diff_pct(a, b):
    """Percent of thumbnail samples that moved by more than 24 levels."""
    if a is None or b is None or len(a) != len(b) or not a:
        return 100.0
    return 100.0 * sum(1 for x, y in zip(a, b) if abs(x - y) > 24) / len(a)


def plan_glide_points(x0, y0, x1, y1, max_glide_ms, min_x=0.0, min_y=0.0, max_x=None, max_y=None, step_ms=12):
    """Pure human-like pointer trajectory using Fitts duration, ease-in-out cubic, and subtle quadratic arc."""
    dx = float(x1) - float(x0)
    dy = float(y1) - float(y0)
    dist = math.hypot(dx, dy)
    cap = int(max_glide_ms or 0)
    if cap <= 0 or dist < 2.0:
        return [(float(x1), float(y1))], 0
    fitts_ms = 110.0 + 85.0 * math.log2(1.0 + dist / 32.0)
    duration_ms = max(90, min(cap, int(round(fitts_ms))))
    steps = max(2, min(48, int(round(duration_ms / max(8, step_ms)))))
    nx, ny = -dy / dist, dx / dist
    sign = 1.0 if ((int(round(x0 + y0 + x1 + y1)) & 1) == 0) else -1.0
    arc = min(22.0, dist * 0.045) * sign
    points = []
    for i in range(1, steps):
        t = i / steps
        e = (4.0 * t * t * t) if t < 0.5 else (1.0 - ((-2.0 * t + 2.0) ** 3) / 2.0)
        offset = 4.0 * t * (1.0 - t) * arc
        px = float(x0) + dx * e + nx * offset
        py = float(y0) + dy * e + ny * offset
        if max_x is not None:
            px = max(min_x, min(max_x, px))
        if max_y is not None:
            py = max(min_y, min(max_y, py))
        points.append((px, py))
    points.append((float(x1), float(y1)))
    return points, duration_ms


def _get_atspi():
    if not (os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY')) and os.environ.get('ECHOFLOW_FORCE_ATSPI') != '1':
        return None
    try:
        gi.require_version('Atspi', '2.0')
        from gi.repository import Atspi
        return Atspi
    except Exception:
        return None


def _atspi_extents(Atspi, node):
    comp = getattr(Atspi, 'Component', None)
    screen = getattr(getattr(Atspi, 'CoordType', None), 'SCREEN', 0)
    if comp is not None and hasattr(comp, 'get_extents'):
        return comp.get_extents(node, screen)
    return node.get_extents(screen)


def _map_role_to_control_type(role_name):
    r = (role_name or '').strip().lower()
    mapping = {
        'push button': 'Button',
        'button': 'Button',
        'toggle button': 'Button',
        'text': 'Edit',
        'entry': 'Edit',
        'password text': 'Edit',
        'paragraph': 'Edit',
        'check box': 'CheckBox',
        'radio button': 'RadioButton',
        'combo box': 'ComboBox',
        'menu item': 'MenuItem',
        'check menu item': 'MenuItem',
        'radio menu item': 'MenuItem',
        'link': 'Hyperlink',
        'page tab': 'TabItem',
        'list item': 'ListItem',
        'heading': 'Text',
        'label': 'Text',
        'spin button': 'Spinner',
        'slider': 'Slider',
    }
    if r in mapping:
        return mapping[r]
    return r.title().replace(' ', '') or 'Control'


class Desktop:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.session = None
        self.monitors = []
        self.selected = 0
        self.last_elements = []
        self.last_elements_monitor = None
        self.last_elements_window_title = ''
        self.has_last_elements = False
        self.fd = None
        self.overlay_proc = None
        self.permission_persisted = False
        self.restored_without_prompt = False
        self._notify_on_close = False
        self._aborted_by_user = False
        self._ignore_space_until = 0.0
        self._held_keys = []
        self._held_buttons = set()
        self._last_pointer = None
        self._stdout_lock = threading.Lock()
        self._close_lock = threading.Lock()
        self.last_thumbs = {}
        self.prev_thumbs = {}
        self.last_elements = []
        self.last_elements_monitor = None
        self.last_elements_window_title = ''
        self.has_last_elements = False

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

    def _persist_enabled(self):
        return os.environ.get('ECHOFLOW_PORTAL_PERSIST', '1') != '0'

    def _token_path(self):
        override = os.environ.get('ECHOFLOW_PORTAL_TOKEN_FILE')
        if override:
            return override
        return os.path.expanduser('~/.config/echoflow/portal-restore-token')

    def _load_restore_token(self):
        if not self._persist_enabled():
            return None
        try:
            with open(self._token_path(), 'r', encoding='utf-8') as f:
                token = f.read().strip()
                return token or None
        except OSError:
            return None

    def _save_restore_token(self, token):
        if not self._persist_enabled() or not token:
            return
        path = self._token_path()
        parent = os.path.dirname(path)
        if parent:
            os.makedirs(parent, exist_ok=True)
        tmp_path = f'{path}.tmp.{os.getpid()}'
        with open(tmp_path, 'w', encoding='utf-8') as f:
            f.write(token.strip())
        try:
            os.chmod(tmp_path, 0o600)
        except OSError:
            pass
        os.replace(tmp_path, path)

    def _clear_restore_token(self):
        try:
            os.remove(self._token_path())
        except OSError:
            pass

    def _has_graphical_env(self):
        return bool(os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY'))

    def _abort_file_exists(self):
        abort_path = os.environ.get('ECHOFLOW_ABORT_FILE', '').strip()
        return bool(abort_path and os.path.exists(abort_path))

    def _watch_overlay_stdout(self, proc):
        try:
            for raw in proc.stdout:
                line = raw.decode('utf-8', errors='replace').strip().lower()
                if line == 'abort':
                    if time.monotonic() < self._ignore_space_until:
                        continue
                    self._aborted_by_user = True
                    _write_abort_file('abortedByUser')
                    self.overlay_proc = None
                    try:
                        self._notify_on_close = False
                        self.close()
                        self._notify_desktop(
                            'EchoFlow interrompido',
                            'Controle encerrado pelo usuário (Espaço).',
                        )
                    except Exception:
                        pass
                    with self._stdout_lock:
                        print(json.dumps({
                            'ok': False,
                            'abortedByUser': True,
                            'error': 'Controle interrompido pelo usuário (Espaço).',
                        }), flush=True)
                    break
        except Exception:
            pass

    def _start_overlay(self):
        self._stop_overlay()
        if os.environ.get('ECHOFLOW_OVERLAY', '1') == '0' or os.environ.get('ECHOFLOW_HEADLESS') == '1':
            return
        if not self._has_graphical_env():
            return
        overlay_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'overlay.py')
        if not os.path.exists(overlay_script):
            return
        try:
            proc = subprocess.Popen(
                [sys.executable, '-B', overlay_script],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                preexec_fn=_arm_pdeathsig,
            )
            self.overlay_proc = proc
            if proc.stdout is not None:
                threading.Thread(target=self._watch_overlay_stdout, args=(proc,), daemon=True).start()
        except Exception:
            self.overlay_proc = None

    def _stop_overlay(self):
        proc = self.overlay_proc
        self.overlay_proc = None
        if proc is None:
            return
        try:
            if proc.stdin:
                try:
                    proc.stdin.write(b'stop\n')
                    proc.stdin.flush()
                except OSError:
                    pass
                try:
                    proc.stdin.close()
                except OSError:
                    pass
            proc.wait(timeout=0.5)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=0.5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass

    def _notify_desktop(self, summary, body):
        if os.environ.get('ECHOFLOW_NOTIFY', '1') == '0' or os.environ.get('ECHOFLOW_HEADLESS') == '1':
            return
        if not self._has_graphical_env():
            return
        try:
            self.bus.call_sync(
                NOTIFICATIONS_BUS,
                NOTIFICATIONS_PATH,
                NOTIFICATIONS_BUS,
                'Notify',
                GLib.Variant('(susssasa{sv}i)', ('EchoFlow', 0, 'dialog-information', summary, body, [], {}, 4500)),
                None,
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            )
        except Exception:
            pass

    def _open_once(self, monitor_index=0, restore_token=None, fmt='png', quality=75, opts=None, capture=True):
        self.last_elements = []
        self.last_elements_monitor = None
        self.last_elements_window_title = ''
        self.has_last_elements = False
        self.session = self.request(RD, 'CreateSession', '(a{sv})', [{
            'session_handle_token': GLib.Variant('s', 'echoflow_' + uuid.uuid4().hex)}])['session_handle']
        select_opts = {'types': GLib.Variant('u', 3)}
        if self._persist_enabled():
            select_opts['persist_mode'] = GLib.Variant('u', 2)
            if restore_token:
                select_opts['restore_token'] = GLib.Variant('s', restore_token)
        self.request(RD, 'SelectDevices', '(oa{sv})', [self.session, select_opts])
        self.request(SC, 'SelectSources', '(oa{sv})', [self.session, {
            'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', True),
            'cursor_mode': GLib.Variant('u', 2)}])
        result = self.request(RD, 'Start', '(osa{sv})', [self.session, '', {}])
        self.devices = result.get('devices', 0)
        new_token = result.get('restore_token')
        # Only persist restore_token when input control (devices > 0) was actually granted;
        # otherwise Ubuntu would keep restoring a view-only session without prompting again.
        if isinstance(new_token, str) and new_token.strip() and self.devices > 0:
            self._save_restore_token(new_token)
            self.permission_persisted = True
            self.restored_without_prompt = bool(restore_token)
        else:
            if self.devices == 0:
                self._clear_restore_token()
            self.permission_persisted = False
            self.restored_without_prompt = False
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
            pipeline = Gst.parse_launch(f'pipewiresrc fd={self.fd} path={node} do-timestamp=true keepalive-time=33 ! videoconvert ! video/x-raw,format=RGB ! appsink name=frame sync=false max-buffers=1 drop=true')
            monitor['pipeline'] = pipeline
            monitor['sink'] = pipeline.get_by_name('frame')
            pipeline.set_state(Gst.State.PLAYING)
        self.select(monitor_index)
        if capture:
            first = self.capture(fmt=fmt, quality=quality, opts=opts)
        else:
            self.grab()  # raw pull, no encode: learns the frame size for coordinates
            first = self.info(captured=False)
        self._notify_on_close = True
        self._start_overlay()
        return {**first, 'permissionPersisted': self.permission_persisted, 'restoredWithoutPrompt': self.restored_without_prompt}

    def open(self, monitor_index=0, fmt='png', quality=75, opts=None, capture=True):
        self.close()
        t_start = time.perf_counter()
        saved_token = self._load_restore_token()
        try:
            res = self._open_once(monitor_index, restore_token=saved_token, fmt=fmt, quality=quality, opts=opts, capture=capture)
            if isinstance(res.get('workerTiming'), dict):
                res['workerTiming']['openTotalMs'] = round((time.perf_counter() - t_start) * 1000, 1)
            return res
        except Exception as exc:
            self.close()
            msg = str(exc)
            user_cancelled = 'response 1' in msg or 'cancelled or denied' in msg.lower()
            if saved_token and not user_cancelled and self.session is None:
                self._clear_restore_token()
                try:
                    return self._open_once(monitor_index, restore_token=None, fmt=fmt, quality=quality, opts=opts, capture=capture)
                except Exception:
                    self.close()
                    raise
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

    def grab(self):
        """Pull one fresh frame of the selected monitor without encoding it."""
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
        width = height = None
        try:
            structure = sample.get_caps().get_structure(0)
            width, height = structure.get_value('width'), structure.get_value('height')
        except Exception:
            pass
        if isinstance(width, int) and isinstance(height, int) and width > 0 and height > 0 \
                and not data.startswith(PNG_SIGNATURE) and len(data) >= width * height * 3:
            frame = {'width': width, 'height': height, 'stride': len(data) // height, 'raw': data, 'data': None}
        else:
            # Legacy/encoded frame (pre-raw pipeline or test doubles): PNG IHDR holds the size.
            if len(data) < 24:
                raise RuntimeError('Invalid PNG frame from PipeWire')
            width, height = struct.unpack('>II', data[16:24])
            frame = {'width': width, 'height': height, 'stride': None, 'raw': None, 'data': data}
        pixels = (frame['width'], frame['height'])
        if monitor['pixels'] is not None and pixels != monitor['pixels']:
            raise RuntimeError('Monitor resolution changed; reopen the portal session')
        monitor['pixels'] = pixels
        return frame

    def encode(self, frame, out_w, out_h, fmt, quality, marks=None):
        resize = (out_w, out_h) != (frame['width'], frame['height'])
        if fmt != 'jpeg' and not resize and not marks:
            if frame['raw'] is None:
                return frame['data'], 'png', out_w, out_h
            return encode_png_rgb(frame['width'], frame['height'], frame['stride'], frame['raw']), 'png', out_w, out_h
        try:
            from io import BytesIO
            from PIL import Image, ImageDraw
        except ImportError:
            # shortcut: without Pillow there is no resize/JPEG/marks; native PNG keeps coordinates exact. Install python3-pil to enable.
            frame_png = frame['data'] if frame['raw'] is None else encode_png_rgb(
                frame['width'], frame['height'], frame['stride'], frame['raw'])
            return frame_png, 'png', frame['width'], frame['height']
        if frame['raw'] is None:
            img = Image.open(BytesIO(frame['data'])).convert('RGB')
        else:
            img = Image.frombuffer('RGB', (frame['width'], frame['height']), frame['raw'], 'raw', 'RGB', frame['stride'], 1)
        if resize:
            img = img.resize((out_w, out_h), Image.BILINEAR, reducing_gap=2.0)
        if marks:
            draw = ImageDraw.Draw(img)
            for m in marks:
                b = m.get('bounds') or {}
                x0 = max(0, int(b.get('x', 0)))
                y0 = max(0, int(b.get('y', 0)))
                x1 = min(out_w - 1, x0 + max(1, int(b.get('width', 1))))
                y1 = min(out_h - 1, y0 + max(1, int(b.get('height', 1))))
                draw.rectangle([x0, y0, x1, y1], outline=(255, 200, 0), width=2)
                label = str(m.get('id', ''))
                tx = x0
                ty = max(0, y0 - 14)
                draw.rectangle([tx, ty, min(out_w - 1, tx + max(14, len(label) * 7 + 6)), min(out_h - 1, ty + 14)], fill=(255, 200, 0))
                draw.text((tx + 3, ty + 1), label, fill=(0, 0, 0))
        out = BytesIO()
        if fmt == 'jpeg':
            img.save(out, format='JPEG', quality=int(quality), optimize=False)
            return out.getvalue(), 'jpeg', out_w, out_h
        img.save(out, format='PNG', compress_level=1)
        return out.getvalue(), 'png', out_w, out_h

    def coord(self, monitor):
        """Screenshot-pixel size that incoming x/y refer to (last capture of this monitor)."""
        return monitor.get('coord') or monitor['pixels']

    def _scaled_elements(self, elements, monitor):
        native = monitor.get('pixels')
        cs = self.coord(monitor) if native else None
        if not native or not cs or tuple(cs) == tuple(native):
            return elements
        fx = cs[0] / float(native[0])
        fy = cs[1] / float(native[1])
        scaled = []
        for el in elements:
            b = el['bounds']
            c = el['center']
            scaled.append({
                'id': el['id'],
                'name': el['name'],
                'controlType': el['controlType'],
                'automationId': el['automationId'],
                'bounds': {
                    'x': int(b['x'] * fx),
                    'y': int(b['y'] * fy),
                    'width': max(1, round(b['width'] * fx)),
                    'height': max(1, round(b['height'] * fy)),
                },
                'center': {
                    'x': min(cs[0] - 1, int(c['x'] * fx)),
                    'y': min(cs[1] - 1, int(c['y'] * fy)),
                },
            })
        return scaled

    def _query_gnome_window_group(self, Atspi, desktop):
        actors = []
        try:
            for i in range(desktop.get_child_count()):
                app = desktop.get_child_at_index(i)
                if app is None or (app.get_name() or '').strip().lower() != 'gnome-shell':
                    continue
                stage = app.get_child_at_index(0) if app.get_child_count() > 0 else None
                root = stage.get_child_at_index(0) if (stage is not None and stage.get_child_count() > 0) else None
                if root is None:
                    break
                for j in range(root.get_child_count()):
                    grp = root.get_child_at_index(j)
                    if grp is None or (grp.get_name() or '') != 'Window group':
                        continue
                    for k in range(grp.get_child_count()):
                        w = grp.get_child_at_index(k)
                        if w is None:
                            continue
                        kind = w.get_name() or ''
                        if kind not in ('Wayland window', 'X11 window'):
                            continue
                        try:
                            e = _atspi_extents(Atspi, w)
                        except Exception:
                            continue
                        if e.width >= 100 and e.height >= 80:
                            actors.append({
                                'z': k,
                                'kind': kind,
                                'x': int(e.x),
                                'y': int(e.y),
                                'width': int(e.width),
                                'height': int(e.height),
                                'used': False,
                            })
                    break
                break
        except Exception:
            pass
        return actors

    def _list_atspi_windows(self, Atspi, desktop=None):
        wins = []
        try:
            if desktop is None:
                desktop = Atspi.get_desktop(0)
            actor_rects = self._query_gnome_window_group(Atspi, desktop)
            win_roles = {
                r for r in (
                    getattr(getattr(Atspi, 'Role', None), 'FRAME', None),
                    getattr(getattr(Atspi, 'Role', None), 'WINDOW', None),
                    getattr(getattr(Atspi, 'Role', None), 'DIALOG', None),
                ) if r is not None
            }
            mon_sizes = [
                (int((m.get('pixels') or m['size'])[0]), int((m.get('pixels') or m['size'])[1]))
                for m in self.monitors
            ]
            cands = []
            for i in range(desktop.get_child_count()):
                if len(cands) >= 25:
                    break
                app = desktop.get_child_at_index(i)
                if app is None:
                    continue
                app_name = (app.get_name() or '').strip()[:80]
                app_low = app_name.lower()
                if not app_name or app_low in ('gnome-shell', 'mutter-x11-frames'):
                    continue
                for j in range(app.get_child_count()):
                    if len(cands) >= 25:
                        break
                    child = app.get_child_at_index(j)
                    if child is None:
                        continue
                    try:
                        if win_roles and child.get_role() not in win_roles:
                            continue
                        title = (child.get_name() or app_name).strip()[:120]
                        if app_low == 'gjs' and title.startswith('Desktop Icons'):
                            continue
                        ext = _atspi_extents(Atspi, child)
                        if ext.width < 100 or ext.height < 100:
                            continue
                        is_active = False
                        try:
                            active_state = getattr(getattr(Atspi, 'StateType', None), 'ACTIVE', None)
                            st = child.get_state_set() if hasattr(child, 'get_state_set') else None
                            if st is not None and active_state is not None:
                                is_active = bool(st.contains(active_state))
                        except Exception:
                            is_active = False
                        cands.append({
                            'ord': len(cands),
                            'node': child,
                            'app_name': app_name,
                            'title': title,
                            'ext': ext,
                            'is_active': is_active,
                            'zOrder': None,
                        })
                    except Exception:
                        continue

            def _is_desktop_bg_actor(a, ew, eh):
                if a['z'] > 2:
                    return False
                for mw, mh in mon_sizes:
                    if a['width'] == mw and a['height'] == mh:
                        return not (ew >= mw - 80 and eh >= mh - 80)
                return False

            for c in cands:
                ext = c['ext']
                if ext.x == 0 and ext.y == 0:
                    continue
                c['gx'], c['gy'], c['gw'], c['gh'] = int(ext.x), int(ext.y), int(ext.width), int(ext.height)
                best = None
                best_score = None
                for a in actor_rects:
                    if a['used']:
                        continue
                    dw = a['width'] - ext.width
                    dh = a['height'] - ext.height
                    if -32 <= dw <= 96 and -40 <= dh <= 96:
                        score = abs(a['x'] - ext.x) + abs(a['y'] - ext.y) + abs(dw) + abs(dh)
                        if best_score is None or score < best_score:
                            best, best_score = a, score
                if best is not None and abs(best['x'] - ext.x) <= 96 and abs(best['y'] - ext.y) <= 96:
                    best['used'] = True
                    c['zOrder'] = best['z']

            local_cands = [c for c in cands if c['ext'].x == 0 and c['ext'].y == 0]
            local_cands.sort(key=lambda item: (not item['is_active'], item['ord']))
            for c in local_cands:
                ext = c['ext']
                best = None
                best_score = None
                for a in actor_rects:
                    if a['used'] or _is_desktop_bg_actor(a, ext.width, ext.height):
                        continue
                    dw = a['width'] - ext.width
                    dh = a['height'] - ext.height
                    if -32 <= dw <= 96 and -40 <= dh <= 96:
                        z_bonus = a['z'] * 2.0 if c['is_active'] else a['z'] * 0.2
                        score = abs(dw) + abs(dh) - z_bonus
                        if best_score is None or score < best_score:
                            best, best_score = a, score
                if best is not None:
                    best['used'] = True
                    pad_x = max(0, (best['width'] - ext.width) // 2)
                    pad_y = max(0, (best['height'] - ext.height) // 2)
                    c['gx'] = int(best['x'] + pad_x)
                    c['gy'] = int(best['y'] + pad_y)
                    c['zOrder'] = best['z']
                else:
                    c['gx'] = int(ext.x)
                    c['gy'] = int(ext.y)
                c['gw'] = int(ext.width)
                c['gh'] = int(ext.height)

            for c in cands:
                ext = c['ext']
                wins.append({
                    'node': c['node'],
                    'app_name': c['app_name'],
                    'title': c['title'],
                    'gx': c['gx'],
                    'gy': c['gy'],
                    'gw': c['gw'],
                    'gh': c['gh'],
                    'offset_x': int(c['gx'] - ext.x),
                    'offset_y': int(c['gy'] - ext.y),
                    'is_active': c['is_active'],
                    'z_order': c['zOrder'],
                })
        except Exception:
            pass
        return wins

    def extract_elements(self, window_filter=None, limit=200, timeout_ms=600):
        Atspi = _get_atspi()
        if Atspi is None:
            raise RuntimeError('AT-SPI2 (gir1.2-atspi-2.0) is not available in this session')
        if not self.monitors:
            raise RuntimeError('Call open first')
        monitor = self.monitors[self.selected]
        if monitor['pixels'] is None:
            self.grab()
        mw, mh = monitor['pixels']
        mx, my = monitor.get('position') or (0, 0)
        wins = self._list_atspi_windows(Atspi)
        q = (window_filter or '').strip().lower()
        if q:
            selected_wins = [w for w in wins if q in w['title'].lower() or q in w['app_name'].lower()]
        else:
            overlapping = [
                w for w in wins
                if w['gx'] + w['gw'] > mx and w['gx'] < mx + mw and w['gy'] + w['gh'] > my and w['gy'] < my + mh
            ]
            selected_wins = overlapping or wins
        selected_wins.sort(key=lambda w: (not w['is_active'], -(w['z_order'] if w['z_order'] is not None else -1)))
        chosen_title = selected_wins[0]['title'] if selected_wins else ''

        interactive_roles = {
            'push button', 'button', 'toggle button', 'text', 'entry', 'password text',
            'check box', 'radio button', 'combo box', 'menu item', 'check menu item',
            'radio menu item', 'link', 'page tab', 'list item', 'spin button', 'slider',
        }
        named_roles = interactive_roles | {'heading', 'label', 'table cell', 'tree item'}
        deadline = time.perf_counter() + (max(100, int(timeout_ms)) / 1000.0)
        elements = []
        seen = set()

        for win in selected_wins:
            if len(elements) >= limit or time.perf_counter() >= deadline:
                break
            ox, oy = win['offset_x'], win['offset_y']

            def _walk(node, depth=0):
                if node is None or depth > 14 or len(elements) >= limit or time.perf_counter() >= deadline:
                    return
                try:
                    role_name = (node.get_role_name() or '').strip().lower()
                    name = (node.get_name() or '').strip()[:120]
                    if (name and role_name in named_roles) or (role_name in interactive_roles):
                        ext = _atspi_extents(Atspi, node)
                        bx = ext.x + ox - mx
                        by = ext.y + oy - my
                        bw, bh = int(ext.width), int(ext.height)
                        if bw >= 6 and bh >= 6 and not (bw >= mw * 0.95 and bh >= mh * 0.95):
                            bx_c = max(0, int(round(bx)))
                            by_c = max(0, int(round(by)))
                            bw_c = int(round(bx + bw)) - bx_c
                            bh_c = int(round(by + bh)) - by_c
                            if bw_c >= 6 and bh_c >= 6 and bx_c < mw and by_c < mh:
                                bw_c = min(int(mw) - bx_c, bw_c)
                                bh_c = min(int(mh) - by_c, bh_c)
                                ctrl = _map_role_to_control_type(role_name)
                                key = (name, ctrl, bx_c, by_c, bw_c, bh_c)
                                if key not in seen:
                                    seen.add(key)
                                    auto_id = ''
                                    try:
                                        if hasattr(node, 'get_accessible_id'):
                                            auto_id = (node.get_accessible_id() or '').strip()[:120]
                                    except Exception:
                                        auto_id = ''
                                    cx = min(int(mw) - 1, bx_c + bw_c // 2)
                                    cy = min(int(mh) - 1, by_c + bh_c // 2)
                                    elements.append({
                                        'id': len(elements) + 1,
                                        'name': name,
                                        'controlType': ctrl,
                                        'automationId': auto_id,
                                        'bounds': {'x': bx_c, 'y': by_c, 'width': bw_c, 'height': bh_c},
                                        'center': {'x': cx, 'y': cy},
                                    })
                    for ci in range(node.get_child_count()):
                        if len(elements) >= limit or time.perf_counter() >= deadline:
                            break
                        _walk(node.get_child_at_index(ci), depth + 1)
                except Exception:
                    return

            _walk(win['node'], 0)

        self.last_elements = elements
        self.last_elements_monitor = self.selected
        self.last_elements_window_title = chosen_title
        self.has_last_elements = True
        return {'elements': elements, 'windowTitle': chosen_title}

    def info(self, captured=True):
        monitor = self.monitors[self.selected]
        native = monitor['pixels']
        out_w, out_h = self.coord(monitor) if native else (None, None)
        res = {'width': out_w, 'height': out_h,
               'coordinateWidth': native[0] if native else None, 'coordinateHeight': native[1] if native else None,
               'scale': round(out_w / native[0], 6) if native else 1.0,
               'logicalWidth': monitor['size'][0], 'logicalHeight': monitor['size'][1],
               'monitor': self.selected, 'monitors': self.metadata(),
               'coordinateSpace': 'screenshot-pixels', 'backend': 'xdg-desktop-portal',
               'grantedDevices': self.devices, 'inputGranted': self.devices & 3 == 3}
        if not captured:
            res['captured'] = False
        return res

    def capture_crop(self, crop, fmt='png', quality=75):
        """Native 1:1 region of a fresh frame; crop is in screenshot pixels of the last full capture.
        Coordinate space and thumbs stay those of the last full capture."""
        frame = self.grab()
        monitor = self.monitors[self.selected]
        coord_w = self.coord(monitor)[0]
        s = coord_w / frame['width'] if coord_w else 1.0
        nx, ny = int(int(crop['x']) / s), int(int(crop['y']) / s)
        if nx >= frame['width'] or ny >= frame['height']:
            raise ValueError('crop origin is outside the selected monitor screenshot')
        nw = min(math.ceil(int(crop['width']) / s), frame['width'] - nx)
        nh = min(math.ceil(int(crop['height']) / s), frame['height'] - ny)
        if frame['raw'] is None:
            from io import BytesIO
            from PIL import Image  # legacy encoded frames need Pillow to crop
            img = Image.open(BytesIO(frame['data'])).convert('RGB').crop((nx, ny, nx + nw, ny + nh))
            raw, stride = img.tobytes(), nw * 3
        else:
            st = frame['stride']
            raw = b''.join(frame['raw'][(ny + r) * st + nx * 3:(ny + r) * st + (nx + nw) * 3] for r in range(nh))
            stride = nw * 3
        sub = {'width': nw, 'height': nh, 'stride': stride, 'raw': raw, 'data': None}
        data, out_fmt, _, _ = self.encode(sub, nw, nh, fmt, quality)
        res = self.info()
        res.update({'image': base64.b64encode(data).decode(), 'format': out_fmt,
                    'mimeType': 'image/jpeg' if out_fmt == 'jpeg' else 'image/png',
                    'imageWidth': nw, 'imageHeight': nh,
                    'crop': {'x': int(crop['x']), 'y': int(crop['y']), 'width': round(nw * s), 'height': round(nh * s)},
                    'cropNative': {'x': nx, 'y': ny, 'width': nw, 'height': nh}})
        return res

    def capture(self, fmt='png', quality=75, opts=None):
        if opts and opts.get('crop'):
            return self.capture_crop(opts['crop'], fmt=fmt, quality=quality)
        frame = self.grab()
        monitor = self.monitors[self.selected]
        out_w, out_h = coord_space(frame['width'], frame['height'], opts)
        want_marks = bool(opts and opts.get('marks'))
        draw_list = None
        if want_marks and self.has_last_elements and self.last_elements_monitor == self.selected:
            monitor['coord'] = (out_w, out_h)
            draw_list = self._scaled_elements(self.last_elements, monitor)
        data, out_fmt, out_w, out_h = self.encode(frame, out_w, out_h, fmt, quality, marks=draw_list)
        monitor['coord'] = (out_w, out_h)
        prev_thumb = self.last_thumbs.get(self.selected)
        prev2_thumb = self.prev_thumbs.get(self.selected)
        new_thumb = thumb_of(frame)
        changed_pct = round(diff_pct(prev_thumb, new_thumb), 2) if prev_thumb is not None else None
        net_changed_pct = round(diff_pct(prev2_thumb, new_thumb), 2) if prev2_thumb is not None else None
        if prev_thumb is not None:
            self.prev_thumbs[self.selected] = prev_thumb
        self.last_thumbs[self.selected] = new_thumb
        res = self.info()
        res.update({'image': base64.b64encode(data).decode(), 'format': out_fmt,
                    'mimeType': 'image/jpeg' if out_fmt == 'jpeg' else 'image/png'})
        if changed_pct is not None:
            res['changedPct'] = changed_pct
        if net_changed_pct is not None:
            res['netChangedPct'] = net_changed_pct
        if want_marks:
            res['marksDrawn'] = bool(draw_list)
        return res

    def _evaluate_until(self, cond, spec, baseline, prev_state, now):
        """Evaluate one wait/key condition step; returns (matched, extra_updates, new_baseline, new_prev_state)."""
        updates = {}
        matched = False
        if cond in ('window_title_contains', 'element_appears'):
            Atspi = _get_atspi()
            if Atspi is None:
                return False, {'unsupported': True}, baseline, prev_state
            needle = (spec.get('text') or '').strip().lower()
            if cond == 'window_title_contains':
                wins = self._list_atspi_windows(Atspi)
                hit = next((w for w in wins if needle and (needle in w['title'].lower() or needle in w['app_name'].lower())), None)
                if hit:
                    matched = True
                    updates['matchedTitle'] = hit['title']
            else:
                extracted = self.extract_elements(spec.get('window'), limit=200, timeout_ms=350)
                hit = next((el for el in extracted['elements'] if needle and needle in (el.get('name') or '').lower()), None)
                if hit:
                    matched = True
                    updates['element'] = {'name': hit['name'], 'controlType': hit['controlType'], 'automationId': hit['automationId']}
            return matched, updates, baseline, prev_state

        roi = spec.get('roi')
        coord_wh = self.coord(self.monitors[self.selected]) if roi is not None else None
        thumb = thumb_of(self.grab(), roi=roi, coord_wh=coord_wh)
        if cond in ('screen_changed', 'region_changed'):
            min_changed = float(spec.get('minChangedPct', 1.5))
            if baseline is None:
                baseline = thumb
            else:
                pct = diff_pct(baseline, thumb)
                updates['changedPct'] = round(pct, 2)
                matched = pct >= min_changed
            return matched, updates, baseline, prev_state

        stable_s = float(spec.get('stableMs', 400)) / 1000.0
        prev, prev_at, stable_since = prev_state
        if prev is not None:
            pct = diff_pct(prev, thumb)
            updates['changedPct'] = round(pct, 2)
            if pct < 0.5:
                stable_since = prev_at if stable_since is None else stable_since
                matched = (now - stable_since) >= stable_s
            else:
                stable_since = None
        return matched, updates, baseline, (thumb, now, stable_since)

    def wait_until(self, a):
        cond = a.get('condition')
        if cond in ('window_title_contains', 'element_appears'):
            if _get_atspi() is None:
                return {'condition': cond, 'matched': False, 'status': 'unsupported', 'polls': 0, 'elapsedMs': 0,
                        'error': f'wait_until {cond} is not supported on Ubuntu Wayland (AT-SPI2 unavailable)'}
        elif cond not in ('screen_changed', 'screen_stable', 'region_changed', 'region_stable'):
            raise ValueError(f'Unsupported wait_until condition: {cond}')

        timeout = a.get('timeoutMs', 10000) / 1000.0
        roi = a.get('roi')
        baseline = self.last_thumbs.get(self.selected) if (roi is None and cond == 'screen_changed') else None
        if cond == 'region_changed':
            frame = self.grab()
            baseline = thumb_of(frame, roi=roi, coord_wh=self.coord(self.monitors[self.selected]))
        result = {'condition': cond, 'matched': False}
        if cond in ('screen_changed', 'region_changed'):
            result['baseline'] = 'last_capture' if (baseline is not None and cond == 'screen_changed') else 'first_frame'
        start = time.monotonic()
        prev_state = (None, 0.0, None)
        polls = 0
        while True:
            polls += 1
            now = time.monotonic() - start
            matched, updates, baseline, prev_state = self._evaluate_until(cond, a, baseline, prev_state, now)
            result.update(updates)
            result['matched'] = matched
            elapsed = time.monotonic() - start
            if result['matched'] or elapsed >= timeout:
                break
            time.sleep(max(0.001, min(0.175, timeout - elapsed)))
        result.update({'status': 'matched' if result['matched'] else 'timeout', 'polls': polls,
                       'elapsedMs': round((time.monotonic() - start) * 1000)})
        return result

    def notify(self, method, suffix, values):
        if not self.session:
            raise RuntimeError('Call open first')
        self.call(RD, method, '(oa{sv}' + suffix + ')', (self.session, {}, *values))

    def validate_point(self, index, x, y):
        self.select(index)
        monitor = self.monitors[index]
        if monitor['pixels'] is None:
            self.grab()
        w, h = self.coord(monitor)
        if not (0 <= x < w and 0 <= y < h):
            raise ValueError('Coordinates outside the selected monitor screenshot')
        return monitor

    def _monitor_for_global_point(self, gx, gy, fallback_idx):
        for idx, m in enumerate(self.monitors):
            pos = m.get('position')
            if not pos:
                continue
            mx, my = pos
            mw, mh = m['size']
            if mx <= gx < mx + mw and my <= gy < my + mh:
                return idx, gx - mx, gy - my
        m = self.monitors[fallback_idx]
        pos = m.get('position') or (0, 0)
        mw, mh = m['size']
        lx = max(0.0, min(float(mw - 1), gx - pos[0]))
        ly = max(0.0, min(float(mh - 1), gy - pos[1]))
        return fallback_idx, lx, ly

    def move(self, x, y, index=None, glide_ms=0, native=False):
        if index is None:
            index = self.selected
        if native:
            monitor = self.select(index)
            nw, nh = monitor['pixels']
            px = max(0.0, min(float(nw - 1), float(x)))
            py = max(0.0, min(float(nh - 1), float(y)))
            lx = px * monitor['size'][0] / nw
            ly = py * monitor['size'][1] / nh
        else:
            monitor = self.validate_point(index, x, y)
            w, h = self.coord(monitor)
            lx = float(x) * monitor['size'][0] / w
            ly = float(y) * monitor['size'][1] / h

        lx = max(0.0, min(float(monitor['size'][0] - 1), lx))
        ly = max(0.0, min(float(monitor['size'][1] - 1), ly))
        cap_ms = int(glide_ms or 0)
        prev = self._last_pointer
        if cap_ms > 0 and prev is not None and not self._aborted_by_user and not self._abort_file_exists():
            prev_idx, prev_lx, prev_ly = prev
            if prev_idx == index:
                mw, mh = monitor['size']
                pts, dur_ms = plan_glide_points(prev_lx, prev_ly, lx, ly, cap_ms, 0.0, 0.0, float(mw - 1), float(mh - 1))
                if len(pts) > 1 and dur_ms > 0:
                    step_s = (dur_ms / 1000.0) / len(pts)
                    for gx, gy in pts[:-1]:
                        if self._aborted_by_user or self._abort_file_exists():
                            break
                        self.notify('NotifyPointerMotionAbsolute', 'udd', [monitor['node'], gx, gy])
                        if self._sleep_abortable(step_s):
                            break
            elif 0 <= prev_idx < len(self.monitors):
                pm = self.monitors[prev_idx]
                ppos = pm.get('position')
                dpos = monitor.get('position')
                if ppos and dpos:
                    gx0, gy0 = ppos[0] + prev_lx, ppos[1] + prev_ly
                    gx1, gy1 = dpos[0] + lx, dpos[1] + ly
                    pts, dur_ms = plan_glide_points(gx0, gy0, gx1, gy1, cap_ms)
                    if len(pts) > 1 and dur_ms > 0:
                        step_s = (dur_ms / 1000.0) / len(pts)
                        for gx, gy in pts[:-1]:
                            if self._aborted_by_user or self._abort_file_exists():
                                break
                            midx, mlx, mly = self._monitor_for_global_point(gx, gy, index)
                            self.notify('NotifyPointerMotionAbsolute', 'udd', [self.monitors[midx]['node'], mlx, mly])
                            if self._sleep_abortable(step_s):
                                break

        if not self._aborted_by_user and not self._abort_file_exists():
            self.notify('NotifyPointerMotionAbsolute', 'udd', [monitor['node'], lx, ly])
            self._last_pointer = (index, lx, ly)

    def _renew_ignore_space(self, duration=0.45):
        self._ignore_space_until = max(self._ignore_space_until, time.monotonic() + duration)
        proc = self.overlay_proc
        if proc and proc.stdin:
            try:
                proc.stdin.write(f'ignore_space {duration:.2f}\n'.encode('ascii'))
                proc.stdin.flush()
            except OSError:
                pass

    def key(self, sym, down):
        if sym == 0x0020 and down:
            self._renew_ignore_space(0.45)
        self.notify('NotifyKeyboardKeysym', 'iu', [sym, int(down)])
        if down:
            if sym not in self._held_keys:
                self._held_keys.append(sym)
        elif sym in self._held_keys:
            self._held_keys.remove(sym)

    def release_all_buttons(self):
        for btn in list(self._held_buttons):
            try:
                self.notify('NotifyPointerButton', 'iu', [btn, 0])
            except Exception:
                pass
        self._held_buttons.clear()

    def release_all_keys(self):
        for sym in list(reversed(self._held_keys)):
            try:
                self.notify('NotifyKeyboardKeysym', 'iu', [sym, 0])
            except Exception:
                pass
        self._held_keys = []

    def _sleep_abortable(self, seconds):
        deadline = time.monotonic() + max(0.0, seconds)
        while True:
            if self._aborted_by_user or self._abort_file_exists():
                return True
            rem = deadline - time.monotonic()
            if rem <= 0:
                return False
            time.sleep(min(0.04, rem))

    def key_until(self, symbols, u):
        cond = u.get('condition')
        mode = u.get('mode') or 'pulse'
        if cond in ('window_title_contains', 'element_appears') and _get_atspi() is None:
            return {'until': True, 'condition': cond, 'mode': mode, 'matched': False,
                    'reason': 'unsupported', 'status': 'unsupported', 'polls': 0, 'heldMs': 0, 'elapsedMs': 0,
                    'error': f'key.until {cond} is not supported on Ubuntu Wayland (AT-SPI2 unavailable)'}
        if cond not in ('window_title_contains', 'element_appears', 'screen_changed', 'screen_stable', 'region_changed', 'region_stable'):
            raise ValueError(f'Unsupported key.until condition: {cond}')

        roi = u.get('roi')
        coord_wh = self.coord(self.monitors[self.selected]) if roi is not None else None
        baseline = None
        if cond in ('screen_changed', 'region_changed'):
            baseline = thumb_of(self.grab(), roi=roi, coord_wh=coord_wh)

        max_s = min(15.0, max(0.2, int(u.get('maxMs', 8000)) / 1000.0))
        check_s = min(1.0, max(0.04, int(u.get('checkEveryMs', 80)) / 1000.0))
        pulse_s = min(0.5, max(0.03, int(u.get('pulseMs', 120)) / 1000.0))

        result = {'until': True, 'condition': cond, 'mode': mode, 'matched': False}
        start = time.monotonic()
        prev_state = (baseline, 0.0, None) if cond in ('screen_stable', 'region_stable') else (None, 0.0, None)
        polls = 0
        held_ms = 0.0
        reason = 'timeout'

        if mode == 'hold':
            pressed = []
            held_start = None
            try:
                if self._aborted_by_user or self._abort_file_exists():
                    reason = 'aborted'
                else:
                    for sym in symbols:
                        self.key(sym, True)
                        pressed.append(sym)
                    held_start = time.monotonic()
                    while True:
                        rem = max_s - (time.monotonic() - start)
                        if rem <= 0:
                            reason = 'timeout'
                            break
                        if 0x0020 in pressed:
                            self._renew_ignore_space(0.45)
                        if self._sleep_abortable(min(check_s, rem)):
                            reason = 'aborted'
                            break
                        polls += 1
                        now = time.monotonic() - start
                        matched, updates, baseline, prev_state = self._evaluate_until(cond, u, baseline, prev_state, now)
                        result.update(updates)
                        if matched:
                            result['matched'] = True
                            reason = 'condition_met'
                            break
                        if (time.monotonic() - start) >= max_s:
                            reason = 'timeout'
                            break
            finally:
                if held_start is not None:
                    held_ms += (time.monotonic() - held_start) * 1000.0
                for sym in reversed(pressed):
                    try:
                        self.key(sym, False)
                    except Exception:
                        pass
        else:
            while True:
                if self._aborted_by_user or self._abort_file_exists():
                    reason = 'aborted'
                    break
                rem = max_s - (time.monotonic() - start)
                if rem <= 0:
                    reason = 'timeout'
                    break
                pressed = []
                t0_pulse = time.monotonic()
                aborted_pulse = False
                try:
                    for sym in symbols:
                        self.key(sym, True)
                        pressed.append(sym)
                    aborted_pulse = self._sleep_abortable(min(pulse_s, rem))
                finally:
                    held_ms += (time.monotonic() - t0_pulse) * 1000.0
                    for sym in reversed(pressed):
                        try:
                            self.key(sym, False)
                        except Exception:
                            pass
                if aborted_pulse:
                    reason = 'aborted'
                    break
                rem = max_s - (time.monotonic() - start)
                if rem > 0:
                    if self._sleep_abortable(min(check_s, rem)):
                        reason = 'aborted'
                        break
                polls += 1
                now = time.monotonic() - start
                matched, updates, baseline, prev_state = self._evaluate_until(cond, u, baseline, prev_state, now)
                result.update(updates)
                if matched:
                    result['matched'] = True
                    reason = 'condition_met'
                    break
                if (time.monotonic() - start) >= max_s:
                    reason = 'timeout'
                    break

        if reason == 'aborted':
            self._aborted_by_user = True
            raise RuntimeError('Controle interrompido pelo usuário (Espaço).')

        result.update({
            'reason': reason,
            'status': 'matched' if result['matched'] else 'timeout',
            'polls': polls,
            'heldMs': round(held_ms),
            'elapsedMs': round((time.monotonic() - start) * 1000),
        })
        return result

    def chord(self, symbols, hold_ms=0):
        pressed = []
        try:
            for sym in symbols:
                self.key(sym, True)
                pressed.append(sym)
            if hold_ms > 0:
                time.sleep(min(3.0, max(0.0, hold_ms / 1000.0)))
        finally:
            for sym in reversed(pressed):
                self.key(sym, False)

    def action(self, a):
        t_action0 = time.perf_counter()
        action = a['action']
        fmt = a.get('format', 'png')
        quality = a.get('quality', 75)
        do_capture = a.get('capture', True)
        if action == 'open':
            if self._aborted_by_user or self._abort_file_exists():
                self._aborted_by_user = True
                raise RuntimeError('Controle interrompido pelo usuário (Espaço).')
            return self.open(a.get('monitor', 0), fmt=fmt, quality=quality, opts=a, capture=do_capture)
        if action == 'close':
            self.close()
            return {'closed': True}
        if action == 'stop':
            self.close()
            return {'stopped': True, 'closed': True}
        if self._aborted_by_user or self._abort_file_exists():
            self._aborted_by_user = True
            raise RuntimeError('Controle interrompido pelo usuário (Espaço).')
        if action in ('elements', 'click_mark') or a.get('marks'):
            if _get_atspi() is None:
                raise RuntimeError('AT-SPI2 (gir1.2-atspi-2.0) is not available in this session')
        if not self.monitors:
            raise RuntimeError('Call open first')
        self.select(a.get('monitor', self.selected))
        if action not in ('screenshot', 'wait', 'wait_until', 'list_monitors', 'select_monitor', 'elements') and self.devices & 3 != 3:
            raise RuntimeError('Input permission not granted. Reopen and enable remote control in the Ubuntu dialog')
        extra = {}
        if action == 'elements':
            extracted = self.extract_elements(a.get('window'))
            mon = self.monitors[self.selected]
            if not do_capture:
                return {**self.info(captured=False), 'elements': self._scaled_elements(extracted['elements'], mon),
                        'elementsCount': len(extracted['elements']), 'windowTitle': extracted['windowTitle']}
            frame = self.capture(fmt=fmt, quality=quality, opts=a)
            return {**frame, 'elements': self._scaled_elements(extracted['elements'], mon),
                    'elementsCount': len(extracted['elements']), 'windowTitle': extracted['windowTitle']}
        if action == 'screenshot' and a.get('marks') and (not self.has_last_elements or self.last_elements_monitor != self.selected):
            self.extract_elements(None)
        glide_ms = int(a.get('glideMs') or 0)
        if action == 'click_mark':
            mark = a.get('mark')
            if mark is None:
                raise ValueError('click_mark requires mark')
            if not self.has_last_elements or not self.last_elements:
                raise RuntimeError('No elements captured; call elements first')
            if a.get('monitor') is not None and int(a['monitor']) != self.last_elements_monitor:
                raise ValueError('Last elements belong to a different monitor; call elements again')
            mark_num = int(mark)
            if mark_num < 1 or mark_num > len(self.last_elements):
                raise ValueError(f'Mark {mark_num} out of range (1..{len(self.last_elements)})')
            self.select(self.last_elements_monitor)
            target_el = self.last_elements[mark_num - 1]
            cx, cy = target_el['center']['x'], target_el['center']['y']
            self.move(cx, cy, self.last_elements_monitor, glide_ms=glide_ms, native=True)
            self._held_buttons.add(272)
            self.notify('NotifyPointerButton', 'iu', [272, 1])
            try:
                self._sleep_abortable(.02)
            finally:
                self._held_buttons.discard(272)
                if self.session is not None:
                    self.notify('NotifyPointerButton', 'iu', [272, 0])
            extra = {'target': {'name': target_el['name'], 'controlType': target_el['controlType'],
                                'automationId': target_el['automationId'], 'windowTitle': self.last_elements_window_title}}
        if action == 'drag':
            origin = self.selected
            self.validate_point(a.get('toMonitor', origin), a['toX'], a['toY'])
            self.select(origin)
        if action in ('click', 'double_click', 'right_click', 'move', 'drag') or (action == 'scroll' and 'x' in a and 'y' in a):
            self.move(a['x'], a['y'], glide_ms=glide_ms)
        hold_ms = 0
        if action in ('click', 'double_click', 'right_click', 'drag'):
            button = 273 if action == 'right_click' else 272
            for _ in range(2 if action == 'double_click' else 1):
                self._held_buttons.add(button)
                self.notify('NotifyPointerButton', 'iu', [button, 1])
                try:
                    if action == 'drag':
                        # Activate the client's/compositor's drag threshold before crossing streams.
                        if self._sleep_abortable(.03):
                            break
                        w, _ = self.coord(self.monitors[self.selected])
                        nudge = 8 if a['x'] + 8 < w else -min(8, a['x'])
                        self.move(a['x'] + nudge, a['y'], glide_ms=min(glide_ms, 80) if glide_ms > 0 else 0)
                        if self._sleep_abortable(.04):
                            break
                        self.move(a['toX'], a['toY'], a.get('toMonitor', self.selected), glide_ms=glide_ms)
                        if self._sleep_abortable(.04):
                            break
                    else:
                        self._sleep_abortable(.02)
                finally:
                    self._held_buttons.discard(button)
                    if self.session is not None:
                        self.notify('NotifyPointerButton', 'iu', [button, 0])
        elif action == 'type':
            if a.get('clearFirst'):
                self.chord([0xffe3, 0x61])
                self.chord([0xff08])
            if ' ' in a['text']:
                ignore_dur = round(0.45 + len(a['text']) * 0.015, 2)
                self._ignore_space_until = max(self._ignore_space_until, time.monotonic() + ignore_dur)
                proc = self.overlay_proc
                if proc and proc.stdin:
                    try:
                        proc.stdin.write(f'ignore_space {ignore_dur}\n'.encode('ascii'))
                        proc.stdin.flush()
                    except OSError:
                        pass
            for char in a['text']:
                code = ord(char)
                sym = 0xff0d if char == '\n' else (code if code <= 255 else 0x01000000 | code)
                self.key(sym, True)
                self.key(sym, False)
        elif action == 'key':
            keys = {'Enter': 0xff0d, 'Tab': 0xff09, 'Escape': 0xff1b, 'Backspace': 0xff08,
                    'Delete': 0xffff, 'Left': 0xff51, 'Up': 0xff52, 'Right': 0xff53, 'Down': 0xff54,
                    'Home': 0xff50, 'End': 0xff57, 'PageUp': 0xff55, 'PageDown': 0xff56,
                    'Control': 0xffe3, 'Shift': 0xffe1, 'Alt': 0xffe9,
                    'Super': 0xffeb, 'Space': 0x0020}
            symbols = [keys[k] if k in keys else ord(k) for k in a['keys']]
            if a.get('until'):
                extra = self.key_until(symbols, a['until'])
            else:
                hold_ms = max(0, min(3000, int(a.get('holdMs', 0) or 0)))
                for _ in range(max(1, min(50, int(a.get('repeat', 1))))):
                    self.chord(symbols, hold_ms=hold_ms)
        elif action == 'scroll':
            dx, dy = float(a.get('dx', 0)), float(a.get('dy', 0))
            self.call(RD, 'NotifyPointerAxis', '(oa{sv}dd)', (self.session, {'finish': GLib.Variant('b', True)}, dx, dy))
            if dy:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [0, 1 if dy > 0 else -1])
            if dx:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [1, 1 if dx > 0 else -1])
        elif action == 'wait':
            time.sleep(a.get('ms', 250)/1000)
        elif action == 'wait_until':
            extra = self.wait_until(a)

        t_after_action = time.perf_counter()
        read_only_action = action in ('screenshot', 'list_monitors', 'select_monitor', 'wait', 'wait_until', 'elements')
        settle_ms = a.get('settleMs')
        if settle_ms is None:
            settle_ms = 0 if (not do_capture or read_only_action or (action == 'key' and (hold_ms >= 80 or bool(a.get('until'))))) else 60
        if settle_ms > 0:
            time.sleep(settle_ms / 1000.0)
        t_after_settle = time.perf_counter()

        expect = a.get('expect')
        if isinstance(expect, dict) and expect.get('kind') == 'window_title_contains':
            Atspi = _get_atspi()
            needle = (expect.get('text') or '').strip().lower()
            matched_win = None
            if Atspi is not None and needle:
                wins = self._list_atspi_windows(Atspi)
                matched_win = next((w for w in wins if needle in w['title'].lower() or needle in w['app_name'].lower()), None)
            if not matched_win:
                frame = self.capture(fmt=fmt, quality=quality, opts=a)
                return {
                    **frame,
                    'status': 'expectation_failed',
                    'error': f"No window title contains '{expect.get('text')}'" if Atspi is not None else 'window_title_contains is not supported on Ubuntu Wayland',
                    'workerTiming': {
                        'actionMs': round((t_after_action - t_action0) * 1000, 1),
                        'settleMs': round((t_after_settle - t_after_action) * 1000, 1),
                        'captureMs': round((time.perf_counter() - t_after_settle) * 1000, 1),
                        'imageBytes': int(len(frame['image']) * 3 / 4),
                        'base64Bytes': len(frame['image']),
                    },
                }

        if not do_capture:
            return {
                **self.info(captured=False),
                **extra,
                'workerTiming': {
                    'actionMs': round((t_after_action - t_action0) * 1000, 1),
                    'settleMs': round((t_after_settle - t_after_action) * 1000, 1),
                    'captureMs': 0.0,
                },
            }

        frame = {**self.capture(fmt=fmt, quality=quality, opts=a), **extra}
        t_after_capture = time.perf_counter()
        frame['workerTiming'] = {
            'actionMs': round((t_after_action - t_action0) * 1000, 1),
            'settleMs': round((t_after_settle - t_after_action) * 1000, 1),
            'captureMs': round((t_after_capture - t_after_settle) * 1000, 1),
            'imageBytes': int(len(frame['image']) * 3 / 4),
            'base64Bytes': len(frame['image']),
        }
        return frame

    def close(self):
        should_notify = False
        with self._close_lock:
            should_notify = self._notify_on_close
            self._notify_on_close = False
            self.release_all_buttons()
            self.release_all_keys()
            self._last_pointer = None
            self._stop_overlay()
            for monitor in self.monitors:
                if monitor.get('pipeline'):
                    monitor['pipeline'].set_state(Gst.State.NULL)
            self.monitors = []
            self.selected = 0
            self.last_elements = []
            self.last_elements_monitor = None
            self.last_elements_window_title = ''
            self.has_last_elements = False
            if self.fd is not None:
                try:
                    os.close(self.fd)
                except OSError:
                    pass
                self.fd = None
            if self.session:
                try:
                    self.call('org.freedesktop.portal.Session', 'Close', '()', (), self.session)
                except GLib.Error:
                    pass
                self.session = None
        if should_notify:
            self._notify_desktop(
                'EchoFlow concluído',
                'Controle da tela encerrado. Você já pode usar o mouse e o teclado.',
            )

if __name__ == '__main__':
    desktop = Desktop()
    atexit.register(desktop.close)
    start_ppid = os.getppid()
    owner_pids = _parse_owner_pids()

    def _watch_owners():
        while True:
            time.sleep(0.3)
            if (start_ppid > 1 and os.getppid() != start_ppid) or _any_owner_dead(owner_pids):
                desktop._notify_on_close = False
                try:
                    desktop.close()
                except Exception:
                    pass
                os._exit(0)

    threading.Thread(target=_watch_owners, daemon=True).start()

    def _on_term_signal(_signum, _frame):
        desktop._notify_on_close = False
        desktop.close()
        raise SystemExit(0)

    for _sig in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        try:
            signal.signal(_sig, _on_term_signal)
        except Exception:
            pass

    try:
        for line in sys.stdin:
            try:
                result = desktop.action(json.loads(line))
                with desktop._stdout_lock:
                    print(json.dumps({'ok': True, **result}), flush=True)
            except Exception as exc:
                desktop.close()
                with desktop._stdout_lock:
                    print(json.dumps({'ok': False, 'error': str(exc)}), flush=True)
    finally:
        desktop._notify_on_close = False
        desktop.close()
