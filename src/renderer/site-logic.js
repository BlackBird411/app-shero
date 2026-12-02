// Website editor rules for the window. No DOM and no Electron here, so it can be tested with plain Node.
// The sections and their fields mirror what the website's own edit mode (index.html) lets the board change.
// If a field is added there, add it here too.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SiteLogic = factory();
})(globalThis, function () {
  "use strict";

  const clone = (x) => JSON.parse(JSON.stringify(x));
  const isObj = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
  function stable(x) {
    if (Array.isArray(x)) return "[" + x.map(stable).join(",") + "]";
    if (isObj(x)) return "{" + Object.keys(x).sort().filter((k) => x[k] !== undefined).map((k) => JSON.stringify(k) + ":" + stable(x[k])).join(",") + "}";
    return JSON.stringify(x === undefined ? null : x);
  }
  const same = (a, b) => stable(a) === stable(b);

  // Same id shape as the website's newId().
  const newId = () => "r" + Date.now().toString(36) + Math.floor(Math.random() * 1000) + Math.floor(Math.random() * 1000).toString(36);

  /* ---------- field kinds ---------- */
  // t: text (default) | area | bool | color | image | datetime | number | video
  // def (bool only): what an unset value means on the website.
  const HEAD = [
    { k: "eyebrow", l: "Small line above the title" },
    { k: "title", l: "Title" },
    { k: "lead", l: "Intro line", t: "area" },
  ];

  const REG_TPL = {
    title: "", when: "", desc: "", open: true, button: "Register",
    thanks: "You are registered. We emailed you a QR code. Show that email to the ushers at the entrance, otherwise you will not be let in.",
    fields: [],
  };
  const FLD_TPL = { label: "", type: "text", required: true, options: "", showQ: "", showEq: "", count: "1", hint: "", domain: "", digits: "" };
  const ANN_TPL = { tag: "Announcement", date: "", title: "", text: "", image: "", cta: "", link: "", banner: false, popup: true, rollWords: "" };

  const FIELD_TYPES = [
    ["text", "Short answer"], ["textarea", "Long answer"], ["email", "Email"], ["phone", "Phone"],
    ["select", "Dropdown"], ["choice", "Multiple choice (tap buttons)"], ["file", "Photo upload (ID scanner)"],
    ["media", "Photo or video upload (10 MB)"], ["checkbox", "Checkbox"],
  ];

  // Blocks: { kind: "fields", path, fields } edits one object; { kind: "list", path, item, make, title, top? } edits a list;
  // { kind: "forms" } and { kind: "team" } are the two bigger editors.
  const SECTIONS = [
    { id: "hero", title: "Hero", keys: ["hero"], blocks: [
      { kind: "fields", path: "hero", fields: [
        { k: "kicker", l: "Line above the title" }, { k: "title", l: "Title" }, { k: "accent", l: "Highlighted word(s)" },
        { k: "sub", l: "Paragraph under the title", t: "area" }, { k: "cta1", l: "First button" }, { k: "cta2", l: "Second button" },
        { k: "image", l: "Photo", t: "image", dim: 1920, aspect: "16:9" }] }] },
    { id: "announcements", title: "Announcements", keys: ["announceHead", "announcements"], blocks: [
      { kind: "fields", path: "announceHead", fields: HEAD },
      { kind: "list", path: "announcements", noun: "announcement", top: true, make: () => ({ ...clone(ANN_TPL), id: newId() }),
        title: (a) => a.title || "(no headline yet)", flag: (a) => (a.on === false ? "hidden" : ""),
        actions: [{ id: "rev", label: "Show pop-up again to everyone" }],
        item: [
          { k: "title", l: "Headline" }, { k: "tag", l: "Label" }, { k: "date", l: "Date shown" }, { k: "text", l: "Details", t: "area" },
          { k: "image", l: "Photo", t: "image", dim: 1400, aspect: "1.6:1" },
          { k: "on", l: "Visible on the website", t: "bool", def: true },
          { k: "popup", l: "Show as a pop-up when visitors arrive", t: "bool", def: true },
          { k: "banner", l: "Show in the banner at the top of the site", t: "bool", def: false },
          { k: "cta", l: "Button text (optional)" },
          { k: "link", l: "Button link (optional): https://… or #register, #registration, #events, #team" },
          { k: "cd", l: "Countdown to (optional, Cairo time)", t: "datetime" },
          { k: "from", l: "Show from (optional, Cairo time)", t: "datetime" },
          { k: "until", l: "Hide after (optional, Cairo time)", t: "datetime" },
          { k: "rollWords", l: "Pop-up rolling words (optional), separated by commas" }] }] },
    { id: "stats", title: "Numbers strip", keys: ["stats"], blocks: [
      { kind: "list", path: "stats", noun: "number", make: () => ({ num: "", label: "" }), title: (s) => (s.num ? s.num + " " : "") + (s.label || "(empty)"),
        item: [{ k: "num", l: "Number" }, { k: "label", l: "Label" }] }] },
    { id: "about", title: "About", keys: ["about"], blocks: [
      { kind: "fields", path: "about", fields: [
        { k: "eyebrow", l: "Small line above the title" }, { k: "heading", l: "Heading" },
        { k: "body1", l: "First paragraph", t: "area" }, { k: "body2", l: "Second paragraph", t: "area" },
        { k: "image", l: "Photo", t: "image", dim: 1600 }] },
      { kind: "list", path: "about.cards", noun: "card", make: () => ({ title: "", text: "" }), title: (c) => c.title || "(empty card)",
        item: [{ k: "title", l: "Card title" }, { k: "text", l: "Card text", t: "area" }] }] },
    { id: "next", title: "Next event", keys: ["next"], blocks: [
      { kind: "fields", path: "next", fields: [
        { k: "label", l: "Label" }, { k: "theme", l: "Theme" }, { k: "date", l: "Date" }, { k: "venue", l: "Venue" },
        { k: "cta", l: "Button text" }, { k: "link", l: "Button link" }] }] },
    { id: "registration", title: "Registration forms", keys: ["regHead", "registrations"], blocks: [
      { kind: "fields", path: "regHead", fields: HEAD }, { kind: "forms" }] },
    { id: "rules", title: "Event rules", keys: ["rulesHead", "rules"], blocks: [
      { kind: "fields", path: "rulesHead", fields: HEAD },
      { kind: "list", path: "rules", noun: "rule", make: () => ({ tag: "", title: "", text: "" }), title: (r) => r.title || "(empty rule)",
        item: [{ k: "tag", l: "Tag, e.g. Gate 1" }, { k: "title", l: "Title" }, { k: "text", l: "Text", t: "area" }] }] },
    { id: "whatif", title: "Speakers & sponsors", keys: ["whatifHead", "speakersHead", "speakers", "sponsorsHead", "sponsors"], blocks: [
      { kind: "fields", path: "whatifHead", fields: HEAD },
      { kind: "fields", path: "speakersHead", fields: [{ k: "title", l: "Speakers heading" }], heading: "Speakers" },
      { kind: "list", path: "speakers", noun: "speaker", make: () => ({ name: "", role: "", talk: "", bio: "", photo: "", link: "" }), title: (s) => s.name || "(empty speaker)",
        item: [
          { k: "name", l: "Full name" }, { k: "role", l: "Role / title" }, { k: "talk", l: "Talk title" },
          { k: "bio", l: "Short bio (one or two sentences)", t: "area" }, { k: "photo", l: "Photo", t: "image", dim: 900, aspect: "4:5" },
          { k: "link", l: "Link (optional)" }] },
      { kind: "fields", path: "sponsorsHead", fields: [{ k: "title", l: "Sponsors heading" }], heading: "Sponsors & partners" },
      { kind: "list", path: "sponsors", noun: "sponsor", make: () => ({ name: "", tier: "", logo: "", link: "" }), title: (s) => (s.name || "(empty sponsor)") + (s.tier ? " · " + s.tier : ""),
        item: [
          { k: "name", l: "Sponsor name" }, { k: "tier", l: "Tier (e.g. Title sponsor, Gold, Partner)" },
          { k: "logo", l: "Logo", t: "image", dim: 600 }, { k: "link", l: "Website (optional)" }] }] },
    { id: "events", title: "Past events", keys: ["eventsHead", "events"], blocks: [
      { kind: "fields", path: "eventsHead", fields: HEAD },
      { kind: "list", path: "events", noun: "event", make: () => ({ year: "", theme: "", date: "", venue: "", desc: "", image: "", link: "" }),
        title: (e) => [e.year, e.theme].filter(Boolean).join(" · ") || "(empty event)",
        item: [
          { k: "year", l: "Year" }, { k: "theme", l: "Theme" }, { k: "date", l: "Date" }, { k: "venue", l: "Venue" },
          { k: "desc", l: "Description", t: "area" }, { k: "image", l: "Photo", t: "image", dim: 1400 }, { k: "link", l: "Link (optional)" }] }] },
    { id: "gallery", title: "Gallery", keys: ["galleryHead", "gallery"], blocks: [
      { kind: "fields", path: "galleryHead", fields: HEAD },
      { kind: "list", path: "gallery", noun: "photo", make: () => ({ src: "", caption: "" }), title: (g, i) => g.caption || "Photo " + (i + 1), thumb: "src",
        item: [{ k: "src", l: "Photo", t: "image", dim: 1600 }, { k: "caption", l: "Caption" }] }] },
    { id: "videos", title: "Videos", keys: ["videosHead", "videos"], blocks: [
      { kind: "fields", path: "videosHead", fields: HEAD },
      { kind: "list", path: "videos", noun: "video", make: () => ({ url: "", title: "" }), title: (v, i) => v.title || "Video " + (i + 1),
        item: [{ k: "title", l: "Title" }, { k: "url", l: "Link (Instagram, YouTube…) or an uploaded video", t: "video" }] }] },
    { id: "stars", title: "Best members", keys: ["starsHead", "stars"], blocks: [
      { kind: "fields", path: "starsHead", fields: HEAD },
      { kind: "list", path: "stars", noun: "member", make: () => ({ name: "", role: "", badge: "", note: "", period: "", photo: "" }), title: (s) => s.name || "(empty member)",
        item: [
          { k: "name", l: "Full name" }, { k: "role", l: "Role / team" }, { k: "badge", l: "Badge, e.g. Member of the month" },
          { k: "note", l: "Why they are one of our best", t: "area" }, { k: "period", l: "When, e.g. October 2026" },
          { k: "photo", l: "Photo", t: "image", dim: 900, aspect: "4:5" }] }] },
    { id: "team", title: "Team", keys: ["teamHead", "roles"], blocks: [{ kind: "fields", path: "teamHead", fields: HEAD }, { kind: "team" }] },
    { id: "finale", title: "Finale", keys: ["finale"], blocks: [
      { kind: "fields", path: "finale", fields: [
        { k: "on", l: "Show the finale section", t: "bool", def: false },
        { k: "name", l: "Name" }, { k: "tag", l: "Small line above the name" }, { k: "sub", l: "Line under the name" },
        { k: "image", l: "Photo", t: "image", dim: 1600 }, { k: "bg", l: "Background colour", t: "color" },
        { k: "bgImage", l: "Entry screen photo", t: "image", dim: 1920, aspect: "16:9" }] },
      { kind: "list", path: "finale.acts", noun: "card", make: () => ({ name: "", tag: "", sub: "", image: "" }), title: (a) => a.name || "(empty card)",
        item: [{ k: "name", l: "Name" }, { k: "tag", l: "Small line above" }, { k: "sub", l: "Line under" }, { k: "image", l: "Photo", t: "image", dim: 1600 }] }] },
    { id: "contact", title: "Contact & footer", keys: ["contact", "footer"], blocks: [
      { kind: "fields", path: "contact", fields: [
        { k: "eyebrow", l: "Small line above the heading" }, { k: "heading", l: "Heading" }, { k: "text", l: "Text", t: "area" },
        { k: "email", l: "Email" }, { k: "phone", l: "Phone" }, { k: "instagram", l: "Instagram link" }, { k: "facebook", l: "Facebook link" },
        { k: "address", l: "Address", t: "area" }] },
      { kind: "fields", path: "footer", fields: [{ k: "disclaimer", l: "Footer disclaimer", t: "area" }], heading: "Footer" }] },
    { id: "switches", title: "Site switches", keys: ["fx", "maint"], blocks: [
      { kind: "fields", path: "fx", fields: [{ k: "on", l: "Visual effects on the website", t: "bool", def: true }] }] },
  ];

  const byId = (id) => SECTIONS.find((s) => s.id === id);
  // Which section a saved key belongs to, for messages like "kept the website's changes in Next event".
  function sectionTitleOfKey(key) {
    if (key === "roles") return "Team";
    const s = SECTIONS.find((x) => x.keys.includes(key));
    return s ? s.title : key;
  }
  const titlesOf = (keys) => [...new Set(keys.map(sectionTitleOfKey))];

  // Sections of the document that differ between two documents.
  function changedKeys(a, b) {
    const keys = new Set(["roles", ...Object.keys(a.site), ...Object.keys(b.site)]);
    return [...keys].filter((k) => !same(k === "roles" ? a.roles : a.site[k], k === "roles" ? b.roles : b.site[k]));
  }
  const sectionChanged = (sec, a, b) => changedKeys(a, b).some((k) => sec.keys.includes(k));

  /* ---------- paths ---------- */
  function get(doc, path) {
    return path.split(".").reduce((o, k) => (o == null ? o : o[k]), path === "roles" || path.startsWith("roles.") ? doc : doc.site);
  }

  /* ---------- lists ---------- */
  function move(list, i, dir) {
    const j = i + dir;
    if (j < 0 || j >= list.length) return false;
    [list[i], list[j]] = [list[j], list[i]];
    return true;
  }

  /* ---------- photos ---------- */
  // Uploaded photos are saved as "/m/<file>" or a full Supabase storage link; the website loads both from the media host.
  function resolveMedia(u, media) {
    if (typeof u !== "string" || !u) return "";
    let out = u;
    if (media.base) {
      if (u.startsWith(media.from)) out = media.base + u.slice(media.from.length);
      else if (u.startsWith("/m/")) out = media.base + u.slice(3);
      else if (u.startsWith("/")) out = media.site + u;
    }
    return /^https:\/\//i.test(out) ? out : "";
  }

  /* ---------- team ---------- */
  function descendants(roles, id) {
    const out = [];
    const seen = new Set([id]);
    const queue = [id];
    while (queue.length) {
      const cur = queue.shift();
      for (const r of roles) if (r.parent === cur && !seen.has(r.id)) { seen.add(r.id); out.push(r.id); queue.push(r.id); }
    }
    return out;
  }
  // Roles in tree order (parent, then its children) with a depth for indenting. Cycles and orphans still appear once.
  function orderedRoles(roles) {
    const out = [];
    const seen = new Set();
    const ids = new Set(roles.map((r) => r.id));
    const visit = (r, depth) => {
      if (seen.has(r.id)) return;
      seen.add(r.id);
      out.push({ role: r, depth });
      roles.filter((c) => c.parent === r.id).forEach((c) => visit(c, depth + 1));
    };
    roles.filter((r) => !r.parent || !ids.has(r.parent)).forEach((r) => visit(r, 0));
    roles.forEach((r) => visit(r, 0));
    return out;
  }
  function removeRole(roles, id) {
    const gone = new Set([id, ...descendants(roles, id)]);
    return { roles: roles.filter((r) => !gone.has(r.id)), removed: gone.size };
  }
  // Moves a role earlier/later among the roles that share its parent.
  function moveRole(roles, id, dir) {
    const me = roles.find((r) => r.id === id);
    if (!me) return false;
    const sibs = roles.filter((r) => (r.parent || null) === (me.parent || null));
    const k = sibs.indexOf(me) + dir;
    if (k < 0 || k >= sibs.length) return false;
    const a = roles.indexOf(me), b = roles.indexOf(sibs[k]);
    [roles[a], roles[b]] = [roles[b], roles[a]];
    return true;
  }
  const canBeParent = (roles, role) => roles.filter((o) => o.id !== role.id && !descendants(roles, role.id).includes(o.id));

  /* ---------- registration forms ---------- */
  // Same as dupReg() in the website: new ids, closed, no limit or closing time, conditions point at the copies.
  function dupForm(form) {
    const n = clone(form);
    const map = {};
    n.id = newId();
    n.title = (form.title || "Registration") + " (copy)";
    n.open = false;
    delete n.closes;
    delete n.limit;
    (n.fields || []).forEach((q, k) => { const o = q.id; q.id = newId() + "q" + k; map[o] = q.id; });
    (n.fields || []).forEach((q) => { if (q.showQ && map[q.showQ]) q.showQ = map[q.showQ]; });
    return n;
  }
  const optList = (s) => String(s || "").split(",").map((x) => x.trim()).filter(Boolean);
  // Questions earlier in the form that a later question can depend on.
  const priorChoices = (form, fi) => form.fields.slice(0, fi).filter((x) => (x.type === "select" || x.type === "choice") && x.label);
  function removeQuestion(form, fi) {
    const gone = form.fields[fi];
    form.fields.splice(fi, 1);
    form.fields.forEach((q) => { if (gone && q.showQ === gone.id) { q.showQ = ""; q.showEq = ""; } });
  }
  // Moving a question can leave a condition pointing at one that is now below it; those are cleared.
  function fixConditions(form) {
    const seen = new Set();
    let fixed = 0;
    form.fields.forEach((q) => {
      if (q.showQ && !seen.has(q.showQ)) { q.showQ = ""; q.showEq = ""; fixed++; }
      seen.add(q.id);
    });
    return fixed;
  }

  /* ---------- checks before saving ---------- */
  const DT_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d/;
  // Things that are legal but probably not what the board wants. The person is asked before saving with any of these.
  function check(doc) {
    const out = [];
    const s = doc.site;
    s.registrations.forEach((f, i) => {
      const name = `Form “${f.title || "(untitled " + (i + 1) + ")"}”`;
      const qs = f.fields || [];
      if (f.title && f.open !== false && !qs.some((q) => q.label)) out.push(`${name} is open but has no questions.`);
      qs.forEach((q, k) => {
        if (!q.label) { out.push(`${name}: question ${k + 1} has no text, so the website hides it.`); return; }
        if ((q.type === "select" || q.type === "choice") && optList(q.options).length < 1) out.push(`${name}: “${q.label}” has no options.`);
      });
      const ids = new Set();
      qs.forEach((q) => { if (ids.has(q.id)) out.push(`${name}: two questions share an id (${q.label || "untitled"}).`); ids.add(q.id); });
      const before = new Set();
      qs.forEach((q) => { if (q.showQ && !before.has(q.showQ)) out.push(`${name}: “${q.label || "a question"}” depends on a question that is missing or below it.`); before.add(q.id); });
      if (f.limit !== undefined && f.limit !== "" && !(parseInt(f.limit, 10) > 0)) out.push(`${name}: the registration limit isn't a positive number, so it is ignored.`);
      if (f.closes && !DT_RE.test(f.closes)) out.push(`${name}: the closing time isn't a valid date.`);
    });
    s.announcements.forEach((a) => {
      if (a.from && a.until && DT_RE.test(a.from) && DT_RE.test(a.until) && a.from > a.until) out.push(`Announcement “${a.title || "untitled"}” is set to hide before it shows.`);
    });
    if (!s.hero.title) out.push("The hero title is empty.");
    if (s.contact.email && !/^\S+@\S+\.\S+$/.test(s.contact.email)) out.push("The contact email doesn't look like an email address.");
    return out;
  }

  return {
    SECTIONS, FIELD_TYPES, REG_TPL, FLD_TPL, ANN_TPL, clone, same, stable, newId, byId, titlesOf, sectionTitleOfKey,
    changedKeys, sectionChanged, get, move, resolveMedia, descendants, orderedRoles, removeRole, moveRole, canBeParent,
    dupForm, optList, priorChoices, removeQuestion, fixConditions, check,
  };
});
