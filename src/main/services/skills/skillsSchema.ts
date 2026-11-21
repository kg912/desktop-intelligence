// Skills tables (specs/SKILLS_FRAMEWORK_SPEC.html §11, with the §16 corrections). Additive and idempotent:
// CREATE TABLE IF NOT EXISTS, run on every launch like applyMultiAgentMigration. No user_version step is needed
// because nothing is backfilled.

import type Database from 'better-sqlite3'

export function applySkillsMigration(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS skills (
      id            TEXT    PRIMARY KEY,
      slug          TEXT    NOT NULL UNIQUE,
      description   TEXT    NOT NULL,
      origin        TEXT    NOT NULL,              -- builtin | created | imported
      source_url    TEXT,
      source_ref    TEXT,                          -- commit sha for GitHub imports
      enabled       INTEGER NOT NULL DEFAULT 0,
      trust_state   TEXT    NOT NULL DEFAULT 'ready', -- quarantined | ready | override
      tier          TEXT    NOT NULL DEFAULT 'unscanned',
      scan_label    TEXT,                          -- rules | model | both
      content_hash  TEXT    NOT NULL,
      index_tokens  INTEGER NOT NULL DEFAULT 0,
      body_tokens   INTEGER NOT NULL DEFAULT 0,
      triggers_json TEXT,
      no_auto       INTEGER NOT NULL DEFAULT 0,
      installed_at  INTEGER NOT NULL,
      updated_at    INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS skill_files (
      skill_id TEXT    NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      path     TEXT    NOT NULL,
      sha256   TEXT    NOT NULL,
      bytes    INTEGER NOT NULL,
      tokens   INTEGER NOT NULL DEFAULT 0,
      kind     TEXT    NOT NULL,                   -- instructions | resource | script | binary
      PRIMARY KEY (skill_id, path)
    );
    CREATE TABLE IF NOT EXISTS skill_scans (
      id                TEXT    PRIMARY KEY,
      skill_id          TEXT    NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      content_hash      TEXT    NOT NULL,
      model             TEXT,                      -- NULL = rules only
      questions_version TEXT,
      status            TEXT    NOT NULL,          -- done | partial | failed | cancelled | queued
      tier              TEXT    NOT NULL,
      overall_score     REAL,
      cost_usd          REAL,
      started_at        INTEGER NOT NULL,
      finished_at       INTEGER,
      result_json       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_skill_scans_skill ON skill_scans(skill_id, finished_at);
    CREATE TABLE IF NOT EXISTS skill_overrides (
      skill_id        TEXT    NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      content_hash    TEXT    NOT NULL,
      tier            TEXT    NOT NULL,
      acknowledged_at INTEGER NOT NULL,
      PRIMARY KEY (skill_id, content_hash)
    );
    CREATE TABLE IF NOT EXISTS chat_skills (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id       TEXT    NOT NULL,
      skill_id      TEXT,                          -- NULL when the name was unknown
      slug          TEXT    NOT NULL,
      activation    TEXT    NOT NULL,              -- slash | auto | model
      activated_at  INTEGER NOT NULL,
      content_hash  TEXT,
      trigger_score REAL,
      status        TEXT    NOT NULL,              -- loaded | blocked | error
      files_json    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_chat_skills_chat ON chat_skills(chat_id, activated_at);
    CREATE TABLE IF NOT EXISTS chat_skill_disabled (
      chat_id  TEXT NOT NULL,
      skill_id TEXT NOT NULL,
      PRIMARY KEY (chat_id, skill_id)
    );
    -- Auto-select is gone (SKILLS_SPEC_V2 §06): its vectors go; triggers_json and no_auto above are no longer read or written.
    DROP TABLE IF EXISTS skill_embeddings;
    -- "Always allow this version" for a skill script (SKILLS_SPEC_V2 §09): pinned to the file's SHA-256, so a changed
    -- file asks again. "Run once" stores nothing.
    CREATE TABLE IF NOT EXISTS skill_script_approvals (
      skill_id    TEXT    NOT NULL REFERENCES skills(id) ON DELETE CASCADE,
      path        TEXT    NOT NULL,
      sha256      TEXT    NOT NULL,
      approved_at INTEGER NOT NULL,
      PRIMARY KEY (skill_id, path, sha256)
    );
  `)
  // "Always include in prompt" (SKILLS_SPEC_V2 §06): additive, off for every skill including built-ins.
  try { db.exec('ALTER TABLE skills ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0') } catch { /* column already exists */ }
  // Screener layers (SKILL_SCREENER_SPEC §04). Backfill once, when the column is added: rows without a model were
  // rule checks, the rest Jev.
  try {
    db.exec("ALTER TABLE skill_scans ADD COLUMN layer TEXT NOT NULL DEFAULT 'rules'")
    db.exec("UPDATE skill_scans SET layer = 'jev' WHERE model IS NOT NULL")
  } catch { /* column already exists */ }
  // Exact request bodies (no headers, no keys) and response texts, for the raw drawer. Kept for the three newest
  // scans per skill; never exported or sent anywhere; deleted with the scan, so with the skill.
  db.exec(`
    CREATE TABLE IF NOT EXISTS skill_scan_raw (
      scan_id       TEXT    NOT NULL REFERENCES skill_scans(id) ON DELETE CASCADE,
      request_index INTEGER NOT NULL,
      file          TEXT    NOT NULL,
      request_json  TEXT    NOT NULL,
      response_text TEXT    NOT NULL,
      created_at    INTEGER NOT NULL,
      PRIMARY KEY (scan_id, request_index)
    );
  `)
}
