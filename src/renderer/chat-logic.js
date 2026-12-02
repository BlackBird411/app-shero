"use strict";
// Rules for the Chat & stats page. No window or Electron code in here, so it can be tested with plain Node.
// The channel rules mirror the editor on the website's /tedxbird page; the numbers mirror /analytics.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ChatLogic = factory();
})(globalThis, function () {
  /* ---------- channels ---------- */
  const WHO = [["all", "Everyone"], ["leaders", "Anyone with a position"], ["committee", "A committee"], ["position", "A position"], ["member", "A member"], ["account", "An account"]];
  const DURATIONS = [[10, "10 minutes"], [60, "1 hour"], [1440, "1 day"], [10080, "7 days"], [null, "Until unmuted"]];
  const KINDS = [["text", "Normal"], ["announce", "Announcements"]];
  const NO_TARGET = new Set(["all", "leaders"]);

  const slug = (t) => String(t || "").trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);

  // Same order as the website: live channels first, then by order number, then by name.
  function sortChannels(list) {
    return list.slice().sort((a, b) => (!!a.archived - !!b.archived) || (a.sort - b.sort) || String(a.name).localeCompare(String(b.name)));
  }

  // The sidebar groups channels by their group name, in the order the groups first appear.
  function groupChannels(channels) {
    const sorted = sortChannels(channels);
    const groups = new Map();
    const archived = [];
    for (const c of sorted) {
      if (c.archived) { archived.push(c); continue; }
      const key = c.category || "";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(c);
    }
    return { groups: [...groups].map(([category, list]) => ({ category, channels: list })), archived };
  }

  const nameIn = (list, id) => (list || []).find((x) => x.id === id)?.name ?? null;

  function ruleLabel(r, admin) {
    const n = r.target === "committee" ? nameIn(admin.committees, r.target_id)
      : r.target === "position" ? nameIn(admin.positions, r.target_id)
      : r.target === "member" ? nameIn(admin.members, r.target_id)
      : r.target === "account" ? nameIn(admin.accounts, r.target_id) : null;
    const s = r.target === "all" ? "Everyone"
      : r.target === "leaders" ? "Position holders"
      : r.target === "committee" ? (n || "Removed") + " committee"
      : r.target === "position" ? (n || "Removed position")
      : r.target === "account" ? (n || "Removed") + " (account)"
      : (n || "Former member");
    return s + (r.can_write ? "" : " (read only)");
  }

  function accessSummary(c, admin) {
    const rules = c.rules || [];
    if (!rules.length) return "No rules: board and managers only";
    return rules.slice(0, 3).map((r) => ruleLabel(r, admin)).join(", ") + (rules.length > 3 ? " +" + (rules.length - 3) + " more" : "");
  }

  // What the Save button sends, or the reason it can't. `rules` are { target, target_id, can_write } as picked in the form.
  function buildChannel(form) {
    const rules = [];
    for (const r of form.rules || []) {
      if (!NO_TARGET.has(r.target) && !r.target_id) return { error: "Choose who each rule is for, or remove it." };
      rules.push({ target: r.target, target_id: NO_TARGET.has(r.target) ? null : r.target_id, can_write: !!r.can_write });
    }
    if (!form.locked && !slug(form.name)) return { error: "Give the channel a name." };
    const sort = String(form.sort ?? "").trim();
    return {
      noRules: rules.length === 0,
      args: {
        p_id: form.id || null,
        p_data: { name: String(form.name ?? ""), topic: String(form.topic ?? ""), category: String(form.category ?? ""), kind: form.kind, sort: /^\d{1,4}$/.test(sort) ? sort : "50", rules },
      },
    };
  }

  // Move up or down inside the channel's group. Returns the new order number for every live channel, or null if it can't move.
  function moveChannel(channels, id, dir) {
    const list = sortChannels(channels.filter((c) => !c.archived));
    const i = list.findIndex((c) => c.id === id);
    if (i < 0) return null;
    const cat = list[i].category || "";
    let j = i + dir;
    while (j >= 0 && j < list.length && (list[j].category || "") !== cat) j += dir;
    if (j < 0 || j >= list.length) return null;
    [list[i], list[j]] = [list[j], list[i]];
    const step = Math.max(1, Math.min(10, Math.floor(9999 / (list.length + 1))));
    return list.map((c, k) => ({ id: c.id, sort: (k + 1) * step, category: c.category || "" }));
  }

  /* ---------- people: mutes and PIN resets ---------- */
  const isMuted = (m, now = Date.now()) => !m.until || Date.parse(m.until) > now;
  const activeMutes = (list, now) => (list || []).filter((m) => isMuted(m, now));

  function muteLine(m, fmt) {
    return [m.until ? "until " + fmt(m.until) : "until unmuted", m.by ? "by " + m.by : "", m.reason || ""].filter(Boolean).join(" · ");
  }

  // Members with their mute, filtered by what was typed, A to Z.
  function memberRows(members, mutes, q) {
    const by = new Map((mutes || []).map((m) => [m.member_id, m]));
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    return (members || [])
      .map((m) => ({ ...m, mute: by.get(m.id) || null }))
      .filter((m) => words.every((w) => (m.name + " " + (m.committee || "")).toLowerCase().includes(w)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }

  /* ---------- visits ---------- */
  const RANGES = [[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "All time"]];

  const cairoDay = (date = new Date()) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(date);
  const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const diffDays = (a, b) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);

  // The last `n` days ending today, zeros for days with no row. n = 0 means from the first tracked day (at least 7 days).
  function fillRange(rows, today, n) {
    const by = new Map((rows || []).map((r) => [r.day, r]));
    if (n === 0) {
      const first = (rows || []).reduce((m, r) => (m === null || r.day < m ? r.day : m), null);
      n = Math.max(7, first ? diffDays(first, today) + 1 : 7);
    }
    return Array.from({ length: n }, (_, i) => {
      const day = addDays(today, -(n - 1 - i));
      const r = by.get(day) || {};
      return { day, visits: r.visits || 0, uniques: r.uniques || 0, registrations: r.registrations || 0 };
    });
  }

  function totals(days) {
    return days.reduce((t, d) => ({ visits: t.visits + d.visits, uniques: t.uniques + d.uniques, registrations: t.registrations + d.registrations }), { visits: 0, uniques: 0, registrations: 0 });
  }

  // Registrations per new visitor, as the website shows it. Nothing until there are at least as many visitors as registrations.
  function rate(registrations, uniques) {
    return uniques > 0 && uniques >= registrations ? Math.round((1000 * registrations) / uniques) / 10 + "%" : null;
  }

  /* ---------- change log ---------- */
  const LOG_KINDS = [["site", "Website"], ["roles", "Team"], ["mark", "Highlights"], ["club", "Club"]];
  const kindLabel = (k) => LOG_KINDS.find(([id]) => id === k)?.[1] || (k ? k.charAt(0).toUpperCase() + k.slice(1) : "Other");
  const areaText = (r) => String(r.area || "").replace(/^\./, "");

  // The kinds to offer in the filter: the four the website knows, plus any other kind that shows up in the rows.
  function logKinds(rows) {
    const known = LOG_KINDS.map(([id]) => id);
    const extra = [...new Set((rows || []).map((r) => r.kind).filter((k) => k && !known.includes(k)))].sort();
    return [["", "All"], ...[...known, ...extra].map((k) => [k, kindLabel(k)])];
  }

  function filterLogs(rows, kind, q) {
    const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
    return (rows || []).filter((r) => {
      if (kind && r.kind !== kind) return false;
      const hay = (areaText(r) + " " + r.action + " " + r.old_val + " " + r.new_val + " " + r.ip).toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }

  // "2026-12-02 14:30" on a Cairo clock
  function cairoStamp(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return "";
    const p = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(d).forEach((x) => { p[x.type] = x.value; });
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  }

  /* ---------- CSV ---------- */
  function csvCell(v) {
    v = String(v === null || v === undefined ? "" : v);
    // stop spreadsheet programs from running a cell as a formula
    if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-]?[\d\s().-]+$/.test(v))) v = "'" + v;
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }
  const csvLines = (head, rows) => "\ufeff" + [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n"); // BOM so Excel reads Arabic names

  const statsCsv = (days) => csvLines(["Day", "Visits", "New visitors", "Registrations"], days.map((d) => [d.day, d.visits, d.uniques, d.registrations]));
  const logsCsv = (rows) => csvLines(["When (Cairo)", "Type", "Area", "Change", "Before", "After", "IP"],
    rows.map((r) => [cairoStamp(r.at), kindLabel(r.kind), areaText(r), r.action, r.old_val, r.new_val, r.ip]));

  return {
    WHO, DURATIONS, KINDS, RANGES, LOG_KINDS, slug, sortChannels, groupChannels, ruleLabel, accessSummary, buildChannel, moveChannel,
    isMuted, activeMutes, muteLine, memberRows, cairoDay, addDays, diffDays, fillRange, totals, rate,
    kindLabel, areaText, logKinds, filterLogs, cairoStamp, csvCell, statsCsv, logsCsv,
  };
});