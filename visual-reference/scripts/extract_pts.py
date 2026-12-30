"""Extract the nearest frame at each absolute display timestamp in a local video."""
# Adapted from the film-reference-review PTS extractor.
import argparse
import bisect
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess


def probe(path):
    raw = subprocess.check_output([
        'ffprobe', '-v', 'error', '-protocol_whitelist', 'file', '-select_streams', 'v:0',
        '-show_entries', 'frame=best_effort_timestamp_time', '-of', 'json', str(path)])
    frames = json.loads(raw)['frames']
    times = [float(f['best_effort_timestamp_time']) for f in frames]
    if (not times or not all(map(math.isfinite, times))
            or any(a >= b for a, b in zip(times, times[1:]))):
        raise ValueError('Need a local stream with increasing presentation times')
    return times


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('video', type=Path)
    parser.add_argument('out', type=Path, help='existing directory')
    parser.add_argument('prefix', help='letters, digits, dashes or underscores')
    parser.add_argument('seconds', nargs='+', type=float, help='absolute PTS, seconds')
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_-]+', args.prefix):
        parser.error('invalid prefix')
    if not args.video.is_file() or not args.out.is_dir():
        parser.error('expected local media file and existing output directory')
    try:
        pts = probe(args.video.resolve())
    except (ValueError, KeyError, subprocess.CalledProcessError):
        parser.error('expected a decodable local stream with increasing frame timestamps')
    jobs = {}
    for sec in args.seconds:
        if not (0 <= sec and pts[0] - .0005 <= sec <= pts[-1] + .0005):
            parser.error(f'{sec} outside clip PTS [{pts[0]}, {pts[-1]}]')
        pos = bisect.bisect_left(pts, sec)
        idx = min(range(max(0, pos - 1), min(len(pts), pos + 1)), key=lambda i: abs(pts[i] - sec))
        actual = pts[idx]
        dest = args.out / f'{args.prefix}-{round(actual * 1000):06d}ms.png'
        if dest.exists() or dest.is_symlink() or dest in jobs:
            parser.error(f'duplicate or existing output {dest.name}')
        jobs[dest] = (sec, idx, actual)
    for dest, (sec, idx, actual) in jobs.items():
        png = subprocess.check_output([
            'ffmpeg', '-nostdin', '-xerror', '-v', 'error', '-protocol_whitelist', 'file',
            '-threads', '2', '-i', str(args.video.resolve()), '-map', '0:v:0',
            '-filter_threads', '1', '-vf', f'select=eq(n\\,{idx})', '-frames:v', '1',
            '-c:v', 'png', '-f', 'image2pipe', '-'])
        if not png.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError(f'no frame at index {idx}')
        with dest.open('xb') as output:
            output.write(png)
        print(f'{dest.name}\t{sec:.6f}\t{pts[0]:.6f}\t{idx}\t{actual:.6f}\t'
              f'{hashlib.sha256(png).hexdigest()}')


if __name__ == '__main__':
    main()
