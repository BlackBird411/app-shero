"use strict";
// The Club page. Shared helpers (h, $, toast, go, showLogin, button, ask, plural, clock, runWithProgress, closeMenu)
// live in app.js and registrations.js; the rules live in club-logic.js. Everything here is wrapped in Club,
// so none of its names can clash with the Registrations page.

const Club = (() => {
  const CL = ClubLogic;
  const TABS = [["members", "Members"], ["committees", "Committees & positions"], ["awards", "Awards"], ["events", "Events & attendance"], ["warnings", "Warnings"], ["accounts", "Accounts"]];
  const STALE_MS = 10 * 60 * 1000; // opening the page again after this long reloads in the background
  const WARN_NEEDS = "A reason is required.";

  const fresh = (epoch) => ({
    epoch, model: null, fetchedAt: "", tab: "members", f: CL.emptyFilters(), sortKey: "name", sortDir: 1,
    limit: 300, selected: new Set(), anchor: null, busy: false, accounts: null, warnFilter: "active", warnQ: "",
  });
  let K = fresh(0);
  let panelTok = 0;

  // One request id per create attempt: pressing a button again after a network error never makes a second copy.
  const rids = new Map();
  const rid = (k) => { if (!rids.has(k)) rids.set(k, crypto.randomUUID()); return rids.get(k); };
  const ridDone = (k) => rids.delete(k);

  const M = () => K.model;
  const active = () => current === "club" && !$("shell").hidden;
  const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
  const fmtDate = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }); };
  const upsert = (list, row) => { const i = list.findIndex((x) => x.id === row.id); if (i >= 0) Object.assign(list[i], row); else list.push(row); };
  const opt = ([v, t]) => h("option", { value: v }, t);
  const COLOR_RE = /^#[0-9a-f]{6}$/i;

  function reset() {
    K = fresh(K.epoch + 1);
    rids.clear();
    const d = $("panel");
    d.close();
    d.replaceChildren();
  }

  /* ---------- requests ---------- */
  async function call(op, d) {
    const epoch = K.epoch;
    const res = await window.api.clubOp({ op, d });
    if (epoch !== K.epoch) return { ok: false, stale: true, error: "Locked." };
    if (!res.ok && res.code === "auth") { showLogin("The board password changed. Sign in again."); return { ...res, stale: true }; }
    return res;
  }

  async function load() {
    const epoch = K.epoch;
    const res = await window.api.clubLoad({});
    if (epoch !== K.epoch) return false;
    if (!res.ok) {
      if (res.code === "auth") { showLogin("The board password changed. Sign in again."); return false; }
      toast(res.error, true);
      if (active() && !K.model) $("view").replaceChildren(h("div", { class: "card" }, h("p", { class: "err" }, res.error), button("Try again", () => go("club"), "btn")));
      return false;
    }
    if (res.data.raw.role !== "board") {
      if (active()) $("view").replaceChildren(h("div", { class: "card" }, h("p", { class: "err" }, "This page needs the board password, and the server did not accept it as the board.")));
      return false;
    }
    K.model = CL.prepare(res.data.raw);
    K.fetchedAt = res.data.fetchedAt;
    K.selected = new Set([...K.selected].filter((id) => K.model.mem.has(id)));
    return true;
  }

  async function render() {
    const mine = renderId;
    if (K.model && Date.now() - Date.parse(K.fetchedAt) < STALE_MS) return draw();
    if (K.model) { draw(); if (await load() && mine === renderId && active()) draw(); return; } // old data: show it, then update
    $("view").replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" }));
    const ok = await load();
    if (mine === renderId && ok) draw();
  }

  async function refresh() {
    if (!K.model) return go("club");
    if (!(await load())) return;
    K.accounts = null;
    if (active()) { draw(); toast("Club data updated"); }
  }

  // After something went wrong part-way, show what the server really has.
  async function resync() {
    if (await load() && active()) draw();
  }

  /* ---------- dialogs ---------- */
  function panel(title, content, wide) {
    const d = $("panel");
    if (d.open) d.close();
    const tok = String(++panelTok);
    d.dataset.tok = tok;
    d.className = wide ? "wide" : "";
    // close fires a moment later: only wipe if nothing newer was opened in between
    d.onclose = () => { if (!d.open && d.dataset.tok === tok) d.replaceChildren(); };
    d.replaceChildren(h("h2", {}, title), ...content);
    d.showModal();
    return d;
  }
  const closePanel = () => { const d = $("panel"); d.close(); d.replaceChildren(); };

  const fil = (label, control) => h("label", { class: "fld" }, h("span", {}, label), control);
  const field = (label, control, hint) => h("label", { class: "fld wide" }, h("span", {}, label), control, hint ? h("small", { class: "muted" }, hint) : null);

  // A small form in a dialog. onSubmit(values) returns an error message to show inside it, or nothing when it worked.
  function formDialog({ title, note, fields, yes, danger, onSubmit, wide }) {
    const inputs = {};
    const err = h("p", { class: "err", role: "alert" });
    const rows = fields.map((f) => {
      let el;
      if (f.type === "select") el = h("select", {}, f.options.map(opt));
      else if (f.type === "textarea") el = h("textarea", { rows: String(f.rows || 4), placeholder: f.ph || "" });
      else el = h("input", { type: f.type || "text", placeholder: f.ph || "", maxlength: f.max ? String(f.max) : false, min: f.min ?? false, max: f.type === "number" ? f.maxNum : false });
      el.value = f.value ?? "";
      inputs[f.key] = el;
      return field(f.label, el, f.hint);
    });
    const go = h("button", { class: danger ? "btn warn" : "btn", type: "submit" }, yes || "Save");
    const form = h("form", {
      autocomplete: "off",
      onsubmit: async (e) => {
        e.preventDefault();
        const values = {};
        for (const f of fields) {
          values[f.key] = inputs[f.key].value.trim();
          if (f.required && !values[f.key]) { err.textContent = f.required === true ? f.label + " is required." : f.required; inputs[f.key].focus(); return; }
        }
        go.disabled = true;
        err.textContent = "";
        const epoch = K.epoch;
        const msg = await onSubmit(values);
        if (epoch !== K.epoch) return;
        go.disabled = false;
        if (msg) err.textContent = msg; else closePanel();
      },
    }, note ? h("p", { class: "muted" }, note) : null, ...rows, err,
      h("div", { class: "row end" }, button("Cancel", closePanel, "btn line"), go));
    panel(title, [form], wide);
    (form.querySelector("input, textarea, select") || go).focus();
    return inputs;
  }

  const msgOf = (res) => (res.stale ? "Locked." : res.error);

  /* ---------- page frame ---------- */
  function draw() {
    $("actions").replaceChildren(
      h("span", { class: "muted" }, "Updated " + clock(K.fetchedAt)),
      button("Refresh", refresh, "btn line sm", { title: "Ctrl R" }));
    $("view").replaceChildren(
      h("div", { class: "tabs", role: "tablist" }, TABS.map(([id, text]) =>
        h("button", { type: "button", role: "tab", "aria-selected": K.tab === id ? "true" : "false", onclick: () => { K.tab = id; draw(); } }, text))),
      h("div", { id: "clubBody" }));
    drawTab();
  }

  function drawTab() {
    closeMenu();
    const host = $("clubBody");
    host.replaceChildren();
    ({ members: tabMembers, committees: tabCommittees, awards: tabAwards, events: tabEvents, warnings: tabWarnings, accounts: tabAccounts })[K.tab](host);
  }

  function showTab(tab, patch) {
    K.tab = tab;
    if (patch) Object.assign(K, patch);
    go("club");
  }

  /* ================= members ================= */
  const visible = () => CL.filterMembers(M(), K.f, K.sortKey, K.sortDir);
  const picked = () => [...K.selected].map((id) => M().mem.get(id)).filter(Boolean);

  function tabMembers(host) {
    const f = K.f;
    const changed = () => { K.limit = 300; drawList(); };
    const sel = (value, options, set) => {
      const el = h("select", { onchange: () => { set(el.value); changed(); } }, options.map(opt));
      el.value = value;
      return el;
    };
    host.append(
      h("div", { class: "tiles", id: "mTiles" }),
      h("div", { class: "filters", role: "search" },
        fil("Search ( / )", h("input", { type: "search", id: "mSearch", value: f.q, placeholder: "Name, position, committee, ID", oninput: (e) => { f.q = e.target.value; changed(); } })),
        fil("Committee", sel(f.committee, [["", "All"], ["none", "No committee"], ...M().committees.map((c) => [c.id, c.name])], (v) => { f.committee = v; })),
        fil("Status", sel(f.status, [["active", "Active"], ["terminated", "Terminated"], ["", "All"]], (v) => { f.status = v; })),
        fil("Visibility", sel(f.hidden, [["", "All"], ["visible", "Visible"], ["hidden", "Hidden"]], (v) => { f.hidden = v; })),
        button("Clear filters", () => { K.f = CL.emptyFilters(); K.limit = 300; drawTab(); }),
        button("Add member", () => memberDialog(null), "btn sm"),
        button("Bulk add…", bulkAddDialog, "btn line sm"),
        button("Export CSV", exportMembers, "btn line sm")),
      h("p", { class: "muted small hint" }, "Click rows to select (Shift for a range, Ctrl A for all shown). Double-click to edit, right-click for actions."),
      h("div", { class: "tablewrap", id: "mTable" }),
      h("div", { id: "mMore" }),
      h("div", { class: "bulk", id: "clubBulk", hidden: "" }));
    drawList();
  }

  function drawList() {
    if (!active() || !$("mTable")) return;
    const m = M();
    const rows = visible();
    const shown = new Set(rows.slice(0, K.limit).map((r) => r.id));
    K.selected = new Set([...K.selected].filter((id) => shown.has(id))); // actions never reach rows you can't see
    const s = CL.summary(m);
    const tile = (label, value, note) => h("div", { class: "card" }, h("div", { class: "muted" }, label), h("div", { class: "big" }, String(value)), h("div", { class: "muted small" }, note));
    $("mTiles").replaceChildren(
      tile("Active members", s.active, s.terminated + " terminated"),
      tile("Committees", s.committees, m.positions.length + " positions"),
      tile("With a warning", s.warned, "active warnings only"),
      tile("Hidden", s.hidden, "not shown to members"));

    const head = (key, text) => h("th", {}, button(text + (K.sortKey === key ? (K.sortDir > 0 ? " ▲" : " ▼") : ""), () => {
      if (K.sortKey === key) K.sortDir = -K.sortDir; else { K.sortKey = key; K.sortDir = key === "points" ? -1 : 1; }
      drawList();
    }, "sort"));
    const page = rows.slice(0, K.limit);
    const all = h("input", { type: "checkbox", "aria-label": "Select all shown", onchange: () => selectAll(all.checked) });
    all.checked = page.length > 0 && page.every((r) => K.selected.has(r.id));
    const body = page.map((r) => {
      const box = h("input", { type: "checkbox", "aria-label": "Select " + r.name });
      box.checked = K.selected.has(r.id);
      return h("tr", {
        class: [K.selected.has(r.id) && "sel", !CL.isActive(r) && "old"].filter(Boolean).join(" "),
        onclick: (e) => pick(r.id, e.shiftKey),
        ondblclick: () => memberDialog(r.id),
        oncontextmenu: (e) => memberMenu(e, r.id),
      },
        h("td", {}, box),
        h("td", {}, r.name, r.hidden ? h("span", { class: "pill" }, "hidden") : null),
        h("td", {}, CL.comName(m, r.committee_id)),
        h("td", {}, CL.roleLabel(m, r)),
        h("td", {}, String(m.points.get(r.id) || 0)),
        h("td", {}, String((m.grantsBy.get(r.id) || []).length || "")),
        h("td", { class: (m.warnBy.get(r.id) || []).length ? "bad" : "" }, String((m.warnBy.get(r.id) || []).length || "")),
        h("td", { class: CL.isActive(r) ? "" : "bad", title: r.termination_reason || false }, CL.isActive(r) ? "Active" : "Terminated"));
    });
    $("mTable").replaceChildren(h("table", { class: "regs" },
      h("thead", {}, h("tr", {}, h("th", {}, all), head("name", "Name"), head("committee", "Committee"), head("role", "Position"),
        head("points", "Points"), head("awards", "Awards"), head("warnings", "Warnings"), head("status", "Status"))),
      h("tbody", {}, body)));
    if (!rows.length) $("mTable").append(h("p", { class: "muted empty" }, m.members.length ? "No members match these filters." : "No members yet. Use Add member or Bulk add."));
    $("mMore").replaceChildren(
      h("span", { class: "muted" }, `Showing ${page.length} of ${rows.length}` + (rows.length !== m.members.length ? ` (${m.members.length} in total)` : "")),
      ...(rows.length > K.limit ? [button("Show 300 more", () => { K.limit += 300; drawList(); })] : []));
    drawBulk(rows);
  }

  function drawBulk(rows) {
    const n = K.selected.size;
    $("clubBulk").hidden = !n;
    if (!n) return;
    const ids = () => [...K.selected];
    $("clubBulk").replaceChildren(
      h("b", {}, plural(n, "member") + " selected"),
      button("Move…", () => moveDialog(ids())),
      button("Position…", () => positionDialog(ids())),
      button("Give award…", () => awardDialog(ids())),
      button("Warn…", () => warnDialog(ids())),
      button("Terminate…", () => terminateDialog(ids())),
      button("Reinstate", () => reinstate(ids())),
      button("Hide", () => hide(ids(), true)),
      button("Unhide", () => hide(ids(), false)),
      button("Delete…", () => deleteMembers(ids()), "btn line sm bad"),
      button("Export", exportMembers),
      button("Deselect (Esc)", () => selectAll(false)));
  }

  function pick(id, range) {
    const ids = visible().slice(0, K.limit).map((r) => r.id);
    if (range && K.anchor && ids.includes(K.anchor)) {
      const [a, b] = [ids.indexOf(K.anchor), ids.indexOf(id)].sort((x, y) => x - y);
      ids.slice(a, b + 1).forEach((x) => K.selected.add(x));
    } else {
      if (!K.selected.delete(id)) K.selected.add(id);
      K.anchor = id;
    }
    drawList();
  }
  function selectAll(on) {
    K.selected = new Set(on ? visible().slice(0, K.limit).map((r) => r.id) : []);
    drawList();
  }

  function memberMenu(e, id) {
    e.preventDefault();
    closeMenu();
    if (!K.selected.has(id)) { K.selected = new Set([id]); K.anchor = id; drawList(); }
    const ids = [...K.selected];
    const item = (text, run) => button(text, () => { closeMenu(); run(); }, "", { role: "menuitem" });
    const menu = h("div", { class: "ctx", role: "menu" },
      h("div", { class: "muted small" }, ids.length === 1 ? M().mem.get(ids[0]).name : plural(ids.length, "member")),
      ids.length === 1 ? item("Edit…", () => memberDialog(ids[0])) : null,
      item("Move to committee…", () => moveDialog(ids)),
      item("Set position…", () => positionDialog(ids)),
      item("Give award…", () => awardDialog(ids)),
      item("Warn…", () => warnDialog(ids)),
      item("Terminate…", () => terminateDialog(ids)),
      item("Reinstate", () => reinstate(ids)),
      item("Hide", () => hide(ids, true)),
      item("Unhide", () => hide(ids, false)),
      item("Delete…", () => deleteMembers(ids)));
    document.body.append(menu);
    menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + "px";
  }

  async function exportMembers() {
    if (!K.model) return;
    const rows = K.selected.size ? picked() : visible();
    if (!rows.length) return toast("No members to export", true);
    const res = await window.api.saveCsv({ name: `club-members-${today()}.csv`, text: CL.membersCsv(M(), rows) });
    if (!res.ok) return toast(res.error, true);
    if (res.data) toast("Saved " + plural(rows.length, "member"));
  }

  /* ---------- running one action over many members ---------- */
  async function exclusive(fn) {
    if (K.busy) return toast("Still working on the last action…", true);
    const state = K;
    state.busy = true;
    try { await fn(); } finally { state.busy = false; }
  }

  // fn(member) -> { ok, error, code }. Several members get a progress box with Stop; a single one runs quietly.
  function eachMember(title, verb, ms, fn) {
    return exclusive(async () => {
      const epoch = K.epoch;
      const result = await runWithProgress(title, ms, fn);
      if (epoch !== K.epoch) return;
      CL.reindex(M());
      drawList();
      if (!result.failed && !result.notRun) return toast(`${verb}: ${result.done} done`);
      await resync();
      toast(`${verb}: ${result.done} done, ${result.failed} failed` + (result.notRun ? `, ${result.notRun} not tried` : "") + `. ${result.error}`, true);
    });
  }

  const editStep = (body, after) => async (m) => {
    const res = await call("member_edit", { id: m.id, ...body(m) });
    if (res.ok) { Object.assign(m, res.data); if (after) after(m); }
    return res;
  };

  function moveDialog(ids) {
    const ms = picked().filter((m) => ids.includes(m.id));
    formDialog({
      title: "Move " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")),
      note: "A position that the new committee doesn't have is cleared by the server.",
      fields: [{ key: "to", label: "Committee", type: "select", options: [["", "No committee"], ...M().committees.map((c) => [c.id, c.name])] }],
      yes: "Move",
      onSubmit: ({ to }) => {
        const todo = ms.filter((m) => (m.committee_id || "") !== to);
        if (!todo.length) return "They are already there.";
        closePanel();
        eachMember("Moving members", "Move", todo, editStep(() => ({ committee_id: to || null })));
      },
    });
  }

  function positionDialog(ids) {
    const ms = picked().filter((m) => ids.includes(m.id));
    const ok = M().positions.filter((p) => ms.every((m) => !p.committee_id || p.committee_id === (m.committee_id || null)))
      .sort((a, b) => (a.rank || 0) - (b.rank || 0));
    formDialog({
      title: "Position for " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")),
      note: ms.length > 1 ? "Only positions that fit every selected member's committee are listed." : "",
      fields: [{ key: "pos", label: "Position", type: "select", options: [["", "No position (plain member)"], ...ok.map((p) => [p.id, p.name + (p.committee_id ? " (" + CL.comName(M(), p.committee_id) + ")" : "")])] }],
      yes: "Set position",
      onSubmit: ({ pos }) => {
        closePanel();
        eachMember("Setting positions", "Set position", ms, editStep((m) => (pos ? { position_id: pos } : m.position_id ? { position_id: null } : { role: "" })));
      },
    });
  }

  function awardDialog(ids) {
    const ms = picked().filter((m) => ids.includes(m.id));
    if (!M().awards.length) return toast("Create an award first (Awards tab).", true);
    formDialog({
      title: "Give an award to " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")),
      fields: [
        { key: "award", label: "Award", type: "select", options: M().awards.map((a) => [a.id, (a.icon ? a.icon + " " : "") + a.name]) },
        { key: "note", label: "Note (optional)", max: 200 },
      ],
      yes: "Give award",
      onSubmit: async ({ award, note }) => {
        const k = "give|" + award + "|" + note + "|" + ms.map((m) => m.id).sort().join(",");
        const res = await call("award_give", { rid: rid(k), award_id: award, member_ids: ms.map((m) => m.id), note });
        if (!res.ok) return msgOf(res);
        ridDone(k);
        (res.data || []).forEach((g) => upsert(M().grants, g));
        CL.reindex(M());
        drawTabSoft();
        toast("Award given to " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")));
      },
    });
  }

  function warnDialog(ids) {
    const ms = picked().filter((m) => ids.includes(m.id) && CL.isActive(m));
    if (!ms.length) return toast("Terminated members can't be warned.", true);
    formDialog({
      title: "Warn " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")),
      fields: [{ key: "reason", label: "Reason", type: "textarea", required: WARN_NEEDS, max: 300 }],
      yes: "Give warning",
      onSubmit: ({ reason }) => {
        closePanel();
        eachMember("Giving warnings", "Warn", ms, async (m) => {
          const k = "warn|" + m.id + "|" + reason;
          const res = await call("warning_add", { rid: rid(k), member_id: m.id, reason });
          if (res.ok) { ridDone(k); upsert(M().warnings, res.data); }
          return res;
        });
      },
    });
  }

  function terminateDialog(ids) {
    const ms = picked().filter((m) => ids.includes(m.id) && CL.isActive(m));
    if (!ms.length) return toast("They are already terminated.", true);
    formDialog({
      title: "Terminate " + (ms.length === 1 ? ms[0].name : plural(ms.length, "member")),
      note: "The reason is saved on their profile. Terminated members stay on record; use Delete only to erase someone.",
      fields: [{ key: "reason", label: "Reason", type: "textarea", required: "A reason is required to terminate a member.", max: 300 }],
      yes: "Terminate", danger: true,
      onSubmit: ({ reason }) => {
        closePanel();
        eachMember("Terminating", "Terminate", ms, editStep(() => ({ status: "terminated", termination_reason: reason })));
      },
    });
  }

  async function reinstate(ids) {
    const ms = picked().filter((m) => ids.includes(m.id) && !CL.isActive(m));
    if (!ms.length) return toast("They are already active.", true);
    const who = ms.length === 1 ? ms[0].name : plural(ms.length, "member");
    if (!(await ask("Reinstate " + who + "?", ["The termination reason is cleared from the profile (the board log keeps it)."], "Reinstate"))) return;
    eachMember("Reinstating", "Reinstate", ms, editStep(() => ({ status: "active" })));
  }

  function hide(ids, on) {
    const ms = picked().filter((m) => ids.includes(m.id) && !!m.hidden !== on);
    if (!ms.length) return toast(on ? "Already hidden." : "Already visible.", true);
    eachMember(on ? "Hiding" : "Unhiding", on ? "Hide" : "Unhide", ms, async (m) => {
      const res = await call("member_hide", { id: m.id, hidden: on });
      if (res.ok) Object.assign(m, res.data);
      return res;
    });
  }

  async function deleteMembers(ids) {
    const ms = picked().filter((m) => ids.includes(m.id));
    if (!ms.length) return;
    const who = ms.length === 1 ? ms[0].name : plural(ms.length, "member");
    if (!(await ask("Delete " + who + " permanently?", ["Their awards go with them.", "To keep a record, use Terminate instead.", "This can't be undone."], "Delete"))) return;
    eachMember("Deleting", "Delete", ms, async (m) => {
      const res = await call("member_delete", { id: m.id });
      if (res.ok) removeMember(m.id);
      return res;
    });
  }

  function removeMember(id) {
    const m = M();
    m.members = m.members.filter((x) => x.id !== id);
    m.grants = m.grants.filter((g) => g.member_id !== id);
    m.warnings = m.warnings.filter((w) => w.member_id !== id);
    m.parts = m.parts.filter((p) => p.member_id !== id);
    K.selected.delete(id);
    CL.reindex(m);
  }

  // Redraw the current tab without losing the member dialog's place.
  function drawTabSoft() { if (active() && $("clubBody")) drawTab(); }

  /* ---------- one member ---------- */
  function memberDialog(id) {
    const m = id ? M().mem.get(id) : null;
    if (id && !m) return;
    const name = h("input", { type: "text", maxlength: String(CL.NAME_MAX), value: m ? m.name : "", required: "", "aria-label": "Name" });
    const com = h("select", {}, [["", "No committee"], ...M().committees.map((c) => [c.id, c.name])].map(opt));
    com.value = m ? m.committee_id || "" : K.f.committee && K.f.committee !== "none" ? K.f.committee : "";
    const pos = h("select");
    let chosen = m ? m.position_id || (m.role ? "__keep" : "") : "";
    const fillPos = () => {
      const opts = [["", "No position"], ...CL.positionsFor(M(), com.value || null).map((p) => [p.id, p.name])];
      if (m && !m.position_id && m.role) opts.unshift(["__keep", "Keep “" + m.role + "” (plain text)"]);
      pos.replaceChildren(...opts.map(opt));
      pos.value = opts.some((o) => o[0] === chosen) ? chosen : opts[0][0];
      chosen = pos.value;
    };
    com.addEventListener("change", fillPos);
    pos.addEventListener("change", () => { chosen = pos.value; });
    fillPos();
    const uid = h("input", { type: "text", maxlength: "30", value: m ? m.university_id || "" : "", placeholder: "University ID (optional)", "aria-label": "University ID" });
    const err = h("p", { class: "err", role: "alert" });
    const save = h("button", { class: "btn", type: "submit" }, m ? "Save" : "Add member");

    const form = h("form", {
      autocomplete: "off",
      onsubmit: async (e) => {
        e.preventDefault();
        const n = name.value.trim();
        if (!n) { err.textContent = "Name is required."; return; }
        save.disabled = true;
        err.textContent = "";
        const epoch = K.epoch;
        let res;
        if (m) {
          const body = { id: m.id, name: n, committee_id: com.value || null };
          if (pos.value !== "__keep") body.position_id = pos.value || null;
          if (uid.value.trim() !== (m.university_id || "")) body.university_id = uid.value.trim();
          res = await call("member_edit", body);
          if (res.ok) Object.assign(m, res.data);
        } else {
          const k = "member|" + (com.value || "") + "|" + CL.norm(n) + "|" + pos.value;
          res = await call("member_add", { rid: rid(k), name: n, position_id: pos.value || null, committee_id: com.value || null });
          if (res.ok) { ridDone(k); upsert(M().members, res.data); }
        }
        if (epoch !== K.epoch) return;
        save.disabled = false;
        if (!res.ok) { err.textContent = msgOf(res); return; }
        CL.reindex(M());
        if (m) { closePanel(); drawTabSoft(); toast("Saved"); return; }
        // adding several people in a row: keep the dialog, clear the name
        name.value = "";
        name.focus();
        drawTabSoft();
        toast(res.data.name + " added");
      },
    }, field("Name", name), field("Committee", com), field("Position", pos), m ? field("University ID", uid) : null, err,
      h("div", { class: "row end" }, button(m ? "Cancel" : "Close", closePanel, "btn line"), save));

    const content = [form];
    if (m) {
      const act = (fn) => () => { closePanel(); K.selected = new Set([m.id]); drawTabSoft(); fn([m.id]); };
      const grants = M().grantsBy.get(m.id) || [];
      const warns = M().warnings.filter((w) => w.member_id === m.id);
      content.push(
        h("p", { class: "muted small" }, `${CL.isActive(m) ? "Active" : "Terminated" + (m.termination_reason ? ": " + m.termination_reason : "")} · ${M().points.get(m.id) || 0} points`),
        h("h3", {}, "Awards"),
        grants.length ? h("div", {}, grants.map((g) => {
          const a = M().award.get(g.award_id);
          return h("div", { class: "prow" }, h("span", { class: "pn" }, (a ? (a.icon ? a.icon + " " : "") + a.name : "Deleted award")),
            h("span", { class: "ps" }, [fmtDate(g.awarded_at), g.note].filter(Boolean).join(" · ")),
            button("Take away", async () => {
              if (!(await ask("Take “" + (a ? a.name : "this award") + "” away from " + m.name + "?", [], "Take away"))) return;
              const res = await call("award_revoke", { id: g.id });
              if (!res.ok) return toast(msgOf(res), true);
              M().grants = M().grants.filter((x) => x.id !== g.id);
              CL.reindex(M());
              drawTabSoft();
              memberDialog(m.id);
            }));
        })) : h("p", { class: "muted small" }, "None."),
        h("h3", {}, "Warnings"),
        warns.length ? h("div", {}, warns.map((w) => h("div", { class: "prow" },
          h("span", { class: "pn" }, w.reason),
          h("span", { class: "ps" }, fmtDate(w.issued_at) + (w.revoked_at ? " · withdrawn" + (w.revoke_note ? " (" + w.revoke_note + ")" : "") : "")),
          button(w.revoked_at ? "Restore" : "Withdraw", () => toggleWarning(w, () => memberDialog(m.id)))))) : h("p", { class: "muted small" }, "None."),
        h("div", { class: "row" },
          button("Give award…", act(awardDialog)), button("Warn…", act(warnDialog)),
          CL.isActive(m) ? button("Terminate…", act(terminateDialog)) : button("Reinstate", act(reinstate)),
          button(m.hidden ? "Unhide" : "Hide", act((ids) => hide(ids, !m.hidden))),
          button("Delete…", act(deleteMembers), "btn line sm bad")));
    }
    panel(m ? "Edit member" : "Add member", content, !!m);
    name.focus();
  }

  async function toggleWarning(w, done) {
    const restoring = !!w.revoked_at;
    if (!(await ask(restoring ? "Restore this warning?" : "Withdraw this warning?", [w.reason], restoring ? "Restore" : "Withdraw"))) return;
    const res = await call(restoring ? "warning_restore" : "warning_revoke", { id: w.id, note: "" });
    if (!res.ok) return toast(msgOf(res), true);
    upsert(M().warnings, res.data);
    CL.reindex(M());
    drawTabSoft();
    if (done) done();
  }

  /* ---------- bulk add ---------- */
  function bulkAddDialog() {
    const text = h("textarea", { rows: "9", placeholder: "Name, Committee, Position\nSara Ahmed, Marketing, Head of Marketing\nOmar Hassan, Logistics\nLayla Samir", "aria-label": "Members to add" });
    const com = h("select", {}, [["", "No committee"], ...M().committees.map((c) => [c.id, c.name])].map(opt));
    com.value = K.f.committee && K.f.committee !== "none" ? K.f.committee : "";
    const err = h("p", { class: "err", role: "alert" });
    panel("Bulk add members", [
      h("p", { class: "muted" }, "One person per line: name, then committee and position if you have them. Paste from Excel or Sheets, or open a CSV file. A header row is skipped. Committee and position names must match exactly."),
      text,
      field("Committee for rows that don't name one", com),
      err,
      h("div", { class: "row end" },
        button("Open CSV file…", async () => {
          const res = await window.api.openCsv();
          if (!res.ok) return void (err.textContent = res.error);
          if (res.data !== null) text.value = res.data;
        }, "btn line"),
        button("Cancel", closePanel, "btn line"),
        button("Preview", () => {
          if (!text.value.trim()) { err.textContent = "Paste at least one name."; return; }
          bulkPreview(CL.planBulkAdd(M(), text.value, com.value || null), text.value, com.value);
        }, "btn")),
    ], true);
    text.focus();
  }

  function bulkPreview(plan, original, fallback) {
    const todo = plan.items.filter((x) => x.state === "add");
    const badge = { add: "Add", skip: "Skip", error: "Problem" };
    panel("Check before adding", [
      h("p", {}, `${plan.add} to add, ${plan.skip} skipped (already there), ${plan.error} with problems. Rows with problems are not added.`),
      h("div", { class: "tablewrap short" }, h("table", { class: "regs" },
        h("thead", {}, h("tr", {}, ["#", "Name", "Committee", "Position", "Result"].map((t) => h("th", {}, t)))),
        h("tbody", {}, plan.items.map((x) => h("tr", { class: x.state === "add" ? "" : "old" },
          h("td", {}, String(x.line)), h("td", {}, x.name), h("td", {}, x.committee || ""), h("td", {}, x.position || ""),
          h("td", { class: x.state === "error" ? "bad" : "" }, badge[x.state] + (x.reason ? ": " + x.reason : ""))))))),
      h("div", { class: "row end" },
        button("Back", () => { bulkAddDialog(); }, "btn line"),
        button(todo.length ? "Add " + plural(todo.length, "member") : "Nothing to add", () => {
          closePanel();
          eachMember("Adding members", "Add", todo, async (x) => {
            const k = "badd|" + CL.norm(x.name) + "|" + (x.committee_id || "") + "|" + (x.position_id || "");
            const res = await call("member_add", { rid: rid(k), name: x.name, position_id: x.position_id, committee_id: x.committee_id });
            if (res.ok) { ridDone(k); upsert(M().members, res.data); }
            return res;
          });
        }, "btn", todo.length ? {} : { disabled: "" })),
    ], true);
  }

  /* ================= committees & positions ================= */
  function tabCommittees(host) {
    const m = M();
    const KINDS = [(c) => c + " Curator", (c) => "Head of " + c, (c) => "Vice Head of " + c];
    host.append(
      h("div", { class: "row" },
        button("New committee", () => committeeDialog(null), "btn sm"),
        button("Positions…", positionsDialog, "btn line sm")),
      h("div", { class: "card" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Committee", "Active members", "Positions", ""].map((t) => h("th", {}, t)))),
        h("tbody", {}, m.committees.map((c) => h("tr", {},
          h("td", {}, c.name),
          h("td", {}, h("button", { class: "link", type: "button", onclick: () => showTab("members", { f: { ...CL.emptyFilters(), committee: c.id } }) },
            String(m.members.filter((x) => x.committee_id === c.id && CL.isActive(x)).length))),
          h("td", {}, String(m.positions.filter((p) => p.committee_id === c.id).length)),
          h("td", { class: "row end" },
            button("Rename", () => committeeDialog(c.id)),
            button("Delete", () => deleteCommittee(c.id), "btn line sm bad")))))),
        m.committees.length ? null : h("p", { class: "muted empty" }, "No committees yet.")),
      h("p", { class: "muted small" }, `New committees get ${KINDS.map((f) => "“" + f("Name") + "”").join(", ")} positions automatically, like on the website.`));
  }

  function committeeDialog(id) {
    const c = id ? M().com.get(id) : null;
    formDialog({
      title: c ? "Rename committee" : "New committee",
      fields: [{ key: "name", label: "Name", value: c ? c.name : "", required: true, max: 60 }],
      onSubmit: async ({ name }) => {
        if (c) {
          const res = await call("committee_rename", { id: c.id, name });
          if (!res.ok) return msgOf(res);
          Object.assign(c, res.data);
        } else {
          const k = "committee|" + CL.norm(name);
          const res = await call("committee_add", { rid: rid(k), name });
          if (!res.ok) return msgOf(res);
          ridDone(k);
          upsert(M().committees, res.data);
          CL.reindex(M());
          await seedSeats(res.data); // Curator, Head and Vice Head positions, as on the website
        }
        CL.reindex(M());
        drawTabSoft();
      },
    });
  }

  async function seedSeats(c) {
    let bad = 0;
    for (const name of [c.name + " Curator", "Head of " + c.name, "Vice Head of " + c.name]) {
      const k = "position|" + c.id + "|" + CL.norm(name);
      const res = await call("position_add", { rid: rid(k), name, committee_id: c.id });
      if (res.ok) { ridDone(k); upsert(M().positions, res.data); } else bad++;
    }
    if (bad) toast(`${c.name} was created, but ${plural(bad, "default position")} could not be added. Add them under Positions.`, true);
  }

  async function deleteCommittee(id) {
    const c = M().com.get(id);
    const n = M().members.filter((x) => x.committee_id === id).length;
    if (!(await ask("Delete “" + c.name + "”?", [n ? plural(n, "member") + " will move to No committee." : "It has no members.", "Its own positions are deleted; people keep the title as plain text."], "Delete"))) return;
    const res = await call("committee_delete", { id });
    if (!res.ok) return toast(msgOf(res), true);
    const m = M();
    m.committees = m.committees.filter((x) => x.id !== id);
    m.members.forEach((x) => { if (x.committee_id === id) x.committee_id = null; });
    m.positions = m.positions.filter((p) => p.committee_id !== id);
    m.members.forEach((x) => { if (x.position_id && !m.positions.some((p) => p.id === x.position_id)) x.position_id = null; });
    CL.reindex(m);
    drawTabSoft();
  }

  const sortedPos = () => M().positions.slice().sort((a, b) => (a.rank || 0) - (b.rank || 0) || a.name.localeCompare(b.name));
  const scopeName = (p) => (p.committee_id ? CL.comName(M(), p.committee_id) : "All committees");

  function positionsDialog() {
    const err = h("p", { class: "err", role: "alert" });
    const list = h("div", {});
    const scope = h("select", {}, [["", "All committees"], ...M().committees.map((c) => [c.id, c.name])].map(opt));
    const name = h("input", { type: "text", maxlength: "60", placeholder: "New position name", "aria-label": "Position name" });
    let busy = false;

    const redraw = () => {
      const l = sortedPos();
      const held = (p) => M().members.filter((x) => x.position_id === p.id).length;
      list.replaceChildren(...(l.length ? l.map((p, i) => h("div", { class: "prow" },
        h("span", { class: "pn" }, p.name),
        h("span", { class: "ps" }, scopeName(p) + (held(p) ? " · " + held(p) + " held" : "")),
        button("▲", () => move(i, -1), "btn line sm", { "aria-label": "Move up", disabled: i === 0 ? "" : false }),
        button("▼", () => move(i, 1), "btn line sm", { "aria-label": "Move down", disabled: i === l.length - 1 ? "" : false }),
        button("Edit", () => editPosition(p)),
        button("Delete", () => delPosition(p, held(p)), "btn line sm bad"))) : [h("p", { class: "muted" }, "No positions yet.")]));
    };
    async function move(i, dir) {
      const l = sortedPos(), j = i + dir;
      if (busy || j < 0 || j >= l.length) return;
      busy = true;
      [l[i], l[j]] = [l[j], l[i]];
      l.forEach((p, k) => { p.rank = k; });
      redraw();
      const res = await call("position_reorder", { ids: l.map((p) => p.id) });
      busy = false;
      if (!res.ok) { err.textContent = msgOf(res); resync(); }
    }
    async function delPosition(p, n) {
      closePanel();
      if (!(await ask("Delete “" + p.name + "”?", [n ? plural(n, "member") + " keep the title as plain text." : "Nobody holds it."], "Delete"))) return positionsDialog();
      const res = await call("position_delete", { id: p.id });
      if (!res.ok) toast(msgOf(res), true);
      else {
        M().positions = M().positions.filter((x) => x.id !== p.id);
        M().members.forEach((x) => { if (x.position_id === p.id) x.position_id = null; });
        CL.reindex(M());
        drawTabSoft();
      }
      positionsDialog();
    }
    function editPosition(p) {
      formDialog({
        title: "Edit position",
        fields: [
          { key: "name", label: "Name", value: p.name, required: true, max: 60 },
          { key: "scope", label: "Where it applies", type: "select", value: p.committee_id || "", options: [["", "All committees"], ...M().committees.map((c) => [c.id, c.name])] },
        ],
        onSubmit: async ({ name: n, scope: s }) => {
          const res = await call("position_edit", { id: p.id, name: n, committee_id: s || null });
          if (!res.ok) return msgOf(res);
          Object.assign(p, res.data);
          CL.reindex(M());
          drawTabSoft();
          setTimeout(positionsDialog, 0);
        },
      });
    }
    const add = h("form", {
      autocomplete: "off",
      onsubmit: async (e) => {
        e.preventDefault();
        const n = name.value.trim();
        if (!n) return;
        err.textContent = "";
        const k = "position|" + (scope.value || "") + "|" + CL.norm(n);
        const res = await call("position_add", { rid: rid(k), name: n, committee_id: scope.value || null });
        if (!res.ok) { err.textContent = msgOf(res); return; }
        ridDone(k);
        upsert(M().positions, res.data);
        CL.reindex(M());
        name.value = "";
        redraw();
        drawTabSoft();
      },
    }, h("div", { class: "row" }, name, scope, h("button", { class: "btn", type: "submit" }, "Add")));
    panel("Positions", [add, err, list, h("div", { class: "row end" }, button("Close", closePanel, "btn"))], true);
    redraw();
  }

  /* ================= awards ================= */
  function tabAwards(host) {
    const m = M();
    const given = (a) => m.grants.filter((g) => g.award_id === a.id).length;
    host.append(
      h("div", { class: "row" }, button("New award", () => awardForm(null), "btn sm")),
      h("div", { class: "card" }, m.awards.length ? h("table", {},
        h("thead", {}, h("tr", {}, ["", "Award", "What it is for", "Given", ""].map((t) => h("th", {}, t)))),
        h("tbody", {}, m.awards.map((a) => {
          const sw = h("span", { class: "dotsw", "aria-hidden": "true" });
          if (COLOR_RE.test(a.color || "")) sw.style.background = a.color;
          return h("tr", {}, h("td", {}, sw, a.icon || ""), h("td", {}, a.name), h("td", { class: "muted" }, a.description || ""), h("td", {}, String(given(a))),
            h("td", { class: "row end" }, button("Edit", () => awardForm(a.id)), button("Delete", () => deleteAward(a, given(a)), "btn line sm bad")));
        }))) : h("p", { class: "muted empty" }, "No awards yet.")));
  }

  function awardForm(id) {
    const a = id ? M().award.get(id) : null;
    formDialog({
      title: a ? "Edit award" : "New award",
      fields: [
        { key: "name", label: "Name", value: a ? a.name : "", required: true, max: 60 },
        { key: "icon", label: "Icon (an emoji)", value: a ? a.icon : "", max: 16 },
        { key: "color", label: "Colour", type: "color", value: a && COLOR_RE.test(a.color || "") ? a.color : "#d4a017" },
        { key: "description", label: "What it is for (optional)", value: a ? a.description : "", max: 300 },
      ],
      onSubmit: async (v) => {
        let res;
        if (a) res = await call("award_edit", { id: a.id, ...v });
        else {
          const k = "award|" + [v.name.toLowerCase(), v.icon, v.color, v.description].join("|");
          res = await call("award_add", { rid: rid(k), ...v });
          if (res.ok) ridDone(k);
        }
        if (!res.ok) return msgOf(res);
        upsert(M().awards, res.data);
        CL.reindex(M());
        drawTabSoft();
      },
    });
  }

  async function deleteAward(a, n) {
    if (!(await ask("Delete “" + a.name + "”?", [n ? "It is taken away from " + plural(n, "member") + "." : "Nobody has it."], "Delete"))) return;
    const res = await call("award_delete", { id: a.id });
    if (!res.ok) return toast(msgOf(res), true);
    M().awards = M().awards.filter((x) => x.id !== a.id);
    M().grants = M().grants.filter((g) => g.award_id !== a.id);
    CL.reindex(M());
    drawTabSoft();
  }

  /* ================= events & attendance ================= */
  function tabEvents(host) {
    const rows = CL.eventRows(M());
    const name = h("input", { type: "text", maxlength: "80", placeholder: "Event name", "aria-label": "Event name" });
    const date = h("input", { type: "date", value: today(), "aria-label": "Date" });
    const pts = h("input", { type: "number", min: "0", max: "1000", value: "1", "aria-label": "Points" });
    host.append(
      h("form", {
        class: "filters",
        autocomplete: "off",
        onsubmit: async (e) => {
          e.preventDefault();
          const n = name.value.trim();
          if (!n) return name.focus();
          const pv = parseInt(pts.value, 10);
          const points = Number.isNaN(pv) ? 1 : Math.max(0, Math.min(1000, pv));
          const k = "event|" + CL.norm(n) + "|" + (date.value || today());
          const res = await call("event_add", { rid: rid(k), name: n, event_date: date.value || today() });
          if (!res.ok) return toast(msgOf(res), true);
          ridDone(k);
          delete res.data.member_ids;
          upsert(M().events, res.data);
          if (points !== (res.data.points || 1)) {
            const r2 = await window.api.clubPoints({ eid: res.data.id, pts: points });
            if (r2.ok) res.data.points = r2.data.points; else toast("The event was added, but its points could not be set: " + r2.error, true);
          }
          CL.reindex(M());
          drawTabSoft();
        },
      }, fil("New event", name), fil("Date", date), fil("Points", pts), h("button", { class: "btn", type: "submit" }, "Add event")),
      h("div", { class: "card" }, rows.length ? h("table", {},
        h("thead", {}, h("tr", {}, ["Date", "Event", "Points", "Attended", ""].map((t) => h("th", {}, t)))),
        h("tbody", {}, rows.map((e) => h("tr", {},
          h("td", {}, e.event_date || ""), h("td", {}, e.name), h("td", {}, String(e.points ?? 1)), h("td", {}, String(e.here)),
          h("td", { class: "row end" },
            button("Attendance", () => attendanceDialog(e.id), "btn sm"),
            button("Points", () => pointsDialog(e.id)),
            button("Delete", () => deleteEvent(e), "btn line sm bad")))))) : h("p", { class: "muted empty" }, "No events yet.")));
  }

  function pointsDialog(id) {
    const e = M().event.get(id);
    formDialog({
      title: "Points for “" + e.name + "”",
      note: "Everyone marked present gets these points.",
      fields: [{ key: "pts", label: "Points (0 to 1000)", type: "number", value: String(e.points ?? 1), min: 0, maxNum: 1000, required: true }],
      onSubmit: async ({ pts }) => {
        const n = Number(pts);
        if (!Number.isInteger(n) || n < 0 || n > 1000) return "Use a whole number from 0 to 1000.";
        const res = await window.api.clubPoints({ eid: id, pts: n });
        if (!res.ok) { if (res.code === "auth") showLogin("The board password changed. Sign in again."); return res.error; }
        e.points = res.data.points;
        CL.reindex(M());
        drawTabSoft();
      },
    });
  }

  async function deleteEvent(e) {
    if (!(await ask("Delete “" + e.name + "”?", ["Its attendance is deleted and the points are taken back."], "Delete"))) return;
    const res = await call("event_delete", { id: e.id });
    if (!res.ok) return toast(msgOf(res), true);
    M().events = M().events.filter((x) => x.id !== e.id);
    M().parts = M().parts.filter((p) => p.event_id !== e.id);
    CL.reindex(M());
    drawTabSoft();
  }

  function attendanceDialog(id) {
    const e = M().event.get(id);
    const here = new Set(M().parts.filter((p) => p.event_id === id).map((p) => p.member_id));
    const people = M().members.filter(CL.isActive).sort((a, b) => CL.norm(a.name).localeCompare(CL.norm(b.name)));
    const err = h("p", { class: "err", role: "alert" });
    const count = h("span", { class: "muted" });
    const q = h("input", { type: "search", placeholder: "Find a member", "aria-label": "Find a member" });
    const boxes = new Map();
    const list = h("div", { class: "attlist" }, people.map((p) => {
      const box = h("input", { type: "checkbox" });
      box.checked = here.has(p.id);
      box.addEventListener("change", () => { if (box.checked) here.add(p.id); else here.delete(p.id); tally(); });
      const row = h("label", { class: "attrow" }, box, p.name, h("span", { class: "muted small" }, CL.comName(M(), p.committee_id)));
      boxes.set(p.id, { box, row, hay: CL.norm(p.name + " " + CL.comName(M(), p.committee_id)) });
      return row;
    }));
    const tally = () => {
      const kept = [...here].filter((mid) => !boxes.has(mid)).length; // terminated or deleted people stay marked, so their points don't change
      count.textContent = `${here.size - kept} present` + (kept ? ` (+${kept} terminated, kept)` : "");
    };
    const shown = () => people.filter((p) => !boxes.get(p.id).row.hidden);
    q.addEventListener("input", () => {
      const words = CL.norm(q.value).split(" ").filter(Boolean);
      people.forEach((p) => { const b = boxes.get(p.id); b.row.hidden = !words.every((w) => b.hay.includes(w)); });
    });
    const setAll = (on) => { shown().forEach((p) => { boxes.get(p.id).box.checked = on; if (on) here.add(p.id); else here.delete(p.id); }); tally(); };
    const save = h("button", { class: "btn", type: "button" }, "Save attendance");
    save.addEventListener("click", async () => {
      save.disabled = true;
      err.textContent = "";
      const epoch = K.epoch;
      const res = await call("event_edit", { id, member_ids: [...here] });
      if (epoch !== K.epoch) return;
      save.disabled = false;
      if (!res.ok) { err.textContent = msgOf(res); return; }
      M().parts = M().parts.filter((p) => p.event_id !== id).concat((res.data.member_ids || []).map((mid) => ({ event_id: id, member_id: mid })));
      CL.reindex(M());
      closePanel();
      drawTabSoft();
      toast("Attendance saved: " + (res.data.member_ids || []).length + " here");
    });
    panel("Attendance: " + e.name, [
      h("p", { class: "muted" }, `${e.event_date || ""} · ${e.points ?? 1} point${(e.points ?? 1) === 1 ? "" : "s"} each. Only active members are listed.`),
      h("div", { class: "row" }, q, button("All shown", () => setAll(true)), button("None shown", () => setAll(false)), count),
      list, err,
      h("div", { class: "row end" }, button("Cancel", closePanel, "btn line"), save),
    ], true);
    tally();
    q.focus();
  }

  /* ================= warnings ================= */
  function tabWarnings(host) {
    const filter = h("select", { onchange: () => { K.warnFilter = filter.value; drawTab(); } }, [["active", "Active"], ["withdrawn", "Withdrawn"], ["all", "All"]].map(opt));
    filter.value = K.warnFilter;
    host.append(
      h("div", { class: "filters" },
        fil("Search", h("input", { type: "search", value: K.warnQ, placeholder: "Member or reason", oninput: (e) => { K.warnQ = e.target.value; drawWarnRows(); } })),
        fil("Show", filter)),
      h("div", { class: "card", id: "warnCard" }));
    drawWarnRows();
  }

  function drawWarnRows() {
    if (!$("warnCard")) return;
    const m = M();
    const q = CL.norm(K.warnQ).split(" ").filter(Boolean);
    const rows = m.warnings.filter((w) => {
      if (K.warnFilter === "active" && w.revoked_at) return false;
      if (K.warnFilter === "withdrawn" && !w.revoked_at) return false;
      const hay = CL.norm((m.mem.get(w.member_id)?.name || "") + " " + w.reason);
      return q.every((x) => hay.includes(x));
    }).sort((a, b) => String(b.issued_at).localeCompare(String(a.issued_at))).slice(0, 300);
    $("warnCard").replaceChildren(rows.length ? h("table", {},
      h("thead", {}, h("tr", {}, ["Date", "Member", "Reason", "Status", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, rows.map((w) => h("tr", {},
        h("td", {}, fmtDate(w.issued_at)), h("td", {}, m.mem.get(w.member_id)?.name || "Deleted member"), h("td", {}, w.reason),
        h("td", { class: w.revoked_at ? "muted" : "bad" }, w.revoked_at ? "Withdrawn" : "Active"),
        h("td", { class: "row end" }, button(w.revoked_at ? "Restore" : "Withdraw", () => toggleWarning(w)))))))
      : h("p", { class: "muted empty" }, "No warnings match."));
  }

  /* ================= accounts ================= */
  // Must match club_perm_list() in Supabase, like the website's list.
  const PERM_GROUPS = [
    ["Members", [["members_add", "Add"], ["members_edit", "Rename / change position"], ["members_move", "Move between committees"], ["members_delete", "Delete"],
      ["terminate", "Terminate / reinstate"], ["hide", "Hide / unhide"], ["see_hidden", "See hidden members"], ["see_ids", "See university IDs"], ["edit_ids", "Set university IDs"]]],
    ["Committees", [["committees_add", "Create"], ["committees_edit", "Rename"], ["committees_delete", "Delete"], ["positions", "Manage positions"]]],
    ["Awards", [["awards_manage", "Create / edit / delete awards"], ["award", "Give"], ["award_revoke", "Revoke"]]],
    ["Events", [["events", "Create / delete events, points"], ["attendance", "Mark attendance"]]],
    ["Warnings", [["warn", "Warn"], ["warn_revoke", "Withdraw / restore"]]],
    ["Tools", [["command", "Command bar"]]],
    ["Team chat", [["chat_manage", "Manage channels, reset PINs (includes the two below)"], ["chat_moderate", "Moderate: delete messages, post announcements"], ["chat_see_all", "Read every channel"]]],
  ];
  const ALL_PERMS = PERM_GROUPS.flatMap((g) => g[1].map((x) => x[0]));
  const PERM_HR = ["see_hidden", "terminate", "warn", "award"];
  const permText = (a) => {
    const labels = PERM_GROUPS.flatMap((g) => g[1].filter((x) => (a.perms || []).includes(x[0])).map((x) => g[0] + ": " + x[1]));
    return labels.length === ALL_PERMS.length ? "Everything" : labels.length ? labels.join(", ") : "No features";
  };

  async function tabAccounts(host) {
    const mine = K.epoch;
    if (!K.accounts) {
      host.append(h("div", { class: "sk" }));
      const res = await call("account_list", {});
      if (mine !== K.epoch || !active() || K.tab !== "accounts") return;
      if (!res.ok) { host.replaceChildren(h("div", { class: "card" }, h("p", { class: "err" }, msgOf(res)), button("Try again", drawTab, "btn"))); return; }
      K.accounts = res.data || [];
    }
    host.replaceChildren(
      h("div", { class: "row" }, button("New account", () => accountDialog(null), "btn sm")),
      h("p", { class: "muted small" }, "Accounts are extra logins for the club page with limited features. Passwords are never shown and are not saved by this app."),
      h("div", { class: "card" }, K.accounts.length ? h("table", {},
        h("thead", {}, h("tr", {}, ["Account", "Can do", ""].map((t) => h("th", {}, t)))),
        h("tbody", {}, K.accounts.map((a) => h("tr", { class: a.active ? "" : "old" },
          h("td", {}, a.name + (a.active ? "" : " (off)")), h("td", { class: "muted" }, permText(a)),
          h("td", { class: "row end" },
            button("Edit", () => accountDialog(a.id)),
            button(a.active ? "Turn off" : "Turn on", async () => {
              const res = await call("account_edit", { id: a.id, active: !a.active });
              if (!res.ok) return toast(msgOf(res), true);
              Object.assign(a, res.data);
              drawTab();
            }),
            button("Delete", async () => {
              if (!(await ask("Delete the account “" + a.name + "”?", ["Its password stops working at once."], "Delete"))) return;
              const res = await call("account_delete", { id: a.id });
              if (!res.ok) return toast(msgOf(res), true);
              K.accounts = K.accounts.filter((x) => x.id !== a.id);
              drawTab();
            }, "btn line sm bad")))))) : h("p", { class: "muted empty" }, "No accounts yet.")));
  }

  function accountDialog(id) {
    const a = id ? K.accounts.find((x) => x.id === id) : null;
    const name = h("input", { type: "text", maxlength: "60", value: a ? a.name : "", "aria-label": "Account name" });
    const pw = h("input", { type: "password", autocomplete: "new-password", placeholder: a ? "New password (leave empty to keep)" : "Password (6+ characters)", "aria-label": "Password" });
    const err = h("p", { class: "err", role: "alert" });
    const boxes = new Map();
    const set = (list) => boxes.forEach((b, k) => { b.checked = list.includes(k); });
    const groups = PERM_GROUPS.map(([title, items]) => h("div", { class: "agrp" }, h("b", {}, title),
      h("div", { class: "agl" }, items.map(([key, label]) => {
        const b = h("input", { type: "checkbox", value: key });
        boxes.set(key, b);
        return h("label", {}, b, label);
      }))));
    set(a ? a.perms || [] : PERM_HR);
    const go = h("button", { class: "btn", type: "button" }, a ? "Save" : "Create");
    go.addEventListener("click", async () => {
      const n = name.value.trim();
      if (!n) { err.textContent = "Give the account a name."; return; }
      if (!a && !pw.value) { err.textContent = "Set a password for the account."; return; }
      const perms = [...boxes].filter(([, b]) => b.checked).map(([k]) => k);
      go.disabled = true;
      err.textContent = "";
      const epoch = K.epoch;
      let res;
      if (a) res = await call("account_edit", { id: a.id, name: n, perms, ...(pw.value ? { password: pw.value } : {}) });
      else {
        const k = "account|" + CL.norm(n);
        res = await call("account_add", { rid: rid(k), name: n, password: pw.value, perms });
        if (res.ok) ridDone(k);
      }
      if (epoch !== K.epoch) return;
      go.disabled = false;
      if (!res.ok) { err.textContent = msgOf(res); return; }
      pw.value = "";
      upsert(K.accounts, res.data);
      closePanel();
      drawTab();
      toast("Account saved");
    });
    panel(a ? "Edit account" : "New account", [
      field("Name", name), field("Password", pw),
      h("div", { class: "row" }, h("span", { class: "muted" }, "Quick pick:"),
        button("HR", () => set(PERM_HR)), button("Everything", () => set(ALL_PERMS)), button("Nothing", () => set([]))),
      ...groups, err,
      h("div", { class: "row end" }, button("Cancel", closePanel, "btn line"), go),
    ], true);
    name.focus();
  }

  /* ---------- keys (only on this page, and never while typing or in a dialog) ---------- */
  document.addEventListener("keydown", (e) => {
    if (!active() || !K.model || K.tab !== "members" || document.querySelector("dialog[open]")) return;
    const typing = e.target.matches("input:not([type=checkbox]), select, textarea");
    const key = e.key.toLowerCase();
    if (e.key === "Escape") { closeMenu(); if (!typing) selectAll(false); }
    else if (typing) return;
    else if (e.ctrlKey && key === "a") { e.preventDefault(); selectAll(true); }
    else if (e.ctrlKey && key === "e") { e.preventDefault(); exportMembers(); }
    else if (e.key === "/") { e.preventDefault(); $("mSearch")?.focus(); }
    else if (e.key === "Enter" && K.selected.size === 1 && !e.target.matches("button")) memberDialog([...K.selected][0]);
  });

  return {
    render, refresh, reset,
    ready: () => !!K.model,
    show: showTab,
    addMember: () => { showTab("members"); setTimeout(() => memberDialog(null), 0); },
    search: (q) => showTab("members", { f: { ...CL.emptyFilters(), status: "", q } }),
    lockedOut: () => K.model === null,
  };
})();
