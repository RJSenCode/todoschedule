/* context menus, modal dialogs */
import { $, h } from "./util.js";

let openMenus = [];

export function closeMenus() {
  openMenus.forEach((m) => m.remove());
  openMenus = [];
}

document.addEventListener("pointerdown", (e) => {
  if (!e.target.closest(".menu")) closeMenus();
}, true);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });
window.addEventListener("blur", closeMenus);
window.addEventListener("resize", closeMenus);

/* items: {label, action, danger, disabled, checked, swatch, children, sep, hint} */
export function showMenu(x, y, items) {
  closeMenus();
  const menu = buildMenu(items);
  $("#menus").append(menu);
  openMenus.push(menu);
  place(menu, x, y);
  return menu;
}

function place(menu, x, y, fromRight) {
  const r = menu.getBoundingClientRect();
  let left = x, top = y;
  if (left + r.width > innerWidth - 8) left = fromRight != null ? fromRight - r.width : innerWidth - r.width - 8;
  if (top + r.height > innerHeight - 8) top = Math.max(8, innerHeight - r.height - 8);
  menu.style.left = Math.max(8, left) + "px";
  menu.style.top = top + "px";
}

function buildMenu(items) {
  const menu = h("div", { class: "menu", role: "menu" });
  for (const it of items) {
    if (it.sep) { menu.append(h("div", { class: "menu-sep" })); continue; }
    const row = h("div", { class: "menu-item" + (it.danger ? " danger" : "") + (it.disabled ? " disabled" : ""), role: "menuitem" },
      it.swatch ? h("span", { class: "swatch-dot", style: { background: it.swatch } }) : h("span", { class: "menu-check" }, it.checked ? "✓" : ""),
      h("span", { class: "menu-label" }, it.label),
      it.hint ? h("span", { class: "menu-hint" }, it.hint) : null,
      it.children ? h("span", { class: "menu-arrow" }, "›") : null);
    if (it.children) {
      let sub = null;
      const open = () => {
        if (sub) return;
        sub = buildMenu(it.children);
        sub.classList.add("submenu");
        $("#menus").append(sub);
        openMenus.push(sub);
        const r = row.getBoundingClientRect();
        place(sub, r.right - 4, r.top - 6, r.left + 4);
        sub._owner = row;
      };
      const close = () => { if (sub) { sub.remove(); openMenus = openMenus.filter((m) => m !== sub); sub = null; } };
      row.addEventListener("pointerenter", open);
      row.addEventListener("click", open);
      row.addEventListener("pointerleave", (e) => {
        if (!(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".submenu"))) setTimeout(() => {
          if (sub && !sub.matches(":hover") && !row.matches(":hover")) close();
        }, 150);
      });
    } else if (!it.disabled) {
      row.addEventListener("click", () => { closeMenus(); it.action && it.action(); });
    }
    menu.append(row);
  }
  return menu;
}

/* ---------- modals ---------- */
export function modal({ title, content, buttons = [], wide = false, cls = "", onClose }) {
  return new Promise((resolve) => {
    const close = (val) => {
      overlay.classList.remove("show");
      setTimeout(() => overlay.remove(), 200);
      document.removeEventListener("keydown", onKey, true);
      onClose && onClose();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); close(null); }
    };
    const box = h("div", { class: "modal" + (wide ? " wide" : "") + (cls ? " " + cls : ""), role: "dialog", "aria-label": title },
      h("div", { class: "modal-head" }, h("h3", {}, title), h("button", { class: "icon-btn small", "aria-label": "Close", onclick: () => close(null) }, "✕")),
      h("div", { class: "modal-body" + (cls ? " flush" : "") }, content),
      buttons.length ? h("div", { class: "modal-foot" }, buttons.map((b) =>
        h("button", { class: "btn " + (b.kind || ""), onclick: async () => {
          if (b.onclick) { const r = await b.onclick(); if (r === false) return; close(r === undefined ? b.value : r); }
          else close(b.value);
        } }, b.label))) : null);
    const overlay = h("div", { class: "modal-overlay", onpointerdown: (e) => { if (e.target === overlay) close(null); } }, box);
    $("#modals").append(overlay);
    document.addEventListener("keydown", onKey, true);
    requestAnimationFrame(() => { overlay.classList.add("show"); const f = box.querySelector("input,select,textarea"); f && f.focus(); f && f.select && f.select(); });
    overlay.close = close;
  });
}

export function promptText(title, value = "", label = "", placeholder = "") {
  const input = h("input", { class: "input block", value, placeholder, type: "text" });
  const p = modal({
    title, content: h("div", { class: "form" }, label ? h("label", {}, label) : null, input),
    buttons: [{ label: "Cancel", value: null }, { label: "Save", kind: "primary", onclick: () => input.value }],
  });
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") input.closest(".modal")?.querySelector(".btn.primary")?.click(); });
  return p;
}

export async function confirmBox(title, text, okLabel = "Delete") {
  const r = await modal({
    title, content: h("p", { class: "muted" }, text),
    buttons: [{ label: "Cancel", value: false }, { label: okLabel, kind: "danger", value: true }],
  });
  return r === true;
}
