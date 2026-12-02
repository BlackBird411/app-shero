// Saved password (encrypted by the OS) and the cached overview, both in the app's user-data folder.
const fs = require("node:fs");
const path = require("node:path");

function createStore(dir, safeStorage) {
  const vaultFile = path.join(dir, "vault.bin");
  const cacheFile = path.join(dir, "overview-cache.json");
  const respFile = path.join(dir, "vault-responses.bin");
  const remove = (f) => fs.rmSync(f, { force: true });
  const seal = (file, text) => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    fs.writeFileSync(file, safeStorage.encryptString(text));
    return true;
  };
  const open = (file) => {
    try { return safeStorage.decryptString(fs.readFileSync(file)); } catch { return null; }
  };

  return {
    canRemember: () => safeStorage.isEncryptionAvailable(),
    savePassword: (password) => seal(vaultFile, password),
    loadPassword: () => open(vaultFile),
    hasPassword: () => fs.existsSync(vaultFile),
    forgetPassword: () => remove(vaultFile),
    saveResponsesPassword: (password) => seal(respFile, password),
    loadResponsesPassword: () => open(respFile),
    hasResponsesPassword: () => fs.existsSync(respFile),
    forgetResponsesPassword: () => remove(respFile),
    saveCache: (data) => fs.writeFileSync(cacheFile, JSON.stringify(data)),
    loadCache() {
      try { return JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { return null; }
    },
    clearCache: () => remove(cacheFile),
  };
}

module.exports = { createStore };
