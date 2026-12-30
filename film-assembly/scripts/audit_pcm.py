"""Audit a local PCM WAV against a locked frame count. Prints JSON, never writes media."""
# Adapted from film-mix-audit. Targets are optional and come from the project.
import argparse
from fractions import Fraction
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess


def fps(text):
    try:
        return Fraction(text)
    except (ValueError, ZeroDivisionError):
        raise argparse.ArgumentTypeError("Use a positive frame rate, e.g. 24 or 24000/1001")


def run():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("wav", type=Path)
    p.add_argument("--frames", type=int, required=True)
    p.add_argument("--fps", type=fps, required=True)
    for key in ("rate", "channels", "bits"):
        p.add_argument("--" + key, type=int)
    p.add_argument("--lufs", type=float)
    p.add_argument("--tolerance", type=float, help="Allowed deviation in LU from --lufs")
    p.add_argument("--peak", type=float, help="Maximum input true peak in dBTP")
    p.add_argument("--silence-db", type=float, default=-55)
    p.add_argument("--silence-sec", type=float, default=.2)
    p.add_argument("--reject-silence", action="store_true")
    a = p.parse_args()
    if not a.wav.is_file():
        p.error("expected a local WAV file")
    if min(a.frames, a.fps, a.silence_sec) <= 0 or any(
            x is not None and x <= 0 for x in (a.rate, a.channels, a.bits)):
        p.error("timing and format values must be positive")
    if not all(math.isfinite(x) for x in (a.silence_sec, a.silence_db, a.lufs,
                                          a.tolerance, a.peak) if x is not None):
        p.error("expected finite parameters")
    if (a.lufs is None) != (a.tolerance is None) or (a.tolerance is not None and a.tolerance < 0):
        p.error("use --lufs with a nonnegative --tolerance")
    path = a.wav.resolve()
    src = ["-protocol_whitelist", "file", "-f", "wav", "-i", path]
    spec = json.loads(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,sample_rate,channels,bits_per_sample,duration_ts,time_base",
        "-of", "json", *src]))
    streams = spec["streams"]
    if len(streams) != 1 or not re.fullmatch(r"pcm_[suf]\d+(?:le|be)?", streams[0]["codec_name"]):
        p.error("expected one linear PCM stream")
    st = streams[0]
    if "duration_ts" not in st:
        p.error("missing sample count")
    rate = int(st["sample_rate"])
    count = int(st["duration_ts"]) * Fraction(st["time_base"]) * rate
    expected = round(a.frames * (a.rate or rate) / a.fps)
    # Only input_* values are read. No gain or normalization is written back.
    filt = (f"silencedetect=n={a.silence_db}dB:d={a.silence_sec},"
            "loudnorm=I=-14:TP=-1:LRA=11:print_format=json")
    log = subprocess.run(["ffmpeg", "-xerror", "-nostdin", "-hide_banner", "-nostats", *src,
                          "-af", filt, "-f", "null", "-"], stderr=subprocess.PIPE,
                         text=True, check=True).stderr
    match = re.search(r'\{[^{}]*"input_i"[^{}]*\}', log)
    if not match:
        p.error("no loudnorm measurement")
    meter = json.loads(match[0])
    lufs, peak = (float(meter[k]) for k in ("input_i", "input_tp"))
    silence = [float(x) for x in re.findall(r"silence_start:\s*([-+0-9.eE]+)", log)]
    checks = dict(samples=count == expected)
    for key, actual in (("rate", rate), ("channels", st["channels"]), ("bits", st["bits_per_sample"])):
        if getattr(a, key) is not None:
            checks[key] = actual == getattr(a, key)
    if a.lufs is not None:
        checks["loudness"] = math.isfinite(lufs) and abs(lufs - a.lufs) <= a.tolerance + 1e-9
    if a.peak is not None:
        checks["peak"] = math.isfinite(peak) and peak <= a.peak
    if a.reject_silence:
        checks["silence"] = not silence
    sha = hashlib.sha256()
    with path.open("rb") as src:
        for chunk in iter(lambda: src.read(1024 * 1024), b""):
            sha.update(chunk)
    ok = all(checks.values())
    print(json.dumps(dict(status="PASS" if ok else "FAIL", sha256=sha.hexdigest(), stream=st,
                          observed={k: v for k, v in meter.items() if k.startswith("input_")},
                          expectedSamples=expected, silenceStarts=silence, checks=checks), indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    try:
        raise SystemExit(run())
    except (OSError, subprocess.CalledProcessError, ValueError, KeyError) as e:
        raise SystemExit(f"Cannot audit PCM WAV: {e}")
