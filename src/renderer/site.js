"use strict";
// The Website page. Shared helpers (h, $, toast, go, showLogin, button, ask, current, renderId) live in app.js and
// registrations.js; the rules and the list of editable sections live in site-logic.js. Everything here is wrapped
// in Site, so none of its names can clash with the other pages.
//
// How saving stays safe: the main process re-reads the website's content row at save time, keeps any section
// that only the website changed, and stops when you and the website changed the same section (see src/main/site.js).

const Site = (() => {
  const SL = SiteLogic;
  const STALE_MS = 2 * 60 * 1000; // opening the page again after this long, with nothing unsaved, reloads it
  const REASONS = { "before-save": "Before a save", "before-maint": "Before a maintenance change" };

  const fresh = (epoch) => ({
    epoch, loaded: false, base: null, draft: null, defaults: null, media: null, fetchedAt: "",
    section: "hero", busy: false, uploads: 0,
  });
  let T = fresh(0);
  let opened = new WeakSet(); // list items and forms the person has open, kept across redraws

  const active = () => current === "website" && !$("shell").hidden;
  const isDirty = () => !!T.draft && !SL.same(T.draft, T.base);
  const failAuth = (res) => { if (!res.ok && res.code === "auth") { showLogin("The board password changed. Sign in again."); return true; } return false; };

  function reset() {
    T = fresh(T.epoch + 1);
    opened = new WeakSet();
    const d = $("panel");
    d.close();
    d.replaceChildren();
  }

  /* ---------- load ---------- */
  async function load() {
    const epoch = T.epoch;
    const res = await window.api.siteLoad({});
    if (epoch !== T.epoch) return false;
    if (!res.ok) {
      if (failAuth(res)) return false;
      toast(res.error, true);
      if (active() && !T.loaded) $("view").replaceChildren(h("div", { class: "card" }, h("p", { class: "err" }, res.error), button("Try again", () => go("website"), "btn")));
      return false;
    }
    T.base = res.data.data;
    T.draft = SL.clone(res.data.data);
    T.defaults = res.data.defaults;
    T.media = res.data.media;
    T.fetchedAt = new Date().toISOString();
    T.loaded = true;
    return true;
  }

  async function render() {
    const mine = renderId;
    if (T.loaded && (isDirty() || Date.now() - Date.parse(T.fetchedAt) < STALE_MS)) return drawAll();
    $("view").replaceChildren(h("div", { class: "sk" }), h("div", { class: "sk" }));
    const ok = await load();
    if (mine === renderId && ok && active()) drawAll();
  }

  async function reload() {
    if (isDirty() && !(await ask("Discard your unsaved changes?", ["Reloading brings back what the website has now.", "Your unsaved edits are lost."], "Discard and reload"))) return;
    if (await load() && active()) { drawAll(); toast("Loaded what the website has now"); }
  }

  async function discard() {
    if (!isDirty()) return;
    if (!(await ask("Discard your unsaved changes?", ["The editor goes back to the last loaded or saved version."], "Discard"))) return;
    T.draft = SL.clone(T.base);
    drawAll();
  }

  /* ---------- leaving the page ---------- */
  async function confirmLeave() {
    if (!isDirty()) return true;
    const ok = await ask("You have unsaved website changes", ["If you leave this page they are lost.", "Press Cancel, then Save, to keep them."], "Leave and lose them");
    if (ok && T.base) T.draft = SL.clone(T.base);
    return ok;
  }

  /* ---------- small dialogs ---------- */
  // A confirm box with any number of buttons. Resolves with the index of the one pressed, or -1.
  function choose(title, lines, labels) {
    return new Promise((resolve) => {
      const d = $("confirm");
      let answer = -1;
      const buttons = labels.map((t, i) => button(t, () => { answer = i; d.close(); }, i === 0 ? "btn line" : "btn"));
      d.replaceChildren(h("h2", {}, title), h("ul", {}, lines.map((t) => h("li", {}, t))), h("div", { class: "row end" }, ...buttons));
      d.addEventListener("close", () => resolve(answer), { once: true });
      d.showModal();
      buttons[0].focus();
    });
  }

  function openPanel(title, nodes) {
    const d = $("panel");
    if (d.open) d.close();
    d.className = "wide";
    d.onclose = null;
    d.replaceChildren(h("h2", {}, title), ...nodes);
    d.showModal();
    return d;
  }
  const closePanel = () => { const d = $("panel"); d.close(); d.replaceChildren(); };

  /* ---------- save ---------- */
  async function save() {
    if (!T.loaded) return;
    if (T.busy) return toast("Still saving…", true);
    if (T.uploads > 0) return toast("Wait for the upload to finish, then save.", true);
    if (!isDirty()) return toast("Nothing to save");
    const warnings = SL.check(T.draft);
    if (warnings.length && !(await ask("Save anyway?", warnings, "Save anyway"))) return;
    if (!active() || T.busy) return;

    const epoch = T.epoch;
    T.busy = true;
    drawActions();
    $("siteBody")?.setAttribute("inert", "");
    try {
      let res = await window.api.siteSave({ draft: T.draft });
      if (epoch !== T.epoch) return;
      if (res.ok && res.data.status === "conflict") {
        const names = SL.titlesOf(res.data.conflicts);
        const pick = await choose("The website changed while you were editing",
          [`Both you and the website changed: ${names.join(", ")}.`,
           "Keep my version replaces the website's change in those sections. Keep the website's version drops your edits there.",
           "Nothing has been saved yet. Other sections are merged either way."],
          ["Cancel", "Keep my version", "Keep the website's version"]);
        if (pick < 1) return;
        res = await window.api.siteSave({ draft: T.draft, resolution: pick === 1 ? "mine" : "theirs" });
        if (epoch !== T.epoch) return;
      }
      if (!res.ok) {
        if (failAuth(res)) return;
        return toast(res.error, true);
      }
      T.base = res.data.data;
      T.draft = SL.clone(res.data.data);
      T.fetchedAt = new Date().toISOString();
      const kept = SL.titlesOf(res.data.fromWebsite || []);
      const note = kept.length ? ` Also kept the website's own changes in: ${kept.join(", ")}.` : "";
      if (res.data.status === "nochange") toast("The website already matches. Nothing to save." + note);
      else if (res.data.verified === false) toast("Saved, but the website's copy differs slightly from yours (someone else may have saved just now). The editor now shows what the website has." + note, true);
      else toast("Saved. Your changes are live." + note);
    } finally {
      if (epoch === T.epoch) {
        T.busy = false;
        if (active()) { drawAll(); }
      }
    }
  }

  /* ---------- maintenance ---------- */
  // Used from the command bar, where the page may not have loaded yet.
  async function ready() {
    if (T.loaded) return true;
    if (!(await load())) return false;
    if (active()) drawAll();
    return true;
  }

  async function toggleMaintenance() {
    if (!(await ready()) || T.busy) return;
    const on = !(T.draft.site.maint && T.draft.site.maint.on === true);
    const lines = on
      ? ["Every visitor sees the maintenance page straight away.", "This takes effect immediately. You don't need to press Save.", "Your unsaved edits here are not published by this."]
      : ["The website is shown to visitors again straight away.", "This takes effect immediately. You don't need to press Save."];
    if (!(await ask(on ? "Turn maintenance mode ON?" : "Turn maintenance mode OFF?", lines, on ? "Turn on" : "Turn off"))) return;
    const epoch = T.epoch;
    T.busy = true;
    drawActions();
    try {
      const res = await window.api.siteMaint({ on });
      if (epoch !== T.epoch) return;
      if (!res.ok) { if (!failAuth(res)) toast(res.error, true); return; }
      T.base.site.maint = { ...T.base.site.maint, on };
      T.draft.site.maint = { ...T.draft.site.maint, on };
      toast(res.data.changed ? `Maintenance mode is ${on ? "ON" : "off"}` : `It was already ${on ? "on" : "off"}`);
    } finally {
      if (epoch === T.epoch) { T.busy = false; if (active()) drawAll(); }
    }
  }

  /* ---------- backups ---------- */
  async function openBackups() {
    if (!(await ready())) return;
    const list = h("div", {}, h("p", { class: "muted" }, "Loading…"));
    const epoch = T.epoch;
    openPanel("Backups", [
      h("p", { class: "muted" }, "Every save and every maintenance switch first keeps a copy of what the website had, on this laptop (the newest 40). Restoring only loads a backup into the editor. Nothing goes live until you press Save, and maintenance mode is never changed by a restore."),
      h("div", { class: "row" },
        button("Download a backup of the live website…", async () => {
          const res = await window.api.siteBackupDownload({});
          if (!res.ok) { if (!failAuth(res)) toast(res.error, true); return; }
          if (res.data) toast("Backup saved to " + res.data);
        }, "btn"),
        button("Restore from a file…", async () => {
          const res = await window.api.siteRestoreOpen({});
          if (epoch !== T.epoch) return;
          if (!res.ok) { if (!failAuth(res)) toast(res.error, true); return; }
          if (res.data) restoreInto(res.data, "that file");
        }, "btn line")),
      h("h3", {}, "Automatic copies"), list,
      h("div", { class: "row end" }, button("Close", closePanel, "btn line"))]);
    const res = await window.api.siteBackups({});
    if (epoch !== T.epoch) return;
    if (!res.ok) { list.replaceChildren(h("p", { class: "err" }, res.error)); return; }
    list.replaceChildren(res.data.length
      ? h("table", {}, h("tbody", {}, res.data.map((b) => h("tr", {},
          h("td", {}, b.at), h("td", {}, REASONS[b.reason] || b.reason), h("td", { class: "muted" }, Math.round(b.size / 1024) + " KB"),
          h("td", { class: "row" }, button("Restore into editor", async () => {
            const r = await window.api.siteBackupRead(b.file);
            if (epoch !== T.epoch) return;
            if (!r.ok) { if (!failAuth(r)) toast(r.error, true); return; }
            restoreInto(r.data, "the copy from " + b.at);
          }, "btn line sm"))))))
      : h("p", { class: "muted" }, "None yet. The first one appears the next time you save."));
  }

  async function restoreInto(doc, from) {
    doc.site.maint = SL.clone(T.draft.site.maint); // a restore never flips maintenance mode
    const diff = SL.changedKeys(T.draft, doc);
    if (!diff.length) return toast("That is identical to what the editor has now.");
    const ok = await ask("Load " + from + " into the editor?",
      [`These sections will be replaced: ${SL.titlesOf(diff).join(", ")}.`, "Nothing is published until you press Save.", "Maintenance mode stays as it is now."], "Load into editor");
    if (!ok) return;
    T.draft = SL.clone(doc);
    closePanel();
    drawAll();
    toast("Loaded into the editor. Press Save to publish it.");
  }

  /* ---------- page ---------- */
  function drawAll() {
    if (!active() || !T.loaded) return;
    drawActions();
    $("view").replaceChildren(h("div", { class: "siteWrap" }, h("div", { class: "siteNav", id: "siteNav" }), h("div", { class: "siteBody", id: "siteBody" })));
    drawNav();
    drawBody();
  }

  function drawActions() {
    if (!active() || !T.loaded) return;
    const dirty = isDirty();
    const maint = T.draft.site.maint && T.draft.site.maint.on === true;
    $("actions").replaceChildren(
      h("span", { class: dirty ? "pill closed" : "muted", id: "siteState" }, T.uploads ? "Uploading…" : dirty ? "Unsaved changes" : "Saved"),
      button(maint ? "Maintenance: ON" : "Maintenance: off", toggleMaintenance, maint ? "btn warn sm" : "btn line sm", { disabled: T.busy ? "" : false }),
      button("Backups…", openBackups, "btn line sm"),
      button("Reload", reload, "btn line sm", { disabled: T.busy ? "" : false }),
      button("Discard", discard, "btn line sm", { disabled: dirty && !T.busy ? false : "" }),
      button(T.busy ? "Saving…" : "Save", save, "btn sm", { disabled: dirty && !T.busy && !T.uploads ? false : "", title: "Ctrl S" }));
  }

  function drawNav() {
    const nav = $("siteNav");
    if (!nav) return;
    nav.replaceChildren(...SL.SECTIONS.map((s) => h("button", {
      type: "button", "aria-current": s.id === T.section ? "true" : false, class: SL.sectionChanged(s, T.draft, T.base) ? "changed" : "",
      onclick: () => { T.section = s.id; drawNav(); drawBody(); },
    }, s.title)));
  }

  // Called after every edit: refreshes the unsaved marks without redrawing (a redraw would drop the cursor).
  function touched() {
    drawActions();
    drawNav();
  }

  function drawBody() {
    const body = $("siteBody");
    if (!body) return;
    const sec = SL.byId(T.section);
    body.replaceChildren(h("h2", { class: "secTitle" }, sec.title), ...sec.blocks.map(block));
    if (T.busy) body.setAttribute("inert", "");
    body.scrollTop = 0;
  }
  const redraw = () => { const y = $("siteBody")?.scrollTop || 0; drawBody(); const b = $("siteBody"); if (b) b.scrollTop = y; };

  function block(b) {
    if (b.kind === "fields") return fieldsCard(b);
    if (b.kind === "list") return listCard(b);
    if (b.kind === "forms") return formsCard();
    return teamCard();
  }

  /* ---------- fields ---------- */
  const wrap = (label, control, hint) => h("label", { class: "sf" }, h("span", {}, label), control, hint ? h("small", { class: "muted" }, hint) : null);

  // One control for one value. obj[key] is read and written directly; onEdit runs after each change.
  function control(obj, f, onEdit) {
    const k = f.k;
    const edit = () => { touched(); if (onEdit) onEdit(); };
    if (f.t === "bool") {
      const on = f.def ? obj[k] !== false : obj[k] === true;
      const box = h("input", { type: "checkbox", checked: on ? "" : false, onchange: () => { obj[k] = box.checked; edit(); } });
      return h("label", { class: "check sf" }, box, f.l);
    }
    if (f.t === "image") return imageField(obj, f, edit);
    let el;
    if (f.t === "area") el = h("textarea", { rows: "3" });
    else if (f.t === "color") el = h("input", { type: "color" });
    else if (f.t === "datetime") el = h("input", { type: "datetime-local" });
    else if (f.t === "number") el = h("input", { type: "number", min: "0" });
    else el = h("input", { type: "text", autocomplete: "off" });
    const raw = obj[k] == null ? "" : String(obj[k]);
    el.value = f.t === "datetime" ? raw.slice(0, 16) : f.t === "color" ? (/^#[0-9a-f]{6}$/i.test(raw) ? raw : "#000000") : raw;
    el.addEventListener("input", () => { obj[k] = el.value; edit(); });
    if (f.t === "video") return wrap(f.l, h("div", { class: "row nowrap" }, el, videoButton(obj, f, el, edit)));
    return wrap(f.l, el);
  }

  function fieldsCard(b) {
    const obj = SL.get(T.draft, b.path);
    return h("div", { class: "card" }, b.heading ? h("h3", {}, b.heading) : null,
      h("div", { class: "grid2" }, b.fields.map((f) => control(obj, f))));
  }

  /* ---------- photos and videos ---------- */
  const MAX_UPLOAD = 5.5 * 1024 * 1024;

  async function shrink(file, maxDim) {
    if (!/^image\//.test(file.type)) throw new Error("That isn't a photo.");
    let bmp;
    try { bmp = await createImageBitmap(file); } catch { throw new Error("Couldn't read that photo."); }
    const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
    let png = file.type === "image/png";
    for (let attempt = 0; attempt < 5; attempt++) {
      const k = scale * Math.pow(0.8, attempt);
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(bmp.width * k));
      c.height = Math.max(1, Math.round(bmp.height * k));
      const ctx = c.getContext("2d");
      if (!png) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height); } // JPEG has no see-through
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      const type = png ? "image/png" : "image/jpeg";
      const blob = await new Promise((r) => c.toBlob(r, type, 0.86));
      if (blob && blob.size <= MAX_UPLOAD) { bmp.close?.(); return { blob, type }; }
      if (png && attempt >= 1) png = false; // a very large PNG becomes a JPEG
    }
    bmp.close?.();
    throw new Error("That photo is still too large after shrinking. Use a smaller one.");
  }

  // Runs an upload with the Save button held back until it ends.
  async function withUpload(btn, label, work) {
    const epoch = T.epoch;
    const before = btn.textContent;
    T.uploads++;
    btn.disabled = true;
    btn.textContent = label;
    drawActions();
    try { await work(epoch); }
    catch (e) { toast(e.message || "The upload failed.", true); }
    finally {
      if (epoch === T.epoch) {
        T.uploads--;
        btn.disabled = false;
        btn.textContent = before;
        drawActions();
      }
    }
  }

  function pickPhoto(obj, f, btn, edit) {
    const input = h("input", { type: "file", accept: "image/png,image/jpeg,image/webp,image/gif" });
    input.addEventListener("change", () => {
      const file = input.files[0];
      if (!file) return;
      withUpload(btn, "Uploading…", async (epoch) => {
        const { blob, type } = await shrink(file, f.dim || 1600);
        const res = await window.api.uploadImage({ bytes: await blob.arrayBuffer(), type });
        if (epoch !== T.epoch) return;
        if (!res.ok) { if (!failAuth(res)) toast(res.error, true); return; }
        obj[f.k] = res.data.url;
        obj[f.k + "Png"] = res.data.png; // the website keeps this flag next to every uploaded photo
        edit();
        toast("Photo uploaded. It goes live when you press Save.");
        if (active()) redraw();
      });
    });
    input.click();
  }

  function imageField(obj, f, edit) {
    const url = SL.resolveMedia(obj[f.k], T.media);
    const thumb = url ? h("img", { class: "thumb", src: url, alt: "", loading: "lazy" }) : h("div", { class: "thumb empty" }, obj[f.k] ? "Can't preview" : "No photo");
    const choosePhoto = h("button", { type: "button", class: "btn line sm" }, obj[f.k] ? "Replace photo…" : "Choose photo…");
    choosePhoto.addEventListener("click", () => pickPhoto(obj, f, choosePhoto, edit));
    const remove = obj[f.k] ? button("Remove", () => { obj[f.k] = ""; edit(); redraw(); }, "btn line sm") : null;
    return h("div", { class: "sf" }, h("span", {}, f.l),
      h("div", { class: "pic" }, thumb,
        h("div", { class: "col" }, h("div", { class: "row" }, choosePhoto, remove),
          h("small", { class: "muted" }, `Shrunk to ${f.dim || 1600} px${f.aspect ? ", shown about " + f.aspect : ""}. No crop tool here: use the website's Adjust if you need one.`))));
  }

  function videoButton(obj, f, input, edit) {
    const btn = h("button", { type: "button", class: "btn line sm" }, "Upload video…");
    btn.addEventListener("click", () => withUpload(btn, "Uploading… (can take a minute)", async (epoch) => {
      const res = await window.api.uploadVideo({});
      if (epoch !== T.epoch) return;
      if (!res.ok) { if (!failAuth(res)) toast(res.error, true); return; }
      if (!res.data) return; // cancelled
      obj[f.k] = res.data.url;
      input.value = res.data.url;
      edit();
      toast("Video uploaded. It goes live when you press Save.");
    }));
    return btn;
  }

  /* ---------- lists ---------- */
  function listCard(b) {
    const list = SL.get(T.draft, b.path);
    const noun = b.noun;
    const add = () => {
      const item = b.make();
      if (b.top) list.unshift(item); else list.push(item);
      opened.add(item);
      touched();
      redraw();
    };
    const items = list.map((item, i) => itemBox(b, list, item, i));
    return h("div", { class: "card" },
      h("div", { class: "row between" }, h("h3", {}, `${noun[0].toUpperCase() + noun.slice(1)}s (${list.length})`), button(`+ Add ${noun}`, add, "btn line sm")),
      items.length ? h("div", { class: "items" }, items) : h("p", { class: "muted" }, `No ${noun}s yet.`));
  }

  function itemBox(b, list, item, i) {
    const flag = b.flag ? b.flag(item) : "";
    const label = h("span", { class: "itemTitle" }, b.title(item, i));
    const thumb = b.thumb && SL.resolveMedia(item[b.thumb], T.media);
    const summary = h("summary", {}, label, flag ? h("span", { class: "pill closed" }, flag) : null);
    const box = h("details", { class: "item" }, summary);
    let built = false;
    const build = () => {
      if (built) return;
      built = true;
      const onEdit = () => { label.textContent = b.title(item, i); };
      box.append(h("div", { class: "grid2" }, b.item.map((f) => control(item, f, onEdit))),
        h("div", { class: "row itemBar" },
          button("↑", () => { if (SL.move(list, i, -1)) { touched(); redraw(); } }, "btn line sm", { title: "Move up", disabled: i === 0 ? "" : false }),
          button("↓", () => { if (SL.move(list, i, 1)) { touched(); redraw(); } }, "btn line sm", { title: "Move down", disabled: i === list.length - 1 ? "" : false }),
          ...(b.actions || []).map((a) => button(a.label, () => {
            if (a.id === "rev") { item.rev = (item.rev || 0) + 1; touched(); toast("The pop-up will show again to everyone who already saw it, once you save."); }
          }, "btn line sm")),
          button("Delete", async () => {
            if (!(await ask(`Delete this ${b.noun}?`, [b.title(item, i)], "Delete"))) return;
            const at = list.indexOf(item);
            if (at >= 0) list.splice(at, 1);
            touched();
            redraw();
          }, "btn line sm warnText")));
    };
    box.addEventListener("toggle", () => { if (box.open) { opened.add(item); build(); } else opened.delete(item); });
    if (opened.has(item)) { box.open = true; build(); }
    if (thumb) summary.prepend(h("img", { class: "mini", src: thumb, alt: "", loading: "lazy" }));
    return box;
  }

  /* ---------- registration forms ---------- */
  const formState = (f) => (f.hidden ? "hidden" : f.open === false ? "closed" : f.closes && f.closes.slice(0, 16) <= clockCairo() ? "closed" : "open");
  const clockCairo = () => {
    const p = {};
    new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date()).forEach((x) => { p[x.type] = x.value; });
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
  };

  function formsCard() {
    const forms = T.draft.site.registrations;
    const add = () => { const f = { ...SL.clone(SL.REG_TPL), id: SL.newId() }; forms.push(f); opened.add(f); touched(); redraw(); };
    return h("div", { class: "card" },
      h("div", { class: "row between" }, h("h3", {}, `Forms (${forms.length})`), button("+ Add form", add, "btn line sm")),
      forms.length ? h("div", { class: "items" }, forms.map((f, i) => formBox(forms, f, i))) : h("p", { class: "muted" }, "No registration forms yet."));
  }

  function formBox(forms, f, i) {
    const label = h("span", { class: "itemTitle" }, f.title || "(untitled form)");
    const st = formState(f);
    const meta = h("span", { class: "pill " + (st === "open" ? "open" : "closed") }, st);
    const box = h("details", { class: "item" }, h("summary", {}, label, meta, h("span", { class: "muted" }, ` ${plural(f.fields.filter((q) => q.label).length, "question")}`)));
    let built = false;
    const build = () => {
      if (built) return;
      built = true;
      const onEdit = () => { label.textContent = f.title || "(untitled form)"; };
      const head = [
        { k: "title", l: "Form title" }, { k: "when", l: "Date or deadline shown (optional)" }, { k: "desc", l: "Short description", t: "area" },
        { k: "button", l: "Button text" }, { k: "thanks", l: "Message shown after registering", t: "area" },
        { k: "closes", l: "Closes automatically at (Cairo time). Clear it to reopen.", t: "datetime" },
        { k: "limit", l: "Registration limit (closes by itself when reached; blank = no limit)", t: "number" },
      ];
      const switches = [
        { k: "open", l: "Registration open", t: "bool", def: true },
        { k: "qr", l: "Connect to QR codes and Apps Script. Untick it and this form only saves responses: no QR, no email.", t: "bool", def: true },
        { k: "captcha", l: "Human check (captcha). Only skip it on forms that send no QR email.", t: "bool", def: true },
        { k: "hidden", l: "Hidden: not listed on the website. Only people with its link (and the access code) can open it.", t: "bool", def: false },
      ];
      const link = `${T.media.site}/?form=${f.id}`;
      box.append(
        h("div", { class: "grid2" }, head.map((x) => control(f, x, onEdit))),
        h("div", { class: "switches" }, switches.map((x) => control(f, x, () => { if (x.k === "hidden" || x.k === "open") redraw(); }))),
        f.hidden ? h("p", { class: "row" }, h("span", { class: "muted" }, "Private link: " + link), button("Copy", async () => { await window.api.copy(link); toast("Link copied"); }, "btn line sm")) : null,
        h("h3", {}, "Questions"),
        h("div", { class: "qs" }, f.fields.map((q, qi) => questionRow(f, q, qi))),
        h("div", { class: "row itemBar" },
          button("+ Add question", () => { f.fields.push({ ...SL.clone(SL.FLD_TPL), id: SL.newId() }); touched(); redraw(); }, "btn line sm"),
          button("Duplicate form", () => { forms.splice(i + 1, 0, SL.dupForm(f)); opened.add(forms[i + 1]); touched(); redraw(); toast("Copied. The copy is closed until you open it."); }, "btn line sm"),
          button("↑", () => { if (SL.move(forms, i, -1)) { touched(); redraw(); } }, "btn line sm", { title: "Move up", disabled: i === 0 ? "" : false }),
          button("↓", () => { if (SL.move(forms, i, 1)) { touched(); redraw(); } }, "btn line sm", { title: "Move down", disabled: i === forms.length - 1 ? "" : false }),
          button("Delete form", async () => {
            if (!(await ask("Delete this form?", [f.title || "(untitled form)", "It disappears from the website when you save. Look at its responses on the Registrations page first if it has any."], "Delete form"))) return;
            forms.splice(forms.indexOf(f), 1);
            touched();
            redraw();
          }, "btn line sm warnText")));
    };
    box.addEventListener("toggle", () => { if (box.open) { opened.add(f); build(); } else opened.delete(f); });
    if (opened.has(f)) { box.open = true; build(); }
    return box;
  }

  function questionRow(f, q, qi) {
    const typeSel = h("select", {}, SL.FIELD_TYPES.map(([v, t]) => h("option", { value: v }, t)));
    typeSel.value = q.type;
    typeSel.addEventListener("change", () => { q.type = typeSel.value; touched(); redraw(); });
    const extra = [];
    if (q.type === "select" || q.type === "choice") extra.push({ k: "options", l: "Options, separated by commas" });
    if (q.type === "email") extra.push({ k: "domain", l: "Only allow emails ending with (optional), e.g. @msa.edu.eg" });
    if (q.type === "text") extra.push({ k: "digits", l: "Exactly this many digits, numbers only (optional)", t: "number" });
    if (q.type === "media" || q.type === "file") extra.push({ k: "count", l: "How many files are required (1 to 5)", t: "number" }, { k: "hint", l: "What the files should show (people will see this)" });

    const prior = SL.priorChoices(f, qi);
    let cond = null;
    if (prior.length) {
      const src = prior.find((x) => x.id === q.showQ);
      const a = h("select", {}, h("option", { value: "" }, "Always show"), prior.map((x) => h("option", { value: x.id }, `Only if “${x.label}” is…`)));
      a.value = src ? q.showQ : "";
      a.addEventListener("change", () => { q.showQ = a.value; q.showEq = ""; touched(); redraw(); });
      const b = src ? h("select", {}, h("option", { value: "" }, "Choose…"), SL.optList(src.options).map((o) => h("option", { value: o }, o))) : null;
      if (b) { b.value = q.showEq || ""; b.addEventListener("change", () => { q.showEq = b.value; touched(); }); }
      cond = h("div", { class: "row" }, a, b);
    }
    return h("div", { class: "qrow" },
      h("div", { class: "row nowrap" },
        h("span", { class: "qn" }, String(qi + 1)),
        control(q, { k: "label", l: "Question" }), typeSel,
        control(q, { k: "required", l: "Required", t: "bool", def: true })),
      extra.length ? h("div", { class: "grid2" }, extra.map((x) => control(q, x))) : null,
      cond,
      h("div", { class: "row" },
        button("↑", () => { if (SL.move(f.fields, qi, -1)) { SL.fixConditions(f); touched(); redraw(); } }, "btn line sm", { disabled: qi === 0 ? "" : false }),
        button("↓", () => { if (SL.move(f.fields, qi, 1)) { SL.fixConditions(f); touched(); redraw(); } }, "btn line sm", { disabled: qi === f.fields.length - 1 ? "" : false }),
        button("Delete question", async () => {
          if (q.label && !(await ask("Delete this question?", [q.label], "Delete"))) return;
          SL.removeQuestion(f, f.fields.indexOf(q));
          touched();
          redraw();
        }, "btn line sm warnText")));
  }

  /* ---------- team ---------- */
  function teamCard() {
    const roles = T.draft.roles;
    const add = () => { const r = { id: SL.newId(), name: "", parent: null, people: [] }; roles.push(r); touched(); redraw(); };
    return h("div", { class: "card" },
      h("div", { class: "row between" }, h("h3", {}, `Roles (${roles.length})`), button("+ Top-level role", add, "btn line sm")),
      h("div", { class: "items" }, SL.orderedRoles(roles).map(({ role, depth }) => roleBox(roles, role, depth))));
  }

  function roleBox(roles, r, depth) {
    const label = h("span", { class: "itemTitle" }, r.name || "(unnamed role)");
    const parentSel = h("select", {}, h("option", { value: "" }, "Reports to: (top level)"),
      SL.canBeParent(roles, r).map((o) => h("option", { value: o.id }, "Reports to: " + (o.name || "(unnamed)"))));
    parentSel.value = r.parent && roles.some((x) => x.id === r.parent) ? r.parent : "";
    parentSel.addEventListener("change", () => { r.parent = parentSel.value || null; touched(); redraw(); });
    const people = r.people.map((p, k) => personRow(r, p, k));
    const box = h("div", { class: "role" },
      h("div", { class: "row nowrap" }, control(r, { k: "name", l: "Role title" }, () => { label.textContent = r.name || "(unnamed role)"; }), parentSel),
      people.length ? h("div", { class: "people" }, people) : h("p", { class: "muted small" }, "No people yet (the website shows “To be announced”)."),
      h("div", { class: "row itemBar" },
        button("+ Person", () => { r.people.push({ name: "", photo: "" }); touched(); redraw(); }, "btn line sm"),
        button("+ Sub-role", () => { roles.push({ id: SL.newId(), name: "", parent: r.id, people: [] }); touched(); redraw(); }, "btn line sm"),
        button("← Earlier", () => { if (SL.moveRole(roles, r.id, -1)) { touched(); redraw(); } }, "btn line sm"),
        button("Later →", () => { if (SL.moveRole(roles, r.id, 1)) { touched(); redraw(); } }, "btn line sm"),
        r.id !== "r1" ? button("Delete role", async () => {
          const n = SL.descendants(roles, r.id).length;
          if (!(await ask("Delete this role?", [r.name || "(unnamed role)", n ? `Its ${plural(n, "sub-role")} and all their people are deleted too.` : "Its people are deleted too."], "Delete"))) return;
          T.draft.roles = SL.removeRole(roles, r.id).roles;
          touched();
          redraw();
        }, "btn line sm warnText") : null));
    box.style.marginLeft = Math.min(depth, 6) * 22 + "px"; // set through the DOM: the page's security policy blocks inline style attributes
    return box;
  }

  function personRow(r, p, k) {
    const url = SL.resolveMedia(p.photo, T.media);
    const choosePhoto = h("button", { type: "button", class: "btn line sm" }, p.photo ? "Change photo…" : "Add photo…");
    choosePhoto.addEventListener("click", () => pickPhoto(p, { k: "photo", dim: 400 }, choosePhoto, touched));
    return h("div", { class: "person row nowrap" },
      url ? h("img", { class: "mini round", src: url, alt: "", loading: "lazy" }) : h("span", { class: "mini round empty" }, (p.name || "?").trim().charAt(0).toUpperCase() || "?"),
      control(p, { k: "name", l: "Full name" }),
      choosePhoto,
      p.photo ? button("Remove photo", () => { p.photo = ""; touched(); redraw(); }, "btn line sm") : null,
      button("↑", () => { if (SL.move(r.people, k, -1)) { touched(); redraw(); } }, "btn line sm", { disabled: k === 0 ? "" : false }),
      button("↓", () => { if (SL.move(r.people, k, 1)) { touched(); redraw(); } }, "btn line sm", { disabled: k === r.people.length - 1 ? "" : false }),
      button("✕", () => { r.people.splice(k, 1); touched(); redraw(); }, "btn line sm", { title: "Remove person" }));
  }

  return {
    reset, render, refresh: reload, save, isDirty, confirmLeave, toggleMaintenance, openBackups,
    show: (id) => { T.section = id; go("website"); if (T.loaded && active()) { drawNav(); drawBody(); } },
    canSave: () => T.loaded && isDirty(),
  };
})();
