const fs = require("fs");
const path = require("path");

const file = path.resolve(process.env.DATABASE_PATH || "./server/data/uno.json");
fs.mkdirSync(path.dirname(file), { recursive: true });
if (!fs.existsSync(file)) fs.writeSync(fs.openSync(file, "w"), "{}");

function read() {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return {}; }
}

function write(data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

function saveProfile(profile) {
  const db = read();
  db.profiles ||= {};
  db.profiles[profile.id] = { ...db.profiles[profile.id], ...profile };
  write(db);
  return db.profiles[profile.id];
}

function getProfile(id) {
  return read().profiles?.[id] || null;
}

function recordResult(playerId, won) {
  const profile = getProfile(playerId) || {
    id: playerId, name: "Guest", avatar: "cat", games: 0, wins: 0
  };
  profile.games = (profile.games || 0) + 1;
  if (won) profile.wins = (profile.wins || 0) + 1;
  saveProfile(profile);
}

module.exports = { saveProfile, getProfile, recordResult };
