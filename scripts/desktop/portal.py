"""Ubuntu Wayland worker. JSON lines on stdin/stdout; no shell commands."""
import base64
import json
import os
import subprocess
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
NOTIFICATIONS_BUS = 'org.freedesktop.Notifications'
NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'


class Desktop:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.session = None
        self.monitors = []
        self.selected = 0
        self.fd = None
        self.overlay_proc = None
        self.permission_persisted = False
        self.restored_without_prompt = False
        self._notify_on_close = False
        self.held_buttons = set()
        self.held_keys = []
        self.last_elements = []
        self.last_elements_monitor = None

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
            self.overlay_proc = subprocess.Popen(
                [sys.executable, '-B', overlay_script],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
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

    def _open_once(self, monitor_index=0, restore_token=None, fmt='png', quality=75):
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
        new_token = result.get('restore_token')
        if isinstance(new_token, str) and new_token.strip():
            self._save_restore_token(new_token)
            self.permission_persisted = True
            self.restored_without_prompt = bool(restore_token)
        else:
            self.permission_persisted = False
            self.restored_without_prompt = False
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
        first = self.capture(fmt=fmt, quality=quality)
        self._notify_on_close = True
        self._start_overlay()
        return {**first, 'permissionPersisted': self.permission_persisted, 'restoredWithoutPrompt': self.restored_without_prompt}

    def open(self, monitor_index=0, fmt='png', quality=75):
        self.close()
        t_start = time.perf_counter()
        saved_token = self._load_restore_token()
        try:
            res = self._open_once(monitor_index, restore_token=saved_token, fmt=fmt, quality=quality)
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
                    return self._open_once(monitor_index, restore_token=None, fmt=fmt, quality=quality)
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

    def _try_open_image(self, data):
        try:
            from io import BytesIO
            from PIL import Image
            img = Image.open(BytesIO(data))
            img.load()
            return img
        except Exception:
            return None

    def _compute_delta(self, monitor, data, width, height):
        img = self._try_open_image(data)
        if img is None:
            return None, None
        thumb = img.convert('L').resize((64, 36))
        curr = thumb.tobytes()
        prev = monitor.get('last_thumb')
        monitor['last_thumb'] = curr
        if prev is None or len(prev) != len(curr):
            return None, img
        changed = []
        total_diff = 0
        for idx, (a, b) in enumerate(zip(prev, curr)):
            diff = abs(a - b)
            total_diff += diff
            if diff >= 12:
                changed.append((idx % 64, idx // 64))
        mean_diff = round(total_diff / len(curr), 2)
        changed_pct = round(len(changed) * 100.0 / len(curr), 2)
        if not changed:
            return {'x': 0, 'y': 0, 'width': 0, 'height': 0, 'changedPct': 0.0, 'meanDiff': mean_diff}, img
        gx0 = min(x for x, _ in changed)
        gx1 = max(x for x, _ in changed) + 1
        gy0 = min(y for _, y in changed)
        gy1 = max(y for _, y in changed) + 1
        x = int(gx0 * width / 64)
        y = int(gy0 * height / 36)
        bw = max(1, int(gx1 * width / 64) - x)
        bh = max(1, int(gy1 * height / 36) - y)
        return {'x': x, 'y': y, 'width': bw, 'height': bh, 'changedPct': changed_pct, 'meanDiff': mean_diff}, img

    def _extract_atspi_elements(self, mon_x, mon_y, mon_w, mon_h, window_filter=None, limit=100):
        results = []
        try:
            gi.require_version('Atspi', '2.0')
            from gi.repository import Atspi
            desktop = Atspi.get_desktop(0)
            roles = {
                Atspi.Role.PUSH_BUTTON, Atspi.Role.TOGGLE_BUTTON, Atspi.Role.CHECK_BOX,
                Atspi.Role.RADIO_BUTTON, Atspi.Role.TEXT, Atspi.Role.ENTRY,
                Atspi.Role.LINK, Atspi.Role.MENU_ITEM, Atspi.Role.COMBO_BOX,
                Atspi.Role.PAGE_TAB, Atspi.Role.ICON,
            }
            def walk(node, depth=0):
                if len(results) >= limit or depth > 10 or node is None:
                    return
                try:
                    role = node.get_role()
                    if role in roles:
                        ext = Atspi.Component.get_extents(node, Atspi.CoordType.SCREEN)
                        if ext.width > 4 and ext.height > 4 and mon_x <= ext.x < mon_x + mon_w and mon_y <= ext.y < mon_y + mon_h:
                            rx = ext.x - mon_x
                            ry = ext.y - mon_y
                            bw = min(ext.width, mon_w - rx)
                            bh = min(ext.height, mon_h - ry)
                            name = (node.get_name() or '').strip()[:80]
                            results.append({
                                'id': len(results) + 1,
                                'name': name,
                                'controlType': node.get_role_name() or 'control',
                                'bounds': {'x': int(rx), 'y': int(ry), 'width': int(bw), 'height': int(bh)},
                                'center': {'x': int(rx + bw // 2), 'y': int(ry + bh // 2)},
                            })
                    for i in range(node.get_child_count()):
                        if len(results) >= limit:
                            break
                        walk(node.get_child_at_index(i), depth + 1)
                except Exception:
                    return
            for i in range(desktop.get_child_count()):
                if len(results) >= limit:
                    break
                app = desktop.get_child_at_index(i)
                if window_filter and window_filter.lower() not in (app.get_name() or '').lower():
                    continue
                walk(app, 0)
        except Exception:
            pass
        return results

    def extract_elements(self, window_filter=None):
        if not self.monitors:
            raise RuntimeError('Call open first')
        monitor = self.monitors[self.selected]
        if monitor['pixels'] is None:
            self.capture()
        w, h = monitor['pixels']
        pos = monitor.get('position') or (0, 0)
        elements = self._extract_atspi_elements(pos[0], pos[1], w, h, window_filter=window_filter)
        source = 'at-spi2'
        if not elements:
            source = 'grid-anchors'
            cols, rows = 4, 4
            for r in range(rows):
                for c in range(cols):
                    label = f'{chr(65 + c)}{r + 1}'
                    bx = int(c * w / cols)
                    by = int(r * h / rows)
                    bw = max(1, int((c + 1) * w / cols) - bx)
                    bh = max(1, int((r + 1) * h / rows) - by)
                    elements.append({
                        'id': len(elements) + 1,
                        'name': f'Region {label}',
                        'controlType': 'anchor',
                        'bounds': {'x': bx, 'y': by, 'width': bw, 'height': bh},
                        'center': {'x': bx + bw // 2, 'y': by + bh // 2},
                    })
        self.last_elements = elements
        self.last_elements_monitor = self.selected
        return {'elements': elements, 'elementsCount': len(elements), 'elementsSource': source}

    def capture(self, fmt='png', quality=75, crop=None, grid=False, marks=False):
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
        import struct
        pixels = struct.unpack('>II', data[16:24])
        if monitor['pixels'] is not None and pixels != monitor['pixels']:
            raise RuntimeError('Monitor resolution changed; reopen the portal session')
        monitor['pixels'] = pixels
        delta_bbox, img = self._compute_delta(monitor, data, pixels[0], pixels[1])
        mime_type = 'image/png'
        out_fmt = 'png'
        out_w, out_h = pixels[0], pixels[1]
        applied_crop = None
        if img is not None and (fmt == 'jpeg' or crop or grid or marks):
            from io import BytesIO
            from PIL import Image, ImageDraw
            canvas = img.convert('RGBA')
            if marks and self.last_elements:
                draw = ImageDraw.Draw(canvas)
                for el in self.last_elements:
                    b = el['bounds']
                    x0, y0 = b['x'], b['y']
                    x1, y1 = min(pixels[0] - 1, x0 + b['width']), min(pixels[1] - 1, y0 + b['height'])
                    draw.rectangle([x0, y0, x1, y1], outline=(220, 38, 38, 230), width=2)
                    tag = str(el['id'])
                    draw.rectangle([x0, max(0, y0 - 14), min(pixels[0], x0 + 8 * len(tag) + 6), max(14, y0)], fill=(185, 28, 28, 235))
                    draw.text((x0 + 3, max(1, y0 - 13)), tag, fill=(255, 255, 255, 255))
            if crop:
                cx = max(0, min(pixels[0] - 1, int(crop['x'])))
                cy = max(0, min(pixels[1] - 1, int(crop['y'])))
                cw = max(1, min(pixels[0] - cx, int(crop['width'])))
                ch = max(1, min(pixels[1] - cy, int(crop['height'])))
                canvas = canvas.crop((cx, cy, cx + cw, cy + ch))
                out_w, out_h = cw, ch
                applied_crop = {'x': cx, 'y': cy, 'width': cw, 'height': ch}
            if grid:
                overlay = Image.new('RGBA', canvas.size, (0, 0, 0, 0))
                draw = ImageDraw.Draw(overlay)
                ox = applied_crop['x'] if applied_crop else 0
                oy = applied_crop['y'] if applied_crop else 0
                gw, gh = canvas.size
                for c in range(4):
                    x_line = int(c * gw / 4)
                    if c > 0:
                        draw.line([(x_line, 0), (x_line, gh)], fill=(0, 220, 255, 130), width=1)
                    for r in range(4):
                        y_line = int(r * gh / 4)
                        if c == 0 and r > 0:
                            draw.line([(0, y_line), (gw, y_line)], fill=(0, 220, 255, 130), width=1)
                        cx_abs = int(ox + (c + 0.5) * gw / 4)
                        cy_abs = int(oy + (r + 0.5) * gh / 4)
                        lbl = f'{chr(65 + c)}{r + 1}:{cx_abs},{cy_abs}'
                        lx = x_line + 4
                        ly = y_line + 4
                        draw.rectangle([lx, ly, min(gw, lx + 7 * len(lbl) + 4), min(gh, ly + 14)], fill=(0, 0, 0, 165))
                        draw.text((lx + 2, ly + 1), lbl, fill=(0, 255, 255, 240))
                canvas = Image.alpha_composite(canvas, overlay)
            out = BytesIO()
            rgb = canvas.convert('RGB')
            if fmt == 'jpeg':
                rgb.save(out, format='JPEG', quality=int(quality), optimize=True)
                mime_type = 'image/jpeg'
                out_fmt = 'jpeg'
            else:
                rgb.save(out, format='PNG')
            data = out.getvalue()
        return {'image': base64.b64encode(data).decode(), 'width': out_w, 'height': out_h,
                'coordinateWidth': pixels[0], 'coordinateHeight': pixels[1],
                'logicalWidth': monitor['size'][0], 'logicalHeight': monitor['size'][1],
                'format': out_fmt, 'mimeType': mime_type,
                'marksDrawn': bool(marks),
                **({'crop': applied_crop} if applied_crop else {}),
                **({'deltaBbox': delta_bbox} if delta_bbox is not None else {}),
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

    def _keysym(self, key_name):
        keys = {'Enter': 0xff0d, 'Tab': 0xff09, 'Escape': 0xff1b, 'Backspace': 0xff08,
                'Delete': 0xffff, 'Left': 0xff51, 'Up': 0xff52, 'Right': 0xff53, 'Down': 0xff54,
                'Home': 0xff50, 'End': 0xff57, 'Control': 0xffe3, 'Shift': 0xffe1, 'Alt': 0xffe9, 'Space': 0x0020}
        return keys[key_name] if key_name in keys else ord(key_name)

    def _button_code(self, name):
        return {'left': 272, 'right': 273, 'middle': 274}[name]

    def release_inputs(self):
        for btn in sorted(list(self.held_buttons)):
            try:
                if self.session:
                    self.notify('NotifyPointerButton', 'iu', [btn, 0])
            except Exception:
                pass
        self.held_buttons.clear()
        for sym in reversed(list(self.held_keys)):
            try:
                if self.session:
                    self.key(sym, False)
            except Exception:
                pass
        self.held_keys.clear()

    def _roi_changed(self, data_a, data_b, roi=None, min_pct=2.0):
        img_a = self._try_open_image(data_a)
        img_b = self._try_open_image(data_b)
        if img_a is None or img_b is None:
            return data_a != data_b, 100.0 if data_a != data_b else 0.0
        if roi:
            box = (roi['x'], roi['y'], roi['x'] + roi['width'], roi['y'] + roi['height'])
            img_a = img_a.crop(box)
            img_b = img_b.crop(box)
        ga = img_a.convert('L').resize((32, 32)).tobytes()
        gb = img_b.convert('L').resize((32, 32)).tobytes()
        diff_px = sum(1 for a, b in zip(ga, gb) if abs(a - b) >= 12)
        pct = round(diff_px * 100.0 / len(ga), 2)
        return pct >= float(min_pct), pct

    def action(self, a):
        t_action0 = time.perf_counter()
        action = a['action']
        fmt = a.get('format', 'png')
        quality = a.get('quality', 75)
        crop = a.get('crop')
        grid = bool(a.get('grid', False))
        draw_marks = bool(a.get('marks', False))
        if action == 'open':
            return self.open(a.get('monitor', 0), fmt=fmt, quality=quality)
        if action == 'close':
            self.close()
            return {'closed': True}
        if action == 'stop':
            self.close()
            return {'stopped': True, 'closed': True}
        if not self.monitors:
            raise RuntimeError('Call open first')
        if action == 'click_mark':
            if 'mark' not in a:
                raise RuntimeError('click_mark requires mark')
            if not self.last_elements:
                raise RuntimeError('No elements captured; call elements first')
            if a.get('monitor') is not None and a['monitor'] != self.last_elements_monitor:
                raise RuntimeError('Last elements belong to a different monitor; call elements again')
            idx = int(a['mark']) - 1
            if idx < 0 or idx >= len(self.last_elements):
                raise RuntimeError(f"Mark {a['mark']} out of range (1..{len(self.last_elements)})")
            if self.devices & 3 != 3:
                raise RuntimeError('Input permission not granted. Reopen and enable remote control in the Ubuntu dialog')
            self.select(self.last_elements_monitor)
            center = self.last_elements[idx]['center']
            self.move(center['x'], center['y'])
            self.notify('NotifyPointerButton', 'iu', [272, 1])
            try:
                time.sleep(.05)
            finally:
                self.notify('NotifyPointerButton', 'iu', [272, 0])
            time.sleep(.15)
            return self.capture(fmt=fmt, quality=quality, grid=grid)
        self.select(a.get('monitor', self.selected))
        if action == 'elements':
            extracted = self.extract_elements(a.get('window'))
            frame = self.capture(fmt=fmt, quality=quality, grid=grid, marks=draw_marks)
            return {**frame, **extracted}
        if action not in ('screenshot', 'wait', 'list_monitors', 'select_monitor', 'elements') and self.devices & 3 != 3:
            raise RuntimeError('Input permission not granted. Reopen and enable remote control in the Ubuntu dialog')
        if action == 'drag':
            origin = self.selected
            self.validate_point(a.get('toMonitor', origin), a['toX'], a['toY'])
            self.select(origin)
        if action == 'move_relative':
            self.notify('NotifyPointerMotion', 'dd', [float(a['dx']), float(a['dy'])])
        if action == 'mouse_down':
            btn = self._button_code(a['button'])
            self.notify('NotifyPointerButton', 'iu', [btn, 1])
            self.held_buttons.add(btn)
        elif action == 'mouse_up':
            btn = self._button_code(a['button'])
            self.notify('NotifyPointerButton', 'iu', [btn, 0])
            self.held_buttons.discard(btn)
        elif action == 'key_down':
            sym = self._keysym(a['keys'][0])
            self.key(sym, True)
            if sym not in self.held_keys:
                self.held_keys.append(sym)
        elif action == 'key_up':
            sym = self._keysym(a['keys'][0])
            self.key(sym, False)
            if sym in self.held_keys:
                self.held_keys.remove(sym)
        if action in ('click', 'double_click', 'right_click', 'move', 'drag') or (action == 'scroll' and 'x' in a and 'y' in a):
            self.move(a['x'], a['y'])
        if action in ('click', 'double_click', 'right_click', 'drag'):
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
            symbols = [self._keysym(k) for k in a['keys']]
            pressed = []
            try:
                for sym in symbols:
                    self.key(sym, True)
                    pressed.append(sym)
            finally:
                for sym in reversed(pressed):
                    self.key(sym, False)
        elif action == 'scroll':
            dx, dy = float(a.get('dx', 0)), float(a.get('dy', 0))
            self.call(RD, 'NotifyPointerAxis', '(oa{sv}dd)', (self.session, {'finish': GLib.Variant('b', True)}, dx, dy))
            if dy:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [0, 1 if dy > 0 else -1])
            if dx:
                self.notify('NotifyPointerAxisDiscrete', 'ui', [1, 1 if dx > 0 else -1])
        elif action == 'wait':
            time.sleep(a.get('ms', 250)/1000)
        elif action == 'watch_roi':
            timeout_ms = int(a.get('timeoutMs', 1500))
            min_pct = float(a.get('minChangedPct', 2.0))
            roi = a.get('roi')
            hold_syms = [self._keysym(k) for k in (a.get('holdKeys') or [])]
            base_frame = self.capture(fmt='png')
            base_bytes = base64.b64decode(base_frame['image'])
            t0 = time.perf_counter()
            triggered = False
            changed_pct = 0.0
            pressed_syms = []
            try:
                for sym in hold_syms:
                    self.key(sym, True)
                    pressed_syms.append(sym)
                while (time.perf_counter() - t0) * 1000 < timeout_ms:
                    cur_frame = self.capture(fmt='png')
                    cur_bytes = base64.b64decode(cur_frame['image'])
                    hit, changed_pct = self._roi_changed(base_bytes, cur_bytes, roi=roi, min_pct=min_pct)
                    if hit:
                        triggered = True
                        break
                    time.sleep(0.025)
            finally:
                for sym in reversed(pressed_syms):
                    self.key(sym, False)
            out_frame = self.capture(fmt=fmt, quality=quality, grid=grid)
            out_frame['triggered'] = triggered
            out_frame['changedPct'] = changed_pct
            out_frame['elapsedMs'] = round((time.perf_counter() - t0) * 1000, 1)
            return out_frame

        t_after_action = time.perf_counter()
        do_capture = a.get('capture', True)
        read_only_action = action in ('screenshot', 'list_monitors', 'select_monitor', 'wait', 'elements')
        settle_ms = a.get('settleMs')
        if settle_ms is None:
            settle_ms = 0 if (not do_capture or read_only_action) else 150
        if a.get('settleOnStable') and settle_ms > 0:
            deadline = time.perf_counter() + (settle_ms / 1000.0)
            prev_bytes = None
            while time.perf_counter() < deadline:
                snap = self.capture(fmt='png')
                cur_bytes = base64.b64decode(snap['image'])
                if prev_bytes is not None:
                    changed, _ = self._roi_changed(prev_bytes, cur_bytes, min_pct=0.5)
                    if not changed:
                        break
                prev_bytes = cur_bytes
                time.sleep(0.025)
        elif settle_ms > 0:
            time.sleep(settle_ms / 1000.0)
        t_after_settle = time.perf_counter()

        expect = a.get('expect')
        if isinstance(expect, dict) and expect.get('kind') == 'window_title_contains':
            frame = self.capture(fmt=fmt, quality=quality, crop=crop, grid=grid, marks=draw_marks)
            return {
                **frame,
                'status': 'expectation_failed',
                'error': 'window_title_contains is not supported on Ubuntu Wayland',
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
                'captured': False,
                'monitor': self.selected,
                'workerTiming': {
                    'actionMs': round((t_after_action - t_action0) * 1000, 1),
                    'settleMs': round((t_after_settle - t_after_action) * 1000, 1),
                    'captureMs': 0.0,
                },
            }

        frame = self.capture(fmt=fmt, quality=quality, crop=crop, grid=grid, marks=draw_marks)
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
        self.release_inputs()
        should_notify = self._notify_on_close
        self._notify_on_close = False
        self._stop_overlay()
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
        if should_notify:
            self._notify_desktop(
                'EchoFlow concluído',
                'Controle da tela encerrado. Você já pode usar o mouse e o teclado.',
            )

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
