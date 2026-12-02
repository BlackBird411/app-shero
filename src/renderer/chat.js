"use strict";
// The Chat & stats page. Shared helpers (h, $, toast, go, showLogin, button, ask, plural, clock, closeMenu, chartCard)
// live in app.js and registrations.js; the rules live in chat-logic.js. Everything here is wrapped in Chat,
// so none of its names can clash with the other pages.
// Member names and the change log (which holds IP addresses) stay in memory only. Nothing here is written to disk
// except a CSV you export.

const Chat = (() => {
  const CH = ChatLogic;
  const TABS = [["channels", "Channels"], ["people", "Mutes & PINs"], ["visits", "Visits"], ["logs", "Change log"]];
  const STALE_MS = 5 * 60 * 1000; // opening the page again after this long reloads in the background
  // Which stored data each tab shows, and how it is loaded.
  const SOURCE = {
    channels: { key: "admin", at: "adminAt" }, people: { key: "admin", at: "adminAt" },
    visits: { key: "stats", at: "statsAt" }, logs: { key: "logs", at: "logsAt" },
  };

  const fresh = (epoch) => ({
    epoch, tab: "channels", admin: null, adminAt: "", mutes: [], stats: null, statsAt: "", logs: null, logsAt: "",
    range: 30, memberQ: "", logKind: "", logQ: "", loading: new Set(), errors: {}, after: null,
  });
  let C = fresh(0);
  let panelTok = 0;

  const active = () => current === "chat" && !$("shell").hidden;
  const when = (iso) => { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };

  function reset() {
    C = fresh(C.epoch + 1);
    closeMenu();
    const d = $("panel");
    d.close();
    d.replaceChildren();
  }

  /* ---------- requests ---------- */
  // Every answer is checked against the sign-in it was asked under; a late answer after sign-out is thrown away.
  function guard(epoch, res) {
    if (epoch !== C.epoch) return { ok: false, stale: true, error: "Locked." };
    if (!res.ok && res.code === "auth") { showLogin("The board password changed. Sign in again."); return { ...res, stale: true }; }
    return res;
  }
  async function call(name, args) {
    const epoch = C.epoch;
    return guard(epoch, await window.api.chatCall({ name, args }));
  }

  const asList = (v) => (Array.isArray(v) ? v : []);
  function prepareAdmin(raw) {
    const r = raw && typeof raw === "object" ? raw : {};
    return {
      channels: asList(r.channels).map((c) => ({ ...c, rules: asList(c.rules) })),
      committees: asList(r.committees), positions: asList(r.positions), members: asList(r.members), accounts: asList(r.accounts),
    };
  }

  // Each loader stores its data and returns true, or records the error for its tab and returns false.
  async function loadAdmin() {
    const [a, m] = await Promise.all([call("chat_admin_get", {}), call("chat_mutes_list", {})]);
    if (a.stale || m.stale) return false;
    if (!a.ok) { C.errors.admin = a.error; return false; }
    delete C.errors.admin;
    C.admin = prepareAdmin(a.data);
    C.adminAt = new Date().toISOString();
    if (m.ok) C.mutes = CH.activeMutes(asList(m.data));
    else toast("Couldn't load who is muted: " + m.error, true);
    return true;
  }
  async function loadStats() {
    const epoch = C.epoch;
    const res = guard(epoch, await window.api.chatStats());
    if (res.stale) return false;
    if (!res.ok) { C.errors.stats = res.error; return false; }
    delete C.errors.stats;
    C.stats = res.data;
    C.statsAt = new Date().toISOString();
    return true;
  }
  async function loadLogs() {
    const epoch = C.epoch;
    const res = guard(epoch, await window.api.chatLogs());
    if (res.stale) return false;
    if (!res.ok) { C.errors.logs = res.error; return false; }
    delete C.errors.logs;
    C.logs = res.data;
    C.logsAt = new Date().toISOString();
    return true;
  }
  const LOADERS = { admin: loadAdmin, stats: loadStats, logs: loadLogs };

  /* ---------- the page ---------- */
  async function render() {
    draw();
    await ensure(false);
  }

  // Loads what the open tab needs. Old data is shown at once and updated behind it.
  async function ensure(force) {
    const src = SOURCE[C.tab];
    const have = C[src.key] !== null;
    const age = have ? Date.now() - Date.parse(C[src.at]) : Infinity;
    if (!force && have && age < STALE_MS) return;
    if (C.loading.has(src.key)) return;
    C.loading.add(src.key);
    const epoch = C.epoch;
    const ok = await LOADERS[src.key]();
    if (epoch !== C.epoch) return;
    C.loading.delete(src.key);
    if (active()) {
      draw();
      if (!ok && have) toast(C.errors[src.key] || "Couldn't update", true);
    }
  }

  async function refresh() {
    if (!active()) return go("chat");
    await ensure(true);
    if (active() && C.errors[SOURCE[C.tab].key] === undefined) toast("Updated");
  }

  function showTab(tab) {
    C.tab = tab;
    go("chat");
  }

  function draw() {
    closeMenu();
    const src = SOURCE[C.tab];
    const at = C[src.at];
    $("actions").replaceChildren(
      at ? h("span", { class: "muted" }, "Updated " + clock(at)) : null,
      button("Refresh", refresh, "btn line sm", { title: "Ctrl R" }));
    $("view").replaceChildren(
      h("div", { class: "tabs", role: "tablist" }, TABS.map(([id, text]) =>
        h("button", { type: "button", role: "tab", "aria-selected": C.tab === id ? "true" : "false", onclick: () => { C.tab = id; draw(); ensure(false); } }, text))),
      h("div", { id: "chatBody" }));
    drawTab();
  }

  function drawTab() {
    const host = $("chatBody");
    if (!host) return;
    const src = SOURCE[C.tab];
    host.replaceChildren();
    if (C[src.key] === null) {
      const err = C.errors[src.key];
      host.append(err
        ? h("div", { class: "card" }, h("p", { class: "err" }, err), button("Try again", () => { delete C.errors[src.key]; draw(); ensure(true); }, "btn"))
        : h("div", {}, h("div", { class: "sk" }), h("div", { class: "sk" })));
      return;
    }
    ({ channels: tabChannels, people: tabPeople, visits: tabVisits, logs: tabLogs })[C.tab](host);
    if (C.after) { const run = C.after; C.after = null; run(); } // e.g. "New channel" from the command bar, once the page is ready
  }

  /* ---------- dialogs ---------- */
  function panel(title, content, wide) {
    const d = $("panel");
    if (d.open) d.close();
    const tok = "chat" + ++panelTok;
    d.dataset.tok = tok;
    d.className = wide ? "wide" : "";
    d.onclose = () => { if (!d.open && d.dataset.tok === tok) d.replaceChildren(); };
    d.replaceChildren(h("h2", {}, title), ...content);
    d.showModal();
    return d;
  }
  const closePanel = () => { const d = $("panel"); d.close(); d.replaceChildren(); };
  const field = (label, control, hint) => h("label", { class: "fld wide" }, h("span", {}, label), control, hint ? h("small", { class: "muted" }, hint) : null);

  // After a change the page shows what the server really has.
  async function reloadAdmin() {
    const ok = await loadAdmin();
    if (active()) { draw(); if (!ok && C.errors.admin) toast(C.errors.admin, true); }
  }
  async function reloadMutes() {
    const res = await call("chat_mutes_list", {});
    if (res.stale) return;
    if (res.ok) C.mutes = CH.activeMutes(asList(res.data));
    else toast(res.error, true);
    if (active() && C.tab === "people") drawTab();
  }

  /* ================= channels ================= */
  function tabChannels(host) {
    const A = C.admin;
    const { groups, archived } = CH.groupChannels(A.channels);
    host.append(
      h("div", { class: "row between" },
        h("p", { class: "muted small hint" }, "The board and accounts with chat_manage see and post everywhere. Everyone else sees only what a channel's rules give them. Double-click or right-click a channel for actions."),
        button("New channel", () => channelDialog(null), "btn sm")),
      ...groups.map((g) => h("div", { class: "card" },
        h("h2", {}, g.category || "No group"),
        h("table", { class: "chans" },
          h("thead", {}, h("tr", {}, h("th", {}, "Channel"), h("th", {}, "Who can see it"), h("th", {}, "Messages"), h("th", {}))),
          h("tbody", {}, g.channels.map((c, i) => channelRow(c, i === 0, i === g.channels.length - 1)))))),
      groups.length ? null : h("p", { class: "empty muted" }, "No channels yet."),
      archived.length ? h("details", { class: "card" },
        h("summary", {}, "Archived channels (" + archived.length + ")"),
        h("p", { class: "muted small hint" }, "Archived channels are hidden for everyone. Their messages are kept."),
        archived.map((c) => h("div", { class: "prow" },
          h("div", { class: "pn" }, h("b", {}, "#" + c.name), h("div", { class: "ps" }, [c.category || "No group", plural(c.messages || 0, "message")].join(" · "))),
          button("Restore", () => archive(c, false))))) : null);
  }

  function channelRow(c, first, last) {
    return h("tr", { oncontextmenu: (e) => channelMenu(e, c, first, last), ondblclick: () => channelDialog(c) },
      h("td", {}, h("b", {}, "#" + c.name), c.kind === "announce" ? h("span", { class: "pill" }, "Announcements") : null,
        c.topic ? h("div", { class: "muted small" }, c.topic) : null),
      h("td", { class: "small" }, CH.accessSummary(c, C.admin)),
      h("td", {}, String(c.messages ?? 0)),
      h("td", { class: "row" },
        button("↑", () => move(c, -1), "btn line sm", { title: "Move up", "aria-label": "Move " + c.name + " up", disabled: first ? "" : false }),
        button("↓", () => move(c, 1), "btn line sm", { title: "Move down", "aria-label": "Move " + c.name + " down", disabled: last ? "" : false }),
        button("Edit", () => channelDialog(c)),
        button("Archive", () => archive(c, true))));
  }

  function channelMenu(e, c, first, last) {
    e.preventDefault();
    closeMenu();
    const item = (text, run) => button(text, () => { closeMenu(); run(); }, "", { role: "menuitem" });
    const menu = h("div", { class: "ctx", role: "menu" },
      h("div", { class: "muted small" }, "#" + c.name),
      item("Edit…", () => channelDialog(c)),
      first ? null : item("Move up", () => move(c, -1)),
      last ? null : item("Move down", () => move(c, 1)),
      item("Archive…", () => archive(c, true)));
    document.body.append(menu);
    menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + "px";
  }

  async function move(c, dir) {
    const items = CH.moveChannel(C.admin.channels, c.id, dir);
    if (!items) return;
    const res = await call("chat_admin_reorder", { p_items: items });
    if (res.stale) return;
    if (!res.ok) { toast(res.error, true); return reloadAdmin(); }
    for (const it of items) {
      const ch = C.admin.channels.find((x) => x.id === it.id);
      if (ch) { ch.sort = it.sort; ch.category = it.category; }
    }
    if (active() && C.tab === "channels") drawTab();
  }

  async function archive(c, to) {
    if (to && !(await ask("Archive #" + c.name + "?", ["It disappears for everyone in the chat.", "Its messages are kept, and you can restore it from the Archived channels list."], "Archive"))) return;
    const res = await call("chat_admin_archive", { p_id: c.id, p_archived: to });
    if (res.stale) return;
    if (!res.ok) { toast(res.error, true); return; }
    toast((to ? "Archived #" : "Restored #") + c.name);
    await reloadAdmin();
  }

  function ruleRow(r) {
    const A = C.admin;
    const who = h("select", { "aria-label": "Who" }, CH.WHO.map(([v, t]) => h("option", { value: v }, t)));
    const tgt = h("select", { "aria-label": "Which one" });
    const wr = h("select", { "aria-label": "Access" }, h("option", { value: "1" }, "Read and post"), h("option", { value: "0" }, "Read only"));
    function fill(keep) {
      const list = { committee: A.committees, position: A.positions, member: A.members, account: A.accounts }[who.value] || null;
      tgt.replaceChildren();
      tgt.disabled = !list;
      if (!list) { tgt.append(h("option", { value: "" }, "—")); return; }
      tgt.append(h("option", { value: "" }, "Choose…"));
      for (const x of list) {
        const sub = who.value === "position" ? (x.committee || "All committees") : who.value === "member" ? x.committee : null;
        tgt.append(h("option", { value: x.id }, x.name + (sub ? " · " + sub : "") + (x.active === false ? " (disabled)" : "")));
      }
      if (keep && !list.some((x) => x.id === keep)) tgt.append(h("option", { value: keep }, who.value === "member" ? "Former member (not active)" : "Removed"));
      tgt.value = keep || "";
    }
    who.value = r.target;
    fill(r.target_id);
    wr.value = r.can_write ? "1" : "0";
    who.addEventListener("change", () => { fill(null); if (!tgt.disabled) tgt.focus(); });
    const row = h("div", { class: "rrow" }, who, tgt, wr,
      h("button", { class: "rx", type: "button", title: "Remove rule", "aria-label": "Remove rule", onclick: () => row.remove() }, "✕"));
    row.getRule = () => ({ target: who.value, target_id: tgt.disabled ? null : tgt.value || null, can_write: wr.value === "1" });
    return row;
  }

  function channelDialog(c) {
    const A = C.admin;
    const isNew = !c;
    const live = A.channels.filter((x) => !x.archived);
    const nextSort = Math.min(9999, live.reduce((m, x) => Math.max(m, Number(x.sort) || 0), 0) + 10);
    const f = c ? { ...c, rules: c.rules.map((r) => ({ ...r })) }
      : { id: null, name: "", topic: "", category: "", kind: "text", sort: nextSort, archived: false, locked: false, rules: [{ target: "all", target_id: null, can_write: true }] };

    const name = h("input", { type: "text", maxlength: "40", autocomplete: "off", placeholder: "e.g. event-day", value: f.name, disabled: f.locked ? "" : false });
    const sort = h("input", { type: "number", min: "0", max: "9999", value: String(f.sort) });
    const topic = h("input", { type: "text", maxlength: "200", autocomplete: "off", placeholder: "What this channel is for", value: f.topic || "" });
    const cats = [...new Set(A.channels.map((x) => x.category).filter(Boolean))];
    const cat = h("input", { type: "text", maxlength: "40", autocomplete: "off", list: "chatCats", placeholder: "e.g. Committees", value: f.category || "" });
    const kind = h("select", {}, CH.KINDS.map(([v, t]) => h("option", { value: v }, t)));
    kind.value = f.kind;
    const kindHint = h("small", { class: "muted" });
    const showKind = () => { kindHint.textContent = kind.value === "announce" ? "Only the board and moderators can post. The rules below decide who can read it." : "People post if their rule says Read and post."; };
    kind.addEventListener("change", showKind);
    showKind();
    const rules = h("div", { class: "rules" }, f.rules.map(ruleRow));
    const err = h("p", { class: "err", role: "alert" });
    const save = h("button", { class: "btn", type: "button" }, isNew ? "Create channel" : "Save");

    save.addEventListener("click", async () => {
      err.textContent = "";
      const built = CH.buildChannel({
        id: f.id, locked: f.locked, name: name.value, topic: topic.value, category: cat.value, kind: kind.value, sort: sort.value,
        rules: [...rules.children].map((r) => r.getRule()),
      });
      if (built.error) { err.textContent = built.error; return; }
      if (built.noRules && !(await ask("This channel has no rules", ["Only the board and accounts with chat_manage or chat_see_all will see it."], "Save anyway"))) return;
      save.disabled = true;
      const res = await call("chat_admin_save", built.args);
      if (res.stale) return;
      save.disabled = false;
      if (!res.ok) { err.textContent = res.error; return; }
      closePanel();
      toast((isNew ? "Created #" : "Saved #") + (res.data?.name || name.value));
      await reloadAdmin();
    });

    panel(isNew ? "New channel" : "#" + f.name + (f.archived ? " (archived)" : ""), [
      h("div", { class: "grid2" },
        field("Name", name, f.locked ? "This channel follows its committee's name. Rename the committee in Club." : "Lowercase, spaces become dashes."),
        field("Order (lower shows first)", sort)),
      field("Topic", topic),
      h("div", { class: "grid2" }, field("Group in the sidebar", cat), field("Type", kind, null)),
      h("datalist", { id: "chatCats" }, cats.map((v) => h("option", { value: v }))),
      kindHint,
      h("h3", { class: "rulesHead" }, "Who can see it"),
      rules,
      h("div", { class: "row" }, button("Add rule", () => { const r = ruleRow({ target: "committee", target_id: null, can_write: true }); rules.append(r); r.querySelector("select").focus(); })),
      h("p", { class: "muted small" }, "A person who matches any rule can see the channel. If any of their matching rules says Read and post, they can post."),
      err,
      h("div", { class: "row end" },
        button("Cancel", closePanel, "btn line"),
        !isNew ? button(f.archived ? "Restore" : "Archive…", async () => { closePanel(); await archive(c, !f.archived); }, "btn line") : null,
        save),
    ], true);
    if (!f.locked) name.focus();
  }

  /* ================= people: mutes and PIN resets ================= */
  function tabPeople(host) {
    const muted = CH.activeMutes(C.mutes);
    host.append(
      h("div", { class: "card" },
        h("h2", {}, "Muted now (" + muted.length + ")"),
        muted.length ? muted.map((m) => h("div", { class: "prow" },
          h("div", { class: "pn" }, h("b", {}, m.name || "Member"), h("div", { class: "ps" }, CH.muteLine(m, when))),
          button("Unmute", () => unmute(m.member_id, m.name))))
          : h("p", { class: "muted" }, "Nobody is muted. Muted members can read their channels but can't post or edit.")),
      h("div", { class: "filters", role: "search" },
        h("label", { class: "fld" }, h("span", {}, "Find a member ( / )"),
          h("input", { type: "search", id: "chatSearch", value: C.memberQ, placeholder: "Name or committee", oninput: (e) => { C.memberQ = e.target.value; drawMembers(); } }))),
      h("p", { class: "muted small hint" }, "Reset PIN lets a member choose a new PIN with the member password next time they sign in to the chat."),
      h("div", { class: "tablewrap", id: "chatPeople" }),
      h("div", { id: "chatPeopleMore" }));
    drawMembers();
  }

  const PEOPLE_LIMIT = 300;
  function drawMembers() {
    if (!active() || !$("chatPeople") || !C.admin) return;
    const rows = CH.memberRows(C.admin.members, CH.activeMutes(C.mutes), C.memberQ);
    $("chatPeople").replaceChildren(rows.length
      ? h("table", { class: "regs" },
        h("thead", {}, h("tr", {}, h("th", {}, "Name"), h("th", {}, "Committee"), h("th", {}, "Chat"), h("th", {}))),
        h("tbody", {}, rows.slice(0, PEOPLE_LIMIT).map((m) => h("tr", { oncontextmenu: (e) => personMenu(e, m) },
          h("td", {}, m.name),
          h("td", {}, m.committee || ""),
          h("td", {}, m.mute ? h("span", { class: "pill closed" }, m.mute.until ? "Muted until " + when(m.mute.until) : "Muted") : ""),
          h("td", { class: "row" },
            m.mute ? button("Unmute", () => unmute(m.id, m.name)) : button("Mute…", () => muteDialog(m)),
            button("Reset PIN…", () => resetPin(m)))))))
      : h("p", { class: "empty muted" }, C.admin.members.length ? "No member matches that." : "No members."));
    $("chatPeopleMore").replaceChildren(rows.length > PEOPLE_LIMIT ? h("p", { class: "muted small" }, `Showing the first ${PEOPLE_LIMIT} of ${rows.length}. Type to narrow it down.`) : "");
  }

  function personMenu(e, m) {
    e.preventDefault();
    closeMenu();
    const item = (text, run) => button(text, () => { closeMenu(); run(); }, "", { role: "menuitem" });
    const menu = h("div", { class: "ctx", role: "menu" },
      h("div", { class: "muted small" }, m.name),
      m.mute ? item("Unmute", () => unmute(m.id, m.name)) : item("Mute…", () => muteDialog(m)),
      item("Reset PIN…", () => resetPin(m)));
    document.body.append(menu);
    menu.style.left = Math.max(8, Math.min(e.clientX, innerWidth - menu.offsetWidth - 8)) + "px";
    menu.style.top = Math.max(8, Math.min(e.clientY, innerHeight - menu.offsetHeight - 8)) + "px";
  }

  function muteDialog(m) {
    const dur = h("select", {}, CH.DURATIONS.map(([v, t]) => h("option", { value: v === null ? "" : String(v) }, t)));
    dur.value = "60";
    const why = h("input", { type: "text", maxlength: "200", autocomplete: "off", placeholder: "Optional" });
    const err = h("p", { class: "err", role: "alert" });
    const muteBtn = h("button", { class: "btn warn", type: "button" }, "Mute " + String(m.name).split(/\s+/)[0]);
    muteBtn.addEventListener("click", async () => {
      err.textContent = "";
      muteBtn.disabled = true;
      const mins = dur.value === "" ? null : Number(dur.value);
      const res = await call("chat_mute", { p_member: m.id, p_minutes: mins, p_reason: why.value.trim() || null });
      if (res.stale) return;
      muteBtn.disabled = false;
      if (!res.ok) { err.textContent = res.error; return; }
      closePanel();
      toast("Muted " + m.name);
      await reloadMutes();
    });
    panel("Mute " + m.name, [
      h("p", { class: "muted" }, m.name + " will still be able to read, but can't send or edit messages. Every mute is logged."),
      field("For how long", dur),
      field("Reason (the member will see it)", why),
      err,
      h("div", { class: "row end" }, button("Cancel", closePanel, "btn line"), muteBtn),
    ]);
    dur.focus();
  }

  async function unmute(id, name) {
    const res = await call("chat_unmute", { p_member: id });
    if (res.stale) return;
    if (!res.ok) return toast(res.error, true);
    toast("Unmuted " + (name || "member"));
    await reloadMutes();
  }

  async function resetPin(m) {
    if (!(await ask("Reset the PIN of " + m.name + "?", ["Next time they sign in to the chat they use the member password to choose a new PIN."], "Reset PIN"))) return;
    const res = await call("chat_admin_pin_reset", { p_member: m.id });
    if (res.stale) return;
    toast(res.ok ? "PIN reset for " + m.name : res.error, !res.ok);
  }

  /* ================= visits ================= */
  function tabVisits(host) {
    const days = CH.fillRange(C.stats, CH.cairoDay(), C.range);
    const t = CH.totals(days);
    const last = days[days.length - 1];
    const rate = CH.rate(t.registrations, t.uniques);
    const tile = (label, value, note) => h("div", { class: "card" }, h("div", { class: "muted" }, label), h("div", { class: "big" }, String(value)), h("div", { class: "muted small" }, note));
    host.append(
      h("div", { class: "row between" },
        h("div", { class: "seg", role: "group", "aria-label": "Range" }, CH.RANGES.map(([n, text]) =>
          h("button", { type: "button", "aria-pressed": C.range === n ? "true" : "false", onclick: () => { C.range = n; drawTab(); } }, text))),
        button("Export CSV", () => saveText(CH.statsCsv(days), `visits-${CH.cairoDay()}.csv`, "Saved the visit numbers"), "btn line sm")),
      h("div", { class: "tiles" },
        tile("Visits", t.visits, "Today " + last.visits),
        tile("New visitors", t.uniques, "Today " + last.uniques),
        tile("Registrations", t.registrations, "Today " + last.registrations),
        tile("Registration rate", rate || "–", rate ? "Registrations per new visitor" : "Needs more tracked visits")),
      chartCard("Visits per day", days, "visits"),
      chartCard("New visitors per day", days, "uniques"),
      chartCard("Registrations per day", days, "registrations"),
      h("div", { class: "card" },
        h("h2", {}, "Day by day"),
        h("div", { class: "tablewrap short" },
          h("table", { class: "regs" },
            h("thead", {}, h("tr", {}, h("th", {}, "Day"), h("th", {}, "Visits"), h("th", {}, "New visitors"), h("th", {}, "Registrations"))),
            h("tbody", {}, days.slice().reverse().map((d) => h("tr", {}, h("td", {}, d.day), h("td", {}, String(d.visits)), h("td", {}, String(d.uniques)), h("td", {}, String(d.registrations)))))))));
  }

  async function saveText(text, name, done) {
    const res = await window.api.saveCsv({ name, text });
    if (!res.ok) return toast(res.error, true);
    if (res.data) toast(done);
  }

  /* ================= change log ================= */
  function tabLogs(host) {
    const sel = h("select", { onchange: (e) => { C.logKind = e.target.value; drawLogRows(); } }, CH.logKinds(C.logs).map(([v, t]) => h("option", { value: v }, t)));
    sel.value = C.logKind;
    host.append(
      h("div", { class: "filters", role: "search" },
        h("label", { class: "fld" }, h("span", {}, "Type"), sel),
        h("label", { class: "fld" }, h("span", {}, "Search"),
          h("input", { type: "search", id: "logSearch", value: C.logQ, placeholder: "Area, change, before, after, IP", oninput: (e) => { C.logQ = e.target.value; drawLogRows(); } })),
        h("span", { class: "muted", id: "logCount", "aria-live": "polite" }),
        button("Export CSV", () => { const rows = CH.filterLogs(C.logs, C.logKind, C.logQ); if (!rows.length) return toast("Nothing to export", true); saveText(CH.logsCsv(rows), `change-log-${CH.cairoDay()}.csv`, "Saved " + plural(rows.length, "change")); }, "btn line sm")),
      h("div", { class: "tablewrap", id: "logTable" }),
      h("p", { class: "muted small hint" }, "The last 500 changes, newest first. Everyone shares one password, so entries show the IP address, not a name. The log is kept in memory only, and times are Cairo time."));
    drawLogRows();
  }

  function drawLogRows() {
    if (!active() || !$("logTable") || !C.logs) return;
    const rows = CH.filterLogs(C.logs, C.logKind, C.logQ);
    $("logCount").textContent = `${rows.length} of ${C.logs.length} changes`;
    $("logTable").replaceChildren(rows.length
      ? h("table", { class: "regs logs" },
        h("thead", {}, h("tr", {}, ["When", "Type", "Area", "Change", "Before", "After", "IP"].map((t) => h("th", {}, t)))),
        h("tbody", {}, rows.map((r) => h("tr", {},
          h("td", { class: "nw" }, when(r.at)),
          h("td", {}, CH.kindLabel(r.kind)),
          h("td", { class: "long" }, CH.areaText(r)),
          h("td", {}, r.action),
          h("td", { class: "long" }, r.old_val),
          h("td", { class: "long" }, r.new_val),
          h("td", { class: "nw" }, r.ip)))))
      : h("p", { class: "empty muted" }, C.logs.length ? "No change matches that." : "No changes have been logged yet."));
  }

  /* ---------- keys (only on this page, and never while typing or in a dialog) ---------- */
  document.addEventListener("keydown", (e) => {
    if (!active() || document.querySelector("dialog[open]")) return;
    if (e.key === "Escape") { closeMenu(); return; }
    if (e.key !== "/" || e.ctrlKey || e.target.matches("input, select, textarea")) return;
    const box = C.tab === "people" ? $("chatSearch") : C.tab === "logs" ? $("logSearch") : null;
    if (box) { e.preventDefault(); box.focus(); }
  });

  return {
    render, refresh, reset,
    show: showTab,
    newChannel: () => { C.tab = "channels"; C.after = () => channelDialog(null); go("chat"); },
    findMember: () => { C.tab = "people"; C.after = () => $("chatSearch")?.focus(); go("chat"); },
  };
})();