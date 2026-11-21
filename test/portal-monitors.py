"""Portable worker contract tests with fake portal/PipeWire, no graphical session."""
import importlib.util
import os
from pathlib import Path
import struct
import sys
import tempfile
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
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.env_patch = patch.dict(os.environ, {
            'ECHOFLOW_PORTAL_TOKEN_FILE': str(Path(self.tmp_dir.name) / 'portal-token'),
            'ECHOFLOW_OVERLAY': '0',
            'ECHOFLOW_NOTIFY': '0',
        }).start()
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
        self.tmp_dir.cleanup()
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

    def test_persist_mode_saves_reuses_and_recovers_stale_restore_token(self):
        token_file = Path(self.tmp_dir.name) / 'nested' / 'restore-token'
        with patch.dict(os.environ, {'ECHOFLOW_PORTAL_TOKEN_FILE': str(token_file), 'ECHOFLOW_OVERLAY': '0', 'ECHOFLOW_NOTIFY': '0'}):
            d = portal.Desktop()
            d.request = Mock(side_effect=[
                {'session_handle': '/s1'}, {}, {},
                {'devices': 3, 'restore_token': 'tok-abc-1', 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
            ])
            d.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 55))
            d.call = Mock(return_value=())
            with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                res1 = d.open()
            self.assertTrue(res1['permissionPersisted'])
            self.assertFalse(res1['restoredWithoutPrompt'])
            self.assertEqual(token_file.read_text(encoding='utf-8'), 'tok-abc-1')
            select_opts_1 = d.request.call_args_list[1].args[3][-1]
            self.assertEqual(select_opts_1['persist_mode'], 2)
            self.assertNotIn('restore_token', select_opts_1)
            d.close()

            # Second open sends tok-abc-1 and persists rotated tok-abc-2
            d2 = portal.Desktop()
            d2.request = Mock(side_effect=[
                {'session_handle': '/s2'}, {}, {},
                {'devices': 3, 'restore_token': 'tok-abc-2', 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
            ])
            d2.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 56))
            d2.call = Mock(return_value=())
            with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                res2 = d2.open()
            self.assertTrue(res2['permissionPersisted'])
            self.assertTrue(res2['restoredWithoutPrompt'])
            select_opts_2 = d2.request.call_args_list[1].args[3][-1]
            self.assertEqual(select_opts_2['restore_token'], 'tok-abc-1')
            self.assertEqual(token_file.read_text(encoding='utf-8'), 'tok-abc-2')
            d2.close()

            # Third open: if saved token causes Start to fail, clear token and retry once cleanly without restore_token
            d3 = portal.Desktop()
            d3.request = Mock(side_effect=[
                {'session_handle': '/s3-fail'}, {}, {}, RuntimeError('stale token rejected'),
                {'session_handle': '/s3-ok'}, {}, {}, {'devices': 3, 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
            ])
            d3.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 57))
            d3.call = Mock(return_value=())
            with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                res3 = d3.open()
            self.assertFalse(res3['restoredWithoutPrompt'])
            self.assertFalse(token_file.exists())
            d3.close()

    def test_close_sends_completion_notification_only_after_successful_open(self):
        with patch.dict(os.environ, {'ECHOFLOW_OVERLAY': '0', 'ECHOFLOW_NOTIFY': '1', 'DISPLAY': ':0'}):
            d = portal.Desktop()
            d.request = Mock(side_effect=[
                {'session_handle': '/s-notify'}, {}, {},
                {'devices': 3, 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
            ])
            d.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 58))
            d.call = Mock(return_value=())
            with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                d.open()
            d.close()
            notify_calls = [c for c in d.bus.call_sync.call_args_list if c.args[0] == portal.NOTIFICATIONS_BUS and c.args[3] == 'Notify']
            self.assertEqual(len(notify_calls), 1)
            self.assertEqual(notify_calls[0].args[4][3], 'EchoFlow concluído')

    def test_capture_false_and_expect_domain_failure_preserve_session(self):
        with tempfile.TemporaryDirectory() as tmp:
            token_file = os.path.join(tmp, 'restore-token')
            with open(token_file, 'w', encoding='utf-8') as f:
                f.write('saved-tok')
            with patch.dict(os.environ, {'ECHOFLOW_PORTAL_TOKEN_FILE': token_file, 'ECHOFLOW_OVERLAY': '0', 'ECHOFLOW_NOTIFY': '0'}):
                d = portal.Desktop()
                # User cancel (response 1) must not clear saved restore token.
                d.request = Mock(side_effect=[{'session_handle': '/s-cancel'}, {}, {}, RuntimeError('Portal permission cancelled or denied (response 1)')])
                with self.assertRaises(RuntimeError):
                    d.open()
                self.assertTrue(os.path.exists(token_file))

                d.request = Mock(side_effect=[
                    {'session_handle': '/s-batch'}, {}, {},
                    {'devices': 3, 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
                ])
                d.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 58))
                d.call = Mock(return_value=())
                with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                    d.open()
                r1 = d.action({'action': 'click', 'x': 10, 'y': 20, 'capture': False, 'settleMs': 0})
                self.assertEqual(r1['captured'], False)
                self.assertIn('workerTiming', r1)
                r2 = d.action({'action': 'click', 'x': 10, 'y': 20, 'expect': {'kind': 'window_title_contains', 'text': 'Chrome'}})
                self.assertEqual(r2['status'], 'expectation_failed')
                self.assertIsNotNone(d.session)
                r3 = d.action({'action': 'screenshot'})
                self.assertEqual(r3['width'], 1440)
                d.close()

    def test_elements_continuous_inputs_and_watch_roi(self):
        with patch.dict(os.environ, {'ECHOFLOW_PORTAL_PERSIST': '0', 'ECHOFLOW_OVERLAY': '0', 'ECHOFLOW_NOTIFY': '0'}):
            d = portal.Desktop()
            d.request = Mock(side_effect=[
                {'session_handle': '/s-game'}, {}, {},
                {'devices': 3, 'streams': [(101, {'size': (1440, 900), 'position': (0, 0)})]},
            ])
            d.bus.call_with_unix_fd_list_sync.return_value = (Mock(unpack=lambda: (0,)), Mock(get=lambda _: 58))
            d.call = Mock(return_value=())
            with patch.object(portal.Gst, 'parse_launch', return_value=Pipeline(1440, 900), create=True):
                d.open()
            els = d.action({'action': 'elements', 'marks': True})
            self.assertGreaterEqual(els['elementsCount'], 1)
            self.assertTrue(els['marksDrawn'])
            clicked = d.action({'action': 'click_mark', 'mark': 1})
            self.assertEqual(clicked['width'], 1440)

            d.call.reset_mock()
            d.action({'action': 'move_relative', 'dx': 15, 'dy': -10, 'capture': False})
            d.action({'action': 'mouse_down', 'button': 'left', 'capture': False})
            d.action({'action': 'key_down', 'keys': ['w'], 'capture': False})
            self.assertIn(272, d.held_buttons)
            self.assertIn(ord('w'), d.held_keys)
            w = d.action({'action': 'watch_roi', 'timeoutMs': 80, 'holdKeys': ['Space'], 'roi': {'x': 0, 'y': 0, 'width': 100, 'height': 100}})
            self.assertIn('triggered', w)
            d.close()
            self.assertEqual(len(d.held_buttons), 0)
            self.assertEqual(len(d.held_keys), 0)
            methods = [c.args[1] for c in d.call.call_args_list]
            self.assertIn('NotifyPointerMotion', methods)
            self.assertIn('NotifyPointerButton', methods)
            self.assertIn('NotifyKeyboardKeysym', methods)

if __name__=='__main__':unittest.main()
