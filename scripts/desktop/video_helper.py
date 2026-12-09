#!/usr/bin/env python3
"""Local GStreamer video probe, keyframe/storyboard extractor, optional audio WAV extractor, and tesseract OCR helper."""

import argparse
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import time
import zlib

import gi

gi.require_version('Gst', '1.0')
from gi.repository import Gst

Gst.init(None)

THUMB_WIDTH = 96


def encode_png_rgb(width, height, stride, data):
    row_len = width * 3
    raw = b''.join(b'\x00' + data[r * stride:r * stride + row_len] for r in range(height))

    def chunk(tag, body):
        return struct.pack('>I', len(body)) + tag + body + struct.pack('>I', zlib.crc32(tag + body) & 0xffffffff)

    png_sig = b'\x89PNG\r\n\x1a\n'
    return (
        png_sig
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(raw, 1))
        + chunk(b'IEND', b'')
    )


def thumb_of_rgb(width, height, stride, data):
    th = max(1, round(THUMB_WIDTH * height / max(1, width)))
    out = bytearray(THUMB_WIDTH * th)
    for ty in range(th):
        row = (ty * height // th) * stride
        for tx in range(THUMB_WIDTH):
            out[ty * THUMB_WIDTH + tx] = data[row + (tx * width // THUMB_WIDTH) * 3 + 1]
    return bytes(out)


def diff_pct(a, b):
    if a is None or b is None or len(a) != len(b) or not a:
        return 100.0
    return 100.0 * sum(1 for x, y in zip(a, b) if abs(x - y) > 24) / len(a)


def format_mmss(sec):
    total = max(0, int(round(sec or 0)))
    m, s = divmod(total, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f'{h:02d}:{m:02d}:{s:02d}'
    return f'{m:02d}:{s:02d}'


def save_rgb_frame(out_path, width, height, raw_bytes, max_width=1024):
    try:
        from PIL import Image

        img = Image.frombytes('RGB', (width, height), raw_bytes)
        if max_width and width > max_width:
            new_h = max(1, round(height * (max_width / float(width))))
            img = img.resize((max_width, new_h), Image.BILINEAR)
        img.save(out_path, format='JPEG', quality=78, optimize=True)
        return out_path
    except Exception:
        png_path = os.path.splitext(out_path)[0] + '.png'
        with open(png_path, 'wb') as f:
            f.write(encode_png_rgb(width, height, width * 3, raw_bytes))
        return png_path


def make_storyboard(keyframes, out_dir, out_name='storyboard.jpg'):
    if not keyframes:
        return None
    try:
        from PIL import Image, ImageDraw
    except Exception:
        return None

    cols = 1 if len(keyframes) == 1 else (2 if len(keyframes) <= 4 else 3)
    rows = (len(keyframes) + cols - 1) // cols
    tile_w, tile_h = 426, 240
    pad = 8
    canvas_w = cols * tile_w + (cols + 1) * pad
    canvas_h = rows * tile_h + (rows + 1) * pad
    sheet = Image.new('RGB', (canvas_w, canvas_h), (13, 17, 23))
    draw = ImageDraw.Draw(sheet)

    for idx, kf in enumerate(keyframes):
        r, c = divmod(idx, cols)
        x0 = pad + c * (tile_w + pad)
        y0 = pad + r * (tile_h + pad)
        frame_path = os.path.join(out_dir, kf['filename'])
        try:
            with Image.open(frame_path) as im:
                rgb = im.convert('RGB')
                scale = min(tile_w / float(rgb.width), tile_h / float(rgb.height))
                nw = max(1, int(round(rgb.width * scale)))
                nh = max(1, int(round(rgb.height * scale)))
                resized = rgb.resize((nw, nh), Image.BILINEAR)
                px = x0 + (tile_w - nw) // 2
                py = y0 + (tile_h - nh) // 2
                sheet.paste(resized, (px, py))
        except Exception:
            draw.rectangle([x0, y0, x0 + tile_w, y0 + tile_h], fill=(24, 29, 39))

        label = f"#{kf['index']} · {format_mmss(kf['timestampSec'])}"
        badge_w = min(tile_w - 8, max(76, len(label) * 7 + 12))
        draw.rectangle([x0 + 4, y0 + 4, x0 + 4 + badge_w, y0 + 22], fill=(10, 14, 22))
        draw.text((x0 + 9, y0 + 7), label, fill=(235, 242, 255))

    out_path = os.path.join(out_dir, out_name)
    sheet.save(out_path, format='JPEG', quality=80, optimize=True)
    return out_name


def extract_frames_with_gst(video_path, out_dir, max_keyframes=12, max_width=1024):
    abs_path = os.path.abspath(video_path)
    if not os.path.isfile(abs_path):
        raise RuntimeError(f'Arquivo de vídeo não encontrado: {video_path}')

    pipe = Gst.Pipeline.new('echoflow-video-probe')
    src = Gst.ElementFactory.make('uridecodebin', 'src')
    conv = Gst.ElementFactory.make('videoconvert', 'conv')
    capsf = Gst.ElementFactory.make('capsfilter', 'capsf')
    sink = Gst.ElementFactory.make('appsink', 'sink')
    if not all((pipe, src, conv, capsf, sink)):
        raise RuntimeError('Elementos GStreamer necessários para decodificar vídeo não estão disponíveis.')

    src.set_property('uri', Gst.filename_to_uri(abs_path))
    capsf.set_property('caps', Gst.Caps.from_string('video/x-raw,format=RGB'))
    sink.set_property('sync', False)
    sink.set_property('max-buffers', 4)
    sink.set_property('drop', False)

    for el in (src, conv, capsf, sink):
        pipe.add(el)
    if not conv.link(capsf) or not capsf.link(sink):
        raise RuntimeError('Falha ao conectar pipeline GStreamer de vídeo.')

    state = {'has_video': False, 'has_audio': False}

    def on_pad_added(_elem, pad):
        caps = pad.get_current_caps() or pad.query_caps(None)
        if not caps or caps.get_size() == 0:
            return
        media = caps.get_structure(0).get_name()
        if media.startswith('video/'):
            state['has_video'] = True
            sp = conv.get_static_pad('sink')
            if sp and not sp.is_linked():
                pad.link(sp)
        elif media.startswith('audio/'):
            state['has_audio'] = True
            fakesink = Gst.ElementFactory.make('fakesink', None)
            if fakesink is not None:
                fakesink.set_property('sync', False)
                pipe.add(fakesink)
                fakesink.sync_state_with_parent()
                pad.link(fakesink.get_static_pad('sink'))

    src.connect('pad-added', on_pad_added)

    bus = pipe.get_bus()
    ret = pipe.set_state(Gst.State.PLAYING)
    if ret == Gst.StateChangeReturn.FAILURE:
        pipe.set_state(Gst.State.NULL)
        raise RuntimeError('Falha ao iniciar decodificação GStreamer do vídeo.')

    width = None
    height = None
    fps = None
    dur_sec = None
    raw_idx = 0
    last_pts = 0.0
    next_sample_pts = -1.0
    sample_interval = 0.45
    candidates = []
    last_kept_thumb = None
    last_kept_pts = -999.0
    latest_sampled = None
    deadline = time.monotonic() + 90.0

    try:
        while time.monotonic() < deadline:
            pull_timeout = int(5 * Gst.SECOND) if raw_idx == 0 else int(1 * Gst.SECOND)
            sample = sink.emit('try-pull-sample', pull_timeout)
            if sample is None:
                msg = bus.pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
                if msg is not None and msg.type == Gst.MessageType.ERROR:
                    err, _dbg = msg.parse_error()
                    raise RuntimeError(f'Erro GStreamer ao decodificar vídeo: {err.message}')
                if sink.get_property('eos') or (msg is not None and msg.type == Gst.MessageType.EOS):
                    break
                if raw_idx == 0:
                    raise RuntimeError('Timeout ou faixa de vídeo ausente ao decodificar o arquivo.')
                continue

            if width is None or height is None:
                try:
                    st = sample.get_caps().get_structure(0)
                    width = int(st.get_value('width'))
                    height = int(st.get_value('height'))
                    ok_fps, num, den = st.get_fraction('framerate')
                    if ok_fps and den > 0 and num > 0:
                        fps = round(float(num) / float(den), 3)
                except Exception:
                    pass
                ok_dur, dur_ns = pipe.query_duration(Gst.Format.TIME)
                if ok_dur and dur_ns > 0:
                    dur_sec = round(float(dur_ns) / float(Gst.SECOND), 2)
                    sample_interval = max(0.35, min(2.0, dur_sec / 90.0))

            buf = sample.get_buffer()
            pts_ns = buf.pts
            if pts_ns != Gst.CLOCK_TIME_NONE:
                pts_sec = float(pts_ns) / float(Gst.SECOND)
            else:
                pts_sec = float(raw_idx) / float(fps or 15.0)
            last_pts = max(last_pts, pts_sec)
            raw_idx += 1

            is_first = latest_sampled is None
            if not is_first and pts_sec < next_sample_pts:
                continue

            next_sample_pts = pts_sec + sample_interval
            data = buf.extract_dup(0, buf.get_size())
            if not width or not height or len(data) < width * height * 3:
                continue
            stride = len(data) // height
            # Normalize tightly packed RGB rows if GStreamer added row padding.
            if stride != width * 3:
                packed = bytearray(width * height * 3)
                row_bytes = width * 3
                for r in range(height):
                    packed[r * row_bytes:(r + 1) * row_bytes] = data[r * stride:r * stride + row_bytes]
                rgb_bytes = bytes(packed)
            else:
                rgb_bytes = data

            thumb = thumb_of_rgb(width, height, width * 3, rgb_bytes)
            pct = 100.0 if last_kept_thumb is None else diff_pct(last_kept_thumb, thumb)
            periodic_gap = max(3.0, (dur_sec or 30.0) / 6.0)
            frame_rec = {
                'timestampSec': round(pts_sec, 2),
                'changePct': round(pct, 1),
                'rgb': rgb_bytes,
                'thumb': thumb,
            }
            latest_sampled = frame_rec

            if is_first or pct >= 4.0 or (pts_sec - last_kept_pts) >= periodic_gap:
                candidates.append(frame_rec)
                last_kept_thumb = thumb
                last_kept_pts = pts_sec
    finally:
        pipe.set_state(Gst.State.NULL)

    if not candidates or not width or not height:
        raise RuntimeError('Nenhum quadro de vídeo decodificável foi encontrado no arquivo.')

    # Always preserve the final state of the demonstration if noticeably later than last candidate.
    if latest_sampled is not None and (latest_sampled['timestampSec'] - candidates[-1]['timestampSec']) >= 0.25:
        candidates.append(latest_sampled)

    limit = max(1, int(max_keyframes))
    if len(candidates) > limit:
        if limit == 1:
            selected = [candidates[0]]
        elif limit == 2:
            selected = [candidates[0], candidates[-1]]
        else:
            middle = list(enumerate(candidates[1:-1], start=1))
            middle.sort(key=lambda item: item[1]['changePct'], reverse=True)
            chosen_indices = {0, len(candidates) - 1}
            for orig_idx, _rec in middle[:limit - 2]:
                chosen_indices.add(orig_idx)
            selected = [candidates[i] for i in sorted(chosen_indices)]
    else:
        selected = candidates

    os.makedirs(out_dir, exist_ok=True)
    keyframes = []
    for idx, rec in enumerate(selected, start=1):
        fname = f'frame-{idx:03d}.jpg'
        saved_path = save_rgb_frame(os.path.join(out_dir, fname), width, height, rec['rgb'], max_width=max_width)
        actual_name = os.path.basename(saved_path)
        keyframes.append({
            'index': idx,
            'timestampSec': rec['timestampSec'],
            'filename': actual_name,
            'changePct': rec['changePct'],
            'ocrText': '',
        })

    storyboard_name = make_storyboard(keyframes, out_dir)
    final_duration = dur_sec if dur_sec and dur_sec > 0 else round(last_pts, 2)
    return {
        'durationSec': final_duration,
        'width': width,
        'height': height,
        'fps': fps,
        'hasAudio': bool(state['has_audio']),
        'storyboardFilename': storyboard_name,
        'keyframes': keyframes,
    }


def extract_audio_wav(video_path, out_wav_path):
    abs_path = os.path.abspath(video_path)
    pipe = Gst.Pipeline.new('echoflow-audio-extract')
    src = Gst.ElementFactory.make('uridecodebin', 'src')
    aconv = Gst.ElementFactory.make('audioconvert', 'aconv')
    aresample = Gst.ElementFactory.make('audioresample', 'aresample')
    acaps = Gst.ElementFactory.make('capsfilter', 'acaps')
    wavenc = Gst.ElementFactory.make('wavenc', 'wavenc')
    filesink = Gst.ElementFactory.make('filesink', 'filesink')
    if not all((pipe, src, aconv, aresample, acaps, wavenc, filesink)):
        return None

    src.set_property('uri', Gst.filename_to_uri(abs_path))
    acaps.set_property('caps', Gst.Caps.from_string('audio/x-raw,format=S16LE,rate=16000,channels=1'))
    filesink.set_property('location', out_wav_path)

    for el in (src, aconv, aresample, acaps, wavenc, filesink):
        pipe.add(el)
    if not (aconv.link(aresample) and aresample.link(acaps) and acaps.link(wavenc) and wavenc.link(filesink)):
        return None

    has_audio = {'ok': False}

    def on_pad_added(_elem, pad):
        caps = pad.get_current_caps() or pad.query_caps(None)
        if not caps or caps.get_size() == 0:
            return
        media = caps.get_structure(0).get_name()
        if media.startswith('audio/'):
            has_audio['ok'] = True
            sp = aconv.get_static_pad('sink')
            if sp and not sp.is_linked():
                pad.link(sp)
        elif media.startswith('video/'):
            fakesink = Gst.ElementFactory.make('fakesink', None)
            if fakesink is not None:
                fakesink.set_property('sync', False)
                pipe.add(fakesink)
                fakesink.sync_state_with_parent()
                pad.link(fakesink.get_static_pad('sink'))

    src.connect('pad-added', on_pad_added)
    bus = pipe.get_bus()
    try:
        ret = pipe.set_state(Gst.State.PLAYING)
        if ret == Gst.StateChangeReturn.FAILURE:
            return None
        msg = bus.timed_pop_filtered(20 * Gst.SECOND, Gst.MessageType.EOS | Gst.MessageType.ERROR)
    finally:
        pipe.set_state(Gst.State.NULL)

    if has_audio['ok'] and msg is not None and msg.type == Gst.MessageType.EOS and os.path.isfile(out_wav_path):
        if os.path.getsize(out_wav_path) > 44:
            return out_wav_path
    try:
        os.remove(out_wav_path)
    except OSError:
        pass
    return None


def run_ocr_on_keyframes(keyframes, out_dir):
    tess = shutil.which('tesseract')
    if not tess:
        return
    prev_lines = set()
    for kf in keyframes:
        img_path = os.path.join(out_dir, kf['filename'])
        if not os.path.isfile(img_path):
            continue
        raw_out = ''
        for langs in ('por+eng', 'eng'):
            try:
                res = subprocess.run(
                    [tess, img_path, 'stdout', '-l', langs, '--psm', '6'],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.DEVNULL,
                    timeout=4,
                    check=False,
                )
                if res.returncode == 0 and res.stdout:
                    raw_out = res.stdout.decode('utf-8', errors='replace')
                    break
            except Exception:
                continue
        if not raw_out.strip():
            continue
        lines = []
        seen_here = set()
        for line in raw_out.splitlines():
            clean = re.sub(r'\s+', ' ', line).strip()
            if len(clean) < 2:
                continue
            seen_here.add(clean)
            if clean in prev_lines and len(lines) >= 2:
                continue
            lines.append(clean)
        prev_lines = seen_here
        joined = ' | '.join(lines)
        if len(joined) > 400:
            joined = joined[:397].rstrip() + '...'
        kf['ocrText'] = joined


def main():
    parser = argparse.ArgumentParser(description='EchoFlow Video Media Helper')
    parser.add_argument('--input', required=True, help='Input video path')
    parser.add_argument('--out-dir', required=True, help='Output assets directory')
    parser.add_argument('--max-keyframes', type=int, default=12)
    parser.add_argument('--max-width', type=int, default=1024)
    parser.add_argument('--extract-audio', type=int, default=1)
    parser.add_argument('--ocr', type=int, default=1)
    args = parser.parse_args()

    try:
        info = extract_frames_with_gst(
            args.input,
            args.out_dir,
            max_keyframes=args.max_keyframes,
            max_width=args.max_width,
        )
        audio_wav_path = None
        if info['hasAudio'] and int(args.extract_audio) == 1:
            wav_target = os.path.join(args.out_dir, 'audio.wav')
            audio_wav_path = extract_audio_wav(args.input, wav_target)
        if int(args.ocr) == 1:
            run_ocr_on_keyframes(info['keyframes'], args.out_dir)

        print(json.dumps({
            'ok': True,
            'extractor': 'gstreamer',
            'durationSec': info['durationSec'],
            'width': info['width'],
            'height': info['height'],
            'fps': info['fps'],
            'hasAudio': info['hasAudio'],
            'audioWavPath': audio_wav_path,
            'storyboardFilename': info['storyboardFilename'],
            'keyframes': info['keyframes'],
        }))
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}))
        sys.exit(1)


if __name__ == '__main__':
    main()
