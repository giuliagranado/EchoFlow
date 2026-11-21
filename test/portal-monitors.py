"""Portable worker contract tests with fake portal/PipeWire, no graphical session."""
import importlib.util
from pathlib import Path
import struct
import sys
import types
import unittest
from unittest.mock import Mock, patch

gi = types.ModuleType('gi')
gi.require_version = lambda *_: None
repo = types.ModuleType('gi.repository')
repo.Gio = types.SimpleNamespace(bus_get_sync=lambda *_: Mock(), BusType=types.SimpleNamespace(SESSION=1),
                               DBusCallFlags=types.SimpleNamespace(NONE=0))
repo.GLib = types.SimpleNamespace(Variant=lambda _, value: value, Error=RuntimeError)
repo.Gst = types.SimpleNamespace(init=lambda _: None, SECOND=1, State=types.SimpleNamespace(PLAYING='playing', NULL='null'))
sys.modules['gi'] = gi
sys.modules['gi.repository'] = repo
spec = importlib.util.spec_from_file_location('portal', Path(__file__).resolve().parents[1] / 'scripts/desktop/portal.py')
portal = importlib.util.module_from_spec(spec)
spec.loader.exec_module(portal)

class Pipeline:
    def __init__(self, width, height):
        self.states = []
        data = b'\0'*16 + struct.pack('>II', width, height)
        self.sample = Mock()
        buffer = self.sample.get_buffer.return_value
        buffer.get_size.return_value = len(data)
        buffer.extract_dup.return_value = data
        self.sink = Mock()
        self.sink.emit.return_value = self.sample
    def get_by_name(self, _):
        return self.sink
    def set_state(self, state):
        self.states.append(state)

class MonitorsTest(unittest.TestCase):
    def setUp(self):
        self.desktop = portal.Desktop()
        self.pipelines = [Pipeline(1440, 900), Pipeline(1700, 960)]
        self.desktop.request = Mock(side_effect=[{'session_handle':'/test'}, {}, {}, {'devices':3,'streams':[
            (101, {'size':(1440,900),'position':(0,0)}),
            (202, {'size':(1360,768),'position':(1440,132)})]}])
        self.desktop.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda:(0,)),Mock(get=lambda _:42))
        self.close_fd = patch.object(portal.os,'close').start()
        self.parse = patch.object(portal.Gst,'parse_launch',side_effect=self.pipelines,create=True).start()
        patch.object(portal.time,'sleep').start()
        self.desktop.call = Mock(return_value=())
        self.open = self.desktop.open()
    def tearDown(self):
        self.desktop.close()
        patch.stopall()
    def test_multiple_granted_streams_and_each_fresh_capture(self):
        options=self.desktop.request.call_args_list[2].args[3][-1]
        self.assertIs(options['multiple'],True)
        self.assertEqual(self.open['monitor'],0)
        self.assertEqual(len(self.open['monitors']),2)
        r=self.desktop.action({'action':'select_monitor','monitor':1})
        self.assertEqual((r['width'],r['height']),(1700,960))
        self.assertEqual(r['monitors'][1]['position'],(1440,132))
        self.assertEqual(self.desktop.action({'action':'list_monitors'})['monitor'],1)
        self.assertEqual(self.pipelines[1].sink.emit.call_args_list[-1].args,('try-pull-sample',5))
    def test_input_uses_stream_local_scale_and_never_global_offsets(self):
        self.desktop.action({'action':'move','monitor':1,'x':850,'y':480})
        args=self.desktop.call.call_args.args
        self.assertEqual(args[1],'NotifyPointerMotionAbsolute')
        self.assertEqual(args[3][2:],(202,680.,384.))
        self.desktop.action({'action':'move','monitor':0,'x':720,'y':450})
        self.assertEqual(self.desktop.call.call_args.args[3][2:],(101,720.,450.))
    def test_invalid_monitor_bounds_and_drag_target_are_rejected_before_press(self):
        for index in [-1,2,True]:
            with self.assertRaises(ValueError):self.desktop.select(index)
        with self.assertRaises(ValueError):self.desktop.action({'action':'click','monitor':1,'x':1700,'y':20})
        self.assertFalse(self.desktop.call.called)
        with self.assertRaises(ValueError):self.desktop.action({'action':'drag','monitor':0,'x':5,'y':5,'toMonitor':1,'toX':2000,'toY':5})
        self.assertFalse(self.desktop.call.called)
    def test_drag_crosses_streams_and_captures_destination(self):
        r=self.desktop.action({'action':'drag','monitor':0,'x':5,'y':5,'toMonitor':1,'toX':850,'toY':480})
        moves=[c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1]=='NotifyPointerMotionAbsolute']
        self.assertEqual(moves,[(101,5.,5.),(101,13.,5.),(202,680.,384.)])
        buttons=[c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1]=='NotifyPointerButton']
        self.assertEqual(buttons,[(272,1),(272,0)])
        self.assertEqual(r['monitor'],1)
    def test_capture_rejects_changed_resolution_and_cleanup_closes_all_pipelines(self):
        self.desktop.monitors[0]['pixels']=(1,1)
        with self.assertRaisesRegex(RuntimeError,'resolution changed'):self.desktop.capture()
        self.desktop.close()
        self.assertTrue(all(p.states[-1]=='null' for p in self.pipelines))
        self.close_fd.assert_called_once_with(42)
        self.assertEqual(self.desktop.monitors,[])
    def test_stop_and_truncated_png_frame_and_open_failure_cleanup(self):
        stopped=self.desktop.action({'action':'stop'})
        self.assertEqual(stopped,{'stopped':True,'closed':True})
        self.assertEqual(self.desktop.monitors,[])
        d=portal.Desktop()
        d.request=Mock(side_effect=[{'session_handle':'/fail'},{}, {}, {'devices':3,'streams':[(101,{'size':(1440,900),'position':(0,0)})]}])
        d.bus.call_with_unix_fd_list_sync.return_value=(Mock(unpack=lambda:(0,)),Mock(get=lambda _:99))
        d.call=Mock(return_value=())
        bad_pipe=Pipeline(100,100)
        bad_pipe.sample.get_buffer.return_value.get_size.return_value=8
        bad_pipe.sample.get_buffer.return_value.extract_dup.return_value=b'short'
        with patch.object(portal.Gst,'parse_launch',return_value=bad_pipe,create=True):
            with self.assertRaisesRegex(RuntimeError,'Invalid PNG'):d.open()
        self.assertEqual(d.monitors,[])
        self.close_fd.assert_any_call(99)

    def test_move_relative_mouse_key_down_up_and_release_on_stop_close_error(self):
        self.desktop.action({'action': 'move_relative', 'dx': 15.5, 'dy': -20.0, 'settleMs': 0})
        self.assertEqual(self.desktop.call.call_args.args[1], 'NotifyPointerMotion')
        self.assertEqual(self.desktop.call.call_args.args[3][2:], (15.5, -20.0))

        self.desktop.action({'action': 'mouse_down', 'button': 'middle', 'settleMs': 0})
        self.desktop.action({'action': 'mouse_down', 'button': 'right', 'settleMs': 0})
        self.desktop.action({'action': 'key_down', 'keys': ['space'], 'settleMs': 0})
        self.desktop.action({'action': 'key_down', 'keys': ['shift'], 'settleMs': 0})
        self.desktop.action({'action': 'key_down', 'keys': ['W'], 'settleMs': 0})
        self.assertEqual(self.desktop.held_buttons, {274, 273})
        self.assertEqual(self.desktop.held_keys, [0x0020, 0xffe1, ord('w')])

        self.desktop.action({'action': 'mouse_up', 'button': 'right', 'settleMs': 0})
        self.desktop.action({'action': 'key_up', 'keys': ['Shift'], 'settleMs': 0})
        self.assertEqual(self.desktop.held_buttons, {274})
        self.assertEqual(self.desktop.held_keys, [0x0020, ord('w')])

        self.desktop.call.reset_mock()
        self.desktop.action({'action': 'stop'})
        released_keys = [c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1] == 'NotifyKeyboardKeysym']
        released_btns = [c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1] == 'NotifyPointerButton']
        self.assertEqual(released_keys, [(ord('w'), 0), (0x0020, 0)])
        self.assertEqual(released_btns, [(274, 0)])
        self.assertEqual(self.desktop.held_keys, [])
        self.assertEqual(self.desktop.held_buttons, set())

        # Re-open and verify release on close() (which is also called on error)
        self.desktop.request = Mock(side_effect=[{'session_handle': '/test2'}, {}, {}, {'devices': 3, 'streams': [
            (101, {'size': (1440, 900), 'position': (0, 0)})]}])
        self.desktop.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 43))
        with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
            self.desktop.open()
        self.desktop.action({'action': 'key_down', 'keys': ['A'], 'settleMs': 0})
        self.desktop.action({'action': 'mouse_down', 'button': 'left', 'settleMs': 0})
        self.desktop.call.reset_mock()
        self.desktop.close()
        released_keys = [c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1] == 'NotifyKeyboardKeysym']
        released_btns = [c.args[3][2:] for c in self.desktop.call.call_args_list if c.args[1] == 'NotifyPointerButton']
        self.assertEqual(released_keys, [(ord('a'), 0)])
        self.assertEqual(released_btns, [(272, 0)])

    def test_capture_options_scale_jpeg_settle_and_dimensions(self):
        from io import BytesIO
        try:
            from PIL import Image
            has_real_pil = True
        except ImportError:
            has_real_pil = False
            fake_pil = types.ModuleType('PIL')
            fake_image_mod = types.ModuleType('PIL.Image')

            class _FakeImg:
                def __init__(self, size):
                    self.size = size
                    self.mode = 'RGB'
                def resize(self, new_size, _resample=None):
                    return _FakeImg(new_size)
                def convert(self, _mode):
                    return self
                def save(self, out_buf, format='PNG', quality=80):
                    if format == 'JPEG':
                        out_buf.write(b'\xff\xd8\xff\xe0FAKEJPEG' + f'{self.size[0]}x{self.size[1]}:q={quality}'.encode())
                    else:
                        out_buf.write(b'\x89PNG\r\n\x1a\n' + b'\0'*8 + struct.pack('>II', *self.size))

            fake_image_mod.Resampling = types.SimpleNamespace(BILINEAR=2)
            fake_image_mod.new = lambda _mode, size, color=None: _FakeImg(size)
            fake_image_mod.open = lambda _bio: _FakeImg((1440, 900))
            fake_pil.Image = fake_image_mod
            Image = fake_image_mod
            sys.modules['PIL'] = fake_pil
            sys.modules['PIL.Image'] = fake_image_mod

        buf = BytesIO()
        Image.new('RGB', (1440, 900), color=(20, 40, 60)).save(buf, format='PNG')
        real_png = buf.getvalue()
        pipe = Pipeline(1440, 900)
        pipe.sample.get_buffer.return_value.get_size.return_value = len(real_png)
        pipe.sample.get_buffer.return_value.extract_dup.return_value = real_png

        d = portal.Desktop()
        d.request = Mock(side_effect=[{'session_handle': '/fast'}, {}, {}, {'devices': 3, 'streams': [
            (101, {'size': (1440, 900), 'position': (0, 0)})]}])
        d.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 44))
        d.call = Mock(return_value=())
        with patch.object(portal.Gst, 'parse_launch', return_value=pipe, create=True):
            opened = d.action({'action': 'open', 'format': 'jpeg', 'quality': 60, 'scale': 0.5, 'settleMs': 0})
            self.assertEqual(opened['format'], 'jpeg')
            self.assertEqual(opened['mimeType'], 'image/jpeg')
            self.assertEqual(opened['scale'], 0.5)
            self.assertEqual((opened['width'], opened['height']), (720, 450))
            self.assertEqual((opened['imageWidth'], opened['imageHeight']), (720, 450))
            self.assertEqual((opened['coordinateWidth'], opened['coordinateHeight']), (1440, 900))
            raw_out = portal.base64.b64decode(opened['image'])
            if has_real_pil:
                decoded = Image.open(BytesIO(raw_out))
                self.assertEqual(decoded.format, 'JPEG')
                self.assertEqual(decoded.size, (720, 450))
            else:
                self.assertTrue(raw_out.startswith(b'\xff\xd8\xff\xe0'))
                self.assertIn(b'720x450:q=60', raw_out)
            d.close()

if __name__=='__main__':unittest.main()
