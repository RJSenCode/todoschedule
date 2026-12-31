/* Premiere-style navigator: an overview strip with a draggable, resizable window */
import { h } from "./util.js";

export function createNavigator(host, { onChange, onCommit, minSpan = 3600000 }) {
  const canvas = h("canvas", { class: "tl-canvas" });
  const thumb = h("div", { class: "tl-thumb" }, h("span", { class: "tl-handle l" }), h("span", { class: "tl-handle r" }));
  const strip = h("div", { class: "tl" }, canvas, thumb);
  host.replaceChildren(strip);
  let domain = [0, 1], view = [0, 1], bars = [];

  const frac = (ms) => (ms - domain[0]) / (domain[1] - domain[0]);

  function draw() {
    const w = strip.clientWidth, hgt = strip.clientHeight;
    if (!w) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = hgt * dpr;
    const g = canvas.getContext("2d");
    g.scale(dpr, dpr);
    const max = Math.max(1, ...bars);
    g.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#6366f1";
    g.globalAlpha = 0.55;
    const bw = w / Math.max(1, bars.length);
    bars.forEach((v, i) => {
      const bh = (v / max) * (hgt - 6);
      if (bh > 0) g.fillRect(i * bw + 0.5, hgt - bh - 2, Math.max(1, bw - 1), bh);
    });
  }

  function place() {
    const a = Math.max(0, Math.min(1, frac(view[0]))), b = Math.max(0, Math.min(1, frac(view[1])));
    thumb.style.left = a * 100 + "%";
    thumb.style.width = Math.max(0.8, (b - a) * 100) + "%";
  }

  function set(next) {
    if (next.domain) domain = next.domain;
    if (next.view) view = next.view;
    if (next.bars) bars = next.bars;
    place();
    if (next.bars || next.domain) draw();
  }

  const clampView = (a, b) => {
    const span = Math.max(minSpan, b - a);
    a = Math.max(domain[0], Math.min(domain[1] - Math.min(span, domain[1] - domain[0]), a));
    return [a, Math.min(domain[1], a + span)];
  };

  strip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const w = strip.clientWidth, per = (domain[1] - domain[0]) / w;
    const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : e.target === thumb ? "m" : "jump";
    const x0 = e.clientX, v0 = view.slice();
    if (mode === "jump") {
      const rect = strip.getBoundingClientRect(), mid = domain[0] + (e.clientX - rect.left) * per, span = v0[1] - v0[0];
      view = clampView(mid - span / 2, mid + span / 2);
      place();
      onChange(view);
    }
    const base = mode === "jump" ? view.slice() : v0;
    strip.classList.add("active");
    const move = (ev) => {
      const dx = (ev.clientX - x0) * per;
      if (mode === "m" || mode === "jump") view = clampView(base[0] + dx, base[1] + dx);
      else if (mode === "l") view = [Math.max(domain[0], Math.min(v0[0] + dx, v0[1] - minSpan)), v0[1]];
      else view = [v0[0], Math.min(domain[1], Math.max(v0[1] + dx, v0[0] + minSpan))];
      place();
      onChange(view);
    };
    const up = () => {
      strip.classList.remove("active");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onCommit && onCommit(view);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });

  new ResizeObserver(draw).observe(strip);
  return { set };
}
