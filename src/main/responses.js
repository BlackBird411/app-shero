// Registrations session: holds the responses password and the loaded rows in memory only.
// Names, ID numbers and phones are never written to disk by the app (only a CSV you export).
const COLORS = ["yellow", "red", "green", "blue", "black"];

function safeLink(raw) {
  try {
    const url = new URL(String(raw));
    return url.protocol === "https:" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function createResponses(team, store, backend) {
  let password = null;
  let data = null; // { rows, fetchedAt }
  let generation = 0; // bumps on lock, so a late reply can't bring data back

  function forget() {
    generation++;
    password = null;
    data = null;
    store.forgetResponsesPassword();
  }

  const current = () => {
    const pw = password || store.loadResponsesPassword();
    if (!pw) throw new backend.BackendError("Enter the responses password.", "resp_auth");
    return pw;
  };

  // A rejected password is dropped at once: each retry counts toward the server's lockout.
  async function guard(fn) {
    try {
      return await fn();
    } catch (e) {
      if (e.code === "resp_auth") forget();
      throw e;
    }
  }

  return {
    forget,
    isUnlocked: () => password !== null,

    load({ password: typed, remember, force } = {}) {
      return guard(async () => {
        if (!typed && data && !force) return data;
        const pw = typed || current();
        const mine = generation;
        const rows = await backend.listResponses(team, pw);
        if (mine !== generation) throw new Error("Registrations were locked.");
        password = pw;
        if (typed) {
          if (remember) store.saveResponsesPassword(pw);
          else store.forgetResponsesPassword();
        }
        data = { rows, fetchedAt: new Date().toISOString() };
        return data;
      });
    },

    mark(id, color) {
      return guard(async () => {
        await backend.markResponse(team, current(), id, color);
        const row = data?.rows.find((r) => r.id === id);
        if (row) {
          row.mark = color || null;
          if (!color) row.mark_note = null;
        }
        return true;
      });
    },

    async resend(id, boardPassword) {
      if (!password && !store.loadResponsesPassword()) throw new Error("Registrations are locked.");
      const result = await backend.resendEmail(team, boardPassword, id);
      const row = data?.rows.find((r) => r.id === id);
      // "saved" rows have no email; the server refuses those without changing them
      if (row && row.status !== "saved") {
        row.status = result.ok ? "sent" : "error";
        row.error = result.error;
      }
      return result;
    },
  };
}

module.exports = { createResponses, safeLink, COLORS };
