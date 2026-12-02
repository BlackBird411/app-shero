const { app, BrowserWindow, ipcMain, shell, safeStorage, Menu, net, dialog, clipboard } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const config = require("./config");
const backend = require("./backend");
const { createResponses, safeLink, COLORS } = require("./responses");
const { createStore } = require("./store");
const club = require("./club");
const siteMod = require("./site");
const media = require("./media");
const chatMod = require("./chat");
const mailMod = require("./mail");

const CACHE_FRESH_MS = 5 * 60 * 1000;
const INDEX = path.join(__dirname, "..", "renderer", "index.html");

// net.fetch uses Chromium's network stack, which trusts the certificates Windows trusts.
const netFetch = (url, options) => net.fetch(url, options);
const team = backend.createClient(config.team, netFetch);
const scanner = backend.createClient(config.scanner, netFetch);

let win = null;
let store = null;
let responses = null;
let site = null;
let chat = null;
let mail = null;
let password = null; // lives only in the main process; the window never receives it

function signOut() {
  password = null;
  responses.forget();
  site.forget();
  chat.forget();
  store.forgetPassword();
  store.clearCache();
}

// Every handler answers { ok, data } or { ok: false, error, code } so the window can show a clear message.
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, arg) => {
    if (!win || event.sender !== win.webContents) return { ok: false, error: "Blocked" };
    try {
      return { ok: true, data: await fn(arg) };
    } catch (e) {
      if (e.code === "auth") signOut(); // the board password was changed elsewhere
      return { ok: false, error: e.message, code: e.code };
    }
  });
}

function registerHandlers() {
  registerRegistrationHandlers();
  registerClubHandlers();
  registerSiteHandlers();
  registerChatHandlers();
  registerMailHandlers();
  handle("session:start", async () => {
    const saved = store.loadPassword();
    const info = { signedIn: false, canRemember: store.canRemember(), version: app.getVersion() };
    if (!saved) return info;
    try {
      if (await backend.verifyBoard(team, saved)) password = saved;
      else signOut();
    } catch (e) {
      if (e.code !== "network") throw e;
      password = saved; // offline: open with cached data, requests will be checked by the server later
    }
    return { ...info, signedIn: password !== null };
  });

  handle("session:login", async ({ password: pw, remember } = {}) => {
    if (typeof pw !== "string" || !pw) throw new Error("Enter the board password.");
    if (!(await backend.verifyBoard(team, pw))) throw new Error("Wrong password.");
    password = pw;
    if (remember) store.savePassword(pw);
    else store.forgetPassword();
    return true;
  });

  handle("session:logout", () => signOut());
  handle("session:remembered", () => store.hasPassword());
  handle("session:forget", () => store.forgetPassword());

  handle("overview:get", async ({ force } = {}) => {
    if (!password) throw new Error("Sign in first.");
    const cached = store.loadCache();
    if (!force && cached && Date.now() - Date.parse(cached.fetchedAt) < CACHE_FRESH_MS) return cached;
    try {
      const fresh = await backend.loadOverview(team, password);
      if (password) store.saveCache(fresh); // not if the user signed out meanwhile
      return fresh;
    } catch (e) {
      if (e.code === "network" && cached) return { ...cached, offline: true };
      throw e;
    }
  });

  handle("health:check", () => backend.checkHealth(team, scanner));

  // Only the pages listed in config can be opened; the window cannot pass its own URL.
  handle("site:open", (page) => {
    if (!Object.hasOwn(config.pages, page)) throw new Error("Unknown page");
    return shell.openExternal(config.site + config.pages[page]);
  });
}

/* ---------- registrations ---------- */
function registerRegistrationHandlers() {
  const signedIn = () => { if (!password) throw new Error("Sign in first."); };
  const checkId = (id) => {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Bad registration id.");
  };

  handle("responses:state", () => ({
    ready: responses.isUnlocked() || store.hasResponsesPassword(),
    saved: store.hasResponsesPassword(),
  }));
  handle("responses:load", (arg) => { signedIn(); return responses.load(arg || {}); });
  handle("responses:mark", ({ id, color } = {}) => {
    signedIn();
    checkId(id);
    if (color !== "" && !COLORS.includes(color)) throw new Error("Bad colour.");
    return responses.mark(id, color);
  });
  handle("responses:resend", async ({ id } = {}) => {
    signedIn();
    checkId(id);
    const result = await responses.resend(id, password);
    if (!result.ok) throw new Error(result.error);
    return true;
  });
  handle("responses:lock", () => responses.forget());

  handle("files:saveCsv", async ({ name, text } = {}) => {
    signedIn();
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("downloads"), path.basename(String(name))),
      filters: [{ name: "CSV", extensions: ["csv"] }],
    });
    if (canceled || !filePath) return null;
    try { fs.writeFileSync(filePath, String(text), "utf8"); }
    catch (e) {
      throw new Error(e.code === "EBUSY" || e.code === "EPERM" ? "Couldn't save. Is that file open in Excel?" : "Couldn't save the file: " + e.message);
    }
    return filePath;
  });
  handle("clipboard:write", (text) => clipboard.writeText(String(text)));

  // Links in answers are typed or uploaded by the public: https only, and ask before leaving our own storage.
  handle("link:open", async (raw) => {
    const url = safeLink(raw);
    if (!url) throw new Error("That link can't be opened (only https links are allowed).");
    if (url.host !== new URL(config.team.url).host) {
      const { response } = await dialog.showMessageBox(win, {
        type: "question", buttons: ["Cancel", "Open"], defaultId: 0, cancelId: 0,
        message: "Open a link on " + url.host + "?", detail: url.href,
      });
      if (response !== 1) return;
    }
    await shell.openExternal(url.href);
  });
}

/* ---------- club management ---------- */
function registerClubHandlers() {
  const signedIn = () => { if (!password) throw new Error("Sign in first."); };
  // The club data holds names and university IDs: it goes to the window only, never to disk.
  handle("club:load", async () => {
    signedIn();
    return { raw: await club.clubLoad(team, password), fetchedAt: new Date().toISOString() };
  });
  handle("club:op", ({ op, d } = {}) => { signedIn(); return club.clubOp(team, password, op, d); });
  handle("club:points", ({ eid, pts } = {}) => { signedIn(); return club.clubPoints(team, password, eid, pts); });

  handle("files:openCsv", async () => {
    signedIn();
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [{ name: "CSV or text", extensions: ["csv", "txt", "tsv"] }],
    });
    if (canceled || !filePaths[0]) return null;
    const stat = fs.statSync(filePaths[0]);
    if (stat.size > 1024 * 1024) throw new Error("That file is over 1 MB. Split it into smaller files.");
    return fs.readFileSync(filePaths[0], "utf8");
  });
}

/* ---------- website content ---------- */
function registerSiteHandlers() {
  const signedIn = () => { if (!password) throw new Error("Sign in first."); };
  const mediaInfo = { base: config.mediaBase, from: config.team.url + "/storage/v1/object/public/site-media/", site: config.site };

  handle("site:load", async () => { signedIn(); return { ...(await site.load()), media: mediaInfo }; });
  handle("site:save", ({ draft, resolution } = {}) => { signedIn(); return site.save(draft, resolution); });
  handle("site:maint", ({ on } = {}) => { signedIn(); return site.setMaintenance(on); });
  handle("site:backups", () => { signedIn(); return site.backups.list(); });
  handle("site:backupRead", (file) => { signedIn(); return site.backups.read(file); });

  handle("site:backupDownload", async () => {
    signedIn();
    const text = await site.snapshot();
    const day = new Date().toISOString().slice(0, 10);
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: path.join(app.getPath("downloads"), `tedx-website-backup-${day}.json`),
      filters: [{ name: "Website backup", extensions: ["json"] }],
    });
    if (canceled || !filePath) return null;
    try { fs.writeFileSync(filePath, text, "utf8"); }
    catch (e) { throw new Error(e.code === "EBUSY" || e.code === "EPERM" ? "Couldn't save. Is that file open somewhere?" : "Couldn't save the file: " + e.message); }
    return filePath;
  });

  handle("site:restoreOpen", async () => {
    signedIn();
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [{ name: "Website backup", extensions: ["json"] }],
    });
    if (canceled || !filePaths[0]) return null;
    if (fs.statSync(filePaths[0]).size > 2 * 1024 * 1024) throw new Error("That file is over 2 MB, so it isn't a website backup.");
    return siteMod.parseBackup(fs.readFileSync(filePaths[0], "utf8"));
  });

  handle("media:image", (arg) => { signedIn(); return media.uploadImage(team, password, arg); });

  // The video is read here, not in the window, so 50 MB never has to cross into the page.
  handle("media:video", async () => {
    signedIn();
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [{ name: "Video", extensions: ["mp4", "webm", "mov"] }],
    });
    if (canceled || !filePaths[0]) return null;
    const type = media.videoType(filePaths[0]);
    if (!type) throw new Error("Only MP4, WEBM or MOV videos can be uploaded.");
    if (fs.statSync(filePaths[0]).size > media.VIDEO_MAX) throw new Error("That video is over 50 MB. Compress or trim it and try again.");
    return media.uploadVideo(team, password, { bytes: fs.readFileSync(filePaths[0]), type });
  });
}

/* ---------- chat and stats ---------- */
function registerChatHandlers() {
  const signedIn = () => { if (!password) throw new Error("Sign in first."); };
  // The chat session token and the board password stay here. The window can only ask for the actions listed in chat.js.
  handle("chat:call", ({ name, args } = {}) => { signedIn(); return chat.call(name, args); });
  handle("chat:stats", () => { signedIn(); return chat.stats(); });
  handle("chat:logs", () => { signedIn(); return chat.logs(); });
}

/* ---------- mail ---------- */
function registerMailHandlers() {
  handle("mail:call", (payload) => mail.call(payload));
  handle("mail:audienceLoad", ({ password: responsesPassword } = {}) => mail.loadAudience(responsesPassword));
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: "#ffffff",
    icon: path.join(__dirname, "..", "..", "build", "icon.png"),
    webPreferences: {
      preload: path.join(__dirname, "..", "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  // The page asks to stay open while there are unsaved website edits; this is the question the person sees.
  win.webContents.on("will-prevent-unload", (e) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: "warning", buttons: ["Stay", "Close and lose the changes"], defaultId: 0, cancelId: 0,
      message: "You have unsaved website changes.", detail: "If you close now they are lost.",
    });
    if (choice === 1) e.preventDefault(); // let the window close
  });
  win.on("closed", () => { win = null; });
  win.loadFile(INDEX);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(() => {
    store = createStore(app.getPath("userData"), safeStorage);
    responses = createResponses(team, store, backend);
    site = siteMod.createSite({ team, getPassword: () => password, backupDir: path.join(app.getPath("userData"), "backups") });
    chat = chatMod.createChat({ team, getPassword: () => password });
    mail = mailMod.createMail({ team, backend, getPassword: () => password });
    Menu.setApplicationMenu(null);
    registerHandlers();
    createWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
