const test = require("node:test");
const assert = require("node:assert");
const SL = require("../src/renderer/site-logic");
const S = require("../src/main/site");

const doc = () => S.normalize({
  roles: [
    { id: "r1", name: "President", parent: null, people: [] },
    { id: "r2", name: "Marketing", parent: "r1", people: [] },
    { id: "r3", name: "Design", parent: "r2", people: [] },
    { id: "r4", name: "Logistics", parent: "r1", people: [] },
  ],
  site: { sponsors: [] },
});

test("every section key and block path points at something in the website's own defaults", () => {
  const d = doc();
  for (const sec of SL.SECTIONS) {
    for (const k of sec.keys) assert.ok(k === "roles" || k in d.site, `${sec.id}: ${k} is not a site key`);
    for (const b of sec.blocks) {
      if (b.kind === "fields" || b.kind === "list") {
        const target = SL.get(d, b.path);
        assert.ok(target !== undefined && target !== null, `${sec.id}: ${b.path} is missing`);
        if (b.kind === "list") assert.ok(Array.isArray(target), `${sec.id}: ${b.path} is not a list`);
        if (b.kind === "fields") for (const f of b.fields) assert.ok(typeof f.l === "string" && f.k, `${sec.id}: bad field`);
      }
    }
  }
  // each top-level site key is editable somewhere, except none left out by accident
  const covered = new Set(SL.SECTIONS.flatMap((s) => s.keys));
  for (const k of Object.keys(d.site)) assert.ok(covered.has(k), `site key "${k}" has no editor`);
});

test("new list items match what the website creates", () => {
  const ann = SL.SECTIONS.find((s) => s.id === "announcements").blocks[1].make();
  assert.equal(ann.tag, "Announcement");
  assert.equal(ann.popup, true);
  assert.equal(ann.banner, false);
  assert.ok(ann.id);
  const reg = SL.REG_TPL;
  assert.equal(reg.open, true);
  assert.equal(reg.button, "Register");
  assert.deepEqual(reg.fields, []);
  assert.equal(SL.FLD_TPL.required, true);
  assert.notEqual(SL.newId(), SL.newId());
});

test("sections that changed are found, including the team", () => {
  const a = doc(), b = SL.clone(a);
  b.site.hero.title = "x";
  b.roles[1].name = "Marketing & PR";
  assert.deepEqual(SL.changedKeys(a, b).sort(), ["hero", "roles"]);
  assert.deepEqual(SL.titlesOf(["hero", "roles", "next", "regHead", "registrations"]), ["Hero", "Team", "Next event", "Registration forms"]);
  assert.equal(SL.sectionChanged(SL.byId("team"), a, b), true);
  assert.equal(SL.sectionChanged(SL.byId("about"), a, b), false);
});

test("photo links resolve the way the website's cdn() does", () => {
  const media = { base: "https://m.example/", from: "https://p.supabase.co/storage/v1/object/public/site-media/", site: "https://site.example" };
  assert.equal(SL.resolveMedia("/m/abc.jpg", media), "https://m.example/abc.jpg");
  assert.equal(SL.resolveMedia(media.from + "abc.jpg", media), "https://m.example/abc.jpg");
  assert.equal(SL.resolveMedia("https://msa.edu.eg/x.jpg", media), "https://msa.edu.eg/x.jpg");
  assert.equal(SL.resolveMedia("http://insecure.example/x.jpg", media), "");
  assert.equal(SL.resolveMedia("javascript:alert(1)", media), "");
  assert.equal(SL.resolveMedia("", media), "");
  assert.equal(SL.resolveMedia(null, media), "");
});

test("moving items in a list", () => {
  const l = [1, 2, 3];
  assert.equal(SL.move(l, 0, -1), false);
  assert.equal(SL.move(l, 2, 1), false);
  assert.equal(SL.move(l, 1, 1), true);
  assert.deepEqual(l, [1, 3, 2]);
});

test("team tree: order, depth, descendants, parents and removal", () => {
  const roles = doc().roles;
  assert.deepEqual(SL.orderedRoles(roles).map((x) => [x.role.id, x.depth]), [["r1", 0], ["r2", 1], ["r3", 2], ["r4", 1]]);
  assert.deepEqual(SL.descendants(roles, "r1").sort(), ["r2", "r3", "r4"]);
  assert.deepEqual(SL.descendants(roles, "r2"), ["r3"]);
  assert.deepEqual(SL.canBeParent(roles, roles[1]).map((r) => r.id).sort(), ["r1", "r4"]); // not itself, not its own child
  const r = SL.removeRole(roles, "r2");
  assert.deepEqual(r.roles.map((x) => x.id), ["r1", "r4"]);
  assert.equal(r.removed, 2);
});

test("team tree survives a cycle or a missing parent without losing roles", () => {
  const roles = [
    { id: "a", name: "A", parent: "b", people: [] },
    { id: "b", name: "B", parent: "a", people: [] },
    { id: "c", name: "C", parent: "ghost", people: [] },
  ];
  assert.deepEqual(SL.orderedRoles(roles).map((x) => x.role.id).sort(), ["a", "b", "c"]);
  assert.deepEqual(SL.descendants(roles, "a"), ["b"]); // terminates
});

test("moving a role swaps it with its sibling only", () => {
  const roles = doc().roles;
  assert.equal(SL.moveRole(roles, "r4", -1), true);
  assert.deepEqual(roles.filter((r) => r.parent === "r1").map((r) => r.id), ["r4", "r2"]);
  assert.equal(SL.moveRole(roles, "r4", -1), false);
  assert.equal(SL.moveRole(roles, "r3", 1), false); // only child
  assert.equal(SL.moveRole(roles, "nope", 1), false);
});

test("duplicating a form: closed, no limit, new ids, conditions follow the copies", () => {
  const f = {
    id: "f1", title: "Attendee", open: true, closes: "2026-11-18T23:00", limit: "300",
    fields: [{ id: "q1", label: "Type", type: "select", options: "A,B" }, { id: "q2", label: "ID", type: "file", showQ: "q1", showEq: "B" }],
  };
  const n = SL.dupForm(f);
  assert.notEqual(n.id, f.id);
  assert.equal(n.title, "Attendee (copy)");
  assert.equal(n.open, false);
  assert.ok(!("closes" in n) && !("limit" in n));
  assert.notEqual(n.fields[0].id, "q1");
  assert.equal(n.fields[1].showQ, n.fields[0].id);
  assert.equal(f.fields[1].showQ, "q1", "the original is untouched");
  assert.equal(f.limit, "300");
});

test("deleting or moving a question clears conditions that would point nowhere", () => {
  const f = { fields: [
    { id: "q1", label: "A", type: "select", options: "x,y" },
    { id: "q2", label: "B", type: "text", showQ: "q1", showEq: "x" },
    { id: "q3", label: "C", type: "text", showQ: "q1", showEq: "y" },
  ] };
  SL.removeQuestion(f, 0);
  assert.deepEqual(f.fields.map((q) => [q.showQ, q.showEq]), [["", ""], ["", ""]]);

  const g = { fields: [
    { id: "q1", label: "A", type: "select", options: "x" },
    { id: "q2", label: "B", type: "text", showQ: "q1", showEq: "x" },
  ] };
  SL.move(g.fields, 0, 1); // the question it depends on is now below it
  assert.equal(SL.fixConditions(g), 1);
  assert.equal(g.fields[0].showQ, "");
  assert.equal(SL.fixConditions(g), 0);
  assert.deepEqual(SL.priorChoices({ fields: [{ id: "a", label: "A", type: "choice" }, { id: "b", label: "", type: "select" }, { id: "c", label: "C", type: "text" }, { id: "d" }] }, 3).map((q) => q.id), ["a"]);
});

test("checks flag likely mistakes and stay quiet on good content", () => {
  const good = doc();
  good.site.registrations = [{ id: "f", title: "Attendee", open: true, fields: [{ id: "q1", label: "Name", type: "text" }, { id: "q2", label: "Role", type: "select", options: "A, B" }] }];
  assert.deepEqual(SL.check(good), []);

  const bad = SL.clone(good);
  bad.site.registrations = [{ id: "f", title: "Broken", open: true, limit: "abc", closes: "tomorrow", fields: [
    { id: "q1", label: "", type: "text" },
    { id: "q2", label: "Pick", type: "choice", options: " , " },
    { id: "q3", label: "Dup", type: "text", showQ: "q9" },
    { id: "q3", label: "Dup2", type: "text" },
  ] }, { id: "g", title: "Empty", open: true, fields: [] }];
  bad.site.announcements = [{ id: "a", title: "News", from: "2026-12-05T10:00", until: "2026-12-01T10:00" }];
  bad.site.hero.title = "";
  bad.site.contact.email = "not-an-email";
  const text = SL.check(bad).join("\n");
  for (const part of ["question 1 has no text", "“Pick” has no options", "share an id", "missing or below it", "limit isn't a positive number", "closing time isn't a valid date", "Empty” is open but has no questions", "hide before it shows", "hero title is empty", "doesn't look like an email"]) {
    assert.ok(text.includes(part), `missing warning: ${part}\n${text}`);
  }
});
