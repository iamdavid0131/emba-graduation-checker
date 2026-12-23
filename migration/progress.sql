-- 學號雲端存檔（Cloudflare D1）
-- 忘記 PIN 時的重設方式見 reset-pin.mjs（進度會保留）
CREATE TABLE IF NOT EXISTS progress (
  student_id   TEXT PRIMARY KEY,
  pin_hash     TEXT NOT NULL,
  salt         TEXT NOT NULL,
  data         TEXT NOT NULL,
  fails        INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0,
  updated_at   TEXT NOT NULL
);

-- 已登入的裝置（只存 token 的雜湊）
CREATE TABLE IF NOT EXISTS progress_sessions (
  token_hash TEXT PRIMARY KEY,
  student_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_progress_sessions_student ON progress_sessions (student_id);
