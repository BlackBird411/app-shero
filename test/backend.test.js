const test = require("node:test");
const assert = require("node:assert");
const b = require("../src/main/backend");

const project = { name: "Test", url: "https://example.invalid", key: "k" };
const reply = (status, body) => async () => ({ ok: status < 300, status, text: async () => body });

test("rpc posts the arguments with the publishable key", async () => {
  let seen;
  const client = b.createClient(project, async (url, opts) => {
    seen = { url, opts };
    return reply(200, "true")();
  });
  assert.strictEqual(await b.verifyBoard(client, "pw"), true);
  assert.strictEqual(seen.url, "https://example.invalid/rest/v1/rpc/verify_board");
  assert.strictEqual(seen.opts.headers.apikey, "k");
  assert.deepStrictEqual(JSON.parse(seen.opts.body), { p: "pw" });
});

test("errors are classified", async () => {
  const code = async (impl) => b.createClient(project, impl).rpc("x").catch((e) => e.code);
  assert.strictEqual(await code(reply(400, '{"message":"Wrong password"}')), "auth");
  assert.strictEqual(await code(reply(500, "<html>")), "server");
  assert.strictEqual(await code(async () => { throw new TypeError("fetch failed"); }), "network");
});

test("cairoNow uses Cairo time", () => {
  assert.strictEqual(b.cairoNow(new Date("2026-12-02T22:30:00Z")), "2026-12-03T00:30");
});

test("form status", () => {
  const now = "2026-12-02T10:00";
  assert.strictEqual(b.formStatus({}, false, now), "open");
  assert.strictEqual(b.formStatus({ hidden: true }, false, now), "hidden");
  assert.strictEqual(b.formStatus({ open: false }, false, now), "closed");
  assert.strictEqual(b.formStatus({ closes: "2026-12-02T09:59" }, false, now), "closed");
  assert.strictEqual(b.formStatus({ closes: "2026-12-02T10:01" }, true, now), "full");
});

test("overview fills missing days and merges limits", async () => {
  const data = {
    "rpc/analytics_stats": [{ day: "2026-12-02", visits: 5, uniques: 3, registrations: 1 }],
    "rpc/reg_alerts": [{ out_form: "a", out_limit: 10, out_count: 4 }],
    "rpc/reg_full_forms": [],
    "team_hierarchy?id=eq.1&select=data": [{ data: { site: { maint: { on: true }, registrations: [{ id: "a", title: "A" }, { id: "b" }] } } }],
  };
  const client = b.createClient(project, async (url) => reply(200, JSON.stringify(data[url.split("/rest/v1/")[1]]))());
  const o = await b.loadOverview(client, "pw", new Date("2026-12-02T08:00:00Z"));
  assert.strictEqual(o.days.length, 14);
  assert.strictEqual(o.days[0].day, "2026-11-19");
  assert.strictEqual(o.days[13].visits, 5);
  assert.strictEqual(o.days[12].visits, 0);
  assert.strictEqual(o.maintenance, true);
  assert.deepStrictEqual(o.forms[0], { title: "A", status: "open", count: 4, limit: 10 });
  assert.deepStrictEqual(o.forms[1], { title: "Untitled form", status: "open", count: null, limit: null });
});
