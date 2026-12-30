"""Measure and export a trusted, seekable HTML scene to silent H.264 on the local CPU."""
import argparse
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from time import monotonic

from playwright.sync_api import sync_playwright


# Observe contexts the scene itself creates. Calling getContext on an unused
# canvas would change the page and could make a 2D scene appear GPU eligible.
WATCH_GL = """(() => {
  const contexts = new Set();
  const proto = HTMLCanvasElement.prototype, original = proto.getContext;
  proto.getContext = function(...args) {
    const gl = original.apply(this, args);
    if (gl && /^(experimental-)?webgl2?$/.test(args[0])) contexts.add(gl);
    return gl;
  };
  window.__studioGL = () => Array.from(contexts, gl => {
    if (gl.isContextLost()) throw Error('WebGL context lost');
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    return {webgl2: gl instanceof WebGL2RenderingContext,
            renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : ''};
  });
})()"""


def verify_backend(contexts):
    names = {c["renderer"] for c in contexts}
    if any("swiftshader" not in name.lower() for name in names):
        raise RuntimeError("Could not verify SwiftShader for the scene")
    return dict(webgl2=any(c["webgl2"] for c in contexts),
                renderer=" | ".join(sorted(names)) or "Canvas/DOM")


def recommend(a, webgl2, estimate):
    """Advisory only. A caller can use this hint after a local probe."""
    if a.backend == "cpu":
        return "cpu", "forced-cpu"
    if not webgl2:
        return "cpu", "no-webgl2"
    if estimate <= a.cpu_budget:
        return "cpu", "within-budget"
    return "gpu", "over-budget"


def limit_cpu(limit):
    """Set affinity before launching Playwright so Chromium and FFmpeg inherit it."""
    if not limit:
        return None
    if not hasattr(os, "sched_setaffinity") or not hasattr(os, "sched_getaffinity"):
        raise ValueError("--cpu-cores 需要 Linux CPU 亲和度支持，此平台请省略或设为 0")
    available = sorted(os.sched_getaffinity(0))
    os.sched_setaffinity(0, available[:limit])
    return len(os.sched_getaffinity(0))


def encode(capture, a, frames):
    with tempfile.TemporaryDirectory(dir=a.output.parent) as work:
        tmp = Path(work) / "clip.mp4"
        threads = str(a.threads)
        cmd = ["ffmpeg", "-v", "error", "-nostdin", "-filter_threads", threads,
               "-f", "image2pipe", "-framerate", str(a.fps), "-threads", threads,
               "-vcodec", "mjpeg", "-i", "-", "-an", "-c:v", "libx264", "-threads", threads,
               "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(tmp)]
        with subprocess.Popen(cmd, stdin=subprocess.PIPE) as proc:
            for i in range(frames):
                proc.stdin.write(capture(i))
            proc.stdin.close()
            if proc.wait():
                raise RuntimeError("FFmpeg failed")
        os.link(tmp, a.output)


def local(a, src, report, width, height, started):
    cache = Path(__file__).resolve().parent.parent.parent.parent / "var/browsers"
    if cache.is_dir():
        os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(cache))
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--use-gl=angle", "--use-angle=swiftshader"],
                                     channel=None if a.browser == "shell" else a.browser)
        page = browser.new_page(viewport=dict(width=width, height=height), offline=True)
        errors = []
        page.on("pageerror", lambda exc: errors.append(str(exc)))
        page.add_init_script(WATCH_GL)

        def load():
            page.goto(src.as_uri(), wait_until="load", timeout=30000)
            page.evaluate("""() => Promise.race([
              (async () => { await window.ready; await document.fonts.ready; })(),
              new Promise((_, reject) => setTimeout(() => reject(Error('Page not ready')), 30000))
            ])""")
            if not page.evaluate("typeof window.renderFrame === 'function'"):
                raise ValueError(f"Define window.renderFrame(t, frame) in the HTML. {errors}")

        def capture(i):
            page.evaluate("""async ([t,i]) => Promise.race([window.renderFrame(t,i),
              new Promise((_,reject)=>setTimeout(()=>reject(Error('Frame timeout')),15000))])""",
                          [i / a.fps, i])
            frame = page.screenshot(type="jpeg", quality=97)
            if errors:
                raise RuntimeError(errors[0])
            return frame

        def verify():
            report.update(verify_backend(page.evaluate("() => window.__studioGL()")))

        load()
        n = report["frames"]
        # Include both ends and charge startup/initial shader compilation only once.
        picks = sorted({round((n-1)*j/8) for j in range(9)})
        times = []
        for i in picks:
            before = monotonic()
            capture(i)
            times.append(monotonic() - before)
            if not i:
                report["firstFrameSeconds"] = round(monotonic() - started, 4)
                verify()
        verify()
        report.update(sampleFrames=picks, sampleSeconds=[round(t, 4) for t in times])
        estimate = report["firstFrameSeconds"] + 1.25*(n-1)*sum(times[1:])/max(1, len(times)-1)
        recommended, reason = recommend(a, report["webgl2"], estimate)
        report.update(estimatedCpuSeconds=round(estimate, 3), recommended=recommended, reason=reason)
        action = "仅本地 CPU 测速" if a.probe_only else "本地 CPU 导出"
        print(f"CPU 预估 {estimate:.1f} 秒，目标 {a.cpu_budget:g} 秒 · 推荐 {recommended.upper()}"
              f" · {action} · {reason}", file=sys.stderr, flush=True)
        if not a.probe_only:
            # Reset any state from seeking so the export still starts at frame 0.
            load()

            def checked(i):
                frame = capture(i)
                if i == 0 or i == n-1 or i % a.fps == 0:
                    verify()
                return frame

            encode(checked, a, n)
        browser.close()


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("html", type=Path)
    p.add_argument("output", type=Path, nargs="?")
    p.add_argument("--seconds", required=True, type=float)
    p.add_argument("--fps", type=int, default=24)
    p.add_argument("--size", default="720x1280")
    p.add_argument("--browser", choices=["shell", "chrome", "chromium"], default="shell")
    p.add_argument("--backend", choices=["auto", "cpu"], default="auto",
                   help="Auto reports a recommendation. Both modes run on the local CPU.")
    p.add_argument("--probe-only", action="store_true", help="Measure locally without exporting")
    p.add_argument("--cpu-budget", type=float, default=300, help="CPU wall-time target in seconds")
    p.add_argument("--threads", type=int, default=2, help="FFmpeg threads per codec/filter")
    p.add_argument("--cpu-cores", type=int, default=0, help="Linux CPU affinity limit, 0 keeps inherited mask")
    p.add_argument("--report", type=Path)
    a = p.parse_args()
    try:
        width, height = map(int, a.size.split("x"))
        n = round(a.seconds * a.fps)
    except (ValueError, OverflowError):
        p.error("Use --size WIDTHxHEIGHT and a finite duration")
    if (min(width, height, a.fps, n, a.threads, a.cpu_budget) <= 0
            or width % 2 or height % 2 or not math.isfinite(a.cpu_budget)):
        p.error("Use positive fps, threads, budget, at least one frame and even dimensions")
    if a.cpu_cores < 0:
        p.error("--cpu-cores must be nonnegative")
    if a.output is None and not a.probe_only:
        p.error("Provide an output .mp4 or use --probe-only")
    a.size = f"{width}x{height}"
    if not a.html.is_file():
        p.error("Choose a local HTML file")
    src = a.html.resolve(strict=True)
    for path, suffix in ((a.output, ".mp4"), (a.report, ".json")):
        if path and (os.path.lexists(path) or path.suffix.lower() != suffix or not path.parent.is_dir()):
            p.error(f"Choose an unused {suffix} path in an existing directory")
    report = dict(frames=n, fps=a.fps, size=a.size, probeOnly=a.probe_only, backend="cpu",
                  cpuBudgetSeconds=a.cpu_budget, threads=a.threads)
    started = monotonic()
    try:
        report["cpuCores"] = limit_cpu(a.cpu_cores)
    except (OSError, ValueError) as exc:
        p.error(str(exc))
    local(a, src, report, width, height, started)
    report.update(elapsedSeconds=round(monotonic()-started, 3), status="probe" if a.probe_only else "rendered")
    data = json.dumps(report, ensure_ascii=False)
    if a.report:
        with a.report.open("x", encoding="utf8") as output:
            output.write(data+"\n")
    print(data)


if __name__ == "__main__":
    main()
