"""Maintain this skill's local experience. Never invokes Git or executes notes."""
import argparse
import json
import os
import tempfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
path = root / "lessons.json"
p = argparse.ArgumentParser(description=__doc__)
sub = p.add_subparsers(dest="action", required=True)
sub.add_parser("list").add_argument("--all", action="store_true")
add = sub.add_parser("add")
add.add_argument("when")
add.add_argument("change")
for name in ["verify", "retire"]:
    edit = sub.add_parser(name)
    edit.add_argument("id", type=int)
    edit.add_argument("reason")
    if name == "verify":
        edit.add_argument("--before")
        edit.add_argument("--after")
a = p.parse_args()
if a.action == "list":
    rows = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
    print(json.dumps([r for r in rows if a.all or r["state"] == "verified"],
                     ensure_ascii=False, indent=2))
    raise SystemExit
lock = root / ".learning.lock"
try:
    lock.mkdir()
except FileExistsError:
    p.error("Another editor holds .learning.lock; check before retrying")
try:
    rows = json.loads(path.read_text(encoding="utf-8")) if path.exists() else []
    if a.action == "add":
        if not a.when.strip() or not a.change.strip():
            p.error("Give both a condition and a correction")
        row = dict(id=len(rows)+1, state="pending", when=a.when, change=a.change)
        rows.append(row)
    else:
        row = next((r for r in rows if r["id"] == a.id), None)
        if not row or not a.reason.strip():
            p.error("Unknown id or missing evidence")
        if a.action == "verify":
            if row["state"] != "pending":
                p.error("Only pending lessons can be verified")
            if "check" in row or a.before is not None or a.after is not None:
                if not (a.before or "").strip() or not (a.after or "").strip():
                    p.error("此提案需要原版与试验版的实测结果，请提供 --before 和 --after")
                row.update(before=a.before.strip(), after=a.after.strip())
            row.update(state="verified", evidence=a.reason)
        else:
            row.update(state="retired", retired_reason=a.reason)
    with tempfile.NamedTemporaryFile(mode="w", dir=root, encoding="utf-8", delete=False) as f:
        json.dump(rows, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(f.name, path)
    print(json.dumps(row, ensure_ascii=False))
finally:
    lock.rmdir()
