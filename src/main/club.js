// Club management calls. Same functions as club-management.html (club_load, club_op, club_event_points),
// always sent with the board password, which never leaves the main process.
// No Electron imports, so it can be tested with plain Node.

// Only these operations can be sent. The window cannot ask for anything else.
const OPS = new Set([
  "member_add", "member_edit", "member_delete", "member_hide",
  "committee_add", "committee_rename", "committee_delete",
  "position_add", "position_edit", "position_delete", "position_reorder",
  "award_add", "award_edit", "award_delete", "award_give", "award_revoke",
  "warning_add", "warning_revoke", "warning_restore",
  "event_add", "event_edit", "event_delete",
  "account_list", "account_add", "account_edit", "account_delete",
]);

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

async function clubLoad(team, password) {
  const d = await team.rpc("club_load", { p: password });
  if (!isObject(d)) throw new Error("The club data came back in an unexpected shape.");
  return d;
}

// "Press again" is safe for creates because every create carries a request id (rid):
// the server returns the first row if the same id arrives twice.
function unsure(e) {
  if (e.code === "network") e.message = "No reply from the server, so the change may or may not have been saved. Press the button again (it won't make a second copy), or refresh.";
  return e;
}

async function clubOp(team, password, op, d) {
  if (!OPS.has(op)) throw new Error("Unknown club action.");
  if (d === undefined) d = {};
  if (!isObject(d)) throw new Error("Bad club request.");
  try {
    return await team.rpc("club_op", { p: password, op, d });
  } catch (e) {
    throw unsure(e);
  }
}

async function clubPoints(team, password, eid, pts) {
  if (typeof eid !== "string" || !eid) throw new Error("Bad event.");
  if (!Number.isInteger(pts) || pts < 0 || pts > 1000) throw new Error("Points must be a whole number from 0 to 1000.");
  try {
    return await team.rpc("club_event_points", { p: password, eid, pts });
  } catch (e) {
    throw unsure(e);
  }
}

module.exports = { OPS, clubLoad, clubOp, clubPoints };
