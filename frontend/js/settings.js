/* settings dialog */
import { h, api, toast } from "./util.js";
import { S, loadState, setSettings, emit } from "./state.js";
import { modal } from "./menu.js";

export const THEMES = [
  ["midnight", "Midnight", "#0f1222", "#6366f1"], ["light", "Light", "#f6f7fb", "#6366f1"], ["dracula", "Dracula", "#282a36", "#bd93f9"],
  ["nord", "Nord", "#2e3440", "#88c0d0"], ["solarized-dark", "Solarized Dark", "#002b36", "#268bd2"], ["solarized-light", "Solarized Light", "#fdf6e3", "#268bd2"],
  ["gruvbox", "Gruvbox", "#282828", "#fabd2f"], ["catppuccin", "Catppuccin", "#1e1e2e", "#cba6f7"], ["onedark", "One Dark", "#282c34", "#61afef"],
];
const ACCENTS = ["", "#6366f1", "#ec4899", "#14b8a6", "#f59e0b", "#3b82f6", "#ef4444", "#22c55e", "#a855f7"];

export function applyAppearance() {
  const s = S.settings, root = document.documentElement;
  root.dataset.theme = s.theme || "midnight";
  try { localStorage.setItem("ts.theme", root.dataset.theme); } catch {}
  if (s.accent) root.style.setProperty("--accent", s.accent); else root.style.removeProperty("--accent");
  root.classList.toggle("compact", !!s.compact);
  root.classList.toggle("no-anim", s.animations === false);
}

export function openSettings() {
  const s = S.settings;
  const set = (patch) => { setSettings(patch); applyAppearance(); };

  const themes = h("div", { class: "themes" }, THEMES.map(([id, name, bg, ac]) =>
    h("button", { class: "theme-card" + (s.theme === id ? " on" : ""), style: { background: bg }, onclick: (e) => {
      set({ theme: id });
      themes.querySelectorAll(".theme-card").forEach((c) => c.classList.toggle("on", c === e.currentTarget));
    } }, h("i", { style: { background: ac } }), h("span", { style: { color: id.includes("light") || id === "light" ? "#222" : "#eee" } }, name))));

  const accents = h("div", { class: "swatches" }, ACCENTS.map((c) =>
    h("button", { class: "acc" + ((s.accent || "") === c ? " on" : ""), title: c || "Theme default", style: { background: c || "var(--accent-theme, #888)" }, onclick: (e) => {
      set({ accent: c });
      accents.querySelectorAll(".acc").forEach((a) => a.classList.toggle("on", a === e.currentTarget));
    } }, c ? "" : "⟲")));

  const check = (key, label, hint) => h("label", { class: "opt" },
    h("input", { type: "checkbox", checked: !!(key === "animations" ? s[key] !== false : s[key]), onchange: (e) => set({ [key]: e.target.checked }) }),
    h("span", {}, label, hint ? h("small", {}, hint) : null));

  const week = h("select", { class: "input", onchange: (e) => setSettings({ week_start: Number(e.target.value) }).then(() => loadState({ quiet: true })) },
    h("option", { value: 0, selected: s.week_start === 0 }, "Monday"), h("option", { value: 6, selected: s.week_start === 6 }, "Sunday"));

  const loc = S.location || {};
  const path = h("input", { class: "input block", type: "text", value: loc.data_path || "", placeholder: "/mnt/RJ/data   or   E:\\folder" });
  const copy = h("input", { type: "checkbox", checked: true });
  const err = h("p", { class: "error", hidden: !loc.error }, loc.error || "");
  const dbLine = h("p", { class: "muted small" }, "Database file: ", h("code", {}, loc.db_path || ""));
  const apply = h("button", { class: "btn primary", onclick: async () => {
    try {
      const info = await api("POST", "/api/location", { path: path.value, copy: copy.checked });
      S.location = info;
      dbLine.replaceChildren("Database file: ", h("code", {}, info.db_path));
      err.hidden = !info.error;
      err.textContent = info.error || "";
      S.ws = 0;
      await loadState();
      toast("Data folder saved – " + (info.data_path || "default location"), "success");
    } catch (e) { toast(e.message, "error"); }
  } }, "Save folder");
  const reset = h("button", { class: "btn", onclick: () => { path.value = ""; apply.click(); } }, "Use default");

  const panes = {
    Appearance: [themes, h("label", {}, "Accent color"), accents,
      check("compact", "Compact rows", "Fit more tasks on screen"), check("animations", "Animations", "Smooth transitions and movement")],
    General: [h("label", {}, "Week starts on"), week,
      h("p", { class: "muted small" }, "Weekly tasks reset at the start of every week, daily tasks at midnight, monthly on the 1st, yearly on 1 January.")],
    Data: [h("label", {}, "Data folder"), path,
      h("label", { class: "opt" }, copy, h("span", {}, "Copy current data into the folder if it has none")),
      h("div", { class: "row-gap" }, apply, reset), err, dbLine,
      h("p", { class: "muted small" }, "The folder must exist and be writable by the user running the app service. On a system service this user is ‘todoschedule’ and /home is hidden from it – use a path like /mnt/data/todoschedule. Windows paths such as E:\\folder only work when the app runs on Windows. Leave empty for the default location.")],
    About: [h("p", { class: "muted small" }, `TodoSchedule v${S.version}`)],
  };
  const pane = h("div", { class: "settings-pane" });
  const nav = h("nav", { class: "settings-nav" });
  const show = (name) => {
    pane.replaceChildren(h("h4", {}, name), ...panes[name]);
    nav.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.textContent === name));
    try { localStorage.setItem("ts.settingsTab", name); } catch {}
  };
  Object.keys(panes).forEach((name) => nav.append(h("button", { onclick: () => show(name) }, name)));
  const last = localStorage.getItem("ts.settingsTab");
  show(panes[last] ? last : "Appearance");
  return modal({
    title: "Settings", cls: "settings",
    content: h("div", { class: "settings-wrap" }, nav, pane),
    buttons: [{ label: "Done", kind: "primary", value: true }],
  }).then(() => emit("settings", {}));
}
