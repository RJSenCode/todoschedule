/* the sticky-note filter bar at the bottom of the table */
import { $, $$, h, icon, api, toast, animateFromX } from "./util.js";
import { S, on, emit, loadState, pinMatches, allTags } from "./state.js";
import { showMenu, modal, promptText } from "./menu.js";

const bar = $("#pinbar");
export const NOTE_COLORS = [["yellow", "Yellow"], ["pink", "Pink"], ["blue", "Blue"], ["green", "Green"], ["purple", "Purple"], ["orange", "Orange"], ["gray", "Gray"]];
const KINDS = { tag: "Tag", repeat: "Repeat", task: "Single task", group: "Group" };
const REPEAT_NAMES = { daily: "Daily", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly", once: "Once" };
let suppressClick = false;

export function initPins() {
  on("state", render);
  on("data", render);
  on("filter", updateActive);
  bar.addEventListener("contextmenu", (e) => {
    if (e.target.closest(".note")) return;
    e.preventDefault();
    showMenu(e.clientX, e.clientY, [{ label: "Add pin…", action: () => addPinDialog() }]);
  });
}

function count(pin) {
  return S.tasks.filter((t) => pinMatches(pin, t)).length;
}

function render() {
  const all = h("button", { class: "note all note-gray" + (S.filter.pin === "all" ? " active" : ""), dataset: { id: "all" }, onclick: () => setFilter("all") },
    "All", h("span", { class: "count" }, S.tasks.length));
  const pins = h("div", { class: "pins" },
    S.pins.length ? S.pins.map(noteEl) : h("span", { class: "pin-hint" }, "Pin filters here: press + or right-click a row → Pin as filter"));
  const add = h("button", { class: "note add", title: "Add pin", "aria-label": "Add pin", onclick: () => addPinDialog() }, icon("plus"));
  bar.replaceChildren(all, pins, add);
}

function noteEl(pin) {
  const el = h("div", {
    class: `note note-${pin.color}` + (S.filter.pin === pin.id ? " active" : ""), dataset: { id: pin.id },
    style: { "--tilt": ((pin.id * 37) % 5 - 2) * 0.6 + "deg" }, title: `${KINDS[pin.kind]}: ${pin.value}`,
    onclick: () => { if (suppressClick) return; setFilter(S.filter.pin === pin.id ? "all" : pin.id); },
    oncontextmenu: (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, pinMenu(pin)); },
    onpointerdown: (e) => startDrag(e, el, pin),
  }, h("span", { class: "ptitle" }, pin.title), h("span", { class: "count" }, count(pin)));
  return el;
}

function setFilter(id) {
  S.filter.pin = id;
  emit("filter");
}

function updateActive() {
  $$(".note", bar).forEach((n) => n.classList.toggle("active", String(n.dataset.id) === String(S.filter.pin)));
}

function pinMenu(pin) {
  return [
    { label: "Edit title…", action: async () => {
      const t = await promptText("Edit pin", pin.title, "Title");
      if (t === null) return;
      pin.title = t.trim() || pin.title;
      render();
      api("PATCH", `/api/pins/${pin.id}`, { title: pin.title });
    } },
    { label: "Color", children: NOTE_COLORS.map(([c, l]) => ({ label: l, swatch: `var(--note-${c})`, checked: pin.color === c, action: () => {
      pin.color = c;
      render();
      api("PATCH", `/api/pins/${pin.id}`, { color: c });
    } })) },
    { sep: true },
    { label: "Delete pin", danger: true, action: async () => {
      await api("DELETE", `/api/pins/${pin.id}`);
      S.pins = S.pins.filter((p) => p.id !== pin.id);
      if (S.filter.pin === pin.id) S.filter.pin = "all";
      emit("data");
      emit("filter");
    } },
  ];
}

/* ---------- drag to reorder ---------- */
function startDrag(e, el, pin) {
  if (e.button !== 0) return;
  const startX = e.clientX;
  let dragging = false, startLeft = 0;
  const siblings = () => $$(".pins .note", bar);
  const move = (ev) => {
    if (!dragging) {
      if (Math.abs(ev.clientX - startX) < 6) return;
      dragging = true;
      el.classList.add("dragging");
      startLeft = el.getBoundingClientRect().left;
    }
    for (let guard = 0; guard < 6; guard++) {
      el.style.transform = "none";
      const base = el.getBoundingClientRect().left;
      const desired = startLeft + (ev.clientX - startX);
      el.style.transform = `translateX(${desired - base}px)`;
      const center = desired + el.offsetWidth / 2;
      const list = siblings();
      const i = list.indexOf(el);
      const next = list[i + 1], prev = list[i - 1];
      const mid = (n) => n.getBoundingClientRect().left + n.offsetWidth / 2;
      if (next && center > mid(next)) { const l = next.getBoundingClientRect().left; next.after(el); animateFromX(next, l); }
      else if (prev && center < mid(prev)) { const l = prev.getBoundingClientRect().left; prev.before(el); animateFromX(prev, l); }
      else break;
    }
  };
  const up = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    if (!dragging) return;
    suppressClick = true;
    setTimeout(() => (suppressClick = false), 50);
    el.style.transition = "transform .18s ease";
    el.style.transform = "";
    setTimeout(() => {
      el.classList.remove("dragging");
      el.style.transition = "";
      const ids = siblings().map((n) => Number(n.dataset.id));
      S.pins = ids.map((id) => S.pins.find((p) => p.id === id));
      api("POST", "/api/pins/order", { workspace_id: S.ws, ids });
    }, 190);
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
}

/* ---------- creating pins ---------- */
export async function quickPin({ kind, value, title }) {
  const existing = S.pins.find((p) => p.kind === kind && p.value === value);
  if (existing) { setFilter(existing.id); return toast("Pin already exists – filter applied"); }
  const color = NOTE_COLORS[S.pins.length % NOTE_COLORS.length][0];
  const p = await api("POST", "/api/pins", { workspace_id: S.ws, kind, value, title, color });
  S.pins.push(p);
  emit("data");
  setFilter(p.id);
}

export async function addPinDialog() {
  let color = NOTE_COLORS[S.pins.length % NOTE_COLORS.length][0];
  const kind = h("select", { class: "input block" }, Object.entries(KINDS).map(([k, l]) => h("option", { value: k }, l)));
  const value = h("select", { class: "input block" });
  const title = h("input", { class: "input block", type: "text", placeholder: "Pin title" });
  const swatches = h("div", { class: "swatches" }, NOTE_COLORS.map(([c, l]) =>
    h("button", { type: "button", class: `note-swatch note-${c}` + (c === color ? " on" : ""), title: l, onclick: (e) => {
      color = c;
      $$(".note-swatch", swatches).forEach((s) => s.classList.toggle("on", s === e.currentTarget));
    } })));

  const fillValues = () => {
    const k = kind.value;
    let opts = [];
    if (k === "tag") opts = allTags().map((t) => [t, t]);
    else if (k === "repeat") opts = Object.entries(REPEAT_NAMES);
    else if (k === "task") opts = S.tasks.map((t) => [String(t.id), t.title || "(untitled)"]);
    else opts = S.groups.map((g) => [String(g.id), g.name]);
    value.replaceChildren(...(opts.length ? opts.map(([v, l]) => h("option", { value: v }, l)) : [h("option", { value: "" }, "(none available yet)")]));
    syncTitle();
  };
  const syncTitle = () => { title.value = value.selectedOptions[0]?.textContent || ""; };
  kind.addEventListener("change", fillValues);
  value.addEventListener("change", syncTitle);
  fillValues();

  const r = await modal({
    title: "Pin a filter",
    content: h("div", { class: "form" }, h("label", {}, "Filter type"), kind, h("label", {}, "Value"), value,
      h("label", {}, "Title on the note"), title, h("label", {}, "Color"), swatches),
    buttons: [{ label: "Cancel", value: null }, { label: "Pin it", kind: "primary", onclick: () => {
      if (!value.value) { toast("Nothing to pin for this type yet", "error"); return false; }
      return { kind: kind.value, value: value.value, title: title.value.trim() || value.selectedOptions[0].textContent, color };
    } }],
  });
  if (!r) return;
  const p = await api("POST", "/api/pins", { workspace_id: S.ws, ...r });
  S.pins.push(p);
  emit("data");
  setFilter(p.id);
}
