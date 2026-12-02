"use strict";

const $ = (id) => document.getElementById(id);

// Builds elements with textContent only, so data from the database is never parsed as HTML.
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  e.append(...kids.flat().filter((c) => c != null && c !== false));
  return e;
}

let toastTimer;
function toast(message, bad) {
  const t = $("toast");
  t.textContent = message;
  t.className = "show" + (bad ? " bad" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ""; }, 3500);
}

const PAGES = [
  { id: "overview", title: "Overview" },
  { id: "registrations", title: "Registrations" },
  { id: "club", title: "Club" },
  { id: "website", title: "Website" },
  { id: "event", title: "Event day & mail", step: 5 },
  { id: "chat", title: "Chat & stats" },
  { id: "settings", title: "Settings" },
];

let current = "overview";
let canRemember = false;
let appVersion = "";
let renderId = 0; // lets a slow response notice that the user already moved on

/* ---------- session ---------- */
function showLogin(message) {
  resetRegistrations();
  Club.reset();
  Site.reset();
  Chat.reset();
  Mail.reset();
  $("view").replaceChildren();
  $("shell").hidden = true;
  $("login").hidden = false;
  $("palette").close();
  $("loginErr").textContent = message || "";
  $("pw").value = "";
  $("pw").focus();
}

function showShell() {
  $("login").hidden = true;
  $("shell").hidden = false;
  go("overview");
  checkHealth();
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginBtn").disabled = true;
  $("loginErr").textContent = "";
  const res = await window.api.login({ password: $("pw").value, remember: $("remember").checked });
  $("loginBtn").disabled = false;
  if (res.ok) showShell();
  else $("loginErr").textContent = res.error;
});

async function signOut() {
  if (Site.isDirty() && !(await Site.confirmLeave())) return;
  await window.api.logout();
  showLogin();
}

/* ---------- navigation ---------- */
function go(id, force) {
  // Leaving the Website page with unsaved edits asks first.
  if (!force && current === "website" && id !== "website" && Site.isDirty()) {
    Site.confirmLeave().then((ok) => { if (ok) go(id, true); });
    return;
  }
  current = id;
  renderId += 1;
  closeMenu();
  const page = PAGES.find((p) => p.id === id);
  $("title").textContent = page.title;
  $("actions").replaceChildren();
  $("view").replaceChildren();
  $("nav").replaceChildren(...PAGES.map((p) =>
    h("button", { type: "button", "aria-current": p.id === id ? "page" : false, onclick: () => go(p.id) },
      p.title, p.step ? h("small", {}, "step " + p.step) : null)));
  if (id === "overview") renderOverview(false);
  else if (id === "registrations") renderRegistrations();
  else if (id === "club") Club.render();
  else if (id === "website") Site.render();
  else if (id === "event") Mail.render();
  else if (id === "chat") Chat.render();
  else if (id === "settings") renderSettings();
  else renderComing(page);
}

async function openSite(page) {
  const res = await window.api.openSite(page);
  if (!res.ok) toast(res.error, true);
}

function renderComing(page) {
  $("view").replaceChildren(h("div", { class: "card" },
    h("h2", {}, "Coming in step " + page.step),
    h("p", {}, page.will),
    h("button", { class: "btn line", type: "button", onclick: () => openSite(page.web) }, "Open the web version for now")));
}

/* ---------- overview ---------- */
async function renderOverview(force) {
  const mine = ++renderId;
  const view = $("view");
  if (!view.querySelector(".tiles")) view.replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" }));
  const btn = h("button", { class: "btn line", type: "button", disabled: "", onclick: () => renderOverview(true) }, "Refreshing…");
  $("actions").replaceChildren(btn);

  const res = await window.api.overview({ force });
  if (mine !== renderId) return;
  btn.disabled = false;
  btn.textContent = "Refresh";
  if (!res.ok) {
    if (res.code === "auth") return showLogin("The board password changed. Sign in again.");
    toast(res.error, true);
    if (!view.querySelector(".tiles")) view.replaceChildren(h("p", { class: "err" }, res.error));
    return;
  }
  const d = res.data;
  const time = new Date(d.fetchedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  $("actions").prepend(h("span", { class: "muted" }, (d.offline ? "Offline, showing data from " : "Updated ") + time));

  const today = d.days[d.days.length - 1];
  const tile = (label, value) => h("div", { class: "card" }, h("div", { class: "muted" }, label), h("div", { class: "big" }, String(value)));
  view.replaceChildren(
    h("div", { class: "tiles" },
      tile("Visits today", today.visits),
      tile("Unique visitors today", today.uniques),
      tile("Registrations today", today.registrations),
      tile("Maintenance mode", d.maintenance ? "ON" : "Off")),
    chartCard("Visits, last 14 days", d.days, "visits"),
    chartCard("Registrations, last 14 days", d.days, "registrations"),
    formsCard(d.forms));
}

function chartCard(label, days, key) {
  const NS = "http://www.w3.org/2000/svg";
  const max = Math.max(1, ...days.map((d) => d[key]));
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", "chart");
  svg.setAttribute("viewBox", `0 0 ${days.length * 40} 100`);
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", label);
  days.forEach((d, i) => {
    const height = d[key] ? Math.max(2, (d[key] / max) * 100) : 0;
    const rect = document.createElementNS(NS, "rect");
    for (const [k, v] of Object.entries({ x: i * 40 + 6, y: 100 - height, width: 28, height })) rect.setAttribute(k, v);
    const tip = document.createElementNS(NS, "title");
    tip.textContent = `${d.day}: ${d[key]}`;
    rect.append(tip);
    svg.append(rect);
  });
  const total = days.reduce((n, d) => n + d[key], 0);
  return h("div", { class: "card" },
    h("h2", {}, `${label} (total ${total}, busiest day ${Math.max(...days.map((d) => d[key]))})`),
    svg,
    h("div", { class: "axis" }, h("span", {}, days[0].day), h("span", {}, days[days.length - 1].day)));
}

function formsCard(forms) {
  const body = forms.length
    ? h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Form"), h("th", {}, "Status"), h("th", {}, "Used / limit"))),
        h("tbody", {}, forms.map((f) => h("tr", {},
          h("td", {}, f.title),
          h("td", {}, h("span", { class: "pill " + f.status }, f.status)),
          h("td", {}, f.limit ? `${f.count} / ${f.limit}` : "no limit")))))
    : h("p", { class: "muted" }, "No registration forms on the website yet.");
  return h("div", { class: "card" }, h("h2", {}, "Registration forms"), body);
}

/* ---------- settings ---------- */
async function renderSettings() {
  const mine = renderId;
  const res = await window.api.remembered();
  if (mine !== renderId) return;
  const remembered = res.ok && res.data;
  $("view").replaceChildren(
    h("div", { class: "card" },
      h("h2", {}, "Sign-in"),
      h("p", {}, remembered ? "Your password is saved on this laptop, encrypted by Windows."
        : canRemember ? "Your password is not saved. You will be asked next time."
        : "This computer can't encrypt passwords, so they are never saved."),
      h("div", { class: "row" },
        h("button", { class: "btn line", type: "button", disabled: remembered ? false : "",
          onclick: async () => { await window.api.forget(); toast("Saved password removed"); go("settings"); } }, "Forget saved password"),
        h("button", { class: "btn", type: "button", onclick: signOut }, "Sign out"))),
    h("div", { class: "card" },
      h("h2", {}, "Website"),
      h("div", { class: "row" }, [["site", "Open site"], ["edit", "Edit mode"], ["analytics", "Analytics"], ["club", "Club"], ["chat", "Chat"]]
        .map(([page, label]) => h("button", { class: "btn line", type: "button", onclick: () => openSite(page) }, label)))),
    h("p", { class: "muted" }, "Version " + appVersion));
}

/* ---------- connection status ---------- */
async function checkHealth() {
  const line = (name, s) => h("div", { title: s && s.error ? s.error : "Click to check again" },
    h("span", { class: "dot" + (s ? (s.ok ? " ok" : " bad") : "") }),
    name + (s ? (s.ok ? ` · ${s.ms} ms` : " · offline") : " · checking"));
  $("status").replaceChildren(line("Website data"), line("Event scanner"));
  const res = await window.api.health();
  if (res.ok) $("status").replaceChildren(line("Website data", res.data.team), line("Event scanner", res.data.scanner));
}
$("status").addEventListener("click", checkHealth);

/* ---------- command palette ---------- */
function commands() {
  return [
    ...PAGES.map((p, i) => ({ name: "Go to " + p.title, key: "Ctrl " + (i + 1), run: () => go(p.id) })),
    { name: "Refresh overview", run: () => { go("overview"); renderOverview(true); } },
    { name: "Search registrations", run: () => { go("registrations"); $("regSearch")?.focus(); } },
    { name: "Show registrations with unsent emails", run: () => showRegistrations({ status: "failed" }) },
    { name: "Show possible duplicate registrations", run: () => showRegistrations({ dupOnly: true }) },
    { name: "Refresh registrations", run: () => { go("registrations"); if (R.model) refreshRegistrations(); } },
    { name: "Export registrations to CSV", run: () => { go("registrations"); exportCsv(); } },
    { name: "Lock registrations", run: lockRegistrations },
    { name: "Club: add a member", run: () => Club.addMember() },
    { name: "Club: refresh", run: () => { go("club"); Club.refresh(); } },
    { name: "Club: events and attendance", run: () => Club.show("events") },
    { name: "Club: awards", run: () => Club.show("awards") },
    { name: "Club: warnings", run: () => Club.show("warnings") },
    { name: "Club: committees and positions", run: () => Club.show("committees") },
    { name: "Club: accounts and permissions", run: () => Club.show("accounts") },
    { name: "Website: save changes", key: "Ctrl S", run: () => { go("website"); Site.save(); } },
    { name: "Website: maintenance mode on or off", run: () => { go("website"); Site.toggleMaintenance(); } },
    { name: "Website: backups and restore", run: () => { go("website"); Site.openBackups(); } },
    { name: "Website: reload from the live site", run: () => { go("website"); Site.refresh(); } },
    ...SiteLogic.SECTIONS.map((sec) => ({ name: "Website: edit " + sec.title, run: () => Site.show(sec.id) })),
    { name: "Mail: open inbox and compose", run: () => { go("event"); Mail.show("inbox"); } },
    { name: "Mail: compose email", run: () => { go("event"); Mail.show("compose"); } },
    { name: "Chat: channels and access", run: () => Chat.show("channels") },
    { name: "Chat: new channel", run: () => Chat.newChannel() },
    { name: "Chat: muted members and PIN resets", run: () => Chat.show("people") },
    { name: "Chat: find a member to mute or reset a PIN", run: () => Chat.findMember() },
    { name: "Chat: visits and registrations", run: () => Chat.show("visits") },
    { name: "Chat: change log", run: () => Chat.show("logs") },
    { name: "Chat: refresh", run: () => { go("chat"); Chat.refresh(); } },
    { name: "Check connection", run: checkHealth },
    { name: "Open website", run: () => openSite("site") },
    { name: "Open website edit mode", run: () => openSite("edit") },
    { name: "Open analytics page", run: () => openSite("analytics") },
    { name: "Open club management page", run: () => openSite("club") },
    { name: "Open TEDxBird chat", run: () => openSite("chat") },
    { name: "Sign out", run: signOut },
  ];
}

function showRegistrations(filters) {
  R.filters = { ...RegLogic.emptyFilters(), ...filters };
  R.selected.clear();
  go("registrations");
}

let matches = [];
let selected = 0;

function drawPalette() {
  const words = $("paletteInput").value.toLowerCase().split(/\s+/).filter(Boolean);
  matches = commands().filter((c) => words.every((w) => c.name.toLowerCase().includes(w)));
  const typed = $("paletteInput").value.trim();
  if (typed) {
    matches.push({ name: `Find “${typed}” in registrations`, run: () => showRegistrations({ q: typed }) });
    matches.push({ name: `Find “${typed}” in club members`, run: () => Club.search(typed) });
  }
  selected = Math.min(selected, Math.max(0, matches.length - 1));
  $("paletteList").replaceChildren(...matches.map((c, i) =>
    h("li", { role: "option", "aria-selected": i === selected ? "true" : "false", onclick: () => runCommand(c) },
      h("span", {}, c.name), c.key ? h("kbd", {}, c.key) : null)));
  $("paletteList").children[selected]?.scrollIntoView({ block: "nearest" });
}

function openPalette() {
  $("paletteInput").value = "";
  selected = 0;
  drawPalette();
  $("palette").showModal();
  $("paletteInput").focus();
}

function runCommand(c) {
  $("palette").close();
  c.run();
}

$("openPalette").addEventListener("click", openPalette);
$("paletteInput").addEventListener("input", () => { selected = 0; drawPalette(); });
$("paletteInput").addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const step = e.key === "ArrowDown" ? 1 : -1;
    selected = (selected + step + matches.length) % Math.max(1, matches.length);
    drawPalette();
  } else if (e.key === "Enter" && matches[selected]) {
    e.preventDefault();
    runCommand(matches[selected]);
  }
});

document.addEventListener("keydown", (e) => {
  if ($("shell").hidden || !e.ctrlKey) return;
  if (document.querySelector("dialog[open]:not(#palette)")) return;
  const key = e.key.toLowerCase();
  const n = Number(e.key);
  if (key === "k") { e.preventDefault(); $("palette").open ? $("palette").close() : openPalette(); }
  else if (key === "r") {
    e.preventDefault();
    if (current === "registrations") refreshRegistrations();
    else if (current === "club") Club.refresh();
    else if (current === "website") Site.refresh();
    else if (current === "chat") Chat.refresh();
    else if (current === "event") Mail.refresh();
    else { go("overview"); renderOverview(true); }
  }
  else if (key === "s" && current === "website") { e.preventDefault(); Site.save(); }
  else if (n >= 1 && n <= PAGES.length) { e.preventDefault(); $("palette").close(); go(PAGES[n - 1].id); }
});

// Closing the window with unsaved website edits: the main process asks the person (see will-prevent-unload).
window.addEventListener("beforeunload", (e) => { if (Site.isDirty()) e.returnValue = false; });

/* ---------- start ---------- */
(async function () {
  const res = await window.api.start();
  if (!res.ok) return showLogin(res.error);
  canRemember = res.data.canRemember;
  appVersion = res.data.version;
  $("remember").checked = canRemember;
  $("remember").disabled = !canRemember;
  if (res.data.signedIn) showShell();
  else showLogin();
})();
