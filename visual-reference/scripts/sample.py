"""Sample twelve evenly spaced moments of a local reference clip."""
import argparse
import json
from pathlib import Path
import subprocess

p = argparse.ArgumentParser(description=__doc__)
p.add_argument("video", type=Path)
p.add_argument("out", type=Path)
args = p.parse_args()
src = str(args.video.resolve(strict=True))
duration = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries",
                 "format=duration", "-of", "csv=p=0", src]))
args.out.mkdir(parents=True, exist_ok=False)
times = {}
for i in range(12):
    t = (i + .5) * duration / 12
    name = f"{i:02d}.jpg"
    dest = args.out / name
    subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", src, "-frames:v", "1",
                    "-q:v", "2", str(dest)], check=True)
    if not dest.is_file():
        raise RuntimeError(f"No frame near {t:.3f}s")
    times[name] = round(t, 4)
(args.out / "times.json").write_text(json.dumps(times, indent=2))
subprocess.run(["ffmpeg", "-v", "error", "-i", str(args.out / "%02d.jpg"),
                "-vf", "scale=256:-2,tile=4x3", "-frames:v", "1",
                str(args.out / "sheet.jpg")], check=True)
