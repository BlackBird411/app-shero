// All Supabase traffic goes through here. No Electron imports, so it can be tested with plain Node.
const TIMEOUT_MS = 20000;

class BackendError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code; // "network" | "auth" | "server"
  }
}

function createClient(project, fetchImpl = fetch) {
  async function request(path, { method = "GET", body, raw, headers, api = "/rest/v1/", timeout = TIMEOUT_MS } = {}) {
    let res, text;
    try {
      res = await fetchImpl(project.url + api + path, {
        method,
        headers: { apikey: project.key, ...(raw === undefined ? { "Content-Type": "application/json" } : {}), ...headers },
        body: raw !== undefined ? raw : body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch {
      throw new BackendError("Can't reach " + project.name + ". Check your internet connection.", "network");
    }
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const msg = (json && (json.message || json.error || json.hint)) || "Request failed (HTTP " + res.status + ")";
      throw new BackendError(msg, /wrong password/i.test(msg) ? "auth" : "server");
    }
    return json;
  }
  return {
    rpc: (name, args = {}) => request("rpc/" + name, { method: "POST", body: args }),
    select: (path) => request(path),
    // Edge functions. Longer timeout: sending an email goes through Apps Script and can be slow.
    fn: (name, body) => request(name, { method: "POST", body, api: "/functions/v1/", timeout: 60000 }),
    // A multipart upload to an edge function (the website's photo upload). file = { name, type, bytes: Buffer }.
    upload(name, fields, file) {
      const boundary = "----tedxcontrol" + Math.random().toString(16).slice(2);
      const parts = [];
      for (const [k, v] of Object.entries(fields)) {
        parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
      }
      parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`), file.bytes, Buffer.from(`\r\n--${boundary}--\r\n`));
      return request(name, {
        method: "POST", raw: Buffer.concat(parts), api: "/functions/v1/", timeout: 120000,
        headers: { "Content-Type": "multipart/form-data; boundary=" + boundary },
      });
    },
    // A direct upload to a presigned storage URL that the server handed out (large videos).
    async putSigned(url, bytes, type) {
      if (!/^https:\/\//i.test(String(url))) throw new BackendError("The server gave an upload address that isn't https.", "server");
      let res;
      try {
        res = await fetchImpl(url, { method: "PUT", headers: { "Content-Type": type }, body: bytes, signal: AbortSignal.timeout(10 * 60 * 1000) });
      } catch {
        throw new BackendError("The upload was interrupted. Check your internet connection and try again.", "network");
      }
      if (!res.ok) throw new BackendError("The upload was refused (HTTP " + res.status + ").", "server");
    },
  };
}

// "YYYY-MM-DDTHH:MM" as read on a Cairo clock. The site stores closing times in this shape.
function cairoNow(date = new Date()) {
  const p = {};
  new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(date).forEach((x) => { p[x.type] = x.value; });
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

function formStatus(form, full, now) {
  if (form.hidden) return "hidden";
  if (form.open === false) return "closed";
  if (/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(form.closes || "") && form.closes.slice(0, 16) <= now) return "closed";
  if (full) return "full";
  return "open";
}

// Last `n` calendar days ending today, with zeros for days that have no row.
function fillDays(rows, today, n = 14) {
  const byDay = new Map((rows || []).map((r) => [r.day, r]));
  const end = Date.parse(today + "T00:00:00Z");
  return Array.from({ length: n }, (_, i) => {
    const day = new Date(end - (n - 1 - i) * 86400000).toISOString().slice(0, 10);
    const r = byDay.get(day) || {};
    return { day, visits: r.visits || 0, uniques: r.uniques || 0, registrations: r.registrations || 0 };
  });
}

async function verifyBoard(team, password) {
  return (await team.rpc("verify_board", { p: password })) === true;
}

// Small on purpose: aggregates plus the ~11 KB site settings row. No response rows, no images.
async function loadOverview(team, password, date = new Date()) {
  const [stats, alerts, full, rows] = await Promise.all([
    team.rpc("analytics_stats", { p: password }),
    team.rpc("reg_alerts", { p: password }),
    team.rpc("reg_full_forms"),
    team.select("team_hierarchy?id=eq.1&select=data"),
  ]);
  const site = rows?.[0]?.data?.site || {};
  const now = cairoNow(date);
  const limits = new Map((alerts || []).map((a) => [a.out_form, a]));
  const fullIds = new Set(full || []);
  return {
    fetchedAt: date.toISOString(),
    maintenance: site.maint?.on === true,
    days: fillDays(stats, now.slice(0, 10)),
    forms: (site.registrations || []).map((f) => {
      const l = limits.get(f.id);
      return {
        title: f.title || "Untitled form",
        status: formStatus(f, fullIds.has(f.id), now),
        count: l?.out_count ?? null,
        limit: l?.out_limit ?? null,
      };
    }),
  };
}

// One tiny request per project, timed.
async function checkHealth(team, scanner) {
  async function probe(fn) {
    const start = Date.now();
    try {
      await fn();
      return { ok: true, ms: Date.now() - start };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }
  const [t, s] = await Promise.all([
    probe(() => team.select("team_hierarchy?id=eq.1&select=updated_at")),
    probe(() => scanner.rpc("usher_me", { p_session: "" })),
  ]);
  return { team: t, scanner: s };
}

/* ---------- registrations ---------- */
// The responses functions answer HTTP 200 with { ok: false, error } on a bad password.
function checkResponses(j) {
  if (j && j.ok) return j;
  const msg = (j && j.error) || "Request failed";
  const code = /too many/i.test(msg) ? "locked" : /wrong password/i.test(msg) ? "resp_auth" : "server";
  throw new BackendError(msg, code);
}

async function listResponses(team, password) {
  return checkResponses(await team.rpc("responses_list", { p: password })).rows || [];
}

async function markResponse(team, password, id, color) {
  checkResponses(await team.rpc("responses_mark", { p: password, rid: id, color: color || null }));
}

// Same call as the website's "Resend" button. It takes the board password, not the responses one.
async function resendEmail(team, boardPassword, id) {
  let j;
  try {
    j = await team.fn("register", { action: "resend", password: boardPassword, id });
  } catch (e) {
    if (e.code === "network") e.message = "No reply from the server, so the email may or may not have been sent. Refresh before trying again.";
    throw e;
  }
  return { ok: j?.ok === true, error: j?.ok ? "" : j?.error || "Mail failed" };
}

module.exports = { BackendError, createClient, cairoNow, formStatus, fillDays, verifyBoard, loadOverview, checkHealth, listResponses, markResponse, resendEmail };
