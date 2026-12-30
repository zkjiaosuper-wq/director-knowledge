"""Check A-B-A pixel repeatability on a trusted local renderFrame page, offline."""
# Based on the webgl-preview-audit method. Uses the browser-shot frame interface.
import argparse
from fractions import Fraction
import hashlib
import json
import os
from pathlib import Path

from playwright.sync_api import sync_playwright


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("html", type=Path)
    p.add_argument("--fps", required=True)
    p.add_argument("--frames", nargs=2, required=True, type=int, metavar=("A", "B"))
    p.add_argument("--size", default="720x1280")
    args = p.parse_args()
    if not args.html.is_file():
        p.error("expected a local HTML file")
    try:
        fps = Fraction(args.fps)
        width, height = map(int, args.size.split("x"))
    except (ValueError, ZeroDivisionError):
        p.error("use --fps 24 or 24000/1001 and --size 720x1280")
    a, b = args.frames
    if min(fps, width, height) <= 0 or a == b or min(a, b) < 0:
        p.error("expected positive dimensions and fps, two different nonnegative frames")
    cache = Path(__file__).resolve().parent.parent.parent.parent / "var/browsers"
    if cache.is_dir():
        os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", str(cache))
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True)
        page = browser.new_page(offline=True, viewport=dict(width=width, height=height))
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        page.goto(args.html.resolve().as_uri(), wait_until="load")
        page.evaluate("""() => Promise.race([
           (async () => { await window.ready; await document.fonts.ready; })(),
           new Promise((_, reject) => setTimeout(() => reject(Error('Page not ready')), 30000))
        ])""")
        if not page.evaluate("typeof window.renderFrame === 'function'"):
            p.error(f"Define window.renderFrame(t, frame) in the HTML. {errors}")

        def sample(i):
            page.evaluate("""([t,i]) => Promise.race([
               (async () => {
                 await window.renderFrame(t,i);
                 await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
               })(),
               new Promise((_, reject) => setTimeout(() => reject(Error('Frame timeout')), 15000))
            ])""", [float(i / fps), i])
            return hashlib.sha256(page.screenshot(type="png", animations="disabled")).hexdigest()

        first, second, repeat = (sample(i) for i in (a, b, a))
        browser.close()
    checks = dict(repeated=first == repeat, different=first != second, clean=not errors)
    print(json.dumps(dict(checks=checks, sequence=[a, b, a], errors=errors,
                          pngSHA256=[first, second, repeat]), indent=2))
    return 0 if all(checks.values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
