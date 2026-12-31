/* the spreadsheet-like task table */
import { $, $$, h, icon, api, toast, fmtDate, relative, PALETTE, animateFrom, toLocalInput, dayStart } from "./util.js";
import { S, on, emit, loadState, taskVisible, filtersActive, replaceTask, layoutOrder, setDate } from "./state.js";
import { showMenu, modal, promptText, confirmBox } from "./menu.js";
import { quickPin } from "./pins.js";

const COLS = [
  { key: "done", name: "Done", w: 64 },
  { key: "title", name: "Task", w: 280 },
  { key: "repeat", name: "Repeat", w: 110 },
  { key: "duration_min", name: "Time", w: 90 },
  { key: "created_at", name: "Started", w: 120 },
  { key: "tags", name: "Tags", w: 190 },
  { key: "last_done", name: "Last done", w: 120 },
  { key: "notes", name: "Notes", w: 260 },
];
const EDITABLE = new Set(["title", "repeat", "duration_min", "created_at", "tags", "notes"]);
const REPEATS = [["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"], ["yearly", "Yearly"], ["once", "Once"]];
const RESET_TEXT = { daily: "every day", weekly: "every week", monthly: "every month", yearly: "every year", once: "never" };

const sheet = $("#sheet");
const MIN_COL = 48;
let widths = Object.fromEntries(COLS.map((c) => [c.key, c.w]));
try { Object.assign(widths, JSON.parse(localStorage.getItem("ts.cols") || "{}")); } catch {}

function applyGrid() {
  const cols = COLS.map((c, i) => (i === COLS.length - 1 ? `minmax(${widths[c.key]}px, 1fr)` : `${widths[c.key]}px`));
  sheet.style.setProperty("--grid", `52px ${cols.join(" ")}`);
  sheet.style.setProperty("--rowmin", `${52 + COLS.reduce((a, c) => a + widths[c.key], 0)}px`);
}
applyGrid();

let selected = null;
let editing = false;
let popId = null;
let enterId = null;
let pendingEdit = null;
let openNote = null;

const taskById = (id) => S.tasks.find((t) => t.id === Number(id));
const groupById = (id) => S.groups.find((g) => g.id === Number(id));
const fmtDur = (m) => (!m ? "" : m < 60 ? `${m} min` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

export function initTable() {
  on("state", () => render());
  on("data", () => render());
  on("filter", () => render({ animate: true }));
  $("#addTaskBtn").append(icon("plus"), "Add task");
  $("#addGroupBtn").append(icon("folder"), "Add group");
  $("#addTaskBtn").onclick = () => createTask({});
  $("#addGroupBtn").onclick = () => createGroup();
  $("#search").addEventListener("input", (e) => { S.filter.search = e.target.value.trim(); emit("filter"); });
  $("#repeatFilter").addEventListener("change", (e) => { S.filter.repeat = e.target.value; emit("filter"); });
  sheet.addEventListener("click", onClick);
  sheet.addEventListener("dblclick", onDblClick);
  sheet.addEventListener("dblclick", (e) => { const r = e.target.closest(".resizer"); if (r) autoFit(r.dataset.col); });
  sheet.addEventListener("contextmenu", onContext);
  sheet.addEventListener("pointerdown", onPointerDown);
  sheet.addEventListener("keydown", onKey);
  initDateBar();
}

/* ---------- date bar ---------- */
const ymd = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function initDateBar() {
  const input = $("#dateInput");
  const go = (ms) => {
    const d = new Date(ms);
    const noon = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12).getTime();
    setDate(ymd(noon) === ymd(Date.now()) ? 0 : noon);
  };
  const shift = (n) => { const d = new Date(S.date || Date.now()); d.setDate(d.getDate() + n); go(d.getTime()); };
  $("#datePrev").append("‹");
  $("#dateNext").append("›");
  $("#datePrev").onclick = () => shift(-1);
  $("#dateNext").onclick = () => shift(1);
  $("#dateToday").onclick = () => go(Date.now());
  input.addEventListener("change", () => { if (input.value) { const [y, m, d] = input.value.split("-").map(Number); go(new Date(y, m - 1, d).getTime()); } });
  const sync = () => {
    input.value = ymd(S.date || Date.now());
    $(".datebar").classList.toggle("away", !!S.date);
  };
  on("state", sync);
  on("data", sync);
}

/* ---------- column resizing ---------- */
function saveWidths() {
  try { localStorage.setItem("ts.cols", JSON.stringify(widths)); } catch {}
}

function autoFit(key) {
  const probe = h("div", { class: "probe" });
  document.body.append(probe);
  const measure = (nodes) => {
    probe.replaceChildren(...nodes.map((n) => n.cloneNode(true)));
    return probe.offsetWidth;
  };
  let best = measure([h("b", {}, COLS.find((c) => c.key === key).name)]);
  $$(`.row.task .cell[data-col="${key}"]`, sheet).forEach((c) => {
    best = Math.max(best, measure([...c.childNodes].filter((n) => !(n.classList && n.classList.contains("cell-input")))));
  });
  probe.remove();
  widths[key] = Math.max(MIN_COL, Math.min(700, Math.ceil(best) + 24));
  applyGrid();
  saveWidths();
}

function onResizeStart(e) {
  const handle = e.target.closest(".resizer");
  if (!handle || e.button !== 0) return false;
  e.preventDefault();
  e.stopPropagation();
  const key = handle.dataset.col;
  const x0 = e.clientX, w0 = widths[key];
  sheet.classList.add("resizing-col");
  const move = (ev) => { widths[key] = Math.max(MIN_COL, Math.min(900, w0 + ev.clientX - x0)); applyGrid(); };
  const up = () => {
    sheet.classList.remove("resizing-col");
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    saveWidths();
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  return true;
}

/* ---------- rendering ---------- */
function captureTops() {
  const m = new Map();
  $$(".row[data-key]", sheet).forEach((r) => m.set(r.dataset.key, r.getBoundingClientRect().top));
  return m;
}

function render({ animate = false } = {}) {
  if (editing) editing = false;
  const old = animate ? captureTops() : null;
  const top = sheet.scrollTop, left = sheet.scrollLeft;
  sheet.replaceChildren(...buildRows());
  sheet.scrollTop = top;
  sheet.scrollLeft = left;
  if (old && old.size) {
    $$(".row[data-key]", sheet).forEach((r) => {
      if (old.has(r.dataset.key)) animateFrom(r, old.get(r.dataset.key), 260);
      else r.classList.add("enter");
    });
  }
  if (enterId) {
    $(`.row[data-key="t${enterId}"]`, sheet)?.classList.add("enter");
    enterId = null;
  }
  if (popId) {
    $(`.row[data-key="t${popId}"] .check`, sheet)?.classList.add("pop");
    popId = null;
  }
  applySelection();
  if (pendingEdit) {
    const id = pendingEdit;
    pendingEdit = null;
    setTimeout(() => startEdit(id, "title"), 30);
  }
}

function buildRows() {
  const rows = [buildHead()];
  let n = 0;
  for (const e of layoutOrder()) {
    if (e.type === "task") {
      const t = taskById(e.id);
      if (t.group_id && groupById(t.group_id)) continue;
      if (taskVisible(t)) rows.push(buildTaskRow(t, ++n, null));
      continue;
    }
    const g = groupById(e.id);
    const all = S.tasks.filter((t) => t.group_id === g.id);
    const vis = all.filter(taskVisible);
    if (filtersActive() && !vis.length) continue;
    rows.push(buildGroupRow(g, all.filter((t) => t.visible !== false)));
    vis.forEach((t) => rows.push(buildTaskRow(t, ++n, g)));
    rows.push(h("div", { class: "row gend" + (g.collapsed ? " collapsed" : ""), dataset: { key: "e" + g.id, gid: g.id }, style: { "--gc": g.color } },
      h("div", { class: "cell rownum" }), h("div", { class: "cell gend-cell" })));
  }
  rows.push(h("div", { class: "row addrow", dataset: { action: "add" } },
    h("div", { class: "cell rownum" }, icon("plus")), h("div", { class: "cell addtext" }, "Add a task…")));
  return rows;
}

function buildHead() {
  return h("div", { class: "row head" }, h("div", { class: "cell corner" }),
    COLS.map((c) => h("div", { class: "cell hcell", title: c.name }, h("b", {}, c.name), h("span", { class: "resizer", dataset: { col: c.key }, title: "Drag to resize, double-click to fit" }))));
}

function buildGroupRow(g, tasks) {
  const done = tasks.filter((t) => t.done).length;
  const pct = tasks.length ? Math.round((done / tasks.length) * 100) : 0;
  return h("div", { class: "row group" + (g.collapsed ? " is-collapsed" : ""), dataset: { key: "g" + g.id, id: g.id }, style: { "--gc": g.color } },
    h("div", { class: "cell rownum" }, h("button", { class: "caret", "aria-label": "Collapse group" }, icon("chevron"))),
    h("div", { class: "cell group-cell" },
      h("span", { class: "gdot" }), h("b", { class: "gname" }, g.name),
      h("span", { class: "badge" }, `${done}/${tasks.length}`),
      h("span", { class: "gbar" }, h("i", { style: { width: pct + "%" } }))));
}

function buildTaskRow(t, n, g) {
  return h("div", {
    class: "row task" + (t.done ? " done" : "") + (g && g.collapsed ? " collapsed" : ""),
    dataset: { key: "t" + t.id, id: t.id }, style: { "--gc": g ? g.color : "transparent" },
  }, h("div", { class: "cell rownum", title: filtersActive() ? "Clear filters to reorder" : "Drag to reorder" },
    h("span", { class: "num" }, n), h("span", { class: "grip" }, "⋮⋮")),
  COLS.map((c) => h("div", { class: `cell c-${c.key}` + (c.key === "notes" && openNote === t.id ? " open" : ""), dataset: { col: c.key } }, cellContent(t, c.key))));
}

function cellContent(t, key) {
  switch (key) {
    case "done":
      return h("button", { class: "check" + (t.done ? " on" : ""), "aria-pressed": String(t.done), "aria-label": "Toggle done",
        title: t.done ? "Done – resets " + RESET_TEXT[t.repeat] : "Mark done (resets " + RESET_TEXT[t.repeat] + ")" }, icon("check"));
    case "title": return h("span", { class: "text" }, t.title);
    case "repeat": return h("span", { class: `chip rep-${t.repeat}` }, REPEATS.find((r) => r[0] === t.repeat)[1]);
    case "duration_min": return h("span", { class: "text muted" }, fmtDur(t.duration_min));
    case "created_at": return h("span", { class: "text muted" }, fmtDate(t.created_at));
    case "tags": return t.tags.map((tag) => h("span", { class: "tag", dataset: { tag } }, tag));
    case "last_done": return h("span", { class: "text muted", title: t.last_done ? new Date(t.last_done).toLocaleString() : "" }, t.last_done ? relative(t.last_done) : "—");
    case "notes": return h("span", { class: "text muted" }, t.notes);
  }
}

/* ---------- selection and keyboard ---------- */
function select(id, col) {
  selected = { id: Number(id), col };
  applySelection();
}

function applySelection() {
  $$(".cell.sel", sheet).forEach((c) => c.classList.remove("sel"));
  $$(".row.selrow", sheet).forEach((c) => c.classList.remove("selrow"));
  if (!selected) return;
  const row = $(`.row[data-key="t${selected.id}"]`, sheet);
  if (!row) return;
  row.classList.add("selrow");
  $(`.cell[data-col="${selected.col}"]`, row)?.classList.add("sel");
}

function onKey(e) {
  if (editing || !selected || e.target.closest("input,select,textarea")) return;
  const rows = $$(".row.task:not(.collapsed)", sheet);
  const ri = rows.findIndex((r) => Number(r.dataset.id) === selected.id);
  const ci = COLS.findIndex((c) => c.key === selected.col);
  const go = (r, c) => {
    const row = rows[Math.max(0, Math.min(rows.length - 1, r))];
    select(row.dataset.id, COLS[Math.max(0, Math.min(COLS.length - 1, c))].key);
    row.scrollIntoView({ block: "nearest" });
  };
  const k = e.key;
  if (k === "ArrowDown") go(ri + 1, ci);
  else if (k === "ArrowUp") go(ri - 1, ci);
  else if (k === "ArrowRight") go(ri, ci + 1);
  else if (k === "ArrowLeft") go(ri, ci - 1);
  else if (k === "Enter" || k === "F2") selected.col === "done" ? toggle(selected.id) : startEdit(selected.id, selected.col);
  else if (k === " " && selected.col === "done") toggle(selected.id);
  else if (k === "Escape") { selected = null; applySelection(); return; }
  else if (k === "Delete" && selected.col !== "done" && EDITABLE.has(selected.col) && selected.col !== "title" && selected.col !== "repeat") {
    patchTask(selected.id, { [selected.col]: selected.col === "tags" || selected.col === "notes" ? "" : null });
  } else return;
  e.preventDefault();
}

function onClick(e) {
  if (e.target.closest(".cell-input, .resizer")) return;
  const check = e.target.closest(".check");
  const row = e.target.closest(".row");
  if (!row) return;
  if (row.dataset.action === "add") return createTask({});
  if (e.target.closest(".caret")) return toggleGroup(groupById(row.dataset.id));
  if (row.classList.contains("group")) return;
  if (!row.classList.contains("task")) return;
  const id = Number(row.dataset.id);
  if (check) { select(id, "done"); return toggle(id); }
  const cell = e.target.closest(".cell");
  if (e.target.closest(".tag")) {
    const tag = e.target.closest(".tag").dataset.tag;
    if (e.altKey) return quickPin({ kind: "tag", value: tag, title: tag });
  }
  const col = cell && cell.dataset.col;
  if (!col) return;
  if (col === "notes" && taskById(id).notes) {
    if (openNote === id) { openNote = null; return startEdit(id, "notes"); }
    $$(".c-notes.open", sheet).forEach((c) => c.classList.remove("open"));
    openNote = id;
    cell.classList.add("open");
    return select(id, col);
  }
  if (openNote !== null) { openNote = null; $$(".c-notes.open", sheet).forEach((c) => c.classList.remove("open")); }
  select(id, col);
  if (col === "repeat") startEdit(id, col);
}

function onDblClick(e) {
  const row = e.target.closest(".row");
  if (!row || e.target.closest(".check, .caret")) return;
  if (row.classList.contains("group")) return renameGroup(groupById(row.dataset.id));
  const cell = e.target.closest(".cell");
  if (row.classList.contains("task") && cell && EDITABLE.has(cell.dataset.col)) startEdit(row.dataset.id, cell.dataset.col);
}

/* ---------- inline editing ---------- */
function startEdit(id, col) {
  const t = taskById(id);
  const cell = $(`.row[data-key="t${id}"] .cell[data-col="${col}"]`, sheet);
  if (!t || !cell || !EDITABLE.has(col)) return;
  select(id, col);
  editing = true;
  let input;
  if (col === "repeat") {
    input = h("select", { class: "input cell-input" }, REPEATS.map(([v, l]) => h("option", { value: v, selected: v === t.repeat }, l)));
  } else if (col === "duration_min") {
    input = h("input", { class: "input cell-input", type: "text", value: t.duration_min || "", placeholder: "45, 1.5h, 2:00" });
  } else if (col === "notes") {
    input = h("textarea", { class: "input cell-input", rows: 3, placeholder: "Notes" }, t.notes);
  } else if (col === "created_at") {
    input = h("input", { class: "input cell-input", type: "date", value: toLocalInput(t.created_at).slice(0, 10) });
  } else {
    input = h("input", { class: "input cell-input", type: "text", value: col === "tags" ? t.tags.join(", ") : t[col], placeholder: col === "tags" ? "tag1, tag2" : "" });
  }
  cell.classList.add("editing");
  cell.replaceChildren(input);
  input.focus();
  input.select && input.select();
  if (col === "repeat") { try { input.showPicker(); } catch {} }
  let finished = false;
  const finish = async (commit, move) => {
    if (finished) return;
    finished = true;
    editing = false;
    if (!commit) return render();
    let val = input.value;
    if (col === "duration_min") {
      val = parseDuration(val);
      if (Number.isNaN(val)) { toast("Use minutes (45), hours (1.5h, 2h) or 2:00", "error"); return render(); }
    }
    else if (col === "created_at") {
      if (!val) return render();
      const [y, m, d] = val.split("-").map(Number);
      val = new Date(y, m - 1, d).getTime() + (t.created_at - dayStart(t.created_at));
    } else if (col === "title") val = val.trim() || t.title || "Untitled";
    await patchTask(id, { [col]: val });
    if (move === "down") {
      const rows = $$(".row.task:not(.collapsed)", sheet);
      const i = rows.findIndex((r) => Number(r.dataset.id) === Number(id));
      if (rows[i + 1]) select(rows[i + 1].dataset.id, col);
    } else if (move === "right") {
      const ci = COLS.findIndex((c) => c.key === col);
      let next = ci + 1;
      while (next < COLS.length && !EDITABLE.has(COLS[next].key)) next++;
      if (next < COLS.length) { select(id, COLS[next].key); startEdit(id, COLS[next].key); }
    }
    sheet.focus({ preventScroll: true });
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !(col === "notes" && e.shiftKey)) { e.preventDefault(); finish(true, "down"); }
    else if (e.key === "Tab") { e.preventDefault(); finish(true, "right"); }
    else if (e.key === "Escape") { e.stopPropagation(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  if (col === "repeat") input.addEventListener("change", () => finish(true));
}

function parseDuration(raw) {
  const s = raw.trim().toLowerCase().replace(",", ".");
  if (!s) return null;
  let m;
  if ((m = s.match(/^(\d{1,2}):(\d{2})$/))) return +m[1] * 60 + +m[2];
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\s*(?:(\d+)\s*(?:m|min|mins)?)?$/))) return Math.round(+m[1] * 60 + (m[2] ? +m[2] : 0));
  if ((m = s.match(/^(\d+(?:\.\d+)?)\s*(?:m|min|mins|minutes?)?$/))) return Math.round(+m[1]);
  return NaN;
}

async function patchTask(id, patch) {
  const t = taskById(id);
  const before = { ...t };
  Object.assign(t, patch, patch.tags !== undefined ? { tags: String(patch.tags).split(",").map((s) => s.trim()).filter(Boolean) } : {});
  emit("data");
  try {
    replaceTask(await api("PATCH", `/api/tasks/${id}`, patch));
  } catch {
    Object.assign(t, before);
  }
  emit("data");
}

/* ---------- actions ---------- */
async function toggle(id) {
  try {
    const t = await api("POST", `/api/tasks/${id}/toggle`);
    replaceTask(t);
    popId = t.done ? id : null;
    emit("data");
  } catch { await loadState({ quiet: true }); }
}

function filterDefaults() {
  const out = {};
  const pin = S.pins.find((p) => p.id === S.filter.pin);
  if (pin?.kind === "tag") out.tags = pin.value;
  if (pin?.kind === "repeat") out.repeat = pin.value;
  if (pin?.kind === "group") out.group_id = Number(pin.value);
  if (S.filter.repeat) out.repeat = S.filter.repeat;
  return out;
}

export async function createTask({ after_id, group_id, title = "New task", repeat, edit = true } = {}) {
  const body = { workspace_id: S.ws, title, repeat: repeat || "once", after_id, ...filterDefaults() };
  if (S.date) body.created_at = S.date;
  if (group_id !== undefined) body.group_id = group_id;
  const t = await api("POST", "/api/tasks", body);
  enterId = t.id;
  pendingEdit = edit ? t.id : null;
  await loadState({ quiet: true });
  return t;
}

async function createGroup(taskIds = []) {
  const name = await promptText("New group", "", "Group name");
  if (name === null) return;
  const color = PALETTE[S.groups.length % PALETTE.length];
  await api("POST", "/api/groups", { workspace_id: S.ws, name: name || "New group", color, task_ids: taskIds });
  await loadState({ quiet: true });
}

async function renameGroup(g) {
  const name = await promptText("Rename group", g.name, "Group name");
  if (name === null) return;
  g.name = name || g.name;
  emit("data");
  await api("PATCH", `/api/groups/${g.id}`, { name: g.name });
}

function toggleGroup(g) {
  if (!g) return;
  g.collapsed = g.collapsed ? 0 : 1;
  const head = $(`.row.group[data-id="${g.id}"]`, sheet);
  head.classList.toggle("is-collapsed", !!g.collapsed);
  let el = head.nextElementSibling;
  while (el && (el.classList.contains("task") || el.classList.contains("gend"))) {
    el.classList.toggle("collapsed", !!g.collapsed);
    if (el.classList.contains("gend")) break;
    el = el.nextElementSibling;
  }
  api("PATCH", `/api/groups/${g.id}`, { collapsed: !!g.collapsed });
}

async function deleteTask(t) {
  const row = $(`.row[data-key="t${t.id}"]`, sheet);
  row?.classList.add("leaving");
  await new Promise((r) => setTimeout(r, 240));
  try {
    await api("DELETE", `/api/tasks/${t.id}`);
    S.tasks = S.tasks.filter((x) => x.id !== t.id);
    await loadState({ quiet: true });
  } catch { row?.classList.remove("leaving"); }
}

async function duplicateTask(t) {
  const c = await api("POST", "/api/tasks", {
    workspace_id: S.ws, title: t.title + " (copy)", repeat: t.repeat, duration_min: t.duration_min,
    tags: t.tags, notes: t.notes, group_id: t.group_id, after_id: t.id,
  });
  enterId = c.id;
  await loadState({ quiet: true });
}

async function logCompletion(t) {
  const when = h("input", { class: "input block", type: "datetime-local", value: toLocalInput(Date.now()) });
  const dur = h("input", { class: "input block", type: "number", min: 1, max: 1440, value: t.duration_min || 15 });
  const r = await modal({
    title: `Log “${t.title}”`,
    content: h("div", { class: "form" },
      h("label", {}, "Finished at"), when, h("label", {}, "Duration (minutes)"), dur,
      h("p", { class: "muted small" }, "Adds an entry to the charts and the Gantt view without changing today's check mark.")),
    buttons: [{ label: "Cancel", value: null }, { label: "Add", kind: "primary", onclick: () => ({ end: new Date(when.value).getTime(), min: Number(dur.value) }) }],
  });
  if (!r || !r.end || !r.min) return;
  await api("POST", "/api/completions", { task_id: t.id, start: r.end - r.min * 60000, end: r.end });
  toast("Completion logged");
  await loadState({ quiet: true });
}

/* ---------- layout (order / groups) ---------- */
function flatItems() {
  return layoutOrder().map((e) => (e.type === "group" ? { type: "group", id: e.id } : { type: "task", id: e.id, group_id: taskById(e.id).group_id || null }));
}

function withHidden(items) {
  const known = new Set(items.map((i) => i.type + i.id));
  for (const e of layoutOrder()) {
    if (e.type !== "task" || known.has("task" + e.id)) continue;
    const t = taskById(e.id);
    const idx = t.group_id && groupById(t.group_id)
      ? items.findLastIndex((i) => (i.type === "task" && i.group_id === t.group_id) || (i.type === "group" && i.id === t.group_id))
      : items.length - 1;
    items.splice(idx + 1, 0, { type: "task", id: t.id, group_id: t.group_id || null });
  }
  return items;
}

function applyLayout(items, animate = true) {
  items.forEach((it, i) => {
    const o = it.type === "group" ? groupById(it.id) : taskById(it.id);
    o.position = i;
    if (it.type === "task") o.group_id = it.group_id;
  });
  S.tasks.sort((a, b) => a.position - b.position);
  S.groups.sort((a, b) => a.position - b.position);
  if (animate) render({ animate: true }); else emit("data");
  return api("POST", "/api/layout", { workspace_id: S.ws, items }).catch(() => loadState({ quiet: true }));
}

/* ---------- drag to reorder (rows and whole groups) ---------- */
function onPointerDown(e) {
  if (onResizeStart(e)) return;
  const row = e.target.closest(".row");
  if (!row || e.button !== 0 || editing || filtersActive()) return;
  if (row.classList.contains("task") && e.target.closest(".rownum")) return dragRow(e, row);
  if (row.classList.contains("group") && !e.target.closest(".caret")) return dragGroup(e, row);
}

const gendOf = (head) => $(`.row.gend[data-gid="${head.dataset.id}"]`, sheet);

function dragRow(e, row) {
  const list = () => $$(".row.task:not(.collapsed), .row.group, .row.gend:not(.collapsed)", sheet);
  const around = () => {
    const l = list(), i = l.indexOf(row);
    return { prev: l[i - 1] ? [l[i - 1]] : null, next: l[i + 1] ? [l[i + 1]] : null };
  };
  const after = (u) => (u[0].classList.contains("group") && u[0].classList.contains("is-collapsed") ? gendOf(u[0]) : u[0]);
  const tint = () => {
    let el = row.previousElementSibling, color = "transparent";
    while (el) {
      if (el.classList.contains("gend")) break;
      if (el.classList.contains("group")) { color = groupById(el.dataset.id)?.color || color; break; }
      el = el.previousElementSibling;
    }
    row.style.setProperty("--gc", color);
  };
  beginDrag(e, [row], around, after, tint);
}

function dragGroup(e, head) {
  const unitOf = () => {
    const mine = [head];
    for (let el = head.nextElementSibling; el; el = el.nextElementSibling) { mine.push(el); if (el.classList.contains("gend")) break; }
    return mine;
  };
  const mine = unitOf();
  const around = () => {
    const units = [];
    let cur = null;
    for (const el of $$(".row.task, .row.group, .row.gend", sheet)) {
      if (el.classList.contains("group")) { cur = [el]; units.push(cur); }
      else if (el.classList.contains("gend")) { cur?.push(el); cur = null; }
      else if (cur) cur.push(el);
      else units.push([el]);
    }
    const i = units.findIndex((u) => u[0] === head);
    return { prev: units[i - 1] || null, next: units[i + 1] || null };
  };
  beginDrag(e, mine, around, (u) => u[u.length - 1], () => {});
}

function beginDrag(e, mine, around, afterOf, onTick) {
  const startY = e.clientY;
  let dragging = false, startTop = 0, height = 0;
  const shown = (els) => els.filter((x) => x.offsetHeight > 0);
  const box = (els) => {
    const v = shown(els);
    return { top: Math.min(...v.map((x) => x.getBoundingClientRect().top)), bottom: Math.max(...v.map((x) => x.getBoundingClientRect().bottom)) };
  };
  const move = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < 5) return;
      dragging = true;
      mine.forEach((x) => x.classList.add("dragging"));
      sheet.classList.add("is-dragging");
      const b = box(mine);
      startTop = b.top;
      height = b.bottom - b.top;
    }
    ev.preventDefault();
    for (let guard = 0; guard < 8; guard++) {
      mine.forEach((x) => (x.style.transform = "none"));
      const base = box(mine).top;
      const desired = startTop + (ev.clientY - startY);
      mine.forEach((x) => (x.style.transform = `translateY(${desired - base}px)`));
      const center = desired + height / 2;
      const { prev, next } = around();
      const mid = (u) => { const b = box(u); return (b.top + b.bottom) / 2; };
      if (next && center > mid(next)) {
        const els = shown(next), t0 = els.map((x) => x.getBoundingClientRect().top);
        afterOf(next).after(...mine);
        els.forEach((x, i) => animateFrom(x, t0[i]));
      } else if (prev && center < mid(prev)) {
        const els = shown(prev), t0 = els.map((x) => x.getBoundingClientRect().top);
        prev[0].before(...mine);
        els.forEach((x, i) => animateFrom(x, t0[i]));
      } else break;
    }
    onTick();
    const r = sheet.getBoundingClientRect();
    if (ev.clientY < r.top + 60) sheet.scrollTop -= 12;
    else if (ev.clientY > r.bottom - 60) sheet.scrollTop += 12;
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!dragging) return;
    mine.forEach((x) => { x.style.transition = "transform .18s ease"; x.style.transform = ""; });
    sheet.classList.remove("is-dragging");
    setTimeout(() => {
      mine.forEach((x) => { x.classList.remove("dragging"); x.style.transition = ""; });
      let cur = null;
      const items = [];
      $$(".row.task, .row.group, .row.gend", sheet).forEach((el) => {
        if (el.classList.contains("group")) { cur = Number(el.dataset.id); items.push({ type: "group", id: cur }); }
        else if (el.classList.contains("gend")) cur = null;
        else items.push({ type: "task", id: Number(el.dataset.id), group_id: cur });
      });
      applyLayout(withHidden(items), false).then(() => render());
    }, 190);
  };
  window.addEventListener("pointermove", move, { passive: false });
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", up);
}

/* ---------- context menus ---------- */
function onContext(e) {
  const row = e.target.closest(".row");
  e.preventDefault();
  if (row?.classList.contains("task")) {
    const t = taskById(row.dataset.id);
    const col = e.target.closest(".cell")?.dataset.col;
    if (col) select(t.id, col);
    return showMenu(e.clientX, e.clientY, taskMenu(t));
  }
  if (row?.classList.contains("group")) showMenu(e.clientX, e.clientY, groupMenu(groupById(row.dataset.id)));
}

function taskMenu(t) {
  const pinItems = [{ label: `Task “${t.title.slice(0, 24)}”`, action: () => quickPin({ kind: "task", value: String(t.id), title: t.title }) }];
  t.tags.forEach((tag) => pinItems.push({ label: `Tag “${tag}”`, action: () => quickPin({ kind: "tag", value: tag, title: tag }) }));
  pinItems.push({ label: `Repeat: ${REPEATS.find((r) => r[0] === t.repeat)[1]}`, action: () => quickPin({ kind: "repeat", value: t.repeat, title: REPEATS.find((r) => r[0] === t.repeat)[1] }) });
  if (t.group_id && groupById(t.group_id)) pinItems.push({ label: `Group “${groupById(t.group_id).name}”`, action: () => quickPin({ kind: "group", value: String(t.group_id), title: groupById(t.group_id).name }) });
  return [
    { label: "Log completion at…", action: () => logCompletion(t) },
    { sep: true },
    { label: "Insert row above", action: () => insertNear(t, -1), disabled: filtersActive() },
    { label: "Insert row below", action: () => insertNear(t, 1) },
    { label: "Duplicate", action: () => duplicateTask(t) },
    { sep: true },
    { label: "Pin as filter", children: pinItems },
    { sep: true },
    { label: "Delete row", danger: true, action: () => deleteTask(t) },
  ];
}

async function insertNear(t, dir) {
  if (dir > 0) return createTask({ after_id: t.id });
  const fresh = await createTask({ group_id: t.group_id || null, edit: false });
  const items = flatItems().filter((x) => !(x.type === "task" && x.id === fresh.id));
  items.splice(items.findIndex((x) => x.type === "task" && x.id === t.id), 0, { type: "task", id: fresh.id, group_id: t.group_id || null });
  await applyLayout(items, false);
  enterId = pendingEdit = fresh.id;
  emit("data");
}

function groupMenu(g) {
  const tasks = S.tasks.filter((t) => t.group_id === g.id);
  return [
    { label: "Rename…", action: () => renameGroup(g) },
    { label: "Color", children: PALETTE.map((c) => ({ label: " ", swatch: c, checked: c === g.color, action: async () => { g.color = c; emit("data"); await api("PATCH", `/api/groups/${g.id}`, { color: c }); } })) },
    { label: "Add task to group", action: () => createTask({ group_id: g.id }) },
    { label: "Pin as filter", action: () => quickPin({ kind: "group", value: String(g.id), title: g.name }) },
    { sep: true },
    { label: "Ungroup (keep tasks)", action: async () => { await api("DELETE", `/api/groups/${g.id}`); await loadState({ quiet: true }); } },
    { label: `Delete group and ${tasks.length} task${tasks.length === 1 ? "" : "s"}`, danger: true, action: async () => {
      if (await confirmBox("Delete group", `This deletes the group “${g.name}” and all ${tasks.length} task(s) in it, including their history.`)) {
        await api("DELETE", `/api/groups/${g.id}?tasks=delete`);
        await loadState({ quiet: true });
      }
    } },
  ];
}
