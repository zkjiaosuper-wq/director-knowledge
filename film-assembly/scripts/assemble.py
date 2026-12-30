"""Join video tracks in argument order, with optional replacement soundtrack."""
import argparse
import os
from pathlib import Path
import subprocess
import tempfile


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("clips", type=Path, nargs="+")
    p.add_argument("-o", "--output", type=Path, required=True)
    p.add_argument("--audio", type=Path)
    p.add_argument("--mute", action="store_true")
    p.add_argument("--size", default="720x1280")
    p.add_argument("--fps", type=int, default=24)
    a = p.parse_args()
    w, h = map(int, a.size.split("x"))
    if min(w, h, a.fps) <= 0 or w % 2 or h % 2:
        p.error("Use positive fps and positive even dimensions")
    if a.output.exists() or a.output.suffix.lower() != ".mp4":
        p.error("Choose an unused .mp4 path")
    if a.audio and a.mute:
        p.error("Choose --mute or --audio")
    cmd = ["ffmpeg", "-v", "error"]
    filters = []
    for i, clip in enumerate(a.clips):
        path = str(clip.resolve(strict=True))
        if not a.audio and not a.mute and subprocess.check_output([
                "ffprobe", "-v", "error", "-select_streams", "a", "-show_entries",
                "stream=index", "-of", "csv=p=0", path]).strip():
            p.error("Clip has audio. Choose --mute or provide --audio mixed.wav")
        cmd += ["-i", path]
        filters.append(f"[{i}:v]setpts=PTS-STARTPTS,fps={a.fps},"
                       f"scale={w}:{h}:force_original_aspect_ratio=decrease,"
                       f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v{i}]")
    n = len(a.clips)
    filters.append("".join(f"[v{i}]" for i in range(n)) + f"concat=n={n}:v=1:a=0[out]")
    if a.audio:
        cmd += ["-i", str(a.audio.resolve(strict=True))]
    cmd += ["-filter_complex", ";".join(filters), "-map", "[out]"]
    if a.audio:
        cmd += ["-map", f"{n}:a:0", "-af", "apad", "-shortest", "-c:a", "aac"]
    with tempfile.TemporaryDirectory(dir=a.output.parent) as d:
        tmp = Path(d) / "film.mp4"
        subprocess.run(cmd + ["-c:v", "libx264", "-crf", "17", "-movflags", "+faststart",
                              str(tmp)], check=True)
        os.link(tmp, a.output)
    print(a.output)


if __name__ == "__main__":
    main()
