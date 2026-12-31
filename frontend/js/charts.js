/* right pane: chart top bar and Chart.js rendering */
import { $, h, api } from "./util.js";
import { S, on, setSettings, taskMatches } from "./state.js";
import { PALETTE, taskColor } from "./util.js";
import { renderGantt } from "./gantt.js";

const TYPES = [
  ["bar", "Bar"], ["line", "Line"], ["area", "Area"], ["stacked", "Stacked"], ["hbar", "Horizontal"],
  ["pie", "Pie"], ["doughnut", "Doughnut"], ["radar", "Radar"], ["polar", "Polar"], ["gantt", "Gantt"],
];
const RANGES = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["year", "Year"]];
const CIRCULAR = new Set(["pie", "doughnut", "polar"]);

let chart = null, token = 0, label = "";
const canvas = $("#chart"), ganttEl = $("#gantt"), emptyEl = $("#chartEmpty"), top = $("#chartTop");

export function initCharts() {
  renderTop();
  on("state", refresh);
  on("data", refresh);
  on("filter", refresh);
  on("settings", (e) => {
    const k = Object.keys(e.detail || {});
    if (k.some((x) => ["theme", "accent", "week_start"].includes(x))) refresh();
  });
}

const cfg = () => S.settings;

function renderTop() {
  const type = cfg().chart_type, range = cfg().chart_range;
  const pills = h("select", { class: "input small", "aria-label": "Chart type", onchange: (e) => setSettings({ chart_type: e.target.value }).then(() => { renderTop(); refresh(); }) },
    TYPES.map(([k, l]) => h("option", { value: k, selected: type === k, disabled: k === "gantt" && range !== "day" }, k === "gantt" && range !== "day" ? "Gantt (Day range only)" : l)));
  const ranges = h("div", { class: "seg" }, RANGES.map(([k, l]) =>
    h("button", { class: range === k ? "on" : "", onclick: () => {
      const patch = { chart_range: k };
      if (k !== "day" && type === "gantt") patch.chart_type = "bar";
      setSettings(patch).then(() => { renderTop(); refresh(); });
    } }, l)));
  const step = (dir) => {
    const d = new Date(S.anchor);
    if (range === "day") d.setDate(d.getDate() + dir);
    else if (range === "week") d.setDate(d.getDate() + 7 * dir);
    else if (range === "month") d.setMonth(d.getMonth() + dir, 1);
    else d.setFullYear(d.getFullYear() + dir, 0, 1);
    S.anchor = d.getTime();
    refresh();
  };
  const nav = h("div", { class: "nav" },
    h("button", { class: "icon-btn small", "aria-label": "Previous", onclick: () => step(-1) }, "‹"),
    h("span", { class: "nav-label", id: "chartLabel" }, label),
    h("button", { class: "icon-btn small", "aria-label": "Next", onclick: () => step(1) }, "›"),
    h("button", { class: "btn small", onclick: () => { S.anchor = Date.now(); refresh(); } }, "Today"));
  const sel = (key, opts) => h("select", { class: "input small", onchange: (e) => setSettings({ [key]: e.target.value }).then(refresh) },
    opts.map(([v, l]) => h("option", { value: v, selected: cfg()[key] === v }, l)));
  const extra = type === "gantt" ? null : h("div", { class: "opts" },
    sel("chart_metric", [["count", "Completions"], ["minutes", "Minutes"]]),
    CIRCULAR.has(type) ? null : sel("chart_split", [["total", "Total"], ["task", "By task"], ["group", "By group"]]));
  top.replaceChildren(h("div", { class: "row2" }, pills, ranges, nav, extra));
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
  renderTop();
  const { chart_type: type, chart_range: range } = cfg();
  try {
    if (type === "gantt" && range === "day") {
      destroy();
      canvas.hidden = true;
      const r = await renderGantt(ganttEl);
      if (my !== token) return;
      setLabel(r.label);
      ganttEl.hidden = r.empty;
      if (r.empty) showEmpty("Nothing completed on this day yet. Tick a task to see it here.");
      else emptyEl.hidden = true;
      return;
    }
    ganttEl.hidden = true;
    const d = await api("GET", `/api/stats?workspace=${S.ws}&range=${range}&anchor=${S.anchor}`);
    if (my !== token) return;
    setLabel(d.label);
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
  const anim = cfg().animations !== false ? { duration: 600, easing: "easeOutQuart" } : false;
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
