#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Database = require('better-sqlite3');

const args = new Map(
  process.argv.slice(2).map((arg) => {
    const eq = arg.indexOf('=');
    return eq === -1 ? [arg, 'true'] : [arg.slice(0, eq), arg.slice(eq + 1)];
  }),
);

const targetEmail = (args.get('--email') || 'a2897378856@gmail.com').trim().toLowerCase();
const cleanupEmail = args.get('--cleanup-test-email')?.trim().toLowerCase() || '';

const cwd = process.cwd();
const dbPath = path.join(cwd, 'data', 'tpaper.db');
const papersDir = path.join(cwd, 'data', 'papers');
const jobsDir = path.join(cwd, 'data', 'jobs');

if (!fs.existsSync(dbPath)) {
  console.error('Database not found:', dbPath);
  process.exit(1);
}

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Ensure schema columns exist idempotently
const profileCols = new Set(db.prepare('PRAGMA table_info(user_profiles)').all().map((c) => c.name));
if (!profileCols.has('role')) db.exec("ALTER TABLE user_profiles ADD COLUMN role TEXT NOT NULL DEFAULT 'user'");
if (!profileCols.has('is_banned')) db.exec('ALTER TABLE user_profiles ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0');
if (!profileCols.has('credits')) db.exec('ALTER TABLE user_profiles ADD COLUMN credits INTEGER NOT NULL DEFAULT 0');

const adminUser = db.prepare('SELECT id, name, email, emailVerified FROM user WHERE lower(email) = ?').get(targetEmail);
if (!adminUser) {
  console.error(`Admin user not found in user table: ${targetEmail}`);
  process.exit(1);
}

const nowMs = Date.now();
const nowIso = new Date(nowMs).toISOString();

db.transaction(() => {
  db.prepare('UPDATE user SET emailVerified = 1, updatedAt = ? WHERE id = ?').run(nowIso, adminUser.id);
  db.prepare(`
    INSERT INTO user_profiles (user_id, school, grade, membership_tier, role, is_banned, credits, updated_at)
    VALUES (?, '', '', 'pro', 'admin', 0, 0, ?)
    ON CONFLICT (user_id) DO UPDATE SET
      role = 'admin',
      is_banned = 0,
      membership_tier = CASE WHEN user_profiles.membership_tier = 'vip' THEN 'vip' ELSE 'pro' END,
      updated_at = excluded.updated_at
  `).run(adminUser.id, nowMs);
})();

let cleanedUsers = 0;
if (cleanupEmail && cleanupEmail !== targetEmail) {
  const target = db.prepare('SELECT id FROM user WHERE lower(email) = ?').get(cleanupEmail);
  if (target) {
    db.transaction(() => {
      db.prepare('DELETE FROM user_profiles WHERE user_id = ?').run(target.id);
      db.prepare('DELETE FROM daily_checkins WHERE user_id = ?').run(target.id);
      const res = db.prepare('DELETE FROM user WHERE id = ?').run(target.id);
      cleanedUsers = res.changes;
    })();
  }
}

function writeJsonAtomic(filePath, data) {
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

let papersMigrated = 0;
let papersAlreadyOwned = 0;

if (fs.existsSync(papersDir)) {
  for (const entry of fs.readdirSync(papersDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    let targetFile = null;
    if (entry.isDirectory()) {
      const candidate = path.join(papersDir, entry.name, 'manifest.json');
      if (fs.existsSync(candidate)) targetFile = candidate;
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      targetFile = path.join(papersDir, entry.name);
    }
    if (!targetFile) continue;
    const raw = JSON.parse(fs.readFileSync(targetFile, 'utf8'));
    if (raw.ownerId) {
      papersAlreadyOwned++;
      continue;
    }
    raw.ownerId = adminUser.id;
    writeJsonAtomic(targetFile, raw);
    papersMigrated++;
  }
}

let jobsMigrated = 0;
let jobsAlreadyOwned = 0;
if (fs.existsSync(jobsDir)) {
  for (const entry of fs.readdirSync(jobsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const statusPath = path.join(jobsDir, entry.name, 'status.json');
    if (!fs.existsSync(statusPath)) continue;
    const raw = JSON.parse(fs.readFileSync(statusPath, 'utf8'));
    if (raw.ownerId) {
      jobsAlreadyOwned++;
      continue;
    }
    raw.ownerId = adminUser.id;
    writeJsonAtomic(statusPath, raw);
    jobsMigrated++;
  }
}

console.log(JSON.stringify({
  adminUser: { id: adminUser.id, email: adminUser.email, role: 'admin', emailVerified: true },
  papersMigrated,
  papersAlreadyOwned,
  jobsMigrated,
  jobsAlreadyOwned,
  cleanedUsers,
}, null, 2));
