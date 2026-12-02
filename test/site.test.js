const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const S = require("../src/main/site");
const media = require("../src/main/media");
const backend = require("../src/main/backend");

const clone = (x) => JSON.parse(JSON.stringify(x));

// A fake of the one row the website keeps its content in.
function fakeTeam(initial) {
  const row = { data: initial, updated_at: "2026-12-01T10:00:00Z" };
  const calls = [];
  return {
    row, calls,
    async select(p) { calls.push("select"); assert.match(p, /^team_hierarchy\?id=eq\.1/); return [clone(row)]; },
    async rpc(name, args) {
      calls.push(name);
      assert.equal(name, "save_hierarchy");
      if (args.p !== "pw") throw new backend.BackendError("Wrong password", "auth");
      row.data = clone(args.d);
      row.updated_at = "2026-12-01T11:00:00Z";
      return null;
    },
  };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tedx-site-"));
function make(initial) {
  const team = fakeTeam(initial);
  const dir = tmp();
  const site = S.createSite({ team, getPassword: () => "pw", backupDir: dir });
  return { team, site, dir };
}
const started = () => ({
  roles: [{ id: "r1", name: "President", parent: null, people: [{ name: "Mocha", photo: "" }] }],
  site: { hero: { title: "Ideas worth" }, next: { theme: "WHAT IF?" }, maint: { on: false }, sponsors: [] },
});

test("normalize fills defaults the same way the website does and keeps saved values", () => {
  const n = S.normalize(started());
  assert.equal(n.site.hero.title, "Ideas worth");
  assert.ok(n.site.hero.cta1, "default button text is filled in");
  assert.deepEqual(n.site.sponsors, []);
  assert.equal(n.roles[0].people[0].name, "Mocha");
});

test("normalize turns old string people into objects and survives empty data", () => {
  const n = S.normalize({ roles: [{ id: "a", name: "X", people: ["Sara"] }], site: {} });
  assert.deepEqual(n.roles[0].people, [{ name: "Sara", photo: "" }]);
  assert.equal(S.normalize(null).roles[0].id, "r1");
});

test("stable ignores key order", () => {
  assert.equal(S.stable({ a: 1, b: { c: 2, d: 3 } }), S.stable({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(S.stable({ a: 1 }), S.stable({ a: 2 }));
});

test("merge3: website-only change is kept, my change is kept, same-section edits conflict", () => {
  const base = S.normalize(started());
  const mine = clone(base); mine.site.hero.title = "Mine";
  const theirs = clone(base); theirs.site.next.theme = "Theirs";
  const m = S.merge3(base, mine, theirs);
  assert.equal(m.merged.site.hero.title, "Mine");
  assert.equal(m.merged.site.next.theme, "Theirs");
  assert.deepEqual(m.fromWebsite, ["next"]);
  assert.deepEqual(m.conflicts, []);

  const theirs2 = clone(base); theirs2.site.hero.title = "Other";
  const c = S.merge3(base, mine, theirs2);
  assert.deepEqual(c.conflicts, ["hero"]);
  assert.equal(c.merged.site.hero.title, "Mine");
  assert.equal(S.merge3(base, mine, theirs2, "theirs").merged.site.hero.title, "Other");
});

test("merge3: both sides making the identical change is not a conflict", () => {
  const base = S.normalize(started());
  const a = clone(base); a.site.hero.title = "Same";
  const b = clone(base); b.site.hero.title = "Same";
  assert.deepEqual(S.merge3(base, a, b).conflicts, []);
});

test("merge3: roles are one section", () => {
  const base = S.normalize(started());
  const mine = clone(base); mine.roles[0].name = "Chair";
  const theirs = clone(base); theirs.roles[0].people.push({ name: "New", photo: "" });
  assert.deepEqual(S.merge3(base, mine, theirs).conflicts, ["roles"]);
});

test("validate refuses content the website could not read", () => {
  const ok = S.normalize(started());
  assert.doesNotThrow(() => S.validate(clone(ok)));
  const noRoles = clone(ok); noRoles.roles = [];
  assert.throws(() => S.validate(noRoles), /at least one role/);
  const badParent = clone(ok); badParent.roles[0].parent = "ghost";
  assert.throws(() => S.validate(badParent), /no longer exists/);
  const dup = clone(ok); dup.roles.push({ ...dup.roles[0] });
  assert.throws(() => S.validate(dup), /share one id/);
  const notList = clone(ok); notList.site.events = {};
  assert.throws(() => S.validate(notList), /"events" must be a list/);
  const badForm = clone(ok); badForm.site.registrations = [{ title: "x" }];
  assert.throws(() => S.validate(badForm), /registration form is malformed/);
  assert.throws(() => S.validate(null), /not in the shape/);
  const huge = clone(ok); huge.site.hero.sub = "x".repeat(1024 * 1024);
  assert.throws(() => S.validate(huge), /far larger/);
});

test("save writes the new content, keeps a backup of the old one and reads it back", async () => {
  const { team, site, dir } = make(started());
  const { data } = await site.load();
  data.site.hero.title = "New title";
  const r = await site.save(data);
  assert.equal(r.status, "saved");
  assert.equal(r.verified, true);
  assert.equal(team.row.data.site.hero.title, "New title");
  const list = site.backups.list();
  assert.equal(list.length, 1);
  assert.equal(list[0].reason, "before-save");
  assert.equal(site.backups.read(list[0].file).site.hero.title, "Ideas worth");
  assert.ok(fs.readdirSync(dir).every((f) => S.BACKUP_RE.test(f)));
});

test("save with no changes sends nothing", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  const r = await site.save(data);
  assert.equal(r.status, "nochange");
  assert.ok(!team.calls.includes("save_hierarchy"));
});

test("save keeps a section that the website changed meanwhile, and says so", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  team.row.data.site.next = { theme: "Edited on the website" }; // someone edits on the site
  data.site.hero.title = "My edit";
  const r = await site.save(data);
  assert.equal(r.status, "saved");
  assert.deepEqual(r.fromWebsite, ["next"]);
  assert.equal(team.row.data.site.hero.title, "My edit");
  assert.equal(team.row.data.site.next.theme, "Edited on the website");
  assert.equal(r.data.site.next.theme, "Edited on the website");
});

test("save stops on a real conflict, writes nothing, and obeys the choice afterwards", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  team.row.data.site.hero = { title: "Website's title" };
  data.site.hero.title = "My title";
  const first = await site.save(data);
  assert.equal(first.status, "conflict");
  assert.deepEqual(first.conflicts, ["hero"]);
  assert.ok(!team.calls.includes("save_hierarchy"));
  assert.equal(team.row.data.site.hero.title, "Website's title");

  const theirs = await site.save(data, "theirs");
  assert.equal(theirs.status, "nochange"); // the website already has its own version
  assert.equal(team.row.data.site.hero.title, "Website's title");

  const mine = await site.save(data, "mine");
  assert.equal(mine.status, "saved");
  assert.equal(team.row.data.site.hero.title, "My title");
});

test("two saves in a row: the second sees the first as its starting point", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  data.site.hero.title = "One";
  await site.save(data);
  data.site.hero.title = "Two";
  const r = await site.save(data);
  assert.equal(r.status, "saved");
  assert.equal(team.row.data.site.hero.title, "Two");
});

test("save refuses before load, with a bad choice, or with malformed content", async () => {
  const { site } = make(started());
  await assert.rejects(() => site.save(S.normalize(started())), /Load the website first/);
  await site.load();
  await assert.rejects(() => site.save(S.normalize(started()), "both"), /Bad choice/);
  await assert.rejects(() => site.save({ roles: [], site: {} }), /at least one role/);
});

test("a missing content row stops everything", async () => {
  const team = { select: async () => [], rpc: async () => assert.fail("must not save") };
  const site = S.createSite({ team, getPassword: () => "pw", backupDir: tmp() });
  await assert.rejects(() => site.load(), /content row wasn't found/);
});

test("a wrong board password surfaces as an auth error and leaves the base alone", async () => {
  const team = fakeTeam(started());
  let pw = "pw";
  const site = S.createSite({ team, getPassword: () => pw, backupDir: tmp() });
  const { data } = await site.load();
  pw = "nope";
  data.site.hero.title = "x";
  await assert.rejects(() => site.save(data), (e) => e.code === "auth");
});

test("a network failure while saving says the save may or may not have happened", async () => {
  const team = fakeTeam(started());
  const site = S.createSite({ team, getPassword: () => "pw", backupDir: tmp() });
  const { data } = await site.load();
  team.rpc = async () => { throw new backend.BackendError("Can't reach TEDX-Team.", "network"); };
  data.site.hero.title = "x";
  await assert.rejects(() => site.save(data), /may or may not have gone through/);
});

test("when the read-back differs, the app adopts what the website really has", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  const real = team.rpc;
  team.rpc = async (n, a) => { await real(n, a); team.row.data.site.next = { theme: "Someone else, right after" }; };
  data.site.hero.title = "x";
  const r = await site.save(data);
  assert.equal(r.verified, false);
  assert.equal(r.data.site.next.theme, "Someone else, right after");
});

test("maintenance changes only the switch, keeps website edits, and leaves unsaved edits alone", async () => {
  const { team, site } = make(started());
  const { data } = await site.load();
  team.row.data.site.next = { theme: "Changed on the website" };
  const r = await site.setMaintenance(true);
  assert.deepEqual(r, { on: true, changed: true });
  assert.equal(team.row.data.site.maint.on, true);
  assert.equal(team.row.data.site.next.theme, "Changed on the website");
  assert.equal(site.backups.list()[0].reason, "before-maint");

  // The window still has its old draft. Saving it must not undo the maintenance switch or the website edit.
  data.site.maint.on = true; // the window syncs this part after the switch
  data.site.hero.title = "Edit made in the app";
  const s = await site.save(data);
  assert.equal(s.status, "saved");
  assert.equal(team.row.data.site.maint.on, true);
  assert.equal(team.row.data.site.next.theme, "Changed on the website");
  assert.equal(team.row.data.site.hero.title, "Edit made in the app");
});

test("maintenance already in the wanted state does nothing", async () => {
  const { team, site } = make(started());
  await site.load();
  const r = await site.setMaintenance(false);
  assert.deepEqual(r, { on: false, changed: false });
  assert.ok(!team.calls.includes("save_hierarchy"));
  await assert.rejects(() => site.setMaintenance("yes"), /Bad value/);
});

test("maintenance reports it when the server accepted but did not apply", async () => {
  const { team, site } = make(started());
  await site.load();
  team.rpc = async () => null; // pretends to save, changes nothing
  await assert.rejects(() => site.setMaintenance(true), /still shows the old setting/);
});

test("backups: parse both formats, reject nonsense, keep only the newest 40", () => {
  const doc = S.normalize(started());
  assert.equal(S.parseBackup(S.envelope(doc)).site.hero.title, "Ideas worth");
  assert.equal(S.parseBackup(JSON.stringify(started())).roles[0].id, "r1");
  assert.throws(() => S.parseBackup("not json"), /isn't a backup/);
  assert.throws(() => S.parseBackup("{}"), /isn't a website backup/);
  assert.throws(() => S.parseBackup(JSON.stringify({ roles: [], site: {} })), /no team roles/);

  let t = Date.parse("2026-12-01T10:00:00");
  const b = S.createBackups(tmp(), () => new Date((t += 1000)));
  for (let i = 0; i < 45; i++) b.write(doc, "before-save");
  const list = b.list();
  assert.equal(list.length, 40);
  assert.ok(list[0].file > list[39].file, "newest first");
  assert.throws(() => b.read("../../etc/passwd"), /Unknown backup/);
  assert.throws(() => b.read("site-20261201-100000-x.json.exe"), /Unknown backup/);
});

test("changedSections names what differs", () => {
  const a = S.normalize(started());
  const b = clone(a); b.site.hero.title = "x"; b.roles[0].name = "y";
  assert.deepEqual(S.changedSections(a, b).sort(), ["hero", "roles"]);
  assert.deepEqual(S.changedSections(a, clone(a)), []);
});

/* ---------- media ---------- */
test("image upload sends a multipart form with the password and the file", async () => {
  let seen;
  const fetchImpl = async (url, o) => { seen = { url, o }; return { ok: true, status: 200, text: async () => JSON.stringify({ url: "/m/abc.jpg" }) }; };
  const team = backend.createClient({ name: "T", url: "https://x.supabase.co", key: "k" }, fetchImpl);
  const r = await media.uploadImage(team, "pw", { bytes: new Uint8Array([1, 2, 3]).buffer, type: "image/jpeg" });
  assert.deepEqual(r, { url: "/m/abc.jpg", png: false });
  assert.equal(seen.url, "https://x.supabase.co/functions/v1/upload-media");
  assert.match(seen.o.headers["Content-Type"], /^multipart\/form-data; boundary=/);
  assert.equal(seen.o.headers.apikey, "k");
  const body = seen.o.body.toString("latin1");
  assert.match(body, /name="password"\r\n\r\npw\r\n/);
  assert.match(body, /name="file"; filename="photo.jpg"\r\nContent-Type: image\/jpeg\r\n\r\n\x01\x02\x03\r\n/);
  assert.ok(!seen.o.headers["Content-Type"].includes("json"));
});

test("png uploads are flagged so the website knows about transparency", async () => {
  const team = { upload: async () => ({ url: "/m/a.png" }) };
  assert.deepEqual(await media.uploadImage(team, "pw", { bytes: Buffer.from([1]), type: "image/png" }), { url: "/m/a.png", png: true });
});

test("image upload refuses wrong types, empty and oversized files", async () => {
  const team = { upload: async () => assert.fail("must not upload") };
  await assert.rejects(() => media.uploadImage(team, "pw", { bytes: Buffer.from([1]), type: "image/gif" }), /JPG, PNG or WEBP/);
  await assert.rejects(() => media.uploadImage(team, "pw", { bytes: Buffer.alloc(0), type: "image/jpeg" }), /empty/);
  await assert.rejects(() => media.uploadImage(team, "pw", { bytes: Buffer.alloc(media.IMAGE_MAX + 1), type: "image/jpeg" }), /over 6 MB/);
  await assert.rejects(() => media.uploadImage({ upload: async () => ({}) }, "pw", { bytes: Buffer.from([1]), type: "image/jpeg" }), /did not return/);
});

test("video upload signs, then PUTs to the signed address", async () => {
  const calls = [];
  const team = {
    fn: async (name, body) => { calls.push(["fn", name, body]); return { uploadUrl: "https://r2.example/put?sig=1", publicUrl: "/m/v.mp4" }; },
    putSigned: async (url, bytes, type) => { calls.push(["put", url, bytes.length, type]); },
  };
  const r = await media.uploadVideo(team, "pw", { bytes: Buffer.alloc(10), type: "video/mp4" });
  assert.deepEqual(r, { url: "/m/v.mp4" });
  assert.deepEqual(calls[0], ["fn", "upload-media", { password: "pw", action: "sign", type: "video/mp4" }]);
  assert.deepEqual(calls[1], ["put", "https://r2.example/put?sig=1", 10, "video/mp4"]);
});

test("video upload refuses wrong types and anything over 50 MB, and non-https signed addresses", async () => {
  const team = { fn: async () => assert.fail("must not sign"), putSigned: async () => {} };
  await assert.rejects(() => media.uploadVideo(team, "pw", { bytes: Buffer.alloc(1), type: "video/avi" }), /MP4, WEBM or MOV/);
  await assert.rejects(() => media.uploadVideo(team, "pw", { bytes: Buffer.alloc(media.VIDEO_MAX + 1), type: "video/mp4" }), /limit is 50 MB/);
  assert.equal(media.videoType("clip.MOV"), "video/quicktime");
  assert.equal(media.videoType("clip.avi"), null);
  const real = backend.createClient({ name: "T", url: "https://x.supabase.co", key: "k" }, async () => assert.fail("must not fetch"));
  await assert.rejects(() => real.putSigned("http://evil.example/put", Buffer.alloc(1), "video/mp4"), /isn't https/);
});
