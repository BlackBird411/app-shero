"use strict";
// Event mail. The board password remains in Electron's main process; only mail results reach this page.
const Mail = (() => {
  const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
  const fresh = () => ({ epoch: 0, mode: "inbox", inbox: { threads: [], more: false }, thread: null,
    audience: null, recipients: new Map(), quota: null, sending: false, fetchedAt: "" });
  let M = fresh();
  const onPage = () => current === "event" && !$('shell').hidden;
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const fmtWhen = (value) => {
    if (!value) return "";
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  };
  const senderName = (s) => {
    s = String(s || "");
    const n = s.replace(/<[^>]*>/g, "").replace(/"/g, "").trim();
    return n || s.replace(/[<>]/g, "");
  };
  const button = (text, onclick, cls = "btn line sm", attrs = {}) => h("button", { class: cls, type: "button", onclick, ...attrs }, text);

  function reset() { const epoch = M.epoch + 1; M = fresh(); M.epoch = epoch; }
  async function api(payload) {
    const res = await window.api.mailCall(payload);
    if (!res.ok) {
      if (res.code === "auth") showLogin("The board password changed. Sign in again.");
      throw Object.assign(new Error(res.error || "Mail request failed."), { code: res.code });
    }
    return res.data;
  }
  function updateQuota(j) {
    if (j && j.quota !== undefined) M.quota = { quota: j.quota, reserve: j.reserve || 0 };
    const q = $("mailQuota");
    if (q) q.textContent = M.quota ? `Emails left today: ${Number(M.quota.quota).toLocaleString()} (${Number(M.quota.reserve).toLocaleString()} reserved for registration QR emails)` : "";
  }
  function fail(e) { if (onPage()) toast(e.message, true); }

  async function loadInbox(resetList = true) {
    const epoch = M.epoch;
    if (onPage()) $("mailStatus").textContent = "Loading inbox…";
    try {
      const start = resetList ? 0 : M.inbox.threads.length;
      const j = await api({ action: "inbox", start, max: 25 });
      if (epoch !== M.epoch) return;
      M.inbox.threads = resetList ? (j.threads || []) : M.inbox.threads.concat(j.threads || []);
      M.inbox.more = !!j.more;
      M.fetchedAt = new Date().toISOString();
      updateQuota(j);
      if (onPage()) { renderInbox(); $("mailStatus").textContent = "Updated " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
    } catch (e) {
      if (onPage()) $("mailStatus").textContent = e.message;
      if (e.code !== "auth") fail(e);
    }
  }

  function renderInbox() {
    const host = $("mailList");
    if (!host) return;
    host.replaceChildren(...M.inbox.threads.map((t) => h("button", {
      type: "button", class: "mailThread" + (t.unread ? " unread" : ""), onclick: () => openThread(t),
    },
      h("span", { class: "mailFrom" }, t.mine ? "You" : senderName(t.from)),
      h("span", { class: "mailMid" }, h("b", {}, t.subject || "(no subject)"), h("span", { class: "muted" }, t.snippet ? " — " + t.snippet : "")),
      h("span", { class: "mailWhen" }, fmtWhen(t.date)))));
    if (!M.inbox.threads.length) host.append(h("p", { class: "empty muted" }, "The inbox is empty."));
    $("mailCount").textContent = M.inbox.threads.length ? `Showing ${plural(M.inbox.threads.length, "conversation")}` : "";
    $("mailMore").hidden = !M.inbox.more;
  }

  async function openThread(t) {
    M.thread = t.id;
    $("mailListWrap").hidden = true; $("mailThreadView").hidden = false;
    $("mailThreadSubject").textContent = t.subject || "(no subject)";
    $("mailMessages").replaceChildren(h("p", { class: "muted" }, "Loading conversation…"));
    $("mailReply").value = "";
    try {
      const j = await api({ action: "thread", id: t.id });
      if (M.thread !== t.id) return;
      const messages = (j.messages || []).map((m) => h("article", { class: "mailMessage" },
        h("div", { class: "row between" }, h("b", {}, m.mine ? "You" : senderName(m.from)), h("span", { class: "muted small" }, fmtWhen(m.date))),
        h("div", { class: "muted small" }, "To: " + (m.to || "")),
        h("pre", {}, m.body || "")));
      $("mailMessages").replaceChildren(...(messages.length ? messages : [h("p", { class: "muted" }, "This conversation has no messages.")]));
      t.unread = false;
      const row = M.inbox.threads.find((x) => x.id === t.id);
      if (row) row.unread = false;
    } catch (e) { $("mailMessages").replaceChildren(); if (e.code !== "auth") fail(e); }
  }
  function closeThread() {
    M.thread = null; $("mailThreadView").hidden = true; $("mailListWrap").hidden = false; renderInbox();
  }
  async function sendReply() {
    const body = $("mailReply").value.trim(), id = M.thread;
    if (!body) return toast("Write a reply first.", true);
    if (!id) return;
    const btn = $("mailReplySend"); btn.disabled = true; btn.textContent = "Sending…";
    try {
      const j = await api({ action: "reply", id, body });
      updateQuota(j); toast("Reply sent.");
      const t = M.inbox.threads.find((x) => x.id === id) || { id, subject: $("mailThreadSubject").textContent };
      await openThread(t);
    } catch (e) { if (e.code !== "auth") fail(e); }
    finally { btn.disabled = false; btn.textContent = "Send reply"; }
  }

  function emailOf(r) {
    for (const c of M.audience.cols) if (c.kind === "email") {
      const v = String(r.by[c.name] || "").trim().toLowerCase();
      if (EMAIL_RE.test(v)) return v;
    }
    return "";
  }
  function nameOf(r) {
    const c = M.audience.cols.find((x) => x.kind === "text" && /full\s*name/i.test(x.name))
      || M.audience.cols.find((x) => x.kind === "text" && /^name$/i.test(x.name))
      || M.audience.cols.find((x) => x.kind === "text" && /name/i.test(x.name));
    return c ? String(r.by[c.name] || "").replace(/\s+/g, " ").trim() : "";
  }
  function buildGroups() {
    const rows = M.audience.rows, out = [];
    const live = (r) => !r.dupOld && r.mark !== "red" && r.mark !== "black";
    const add = (label, test) => {
      const seen = new Set();
      rows.forEach((r) => { if (test(r)) { const e = emailOf(r); if (e) seen.add(e); } });
      if (seen.size) out.push({ label: `${label} (${seen.size})`, test });
    };
    add("Everyone (latest registrations; red and black excluded)", live);
    if (typeof R !== "undefined" && R.model) {
      const visibleIds = new Set(RegLogic.filterRows(R.model, R.filters, R.sortKey, R.sortDir).map((r) => r.id));
      add("Whatever the Registrations page is showing right now", (r) => visibleIds.has(r.id));
    }
    [["yellow", "Yellow"], ["red", "Red"], ["green", "Green"], ["blue", "Blue"], ["black", "Black"]].forEach(([key, label]) => add("Highlighted " + label, (r) => !r.dupOld && r.mark === key));
    add("Any highlight except red and black", (r) => !r.dupOld && !!r.mark && r.mark !== "red" && r.mark !== "black");
    M.audience.filterCols.forEach((c) => c.options.forEach((o) => add(`${c.name}: ${o.v}`, (r) => live(r) && r.by[c.name] === o.v)));
    const forms = [...new Set(rows.map((r) => r.form).filter(Boolean))];
    if (forms.length > 1) forms.forEach((f) => add("Form: " + f, (r) => live(r) && r.form === f));
    add("Email failed or not sent", (r) => live(r) && r.status !== "sent" && r.status !== "saved");
    return out;
  }
  function renderChips() {
    const host = $("mailChips"); if (!host) return;
    const entries = [...M.recipients.entries()];
    host.replaceChildren(...entries.slice(0, 40).map(([email, p]) => h("span", { class: "mailChip", title: email }, p.name || email,
      h("button", { type: "button", "aria-label": "Remove " + (p.name || email), onclick: () => { M.recipients.delete(email); renderChips(); } }, "×"))));
    if (entries.length > 40) host.append(h("span", { class: "mailChip more" }, `+ ${entries.length - 40} more`));
    $("mailRecipientCount").textContent = entries.length ? plural(entries.length, "recipient") : "No recipients yet";
    $("mailSend").textContent = entries.length ? "Send to " + entries.length + (entries.length === 1 ? " person" : " people") : "Send";
    $("mailSend").disabled = M.sending || !entries.length;
  }
  function addPerson(email, name = "") {
    email = String(email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) { $("mailResult").textContent = "That does not look like a valid email address."; return false; }
    if (!M.recipients.has(email)) M.recipients.set(email, { email, name });
    renderChips(); return true;
  }
  function addGroup() {
    const g = M.groups?.[Number($("mailGroup").value)];
    if (!g) return;
    let added = 0, already = 0, missing = 0;
    M.audience.rows.forEach((r) => {
      if (r.dupOld || !g.test(r)) return;
      const email = emailOf(r);
      if (!email) { missing++; return; }
      if (M.recipients.has(email)) { already++; return; }
      M.recipients.set(email, { email, name: nameOf(r) }); added++;
    });
    renderChips();
    $("mailResult").textContent = `Added ${added}${already ? `, ${already} already selected` : ""}${missing ? `, ${missing} without an email` : ""}.`;
  }
  function renderSuggestions() {
    const host = $("mailSuggestions"), terms = $("mailSearchPerson").value.toLowerCase().split(/\s+/).filter(Boolean);
    host.replaceChildren();
    if (!terms.length || !M.audience) { host.hidden = true; return; }
    const seen = new Set(); let count = 0;
    for (const r of M.audience.rows) {
      if (r.dupOld || !terms.every((t) => r.hay.includes(t))) continue;
      const email = emailOf(r); if (!email || seen.has(email)) continue;
      seen.add(email); count++;
      const name = nameOf(r);
      host.append(h("button", { type: "button", onclick: () => { addPerson(email, name); $("mailSearchPerson").value = ""; host.hidden = true; $("mailSearchPerson").focus(); } },
        name || email, h("small", {}, name ? email : ""), M.recipients.has(email) ? h("small", {}, " ✓ selected") : null));
      if (count >= 8) break;
    }
    if (!count) host.append(h("span", { class: "mailSuggestionNone" }, "No registration with an email matches."));
    host.hidden = false;
  }

  async function unlockAudience(form) {
    const pw = $("mailAudiencePassword").value;
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true; $("mailAudienceError").textContent = "Loading registrations…";
    const epoch = M.epoch;
    const res = await window.api.mailAudienceLoad({ password: pw });
    btn.disabled = false;
    if (epoch !== M.epoch || !onPage()) return;
    if (!res.ok) { $("mailAudienceError").textContent = res.error; return; }
    M.audience = RegLogic.prepare(res.data);
    M.groups = buildGroups();
    $("mailAudienceError").textContent = "";
    drawAudienceTools();
  }
  function drawAudienceTools() {
    $("mailAudienceUnlock").hidden = true; $("mailAudienceTools").hidden = false;
    const sel = $("mailGroup");
    sel.replaceChildren(...M.groups.map((g, i) => h("option", { value: String(i) }, g.label)));
    if (!M.groups.length) sel.append(h("option", { value: "" }, "No groups with email addresses"));
  }
  function lockAudience() {
    M.audience = null; M.groups = []; M.recipients.clear();
    $("mailAudienceUnlock").hidden = false; $("mailAudienceTools").hidden = true;
    $("mailAudiencePassword").value = ""; $("mailAudienceError").textContent = "";
    $("mailSearchPerson").value = ""; $("mailSuggestions").hidden = true;
    renderChips();
  }

  function setSending(on) {
    M.sending = on;
    ["mailSubject", "mailBody", "mailTest"].forEach((id) => { const el = $(id); if (el) el.disabled = on; });
    renderChips();
  }
  async function send(test) {
    const subject = $("mailSubject").value.trim(), body = $("mailBody").value.trim();
    const keys = [...M.recipients.keys()];
    if (!subject || !body) return $("mailResult").textContent = "Write a subject and message first.";
    if (!test && !keys.length) return $("mailResult").textContent = "Add at least one recipient.";
    if (!test && !window.confirm(`Send “${subject}” to ${keys.length} ${keys.length === 1 ? "person" : "people"} from the event email account?\n\nEach recipient receives a separate email. This cannot be undone.`)) return;
    const batches = test ? [null] : Array.from({ length: Math.ceil(keys.length / 20) }, (_, i) => keys.slice(i * 20, i * 20 + 20));
    let sent = 0, failed = [], fatal = null;
    setSending(true);
    $("mailResult").textContent = test ? "Sending test email…" : `Sending 0 / ${keys.length}…`;
    for (const batch of batches) {
      try {
        const payload = test ? { action: "send", to_me: true, subject, body }
          : { action: "send", subject, body, recipients: batch.map((email) => M.recipients.get(email)) };
        const j = await api(payload);
        (j.sent || []).forEach((email) => { sent++; if (!test) M.recipients.delete(String(email).toLowerCase()); });
        (j.failed || []).forEach((f) => failed.push(f));
        updateQuota(j);
        if (!test) { $("mailResult").textContent = `Sending ${sent} / ${keys.length}…`; renderChips(); }
      } catch (e) { fatal = e; break; }
    }
    setSending(false);
    if (fatal?.code === "auth") return;
    if (test) {
      $("mailResult").textContent = fatal ? "Test failed: " + fatal.message : failed.length ? "Test failed: " + (failed[0].error || "Delivery failed") : "Test email sent to the event account.";
      return;
    }
    let msg = `Sent ${sent} of ${keys.length}.`;
    if (failed.length) msg += ` ${failed.length} failed: ` + failed.slice(0, 3).map((f) => `${f.email}: ${f.error}`).join("; ") + (failed.length > 3 ? "; …" : "") + ".";
    if (fatal) msg += " Stopped: " + fatal.message;
    if (sent && M.recipients.size) msg += " Successfully sent recipients were removed; Send again to retry the remaining recipients.";
    $("mailResult").textContent = msg;
    renderChips();
  }

  function switchMode(mode) {
    M.mode = mode;
    $("mailInbox").hidden = mode !== "inbox";
    $("mailCompose").hidden = mode !== "compose";
    $("mailTabInbox").setAttribute("aria-selected", String(mode === "inbox"));
    $("mailTabCompose").setAttribute("aria-selected", String(mode === "compose"));
    if (mode === "compose") renderChips();
  }
  function show(mode) { if (!onPage()) go("event"); switchMode(mode || "inbox"); }
  function refresh() { if (M.mode === "inbox") loadInbox(true); }

  function render() {
    const view = $("view");
    const status = h("span", { class: "muted small", id: "mailStatus" }, "Connecting…");
    const quota = h("span", { class: "muted small", id: "mailQuota" });
    const tabs = h("div", { class: "tabs mailTabs" },
      h("button", { type: "button", id: "mailTabInbox", "aria-selected": "true", onclick: () => switchMode("inbox") }, "Inbox"),
      h("button", { type: "button", id: "mailTabCompose", "aria-selected": "false", onclick: () => switchMode("compose") }, "Compose"));
    const inbox = h("section", { id: "mailInbox" },
      h("div", { id: "mailListWrap" }, h("div", { class: "row between" }, h("b", { id: "mailCount" }, "")),
        h("div", { class: "mailList", id: "mailList" }), h("div", { class: "row", id: "mailMore" }, button("Load older", () => loadInbox(false)))),
      h("section", { id: "mailThreadView", hidden: "" },
        h("div", { class: "row between" }, button("← Back to inbox", closeThread), h("h2", { id: "mailThreadSubject" }, "")),
        h("div", { id: "mailMessages" }),
        h("label", { class: "fld wide" }, "Reply", h("textarea", { id: "mailReply", rows: "5", maxlength: "20000", placeholder: "Write your reply…" })),
        button("Send reply", sendReply, "btn", { id: "mailReplySend" })));
    const unlockForm = h("form", { class: "mailAudienceUnlock", id: "mailAudienceUnlock", onsubmit: (e) => { e.preventDefault(); unlockAudience(e.currentTarget); } },
      h("div", {}, h("b", {}, "Choose registered participants"), h("p", { class: "muted small" }, "Enter the Responses password to select people from registration data. It is used for this request only and is not saved.")),
      h("input", { id: "mailAudiencePassword", type: "password", placeholder: "Responses password", autocomplete: "off", required: "" }),
      h("button", { class: "btn line sm", type: "submit" }, "Unlock registrations"), h("p", { class: "err", id: "mailAudienceError", role: "alert" }));
    const audienceTools = h("div", { id: "mailAudienceTools", hidden: "" },
      h("div", { class: "row mailAudienceRow" },
        h("label", { class: "fld" }, "Group", h("select", { id: "mailGroup" })), button("Add group", addGroup),
        h("label", { class: "fld mailPersonSearch" }, "Find a person", h("input", { id: "mailSearchPerson", type: "search", placeholder: "Name, email, phone or ID", oninput: renderSuggestions }), h("div", { class: "mailSuggestions", id: "mailSuggestions", hidden: "" }))),
      button("Lock registrations", lockAudience, "btn line sm"));
    const compose = h("section", { id: "mailCompose", hidden: "" },
      h("div", { class: "card mailAudience" }, h("div", { class: "row between" }, h("h2", {}, "Audience"), h("span", { class: "muted small", id: "mailRecipientCount" }, "No recipients yet")),
        h("p", { class: "muted small" }, "Add a group, search for one person, or type any email address. Each person receives a separate email; recipients cannot see one another."),
        unlockForm, audienceTools,
        h("div", { class: "row mailManual" }, h("label", { class: "fld" }, "Add an email address", h("input", { id: "mailManualEmail", type: "email", placeholder: "name@example.com" })),
          button("Add", () => { if (addPerson($("mailManualEmail").value)) $("mailManualEmail").value = ""; }), button("Clear all", () => { M.recipients.clear(); renderChips(); })),
        h("div", { class: "mailChips", id: "mailChips" })),
      h("label", { class: "fld wide" }, "Subject", h("input", { id: "mailSubject", maxlength: "200", placeholder: "Email subject" })),
      h("label", { class: "fld wide" }, "Message", h("textarea", { id: "mailBody", rows: "12", maxlength: "20000", placeholder: "Write your message…" })),
      h("p", { class: "muted small" }, "Plain text. Use {{name}} for the full name or {{first_name}} for the first name (or “there” if unknown). Web links become clickable and the event logo is added at the top."),
      h("div", { class: "row mailSendRow" }, button("Send", () => send(false), "btn", { id: "mailSend", disabled: "" }), button("Send me a test", () => send(true), "btn line", { id: "mailTest" }), h("span", { class: "muted small", id: "mailResult", "aria-live": "polite" })));
    view.replaceChildren(h("div", { class: "row between mailHead" }, h("div", {}, h("h2", {}, "Event email"), status), quota, button("Refresh inbox", refresh)), tabs, inbox, compose);
    switchMode(M.mode);
    renderInbox();
    loadInbox(true);
  }

  return { render, reset, show, refresh };
})();
