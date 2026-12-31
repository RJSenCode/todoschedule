/* right pane: chart top bar and Chart.js rendering */
import { $, h, api } from "./util.js";
import { S, on, setSettings, taskMatches } from "./state.js";
import { PALETTE, taskColor } from "./util.js";
import { renderGantt, ganttState, setGanttView, onGanttView } from "./gantt.js";
import { createNavigator } from "./timeline.js";

const TYPES = [
  ["bar", "Bar"], ["line", "Line"], ["area", "Area"], ["stacked", "Stacked"], ["hbar", "Horizontal"],
  ["pie", "Pie"], ["doughnut", "Doughnut"], ["radar", "Radar"], ["polar", "Polar"], ["gantt", "Gantt"],
];
const RANGES = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["year", "Year"]];
const CIRCULAR = new Set(["pie", "doughnut", "polar"]);

const DAY = 86400000;
let chart = null, token = 0, label = "";
let view = null, kind = null, lastAnchor = 0, interacting = false, navTimer = 0, pending = 0;
const canvas = $("#chart"), ganttEl = $("#gantt"), emptyEl = $("#chartEmpty"), top = $("#chartTop"), body = $(".chart-body");
const nav = createNavigator($("#chartNav"), {
  minSpan: 3600000,
  onChange: ([a, b]) => { if (isGantt()) setGanttView(a, b, false); else setView(a, b, false); },
  onCommit: () => { interacting = false; if (!isGantt()) { refresh(); } else syncNav(); },
});

const isGantt = () => cfg().chart_type === "gantt" && kind === "day";

/* calendar window for a preset range around a day */
function presetWindow(k, anchor) {
  const d = new Date(anchor);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  let a, b;
  if (k === "day") { a = day; b = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1); }
  else if (k === "week") {
    const back = (day.getDay() + 6 - (cfg().week_start === 6 ? 6 : 0)) % 7;
    a = new Date(day.getFullYear(), day.getMonth(), day.getDate() - back);
    b = new Date(a.getFullYear(), a.getMonth(), a.getDate() + 7);
  } else if (k === "month") { a = new Date(day.getFullYear(), day.getMonth(), 1); b = new Date(day.getFullYear(), day.getMonth() + 1, 1); }
  else { a = new Date(day.getFullYear(), 0, 1); b = new Date(day.getFullYear() + 1, 0, 1); }
  return [a.getTime(), b.getTime()];
}

function stepPreset(k, a, dir) {
  const d = new Date(a);
  if (k === "day") d.setDate(d.getDate() + dir);
  else if (k === "week") d.setDate(d.getDate() + 7 * dir);
  else if (k === "month") d.setMonth(d.getMonth() + dir, 1);
  else d.setFullYear(d.getFullYear() + dir, 0, 1);
  return presetWindow(k, d.getTime() + 12 * 3600000);
}

const fmtD = (ms, y) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", ...(y ? { year: "numeric" } : {}) });
function viewLabel() {
  const [a, b] = view;
  if (kind === "day") return new Date(a).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  if (kind === "month") return new Date(a).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  if (kind === "year") return String(new Date(a).getFullYear());
  if (b - a <= 2 * DAY) {
    const t = (x) => new Date(x).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    return `${fmtD(a, true)} ${t(a)} – ${new Date(a).toDateString() === new Date(b).toDateString() ? "" : fmtD(b) + " "}${t(b)}`;
  }
  return `${fmtD(a)} – ${fmtD(b - 1, true)}`;
}

function setView(a, b, refetch = true) {
  const span = Math.min(366 * 30 * DAY, Math.max(3600000, b - a));
  view = [a, a + span];
  kind = null;
  interacting = true;
  S.anchor = lastAnchor = Math.round((view[0] + view[1]) / 2);
  setLabel(viewLabel());
  nav.set({ view });
  if (refetch) schedule();
}

function schedule() {
  if (pending) return;
  pending = requestAnimationFrame(() => { pending = 0; refresh(); });
}

function syncNav() {
  if (isGantt()) {
    const g = ganttState();
    nav.set({ domain: [g.from, g.to], view: [g.a, g.b], bars: [] });
  }
}

export function initCharts() {
  kind = cfg().chart_range || "week";
  view = presetWindow(kind, S.anchor);
  renderTop();
  on("state", refresh);
  on("data", refresh);
  on("filter", refresh);
  on("settings", (e) => {
    const k = Object.keys(e.detail || {});
    if (k.some((x) => ["theme", "accent", "week_start"].includes(x))) refresh();
  });
  onGanttView((g) => { nav.set({ domain: [g.from, g.to], view: [g.a, g.b] }); });

  body.addEventListener("wheel", (e) => {
    if (isGantt()) return;
    e.preventDefault();
    const rect = body.getBoundingClientRect();
    const k = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const [a, b] = view, t = a + k * (b - a);
    const ns = (b - a) * (e.deltaY < 0 ? 1 / 1.25 : 1.25);
    setView(t - k * ns, t - k * ns + ns);
    clearTimeout(navTimer);
    navTimer = setTimeout(() => { interacting = false; refresh(); }, 250);
  }, { passive: false });

  body.addEventListener("pointerdown", (e) => {
    if (isGantt() || e.button !== 0) return;
    const x0 = e.clientX, v0 = view.slice(), w = Math.max(1, body.clientWidth);
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4) return;
      if (!moved) { moved = true; body.classList.add("panning"); }
      const dt = ((ev.clientX - x0) / w) * (v0[1] - v0[0]);
      setView(v0[0] - dt, v0[1] - dt);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      body.classList.remove("panning");
      if (moved) { interacting = false; refresh(); }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

const cfg = () => S.settings;

function renderTop() {
  const type = cfg().chart_type;
  const pills = h("select", { class: "input small", "aria-label": "Chart type", onchange: (e) => pickType(e.target.value) },
    TYPES.map(([k, l]) => h("option", { value: k, selected: type === k }, l)));
  const ranges = h("div", { class: "seg" }, RANGES.map(([k, l]) =>
    h("button", { class: kind === k ? "on" : "", onclick: () => {
      const patch = { chart_range: k };
      if (k !== "day" && type === "gantt") patch.chart_type = "bar";
      kind = k;
      view = presetWindow(k, S.anchor);
      S.anchor = view[0] + 12 * 3600000;
      lastAnchor = S.anchor;
      setSettings(patch).then(() => { renderTop(); refresh(); });
    } }, l)));
  const step = (dir) => {
    if (kind) view = stepPreset(kind, view[0], dir);
    else { const sp = view[1] - view[0]; view = [view[0] + dir * sp, view[1] + dir * sp]; }
    S.anchor = Math.round((view[0] + view[1]) / 2);
    lastAnchor = S.anchor;
    refresh();
  };
  const today = () => {
    if (kind) view = presetWindow(kind, Date.now());
    else { const sp = view[1] - view[0]; view = [Date.now() - sp / 2, Date.now() + sp / 2]; }
    S.anchor = Date.now();
    lastAnchor = S.anchor;
    refresh();
  };
  const navEl = h("div", { class: "nav" },
    h("button", { class: "icon-btn small", "aria-label": "Previous", onclick: () => step(-1) }, "‹"),
    h("span", { class: "nav-label", id: "chartLabel" }, label),
    h("button", { class: "icon-btn small", "aria-label": "Next", onclick: () => step(1) }, "›"),
    h("button", { class: "btn small", onclick: today }, "Today"));
  const sel = (key, opts) => h("select", { class: "input small", onchange: (e) => setSettings({ [key]: e.target.value }).then(refresh) },
    opts.map(([v, l]) => h("option", { value: v, selected: cfg()[key] === v }, l)));
  const extra = type === "gantt" ? null : h("div", { class: "opts" },
    sel("chart_metric", [["count", "Completions"], ["minutes", "Minutes"]]),
    CIRCULAR.has(type) ? null : sel("chart_split", [["total", "Total"], ["task", "By task"], ["group", "By group"]]));
  top.replaceChildren(h("div", { class: "row2" }, pills, ranges, navEl, extra));
}

function pickType(t) {
  if (t === "gantt") {
    const mid = Math.round((view[0] + view[1]) / 2);
    kind = "day";
    view = presetWindow("day", mid);
    S.anchor = mid;
    lastAnchor = mid;
    return setSettings({ chart_type: t, chart_range: "day" }).then(() => { renderTop(); refresh(); });
  }
  return setSettings({ chart_type: t }).then(() => { renderTop(); refresh(); });
}

function setLabel(l) {
  label = l;
  const el = $("#chartLabel");
  if (el) el.textContent = l;
}

function css(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function destroy() {
  if (chart) { chart.destroy(); chart = null; }
}

function showEmpty(msg) {
  destroy();
  canvas.hidden = true;
  ganttEl.hidden = true;
  emptyEl.hidden = false;
  emptyEl.replaceChildren(h("div", { class: "empty-art" }, "📊"), h("p", {}, msg));
}

export async function refresh() {
  if (!S.tasks) return;
  const my = ++token;
  if (S.anchor !== lastAnchor) {
    lastAnchor = S.anchor;
    if (kind) view = presetWindow(kind, S.anchor);
  }
  renderTop();
  const type = cfg().chart_type;
  try {
    if (type === "gantt" && kind === "day") {
      view = presetWindow("day", S.anchor);
      destroy();
      canvas.hidden = true;
      const r = await renderGantt(ganttEl);
      if (my !== token) return;
      setLabel(r.label);
      ganttEl.hidden = r.empty;
      if (r.empty) showEmpty("Nothing completed on this day yet. Tick a task to see it here.");
      else emptyEl.hidden = true;
      nav.set({ domain: [r.from, r.to], view: [r.a, r.b], bars: [] });
      return;
    }
    ganttEl.hidden = true;
    setLabel(viewLabel());
    const [a, b] = view;
    const q = (f, t) => api("GET", `/api/timeline?workspace=${S.ws}&from=${Math.round(f)}&to=${Math.round(t)}`);
    const span = b - a, dom = [a - 3 * span, b + 3 * span];
    const [d, ov] = await Promise.all([q(a, b), q(dom[0], dom[1])]);
    if (my !== token) return;
    const vis = (t) => { const x = S.tasks.find((y) => y.id === t.id); return x && taskMatches(x); };
    const bars = ov.labels.map((_, i) => ov.tasks.filter(vis).reduce((acc, t) => acc + t.count[i], 0));
    nav.set({ domain: dom, view: [a, b], bars });
    draw(d, type === "gantt" ? "bar" : type);
  } catch (e) {
    showEmpty("Could not load chart data: " + e.message);
  }
}

function series(d, split, metric) {
  const vis = d.tasks.filter((t) => {
    const task = S.tasks.find((x) => x.id === t.id);
    return task && taskMatches(task);
  });
  const sum = (arr) => arr.map((_, i) => arr[i]);
  if (split === "total") {
    const data = d.labels.map((_, i) => vis.reduce((a, t) => a + t[metric][i], 0));
    return [{ label: metric === "count" ? "Completions" : "Minutes", data, color: css("--accent") || PALETTE[0] }];
  }
  if (split === "group") {
    const out = [];
    const mk = (name, color, ts) => out.push({ label: name, color, data: d.labels.map((_, i) => ts.reduce((a, t) => a + t[metric][i], 0)) });
    d.groups.forEach((g, gi) => { const ts = vis.filter((t) => t.group_id === g.id); if (ts.length) mk(g.name, g.color || PALETTE[gi % PALETTE.length], ts); });
    const loose = vis.filter((t) => !t.group_id);
    if (loose.length) mk("Ungrouped", "#94a3b8", loose);
    return out;
  }
  return vis.map((t) => ({ label: t.title || "(untitled)", color: taskColor(t.id), data: sum(t[metric]) }));
}

function draw(d, type) {
  const metric = cfg().chart_metric;
  const circular = CIRCULAR.has(type);
  const sets = series(d, circular ? "task" : cfg().chart_split, metric);
  const total = sets.reduce((a, s) => a + s.data.reduce((x, y) => x + y, 0), 0);
  if (!sets.length || !total) return showEmpty("No completed tasks in this period yet.");
  emptyEl.hidden = true;
  canvas.hidden = false;
  destroy();

  const text = css("--text-dim"), grid = css("--border");
  Chart.defaults.color = text;
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const anim = cfg().animations !== false && !interacting ? { duration: 600, easing: "easeOutQuart" } : false;
  let config;

  if (circular) {
    const live = sets.filter((s) => s.data.some((v) => v > 0));
    const data = { labels: live.map((s) => s.label),
      datasets: [{ data: live.map((s) => s.data.reduce((a, b) => a + b, 0)), backgroundColor: live.map((s) => s.color), borderColor: css("--surface"), borderWidth: 3 }] };
    config = { type: type === "polar" ? "polarArea" : type, data };
  } else {
    const line = type === "line" || type === "area";
    const radar = type === "radar";
    const datasets = sets.map((s) => ({
      label: s.label, data: s.data, borderColor: s.color, borderWidth: line || radar ? 2.5 : 0,
      backgroundColor: line && type === "line" ? s.color : radar || type === "area" ? s.color + "55" : s.color,
      fill: type === "area" || radar, tension: 0.35, pointRadius: line || radar ? 3 : 0, pointHoverRadius: 6,
      borderRadius: line || radar ? 0 : 8, borderSkipped: false, maxBarThickness: 38,
    }));
    config = { type: radar ? "radar" : line ? "line" : "bar", data: { labels: d.labels, datasets } };
    config.options = { indexAxis: type === "hbar" ? "y" : "x" };
    if (!radar) {
      const stack = type === "stacked";
      const val = { beginAtZero: true, stacked: stack, grid: { color: grid }, ticks: { precision: 0 }, border: { display: false } };
      const cat = { stacked: stack, grid: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 8 }, border: { display: false } };
      config.options.scales = type === "hbar" ? { x: val, y: cat } : { x: cat, y: val };
    } else {
      config.options.scales = { r: { beginAtZero: true, grid: { color: grid }, angleLines: { color: grid }, ticks: { backdropColor: "transparent", precision: 0 } } };
    }
  }
  config.options = {
    ...config.options, responsive: true, maintainAspectRatio: false, animation: anim,
    interaction: { mode: circular ? "nearest" : "index", intersect: false },
    plugins: {
      legend: { position: "bottom", labels: { usePointStyle: true, boxWidth: 8, padding: 14 } },
      tooltip: { backgroundColor: css("--surface-2"), titleColor: css("--text"), bodyColor: css("--text"), borderColor: grid, borderWidth: 1, cornerRadius: 10, padding: 10,
        callbacks: { label: (c) => ` ${c.dataset.label || c.label}: ${c.parsed.y ?? c.parsed.x ?? c.parsed.r ?? c.parsed}${metric === "minutes" ? " min" : ""}` } },
    },
  };
  chart = new Chart(canvas, config);
}
