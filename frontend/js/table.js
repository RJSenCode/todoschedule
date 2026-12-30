/* the spreadsheet-like task table */
import { $, $$, h, icon, api, toast, fmtDate, relative, PALETTE, animateFrom, toLocalInput, dayStart } from "./util.js";
import { S, on, emit, loadState, taskVisible, filtersActive, replaceTask } from "./state.js";
import { showMenu, modal, promptText, confirmBox } from "./menu.js";
import { quickPin } from "./pins.js";

const COLS = [
  { key: "done", letter: "A", name: "Done", w: "76px" },
  { key: "title", letter: "B", name: "Task", w: "minmax(200px, 2.4fr)" },
  { key: "repeat", letter: "C", name: "Repeat", w: "112px" },
  { key: "duration_min", letter: "D", name: "Time", w: "96px" },
  { key: "created_at", letter: "E", name: "Started", w: "118px" },
  { key: "tags", letter: "F", name: "Tags", w: "minmax(130px, 1.3fr)" },
  { key: "last_done", letter: "G", name: "Last done", w: "116px" },
  { key: "notes", letter: "H", name: "Notes", w: "minmax(150px, 1.5fr)" },
];
const EDITABLE = new Set(["title", "repeat", "duration_min", "created_at", "tags", "notes"]);
const REPEATS = [["daily", "Daily"], ["weekly", "Weekly"], ["monthly", "Monthly"], ["yearly", "Yearly"], ["once", "Once"]];
const RESET_TEXT = { daily: "every day", weekly: "every week", monthly: "every month", yearly: "every year", once: "never" };

const sheet = $("#sheet");
sheet.style.setProperty("--grid", `52px ${COLS.map((c) => c.w).join(" ")}`);

let selected = null;
let editing = false;
let popId = null;
let enterId = null;
let pendingEdit = null;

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
  sheet.addEventListener("contextmenu", onContext);
  sheet.addEventListener("pointerdown", onPointerDown);
  sheet.addEventListener("keydown", onKey);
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
  const known = new Set(S.groups.map((g) => g.id));
  const taskRow = (t, g) => buildTaskRow(t, ++n, g);
  S.tasks.filter((t) => !known.has(t.group_id)).filter(taskVisible).forEach((t) => rows.push(taskRow(t)));
  for (const g of S.groups) {
    const all = S.tasks.filter((t) => t.group_id === g.id);
    const vis = all.filter(taskVisible);
    if (filtersActive() && !vis.length) continue;
    rows.push(buildGroupRow(g, all));
    vis.forEach((t) => rows.push(taskRow(t, g)));
  }
  if (!S.tasks.length) rows.push(h("div", { class: "empty-hint" }, h("b", {}, "No tasks yet"), "Click “Add task” or the + row below to start. Right-click rows for more options."));
  else if (!n) rows.push(h("div", { class: "empty-hint" }, h("b", {}, "Nothing matches the current filter"), "Choose “All” in the bar below or clear the search."));
  rows.push(h("div", { class: "row addrow", dataset: { action: "add" } },
    h("div", { class: "cell rownum" }, icon("plus")), h("div", { class: "cell addtext" }, "Add a task…")));
  return rows;
}

function buildHead() {
  return h("div", { class: "row head" }, h("div", { class: "cell corner" }),
    COLS.map((c) => h("div", { class: "cell hcell", title: c.name }, h("b", {}, c.letter), h("small", {}, c.name))));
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
  const row = h("div", {
    class: "row task" + (t.done ? " done" : "") + (g && g.collapsed ? " collapsed" : ""),
    dataset: { key: "t" + t.id, id: t.id }, style: { "--gc": g ? g.color : "transparent" },
  }, h("div", { class: "cell rownum", title: filtersActive() ? "Clear filters to reorder" : "Drag to reorder" },
    h("span", { class: "num" }, n), h("span", { class: "grip" }, "⋮⋮")),
  COLS.map((c) => h("div", { class: `cell c-${c.key}`, dataset: { col: c.key } }, cellContent(t, c.key))));
  return row;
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
  if (cell && cell.dataset.col) select(id, cell.dataset.col);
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
    input = h("input", { class: "input cell-input", type: "number", min: 1, max: 1440, step: 5, value: t.duration_min || "", placeholder: "minutes" });
  } else if (col === "created_at") {
    input = h("input", { class: "input cell-input", type: "date", value: toLocalInput(t.created_at).slice(0, 10) });
  } else {
    input = h("input", { class: "input cell-input", type: "text", value: col === "tags" ? t.tags.join(", ") : t[col], placeholder: col === "tags" ? "tag1, tag2" : "" });
  }
  cell.classList.add("editing");
  cell.replaceChildren(input);
  input.focus();
  input.select && input.select();
  let finished = false;
  const finish = async (commit, move) => {
    if (finished) return;
    finished = true;
    editing = false;
    if (!commit) return render();
    let val = input.value;
    if (col === "duration_min") val = val === "" ? null : Number(val);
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
    if (e.key === "Enter") { e.preventDefault(); finish(true, "down"); }
    else if (e.key === "Tab") { e.preventDefault(); finish(true, "right"); }
    else if (e.key === "Escape") { e.stopPropagation(); finish(false); }
  });
  input.addEventListener("blur", () => finish(true));
  if (col === "repeat") input.addEventListener("change", () => finish(true));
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
  const body = { workspace_id: S.ws, title, repeat: repeat || "daily", after_id, ...filterDefaults() };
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
  while (el && el.classList.contains("task")) { el.classList.toggle("collapsed", !!g.collapsed); el = el.nextElementSibling; }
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
function flatEntries() {
  const known = new Set(S.groups.map((g) => g.id));
  const out = S.tasks.filter((t) => !known.has(t.group_id)).map((t) => ({ type: "task", id: t.id }));
  for (const g of S.groups) {
    out.push({ type: "group", id: g.id });
    S.tasks.filter((t) => t.group_id === g.id).forEach((t) => out.push({ type: "task", id: t.id }));
  }
  return out;
}

function payloadFrom(entries) {
  let cur = null;
  const groups = [], tasks = [];
  for (const e of entries) {
    if (e.type === "group") { cur = e.id; groups.push(e.id); }
    else tasks.push({ id: e.id, group_id: cur });
  }
  return { groups, tasks };
}

function applyLayout(p, animate = true) {
  S.tasks = p.tasks.map((x) => Object.assign(taskById(x.id), { group_id: x.group_id }));
  S.groups = p.groups.map((id) => groupById(id));
  S.tasks.forEach((t, i) => (t.position = i));
  if (animate) render({ animate: true }); else emit("data");
  return api("POST", "/api/layout", { workspace_id: S.ws, ...p }).catch(() => loadState({ quiet: true }));
}

function moveTask(t, dir) {
  const e = flatEntries();
  const i = e.findIndex((x) => x.type === "task" && x.id === t.id);
  const j = i + dir;
  if (j < 0 || j >= e.length) return;
  [e[i], e[j]] = [e[j], e[i]];
  applyLayout(payloadFrom(e));
}

function moveGroup(g, dir) {
  const ids = S.groups.map((x) => x.id);
  const i = ids.indexOf(g.id);
  const j = i + dir;
  if (j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  const e = S.tasks.filter((t) => !groupById(t.group_id)).map((t) => ({ type: "task", id: t.id }));
  for (const id of ids) {
    e.push({ type: "group", id });
    S.tasks.filter((t) => t.group_id === id).forEach((t) => e.push({ type: "task", id: t.id }));
  }
  applyLayout(payloadFrom(e));
}

async function moveToGroup(t, gid) {
  const e = flatEntries().filter((x) => !(x.type === "task" && x.id === t.id));
  if (gid === null) {
    const firstGroup = e.findIndex((x) => x.type === "group");
    e.splice(firstGroup < 0 ? e.length : firstGroup, 0, { type: "task", id: t.id });
  } else {
    let idx = e.findIndex((x) => x.type === "group" && x.id === gid) + 1;
    while (idx < e.length && e[idx].type === "task") idx++;
    e.splice(idx, 0, { type: "task", id: t.id });
  }
  applyLayout(payloadFrom(e));
}

/* ---------- drag to reorder ---------- */
function onPointerDown(e) {
  const handle = e.target.closest(".rownum");
  const row = handle?.closest(".row.task");
  if (!row || e.button !== 0 || editing) return;
  if (filtersActive()) return;
  const startY = e.clientY;
  let dragging = false, startTop = 0;
  const height = row.offsetHeight;
  const items = () => $$(".row.task:not(.collapsed), .row.group", sheet);
  const sibling = (dir) => {
    const list = items();
    return list[list.indexOf(row) + dir] || null;
  };
  const groupAbove = () => {
    let el = row.previousElementSibling;
    while (el && !el.classList.contains("group")) el = el.previousElementSibling;
    return el ? groupById(el.dataset.id) : null;
  };

  const move = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientY - startY) < 5) return;
      dragging = true;
      row.classList.add("dragging");
      sheet.classList.add("is-dragging");
      startTop = row.getBoundingClientRect().top;
    }
    ev.preventDefault();
    for (let guard = 0; guard < 6; guard++) {
      row.style.transform = "none";
      const base = row.getBoundingClientRect().top;
      const desired = startTop + (ev.clientY - startY);
      row.style.transform = `translateY(${desired - base}px)`;
      const center = desired + height / 2;
      const next = sibling(1), prev = sibling(-1);
      const mid = (el) => el.getBoundingClientRect().top + el.offsetHeight / 2;
      if (next && center > mid(next)) {
        const t0 = next.getBoundingClientRect().top;
        next.after(row);
        animateFrom(next, t0);
      } else if (prev && center < mid(prev)) {
        const t0 = prev.getBoundingClientRect().top;
        prev.before(row);
        animateFrom(prev, t0);
      } else break;
    }
    row.style.setProperty("--gc", groupAbove()?.color || "transparent");
    const r = sheet.getBoundingClientRect();
    if (ev.clientY < r.top + 60) sheet.scrollTop -= 12;
    else if (ev.clientY > r.bottom - 60) sheet.scrollTop += 12;
  };

  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", up);
    if (!dragging) return;
    row.style.transition = "transform .18s ease";
    row.style.transform = "";
    sheet.classList.remove("is-dragging");
    setTimeout(() => {
      row.classList.remove("dragging");
      row.style.transition = "";
      let cur = null;
      const groups = [], tasks = [];
      $$(".row.task, .row.group", sheet).forEach((el) => {
        if (el.classList.contains("group")) { cur = Number(el.dataset.id); groups.push(cur); }
        else tasks.push({ id: Number(el.dataset.id), group_id: cur });
      });
      applyLayout({ groups, tasks }, false).then(() => render());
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
  if (row?.classList.contains("group")) return showMenu(e.clientX, e.clientY, groupMenu(groupById(row.dataset.id)));
  showMenu(e.clientX, e.clientY, [
    { label: "Add task", action: () => createTask({}) },
    { label: "Add group…", action: () => createGroup() },
  ]);
}

function taskMenu(t) {
  const locked = filtersActive();
  const pinItems = [{ label: `Task “${t.title.slice(0, 24)}”`, action: () => quickPin({ kind: "task", value: String(t.id), title: t.title }) }];
  t.tags.forEach((tag) => pinItems.push({ label: `Tag “${tag}”`, action: () => quickPin({ kind: "tag", value: tag, title: tag }) }));
  pinItems.push({ label: `Repeat: ${REPEATS.find((r) => r[0] === t.repeat)[1]}`, action: () => quickPin({ kind: "repeat", value: t.repeat, title: REPEATS.find((r) => r[0] === t.repeat)[1] }) });
  if (t.group_id && groupById(t.group_id)) pinItems.push({ label: `Group “${groupById(t.group_id).name}”`, action: () => quickPin({ kind: "group", value: String(t.group_id), title: groupById(t.group_id).name }) });
  return [
    { label: t.done ? "Mark as not done" : "Mark as done", action: () => toggle(t.id), hint: "Space" },
    { label: "Log completion at…", action: () => logCompletion(t) },
    { sep: true },
    { label: "Edit title", action: () => startEdit(t.id, "title"), hint: "F2" },
    { label: "Repeat", children: REPEATS.map(([v, l]) => ({ label: l, checked: t.repeat === v, action: () => patchTask(t.id, { repeat: v }) })) },
    { label: "Move to group", children: [
      { label: "No group", checked: !t.group_id, action: () => moveToGroup(t, null) },
      ...S.groups.map((g) => ({ label: g.name, swatch: g.color, action: () => moveToGroup(t, g.id) })),
      { sep: true },
      { label: "New group…", action: () => createGroup([t.id]) },
    ] },
    { sep: true },
    { label: "Insert task above", action: () => insertNear(t, -1), disabled: locked },
    { label: "Insert task below", action: () => insertNear(t, 1) },
    { label: "Duplicate", action: () => duplicateTask(t) },
    { label: "Move up", action: () => moveTask(t, -1), disabled: locked },
    { label: "Move down", action: () => moveTask(t, 1), disabled: locked },
    { sep: true },
    { label: "Pin as filter", children: pinItems },
    { sep: true },
    { label: "Delete row", danger: true, action: () => deleteTask(t) },
  ];
}

async function insertNear(t, dir) {
  if (dir > 0) return createTask({ after_id: t.id });
  const e = flatEntries();
  const prev = e[e.findIndex((x) => x.type === "task" && x.id === t.id) - 1];
  const fresh = await createTask(prev && prev.type === "task" ? { after_id: prev.id, edit: false } : { group_id: t.group_id, edit: false });
  const entries = flatEntries().filter((x) => !(x.type === "task" && x.id === fresh.id));
  const at = entries.findIndex((x) => x.type === "task" && x.id === t.id);
  entries.splice(at, 0, { type: "task", id: fresh.id });
  await applyLayout(payloadFrom(entries), false);
  enterId = pendingEdit = fresh.id;
  emit("data");
}

function groupMenu(g) {
  const tasks = S.tasks.filter((t) => t.group_id === g.id);
  return [
    { label: g.collapsed ? "Expand" : "Collapse", action: () => toggleGroup(g) },
    { label: "Rename…", action: () => renameGroup(g) },
    { label: "Color", children: PALETTE.map((c) => ({ label: " ", swatch: c, checked: c === g.color, action: async () => { g.color = c; emit("data"); await api("PATCH", `/api/groups/${g.id}`, { color: c }); } })) },
    { label: "Add task to group", action: () => createTask({ group_id: g.id }) },
    { sep: true },
    { label: "Move up", action: () => moveGroup(g, -1) },
    { label: "Move down", action: () => moveGroup(g, 1) },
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
