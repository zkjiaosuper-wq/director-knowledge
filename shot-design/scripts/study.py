"""Replay a trusted local browser setup without changing the project or its board."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import struct
from playwright.sync_api import sync_playwright


def need(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def limit_cpu(limit):
    """Apply only an explicit limit, before starting Playwright and its children."""
    if limit < 0:
        raise ValueError('--cpu-cores must be nonnegative')
    if not limit:
        return None
    if not hasattr(os, 'sched_setaffinity') or not hasattr(os, 'sched_getaffinity'):
        raise ValueError('--cpu-cores 需要 Linux CPU 亲和度支持，此平台请省略或设为 0')
    allowed = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, allowed[:limit])
    return len(os.sched_getaffinity(0))


def choose_source(root, setup, requested):
    draft = root / '.draft'
    previous = draft / 'study.json'
    recorded = json.loads(previous.read_text()).get('sha256') if previous.is_file() else None
    expected = setup.get('sha256', recorded)
    names = [requested or setup.get('source')]
    if not names[0]:
        names = ['.draft/lookdev.html', '.draft/prototype.html', 'scene.html', 'game.html',
                 '.draft/original/scene.html', '.draft/original/game.html']
    candidates = []
    for name in names:
        path = root / name
        need(path.resolve() == path and root in path.parents and path.suffix == '.html', '试景源必须是目录内的 HTML')
        if path.is_file():
            data = path.read_bytes()
            if requested or not expected or digest(data) == expected:
                candidates.append((path, data))
    need(len(candidates) == 1, '试景源不匹配或不唯一。核对后用 --source 指定新基版')
    return candidates[0]


def build_page(data, setup, draft):
    if setup.get('standalone'):
        return data
    # Update hashes for the modified inline scripts in this in-memory draft only.
    def script_hashes(doc):
        for script in re.findall(rb'<script[^>]*>(.*?)</script>', doc, re.S | re.I):
            yield b'sha256-' + base64.b64encode(hashlib.sha256(script.replace(b'\r\n', b'\n')).digest())
    original = list(script_hashes(data))
    for old, new in setup.get('replace', {}).items():
        need(old and old.encode() in data, '基版缺少预定替换点')
        data = data.replace(old.encode(), new.encode())
    marker = setup['before'].encode()
    need(marker and data.count(marker) == 1, '试景函数的插入位置必须唯一')
    adapter = draft / 'suggest.js'
    need(adapter.is_file() and not adapter.is_symlink(), '缺少本地 suggest.js')
    data = data.replace(marker, b'\n;' + adapter.read_bytes() + b'\n;' + marker)
    revised = list(script_hashes(data))
    need(len(original) == len(revised), '脚本数量出现变化')
    for old, new in zip(original, revised):
        if old != new:
            data = data.replace(old, new)
    return data


def run(args):
    root, out = args.folder.resolve(), args.out.resolve()
    draft = root / '.draft'
    need(draft.is_dir() and not draft.is_symlink(), '请指定项目或单元目录')
    need(not out.exists() and out != draft / 'frames' and draft / 'frames' not in out.parents,
         '--out 应为未使用的新目录，保留已有试景')
    setup = json.loads((draft / 'setup.json').read_text())
    poses = setup['poses']
    need(isinstance(poses, list) and 1 <= len(poses) <= 256, '按场面预设机位，一张拼图最多容纳 256 格')
    picks = [int(i) for i in args.pick.split(',')] if args.pick else list(range(1, len(poses) + 1))
    need(len(set(picks)) == len(picks) and all(1 <= i <= len(poses) for i in picks), f'格号应为 1 至 {len(poses)} 且不重复')
    w, h = setup['size']
    vw, vh = setup.get('viewport', [w, h])
    need(all(type(x) is int and 64 <= x <= 8192 for x in [w, h, vw, vh])
         and max(w*h, vw*vh) <= 16*1024**2, '试景尺寸超限')
    source, data = choose_source(root, setup, args.source)
    page_bytes = build_page(data, setup, draft)
    url = 'https://scene.invalid/' + source.name
    rows, errors, external = [], [], []
    flags = ['--mute-audio', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows']
    if args.engine != 'auto':
        flags += ['--use-angle=' + args.engine, '--enable-gpu' if args.engine == 'metal' else '--enable-unsafe-swiftshader']
    with sync_playwright() as kit:
        browser = kit.chromium.launch(headless=True, args=flags)
        context = browser.new_context(viewport={'width': vw, 'height': vh}, device_scale_factor=1, service_workers='block')
        def route(r):
            if r.request.url == url and r.request.resource_type == 'document':
                r.fulfill(body=page_bytes, content_type='text/html; charset=utf-8')
            else:
                external.append(r.request.resource_type)
                r.abort()
        context.route('**/*', route)
        page = context.new_page()
        page.set_default_timeout(60000)
        page.on('pageerror', lambda e: errors.append(str(e)[:140]))
        page.on('console', lambda m: errors.append(m.text[:140]) if m.type == 'error' else None)
        if setup.get('init'):
            page.add_init_script(setup['init'])
        page.goto(url, wait_until='domcontentloaded')
        page.wait_for_function('()=>Boolean(window.suggest && (' + setup.get('wait', 'true') + '))')
        for i in picks:
            result = page.evaluate("""async ([pose,w,h,i]) => {
                let timer;
                const limit = new Promise((_,fail) => {
                    timer = setTimeout(() => fail(Error('试景超时 ' + i)), 90000)
                })
                try {return await Promise.race([window.suggest(pose,w,h,i),limit])}
                finally {clearTimeout(timer)}
            }""", [poses[i-1], w, h, i])
            need(not result.get('err') and not errors and not external, f'第 {i} 格渲染失败或出现外部依赖')
            if result.get('screenshot'):
                image = page.screenshot()
            else:
                prefix, encoded = result['url'].split(',', 1)
                need(prefix == 'data:image/png;base64', '请由浏览器导出 PNG')
                image = base64.b64decode(encoded, validate=True)
            need(image.startswith(b'\x89PNG\r\n\x1a\n') and struct.unpack('>II', image[16:24]) == (w, h)
                 and len(image) <= 24*1024**2, f'第 {i} 格图片格式、尺寸或大小异常')
            rows.append((i, image))
        browser.close()
    need(not errors and not external, '存在渲染错误或外部依赖')
    out.mkdir(parents=True, mode=0o700)
    (out / 'frames').mkdir(mode=0o700)
    receipt = {'source': source.relative_to(root).as_posix(), 'sha256': digest(data),
               'page': digest(page_bytes), 'size': [w, h], 'engine': args.engine,
               'cpuCores': args.cpu_cores, 'captures': []}
    for i, image in rows:
        f = out / 'frames' / f'{i:02d}.png'
        f.write_bytes(image)
        receipt['captures'].append({'frame': i, 'pose': poses[i-1], 'file': f.name, 'check': digest(image)})
    (out / 'study.json').write_text(json.dumps(receipt, indent=2, ensure_ascii=False))
    print(receipt['source'], len(rows), 'frames', w, h)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('folder', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--source', help='Relative path to a deliberately changed HTML baseline')
    parser.add_argument('--pick', help='Comma-separated frame numbers from 1 through the pose count')
    parser.add_argument('--engine', choices=['auto', 'swiftshader', 'metal'], default='auto')
    parser.add_argument('--cpu-cores', type=int, default=0,
                        help='Linux CPU affinity limit, 0 keeps inherited mask')
    options = parser.parse_args()
    try:
        options.cpu_cores = limit_cpu(options.cpu_cores)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    run(options)
