const test = require("node:test");
const assert = require("node:assert");
const L = require("../src/renderer/reg-logic");
const backend = require("../src/main/backend");
const { createResponses, safeLink } = require("../src/main/responses");

const raw = (id, extra = {}, answers = {}) => ({
  id, form_title: "Attendees", status: "sent", created_at: "2026-12-01T10:00:00Z", mark: null,
  answers: Object.entries(answers).map(([q, a]) => ({ q, a })), ...extra,
});

test("duplicates, filters and counting", () => {
  const m = L.prepare([
    raw("new", { created_at: "2026-12-02T10:00:00Z" }, { "Full name": "Sara", "Mobile number": "+20 100 123 4567", "E-mail": "S@x.com" }),
    raw("old", { dup_old: true, dup_by: "new" }, { "Full name": "Sara", "Mobile number": "01001234567", "E-mail": "s@x.com " }),
    raw("red", { mark: "red", status: "error" }, { "Full name": "Omar", "Mobile number": "01200000000" }),
  ]);
  assert.strictEqual(m.rows[0].flags[0], "Newest registration (replaces 1 older)");
  assert.ok(m.rows[1].flags[0].startsWith("Old duplicate"));
  assert.ok(m.rows[0].flags.includes("Same mobile number as another registration"));
  const s = L.summary(m);
  assert.deepStrictEqual([s.total, s.sent, s.oldDup, s.red, s.flagged], [1, 1, 1, 1, 2]);
  const f = (x) => L.filterRows(m, { ...L.emptyFilters(), ...x }).map((r) => r.id);
  assert.deepStrictEqual(f({ q: "sara" }), ["new", "old"]);
  assert.deepStrictEqual(f({ status: "failed" }), ["red"]);
  assert.deepStrictEqual(f({ mark: "none" }), ["new", "old"]);
  assert.deepStrictEqual(f({ from: "2026-12-02" }), ["new"]);
  assert.deepStrictEqual(L.emailsOf(m, m.rows), ["s@x.com"]);
});

test("CSV cannot smuggle a formula into Excel", () => {
  assert.strictEqual(L.csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)");
  assert.strictEqual(L.csvCell("+cmd|x"), "'+cmd|x");
  assert.strictEqual(L.csvCell("+20 100 123"), "+20 100 123");
  assert.strictEqual(L.csvCell('a,"b"'), '"a,""b"""');
});

test("marking warns about the door, Alumni and lost notes", () => {
  const rows = [{ mark: "red", note: "left early" }, { mark: "blue", note: "" }, { mark: "", note: "" }];
  const text = (color) => L.markPlan(rows, color).warnings.join(" | ");
  assert.match(text("red"), /^2 QR code\(s\) will stop/);
  assert.match(text("red"), /stop showing as Alumni/);
  assert.match(text("green"), /starts working again/);
  assert.match(text(""), /note\(s\) will be deleted/);
  assert.strictEqual(L.markPlan([{ mark: "" }], "yellow").needsConfirm, false);
  assert.strictEqual(L.markPlan([{ mark: "yellow" }], "yellow").change.length, 0);
});

test("bulk resend skips save-only, red and old duplicates", () => {
  const rows = [{ status: "sent" }, { status: "saved" }, { status: "sent", mark: "red" }, { status: "error", dupOld: true }];
  assert.strictEqual(L.resendPlan(rows).send.length, 1);
  assert.deepStrictEqual(L.resendPlan(rows).skipped, { saved: 1, red: 1, old: 1 });
  assert.strictEqual(L.resendPlan([rows[2]]).send.length, 1);
});

test("bulk run stops on repeated failures, sign-in problems and Stop", async () => {
  const items = [1, 2, 3, 4, 5, 6];
  let r = await L.runBulk(items, async () => ({ ok: false, error: "quota" }));
  assert.deepStrictEqual([r.failed, r.notRun], [3, 3]);
  r = await L.runBulk(items, async () => ({ ok: false, error: "Wrong password.", code: "resp_auth" }));
  assert.deepStrictEqual([r.failed, r.notRun], [1, 5]);
  let n = 0;
  r = await L.runBulk(items, async () => ({ ok: true, n: n++ }), { shouldStop: () => n >= 2 });
  assert.deepStrictEqual([r.done, r.notRun], [2, 4]);
});

function fakeSession(handler) {
  const calls = [];
  const client = backend.createClient({ name: "T", url: "https://x.invalid", key: "k" }, async (url, opts) => {
    const call = { path: url.replace("https://x.invalid", ""), body: JSON.parse(opts.body) };
    calls.push(call);
    const [status, body] = handler(call);
    return { ok: status < 300, status, text: async () => JSON.stringify(body) };
  });
  let saved = null;
  const store = {
    saveResponsesPassword: (p) => { saved = p; }, loadResponsesPassword: () => saved,
    forgetResponsesPassword: () => { saved = null; },
  };
  return { calls, store, session: createResponses(client, store, backend), saved: () => saved };
}

test("responses calls match the website and the cache follows changes", async () => {
  const { calls, session } = fakeSession(({ path }) => {
    if (path.endsWith("responses_list")) return [200, { ok: true, rows: [{ id: "a", mark: "red", mark_note: "n", status: "error" }] }];
    if (path.endsWith("responses_mark")) return [200, { ok: true }];
    return [200, { ok: true, error: "" }];
  });
  await session.load({ password: "rp", remember: false });
  await session.mark("a", "");
  await session.resend("a", "board");
  const data = await session.load({});
  assert.deepStrictEqual(calls.map((c) => c.path), ["/rest/v1/rpc/responses_list", "/rest/v1/rpc/responses_mark", "/functions/v1/register"]);
  assert.deepStrictEqual(calls[1].body, { p: "rp", rid: "a", color: null });
  assert.deepStrictEqual(calls[2].body, { action: "resend", password: "board", id: "a" });
  assert.deepStrictEqual(data.rows[0], { id: "a", mark: null, mark_note: null, status: "sent", error: "" });
});

test("a wrong responses password is dropped, a lockout keeps the saved one", async () => {
  let answer = { ok: true, rows: [] };
  const s = fakeSession(() => [200, answer]);
  await s.session.load({ password: "rp", remember: true });
  answer = { ok: false, error: "Too many wrong attempts. Try again in 15 minutes." };
  await assert.rejects(s.session.load({ force: true }), { code: "locked" });
  assert.strictEqual(s.saved(), "rp");
  answer = { ok: false, error: "Wrong password." };
  await assert.rejects(s.session.load({ force: true }), { code: "resp_auth" });
  assert.strictEqual(s.saved(), null);
  const before = s.calls.length;
  await assert.rejects(s.session.load({}), { code: "resp_auth" });
  assert.strictEqual(s.calls.length, before, "no further attempts without a password");
});

test("a rejected board password on resend is reported as such", async () => {
  const client = backend.createClient({ name: "T", url: "https://x.invalid", key: "k" },
    async () => ({ ok: false, status: 401, text: async () => '{"error":"Wrong password"}' }));
  await assert.rejects(backend.resendEmail(client, "bad", "a"), { code: "auth" });
});

test("only https links open", () => {
  assert.ok(safeLink("https://example.com/a.jpg"));
  for (const bad of ["http://x.com", "file:///C:/a", "javascript:alert(1)", "https://u:p@x.com", "nonsense"]) {
    assert.strictEqual(safeLink(bad), null, bad);
  }
});
