"""Check a local TTS cue sheet. Optionally lay the supplied takes over a sound bed."""
import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

RATE = 48000
FORMATS = {'.wav': 'wav', '.mp3': 'mp3', '.flac': 'flac', '.ogg': 'ogg', '.opus': 'ogg'}
FFMPEG = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-n']


def samples(value):
    if type(value) not in (float, int) or not math.isfinite(value) or value < 0:
        raise ValueError('时码必须是非负秒数')
    return round(value * RATE)


def sheet(path):
    if path.is_symlink() or path.parent.is_symlink():
        raise ValueError('请使用本地常规清单')
    data = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(data, dict) or data.get('version') != 1 or not isinstance(data.get('lines'), list):
        raise ValueError('需要 version 1 和 lines 数组')
    total = samples(data.get('duration'))
    if not total:
        raise ValueError('片长必须大于零')
    tracks, seen = [], set()
    for line in data['lines']:
        if not isinstance(line, dict) or not all(isinstance(line.get(k), str) and line[k].strip()
                                                 for k in ('id', 'text', 'speaker', 'file')):
            raise ValueError('每句需要 id、text、speaker 和 file')
        name = line['file']
        if name.startswith('.') or any(c in name for c in '/\\:?#\0') or Path(name).suffix.lower() not in FORMATS:
            raise ValueError('file 只能是同目录下的音频文件名')
        start, end = samples(line.get('start')), samples(line.get('end'))
        if line['id'] in seen or not start < end <= total:
            raise ValueError('台词编号重复或超出时码范围：' + line['id'])
        seen.add(line['id'])
        tracks.append((path.parent / name, start, end))
    return total, tracks


def render(work, sources, total, output):
    cmd = FFMPEG.copy()
    filters = []
    for i, (src, start, end) in enumerate(sources):
        if src.is_symlink() or not src.is_file() or src.suffix.lower() not in FORMATS:
            raise ValueError('需要本地常规声音文件：' + src.name)
        # Measure what will actually play, including any silence, not the container duration.
        pcm = work / f'{i}.raw'
        subprocess.run(FFMPEG + ['-protocol_whitelist', 'file', '-f', FORMATS[src.suffix.lower()],
                                  '-i', src.resolve(), '-map', '0:a:0', '-ar', str(RATE), '-ac', '2',
                                  '-f', 'f32le', pcm], check=True)
        count = pcm.stat().st_size // 8
        if not 0 < count <= end - start:
            raise ValueError(f'{src.name} 实长 {count} 个采样，窗口 {end-start} 个采样。请重录或调整时码。')
        cmd += ['-f', 'f32le', '-ar', str(RATE), '-ac', '2', '-i', pcm]
        filters.append(f'[{i}:a]adelay={start}S:all=1[t{i}]')
    if output:
        if not sources:
            raise ValueError('没有可合成的台词或底轨')
        mix = ''.join(f'[t{i}]' for i in range(len(sources)))
        filters.append(f'{mix}amix=inputs={len(sources)}:normalize=0,apad=whole_len={total},'
                       'alimiter=limit=0.95:latency=1:level=0[out]')
        tmp = work / 'mix.wav'
        subprocess.run(cmd + ['-filter_complex', ';'.join(filters), '-map', '[out]', '-c:a', 'pcm_s16le', tmp],
                       check=True)
        os.link(tmp, output)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('sheet', type=Path)
    p.add_argument('-o', '--output', type=Path)
    p.add_argument('--bed', type=Path)
    a = p.parse_args()
    try:
        if not a.sheet.exists() and not a.sheet.is_symlink() and not a.output and not a.bed:
            print(json.dumps(dict(planned=0, missing=[], reserved=True)))
            return
        total, tracks = sheet(a.sheet)
        missing = [f.name for f, _, _ in tracks if not f.is_symlink() and not f.exists()]
        if a.output:
            if a.output.suffix.lower() != '.wav' or a.output.exists() or a.output.is_symlink():
                p.error('请选择未占用的 WAV 路径')
            if missing:
                p.error('缺少人声文件：' + '、'.join(missing))
        available = [t for t in tracks if t[0].name not in missing]
        if a.bed:
            available.append((a.bed, 0, total))
        with tempfile.TemporaryDirectory(dir=a.output.parent if a.output else None) as work:
            render(Path(work), available, total, a.output)
        print(json.dumps(dict(planned=len(tracks), duration=total/RATE, missing=missing,
                              reserved=not tracks, output=str(a.output) if a.output else None), ensure_ascii=False))
    except (ValueError, OverflowError, OSError, subprocess.CalledProcessError) as exc:
        p.error(str(exc))


if __name__ == '__main__':
    main()
