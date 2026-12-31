/* shared application state and a tiny event bus */
import { api, ctx } from "./util.js";

export const S = {
  ws: Number(localStorage.getItem("ts.ws")) || 0,
  workspaces: [],
  tasks: [],
  groups: [],
  pins: [],
  settings: {},
  location: {},
  version: "",
  loadedDay: "",
  date: 0,
  filter: { pin: "all", repeat: "", search: "" },
  anchor: Date.now(),
};

const bus = new EventTarget();
export const on = (name, fn) => bus.addEventListener(name, fn);
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

export async function loadState({ quiet = false } = {}) {
  const d = await api("GET", `/api/state?workspace=${S.ws}`);
  const wsChanged = d.workspace !== S.ws;
  Object.assign(S, {
    ws: d.workspace, workspaces: d.workspaces, tasks: d.tasks, groups: d.groups, pins: d.pins,
    settings: d.settings, location: d.location, version: d.version, loadedDay: new Date().toDateString(),
  });
  localStorage.setItem("ts.ws", S.ws);
  if (S.filter.pin !== "all" && !S.pins.some((p) => p.id === S.filter.pin)) S.filter.pin = "all";
  if (!quiet) emit("state", { wsChanged });
  else emit("data");
}

export function setSettings(patch) {
  Object.assign(S.settings, patch);
  emit("settings", patch);
  return api("PUT", "/api/settings", patch);
}

/* ---------- filtering ---------- */
export function pinMatches(pin, task) {
  switch (pin.kind) {
    case "tag": return task.tags.some((t) => t.toLowerCase() === pin.value.toLowerCase());
    case "repeat": return task.repeat === pin.value;
    case "task": return String(task.id) === pin.value;
    case "group": return String(task.group_id) === pin.value;
  }
  return true;
}

export function setDate(ms) {
  S.date = ms;
  ctx.date = ms;
  S.anchor = ms || Date.now();
  emit("filter");
  return loadState();
}

/* matches the pin / search filters (ignores the selected date) */
export function taskMatches(t) {
  const f = S.filter;
  if (f.pin !== "all") {
    const pin = S.pins.find((p) => p.id === f.pin);
    if (pin && !pinMatches(pin, t)) return false;
  }
  if (f.repeat && t.repeat !== f.repeat) return false;
  if (f.search) {
    const q = f.search.toLowerCase();
    if (!(`${t.title} ${t.tags.join(" ")} ${t.notes}`.toLowerCase().includes(q))) return false;
  }
  return true;
}

export const taskVisible = (t) => t.visible !== false && taskMatches(t);
export const filtersActive = () => S.filter.pin !== "all" || !!S.filter.repeat || !!S.filter.search;
export const visibleTasks = () => S.tasks.filter(taskVisible);

/* top-level items (loose tasks and groups) in order, each group followed by its tasks */
export function layoutOrder() {
  const gids = new Set(S.groups.map((g) => g.id));
  const top = [
    ...S.tasks.filter((t) => !gids.has(t.group_id)).map((t) => ({ type: "task", id: t.id, pos: t.position })),
    ...S.groups.map((g) => ({ type: "group", id: g.id, pos: g.position })),
  ].sort((a, b) => a.pos - b.pos || (a.type === "group" ? -1 : 1));
  const out = [];
  for (const e of top) {
    out.push(e);
    if (e.type === "group") S.tasks.filter((t) => t.group_id === e.id).sort((a, b) => a.position - b.position)
      .forEach((t) => out.push({ type: "task", id: t.id, pos: t.position }));
  }
  return out;
}

export function allTags() {
  const seen = new Map();
  for (const t of S.tasks) for (const tag of t.tags) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function replaceTask(t) {
  const i = S.tasks.findIndex((x) => x.id === t.id);
  if (i >= 0) S.tasks[i] = t;
  else S.tasks.push(t);
}
