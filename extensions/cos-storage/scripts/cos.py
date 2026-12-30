#!/usr/bin/env python3
"""Opt in a Director Studio MP4 to an existing version feed. No network client or credentials."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile

def check(condition, error):
    if not condition:
        raise ValueError(error)

def regular(p):
    return p.is_file() and p.resolve() == p and p.stat().st_nlink == 1

def read(p, optional=False):
    if optional and not p.exists() and not p.is_symlink():
        return {}
    check(regular(p) and p.stat().st_size < 16000000, '缺少有效配置或索引')
    obj = json.loads(p.read_text('utf8'))
    check(isinstance(obj, dict), '配置格式错误')
    return obj

def write(p, obj):
    with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as f:
        f.write(json.dumps(obj, ensure_ascii=False).encode('utf8'))
    os.replace(f.name, p)

def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()

def filename(p):
    return re.fullmatch(r'[\w-][\w.-]{0,119}', p or '') and '..' not in p

def source(root, project, unit, rel):
    check(filename(project) and (not unit or filename(unit)), '项目或分集 ID 无效')
    base = root / 'projects' / project
    data = read(base / 'project.json')
    check(data.get('id', project) == project, '项目 ID 不匹配')
    item = data
    if unit:
        item = next((x for x in data.get('units', []) if x.get('id') == unit), None)
        check(item, '没有这一集或版本')
    rel = rel or item.get('delivery_file', '')
    check(rel.lower().endswith('.mp4') and not re.search(r'[\\:\x00-\x1f]', rel)
          and all(x and not x.startswith('.') and x.lower() not in ('refs','private','secrets')
                  for x in rel.split('/')), '仅接受项目内 MP4，不接受引用目录、隐藏路径或外链')
    check(not data.get('legacy') or (not unit and rel == data.get('delivery_file')), '历史项目仅可绑定原交付文件')
    check((unit and rel.startswith('units/' + unit + '/')) or (not unit and not rel.startswith('units/')), '请核对 --unit 与文件路径')
    p = base / rel
    check(regular(p) and 16 <= p.stat().st_size <= 2**30, 'MP4 必须是项目内的常规文件，最大 1 GiB')
    with p.open('rb') as f:
        check(f.read(12)[4:8] == b'ftyp', '不是 MP4 容器')
    return p, rel, data

def fingerprint(p):
    s = p.stat()
    return [s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns]

def stage(p, feed, digest):
    # Publish a complete copy atomically. Never expose a mutable project file to the uploader.
    name = digest + '.mp4'
    for d in ('versions','approved'):
        dest = feed / d / name
        if dest.exists() or dest.is_symlink():
            check(regular(dest) and sha(dest) == digest, '同名源文件冲突')
            return
    dest = feed / 'versions' / name
    check(dest.parent.resolve() == dest.parent and dest.parent.is_dir(), '版本目录不可用')
    with tempfile.NamedTemporaryFile(dir=dest.parent, suffix='.part') as tmp:
        with p.open('rb') as src:
            shutil.copyfileobj(src, tmp, 1024 * 1024)
        tmp.flush()
        check(sha(Path(tmp.name)) == digest, '源文件已变化')
        os.link(tmp.name, dest)

def published(root, project, routes):
    # Only a local installation can grant a fixed route. No URL or host comes from a project.
    check(filename(project), '请检查项目编号')
    data = read(root / 'projects' / project / 'project.json')
    check(data.get('id') == project and data.get('lifecycle') in ('published', 'locked')
          and data.get('release_target') != 'offline', '须有已发布的项目记录')
    row = routes.get(project, {})
    digest = row.get('digest', '')
    check(row.get('kind') in ('version', 'fixed') and re.fullmatch('[a-f0-9]{64}', digest), '缺少核验过的播放记录')
    return row['kind'], digest

def run(a, root):
    config = root / 'cos-storage.json'
    requests = root / 'cos-bindings.json'
    if a.cmd == 'configure':
        check(re.fullmatch(r'https://[a-z0-9-]+\.cos\.ap-nanjing\.myqcloud\.com', a.origin), '需要南京 COS HTTPS 原点')
        feed = a.feed.resolve(strict=True)
        read(feed/'versions-cos.json')
        options = dict(feed=str(feed), origin=a.origin)
        if a.index_only:
            options['index_only'] = True
        else:
            check((feed/'versions').is_dir() and not (feed/'versions').is_symlink(), '没有上传队列，请指定 --index-only')
        check(not config.exists() or read(config) == options, '已有其他配置，请先核对原映射、同步方式和播放域名')
        write(config, options)
        return {'configured': True}
    cfg = read(config)
    feed = Path(cfg['feed'])
    mapping = read(feed / 'versions-cos.json')
    queue = feed / 'versions'
    index_only = cfg.get('index_only', False) is not False or not queue.is_dir() or queue.resolve() != queue
    if a.cmd == 'mode':
        return {'index_only': index_only, 'mappings': len(mapping)}
    bindings = read(requests, True)
    routes = read(root / 'cos-published.json', True)
    def ready(digest):
        name = digest + '.mp4'
        return mapping.get(name) == cfg['origin'] + '/board-previews/' + name
    if a.cmd == 'attach':
        src, rel, data = source(root, a.project, a.unit, a.file)
        fp = fingerprint(src)
        digest = sha(src)
        check(fp == fingerprint(src), '源文件已变化')
        if data.get('legacy'):
            files = src.parent / '.legacy/files.json'
            check(regular(files) and any(x.get('role') == 'delivery' and x.get('copy') == rel and
                x.get('sha256') == x.get('registered_sha256') == digest for x in json.loads(files.read_text())),
                '旧交付文件未通过登记摘要核对')
        if not ready(digest):
            check(digest+'.mp4' not in mapping, '映射与指定播放源不一致')
            check(not index_only, '当前只读取已有 COS 映射。新视频请使用导演台本地审片，不排队上传')
            check(a.queue_public_preview, '尚未同步。仅已核对上传服务并获准公开预览时可用 --queue-public-preview')
            stage(src, feed, digest)
        bindings[a.project] = dict(file=rel, unit=a.unit, digest=digest, fingerprint=fp)
    if a.cmd == 'reconnect':
        for project in a.projects:
            kind, digest = published(root, project, routes)
            check(kind == 'fixed' or ready(digest), '原版本尚未同步')
            bindings[project] = dict(published=kind, digest=digest)
    if a.cmd == 'detach':
        bindings.pop(a.project, None)
    if a.cmd in ('attach', 'detach', 'reconnect'):
        write(requests, bindings)
    rows, states = {}, {}
    for project, row in bindings.items():
        states[project] = 'stale'
        try:
            if 'published' in row:
                kind, digest = published(root, project, routes)
                if row.get('digest') == digest and row['published'] == kind and (kind == 'fixed' or ready(digest)):
                    rows[project] = dict(digest=digest, unit='')
                    states[project] = 'ready'
                continue
            p, _, _ = source(root, project, row['unit'], row['file'])
            digest = row['digest']
            if fingerprint(p) != row['fingerprint'] or not re.fullmatch('[a-f0-9]{64}',digest):
                continue
            if not ready(digest):
                states[project] = 'stale' if index_only else 'pending'
                continue
            rows[project] = {'digest':digest,'unit':row['unit']}
            states[project] = 'ready'
        except (OSError, KeyError, ValueError, TypeError):
            continue
    if a.cmd != 'status':
        write(root / 'preview-index.json', rows)
    return states

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--var', type=Path, default=Path(__file__).resolve().parents[3] / 'var')
    sub = parser.add_subparsers(dest='cmd', required=True)
    cfg = sub.add_parser('configure')
    cfg.add_argument('--feed', required=True, type=Path)
    cfg.add_argument('--origin', required=True)
    cfg.add_argument('--index-only', action='store_true', help='仅复用现有映射，禁止投递新视频')
    sub.add_parser('mode')
    sub.add_parser('reconnect').add_argument('projects', nargs='+')
    put = sub.add_parser('attach')
    put.add_argument('project')
    put.add_argument('--unit', default='')
    put.add_argument('--file')
    put.add_argument('--queue-public-preview', action='store_true')
    sub.add_parser('detach').add_argument('project')
    sub.add_parser('status')
    sub.add_parser('refresh')
    a = parser.parse_args()
    root = a.var.resolve()
    root.mkdir(mode=0o700, exist_ok=True, parents=True)
    try:
        with open(root / '.cos.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            print(json.dumps(run(a, root), ensure_ascii=False))
    except ValueError as e:
        parser.error(str(e) if not isinstance(e,json.JSONDecodeError) else '索引 JSON 无效')
    except (KeyError, TypeError, OSError):
        parser.error('配置、文件或锁不可用，请核对后重试')

if __name__ == '__main__':
    main()
