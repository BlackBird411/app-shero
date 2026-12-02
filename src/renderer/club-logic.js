// Club rules for the window. No DOM and no Electron here, so it can be tested with plain Node.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ClubLogic = factory();
})(globalThis, function () {
  "use strict";

  const norm = (s) => String(s || "").trim().replace(/\s+/g, " ").toLowerCase();
  const NAME_MAX = 80; // the website's name box has the same limit

  /* ---------- model ---------- */
  // raw = what club_load returned.
  function prepare(raw) {
    const m = {
      role: raw.role,
      perms: raw.perms || [],
      committees: raw.committees || [],
      members: raw.members || [],
      positions: raw.positions || [],
      awards: raw.awards || [],
      grants: raw.member_awards || [],
      events: raw.events || [],
      parts: raw.event_participants || [],
      warnings: raw.warnings || [],
    };
    reindex(m);
    return m;
  }

  // Call again after any local change to the arrays above.
  function reindex(m) {
    const by = (list) => new Map(list.map((x) => [x.id, x]));
    m.com = by(m.committees);
    m.pos = by(m.positions);
    m.mem = by(m.members);
    m.award = by(m.awards);
    m.event = by(m.events);
    m.grantsBy = new Map();
    m.warnBy = new Map(); // active (not withdrawn) warnings only
    m.eventsBy = new Map(); // member id -> Set of event ids
    m.points = new Map();
    const push = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v); };
    m.grants.forEach((g) => push(m.grantsBy, g.member_id, g));
    m.warnings.forEach((w) => { if (!w.revoked_at) push(m.warnBy, w.member_id, w); });
    m.parts.forEach((p) => {
      if (!m.eventsBy.has(p.member_id)) m.eventsBy.set(p.member_id, new Set());
      m.eventsBy.get(p.member_id).add(p.event_id);
    });
    m.eventsBy.forEach((set, id) => {
      let n = 0;
      set.forEach((eid) => { n += Number(m.event.get(eid)?.points ?? 1) || 0; });
      m.points.set(id, n);
    });
    return m;
  }

  const comName = (m, id) => (id ? m.com.get(id)?.name || "Unknown committee" : "No committee");
  const roleLabel = (m, mem) => (mem.position_id ? m.pos.get(mem.position_id)?.name : "") || mem.role || "Member";
  const isActive = (mem) => mem.status !== "terminated";

  // Positions a member of committee `cid` can hold: shared ones (no committee) plus that committee's own.
  function positionsFor(m, cid) {
    return m.positions
      .filter((p) => !p.committee_id || p.committee_id === (cid || null))
      .sort((a, b) => (a.rank || 0) - (b.rank || 0) || a.name.localeCompare(b.name));
  }

  /* ---------- members list ---------- */
  const emptyFilters = () => ({ q: "", committee: "", status: "active", hidden: "" });

  const SORTS = {
    name: (m, r) => norm(r.name),
    committee: (m, r) => norm(comName(m, r.committee_id)),
    role: (m, r) => norm(roleLabel(m, r)),
    status: (m, r) => (isActive(r) ? 0 : 1),
    points: (m, r) => m.points.get(r.id) || 0,
    awards: (m, r) => (m.grantsBy.get(r.id) || []).length,
    warnings: (m, r) => (m.warnBy.get(r.id) || []).length,
  };

  function filterMembers(m, f, sortKey = "name", dir = 1) {
    const words = norm(f.q).split(" ").filter(Boolean);
    const key = SORTS[sortKey] || SORTS.name;
    const rows = m.members.filter((r) => {
      if (f.committee === "none" ? r.committee_id : f.committee && r.committee_id !== f.committee) return false;
      if (f.status === "active" && !isActive(r)) return false;
      if (f.status === "terminated" && isActive(r)) return false;
      if (f.hidden === "hidden" && !r.hidden) return false;
      if (f.hidden === "visible" && r.hidden) return false;
      if (!words.length) return true;
      const hay = norm([r.name, r.university_id, roleLabel(m, r), comName(m, r.committee_id)].join(" "));
      return words.every((w) => hay.includes(w));
    });
    return rows.sort((a, b) => {
      const x = key(m, a), y = key(m, b);
      return (x < y ? -1 : x > y ? 1 : norm(a.name).localeCompare(norm(b.name))) * dir;
    });
  }

  function summary(m) {
    const active = m.members.filter(isActive);
    return {
      active: active.length,
      terminated: m.members.length - active.length,
      hidden: m.members.filter((r) => r.hidden).length,
      committees: m.committees.length,
      warned: active.filter((r) => (m.warnBy.get(r.id) || []).length).length,
    };
  }

  /* ---------- CSV ---------- */
  function csvCell(v) {
    v = String(v === null || v === undefined ? "" : v);
    // stop spreadsheet programs from running a cell as a formula
    if (/^[=@\t\r]/.test(v) || (/^[+-]/.test(v) && !/^[+-]?[\d\s().-]+$/.test(v))) v = "'" + v;
    return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  function membersCsv(m, rows) {
    const head = ["Name", "Committee", "Position", "Status", "Hidden", "Points", "Awards", "Active warnings", "University ID", "Termination reason"];
    const lines = [head.map(csvCell).join(",")];
    rows.forEach((r) => lines.push([
      r.name, r.committee_id ? comName(m, r.committee_id) : "", roleLabel(m, r), isActive(r) ? "Active" : "Terminated",
      r.hidden ? "Yes" : "", m.points.get(r.id) || 0, (m.grantsBy.get(r.id) || []).length, (m.warnBy.get(r.id) || []).length,
      r.university_id || "", r.termination_reason || "",
    ].map(csvCell).join(",")));
    return "\ufeff" + lines.join("\r\n");
  }

  // Pasted text or a CSV file -> array of rows of cells. Handles quotes, and tab, comma or semicolon (Excel in some regions).
  function parseDelimited(text) {
    text = String(text || "").replace(/^\ufeff/, "");
    const first = text.split(/\r?\n/).find((l) => l.trim()) || "";
    const count = (c) => first.split(c).length - 1;
    const delim = [["\t", count("\t")], [";", count(";")], [",", count(",")]].sort((a, b) => b[1] - a[1])[0];
    const d = delim[1] ? delim[0] : ",";
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') quoted = false;
        else cell += c;
      } else if (c === '"' && !cell) quoted = true;
      else if (c === d) { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.some((x) => x.trim())) rows.push(row.map((x) => x.trim()));
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x.trim())) rows.push(row.map((x) => x.trim()));
    return rows;
  }

  // Bulk add. Columns: name, committee (optional), position (optional). A header row is skipped.
  // `fallbackCommittee` is used when a row has no committee cell. Nothing is sent from here.
  function planBulkAdd(m, text, fallbackCommittee = null) {
    let rows = parseDelimited(text);
    if (rows.length && /^(full name|name|member|member name)$/i.test(rows[0][0] || "")) rows = rows.slice(1);
    const comByName = new Map(m.committees.map((c) => [norm(c.name), c]));
    const taken = new Set(m.members.filter(isActive).map((x) => norm(x.name) + "|" + (x.committee_id || "")));
    const items = rows.map((cells, i) => {
      const item = { line: i + 1, name: (cells[0] || "").trim(), committee_id: fallbackCommittee, position_id: null, state: "add", reason: "" };
      const fail = (why) => { if (item.state === "add") { item.state = "error"; item.reason = why; } };
      if (!item.name) return (fail("No name"), item);
      if (item.name.length > NAME_MAX) fail(`Name is longer than ${NAME_MAX} characters`);
      if (cells[1]) {
        const c = comByName.get(norm(cells[1]));
        if (c) item.committee_id = c.id; else fail(`Unknown committee “${cells[1]}”`);
      }
      if (cells[2]) {
        const p = positionsFor(m, item.committee_id).find((x) => norm(x.name) === norm(cells[2]));
        if (p) item.position_id = p.id; else fail(`Unknown position “${cells[2]}” for ${comName(m, item.committee_id)}`);
      }
      item.committee = comName(m, item.committee_id);
      item.position = item.position_id ? m.pos.get(item.position_id).name : "";
      if (item.state === "add") {
        const key = norm(item.name) + "|" + (item.committee_id || "");
        if (taken.has(key)) { item.state = "skip"; item.reason = "Already in " + item.committee; }
        else taken.add(key); // also catches the same person twice in the pasted list
      }
      return item;
    });
    const n = (s) => items.filter((x) => x.state === s).length;
    return { items, add: n("add"), skip: n("skip"), error: n("error") };
  }

  /* ---------- events ---------- */
  function eventRows(m) {
    const count = new Map();
    m.parts.forEach((p) => count.set(p.event_id, (count.get(p.event_id) || 0) + 1));
    return m.events.slice().sort((a, b) => String(b.event_date).localeCompare(String(a.event_date)) || norm(a.name).localeCompare(norm(b.name)))
      .map((e) => ({ ...e, here: count.get(e.id) || 0 }));
  }

  return { norm, NAME_MAX, prepare, reindex, comName, roleLabel, isActive, positionsFor, emptyFilters, filterMembers, summary, csvCell, membersCsv, parseDelimited, planBulkAdd, eventRows };
});
