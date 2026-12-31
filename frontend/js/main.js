import { $, icon } from "./util.js";
import { S, on, emit, loadState } from "./state.js";
import { initTable } from "./table.js";
import { initPins } from "./pins.js";
import { initCharts } from "./charts.js";
import { initWorkspaces } from "./workspaces.js";
import { applyAppearance, openSettings } from "./settings.js";

const app = $("#app");
const right = $("#right");
const MIN_W = 320;

function setupChrome() {
  $("#menuBtn").append(icon("menu"));
  $("#chartBtn").append(icon("chart"));
  $("#settingsBtn").append(icon("gear"));
  $("#collapseBtn").append(icon("chevron"));
  $(".logo").append(icon("check"));
  $("#settingsBtn").addEventListener("click", () => openSettings());
}

function setupSplit() {
  const saved = Number(localStorage.getItem("ts.chartW")) || Math.round(innerWidth * 0.42);
  setWidth(saved);
  const collapsed = localStorage.getItem("ts.chartCollapsed") === "1";
  app.classList.toggle("chart-collapsed", collapsed);

  const toggle = () => {
    const c = app.classList.toggle("chart-collapsed");
    localStorage.setItem("ts.chartCollapsed", c ? "1" : "0");
    if (!c) setTimeout(() => window.dispatchEvent(new Event("resize")), 350);
  };
  $("#chartBtn").addEventListener("click", toggle);
  $("#collapseBtn").addEventListener("click", (e) => { e.stopPropagation(); toggle(); });

  $("#splitter").addEventListener("pointerdown", (e) => {
    if (e.target.closest("#collapseBtn") || app.classList.contains("chart-collapsed")) return;
    e.preventDefault();
    app.classList.add("resizing");
    const move = (ev) => setWidth(innerWidth - ev.clientX);
    const up = () => {
      app.classList.remove("resizing");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      localStorage.setItem("ts.chartW", parseInt(getComputedStyle(right).getPropertyValue("--chart-w")) || MIN_W);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  });
}

function setWidth(w) {
  const max = Math.max(MIN_W, innerWidth - 360);
  right.style.setProperty("--chart-w", Math.min(max, Math.max(MIN_W, w)) + "px");
  app.style.setProperty("--chart-w", Math.min(max, Math.max(MIN_W, w)) + "px");
}

function updateName() {
  const w = S.workspaces.find((x) => x.id === S.ws);
  $("#wsName").textContent = w ? w.name : "";
  document.title = w ? `${w.name} – TodoSchedule` : "TodoSchedule";
}

async function boot() {
  setupChrome();
  setupSplit();
  on("state", () => { applyAppearance(); updateName(); });
  on("data", updateName);
  initTable();
  initPins();
  initCharts();
  initWorkspaces();
  await loadState();

  // ticks must reset when a new day/week/month starts, even if the tab stays open
  const check = () => { if (S.loadedDay !== new Date().toDateString()) { if (!S.date) S.anchor = Date.now(); loadState({ quiet: true }); } };
  document.addEventListener("visibilitychange", () => { if (!document.hidden) check(); });
  window.addEventListener("focus", check);
  setInterval(check, 30000);
}

boot().catch((e) => console.error(e));
