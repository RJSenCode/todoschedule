/* day view: Gantt chart of completed activities */
import { h, api, toast, fmtTime, taskColor, dayStart } from "./util.js";
import { S, loadState, taskMatches } from "./state.js";
import { showMenu, modal } from "./menu.js";

const HOUR = 3600000;
const MIN_LEN = 15 * 60000;

new ResizeObserver(() => applyView()).observe(document.querySelector("#gantt"));

export const dayLabel = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const LABEL_W = 130;
const MIN_VIEW = HOUR;
let gv = null, gDay = 0, gEl = null, gSpan = 0, gFrom = 0;
const listeners = [];
export const onGanttView = (fn) => listeners.push(fn);
export const ganttState = () => ({ from: gFrom, to: gFrom + gSpan, a: gv ? gv[0] : gFrom, b: gv ? gv[1] : gFrom + gSpan });

export function setGanttView(a, b, notify = true) {
  const lo = gFrom, hi = gFrom + gSpan;
  const span = Math.max(MIN_VIEW, Math.min(hi - lo, b - a));
  a = Math.max(lo, Math.min(hi - span, a));
  gv = [a, a + span];
  applyView();
  if (notify) listeners.forEach((fn) => fn(ganttState()));
}

function applyView() {
  const inner = gEl && gEl.querySelector(".g-inner");
  if (!inner || !gv) return;
  const avail = Math.max(200, gEl.clientWidth - LABEL_W);
  const w = (avail * gSpan) / (gv[1] - gv[0]);
  inner.style.width = LABEL_W + w + "px";
  gEl.scrollLeft = ((gv[0] - gFrom) / gSpan) * w;
}

export async function renderGantt(el) {
  const from = dayStart(S.anchor);
  const d = new Date(from);
  const to = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  const list = await api("GET", `/api/completions?workspace=${S.ws}&from=${from}&to=${to}`);
  const byTask = new Map();
  for (const c of list) {
    const t = S.tasks.find((x) => x.id === c.task_id);
    if (!t || !taskMatches(t)) continue;
    if (!byTask.has(t.id)) byTask.set(t.id, { task: t, items: [] });
    byTask.get(t.id).items.push(c);
  }
  const rows = [...byTask.values()].sort((a, b) => a.items[0].start - b.items[0].start);
  el.replaceChildren();
  const span = to - from;
  gEl = el; gFrom = from; gSpan = span;
  if (gDay !== from || !gv) {
    gDay = from;
    const first = rows.length ? Math.min(...rows.map((r) => r.items[0].start)) : from + 8 * HOUR;
    const a = Math.max(from, Math.min(to - 12 * HOUR, first - 2 * HOUR));
    gv = [a, a + 12 * HOUR];
  }
  if (!rows.length) return { empty: true, label: dayLabel(from), ...ganttState() };

  const head = h("div", { class: "g-row g-head" }, h("div", { class: "g-label" }, "Task"),
    h("div", { class: "g-track" }, Array.from({ length: 24 }, (_, i) => h("span", { class: "g-hour", style: { left: `${(i / 24) * 100}%` } }, i))));
  const body = rows.map(({ task, items }) => {
    const track = h("div", { class: "g-track" });
    items.forEach((c) => track.append(bar(c, task, from, to, span, track)));
    return h("div", { class: "g-row" },
      h("div", { class: "g-label", title: task.title }, h("i", { style: { background: taskColor(task.id) } }), task.title || "(untitled)"), track);
  });
  const g = h("div", { class: "g-inner", style: { minWidth: "0" } }, head, body);
  if (Date.now() >= from && Date.now() < to) {
    g.append(h("div", { class: "g-now", style: { "--pf": (Date.now() - from) / span }, title: "Now" }));
  }
  el.onwheel = (e) => {
    if (!e.ctrlKey || !gv) return;
    e.preventDefault();
    const inner = el.querySelector(".g-inner");
    const x = e.clientX - el.getBoundingClientRect().left;
    const t = from + ((el.scrollLeft + x - LABEL_W) / Math.max(1, inner.offsetWidth - LABEL_W)) * span;
    const f = e.deltaY < 0 ? 1 / 1.2 : 1.2;
    const [a0, b0] = gv, ns = Math.max(MIN_VIEW, Math.min(span, (b0 - a0) * f));
    const k = (t - a0) / (b0 - a0);
    setGanttView(t - k * ns, t - k * ns + ns);
  };
  el.onpointerdown = (e) => {
    if (e.button !== 0 || e.target.closest(".g-bar, .g-label")) return;
    e.preventDefault();
    const x0 = e.clientX, v0 = gv.slice(), per = (v0[1] - v0[0]) / Math.max(1, el.clientWidth - LABEL_W);
    el.classList.add("panning");
    const move = (ev) => setGanttView(v0[0] - (ev.clientX - x0) * per, v0[1] - (ev.clientX - x0) * per);
    const up = () => { el.classList.remove("panning"); window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  el.append(g, h("p", { class: "g-hint" }, "Ctrl + scroll to zoom · drag the background to pan · drag bars to move (snaps to hours) · drag the edges to resize · double-click for exact times · hold Alt for free movement"));
  requestAnimationFrame(applyView);
  return { empty: false, label: dayLabel(from), ...ganttState() };
}

function bar(c, task, from, to, span, track) {
  const el = h("div", { class: "g-bar", style: { background: taskColor(task.id) }, dataset: { id: c.id } },
    h("span", { class: "g-handle l" }), h("span", { class: "g-text" }, label(c)), h("span", { class: "g-handle r" }));
  place(el, c.start, c.end, from, span);
  el.addEventListener("dblclick", () => editTimes(c, task, from, to));
  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [
      { label: "Edit times…", action: () => editTimes(c, task, from, to) },
      { label: "Remove this entry", danger: true, action: () => remove(c) },
    ]);
  });
  el.addEventListener("pointerdown", (e) => drag(e, el, c, from, to, span, track));
  return el;
}

const label = (c) => `${fmtTime(c.start)}–${fmtTime(c.end)} · ${Math.round((c.end - c.start) / 60000)}m`;

function place(el, start, end, from, span) {
  el.style.left = `${((start - from) / span) * 100}%`;
  el.style.width = `${((end - start) / span) * 100}%`;
  el.querySelector(".g-text").textContent = label({ start, end });
}

function drag(e, el, c, from, to, span, track) {
  if (e.button !== 0) return;
  e.preventDefault();
  const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : "m";
  const px = track.getBoundingClientRect().width / span;
  const x0 = e.clientX;
  const snap = (ms, alt) => (alt ? Math.round(ms / 60000) * 60000 : from + Math.round((ms - from) / HOUR) * HOUR);
  let start = c.start, end = c.end, moved = false;
  el.setPointerCapture(e.pointerId);
  el.classList.add("grabbing");
  const move = (ev) => {
    const dx = (ev.clientX - x0) / px;
    if (!moved && Math.abs(ev.clientX - x0) < 3) return;
    moved = true;
    const dur = c.end - c.start;
    if (mode === "m") {
      start = Math.max(from, Math.min(to - dur, snap(c.start + dx, ev.altKey)));
      end = start + dur;
    } else if (mode === "l") {
      start = Math.max(from, Math.min(snap(c.start + dx, ev.altKey), c.end - MIN_LEN));
      end = c.end;
    } else {
      end = Math.min(to, Math.max(snap(c.end + dx, ev.altKey), c.start + MIN_LEN));
      start = c.start;
    }
    place(el, start, end, from, span);
  };
  const up = async () => {
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerup", up);
    el.removeEventListener("pointercancel", up);
    el.classList.remove("grabbing");
    if (!moved || (start === c.start && end === c.end)) return;
    try {
      await api("PATCH", `/api/completions/${c.id}`, { start, end });
      await loadState({ quiet: true });
    } catch { place(el, c.start, c.end, from, span); }
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerup", up);
  el.addEventListener("pointercancel", up);
}

async function remove(c) {
  await api("DELETE", `/api/completions/${c.id}`);
  await loadState({ quiet: true });
}

async function editTimes(c, task, from, to) {
  const hhmm = (ms) => fmtTime(ms);
  const s = h("input", { class: "input block", type: "time", value: hhmm(c.start) });
  const e = h("input", { class: "input block", type: "time", value: c.end >= to ? "00:00" : hhmm(c.end) });
  const at = (v, isEnd) => {
    const [hh, mm] = v.split(":").map(Number);
    const d = new Date(from);
    d.setHours(hh, mm, 0, 0);
    return isEnd && d.getTime() <= from ? to : d.getTime();
  };
  const r = await modal({
    title: `Times – ${task.title}`,
    content: h("div", { class: "form" }, h("label", {}, "Started"), s, h("label", {}, "Finished"), e,
      h("p", { class: "muted small" }, "Finished at 00:00 means the end of this day.")),
    buttons: [
      { label: "Remove entry", kind: "danger", value: "delete" },
      { label: "Cancel", value: null },
      { label: "Save", kind: "primary", onclick: () => {
        const start = at(s.value, false), end = at(e.value, true);
        if (!s.value || !e.value || end <= start) { toast("Finish must be after start", "error"); return false; }
        return { start, end };
      } },
    ],
  });
  if (r === "delete") return remove(c);
  if (!r) return;
  await api("PATCH", `/api/completions/${c.id}`, r);
  await loadState({ quiet: true });
}
