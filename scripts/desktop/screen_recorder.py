#!/usr/bin/env python3
"""Ubuntu Wayland/X11 + synthetic test native screen recorder for EchoFlow using GStreamer."""

import argparse
import ctypes
import json
import os
import select
import signal
import sys
import time
import uuid

import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gio, GLib, Gst

Gst.init(None)

PORTAL_BUS = 'org.freedesktop.portal.Desktop'
PORTAL_PATH = '/org/freedesktop/portal/desktop'
SCREENCAST_IFACE = 'org.freedesktop.portal.ScreenCast'
NOTIFICATIONS_BUS = 'org.freedesktop.Notifications'
NOTIFICATIONS_PATH = '/org/freedesktop/Notifications'


def _arm_pdeathsig():
    if sys.platform != 'linux':
        return
    try:
        ctypes.CDLL('libc.so.6').prctl(1, signal.SIGTERM, 0, 0, 0)
    except Exception:
        pass


_arm_pdeathsig()


def emit_json(payload):
    sys.stdout.write(json.dumps(payload) + '\n')
    sys.stdout.flush()


def notify_desktop(bus, summary, body):
    if os.environ.get('ECHOFLOW_NOTIFY', '1') == '0' or os.environ.get('ECHOFLOW_HEADLESS') == '1':
        return
    if not (os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY')):
        return
    try:
        bus.call_sync(
            NOTIFICATIONS_BUS,
            NOTIFICATIONS_PATH,
            NOTIFICATIONS_BUS,
            'Notify',
            GLib.Variant('(susssasa{sv}i)', ('EchoFlow', 0, 'media-record', summary, body, [], {}, 4000)),
            None,
            Gio.DBusCallFlags.NONE,
            1500,
            None,
        )
    except Exception:
        pass


def token_file_path():
    override = os.environ.get('ECHOFLOW_RECORDER_TOKEN_FILE', '').strip()
    if override:
        return override
    return os.path.expanduser('~/.config/echoflow/recorder-restore-token')


def load_restore_token():
    if os.environ.get('ECHOFLOW_PORTAL_PERSIST', '1') == '0':
        return None
    try:
        with open(token_file_path(), 'r', encoding='utf-8') as f:
            tok = f.read().strip()
            return tok or None
    except OSError:
        return None


def save_restore_token(token):
    if os.environ.get('ECHOFLOW_PORTAL_PERSIST', '1') == '0' or not token:
        return
    path = token_file_path()
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    tmp = f'{path}.tmp.{os.getpid()}'
    with open(tmp, 'w', encoding='utf-8') as f:
        f.write(token.strip())
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)


def clear_restore_token():
    try:
        os.remove(token_file_path())
    except OSError:
        pass


class ScreenCastSession:
    def __init__(self, bus):
        self.bus = bus
        self.session = None
        self.fd = None

    def call(self, iface, method, signature, args, path=PORTAL_PATH):
        return self.bus.call_sync(
            PORTAL_BUS,
            path,
            iface,
            method,
            GLib.Variant(signature, args),
            None,
            Gio.DBusCallFlags.NONE,
            5000,
            None,
        ).unpack()

    def request(self, iface, method, signature, args):
        token = 'echoflow_rec_' + uuid.uuid4().hex
        args[-1]['handle_token'] = GLib.Variant('s', token)
        sender = self.bus.get_unique_name()[1:].replace('.', '_')
        req_path = f'{PORTAL_PATH}/request/{sender}/{token}'
        loop = GLib.MainLoop()
        response = []

        def on_resp(*signal_args):
            response.append(signal_args[-2].unpack())
            loop.quit()

        sub = self.bus.signal_subscribe(
            PORTAL_BUS,
            'org.freedesktop.portal.Request',
            'Response',
            req_path,
            None,
            Gio.DBusSignalFlags.NONE,
            on_resp,
            None,
        )
        timer = GLib.timeout_add_seconds(45, lambda: (loop.quit(), False)[1])
        try:
            self.call(iface, method, signature, tuple(args))
            if not response:
                loop.run()
            if not response:
                try:
                    self.call('org.freedesktop.portal.Request', 'Close', '()', (), req_path)
                except GLib.Error:
                    pass
                raise RuntimeError('Permissão ScreenCast expirou; tente iniciar novamente e aceite o diálogo de compartilhamento de tela.')
            code, res = response[0]
            if code != 0:
                raise RuntimeError(f'Captura de tela cancelada ou negada (código {code}).')
            return res
        finally:
            self.bus.signal_unsubscribe(sub)
            if GLib.MainContext.default().find_source_by_id(timer):
                GLib.source_remove(timer)

    def _portal_version(self):
        try:
            res = self.bus.call_sync(
                PORTAL_BUS,
                PORTAL_PATH,
                'org.freedesktop.DBus.Properties',
                'Get',
                GLib.Variant('(ss)', (SCREENCAST_IFACE, 'version')),
                GLib.VariantType('(v)'),
                Gio.DBusCallFlags.NONE,
                2000,
                None,
            ).unpack()
            return int(res[0])
        except Exception:
            return 1

    def _open_once(self, monitor_index=0, restore_token=None):
        self.session = self.request(SCREENCAST_IFACE, 'CreateSession', '(a{sv})', [{
            'session_handle_token': GLib.Variant('s', 'echoflow_rec_' + uuid.uuid4().hex),
        }])['session_handle']
        sel_opts = {
            'types': GLib.Variant('u', 1),
            'multiple': GLib.Variant('b', True),
            'cursor_mode': GLib.Variant('u', 2),
        }
        if os.environ.get('ECHOFLOW_PORTAL_PERSIST', '1') != '0' and self._portal_version() >= 4:
            sel_opts['persist_mode'] = GLib.Variant('u', 2)
            if restore_token:
                sel_opts['restore_token'] = GLib.Variant('s', restore_token)

        self.request(SCREENCAST_IFACE, 'SelectSources', '(oa{sv})', [self.session, sel_opts])
        result = self.request(SCREENCAST_IFACE, 'Start', '(osa{sv})', [self.session, '', {}])
        new_token = result.get('restore_token')
        if isinstance(new_token, str) and new_token.strip():
            save_restore_token(new_token)

        streams = result.get('streams', [])
        if not streams:
            raise RuntimeError('Nenhum monitor selecionado no diálogo ScreenCast.')

        reply, fds = self.bus.call_with_unix_fd_list_sync(
            PORTAL_BUS,
            PORTAL_PATH,
            SCREENCAST_IFACE,
            'OpenPipeWireRemote',
            GLib.Variant('(oa{sv})', (self.session, {})),
            None,
            Gio.DBusCallFlags.NONE,
            5000,
            None,
            None,
        )
        self.fd = fds.get(reply.unpack()[0])
        idx = max(0, min(int(monitor_index or 0), len(streams) - 1))
        node_id, props = streams[idx]
        size = props.get('logical_size', props.get('size')) or [0, 0]
        return {
            'node_id': node_id,
            'fd': self.fd,
            'width': int(size[0] or 0),
            'height': int(size[1] or 0),
            'monitor': idx,
        }

    def open(self, monitor_index=0):
        saved = load_restore_token()
        try:
            return self._open_once(monitor_index, restore_token=saved)
        except Exception as exc:
            self.close()
            msg = str(exc)
            user_cancelled = 'código 1' in msg.lower() or 'cancel' in msg.lower()
            if saved and not user_cancelled:
                clear_restore_token()
                return self._open_once(monitor_index, restore_token=None)
            raise

    def close(self):
        if self.fd is not None:
            try:
                os.close(self.fd)
            except OSError:
                pass
            self.fd = None
        if self.session is not None:
            try:
                self.bus.call_sync(
                    PORTAL_BUS,
                    self.session,
                    'org.freedesktop.portal.Session',
                    'Close',
                    None,
                    None,
                    Gio.DBusCallFlags.NONE,
                    1500,
                    None,
                )
            except Exception:
                pass
            self.session = None


def pick_container_profile():
    has_x264 = Gst.ElementFactory.find('x264enc') is not None
    has_h264parse = Gst.ElementFactory.find('h264parse') is not None
    has_mp4mux = Gst.ElementFactory.find('mp4mux') is not None
    has_aac = Gst.ElementFactory.find('avenc_aac') is not None
    has_aacparse = Gst.ElementFactory.find('aacparse') is not None

    if has_x264 and has_mp4mux:
        h264_chain = 'h264parse ! ' if has_h264parse else ''
        aac_chain = f'avenc_aac ! {"aacparse ! " if has_aacparse else ""}' if has_aac else None
        return {
            'ext': '.mp4',
            'format': 'mp4',
            'mimeType': 'video/mp4',
            'vcodec': f'x264enc tune=zerolatency speed-preset=ultrafast bitrate=3500 key-int-max=30 ! {h264_chain}',
            'mux': 'mp4mux',
            'acodec': aac_chain,
        }

    has_vp8 = Gst.ElementFactory.find('vp8enc') is not None
    has_vp9 = Gst.ElementFactory.find('vp9enc') is not None
    has_webmmux = Gst.ElementFactory.find('webmmux') is not None
    has_opus = Gst.ElementFactory.find('opusenc') is not None
    has_vorbis = Gst.ElementFactory.find('vorbisenc') is not None
    if (has_vp8 or has_vp9) and has_webmmux:
        vcodec = 'vp8enc deadline=1 ! ' if has_vp8 else 'vp9enc deadline=1 ! '
        acodec = 'opusenc ! ' if has_opus else ('vorbisenc ! ' if has_vorbis else None)
        return {
            'ext': '.webm',
            'format': 'webm',
            'mimeType': 'video/webm',
            'vcodec': vcodec,
            'mux': 'webmmux',
            'acodec': acodec,
        }

    raise RuntimeError('Nenhum codificador GStreamer compatível (x264enc/mp4mux ou vp8enc/webmmux) encontrado.')


def pick_audio_source(synthetic=False):
    if synthetic:
        if Gst.ElementFactory.find('audiotestsrc'):
            return 'audiotestsrc is-live=true wave=silence'
        return None
    for candidate in ('pulsesrc', 'pipewiresrc', 'autoaudiosrc'):
        if Gst.ElementFactory.find(candidate):
            return candidate
    return None


def build_pipeline_string(*, backend, stream_info, profile, output_path, fps, with_audio, synthetic=False):
    if backend == 'synthetic':
        vsrc = f'videotestsrc is-live=true pattern=ball ! video/x-raw,width=640,height=360,framerate={fps}/1'
    elif backend == 'wayland-portal':
        vsrc = f"pipewiresrc fd={stream_info['fd']} path={stream_info['node_id']} do-timestamp=true keepalive-time=66"
    else:
        vsrc = f'ximagesrc use-damage=false ! video/x-raw,framerate={fps}/1'

    vbranch = f'{vsrc} ! videoconvert ! videorate ! video/x-raw,format=I420,framerate={fps}/1 ! {profile["vcodec"]}queue max-size-buffers=0 max-size-time=0 max-size-bytes=0 ! mux.'

    audio_src = pick_audio_source(synthetic=synthetic) if with_audio else None
    if audio_src and profile.get('acodec'):
        abranch = f'{audio_src} ! audioconvert ! audioresample ! {profile["acodec"]}queue max-size-buffers=0 max-size-time=0 max-size-bytes=0 ! mux.'
        return f'{vbranch} {abranch} {profile["mux"]} name=mux ! filesink location={json.dumps(output_path)}', True

    return f'{vbranch} {profile["mux"]} name=mux ! filesink location={json.dumps(output_path)}', False


def wait_for_playing(pipeline, timeout_sec=4.0):
    bus = pipeline.get_bus()
    ret = pipeline.set_state(Gst.State.PLAYING)
    if ret == Gst.StateChangeReturn.FAILURE:
        return False, 'Falha ao iniciar pipeline de gravação.'
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        msg = bus.timed_pop_filtered(int(0.2 * Gst.SECOND), Gst.MessageType.ERROR | Gst.MessageType.ASYNC_DONE)
        if msg is not None:
            if msg.type == Gst.MessageType.ERROR:
                err, _dbg = msg.parse_error()
                return False, err.message
            if msg.type == Gst.MessageType.ASYNC_DONE:
                return True, None
        st = pipeline.get_state(0)
        if st[1] == Gst.State.PLAYING:
            return True, None
    st = pipeline.get_state(0)
    if st[1] == Gst.State.PLAYING or ret == Gst.StateChangeReturn.SUCCESS:
        return True, None
    return False, 'Timeout aguardando início do pipeline de gravação.'


def main():
    parser = argparse.ArgumentParser(description='EchoFlow Native Screen Recorder')
    parser.add_argument('--output', required=True, help='Output path without extension')
    parser.add_argument('--monitor', type=int, default=0)
    parser.add_argument('--fps', type=int, default=15)
    parser.add_argument('--audio', type=int, default=1)
    parser.add_argument('--synthetic', type=int, default=0)
    args = parser.parse_args()

    synthetic = int(args.synthetic) == 1 or os.environ.get('ECHOFLOW_RECORDER_TEST_SYNTHETIC') == '1'
    bus = Gio.bus_get_sync(Gio.BusType.SESSION, None) if not synthetic else None
    portal = None
    stream_info = {'width': 640, 'height': 360, 'monitor': max(0, args.monitor)}
    backend = 'synthetic'

    try:
        profile = pick_container_profile()
        output_path = os.path.abspath(args.output + profile['ext'])
        os.makedirs(os.path.dirname(output_path), exist_ok=True)

        if synthetic:
            backend = 'synthetic'
        elif os.environ.get('WAYLAND_DISPLAY'):
            backend = 'wayland-portal'
            portal = ScreenCastSession(bus)
            stream_info = portal.open(args.monitor)
        elif os.environ.get('DISPLAY') and Gst.ElementFactory.find('ximagesrc'):
            backend = 'x11'
        else:
            raise RuntimeError('Nenhum servidor gráfico (Wayland ScreenCast ou X11) disponível para gravar tela.')

        fps = max(5, min(30, int(args.fps or 15)))
        want_audio = int(args.audio) == 1
        pipe_str, has_audio = build_pipeline_string(
            backend=backend,
            stream_info=stream_info,
            profile=profile,
            output_path=output_path,
            fps=fps,
            with_audio=want_audio,
            synthetic=synthetic,
        )
        pipeline = Gst.parse_launch(pipe_str)
        ok_play, play_err = wait_for_playing(pipeline, timeout_sec=4.0)
        audio_note = None
        if not ok_play and has_audio:
            pipeline.set_state(Gst.State.NULL)
            pipe_str, has_audio = build_pipeline_string(
                backend=backend,
                stream_info=stream_info,
                profile=profile,
                output_path=output_path,
                fps=fps,
                with_audio=False,
                synthetic=synthetic,
            )
            pipeline = Gst.parse_launch(pipe_str)
            ok_play, play_err = wait_for_playing(pipeline, timeout_sec=4.0)
            audio_note = 'Áudio indisponível neste dispositivo; gravando somente vídeo.'

        if not ok_play:
            pipeline.set_state(Gst.State.NULL)
            raise RuntimeError(play_err or 'Falha ao iniciar gravação de tela.')

        started_monotonic = time.monotonic()
        if bus is not None:
            notify_desktop(bus, 'EchoFlow gravando tela', 'Execute o fluxo desejado e clique em "Parar e salvar" no EchoFlow.')

        emit_json({
            'ok': True,
            'event': 'started',
            'outputPath': output_path,
            'format': profile['format'],
            'mimeType': profile['mimeType'],
            'hasAudio': has_audio,
            'audioNote': audio_note,
            'monitor': stream_info.get('monitor', 0),
            'width': stream_info.get('width', 0),
            'height': stream_info.get('height', 0),
            'backend': backend,
        })

        command_state = {'action': None}

        def handle_signal(_sig, _frame):
            if command_state['action'] is None:
                command_state['action'] = 'stop'

        signal.signal(signal.SIGTERM, handle_signal)
        signal.signal(signal.SIGINT, handle_signal)

        gst_bus = pipeline.get_bus()
        stdin_fd = sys.stdin.fileno()
        while command_state['action'] is None:
            msg = gst_bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
            if msg is not None and msg.type == Gst.MessageType.ERROR:
                err, _dbg = msg.parse_error()
                raise RuntimeError(f'Erro durante a gravação: {err.message}')
            ready, _, _ = select.select([stdin_fd], [], [], 0.15)
            if ready:
                line = sys.stdin.readline()
                if not line:
                    command_state['action'] = 'stop'
                    break
                raw = line.strip()
                if not raw:
                    continue
                try:
                    cmd = json.loads(raw)
                    act = str(cmd.get('action', '')).lower()
                except Exception:
                    act = raw.lower()
                if act in ('stop', 'cancel'):
                    command_state['action'] = act
                    break

        if command_state['action'] == 'cancel':
            pipeline.set_state(Gst.State.NULL)
            if portal is not None:
                portal.close()
            try:
                if os.path.exists(output_path):
                    os.remove(output_path)
            except OSError:
                pass
            emit_json({'ok': True, 'event': 'cancelled'})
            return

        # Finalize cleanly with EOS so mp4mux/webmmux writes valid container headers/moov atom.
        pipeline.send_event(Gst.Event.new_eos())
        gst_bus.timed_pop_filtered(8 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
        pipeline.set_state(Gst.State.NULL)
        duration_sec = round(max(0.1, time.monotonic() - started_monotonic), 2)
        if portal is not None:
            portal.close()
            portal = None

        size_bytes = os.path.getsize(output_path) if os.path.isfile(output_path) else 0
        if size_bytes <= 0:
            raise RuntimeError('A gravação terminou com arquivo vazio (0 bytes).')

        if bus is not None:
            notify_desktop(bus, 'Gravação concluída', 'Analisando o vídeo para gerar a tarefa adaptativa no EchoFlow.')

        emit_json({
            'ok': True,
            'event': 'stopped',
            'outputPath': output_path,
            'durationSec': duration_sec,
            'sizeBytes': size_bytes,
            'format': profile['format'],
            'mimeType': profile['mimeType'],
            'hasAudio': has_audio,
            'width': stream_info.get('width', 0),
            'height': stream_info.get('height', 0),
            'backend': backend,
        })
    except Exception as exc:
        if portal is not None:
            portal.close()
        emit_json({'ok': False, 'event': 'error', 'error': str(exc)})
        sys.exit(1)


if __name__ == '__main__':
    main()
