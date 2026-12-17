-- Soup or Broth? — players and answers.
-- Run with: npx wrangler d1 execute soup-or-broth --remote --file migrations/0001_init.sql
-- or POST each statement to /accounts/{account_id}/d1/database/{database_id}/query.

CREATE TABLE IF NOT EXISTS players (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL UNIQUE,
  secret_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS answers (
  player_id TEXT NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  choice TEXT NOT NULL CHECK (choice IN ('soup', 'broth')),
  PRIMARY KEY (player_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_answers_item_choice ON answers (item_id, choice);
