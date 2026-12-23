-- 登入 90 天沒使用就失效；依來源限制嘗試次數
ALTER TABLE progress_sessions ADD COLUMN last_used INTEGER NOT NULL DEFAULT 0;
UPDATE progress_sessions SET last_used = CAST(strftime('%s', 'now') AS INTEGER) * 1000;

-- bucket 內的來源 IP 只存雜湊，過期後清除
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket     TEXT PRIMARY KEY,
  hits       INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
