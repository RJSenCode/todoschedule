/* shared application state and a tiny event bus */
import { api } from "./util.js";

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

export function taskVisible(t) {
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

export const filtersActive = () => S.filter.pin !== "all" || !!S.filter.repeat || !!S.filter.search;
export const visibleTasks = () => S.tasks.filter(taskVisible);

/* tasks in on-screen order: ungrouped first, then each group in order */
export function orderedTasks() {
  const out = S.tasks.filter((t) => !t.group_id || !S.groups.some((g) => g.id === t.group_id));
  for (const g of S.groups) out.push(...S.tasks.filter((t) => t.group_id === g.id));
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
