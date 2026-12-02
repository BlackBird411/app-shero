"use strict";
// The Registrations page. Shared helpers (h, $, toast, go, showLogin) live in app.js; rules in reg-logic.js.

const L = RegLogic;
const STALE_MS = 2 * 60 * 1000; // marks are checked against data no older than this

const freshState = (epoch) => ({
  epoch, model: null, fetchedAt: "", filters: L.emptyFilters(), sortKey: "date", sortDir: -1,
  limit: 200, selected: new Set(), anchor: null, busy: false,
});
let R = freshState(0);

const onRegistrations = () => current === "registrations" && !$("shell").hidden;
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const button = (text, onclick, cls = "btn line sm", attrs = {}) => h("button", { class: cls, type: "button", onclick, ...attrs }, text);

// Called on sign-out and lock: drop every trace of the rows from the window.
function resetRegistrations() {
  R = freshState(R.epoch + 1);
  closeMenu();
  ["confirm", "progress", "detail"].forEach((id) => { $(id).close(); $(id).replaceChildren(); });
}

/* ---------- loading and unlocking ---------- */
async function loadRows(arg) {
  const epoch = R.epoch;
  const res = await window.api.responsesLoad(arg);
  if (epoch !== R.epoch) return { ok: false, stale: true };
  if (res.ok) {
    R.model = L.prepare(res.data.rows);
    R.fetchedAt = res.data.fetchedAt;
  }
  return res;
}

// Shows the right screen for a failed request.
function loadFailed(res) {
  if (res.stale) return;
  if (res.code === "auth") return showLogin("The board password changed. Sign in again.");
  if (res.code === "resp_auth") {
    resetRegistrations();
    if (onRegistrations()) renderUnlock(res.error);
    return;
  }
  toast(res.error, true);
  if (onRegistrations() && !R.model) {
    $("view").replaceChildren(h("div", { class: "card" }, h("p", { class: "err" }, res.error),
      button("Try again", () => go("registrations"), "btn")));
  }
}

async function renderRegistrations() {
  const mine = renderId;
  if (R.model) { drawPage(); return; }
  const state = await window.api.responsesState();
  if (mine !== renderId) return;
  if (!state.ok || !state.data.ready) return renderUnlock(state.ok ? "" : state.error);
  $("view").replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" }));
  const res = await loadRows({});
  if (mine !== renderId) return;
  if (res.ok) drawPage(); else loadFailed(res);
}

function renderUnlock(message) {
  $("actions").replaceChildren();
  const pw = h("input", { type: "password", id: "rpw", required: "", autocomplete: "off" });
  const remember = h("input", { type: "checkbox", disabled: canRemember ? false : "" });
  const err = h("p", { class: "err", role: "alert" }, message || "");
  const submit = h("button", { class: "btn", type: "submit" }, "Open registrations");
  $("view").replaceChildren(h("form", {
    class: "card unlock",
    onsubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      err.textContent = "";
      const mine = renderId;
      const res = await loadRows({ password: pw.value, remember: remember.checked });
      submit.disabled = false;
      if (res.ok) { if (mine === renderId) drawPage(); }
      else if (res.code === "auth") loadFailed(res);
      else if (!res.stale) { err.textContent = res.error; pw.select(); }
    },
  },
    h("h2", {}, "Responses password"),
    h("p", { class: "muted" }, "The same one you type on the website's Responses tab. Several wrong tries lock it for 15 minutes."),
    pw,
    h("label", { class: "check" }, remember, "Remember it on this laptop (encrypted by Windows)"),
    submit, err));
  pw.focus();
}

async function refreshRegistrations() {
  if (!R.model) return go("registrations");
  const res = await loadRows({ force: true });
  if (!res.ok) return loadFailed(res);
  if (onRegistrations()) drawPage();
  toast("Registrations updated");
}

async function lockRegistrations() {
  await window.api.responsesLock();
  resetRegistrations();
  if (onRegistrations()) renderUnlock("Locked. The saved responses password was removed.");
}

/* ---------- the page ---------- */
const visible = () => L.filterRows(R.model, R.filters, R.sortKey, R.sortDir);
const selectedRows = () => (R.model ? visible().filter((r) => R.selected.has(r.id)) : []);

function drawPage() {
  $("actions").replaceChildren(
    h("span", { class: "muted", id: "regTime" }, "Updated " + clock(R.fetchedAt)),
    button("Refresh", refreshRegistrations, "btn line sm", { title: "Ctrl R" }),
    button("Copy emails", copyEmails),
    button("Export CSV", exportCsv, "btn sm", { title: "Ctrl E" }),
    button("Lock", lockRegistrations));
  $("view").replaceChildren(
    h("div", { class: "tiles", id: "regTiles" }),
    filterBar(),
    h("p", { class: "muted small hint" }, "Click rows to select (Shift for a range, Ctrl A for all shown). Double-click for details, right-click for actions."),
    h("div", { class: "tablewrap", id: "regTable" }),
    h("div", { id: "regMore" }),
    // floats at the bottom, so selecting a row never shifts the table under the mouse
    h("div", { class: "bulk", id: "bulk", hidden: "" }));
  drawResults();
}

function filterBar() {
  const f = R.filters;
  const changed = () => { R.limit = 200; drawResults(); };
  const field = (label, control) => h("label", { class: "fld" }, h("span", {}, label), control);
  const select = (value, options, set) => {
    const el = h("select", { onchange: () => { set(el.value); changed(); } },
      options.map(([v, text]) => h("option", { value: v }, text)));
    el.value = value;
    return el;
  };
  const input = (type, value, set, attrs) => h("input", {
    type, value, ...attrs, oninput: (e) => { set(e.target.value); changed(); },
  });

  // forget filter values that no longer exist after a refresh, so nothing is hidden by an invisible filter
  for (const k in f.cols) if (!R.model.filterCols.some((c) => c.name === k && c.options.some((o) => o.v === f.cols[k]))) delete f.cols[k];
  if (f.form && !R.model.rows.some((r) => r.form === f.form)) f.form = "";

  const forms = new Map();
  R.model.rows.forEach((r) => { if (!r.dupOld) forms.set(r.form, (forms.get(r.form) || 0) + 1); });
  const dup = h("input", { type: "checkbox", onchange: (e) => { f.dupOnly = e.target.checked; changed(); } });
  dup.checked = f.dupOnly;

  return h("div", { class: "filters", role: "search" },
    field("Search ( / )", input("search", f.q, (v) => { f.q = v; }, { id: "regSearch", placeholder: "Name, email, phone, ID number" })),
    R.model.filterCols.map((c) => field(c.name, select(f.cols[c.name] || "",
      [["", "All"], ...c.options.map((o) => [o.v, `${o.v} (${o.n})`])], (v) => { f.cols[c.name] = v; }))),
    field("Form", select(f.form, [["", "All forms"], ...[...forms].map(([k, n]) => [k, `${k} (${n})`])], (v) => { f.form = v; })),
    field("Email", select(f.status, [["", "All"], ["sent", "Sent"], ["failed", "Failed or not sent"], ["saved", "Saved only"]], (v) => { f.status = v; })),
    field("Highlight", select(f.mark, [["", "All"], ...L.COLORS.map((c) => [c, c[0].toUpperCase() + c.slice(1)]), ["any", "Any highlight"], ["none", "Not highlighted"]], (v) => { f.mark = v; })),
    field("From", input("date", f.from, (v) => { f.from = v; })),
    field("To", input("date", f.to, (v) => { f.to = v; })),
    h("label", { class: "check" }, dup, "Possible duplicates"),
    button("Clear filters", () => { R.filters = L.emptyFilters(); R.limit = 200; drawPage(); }));
}

function drawTiles() {
  const s = L.summary(R.model);
  const tile = (label, value, note, set) => h(set ? "button" : "div",
    { class: "card tile", type: set ? "button" : false, onclick: set ? () => { R.filters = { ...L.emptyFilters(), ...set }; drawPage(); } : null },
    h("div", { class: "muted" }, label), h("div", { class: "big" }, String(value)), h("div", { class: "muted small" }, note));
  const left = [s.oldDup && plural(s.oldDup, "old duplicate"), s.red && s.red + " red", s.black && s.black + " black", s.saved && s.saved + " save-only"].filter(Boolean);
  $("regTiles").replaceChildren(
    tile("Registrations", s.total, left.length ? "Not counted: " + left.join(", ") : "All forms"),
    tile("Emails sent", s.sent, s.total ? Math.round((100 * s.sent) / s.total) + "% of registrations" : ""),
    tile("Not sent", s.notSent, "Click to show", { status: "failed" }),
    tile("Possible duplicates", s.flagged, "Click to show", { dupOnly: true }));
}

function drawResults() {
  if (!onRegistrations() || !$("regTable")) return;
  const rows = visible();
  // Actions never reach rows you can't see: a filter change drops hidden rows from the selection.
  const shownIds = new Set(rows.slice(0, R.limit).map((r) => r.id));
  R.selected = new Set([...R.selected].filter((id) => shownIds.has(id)));
  drawTiles();
  drawTable(rows);
  drawBulk(rows);
}

function drawTable(rows) {
  const wrap = $("regTable");
  const scroll = { x: wrap.scrollLeft, y: wrap.scrollTop };
  const head = (key, text, sortable = true) => h("th", {},
    sortable ? button(text + (R.sortKey === key ? (R.sortDir > 0 ? " ▲" : " ▼") : ""), () => {
      if (R.sortKey === key) R.sortDir = -R.sortDir;
      else { R.sortKey = key; R.sortDir = key === "date" ? -1 : 1; }
      drawResults();
    }, "sort") : text);
  const page = rows.slice(0, R.limit);
  const all = h("input", { type: "checkbox", "aria-label": "Select all shown", onchange: () => selectAll(all.checked) });
  all.checked = page.length > 0 && page.every((r) => R.selected.has(r.id));

  const cell = (c, v) => {
    if (!v) return h("td", { class: "dim" }, "–");
    if (c.kind !== "photo") return h("td", { title: v.length > 40 ? v : false }, v);
    return h("td", {}, v.split(/,\s*(?=https?:\/\/)/).map((u, i) => (L.URL_RE.test(u)
      ? button("Photo " + (i + 1), (e) => { e.stopPropagation(); openLink(u); }, "link") : u)));
  };

  const body = page.map((r) => {
    const box = h("input", { type: "checkbox", "aria-label": "Select " + L.nameOf(R.model, r) });
    box.checked = R.selected.has(r.id);
    const flags = r.flags.concat(r.note ? [r.note] : []).join("; ");
    return h("tr", {
      class: [r.mark && "mk mk-" + r.mark, r.dupOld && "old", R.selected.has(r.id) && "sel"].filter(Boolean).join(" "),
      onclick: (e) => pick(r.id, e.shiftKey),
      ondblclick: () => openDetail(r.id),
      oncontextmenu: (e) => openMenu(e, r.id),
    },
      h("td", {}, box),
      h("td", {}, L.fmtWhen(r.at)),
      h("td", {}, r.form || "–"),
      R.model.cols.map((c) => cell(c, r.by[c.name] || "")),
      h("td", { class: r.status === "sent" || r.status === "saved" ? "" : "bad", title: r.error || false }, L.statusText(r.status)),
      h("td", { class: flags ? "flag" : "dim", title: flags || false }, flags || "–"));
  });

  wrap.replaceChildren(h("table", { class: "regs" },
    h("thead", {}, h("tr", {}, h("th", {}, all), head("date", "Registered"), head("form", "Form"),
      R.model.cols.map((c) => head(c.name, c.name, c.kind !== "photo")), head("status", "Email"), head("flags", "Flags"))),
    h("tbody", {}, body)));
  if (!rows.length) wrap.append(h("p", { class: "muted empty" }, R.model.rows.length ? "No registrations match these filters." : "No registrations yet."));
  wrap.scrollLeft = scroll.x;
  wrap.scrollTop = scroll.y;

  $("regMore").replaceChildren(
    h("span", { class: "muted" }, `Showing ${page.length} of ${rows.length}` + (rows.length !== R.model.rows.length ? ` (${R.model.rows.length} in total)` : "")),
    ...(rows.length > R.limit ? [button("Show 200 more", () => { R.limit += 200; drawResults(); })] : []));
}

function drawBulk(rows) {
  const n = R.selected.size;
  $("bulk").hidden = !n;
  if (!n) return;
  const more = rows.length > R.limit ? ` (only the ${R.limit} shown can be selected)` : "";
  $("bulk").replaceChildren(
    h("b", {}, plural(n, "selected row") + more),
    h("span", { class: "muted" }, "Highlight:"),
    ...L.COLORS.map((c) => button(c, () => mark([...R.selected], c), "swatch " + c)),
    button("Clear highlight", () => mark([...R.selected], "")),
    button("Resend QR email", () => resend([...R.selected])),
    button("Copy emails", copyEmails),
    button("Export", exportCsv),
    button("Deselect (Esc)", clearSelection));
}

/* ---------- selection ---------- */
function pick(id, range) {
  const ids = visible().slice(0, R.limit).map((r) => r.id);
  if (range && R.anchor && ids.includes(R.anchor)) {
    const [a, b] = [ids.indexOf(R.anchor), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(a, b + 1).forEach((x) => R.selected.add(x));
  } else {
    if (!R.selected.delete(id)) R.selected.add(id);
    R.anchor = id;
  }
  drawResults();
}

function selectAll(on) {
  R.selected = new Set(on ? visible().slice(0, R.limit).map((r) => r.id) : []);
  drawResults();
}
const clearSelection = () => selectAll(false);

/* ---------- right-click menu ---------- */
function closeMenu() { document.querySelector(".ctx")?.remove(); }

function openMenu(e, id) {
  e.preventDefault();
  closeMenu();
  if (!R.selected.has(id)) { R.selected = new Set([id]); R.anchor = id; drawResults(); }
  const ids = [...R.selected];
  const item = (text, run, cls) => button(text, () => { closeMenu(); run(); }, cls || "", { role: "menuitem" });
  const menu = h("div", { class: "ctx", role: "menu" },
    h("div", { class: "muted small" }, ids.length === 1 ? L.nameOf(R.model, selectedRows()[0]) : plural(ids.length, "selected row")),
    ids.length === 1 ? item("Details", () => openDetail(id)) : null,
    item("Highlight yellow", () => mark(ids, "yellow")),
    item("Highlight red (deactivates QR)", () => mark(ids, "red")),
    item("Highlight green", () => mark(ids, "green")),
    item("Highlight blue (Alumni)", () => mark(ids, "blue")),
    item("Highlight black (not counted)", () => mark(ids, "black")),
    item("Clear highlight", () => mark(ids, "")),
    item("Resend QR email", () => resend(ids)),
    item("Copy emails", copyEmails));
  document.body.append(menu);
  menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)) + "px";
  menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + "px";
}
document.addEventListener("click", closeMenu);
document.addEventListener("scroll", closeMenu, true);
window.addEventListener("resize", closeMenu);

/* ---------- dialogs ---------- */
function ask(title, lines, yes) {
  return new Promise((resolve) => {
    const d = $("confirm");
    let answer = false;
    const no = button("Cancel", () => d.close(), "btn line");
    d.replaceChildren(h("h2", {}, title), h("ul", {}, lines.map((t) => h("li", {}, t))),
      h("div", { class: "row end" }, no, button(yes, () => { answer = true; d.close(); }, "btn")));
    d.addEventListener("close", () => resolve(answer), { once: true });
    d.showModal();
    no.focus(); // Enter never confirms by accident
  });
}

// Runs fn over the rows one at a time. A single row runs quietly; several get a progress box with Stop.
async function runWithProgress(title, rows, fn) {
  if (rows.length === 1) return L.runBulk(rows, fn);
  const d = $("progress");
  const bar = h("progress", { max: rows.length, value: 0 });
  const text = h("p", {}, `0 of ${rows.length}`);
  let stop = false;
  const onClose = () => { stop = true; };
  d.replaceChildren(h("h2", {}, title), bar, text, h("div", { class: "row end" }, button("Stop", () => d.close(), "btn line")));
  d.addEventListener("close", onClose);
  d.showModal();
  const result = await L.runBulk(rows, fn, {
    shouldStop: () => stop,
    onProgress: (i, total, r) => { bar.value = i; text.textContent = `${i} of ${total}` + (r.failed ? `, ${r.failed} failed` : ""); },
  });
  d.removeEventListener("close", onClose);
  d.close();
  return result;
}

/* ---------- actions ---------- */
// One action at a time, so a double click can't send twice.
async function exclusive(fn) {
  if (R.busy) return toast("Still working on the last action…", true);
  const state = R;
  state.busy = true;
  try { await fn(); } finally { state.busy = false; }
}

const rowsById = (ids) => { const set = new Set(ids); return R.model.rows.filter((r) => set.has(r.id)); };

async function report(result, verb) {
  if (result.code === "auth" || result.code === "resp_auth") return loadFailed({ code: result.code, error: result.error });
  if (!result.failed && !result.notRun) return toast(`${verb}: ${result.done} done`);
  // Something went wrong: reload so the table shows what really happened on the server.
  const message = `${verb}: ${result.done} done, ${result.failed} failed` + (result.notRun ? `, ${result.notRun} not tried` : "") + `. ${result.error}`;
  const res = await loadRows({ force: true });
  if (res.ok) drawResults(); else loadFailed(res);
  toast(message, true);
}

function mark(ids, color) {
  return exclusive(async () => {
    // Another device may have changed marks, and leaving red or blue has real effects, so check recent data.
    if (Date.now() - Date.parse(R.fetchedAt) > STALE_MS) {
      const res = await loadRows({ force: true });
      if (!res.ok) return loadFailed(res);
      drawResults();
    }
    const rows = rowsById(ids);
    const plan = L.markPlan(rows, color);
    if (!plan.change.length) return toast("Nothing to change");
    if (plan.needsConfirm) {
      const who = plan.change.length === 1 ? L.nameOf(R.model, plan.change[0]) : plural(plan.change.length, "registration");
      const title = color ? `Highlight ${who} ${color}?` : `Clear the highlight on ${who}?`;
      if (!(await ask(title, plan.warnings.length ? plan.warnings : ["This changes " + who + "."], color ? "Highlight " + color : "Clear"))) return;
    }
    const epoch = R.epoch;
    const result = await runWithProgress("Saving highlights", plan.change, async (r) => {
      const res = await window.api.responsesMark({ id: r.id, color });
      if (res.ok) { r.mark = color; if (!color) r.note = ""; }
      return res;
    });
    if (epoch !== R.epoch) return;
    drawResults();
    await report(result, color ? "Highlight " + color : "Clear highlight");
  });
}

function resend(ids) {
  return exclusive(async () => {
    const rows = rowsById(ids);
    const { send, skipped } = L.resendPlan(rows);
    if (!send.length) return toast("Nothing to send: save-only, red and old duplicate rows are skipped.", true);
    const lines = ["Each person gets the real QR code email now."];
    if (skipped.saved) lines.push(`${skipped.saved} skipped: saved without a QR code.`);
    if (skipped.red) lines.push(`${skipped.red} skipped: red (QR deactivated).`);
    if (skipped.old) lines.push(`${skipped.old} skipped: old duplicates.`);
    if (send.length === 1 && send[0].mark === "red") lines.push("This person is red: their QR code is deactivated at the door.");
    if (send.length === 1 && send[0].dupOld) lines.push("This is an old duplicate. A newer registration exists.");
    const who = send.length === 1 ? L.nameOf(R.model, send[0]) : plural(send.length, "person").replace("persons", "people");
    if (!(await ask(`Resend the QR email to ${who}?`, lines, "Send"))) return;
    const epoch = R.epoch;
    const result = await runWithProgress("Sending emails", send, async (r) => {
      const res = await window.api.responsesResend({ id: r.id });
      if (res.ok) { r.status = "sent"; r.error = ""; }
      else if (!res.code) { r.status = "error"; r.error = res.error; }
      return res;
    });
    if (epoch !== R.epoch) return;
    drawResults();
    await report(result, "Resend");
  });
}

// Selected rows if there are any, otherwise everything matching the filters.
const targetRows = () => (R.selected.size ? selectedRows() : visible());

async function exportCsv() {
  if (!R.model) return toast("Open registrations first, then export", true);
  const rows = targetRows();
  if (!rows.length) return toast("No rows to export", true);
  const res = await window.api.saveCsv({ name: `registrations-${L.stamp(new Date()).slice(0, 10)}.csv`, text: L.toCsv(R.model, rows) });
  if (!res.ok) return toast(res.error, true);
  if (res.data) toast(`Saved ${plural(rows.length, "row")}`);
}

async function copyEmails() {
  if (!R.model) return;
  const emails = L.emailsOf(R.model, targetRows());
  if (!emails.length) return toast("No emails in these rows", true);
  const res = await window.api.copy(emails.join(", "));
  toast(res.ok ? `Copied ${plural(emails.length, "email")}` : res.error, !res.ok);
}

async function openLink(url) {
  const res = await window.api.openLink(url);
  if (!res.ok) toast(res.error, true);
}

function openDetail(id) {
  const r = R.model.rows.find((x) => x.id === id);
  if (!r) return;
  const d = $("detail");
  const act = (fn) => () => { d.close(); R.selected = new Set([id]); drawResults(); fn(); };
  const line = (label, value) => [h("dt", {}, label), h("dd", {}, value || "–")];
  d.replaceChildren(
    h("h2", {}, L.nameOf(R.model, r)),
    h("dl", {},
      line("Registered", L.stamp(r.at)),
      line("Form", r.form),
      R.model.cols.flatMap((c) => line(c.name, c.kind === "photo" && r.by[c.name]
        ? r.by[c.name].split(/,\s*(?=https?:\/\/)/).map((u, i) => (L.URL_RE.test(u) ? button("Photo " + (i + 1), () => openLink(u), "link") : u))
        : r.by[c.name])),
      line("Email", L.statusText(r.status) + (r.error ? ": " + r.error : "")),
      line("Highlight", r.mark),
      line("Flags", r.flags.concat(r.note ? [r.note] : []).join("; "))),
    h("div", { class: "row" }, L.COLORS.map((c) => button(c, act(() => mark([id], c)), "swatch " + c)),
      button("Clear highlight", act(() => mark([id], "")))),
    h("div", { class: "row end" },
      r.status === "saved" ? null : button("Resend QR email", act(() => resend([id])), "btn line"),
      button("Close", () => d.close(), "btn")));
  d.showModal();
}

/* ---------- keys (only on this page, and never while typing or in a dialog) ---------- */
document.addEventListener("keydown", (e) => {
  if (!onRegistrations() || !R.model || document.querySelector("dialog[open]")) return;
  const typing = e.target.matches("input:not([type=checkbox]), select, textarea");
  const key = e.key.toLowerCase();
  if (e.key === "Escape") { closeMenu(); if (!typing) clearSelection(); }
  else if (e.ctrlKey && key === "e") { e.preventDefault(); exportCsv(); }
  else if (typing) return;
  else if (e.ctrlKey && key === "a") { e.preventDefault(); selectAll(true); }
  else if (e.key === "/") { e.preventDefault(); $("regSearch")?.focus(); }
  else if (e.key === "Enter" && R.selected.size === 1 && !e.target.matches("button")) openDetail([...R.selected][0]);
});
