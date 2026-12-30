#!/usr/bin/env python3
"""Private, deduplicated Director Studio snapshots. No credentials or network required."""
import argparse
from contextlib import contextmanager
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

SHA = re.compile(r"[a-f0-9]{64}")
VERSION = re.compile(r"\d{8}T\d{12}Z-[a-f0-9]{64}")
TRANSIENT = re.compile(r"^(?:\.project\.lock|\.feedback\.lock|assets\.lock\.json\.lock|apply\.lock|\.learning\.lock)(?:\..*)?$")
EXCLUDE = {".git", ".venv", "__pycache__", "node_modules", ".DS_Store", ".pytest_cache"}
DATA = ("projects", "archives", "skill-writeback", "library", "asset-sources", "asset-drafts", "combinations",
        "cos-bindings.json", "cos-storage.json", "cos-published.json", "cos-index")
MIB = 1024 ** 2


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def real(p):
    p = p.absolute()
    check(p.resolve() == p, "路径经过软链接或跳出了指定目录")
    return p


def safe_name(name):
    return isinstance(name, str) and not any(c in name for c in ("\\", "\0")) and all(
        p not in ("", ".", "..") for p in name.split("/"))


def head(repo):
    if not (repo / ".git").exists():
        return None
    rev = subprocess.check_output(["git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
    check(re.fullmatch("[0-9a-f]{40,64}", rev), "无法核对代码版本")
    return rev


def inventory(root, skills, bridge):
    files, links, dirs = {}, {}, []

    def walk(src, name):
        check(safe_name(name), "备份路径无效")
        info = src.lstat()
        if stat.S_ISDIR(info.st_mode):
            dirs.append(name)
            for f in sorted(src.iterdir()):
                if (f.name in EXCLUDE or TRANSIENT.fullmatch(f.name) or f.name.endswith(".tmp")
                        or (name.startswith("extensions/") and ".bak-" in f.name)):
                    continue
                walk(f, name + "/" + f.name)
        else:
            check(stat.S_ISREG(info.st_mode), "请核对链接或特殊文件 " + name)
            check(not re.search(r"(^\.env(?:\.|$)|^id_(?:rsa|ed25519)$|\.(?:key|pem|p12)$|^credentials\.json$)",
                                src.name, re.I), "请将凭据独立保管 " + name)
            files[name] = (src, info.st_dev, info.st_ino, info.st_ctime_ns, info.st_mtime_ns,
                           info.st_size, stat.S_IMODE(info.st_mode) & 0o700)

    projects = real(root / "var/projects")
    check(projects.is_dir() and any(projects.glob("*/project.json")), "未找到工程清单，保留已有备份")
    for part in DATA:
        folder = root / "var" / part
        if folder.exists() or folder.is_symlink():
            walk(folder, "var/" + part)
    for src in [root / ".director/extensions.json",
                *(root / "skills").glob("*/learning.local.json"), *(root / "skills").glob("*/lessons.json"),
                *(root / "skills").glob("*/trials.local.json"), *(root / "skills").glob("*/pending.json"),
                *(root / "skills").glob("*/SKILL.md"), *(root / "skills").glob("*/references/production-*.md")]:
        if src.exists() or src.is_symlink():
            walk(real(src), src.relative_to(root).as_posix())
    ext = real(root / "extensions")
    if ext.exists():
        for f in sorted(ext.iterdir()):
            if f.name in EXCLUDE:
                continue
            name = "extensions/" + f.name
            if f.is_symlink():
                dest = f.resolve(strict=True)
                check(skills and skills in dest.parents and dest.is_dir(), "请指定可信的 --skills-root 以备份 " + name)
                links[f.name] = dest.relative_to(skills).as_posix()
                # Restore private copies, never re-create a live link.
                walk(dest, name)
            else:
                walk(f, name)
    if bridge and (bridge / "var/studio-cli").exists():
        walk(real(bridge / "var/studio-cli"), "recovery/studio-cli")
    rev = {"studio": head(root), "bridge": head(bridge) if bridge else None}
    return files, sorted(dirs), links, rev


def stream(path, out=None):
    digest = hashlib.sha256()
    with os.fdopen(os.open(real(path), os.O_RDONLY | os.O_NOFOLLOW), "rb") as src:
        check(stat.S_ISREG(os.fstat(src.fileno()).st_mode), "需要普通文件")
        for data in iter(lambda: src.read(MIB), b""):
            digest.update(data)
            if out:
                out.write(data)
    return digest.hexdigest()


def versions(store):
    return sorted(f.stem for f in (store / "versions").glob("*.json") if VERSION.fullmatch(f.stem))


def manifest(store, key):
    if key == "latest":
        existing = versions(store)
        check(existing, "没有可用的版本")
        key = existing[-1]
    check(VERSION.fullmatch(key), "备份版本号无效")
    path = real(store / "versions" / (key + ".json"))
    data = path.read_bytes()
    check(hashlib.sha256(data).hexdigest() == key.split("-")[1], "备份清单校验失败")
    info = json.loads(data)
    check(info["format"] == 1 and info["files"], "备份清单无效")
    check(all(safe_name(d) for d in info["directories"]), "备份目录无效")
    for name, item in info["files"].items():
        check(safe_name(name) and SHA.fullmatch(item["sha256"]) and item["size"] >= 0, "备份条目无效")
    return key, info


def check_objects(store, info):
    seen = set()
    for item in info["files"].values():
        digest = item["sha256"]
        if digest not in seen:
            f = real(store / "objects" / digest)
            check(f.stat().st_size == item["size"] and stream(f) == digest, "备份对象校验失败 " + digest)
            seen.add(digest)
    return seen


def space(store, size, reserve):
    check(shutil.disk_usage(store).free >= size + reserve * MIB, "磁盘余量不足，保留已有版本")


def save(store, dest, write, expected):
    with tempfile.NamedTemporaryFile(dir=store, prefix=".part-", delete=False) as out:
        try:
            if write(out) != expected:
                raise InterruptedError("源文件写入中，请重试")
            out.flush()
            os.fsync(out.fileno())
            out.close()
            os.replace(out.name, dest)
        finally:
            Path(out.name).unlink(missing_ok=True)


def sync_dir(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def prune(store, current, keep):
    keys = versions(store)
    retained = set(keys[-keep:]) | {current}
    used = set()
    for key in retained:
        _, info = manifest(store, key)
        used.update(item["sha256"] for item in info["files"].values())
    for key in set(keys) - retained:
        (store / "versions" / (key + ".json")).unlink()
    sync_dir(store / "versions")
    for obj in (store / "objects").iterdir():
        if SHA.fullmatch(obj.name) and obj.name not in used and obj.is_file():
            obj.unlink()


def capture(store, args):
    root = args.root.resolve(strict=True)
    bridge = args.bridge.resolve(strict=True) if args.bridge else None
    skills = args.skills_root.resolve(strict=True) if args.skills_root else None
    check(store != root and root not in store.parents and store not in root.parents, "备份应放到工程以外")
    check(args.keep >= 2 and args.reserve_mib >= 0, "至少保留两份版本")
    before = inventory(root, skills, bridge)
    files, dirs, links, rev = before
    last = manifest(store, "latest")[1]["files"] if versions(store) else {}
    entries, new = {}, 0
    for name, (path, dev, ino, change, modified, size, mode) in files.items():
        stamp = [dev, ino, change, modified, size]
        old = last.get(name, {})
        sha = old["sha256"] if old.get("stamp") == stamp else stream(path)
        obj = real(store / "objects" / sha)
        if not obj.exists():
            space(store, size, args.reserve_mib)
            save(store, obj, lambda out: stream(path, out), sha)
            new += size
        entries[name] = dict(sha256=sha, size=size, mode=mode, stamp=stamp)
    info = dict(format=1, files=entries, directories=dirs, extensions=links, code=rev)
    check_objects(store, info)
    if inventory(root, skills, bridge) != before:
        raise InterruptedError("工程有变化")
    data = json.dumps(info, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    sha = hashlib.sha256(data).hexdigest()
    key = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%S%fZ-") + sha
    space(store, len(data), args.reserve_mib)
    # Persist referenced objects before publishing the manifest, and the manifest before retention.
    sync_dir(store / "objects")
    save(store, store / "versions" / (key + ".json"), lambda out: out.write(data), len(data))
    sync_dir(store / "versions")
    prune(store, key, args.keep)
    return key, info, dict(added_bytes=new, retained=len(versions(store)))


def restore(store, info, out, projects):
    check(all(safe_name(p) and "/" not in p for p in projects), "请输入单层项目编号")
    prefixes = tuple("var/projects/" + p + "/" for p in projects)
    for prefix in prefixes:
        check(prefix + "project.json" in info["files"], "指定的工程不在备份中")
    check(out.name not in ("", ".", "..") and not out.is_symlink(), "恢复目标无效")
    out = out.parent.resolve(strict=True) / out.name
    check(out != store and store not in out.parents and (not out.exists() or
          (out.is_dir() and not any(out.iterdir()))), "只恢复到独立的空目录")
    selected = {k: v for k, v in info["files"].items() if not prefixes or k.startswith(prefixes)}
    space(out.parent, sum(i["size"] for i in selected.values()), 0)
    temp = Path(tempfile.mkdtemp(dir=out.parent, prefix=".restore-"))
    try:
        for name in info["directories"]:
            if not prefixes or (name + "/").startswith(prefixes):
                (temp / name).mkdir(parents=True, exist_ok=True)
        for name, item in selected.items():
            f = temp / name
            f.parent.mkdir(exist_ok=True, parents=True)
            sha = item["sha256"]
            with f.open("xb") as target:
                check(stream(store / "objects" / sha, target) == sha, "恢复内容校验失败 " + name)
            check(f.stat().st_size == item["size"], "文件大小不符")
            os.chmod(f, item["mode"] & 0o700)
            os.utime(f, ns=(item["stamp"][3],) * 2)
        os.rename(temp, out)
    finally:
        if temp.exists():
            shutil.rmtree(temp)
    return dict(restored=len(selected))


@contextmanager
def lock_store(store, creating):
    fd = os.open(store, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(fd, (fcntl.LOCK_EX if creating else fcntl.LOCK_SH) | fcntl.LOCK_NB)
        yield
    finally:
        os.close(fd)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--store", type=Path, required=True)
    sub = parser.add_subparsers(required=True, dest="op")
    make = sub.add_parser("create")
    make.add_argument("--root", type=Path, required=True)
    make.add_argument("--skills-root", type=Path)
    make.add_argument("--bridge", type=Path)
    make.add_argument("--reserve-mib", type=int, default=2048)
    make.add_argument("--keep", type=int, default=32)
    sub.add_parser("list")
    for op in ("verify", "restore"):
        p = sub.add_parser(op)
        p.add_argument("--version", default="latest")
        if op == "restore":
            p.add_argument("--out", type=Path, required=True)
            p.add_argument("--project", action="append", default=[])
    args = parser.parse_args()
    store = args.store.parent.resolve(strict=True) / args.store.name
    creating = args.op == "create"
    if creating:
        check(args.root.resolve() not in (store, *store.parents), "备份应放到工程以外")
        store.mkdir(mode=0o700, exist_ok=True)
    check(real(store).is_dir() and not store.stat().st_mode & 0o077, "备份库须为私有目录，权限 0700")
    # The directory lock protects readers from retention cleanup during export.
    with lock_store(store, creating):
        marker = real(store / ".director-backup-v1")
        if creating and not any(store.iterdir()):
            marker.touch(exist_ok=False)
        check(marker.is_file(), "请选择空目录或已初始化的导演台备份库")
        for part in ("objects", "versions"):
            folder = real(store / part)
            if creating:
                folder.mkdir(exist_ok=True)
            check(folder.is_dir(), "备份库不完整")
        if creating:
            sync_dir(store)
            sync_dir(store.parent)
        if args.op == "list":
            print(json.dumps(versions(store)))
            return
        if creating:
            for attempt in range(3):
                try:
                    key, info, result = capture(store, args)
                    break
                except (InterruptedError, FileNotFoundError):
                    if attempt == 2:
                        raise
                    time.sleep(1)
        else:
            key, info = manifest(store, args.version)
            if args.op == "verify":
                result = dict(verified_objects=len(check_objects(store, info)))
            else:
                result = restore(store, info, args.out, args.project)
        print(json.dumps(dict(version=key, files=len(info["files"]), code=info["code"],
                              bytes=sum(i["size"] for i in info["files"].values()), **result)))


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit("备份操作未完成，原工程未修改。 " + str(error))
