// Local WebGL diagnostics. Call mark once per submitted frame in the scene's own loop.
(function () {
  'use strict';
  function createFrameProbe(gl) {
    const canvas = gl?.canvas, doc = canvas?.ownerDocument;
    if (!doc || typeof gl.isContextLost !== 'function') {
      throw new TypeError('Pass an existing WebGL context on a page canvas');
    }
    const issues = new Set(), gaps = [];
    const onLost = () => issues.add('context-lost');
    const onVisibility = () => { if (doc.hidden) issues.add('hidden'); };
    const size = () => [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const buffer = size();
    const css = [canvas.clientWidth, canvas.clientHeight];
    let first, last, result;
    function check() {
      onVisibility();
      if (gl.isContextLost()) onLost();
      if (!gl.drawingBufferWidth || !gl.drawingBufferHeight) issues.add('empty-buffer');
      if (buffer[0] !== gl.drawingBufferWidth || buffer[1] !== gl.drawingBufferHeight) {
        issues.add('resized');
      }
    }
    check();
    canvas.addEventListener('webglcontextlost', onLost);
    doc.addEventListener('visibilitychange', onVisibility);
    function mark() {
      if (result) return;
      const now = performance.now();
      check();
      if (last === undefined) first = now;
      else gaps.push(now - last);
      last = now;
    }
    function stop() {
      if (result) return result;
      canvas.removeEventListener('webglcontextlost', onLost);
      doc.removeEventListener('visibilitychange', onVisibility);
      check();
      if (!gaps.length) issues.add('too-few-frames');
      gaps.sort((a, b) => a - b);
      const percentile = p => gaps[Math.ceil(gaps.length * p) - 1];
      result = {
        css, buffer, endBuffer: size(),
        frames: first === undefined ? 0 : gaps.length + 1,
        elapsedMs: first === undefined ? 0 : last - first,
        intervalMs: issues.size ? null : {
          p50: percentile(.5), p95: percentile(.95), max: gaps[gaps.length - 1]
        },
        issues: [...issues]
      };
      return result;
    }
    return {mark, stop};
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = createFrameProbe;
  else if (typeof window !== 'undefined') window.createFrameProbe = createFrameProbe;
})();
