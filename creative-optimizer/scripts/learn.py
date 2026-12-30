"""Keep a trial in the receiving skill's normal lessons.json. Never execute its code."""
import argparse
import json
import os
from pathlib import Path
import re
import tempfile


def text(value):
    value = value.strip()
    if not value:
        raise argparse.ArgumentTypeError('请填写具体内容')
    return value


parser = argparse.ArgumentParser(description="对照试用创作方法，写入同级技能的经验记录")
parser.add_argument('--target', help='本地同级技能名，省略时使用本包')
commands = parser.add_subparsers(dest='action', required=True)
commands.add_parser('list').add_argument('--all', action='store_true', help='含待验证和已停用')
for name in ('add', 'propose'):
    command = commands.add_parser(name)
    command.add_argument('when', type=text)
    command.add_argument('change', type=text)
    if name == 'propose':
        command.add_argument('--source', type=text, required=True, help='脱敏的出处及定位')
        command.add_argument('--check', type=text, required=True, help='比较方式与通过条件')
for name in ('verify', 'retire'):
    command = commands.add_parser(name)
    command.add_argument('id', type=int)
    command.add_argument('reason', type=text)
    command.add_argument('--before', type=text)
    command.add_argument('--after', type=text)
args = parser.parse_args()
home = Path(__file__).resolve().parents[1]
target = home
if args.target is not None:
    if not re.fullmatch(r'[a-z0-9][a-z0-9_-]{0,79}', args.target):
        parser.error('请指定同级技能名称')
    target = home.parent / args.target
    skill = target / 'SKILL.md'
    if target.is_symlink() or skill.is_symlink() or not skill.is_file():
        parser.error('未找到可用的同级技能目录')
    if args.action == 'add':
        parser.error('向目标技能提出改法请用 propose')
path = target / 'lessons.json'


def load():
    if path.is_symlink():
        parser.error('不读写软链接经验文件')
    if not path.exists():
        return []
    try:
        rows = json.loads(path.read_text(encoding='utf-8'))
    except (ValueError, OSError):
        parser.error('无法读取经验记录，原文件保留')
    if (not isinstance(rows, list)
            or not all(isinstance(r, dict) and type(r.get('id')) is int and r['id'] > 0 for r in rows)
            or len({r['id'] for r in rows}) != len(rows)):
        parser.error('经验记录格式或编号异常，原文件保留')
    return rows


def update(rows):
    if args.action in ('propose', 'add'):
        for row in rows:
            if (row.get('state') in ('pending', 'verified') and row.get('when') == args.when
                    and row.get('change') == args.change):
                if args.action == 'propose' and row['state'] == 'pending' and 'check' not in row:
                    row.update(source=args.source, check=args.check)
                    return row, True
                return row, False
        row = dict(id=max((r['id'] for r in rows), default=0)+1, state='pending',
                   when=args.when, change=args.change)
        if args.action == 'propose':
            row.update(source=args.source, check=args.check)
        rows.append(row)
        return row, True
    row = next((r for r in rows if r['id'] == args.id), None)
    if not row or row.get('state') not in ('pending', 'verified'):
        parser.error('未找到可操作的记录')
    if bool(args.before) != bool(args.after):
        parser.error('请同时给出 --before 与 --after')
    if args.action == 'verify':
        if row['state'] != 'pending':
            parser.error('仅可验证待验证记录')
        if 'check' in row and not args.before:
            parser.error('请提供同条件下的 --before 和 --after，未复测可保留待验证')
        row.update(state='verified', evidence=args.reason)
    else:
        row.update(state='retired', retired_reason=args.reason)
    if args.before:
        row.update(before=args.before, after=args.after)
    return row, True


def write():
    # Same short, non-waiting lock as the individual skills. No testing under lock.
    lock = target / '.learning.lock'
    try:
        lock.mkdir()
    except FileExistsError:
        parser.error('目标技能正在更新，请检查 .learning.lock 后再试')
    try:
        rows = load()
        row, changed = update(rows)
        if changed:
            with tempfile.NamedTemporaryFile(mode='w', dir=target, encoding='utf-8', delete=False) as f:
                json.dump(rows, f, ensure_ascii=False, indent=2)
                f.write('\n')
            os.replace(f.name, path)
        return row
    finally:
        lock.rmdir()


if args.action == 'list':
    result = [r for r in load() if args.all or r.get('state') == 'verified']
else:
    result = write()
print(json.dumps(result, ensure_ascii=False, indent=2))
