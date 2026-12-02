// Mail actions are deliberately allow-listed here. The board password never leaves the main process.
const { BackendError } = require("./backend");

const ACTIONS = new Set(["inbox", "thread", "reply", "send"]);
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function createMail({ team, backend, getPassword }) {
  function signedIn() {
    const password = getPassword();
    if (!password) throw new BackendError("Sign in first.", "auth");
    return password;
  }

  return {
    async call(payload = {}) {
      const password = signedIn();
      const action = payload.action;
      if (!ACTIONS.has(action)) throw new Error("Unknown mail action.");
      const clean = { action };
      if (action === "inbox") {
        const start = Number(payload.start ?? 0), max = Number(payload.max ?? 25);
        if (!Number.isInteger(start) || start < 0 || !Number.isInteger(max) || max < 1 || max > 50) throw new Error("Invalid inbox page.");
        clean.start = start; clean.max = max;
      } else if (action === "thread") {
        if (typeof payload.id !== "string" || !payload.id || payload.id.length > 500) throw new Error("Invalid conversation.");
        clean.id = payload.id;
      } else if (action === "reply") {
        if (typeof payload.id !== "string" || !payload.id || payload.id.length > 500) throw new Error("Invalid conversation.");
        if (typeof payload.body !== "string" || !payload.body.trim() || payload.body.length > 20000) throw new Error("Write a reply of no more than 20,000 characters.");
        clean.id = payload.id; clean.body = payload.body.trim();
      } else {
        if (typeof payload.subject !== "string" || !payload.subject.trim() || payload.subject.length > 200) throw new Error("Enter a subject of no more than 200 characters.");
        if (typeof payload.body !== "string" || !payload.body.trim() || payload.body.length > 20000) throw new Error("Write a message of no more than 20,000 characters.");
        clean.subject = payload.subject.trim(); clean.body = payload.body.trim();
        if (payload.to_me === true) clean.to_me = true;
        else {
          if (!Array.isArray(payload.recipients) || payload.recipients.length < 1 || payload.recipients.length > 20) throw new Error("Send in batches of up to 20 recipients.");
          clean.recipients = payload.recipients.map((r) => {
            const email = String(r?.email || "").trim().toLowerCase();
            if (!EMAIL_RE.test(email)) throw new Error("One of the recipient email addresses is invalid.");
            return { email, name: String(r?.name || "").trim().slice(0, 160) };
          });
        }
      }
      const result = await team.fn("mail", { ...clean, password });
      if (!result || result.ok === false) {
        const message = result?.error || result?.message || "Mail request failed.";
        throw new BackendError(message, /wrong password/i.test(message) ? "auth" : "server");
      }
      return result;
    },

    // The Responses password is used only for this request; it is never saved by the app.
    async loadAudience(password) {
      signedIn();
      if (typeof password !== "string" || !password) throw new BackendError("Enter the responses password.", "resp_auth");
      return backend.listResponses(team, password);
    },
  };
}

module.exports = { createMail };
