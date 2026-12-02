// Registration rules, ported from the website's Responses tab (analytics.html) so both show the same thing.
// No DOM and no Electron here, so it can be tested with plain Node.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.RegLogic = factory();
})(globalThis, function () {
  "use strict";

  const COLORS = ["yellow", "red", "green", "blue", "black"];
  const URL_RE = /^https?:\/\//i;

  const cairoDay = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(d);

  function stamp(d) {
    const p = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
      .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }

  const fmtWhen = (d) => d.toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });

  function kindOf(name, vals) {
    const nonEmpty = vals.filter(Boolean);
    const urls = nonEmpty.filter((v) => URL_RE.test(v)).length;
    if (/photo|image|picture|upload/i.test(name) || (nonEmpty.length && urls / nonEmpty.length > 0.6)) return "photo";
    if (/e-?mail/i.test(name)) return "email";
    if (/mobile|phone|whatsapp/i.test(name)) return "phone";
    if (/id number|national|passport|student id/i.test(name)) return "id";
    return "text";
  }

  // Rows as returned by responses_list (newest first) -> what the table needs.
  function prepare(raw) {
    const order = [];
    const seen = new Set();
    raw.slice().reverse().forEach((r) => (r.answers || []).forEach((a) => {
      if (!seen.has(a.q)) { seen.add(a.q); order.push(a.q); }
    }));

    const rows = raw.map((r) => {
      const by = Object.create(null);
      (r.answers || []).forEach((a) => { by[a.q] = a.a === null || a.a === undefined ? "" : String(a.a); });
      const at = new Date(r.created_at);
      return {
        id: r.id, form: r.form_title || r.form_id || "", status: r.status || "", error: r.error || "",
        at, day: cairoDay(at), by, flags: [], hay: "", mark: r.mark || "", note: r.mark_note || "",
        dupOld: !!r.dup_old, dupAt: r.dup_at ? new Date(r.dup_at) : null, dupBy: r.dup_by || "",
      };
    });

    const cols = order.map((name) => ({ name, kind: kindOf(name, rows.map((r) => r.by[name] || "")) }));

    // possible duplicates: same ID number or same phone on more than one registration
    const counts = new Map();
    const norm = (c, v) => (c.kind === "phone" ? v.replace(/\D/g, "").slice(-10) : v.toLowerCase().replace(/\s+/g, ""));
    const keyed = cols.filter((c) => c.kind === "id" || c.kind === "phone");
    keyed.forEach((c) => rows.forEach((r) => {
      const v = norm(c, r.by[c.name] || "");
      if (v.length > 3) counts.set(c.name + "\u0000" + v, (counts.get(c.name + "\u0000" + v) || 0) + 1);
    }));
    keyed.forEach((c) => rows.forEach((r) => {
      const v = norm(c, r.by[c.name] || "");
      if (v.length > 3 && counts.get(c.name + "\u0000" + v) > 1) r.flags.push("Same " + c.name.toLowerCase() + " as another registration");
    }));

    // old duplicates: the newest registration of the same person counts, older ones stay but are marked
    const replaced = new Map();
    rows.forEach((r) => { if (r.dupOld && r.dupBy) replaced.set(r.dupBy, (replaced.get(r.dupBy) || 0) + 1); });
    rows.forEach((r) => {
      if (r.dupOld) r.flags.unshift("Old duplicate: replaced by a newer registration" + (r.dupAt ? " (" + stamp(r.dupAt) + ")" : ""));
      else if (replaced.has(r.id)) r.flags.unshift("Newest registration (replaces " + replaced.get(r.id) + " older)");
    });

    rows.forEach((r) => {
      r.hay = [r.form, r.day, ...cols.filter((c) => c.kind !== "photo").map((c) => r.by[c.name] || "")].join(" ").toLowerCase();
    });

    // automatic filters for columns with a few repeating answers (like "Who are you?")
    const filterCols = cols.filter((c) => {
      if (c.kind !== "text") return false;
      const vals = rows.filter((r) => r.mark !== "red" && r.mark !== "black").map((r) => r.by[c.name] || "").filter(Boolean);
      const set = new Map();
      vals.forEach((v) => set.set(v, (set.get(v) || 0) + 1));
      c.options = [...set.keys()].sort((a, b) => set.get(b) - set.get(a)).map((v) => ({ v, n: set.get(v) }));
      const forced = /who are you|type|faculty|college|year|gender|role/i.test(c.name);
      return set.size >= 2 && set.size <= 8 && (forced || (vals.length >= 6 && set.size * 2 <= vals.length));
    });

    return { rows, cols, filterCols };
  }

  const emptyFilters = () => ({ q: "", form: "", status: "", mark: "", from: "", to: "", dupOnly: false, cols: {} });

  function filterRows(model, f, sortKey = "date", sortDir = -1) {
    const tokens = f.q.toLowerCase().split(/\s+/).filter(Boolean);
    const out = model.rows.filter((r) => {
      if (tokens.some((t) => !r.hay.includes(t))) return false;
      if (f.from && r.day < f.from) return false;
      if (f.to && r.day > f.to) return false;
      if (f.status === "sent" && r.status !== "sent") return false;
      if (f.status === "failed" && (r.status === "sent" || r.status === "saved")) return false;
      if (f.status === "saved" && r.status !== "saved") return false;
      if (f.mark === "any" ? !r.mark : f.mark === "none" ? r.mark : f.mark && r.mark !== f.mark) return false;
      if (f.form && r.form !== f.form) return false;
      for (const k in f.cols) if (f.cols[k] && r.by[k] !== f.cols[k]) return false;
      if (f.dupOnly && !r.flags.length) return false;
      return true;
    });
    return out.sort((a, b) => {
      if (sortKey === "date") return (a.at - b.at) * sortDir;
      if (sortKey === "flags") return (a.flags.length - b.flags.length) * sortDir;
      const x = sortKey === "status" ? a.status : sortKey === "form" ? a.form : a.by[sortKey] || "";
      const y = sortKey === "status" ? b.status : sortKey === "form" ? b.form : b.by[sortKey] || "";
      return String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" }) * sortDir;
    });
  }

  // Same counting rules as the website's tiles.
  function summary(model) {
    const s = { total: 0, sent: 0, notSent: 0, flagged: 0, oldDup: 0, red: 0, black: 0, saved: 0 };
    model.rows.forEach((r) => {
      if (r.flags.length) s.flagged++;
      if (r.status === "saved") s.saved++;
      else if (r.dupOld) s.oldDup++;
      else if (r.mark === "red") s.red++;
      else if (r.mark === "black") s.black++;
      else {
        s.total++;
        if (r.status === "sent") s.sent++; else s.notSent++;
      }
    });
    return s;
  }

  function csvCell(v) {
    v = String(v === null || v === undefined ? "" : v);
    // stop spreadsheet programs from running an answer as a formula
    if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-]?[\d\s().-]+$/.test(v))) v = "'" + v;
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  const statusText = (s) => (s === "sent" ? "Sent" : s === "saved" ? "Saved" : "Not sent");

  function toCsv(model, rows) {
    const head = ["Registered", "Form", ...model.cols.map((c) => c.name), "Email status", "Flags"];
    const lines = [head.map(csvCell).join(",")];
    rows.forEach((r) => lines.push(
      [stamp(r.at), r.form, ...model.cols.map((c) => r.by[c.name] || ""), statusText(r.status), r.flags.join("; ")].map(csvCell).join(",")));
    return "﻿" + lines.join("\r\n");
  }

  function emailsOf(model, rows) {
    const ecols = model.cols.filter((c) => c.kind === "email");
    const list = new Set();
    rows.forEach((r) => ecols.forEach((c) => {
      const v = (r.by[c.name] || "").trim().toLowerCase();
      if (v) list.add(v);
    }));
    return [...list];
  }

  const nameOf = (model, r) => {
    const col = model.cols.find((c) => /name|الاسم/i.test(c.name) && c.kind === "text");
    const email = model.cols.find((c) => c.kind === "email");
    return (col && r.by[col.name]) || (email && r.by[email.name]) || "this registration";
  };

  // What marking `rows` with `color` ("" clears) would change, and what the user should be warned about.
  function markPlan(rows, color) {
    const change = rows.filter((r) => r.mark !== color);
    const count = (fn) => change.filter(fn).length;
    const warnings = [];
    const add = (n, text) => { if (n) warnings.push(n + " " + text); };
    if (color === "red") add(change.length, "QR code(s) will stop working at the door (\"QR deactivated\").");
    else add(count((r) => r.mark === "red"), "red registration(s): their QR code starts working again.");
    if (color === "blue") add(change.length, "person(s) will show as Alumni on the scanner.");
    else add(count((r) => r.mark === "blue"), "blue registration(s): they stop showing as Alumni.");
    add(count((r) => r.mark && r.mark !== "red" && r.mark !== "blue" && color), "already highlighted in another colour, which gets replaced.");
    if (!color) add(count((r) => r.note), "highlight note(s) will be deleted.");
    return { change, warnings, needsConfirm: warnings.length > 0 || change.length > 10 };
  }

  // Which of the selected rows should get the email again. A single row is only skipped if it has no QR code.
  function resendPlan(rows) {
    const bulk = rows.length > 1;
    const skipped = { saved: 0, red: 0, old: 0 };
    const send = rows.filter((r) => {
      if (r.status === "saved") { skipped.saved++; return false; }
      if (bulk && r.mark === "red") { skipped.red++; return false; }
      if (bulk && r.dupOld) { skipped.old++; return false; }
      return true;
    });
    return { send, skipped };
  }

  // One request at a time. Stops on a sign-in or connection problem, or after several failures in a row.
  async function runBulk(items, fn, { onProgress = () => {}, shouldStop = () => false, maxInRow = 3 } = {}) {
    const result = { done: 0, failed: 0, notRun: 0, error: "", code: "" };
    let inRow = 0;
    for (let i = 0; i < items.length; i++) {
      if (shouldStop()) { result.notRun = items.length - i; result.error = result.error || "Stopped by you."; break; }
      const res = await fn(items[i]);
      if (res.ok) { result.done++; inRow = 0; }
      else { result.failed++; inRow++; result.error = res.error; result.code = res.code || ""; }
      onProgress(i + 1, items.length, result);
      const fatal = !res.ok && ["auth", "resp_auth", "locked", "network"].includes(res.code);
      if (fatal || inRow >= maxInRow) { result.notRun = items.length - i - 1; break; }
    }
    return result;
  }

  return { COLORS, URL_RE, stamp, fmtWhen, kindOf, prepare, emptyFilters, filterRows, summary, csvCell, statusText, toCsv, emailsOf, nameOf, markPlan, resendPlan, runBulk };
});
