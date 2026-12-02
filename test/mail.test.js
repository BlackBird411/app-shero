const test = require("node:test");
const assert = require("node:assert/strict");
const { createMail } = require("../src/main/mail");

function setup({ result = { ok: true, threads: [] }, rows = [] } = {}) {
  const calls = [];
  const team = { fn: async (name, body) => { calls.push({ name, body }); return result; } };
  const backend = { listResponses: async (_team, password) => { calls.push({ audiencePassword: password }); return rows; } };
  const mail = createMail({ team, backend, getPassword: () => "board-secret" });
  return { mail, calls };
}

test("mail inbox call adds board password in the main process", async () => {
  const { mail, calls } = setup();
  const result = await mail.call({ action: "inbox", start: 25, max: 25 });
  assert.deepEqual(result, { ok: true, threads: [] });
  assert.deepEqual(calls, [{ name: "mail", body: { action: "inbox", start: 25, max: 25, password: "board-secret" } }]);
});

test("mail calls reject unknown actions and oversized recipient batches", async () => {
  const { mail, calls } = setup();
  await assert.rejects(mail.call({ action: "delete-all" }), /Unknown mail action/);
  await assert.rejects(mail.call({ action: "send", subject: "Hi", body: "Hello", recipients: Array.from({ length: 21 }, (_, i) => ({ email: `a${i}@example.com` })) }), /batches of up to 20/);
  assert.equal(calls.length, 0);
});

test("mail send validates recipient addresses and trims recipient data", async () => {
  const { mail, calls } = setup();
  await assert.rejects(mail.call({ action: "send", subject: "Hi", body: "Hello", recipients: [{ email: "not-an-email" }] }), /invalid/);
  await mail.call({ action: "send", subject: " Hi ", body: " Hello ", recipients: [{ email: " PERSON@example.com ", name: " Person " }] });
  assert.deepEqual(calls[0].body, { action: "send", subject: "Hi", body: "Hello", recipients: [{ email: "person@example.com", name: "Person" }], password: "board-secret" });
});

test("a wrong mail password is returned as an auth error", async () => {
  const { mail } = setup({ result: { ok: false, error: "Wrong password" } });
  await assert.rejects(mail.call({ action: "inbox" }), (e) => e.code === "auth");
});

test("audience password is used for one responses request only", async () => {
  const { mail, calls } = setup({ rows: [{ id: "one" }] });
  assert.deepEqual(await mail.loadAudience("responses-secret"), [{ id: "one" }]);
  assert.deepEqual(calls, [{ audiencePassword: "responses-secret" }]);
});
