// Website content: load, safe save, maintenance switch, backups. No Electron imports, so it can be tested with plain Node.
//
// The website keeps ALL its content in one row (team_hierarchy id=1, column data = { roles, site }) and
// save_hierarchy replaces the whole row. So a save from here could silently erase an edit made on the website
// in the meantime. To prevent that, every save re-reads the row, compares it with what this app loaded,
// keeps sections that only the website changed, and stops when both sides changed the same section.
const fs = require("node:fs");
const path = require("node:path");
const DEFAULTS = require("./site-defaults.json");

const MAX_BYTES = 900 * 1024; // the content row is ~11 KB; anything near this size means something is wrong
const KEEP_BACKUPS = 40;
const BACKUP_RE = /^site-\d{8}-\d{6}-[a-z-]{1,24}\.json$/;

const clone = (x) => JSON.parse(JSON.stringify(x));
const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

// Same rule as merge() in the website's index.html: objects merge key by key, anything else is replaced.
function mergeInto(a, b) {
  for (const k of Object.keys(b)) {
    if (isObj(a[k]) && isObj(b[k])) mergeInto(a[k], b[k]);
    else a[k] = b[k];
  }
  return a;
}

// Same shape the website builds when it loads (init() in index.html): defaults under the saved site, tidy roles.
function normalize(data) {
  const d = isObj(data) ? data : {};
  const site = mergeInto(clone(DEFAULTS), clone(isObj(d.site) ? d.site : {}));
  const src = Array.isArray(d.roles) && d.roles.length ? d.roles : [{ id: "r1", name: "President", parent: null, people: [] }];
  const roles = src.map((x, i) => ({
    id: x.id || "r" + Date.now().toString(36) + i,
    name: x.name || "",
    parent: x.parent || null,
    people: (Array.isArray(x.people) ? x.people : []).map((p) =>
      typeof p === "string" ? { name: p, photo: "" } : { name: (p && p.name) || "", photo: (p && p.photo) || "" }),
  }));
  return { roles, site };
}

function stable(x) {
  if (Array.isArray(x)) return "[" + x.map(stable).join(",") + "]";
  if (isObj(x)) return "{" + Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => JSON.stringify(k) + ":" + stable(x[k])).join(",") + "}";
  return JSON.stringify(x === undefined ? null : x);
}
const same = (a, b) => stable(a) === stable(b);

const SECTION_ROLES = "roles";
const sectionGet = (doc, key) => (key === SECTION_ROLES ? doc.roles : doc.site[key]);
function sectionSet(doc, key, value) {
  if (key === SECTION_ROLES) doc.roles = value;
  else if (value === undefined) delete doc.site[key];
  else doc.site[key] = value;
}
const sectionKeys = (...docs) => [...new Set([SECTION_ROLES, ...docs.flatMap((d) => Object.keys(d.site))])];

// Three-way merge by section (each top-level key of site, plus roles).
//   base   = what this app loaded      mine = what you edited      theirs = what the website has now
// A section only the website changed is kept as the website has it. A section only you changed is yours.
// A section both changed differently is a conflict: it goes to `choose` ("mine" by default).
function merge3(base, mine, theirs, choose = "mine") {
  const merged = clone(mine);
  const fromWebsite = [];
  const conflicts = [];
  for (const key of sectionKeys(base, mine, theirs)) {
    const b = sectionGet(base, key), m = sectionGet(mine, key), t = sectionGet(theirs, key);
    const mineChanged = !same(b, m), theirsChanged = !same(b, t);
    if (!theirsChanged) continue;
    if (!mineChanged) { sectionSet(merged, key, clone(t)); fromWebsite.push(key); }
    else if (!same(m, t)) {
      conflicts.push(key);
      if (choose === "theirs") sectionSet(merged, key, clone(t));
    }
  }
  return { merged, fromWebsite, conflicts };
}

// Which sections differ between two documents (for "what will change" summaries).
function changedSections(a, b) {
  return sectionKeys(a, b).filter((k) => !same(sectionGet(a, k), sectionGet(b, k)));
}

// Checked BEFORE normalize(), which would quietly turn an empty team into a blank "President" role.
function checkRaw(doc) {
  if (!isObj(doc) || !isObj(doc.site) || !Array.isArray(doc.roles)) throw new Error("The content is not in the shape the website expects. Nothing was saved.");
  if (doc.roles.length === 0) throw new Error("The team needs at least one role. Nothing was saved.");
  return doc;
}

// Refuses anything that is not shaped like the website's content, so a bug can't wipe the site.
function validate(doc) {
  if (!isObj(doc) || !isObj(doc.site) || !Array.isArray(doc.roles)) throw new Error("The content is not in the shape the website expects. Nothing was saved.");
  if (doc.roles.length === 0) throw new Error("The team needs at least one role. Nothing was saved.");
  const ids = new Set();
  for (const r of doc.roles) {
    if (!isObj(r) || typeof r.id !== "string" || !r.id || !Array.isArray(r.people)) throw new Error("A team role is malformed. Nothing was saved.");
    if (ids.has(r.id)) throw new Error("Two team roles share one id. Nothing was saved.");
    ids.add(r.id);
  }
  for (const r of doc.roles) if (r.parent && !ids.has(r.parent)) throw new Error("A team role reports to a role that no longer exists. Nothing was saved.");
  for (const key of ["announcements", "registrations", "rules", "speakers", "sponsors", "events", "gallery", "videos", "stars", "stats"]) {
    if (!Array.isArray(doc.site[key])) throw new Error(`"${key}" must be a list. Nothing was saved.`);
  }
  for (const f of doc.site.registrations) {
    if (!isObj(f) || typeof f.id !== "string" || !f.id || !Array.isArray(f.fields)) throw new Error("A registration form is malformed. Nothing was saved.");
  }
  if (Buffer.byteLength(JSON.stringify(doc)) > MAX_BYTES) throw new Error("The content is far larger than normal. Nothing was saved.");
  return doc;
}

const pad = (n) => String(n).padStart(2, "0");
function stamp(d) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// Backups live in the app's data folder and hold the website's public content only.
function createBackups(dir, now = () => new Date()) {
  const ensure = () => fs.mkdirSync(dir, { recursive: true });
  return {
    write(doc, reason) {
      ensure();
      const name = `site-${stamp(now())}-${reason}.json`;
      fs.writeFileSync(path.join(dir, name), JSON.stringify({ app: "tedx-control", kind: "site-backup", version: 1, savedAt: now().toISOString(), data: doc }));
      const all = this.list();
      for (const old of all.slice(KEEP_BACKUPS)) fs.rmSync(path.join(dir, old.file), { force: true });
      return name;
    },
    list() {
      try {
        return fs.readdirSync(dir).filter((f) => BACKUP_RE.test(f)).sort().reverse().map((file) => {
          const m = file.match(/^site-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)-([a-z-]+)\.json$/);
          return { file, at: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`, reason: m[7], size: fs.statSync(path.join(dir, file)).size };
        });
      } catch { return []; }
    },
    read(file) {
      if (!BACKUP_RE.test(String(file))) throw new Error("Unknown backup.");
      return parseBackup(fs.readFileSync(path.join(dir, file), "utf8"));
    },
  };
}

// Accepts this app's backup files and a bare { roles, site } export.
function parseBackup(text) {
  let j;
  try { j = JSON.parse(text); } catch { throw new Error("That file isn't a backup (it isn't valid JSON)."); }
  const data = isObj(j) && j.kind === "site-backup" ? j.data : j;
  if (!isObj(data) || !isObj(data.site) || !Array.isArray(data.roles)) throw new Error("That file isn't a website backup (no site and roles inside).");
  if (data.roles.length === 0) throw new Error("That backup has no team roles, so restoring it would empty the Team section.");
  return validate(normalize(data));
}

const envelope = (doc, now = new Date()) => JSON.stringify({ app: "tedx-control", kind: "site-backup", version: 1, savedAt: now.toISOString(), data: doc }, null, 1);

function unsure(e) {
  if (e.code === "network") e.message = "No reply from the server, so the save may or may not have gone through. Press Reload to see what the website has now.";
  return e;
}

// team = backend client, getPassword = () => board password (stays in the main process).
function createSite({ team, getPassword, backupDir, now = () => new Date() }) {
  const backups = createBackups(backupDir, now);
  let base = null; // what the website had when this app last loaded or saved (normalized)

  async function fetchRemote() {
    const rows = await team.select("team_hierarchy?id=eq.1&select=data,updated_at");
    if (!Array.isArray(rows) || !rows[0]) throw new Error("The website's content row wasn't found, so nothing can be edited or saved safely.");
    return { doc: normalize(rows[0].data), updatedAt: rows[0].updated_at || null };
  }

  function password() {
    const p = getPassword();
    if (!p) throw new Error("Sign in first.");
    return p;
  }

  async function writeRemote(doc) {
    try { await team.rpc("save_hierarchy", { p: password(), d: { roles: doc.roles, site: doc.site } }); }
    catch (e) { throw unsure(e); }
  }

  return {
    backups,
    forget: () => { base = null; },
    hasBase: () => base !== null,

    async load() {
      const { doc, updatedAt } = await fetchRemote();
      base = clone(doc);
      return { data: doc, defaults: clone(DEFAULTS), updatedAt };
    },

    // resolution: undefined on the first try; "mine" or "theirs" after a conflict was shown.
    async save(draft, resolution) {
      if (!base) throw new Error("Load the website first.");
      if (resolution !== undefined && resolution !== "mine" && resolution !== "theirs") throw new Error("Bad choice.");
      const mine = validate(normalize(checkRaw(draft)));
      const { doc: remote } = await fetchRemote();
      let final = mine;
      let fromWebsite = [];
      if (!same(remote, base)) {
        const first = merge3(base, mine, remote, resolution || "mine");
        if (first.conflicts.length && !resolution) return { status: "conflict", conflicts: first.conflicts, fromWebsite: first.fromWebsite };
        final = validate(first.merged);
        fromWebsite = first.fromWebsite.concat(resolution === "theirs" ? first.conflicts : []);
      }
      if (same(final, remote)) { base = clone(remote); return { status: "nochange", data: final, fromWebsite }; }
      backups.write(remote, "before-save"); // the version about to be replaced
      await writeRemote(final);
      const { doc: after } = await fetchRemote();
      const verified = same(after, final);
      base = clone(verified ? final : after);
      return { status: "saved", data: verified ? final : after, fromWebsite, verified };
    },

    // Flips only the maintenance switch on the website's current content. Unsaved edits in the window are untouched.
    async setMaintenance(on) {
      if (typeof on !== "boolean") throw new Error("Bad value.");
      if (!base) throw new Error("Load the website first.");
      const { doc: remote } = await fetchRemote();
      if ((remote.site.maint && remote.site.maint.on === true) === on) { base.site.maint = clone(remote.site.maint); return { on, changed: false }; }
      const next = clone(remote);
      next.site.maint = { ...(isObj(next.site.maint) ? next.site.maint : {}), on };
      validate(next);
      backups.write(remote, "before-maint");
      await writeRemote(next);
      const { doc: after } = await fetchRemote();
      if ((after.site.maint && after.site.maint.on === true) !== on) throw new Error("The server accepted the change but the website still shows the old setting. Reload and check.");
      base.site.maint = clone(after.site.maint); // only this section moves, so other website edits are still noticed on the next save
      return { on, changed: true };
    },

    // The website as it is right now, for "Download a backup".
    async snapshot() {
      const { doc } = await fetchRemote();
      return envelope(doc, now());
    },
  };
}

module.exports = { DEFAULTS, normalize, stable, same, merge3, changedSections, validate, parseBackup, envelope, createBackups, createSite, BACKUP_RE };
