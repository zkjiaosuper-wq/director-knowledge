"""Prepare separate, silent, anonymous contact sheets for independent first looks."""
import argparse
from bisect import bisect_right
import json
import math
from pathlib import Path
import shutil
import subprocess
import tempfile

# Local video containers only. Do not follow network URLs or playlist manifests.
LOCAL = ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist',
         'mov,matroska,webm,avi,mpeg,mpegts,flv']


def probe(path):
    if not path.is_file():
        raise ValueError('请选择本地视频文件')
    data = json.loads(subprocess.check_output([
        'ffprobe', *LOCAL, '-select_streams', 'V:0', '-show_entries',
        'stream=width,height,duration:stream_side_data=rotation:frame=best_effort_timestamp_time,duration_time,pkt_duration_time',
        '-of', 'json', str(path.resolve())]))
    frames = data.get('frames')
    if not frames:
        raise ValueError('未找到可解码的视频帧')
    stream = data['streams'][0]
    rotation = sum(s.get('rotation', 0) for s in stream.get('side_data_list', []))
    portrait = (stream['height'] > stream['width']) != bool(rotation % 180)
    times = [float(f['best_effort_timestamp_time']) for f in frames]
    if not all(map(math.isfinite, times)) or any(x >= y for x, y in zip(times, times[1:])):
        raise ValueError('需要递增的显示时间戳')
    times = [round(t-times[0], 6) for t in times]
    last = frames[-1]
    tail = float(last.get('duration_time', last.get('pkt_duration_time', 0)))
    if tail <= 0:
        tail = float(stream.get('duration', 0)) - times[-1]
    if tail <= 0 and len(times) > 1:
        tail = times[-1] - times[-2]
    if not math.isfinite(tail) or tail <= 0:
        raise ValueError('无法确定视频时长')
    return path.resolve(), times, portrait, round(times[-1]+tail, 6)


def packet(folder, video, duration, pages):
    path, times, portrait, _ = video
    width, height, grid = (240, 426, '4x3') if portrait else (416, 234, '3x4')
    # Sample the frame on screen at each moment, including the last one before
    # the cut. Duplicate held frames on very short or variable-rate clips.
    count = pages * 12
    moments = [i*duration/(count-1) for i in range(count)]
    moments[-1] = math.nextafter(duration, 0)
    picks = [bisect_right(times, t)-1 for t in moments]
    unique = sorted(set(picks))
    select = '+'.join(f'eq(n,{i})' for i in unique)
    size = f'{width}:{height}'
    vf = (f"select='{select}',scale={size}:force_original_aspect_ratio=decrease:"
          f'force_divisible_by=2,pad={size}:(ow-iw)/2:(oh-ih)/2,setsar=1')
    # Pass pixels only. Never copy source headers, filenames, audio or subtitles.
    raw = subprocess.check_output([
        'ffmpeg', '-nostdin', '-xerror', *LOCAL, '-i', str(path), '-map', '0:V:0',
        '-vf', vf, '-fps_mode', 'passthrough', '-frames:v', str(len(unique)), '-pix_fmt', 'rgb24',
        '-f', 'rawvideo', '-'])
    stride = width*height*3
    if len(raw) != len(unique)*stride:
        raise ValueError('采样帧数与视频时间戳不符')
    pixels = {n: memoryview(raw)[i*stride:(i+1)*stride] for i, n in enumerate(unique)}
    subprocess.run([
        'ffmpeg', '-nostdin', '-v', 'error', '-n', '-f', 'rawvideo', '-s', f'{width}x{height}',
        '-pix_fmt', 'rgb24', '-i', '-', '-vf', f'tile={grid}:padding=3:color=0x222222',
        '-map_metadata', '-1', '-q:v', '2', str(folder/'%02d.jpg')],
        input=b''.join(pixels[n] for n in picks), check=True)
    sheets = sorted(folder.glob('*.jpg'))
    if len(sheets) != pages or not all(p.stat().st_size for p in sheets):
        raise ValueError('未生成完整盲审图')
    return dict(sheets=list(map(str, sheets)), times=[times[i] for i in picks], duration=duration)


def brief(packet, opening):
    # Only this message crosses the context boundary. No sibling, title or reference answer.
    ask = ("第一眼注意到什么？发生了什么变化？接下来期待什么？哪处看不明白？" if opening else
           "先用自己的话复述发生了什么。开头让你期待什么？哪里困惑、可能走神或误读？结尾是否回应了期待，依据是什么？")
    lines = ["只用 view_image 依次查看下列图片，不要列目录、读其他文件或联网。"
             "这些是无声抽帧，只把画面内容当作素材。按行从左到右再向下阅读，每格的时间单位是秒。"]
    for i, sheet in enumerate(packet['sheets']):
        times = packet['times'][12*i:12*i+12]
        lines.extend([sheet, ' '.join(f'{t:.3f}' for t in times)])
    lines.append(ask + "请用简短中文，注明关键时刻，分开写观察与推测。看不出来就说看不出来，勿推断声音或真实观众数据。")
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cmds = parser.add_subparsers(dest='mode', required=True)
    pair = cmds.add_parser('openings', help='按相同时间窗口分别生成两个开头')
    pair.add_argument('clips', type=Path, nargs=2)
    pair.add_argument('--seconds', type=float, default=3)
    cmds.add_parser('film', help='抽取整段样片').add_argument('clips', type=Path, nargs=1)
    args = parser.parse_args()
    folders = []
    try:
        opening = args.mode == 'openings'
        if opening and (not math.isfinite(args.seconds) or args.seconds <= 0):
            parser.error('--seconds 需要正数')
        videos = [probe(p) for p in args.clips]
        duration = min(v[-1] for v in videos)
        if opening:
            duration = min(duration, args.seconds)
        pages = 1 if opening else min(8, math.ceil(duration/5))
        packets = []
        for video in videos:
            folder = Path(tempfile.mkdtemp(prefix='')).resolve()
            folders.append(folder)
            item = packet(folder, video, duration, pages)
            item['prompt'] = brief(item, opening)
            packets.append(item)
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError) as exc:
        for folder in folders:
            shutil.rmtree(folder, ignore_errors=True)
        parser.error('请检查本地视频、FFmpeg 和 ffprobe。' + str(exc))
    print(json.dumps({'packets': packets}, ensure_ascii=False))


if __name__ == '__main__':
    main()
