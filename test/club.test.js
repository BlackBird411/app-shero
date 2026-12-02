const test = require("node:test");
const assert = require("node:assert");
const CL = require("../src/renderer/club-logic");
const club = require("../src/main/club");

const raw = () => ({
  role: "board",
  committees: [{ id: "c1", name: "Marketing" }, { id: "c2", name: "Logistics" }],
  positions: [
    { id: "p0", name: "President", committee_id: null, rank: 0 },
    { id: "p1", name: "Head of Marketing", committee_id: "c1", rank: 1 },
    { id: "p2", name: "Head of Logistics", committee_id: "c2", rank: 2 },
  ],
  members: [
    { id: "m1", name: "Sara Ahmed", committee_id: "c1", position_id: "p1", status: "active", university_id: "261001" },
    { id: "m2", name: "Omar Hassan", committee_id: "c2", position_id: null, role: "Photographer", status: "active" },
    { id: "m3", name: "Layla Samir", committee_id: null, position_id: null, status: "terminated", termination_reason: "left", hidden: true },
  ],
  awards: [{ id: "a1", name: "Star", icon: "⭐", color: "#d4a017" }],
  member_awards: [{ id: "g1", award_id: "a1", member_id: "m1" }],
  events: [{ id: "e1", name: "Workshop", event_date: "2026-11-01", points: 3 }, { id: "e2", name: "Talk", event_date: "2026-11-10", points: 1 }],
  event_participants: [{ event_id: "e1", member_id: "m1" }, { event_id: "e2", member_id: "m1" }, { event_id: "e2", member_id: "m2" }],
  warnings: [{ id: "w1", member_id: "m1", reason: "late", issued_at: "2026-11-02" }, { id: "w2", member_id: "m1", reason: "x", revoked_at: "2026-11-03" }],
});

test("model: points, awards and only active warnings are counted", () => {
  const m = CL.prepare(raw());
  assert.strictEqual(m.points.get("m1"), 4);
  assert.strictEqual(m.points.get("m2"), 1);
  assert.strictEqual(m.grantsBy.get("m1").length, 1);
  assert.strictEqual(m.warnBy.get("m1").length, 1);
  assert.strictEqual(CL.roleLabel(m, m.mem.get("m2")), "Photographer");
  assert.strictEqual(CL.roleLabel(m, m.mem.get("m3")), "Member");
  assert.deepStrictEqual(CL.summary(m), { active: 2, terminated: 1, hidden: 1, committees: 2, warned: 1 });
});

test("reindex follows local changes", () => {
  const m = CL.prepare(raw());
  m.events.find((e) => e.id === "e1").points = 10;
  CL.reindex(m);
  assert.strictEqual(m.points.get("m1"), 11);
});

test("filters and sorting", () => {
  const m = CL.prepare(raw());
  const names = (f, k, d) => CL.filterMembers(m, { ...CL.emptyFilters(), ...f }, k, d).map((r) => r.name);
  assert.deepStrictEqual(names({}, "name"), ["Omar Hassan", "Sara Ahmed"]);
  assert.deepStrictEqual(names({ status: "" }, "name").length, 3);
  assert.deepStrictEqual(names({ status: "terminated" }), ["Layla Samir"]);
  assert.deepStrictEqual(names({ committee: "c1" }), ["Sara Ahmed"]);
  assert.deepStrictEqual(names({ status: "", committee: "none" }), ["Layla Samir"]);
  assert.deepStrictEqual(names({ q: "head marketing" }), ["Sara Ahmed"]);
  assert.deepStrictEqual(names({ q: "261001" }), ["Sara Ahmed"]);
  assert.deepStrictEqual(names({ status: "", hidden: "hidden" }), ["Layla Samir"]);
  assert.deepStrictEqual(names({}, "points", -1), ["Sara Ahmed", "Omar Hassan"]);
});

test("positions a committee can use: shared plus its own", () => {
  const m = CL.prepare(raw());
  assert.deepStrictEqual(CL.positionsFor(m, "c1").map((p) => p.id), ["p0", "p1"]);
  assert.deepStrictEqual(CL.positionsFor(m, null).map((p) => p.id), ["p0"]);
});

test("CSV parsing: quotes, tabs, semicolons, header", () => {
  assert.deepStrictEqual(CL.parseDelimited('Name,Committee\r\n"Doe, Jane",Marketing\n'), [["Name", "Committee"], ["Doe, Jane", "Marketing"]]);
  assert.deepStrictEqual(CL.parseDelimited("a\tb\nc\td"), [["a", "b"], ["c", "d"]]);
  assert.deepStrictEqual(CL.parseDelimited("a;b\nc;d"), [["a", "b"], ["c", "d"]]);
  assert.deepStrictEqual(CL.parseDelimited('"say ""hi""",x'), [['say "hi"', "x"]]);
  assert.deepStrictEqual(CL.parseDelimited("\n\n  \n"), []);
});

test("bulk add plan: resolves names, skips duplicates, flags problems", () => {
  const m = CL.prepare(raw());
  const text = [
    "Name,Committee,Position",
    "New Person,marketing,head of marketing",
    "Sara Ahmed,Marketing",
    "Sara Ahmed,Marketing",
    "Lost One,Nowhere",
    "Bad Pos,Logistics,Head of Marketing",
    "Plain Name",
    ",Marketing",
    "Pres,Logistics,President",
  ].join("\n");
  const p = CL.planBulkAdd(m, text, "c2");
  const by = (i) => p.items[i];
  assert.deepStrictEqual([by(0).state, by(0).committee_id, by(0).position_id], ["add", "c1", "p1"]);
  assert.strictEqual(by(1).state, "skip");
  assert.strictEqual(by(2).state, "skip");
  assert.match(by(3).reason, /Unknown committee/);
  assert.match(by(4).reason, /Unknown position/);
  assert.deepStrictEqual([by(5).state, by(5).committee_id], ["add", "c2"]);
  assert.strictEqual(by(6).reason, "No name");
  assert.strictEqual(by(7).position_id, "p0");
  assert.deepStrictEqual([p.add, p.skip, p.error], [3, 2, 3]);
});

test("bulk add: the same new person twice in the list is added once", () => {
  const p = CL.planBulkAdd(CL.prepare(raw()), "Zed One\nzed  one", null);
  assert.deepStrictEqual([p.add, p.skip], [1, 1]);
});

test("members CSV neutralises formulas and keeps columns", () => {
  const m = CL.prepare(raw());
  m.members[0].name = "=HYPERLINK(1)";
  const csv = CL.membersCsv(m, m.members.slice(0, 1));
  assert.match(csv, /^\ufeffName,Committee/);
  assert.match(csv, /\r\n'=HYPERLINK\(1\),Marketing,Head of Marketing,Active/);
});

test("events are listed newest first with attendance counts", () => {
  const rows = CL.eventRows(CL.prepare(raw()));
  assert.deepStrictEqual(rows.map((e) => [e.id, e.here]), [["e2", 2], ["e1", 1]]);
});

/* ---------- main-process side ---------- */
const project = { name: "Test", url: "https://example.invalid", key: "k" };
const fake = (handler) => require("../src/main/backend").createClient(project, async (url, opts) => {
  const out = handler(url.split("/rest/v1/")[1], JSON.parse(opts.body));
  return { ok: out.status < 300, status: out.status, text: async () => JSON.stringify(out.body) };
});

test("club_op sends the board password and refuses unknown actions", async () => {
  let seen;
  const c = fake((path, body) => { seen = { path, body }; return { status: 200, body: { id: "x" } }; });
  await club.clubOp(c, "pw", "member_add", { rid: "r", name: "A" });
  assert.strictEqual(seen.path, "rpc/club_op");
  assert.deepStrictEqual(seen.body, { p: "pw", op: "member_add", d: { rid: "r", name: "A" } });
  await assert.rejects(club.clubOp(c, "pw", "drop_everything", {}), /Unknown club action/);
  await assert.rejects(club.clubOp(c, "pw", "member_add", []), /Bad club request/);
  await assert.rejects(club.clubOp(c, "pw", "chat_pin_reset", {}), /Unknown club action/);
});

test("every op the window can send is on the list", () => {
  ["member_add", "member_edit", "member_delete", "member_hide", "committee_add", "committee_rename", "committee_delete",
    "position_add", "position_edit", "position_delete", "position_reorder", "award_add", "award_edit", "award_delete", "award_give",
    "award_revoke", "warning_add", "warning_revoke", "warning_restore", "event_add", "event_edit", "event_delete",
    "account_list", "account_add", "account_edit", "account_delete"].forEach((op) => assert.ok(club.OPS.has(op), op));
});

test("a wrong board password is an auth error; a lost connection says it may have saved", async () => {
  const bad = fake(() => ({ status: 400, body: { message: "Wrong password" } }));
  await assert.rejects(club.clubLoad(bad, "x"), (e) => e.code === "auth");
  const down = require("../src/main/backend").createClient(project, async () => { throw new TypeError("fetch failed"); });
  await assert.rejects(club.clubOp(down, "pw", "member_edit", { id: "1" }), (e) => e.code === "network" && /may or may not/.test(e.message));
});

test("points are checked before they are sent", async () => {
  const c = fake(() => ({ status: 200, body: { points: 5 } }));
  assert.deepStrictEqual(await club.clubPoints(c, "pw", "e1", 5), { points: 5 });
  await assert.rejects(club.clubPoints(c, "pw", "e1", 1001), /0 to 1000/);
  await assert.rejects(club.clubPoints(c, "pw", "e1", 1.5), /0 to 1000/);
});
