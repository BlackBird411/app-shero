// TEDxBird chat management, stats and change log.
// Same database functions the website's /tedxbird page, /analytics page and club page already call.
// The chat functions want a session token, which chat_staff_login hands out for the board password.
// Both the password and the token stay in the main process. The window can only ask for the actions listed here.
// No Electron imports, so it can be tested with plain Node.
const { BackendError } = require("./backend");

// What the window may ask for. Reading chat messages and posting are not in this list on purpose.
const CALLS = new Set([
  "chat_admin_get", "chat_admin_save", "chat_admin_archive", "chat_admin_reorder", "chat_admin_pin_reset",
  "chat_mute", "chat_unmute", "chat_mutes_list",
]);
const CHANGES = new Set(["chat_admin_save", "chat_admin_archive", "chat_admin_reorder", "chat_admin_pin_reset", "chat_mute", "chat_unmute"]);
const TARGETS = new Set(["all", "leaders", "committee", "position", "member", "account"]);
const KINDS = new Set(["text", "announce"]);
const LOG_LIMIT = 500; // same as the website's change log

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v, max) => typeof v === "string" && v.length <= max;
const isId = (v) => typeof v === "string" && v.length > 0 && v.length <= 100;

function bad(message) { throw new Error(message); }

// Checks what the window sent before it goes to the server. The server checks again; this keeps odd input out.
function cleanArgs(name, a) {
  if (a === undefined) a = {};
  if (!isObject(a)) bad("Bad chat request.");
  switch (name) {
    case "chat_admin_get":
    case "chat_mutes_list":
      return {};
    case "chat_admin_save": {
      const d = a.p_data;
      if (a.p_id !== null && a.p_id !== undefined && !isId(a.p_id)) bad("Bad channel.");
      if (!isObject(d)) bad("Bad channel details.");
      if (!isText(d.name, 80) || !isText(d.topic ?? "", 200) || !isText(d.category ?? "", 40)) bad("The channel name, topic or group is too long.");
      if (!KINDS.has(d.kind)) bad("Unknown channel type.");
      const sort = String(d.sort);
      if (!/^\d{1,4}$/.test(sort)) bad("Order must be a whole number from 0 to 9999.");
      if (!Array.isArray(d.rules) || d.rules.length > 60) bad("Bad access rules.");
      const rules = d.rules.map((r) => {
        if (!isObject(r) || !TARGETS.has(r.target) || typeof r.can_write !== "boolean") bad("Bad access rule.");
        const plain = r.target === "all" || r.target === "leaders";
        if (plain ? r.target_id != null : !isId(r.target_id)) bad("An access rule is missing who it is for.");
        return { target: r.target, target_id: plain ? null : r.target_id, can_write: r.can_write };
      });
      return { p_id: a.p_id ?? null, p_data: { name: d.name, topic: d.topic ?? "", category: d.category ?? "", kind: d.kind, sort, rules } };
    }
    case "chat_admin_archive":
      if (!isId(a.p_id) || typeof a.p_archived !== "boolean") bad("Bad channel.");
      return { p_id: a.p_id, p_archived: a.p_archived };
    case "chat_admin_reorder": {
      if (!Array.isArray(a.p_items) || !a.p_items.length || a.p_items.length > 300) bad("Bad channel order.");
      const items = a.p_items.map((it) => {
        if (!isObject(it) || !isId(it.id) || !Number.isInteger(it.sort) || it.sort < 0 || it.sort > 9999 || !isText(it.category ?? "", 40)) bad("Bad channel order.");
        return { id: it.id, sort: it.sort, category: it.category ?? "" };
      });
      return { p_items: items };
    }
    case "chat_admin_pin_reset":
    case "chat_unmute":
      if (!isId(a.p_member)) bad("Choose a member.");
      return { p_member: a.p_member };
    case "chat_mute": {
      if (!isId(a.p_member)) bad("Choose a member.");
      const mins = a.p_minutes ?? null;
      if (mins !== null && !(Number.isInteger(mins) && mins > 0 && mins <= 525600)) bad("Choose how long to mute for.");
      const why = a.p_reason == null ? null : String(a.p_reason).trim().slice(0, 200) || null;
      return { p_member: a.p_member, p_minutes: mins, p_reason: why };
    }
    default:
      return bad("Unknown chat action.");
  }
}

const isExpired = (e) => /^session expired/i.test((e && e.message) || "");

// The chat functions answer sign-in refusals with { error } and HTTP 200 as well as with an HTTP error.
function checked(j) {
  if (j && typeof j.error === "string") {
    throw new BackendError(j.error, /^session expired/i.test(j.error) ? "server" : /wrong password/i.test(j.error) ? "auth" : "server");
  }
  return j;
}

function createChat({ team, getPassword }) {
  let token = null;
  let me = null;
  let generation = 0; // bumps on sign-out, so a late sign-in can't bring a token back
  let signingIn = null;

  const password = () => {
    const pw = getPassword();
    if (!pw) throw new Error("Sign in first.");
    return pw;
  };

  async function doSignIn() {
    const mine = generation;
    let j;
    try {
      j = checked(await team.rpc("chat_staff_login", { p_password: password() }));
    } catch (e) {
      // A refused chat sign-in is not the same as the board password having changed, so it must not sign the app out.
      if (e.code === "auth" || /wrong password/i.test(e.message)) throw new BackendError("The chat server did not accept the board password.", "chat_auth");
      throw e;
    }
    if (!j || typeof j.token !== "string" || !j.token) throw new BackendError("The chat server did not start a session.", "server");
    if (mine !== generation) throw new Error("Signed out.");
    token = j.token;
    me = j.me && typeof j.me === "object" ? { kind: String(j.me.kind || ""), name: String(j.me.name || "") } : null;
  }

  // One sign-in at a time, however many calls are waiting for it.
  function signIn() {
    if (signingIn) return signingIn;
    const p = doSignIn().finally(() => { if (signingIn === p) signingIn = null; });
    signingIn = p;
    return p;
  }

  async function call(name, args) {
    if (!CALLS.has(name)) throw new Error("Unknown chat action.");
    const clean = cleanArgs(name, args);
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!token) await signIn();
      try {
        return checked(await team.rpc(name, { ...clean, p_token: token }));
      } catch (e) {
        // An expired session is refused before anything happens, so signing in again and retrying once is safe.
        if (attempt === 0 && isExpired(e)) { token = null; continue; }
        if (e.code === "network" && CHANGES.has(name)) {
          e.message = "No reply from the server, so the change may or may not have been saved. Reload this page to see what the server has.";
        }
        throw e;
      }
    }
    throw new Error("The chat session kept expiring. Try again.");
  }

  // Visits per day (the website's analytics page): [{ day, visits, uniques, registrations }]
  async function stats() {
    const rows = await team.rpc("analytics_stats", { p: password() });
    if (!Array.isArray(rows)) throw new Error("The visit numbers came back in an unexpected shape.");
    return rows
      .filter((r) => r && /^\d{4}-\d\d-\d\d$/.test(String(r.day)))
      .map((r) => ({ day: String(r.day), visits: Number(r.visits) || 0, uniques: Number(r.uniques) || 0, registrations: Number(r.registrations) || 0 }));
  }

  // The change log (the website's Logs tab): newest first, at most 500 rows.
  async function logs() {
    const rows = await team.rpc("board_logs_list", { p: password(), lim: LOG_LIMIT });
    if (!Array.isArray(rows)) throw new Error("The change log came back in an unexpected shape.");
    const s = (v) => (v === null || v === undefined ? "" : String(v));
    return rows.filter(isObject).map((r) => ({ at: s(r.at), kind: s(r.kind), area: s(r.area), action: s(r.action), old_val: s(r.old_val), new_val: s(r.new_val), ip: s(r.ip) }));
  }

  // Signing out: drop the token and end the chat session on the server (nobody waits for that).
  function forget() {
    generation++;
    const t = token;
    token = null;
    me = null;
    if (t) team.rpc("chat_logout", { p_token: t }).catch(() => {});
  }

  return { call, stats, logs, forget, who: () => me };
}

module.exports = { CALLS, cleanArgs, createChat, LOG_LIMIT };