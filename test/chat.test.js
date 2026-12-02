const test = require("node:test");
const assert = require("node:assert");
const chatMod = require("../src/main/chat");
const { BackendError } = require("../src/main/backend");
const CL = require("../src/renderer/chat-logic");

/* ---------- a fake database ---------- */
function fakeTeam(handlers) {
  const calls = [];
  return {
    calls,
    rpc: async (name, args) => {
      calls.push({ name, args });
      const h = handlers[name];
      if (!h) throw new BackendError("Could not find the function " + name, "server");
      return h(args, calls.filter((c) => c.name === name).length);
    },
  };
}
const login = () => ({ token: "tok1", me: { kind: "board", name: "Board", perms: ["chat_manage"] } });
const make = (handlers, pw = "boardpw") => {
  const team = fakeTeam({ chat_staff_login: login, ...handlers });
  return { team, chat: chatMod.createChat({ team, getPassword: () => pw }) };
};

/* ---------- main process: what the window may ask for ---------- */
test("only listed chat actions go through, and the token is added by the main process", async () => {
  const { team, chat } = make({ chat_admin_get: () => ({ channels: [] }) });
  await assert.rejects(() => chat.call("chat_send", { p_channel: "c1", p_body: "hi" }), /Unknown chat action/);
  await assert.rejects(() => chat.call("verify_board", {}), /Unknown chat action/);
  assert.strictEqual(team.calls.length, 0, "nothing was sent for refused actions");
  assert.deepStrictEqual(await chat.call("chat_admin_get", { p_token: "stolen", extra: 1 }), { channels: [] });
  assert.deepStrictEqual(team.calls[0], { name: "chat_staff_login", args: { p_password: "boardpw" } });
  assert.deepStrictEqual(team.calls[1], { name: "chat_admin_get", args: { p_token: "tok1" } });
});

test("sign-in happens once, even for calls made together", async () => {
  const { team, chat } = make({ chat_mutes_list: () => [], chat_admin_get: () => ({}) });
  await Promise.all([chat.call("chat_mutes_list"), chat.call("chat_admin_get"), chat.call("chat_mutes_list")]);
  assert.strictEqual(team.calls.filter((c) => c.name === "chat_staff_login").length, 1);
});

test("an expired session signs in again and retries once", async () => {
  let logins = 0;
  const { team, chat } = make({
    chat_staff_login: () => ({ token: "tok" + ++logins, me: { kind: "board", name: "Board" } }),
    chat_mutes_list: (a) => { if (a.p_token === "tok1") throw new BackendError("Session expired, sign in again.", "server"); return [{ member_id: "m1" }]; },
  });
  assert.deepStrictEqual(await chat.call("chat_mutes_list"), [{ member_id: "m1" }]);
  assert.strictEqual(logins, 2);
  assert.strictEqual(team.calls.filter((c) => c.name === "chat_mutes_list").length, 2);
});

test("a session that keeps expiring stops after one retry", async () => {
  const { team, chat } = make({ chat_mutes_list: () => { throw new BackendError("Session expired.", "server"); } });
  await assert.rejects(() => chat.call("chat_mutes_list"), /Session expired/);
  assert.strictEqual(team.calls.filter((c) => c.name === "chat_mutes_list").length, 2);
});

test("errors that come back as { error } are errors", async () => {
  const { chat } = make({ chat_unmute: () => ({ error: "You need the chat_moderate permission." }) });
  await assert.rejects(() => chat.call("chat_unmute", { p_member: "m1" }), /chat_moderate/);
});

test("a refused chat sign-in does not sign the whole app out", async () => {
  for (const refusal of [() => ({ error: "Wrong password." }), () => { throw new BackendError("Wrong password.", "auth"); }]) {
    const { chat } = make({ chat_staff_login: refusal });
    await assert.rejects(() => chat.call("chat_mutes_list"), (e) => e.code === "chat_auth" && /did not accept the board password/.test(e.message));
  }
});

test("a sign-in answer without a token is refused", async () => {
  const { chat } = make({ chat_staff_login: () => ({ me: {} }) });
  await assert.rejects(() => chat.call("chat_mutes_list"), /did not start a session/);
});

test("a network failure on a change says the change may have gone through", async () => {
  const { chat } = make({ chat_mute: () => { throw new BackendError("Can't reach TEDX-Team.", "network"); } });
  await assert.rejects(() => chat.call("chat_mute", { p_member: "m1", p_minutes: 10 }), (e) => e.code === "network" && /may or may not have been saved/.test(e.message));
  const { chat: reader } = make({ chat_mutes_list: () => { throw new BackendError("Can't reach TEDX-Team.", "network"); } });
  await assert.rejects(() => reader.call("chat_mutes_list"), /Can't reach/);
});

test("signing out forgets the token, ends the session, and a late sign-in cannot bring it back", async () => {
  const { team, chat } = make({ chat_mutes_list: () => [], chat_logout: () => null });
  await chat.call("chat_mutes_list");
  chat.forget();
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(team.calls.filter((c) => c.name === "chat_logout").map((c) => c.args), [{ p_token: "tok1" }]);
  await chat.call("chat_mutes_list");
  assert.strictEqual(team.calls.filter((c) => c.name === "chat_staff_login").length, 2, "signed in again after sign-out");

  let release;
  const gate = new Promise((r) => { release = r; });
  const slow = make({ chat_staff_login: async () => { await gate; return login(); }, chat_mutes_list: () => [] });
  const pending = slow.chat.call("chat_mutes_list");
  await new Promise((r) => setImmediate(r));
  slow.chat.forget();
  release();
  await assert.rejects(() => pending, /Signed out/);
});

test("nothing is sent without the board password", async () => {
  const { team, chat } = make({}, null);
  await assert.rejects(() => chat.call("chat_mutes_list"), /Sign in first/);
  await assert.rejects(() => chat.stats(), /Sign in first/);
  await assert.rejects(() => chat.logs(), /Sign in first/);
  assert.strictEqual(team.calls.length, 0);
});

/* ---------- main process: checking what the window sent ---------- */
const goodSave = () => ({
  p_id: null,
  p_data: { name: "event-day", topic: "t", category: "Club", kind: "text", sort: "50", rules: [{ target: "all", target_id: null, can_write: true }, { target: "committee", target_id: "k1", can_write: false }] },
});

test("channel saves are checked and cleaned", () => {
  const ok = chatMod.cleanArgs("chat_admin_save", { ...goodSave(), junk: 1 });
  assert.deepStrictEqual(ok, goodSave());
  assert.strictEqual(chatMod.cleanArgs("chat_admin_save", { ...goodSave(), p_data: { ...goodSave().p_data, sort: 7 } }).p_data.sort, "7");
  const bad = (patch, re) => assert.throws(() => chatMod.cleanArgs("chat_admin_save", { ...goodSave(), p_data: { ...goodSave().p_data, ...patch } }), re);
  bad({ kind: "voice" }, /Unknown channel type/);
  bad({ sort: "12345" }, /Order/);
  bad({ sort: "-1" }, /Order/);
  bad({ name: "x".repeat(81) }, /too long/);
  bad({ rules: "all" }, /Bad access rules/);
  bad({ rules: [{ target: "everyone", target_id: null, can_write: true }] }, /Bad access rule/);
  bad({ rules: [{ target: "committee", target_id: null, can_write: true }] }, /missing who/);
  bad({ rules: [{ target: "all", target_id: "k1", can_write: true }] }, /missing who/);
  bad({ rules: [{ target: "all", target_id: null, can_write: "yes" }] }, /Bad access rule/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_save", { p_id: { x: 1 }, p_data: goodSave().p_data }), /Bad channel/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_save", { p_id: null, p_data: null }), /Bad channel details/);
});

test("mutes, PIN resets, archive and reorder are checked", () => {
  assert.deepStrictEqual(chatMod.cleanArgs("chat_mute", { p_member: "m1", p_minutes: null, p_reason: "  spam  " }), { p_member: "m1", p_minutes: null, p_reason: "spam" });
  assert.deepStrictEqual(chatMod.cleanArgs("chat_mute", { p_member: "m1", p_minutes: 60 }), { p_member: "m1", p_minutes: 60, p_reason: null });
  assert.strictEqual(chatMod.cleanArgs("chat_mute", { p_member: "m1", p_minutes: 10, p_reason: "x".repeat(300) }).p_reason.length, 200);
  for (const mins of [0, -5, 1.5, "60", 525601]) assert.throws(() => chatMod.cleanArgs("chat_mute", { p_member: "m1", p_minutes: mins }), /how long/);
  assert.throws(() => chatMod.cleanArgs("chat_mute", { p_minutes: 10 }), /Choose a member/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_pin_reset", {}), /Choose a member/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_pin_reset", { p_member: ["m1"] }), /Choose a member/);
  assert.deepStrictEqual(chatMod.cleanArgs("chat_unmute", { p_member: "m1", extra: 1 }), { p_member: "m1" });
  assert.deepStrictEqual(chatMod.cleanArgs("chat_admin_archive", { p_id: "c1", p_archived: true }), { p_id: "c1", p_archived: true });
  assert.throws(() => chatMod.cleanArgs("chat_admin_archive", { p_id: "c1", p_archived: "yes" }), /Bad channel/);
  assert.deepStrictEqual(chatMod.cleanArgs("chat_admin_reorder", { p_items: [{ id: "c1", sort: 10, category: "Club", x: 1 }] }), { p_items: [{ id: "c1", sort: 10, category: "Club" }] });
  assert.throws(() => chatMod.cleanArgs("chat_admin_reorder", { p_items: [] }), /Bad channel order/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_reorder", { p_items: [{ id: "c1", sort: 10000, category: "" }] }), /Bad channel order/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_reorder", { p_items: [{ id: "c1", sort: "10", category: "" }] }), /Bad channel order/);
  assert.throws(() => chatMod.cleanArgs("chat_admin_get", "x"), /Bad chat request/);
});

/* ---------- main process: stats and logs ---------- */
test("visit numbers use the board password and are cleaned up", async () => {
  const { team, chat } = make({
    analytics_stats: () => [{ day: "2026-12-01", visits: 5, uniques: "3", registrations: null }, { day: "bad" }, null],
  });
  assert.deepStrictEqual(await chat.stats(), [{ day: "2026-12-01", visits: 5, uniques: 3, registrations: 0 }]);
  assert.deepStrictEqual(team.calls[0], { name: "analytics_stats", args: { p: "boardpw" } });
  assert.strictEqual(team.calls.some((c) => c.name === "chat_staff_login"), false, "stats don't need a chat session");
  const { chat: odd } = make({ analytics_stats: () => ({ rows: [] }) });
  await assert.rejects(() => odd.stats(), /unexpected shape/);
});

test("the change log asks for 500 rows and turns every field into text", async () => {
  const { team, chat } = make({
    board_logs_list: () => [{ at: "2026-12-01T10:00:00Z", kind: "site", area: ".hero.title", action: "edit", old_val: null, new_val: "New", ip: "1.2.3.4" }, "junk"],
  });
  assert.deepStrictEqual(await chat.logs(), [{ at: "2026-12-01T10:00:00Z", kind: "site", area: ".hero.title", action: "edit", old_val: "", new_val: "New", ip: "1.2.3.4" }]);
  assert.deepStrictEqual(team.calls[0].args, { p: "boardpw", lim: 500 });
});

/* ---------- window: channels ---------- */
const chans = () => [
  { id: "c1", name: "general", category: "Club", sort: 1, kind: "text", rules: [] },
  { id: "c2", name: "announcements", category: "Club", sort: 2, kind: "announce", rules: [] },
  { id: "c3", name: "board", category: "Leadership", sort: 10, kind: "text", rules: [] },
  { id: "c4", name: "marketing", category: "Committees", sort: 101, kind: "text", rules: [] },
  { id: "c5", name: "logistics", category: "Committees", sort: 102, kind: "text", rules: [] },
  { id: "c6", name: "old", category: "Club", sort: 5, kind: "text", archived: true, rules: [] },
];

test("slug matches the website", () => {
  assert.strictEqual(CL.slug("  Event Day!! "), "event-day");
  assert.strictEqual(CL.slug("لجنة التسويق"), "لجنة-التسويق");
  assert.strictEqual(CL.slug("!!!"), "");
  assert.strictEqual(CL.slug("a".repeat(60)).length, 40);
});

test("channels are grouped in sidebar order, archived ones apart", () => {
  const { groups, archived } = CL.groupChannels(chans());
  assert.deepStrictEqual(groups.map((g) => [g.category, g.channels.map((c) => c.name)]), [["Club", ["general", "announcements"]], ["Leadership", ["board"]], ["Committees", ["marketing", "logistics"]]]);
  assert.deepStrictEqual(archived.map((c) => c.name), ["old"]);
  assert.deepStrictEqual(CL.sortChannels([{ name: "b", sort: 1 }, { name: "a", sort: 1 }, { name: "z", sort: 0, archived: true }]).map((c) => c.name), ["a", "b", "z"]);
});

test("moving a channel renumbers every live channel and stays inside its group", () => {
  const down = CL.moveChannel(chans(), "c1", 1);
  assert.deepStrictEqual(down.map((x) => x.id), ["c2", "c1", "c3", "c4", "c5"]);
  assert.deepStrictEqual(down.map((x) => x.sort), [10, 20, 30, 40, 50]);
  assert.deepStrictEqual(down.map((x) => x.category), ["Club", "Club", "Leadership", "Committees", "Committees"]);
  assert.strictEqual(CL.moveChannel(chans(), "c1", -1), null, "first in its group");
  assert.strictEqual(CL.moveChannel(chans(), "c2", 1), null, "last in its group");
  assert.strictEqual(CL.moveChannel(chans(), "c3", 1), null, "alone in its group");
  assert.strictEqual(CL.moveChannel(chans(), "c6", 1), null, "archived");
  assert.strictEqual(CL.moveChannel(chans(), "nope", 1), null);
});

test("moving works when groups are mixed together and when order numbers tie", () => {
  const mixed = [
    { id: "a", name: "a", category: "X", sort: 1 }, { id: "b", name: "b", category: "Y", sort: 2 },
    { id: "c", name: "c", category: "X", sort: 3 }, { id: "d", name: "d", category: "Y", sort: 4 },
  ];
  assert.deepStrictEqual(CL.moveChannel(mixed, "a", 1).map((x) => x.id), ["c", "b", "a", "d"]);
  const tied = [{ id: "a", name: "a", category: "X", sort: 5 }, { id: "b", name: "b", category: "X", sort: 5 }];
  assert.deepStrictEqual(CL.moveChannel(tied, "a", 1).map((x) => x.id), ["b", "a"]);
  const many = Array.from({ length: 1200 }, (_, i) => ({ id: "c" + i, name: "n" + String(i).padStart(4, "0"), category: "X", sort: i }));
  const items = CL.moveChannel(many, "c0", 1);
  assert.ok(items.every((x) => x.sort >= 1 && x.sort <= 9999), "order numbers stay inside 0-9999");
  assert.strictEqual(new Set(items.map((x) => x.sort)).size, 1200);
});

const admin = () => ({
  committees: [{ id: "k1", name: "Logistics" }], positions: [{ id: "p1", name: "Head", committee: "Logistics" }],
  members: [{ id: "m1", name: "Sara Ahmed", committee: "Logistics" }], accounts: [{ id: "a1", name: "Moderator" }],
});

test("who-can-see-it labels", () => {
  const A = admin();
  const r = (target, target_id, can_write = true) => ({ target, target_id, can_write });
  assert.strictEqual(CL.ruleLabel(r("all"), A), "Everyone");
  assert.strictEqual(CL.ruleLabel(r("leaders", null, false), A), "Position holders (read only)");
  assert.strictEqual(CL.ruleLabel(r("committee", "k1"), A), "Logistics committee");
  assert.strictEqual(CL.ruleLabel(r("committee", "gone"), A), "Removed committee");
  assert.strictEqual(CL.ruleLabel(r("position", "p1"), A), "Head");
  assert.strictEqual(CL.ruleLabel(r("member", "m1"), A), "Sara Ahmed");
  assert.strictEqual(CL.ruleLabel(r("member", "gone"), A), "Former member");
  assert.strictEqual(CL.ruleLabel(r("account", "a1"), A), "Moderator (account)");
  assert.strictEqual(CL.accessSummary({ rules: [] }, A), "No rules: board and managers only");
  assert.strictEqual(CL.accessSummary({ rules: [r("all"), r("leaders"), r("committee", "k1"), r("member", "m1"), r("position", "p1")] }, A), "Everyone, Position holders, Logistics committee +2 more");
});

test("saving a channel: what is sent, and what is refused", () => {
  const form = (patch = {}) => ({ id: null, locked: false, name: "Event Day", topic: "", category: "Club", kind: "text", sort: "30", rules: [{ target: "all", target_id: null, can_write: true }], ...patch });
  const ok = CL.buildChannel(form());
  assert.deepStrictEqual(ok.args, { p_id: null, p_data: { name: "Event Day", topic: "", category: "Club", kind: "text", sort: "30", rules: [{ target: "all", target_id: null, can_write: true }] } });
  assert.strictEqual(ok.noRules, false);
  assert.strictEqual(CL.buildChannel(form({ sort: "abc" })).args.p_data.sort, "50");
  assert.strictEqual(CL.buildChannel(form({ sort: "12345" })).args.p_data.sort, "50");
  assert.strictEqual(CL.buildChannel(form({ id: "c9" })).args.p_id, "c9");
  assert.strictEqual(CL.buildChannel(form({ rules: [] })).noRules, true);
  assert.match(CL.buildChannel(form({ name: "  !! " })).error, /name/);
  assert.strictEqual(CL.buildChannel(form({ name: "", locked: true })).error, undefined, "a committee channel keeps its name");
  assert.match(CL.buildChannel(form({ rules: [{ target: "committee", target_id: null, can_write: true }] })).error, /who each rule is for/);
  assert.strictEqual(CL.buildChannel(form({ rules: [{ target: "leaders", target_id: "stray", can_write: 1 }] })).args.p_data.rules[0].target_id, null);
  assert.strictEqual(CL.buildChannel(form({ rules: [{ target: "leaders", target_id: null, can_write: 0 }] })).args.p_data.rules[0].can_write, false);
});

/* ---------- window: mutes ---------- */
test("only mutes that have not run out count", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const list = [{ member_id: "m1", until: null }, { member_id: "m2", until: "2026-12-02T13:00:00Z" }, { member_id: "m3", until: "2026-12-02T11:00:00Z" }];
  assert.deepStrictEqual(CL.activeMutes(list, now).map((m) => m.member_id), ["m1", "m2"]);
  assert.deepStrictEqual(CL.activeMutes(null, now), []);
  assert.strictEqual(CL.muteLine({ until: null, by: "Board", reason: "spam" }, String), "until unmuted · by Board · spam");
  assert.strictEqual(CL.muteLine({ until: "x" }, (v) => v.toUpperCase()), "until X");
});

test("member list: A to Z, with the mute, filtered by words", () => {
  const members = [{ id: "m2", name: "Omar Hassan", committee: "Logistics" }, { id: "m1", name: "Sara Ahmed", committee: "Marketing" }, { id: "m3", name: "Layla Samir" }];
  const mutes = [{ member_id: "m1", until: null }];
  const all = CL.memberRows(members, mutes, "");
  assert.deepStrictEqual(all.map((m) => m.name), ["Layla Samir", "Omar Hassan", "Sara Ahmed"]);
  assert.strictEqual(all[2].mute.member_id, "m1");
  assert.strictEqual(all[0].mute, null);
  assert.deepStrictEqual(CL.memberRows(members, mutes, "sara market").map((m) => m.id), ["m1"]);
  assert.deepStrictEqual(CL.memberRows(members, mutes, "logistics").map((m) => m.id), ["m2"]);
  assert.deepStrictEqual(CL.memberRows(null, null, "x"), []);
  assert.strictEqual(members[0].mute, undefined, "the member list itself is not changed");
});

/* ---------- window: visits ---------- */
test("day ranges fill the gaps and end today", () => {
  const rows = [{ day: "2026-11-30", visits: 4, uniques: 2, registrations: 1 }, { day: "2026-12-02", visits: 9, uniques: 5, registrations: 3 }];
  const week = CL.fillRange(rows, "2026-12-02", 7);
  assert.strictEqual(week.length, 7);
  assert.strictEqual(week[0].day, "2026-11-26");
  assert.deepStrictEqual(week[6], { day: "2026-12-02", visits: 9, uniques: 5, registrations: 3 });
  assert.deepStrictEqual(week[5], { day: "2026-12-01", visits: 0, uniques: 0, registrations: 0 });
  assert.deepStrictEqual(CL.fillRange(rows, "2026-12-02", 0).length, 7, "all time is at least a week");
  const early = [{ day: "2026-10-01", visits: 1, uniques: 1, registrations: 0 }];
  const all = CL.fillRange(early, "2026-12-02", 0);
  assert.strictEqual(all.length, 63);
  assert.strictEqual(all[0].day, "2026-10-01");
  assert.strictEqual(CL.fillRange([], "2026-12-02", 0).length, 7);
  assert.strictEqual(CL.fillRange([], "2026-03-01", 3)[0].day, "2026-02-27");
  assert.deepStrictEqual(CL.totals(week), { visits: 13, uniques: 7, registrations: 4 });
});

test("registration rate follows the website", () => {
  assert.strictEqual(CL.rate(3, 40), "7.5%");
  assert.strictEqual(CL.rate(40, 40), "100%");
  assert.strictEqual(CL.rate(5, 3), null, "more registrations than new visitors: not meaningful");
  assert.strictEqual(CL.rate(0, 0), null);
  assert.strictEqual(CL.rate(0, 10), "0%");
});

test("Cairo day is a calendar day on a Cairo clock", () => {
  assert.strictEqual(CL.cairoDay(new Date("2026-12-02T22:30:00Z")), "2026-12-03");
  assert.strictEqual(CL.cairoDay(new Date("2026-12-02T10:00:00Z")), "2026-12-02");
});

/* ---------- window: change log ---------- */
const log = (o) => ({ at: "2026-12-02T10:05:00Z", kind: "site", area: ".hero.title", action: "edit", old_val: "Old", new_val: "New", ip: "1.2.3.4", ...o });

test("log filters", () => {
  const rows = [log(), log({ kind: "club", area: "member", action: "add", old_val: "", new_val: "Sara", ip: "5.6.7.8" }), log({ kind: "chat", area: "mute", action: "mute", new_val: "m1" })];
  assert.strictEqual(CL.filterLogs(rows, "", "").length, 3);
  assert.deepStrictEqual(CL.filterLogs(rows, "club", "").map((r) => r.area), ["member"]);
  assert.deepStrictEqual(CL.filterLogs(rows, "", "hero title").map((r) => r.area), [".hero.title"], "the leading dot of an area is ignored");
  assert.deepStrictEqual(CL.filterLogs(rows, "", "5.6.7").map((r) => r.kind), ["club"]);
  assert.strictEqual(CL.filterLogs(rows, "site", "sara").length, 0);
  assert.deepStrictEqual(CL.logKinds(rows).map((k) => k[0]), ["", "site", "roles", "mark", "club", "chat"]);
  assert.strictEqual(CL.kindLabel("roles"), "Team");
  assert.strictEqual(CL.kindLabel("chat"), "Chat");
  assert.strictEqual(CL.kindLabel(""), "Other");
});

test("Cairo time stamps", () => {
  assert.strictEqual(CL.cairoStamp("2026-12-02T10:05:00Z"), "2026-12-02 12:05");
  assert.strictEqual(CL.cairoStamp("2026-12-02T22:30:00Z"), "2026-12-03 00:30");
  assert.strictEqual(CL.cairoStamp("not a date"), "");
});

test("CSV files open safely in a spreadsheet", () => {
  assert.strictEqual(CL.statsCsv([{ day: "2026-12-01", visits: 3, uniques: 2, registrations: 1 }]), "\ufeffDay,Visits,New visitors,Registrations\r\n2026-12-01,3,2,1");
  const csv = CL.logsCsv([log({ new_val: '=HYPERLINK("x")', old_val: "a,b", area: ".x" })]);
  const lines = csv.split("\r\n");
  assert.strictEqual(lines[0], "\ufeffWhen (Cairo),Type,Area,Change,Before,After,IP");
  assert.strictEqual(lines[1], `2026-12-02 12:05,Website,x,edit,"a,b","'=HYPERLINK(""x"")",1.2.3.4`);
  assert.strictEqual(CL.csvCell("-5"), "-5");
  assert.strictEqual(CL.csvCell("-cmd"), "'-cmd");
});