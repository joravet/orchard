/**
 * Apple's analytics (xp.apple.com) retry over and over when they can't get
 * through, flooding the console. This answers them locally in the page: no
 * network, no retries. Playback reporting (plays counted for Replay/artists)
 * is a different service and is not touched. Runs from the preload (before
 * Apple's scripts) and again at dom-ready as a fallback.
 */
export const METRICS_STUB = `(() => {
  if (window.__orchardMetricsStub) return;
  window.__orchardMetricsStub = true;
  const isXp = (u) => { try { return new URL(String(u), location.href).hostname === "xp.apple.com"; } catch { return false; } };
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { this.__xp = isXp(u); return XO.call(this, m, u, ...rest); };
  XMLHttpRequest.prototype.send = function (body) {
    if (!this.__xp) return XS.call(this, body);
    const x = this;
    const def = (k, v) => { try { Object.defineProperty(x, k, { configurable: true, get: () => v }); } catch {} };
    def("readyState", 4); def("status", 200); def("statusText", "OK"); def("responseText", "{}"); def("response", "{}");
    setTimeout(() => {
      // dispatchEvent also runs onreadystatechange / onload / onloadend.
      for (const t of ["readystatechange", "load", "loadend"]) { try { x.dispatchEvent(new ProgressEvent(t)); } catch {} }
    }, 0);
  };
  const F = window.fetch;
  window.fetch = function (input, init) {
    const u = typeof input === "string" ? input : input && input.url;
    if (isXp(u)) return Promise.resolve(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    return F.call(this, input, init);
  };
  if (navigator.sendBeacon) {
    const B = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (u, d) => (isXp(u) ? true : B(u, d));
  }
})(); void 0;`;
