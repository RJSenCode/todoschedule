/* workspace drawer */
import { $, h, icon, api, toast } from "./util.js";
import { S, on, loadState } from "./state.js";
import { promptText, confirmBox, showMenu } from "./menu.js";

const drawer = $("#drawer"), backdrop = $("#backdrop");

export function initWorkspaces() {
  $("#menuBtn").addEventListener("click", () => toggle());
  backdrop.addEventListener("click", () => toggle(false));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") toggle(false); });
  on("state", render);
  on("data", render);
}

export function toggle(open = !drawer.classList.contains("open")) {
  drawer.classList.toggle("open", open);
  backdrop.classList.toggle("show", open);
}

async function select(id) {
  S.ws = id;
  S.filter.pin = "all";
  await loadState();
  toggle(false);
}

function render() {
  drawer.replaceChildren(
    h("div", { class: "drawer-head" }, h("b", {}, "Workspaces"), h("button", { class: "icon-btn small", "aria-label": "Close", onclick: () => toggle(false) }, "✕")),
    h("div", { class: "ws-list" }, S.workspaces.map((w) => h("div", {
      class: "ws-item" + (w.id === S.ws ? " on" : ""), onclick: () => select(w.id),
      oncontextmenu: (e) => { e.preventDefault(); showMenu(e.clientX, e.clientY, menu(w)); },
    }, h("span", { class: "ws-dot" }), h("span", { class: "ws-name" }, w.name),
    h("button", { class: "icon-btn small", "aria-label": "Options", onclick: (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); showMenu(r.left, r.bottom, menu(w)); } }, "⋯")))),
    h("button", { class: "btn primary block", onclick: add }, icon("plus"), " New workspace"));
}

function menu(w) {
  return [
    { label: "Rename…", action: async () => {
      const n = await promptText("Rename workspace", w.name, "Name");
      if (n === null || !n.trim()) return;
      await api("PATCH", `/api/workspaces/${w.id}`, { name: n.trim() });
      loadState({ quiet: true });
    } },
    { label: "Delete workspace", danger: true, disabled: S.workspaces.length < 2, action: async () => {
      if (!(await confirmBox("Delete workspace", `Delete “${w.name}” with all its tasks and history?`))) return;
      try {
        await api("DELETE", `/api/workspaces/${w.id}`);
        if (w.id === S.ws) S.ws = 0;
        await loadState();
      } catch (e) { toast(e.message, "error"); }
    } },
  ];
}

async function add() {
  const n = await promptText("New workspace", "", "Name", "e.g. Home, Work, Study");
  if (n === null) return;
  const w = await api("POST", "/api/workspaces", { name: n.trim() || "New workspace" });
  await select(w.id);
}
