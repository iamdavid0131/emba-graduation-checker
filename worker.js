// ── 課程評價與學號存檔 API（Cloudflare D1）──────────────────────────────
// 只處理 /api/*，其餘靜態檔由 assets 直接回應（見 wrangler.jsonc）

import { isValidPin, isWeakPin } from './pin.js';
import { TERM, DATES } from './data.js';

// GitHub Pages 版網站也使用這個 API
const ALLOWED_ORIGIN = 'https://iamdavid0131.github.io';

const LIMITS = { course_name: 100, instructor: 50, nickname: 20, comment: 200 };
const PUBLIC_COLS = 'id, course_name, instructor, nickname, rating, comment, created_at';

const json = (data, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

const fail = (status, error) => json({ error }, status);

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const validRating = v => Number.isInteger(v) && v >= 1 && v <= 5;

async function readBody(request) {
  try {
    const body = await request.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

// ── 統計摘要（僅 3 欄，輕量）─────────────────────────────────
async function listStats(env) {
  const { results } = await env.DB
    .prepare('SELECT course_name, instructor, rating FROM reviews')
    .all();
  return json(results);
}

// ── 單一課程完整評價（不含 token）────────────────────────────
async function listCourse(env, course) {
  if (!course) return fail(400, 'course is required');
  const { results } = await env.DB
    .prepare(`SELECT ${PUBLIC_COLS} FROM reviews WHERE course_name = ? ORDER BY created_at DESC`)
    .bind(course)
    .all();
  return json(results);
}

// ── 新增評價（回傳 id + token，token 只在此時給一次）─────────
async function createReview(env, body) {
  const row = {
    id:          crypto.randomUUID(),
    course_name: text(body.course_name, LIMITS.course_name),
    instructor:  text(body.instructor, LIMITS.instructor),
    nickname:    text(body.nickname, LIMITS.nickname) || '匿名',
    rating:      body.rating,
    comment:     text(body.comment, LIMITS.comment),
    token:       crypto.randomUUID(),
    created_at:  new Date().toISOString(),
  };
  if (!row.course_name)         return fail(400, 'course_name is required');
  if (!validRating(row.rating)) return fail(400, 'rating must be 1-5');

  await env.DB
    .prepare(
      'INSERT INTO reviews (id, course_name, instructor, nickname, rating, comment, token, created_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .bind(row.id, row.course_name, row.instructor, row.nickname, row.rating, row.comment, row.token, row.created_at)
    .run();
  return json(row, 201);
}

// ── 更新評價（驗 token）──────────────────────────────────────
async function updateReview(env, id, body) {
  if (typeof body.token !== 'string' || !body.token) return fail(403, 'forbidden');
  if (!validRating(body.rating)) return fail(400, 'rating must be 1-5');

  const { meta } = await env.DB
    .prepare('UPDATE reviews SET rating = ?, comment = ? WHERE id = ? AND token = ?')
    .bind(body.rating, text(body.comment, LIMITS.comment), id, body.token)
    .run();
  return meta.changes ? json({ ok: true }) : fail(403, 'forbidden');
}

// ── 刪除評價（驗 token）──────────────────────────────────────
async function deleteReview(env, id, body) {
  if (typeof body.token !== 'string' || !body.token) return fail(403, 'forbidden');

  const { meta } = await env.DB
    .prepare('DELETE FROM reviews WHERE id = ? AND token = ?')
    .bind(id, body.token)
    .run();
  return meta.changes ? json({ ok: true }) : fail(403, 'forbidden');
}

// ── 學號雲端存檔 ──────────────────────────────────────────────
const PIN_ITERATIONS = 10000;            // 與 migration/reset-pin.mjs 一致
const LOCK_MS        = 15 * 60 * 1000;   // 連錯 5 次鎖 15 分鐘
const SESSION_MS     = 90 * 24 * 60 * 60 * 1000;   // 90 天沒使用就登出
const DAY_MS         = 24 * 60 * 60 * 1000;
const HOUR_MS        = 60 * 60 * 1000;
const MAX_WRONG_PIN  = 20;   // 每個來源每小時
const MAX_CREATE     = 60;   // 每個來源每小時（保留全班同時在教室建立的空間）
const TRACKS         = ['企管', '財金', '會管', '行銷', '科健'];
const PROGRESS_LISTS = ['required', 'core', 'specialty', 'common', 'remedial', 'wish'];

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

const sha256 = async v => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));

async function hashPin(pin, salt) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PIN_ITERATIONS }, key, 256));
}

// 只留下已知欄位，避免存入任意內容
function cleanProgress(d) {
  const out = { track: TRACKS.includes(d?.track) ? d.track : null };
  for (const k of PROGRESS_LISTS) {
    const list = Array.isArray(d?.[k]) ? d[k] : [];
    out[k] = [...new Set(list.filter(v => typeof v === 'string' && v.length <= 100))].slice(0, 100);
  }
  out.ethicsDone    = d?.ethicsDone === true;
  out.seminarDone   = d?.seminarDone === true;
  out.certSubmitted = d?.certSubmitted === true;
  return out;
}

function credentials(body) {
  const id  = text(body.student_id, 20).toUpperCase();
  const pin = typeof body.pin === 'string' ? body.pin : '';
  return /^[A-Z0-9]{6,12}$/.test(id) && isValidPin(pin) ? { id, pin } : null;
}

// IPv6 展開後取前 64 位元（同一用戶通常擁有整段），IPv4 直接使用
function ipSource(ip) {
  if (!ip.includes(':')) return ip;
  const v4 = ip.match(/\d+\.\d+\.\d+\.\d+$/);
  if (v4) return v4[0];
  const [head, tail] = ip.toLowerCase().split('::').map(p => (p ? p.split(':') : []));
  const groups = tail
    ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
    : head;
  return groups.slice(0, 4).map(g => g.replace(/^0+(?=.)/, '')).join(':');
}

// 以來源 IP 計次，回傳 bucket 與是否超過上限
async function hitLimit(env, request, kind, max) {
  const ip     = request.headers.get('CF-Connecting-IP') || 'unknown';
  const source = ipSource(ip);
  const bucket = `${kind}:${await sha256(source)}`;
  const now    = Date.now();
  const row = await env.DB
    .prepare(
      'INSERT INTO rate_limits (bucket, hits, expires_at) VALUES (?1, 1, ?2) ' +
      'ON CONFLICT (bucket) DO UPDATE SET ' +
      'hits = CASE WHEN expires_at <= ?3 THEN 1 ELSE hits + 1 END, ' +
      'expires_at = CASE WHEN expires_at <= ?3 THEN ?2 ELSE expires_at END RETURNING hits'
    )
    .bind(bucket, now + HOUR_MS, now)
    .first();
  return { bucket, exceeded: row.hits > max };
}

async function openSession(env, id) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM progress_sessions WHERE last_used <= ?').bind(now - SESSION_MS),
    env.DB.prepare('DELETE FROM rate_limits WHERE expires_at <= ?').bind(now),
  ]);
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB
    .prepare('INSERT INTO progress_sessions (token_hash, student_id, created_at, last_used) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), id, new Date(now).toISOString(), now)
    .run();
  return token;
}

async function createProgress(request, env, body) {
  const cred = credentials(body);
  if (!cred) return fail(400, 'invalid student_id or pin');
  if (isWeakPin(cred.pin)) return fail(400, 'weak pin');
  if ((await hitLimit(env, request, 'create', MAX_CREATE)).exceeded) return fail(429, 'too many attempts');
  const salt = crypto.randomUUID();
  // 已存在的學號一律不可覆蓋；忘記 PIN 由管理者執行 migration/reset-pin.mjs
  const { meta } = await env.DB
    .prepare(
      'INSERT INTO progress (student_id, pin_hash, salt, data, updated_at) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (student_id) DO NOTHING'
    )
    .bind(cred.id, await hashPin(cred.pin, salt), salt,
      JSON.stringify(cleanProgress(body.data)), new Date().toISOString())
    .run();
  if (!meta.changes) return fail(409, 'already exists');

  const row = await env.DB.prepare('SELECT data FROM progress WHERE student_id = ?').bind(cred.id).first();
  return json({ token: await openSession(env, cred.id), data: JSON.parse(row.data) }, 201);
}

async function loginProgress(request, env, body) {
  const cred = credentials(body);
  if (!cred) return fail(400, 'invalid student_id or pin');
  const row = await env.DB
    .prepare('SELECT pin_hash, salt, data FROM progress WHERE student_id = ?').bind(cred.id).first();
  if (!row) return fail(404, 'not found');

  // 先看來源是否超過上限，超過就不再計入帳號鎖定；PIN 正確會退回這次計數
  const limit = await hitLimit(env, request, 'login', MAX_WRONG_PIN);
  if (limit.exceeded) return fail(429, 'too many attempts');

  // 驗證前先扣一次機會，避免同時大量嘗試繞過鎖定
  const now = Date.now();
  const { meta } = await env.DB
    .prepare(
      'UPDATE progress SET locked_until = CASE WHEN fails >= 4 THEN ? ELSE 0 END, ' +
      'fails = CASE WHEN fails >= 4 THEN 0 ELSE fails + 1 END ' +
      'WHERE student_id = ? AND locked_until <= ?'
    )
    .bind(now + LOCK_MS, cred.id, now)
    .run();
  if (!meta.changes) return fail(429, 'locked');
  if (await hashPin(cred.pin, row.salt) !== row.pin_hash) return fail(401, 'wrong pin');

  await env.DB.batch([
    env.DB.prepare('UPDATE progress SET fails = 0, locked_until = 0 WHERE student_id = ?').bind(cred.id),
    env.DB.prepare('UPDATE rate_limits SET hits = hits - 1 WHERE bucket = ? AND hits > 0').bind(limit.bucket),
  ]);
  return json({ token: await openSession(env, cred.id), data: JSON.parse(row.data) });
}

async function handleProgress(request, env, path) {
  const { method } = request;
  if (path === '/api/progress/create' && method === 'POST') return createProgress(request, env, await readBody(request));
  if (path === '/api/progress/login'  && method === 'POST') return loginProgress(request, env, await readBody(request));

  const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!token) return fail(401, 'unauthorized');
  const tokenHash = await sha256(token);
  const session = await env.DB
    .prepare('SELECT student_id, last_used FROM progress_sessions WHERE token_hash = ? AND last_used > ?')
    .bind(tokenHash, Date.now() - SESSION_MS).first();
  if (!session) return fail(401, 'unauthorized');
  if (session.last_used < Date.now() - DAY_MS) {   // 一天最多更新一次
    await env.DB.prepare('UPDATE progress_sessions SET last_used = ? WHERE token_hash = ?')
      .bind(Date.now(), tokenHash).run();
  }

  if (path === '/api/progress/session' && method === 'DELETE') {
    await env.DB.prepare('DELETE FROM progress_sessions WHERE token_hash = ?').bind(tokenHash).run();
    return json({ ok: true });
  }
  if (path === '/api/progress' && method === 'GET') {
    const row = await env.DB
      .prepare('SELECT data FROM progress WHERE student_id = ?').bind(session.student_id).first();
    return row ? json({ data: JSON.parse(row.data) }) : fail(401, 'unauthorized');
  }
  if (path === '/api/progress' && method === 'PUT') {
    const body = await readBody(request);
    if (!body.data || typeof body.data !== 'object') return fail(400, 'data is required');
    const { meta } = await env.DB
      .prepare('UPDATE progress SET data = ?, updated_at = ? WHERE student_id = ?')
      .bind(JSON.stringify(cleanProgress(body.data)), new Date().toISOString(), session.student_id)
      .run();
    return meta.changes ? json({ ok: true }) : fail(401, 'unauthorized');
  }
  return fail(404, 'not found');
}

// 選課日期的行事曆檔（台灣時間轉 UTC）
function calendar() {
  const stamp  = d => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const escIcs = v => v.replace(/[\\;,]/g, c => `\\${c}`).replace(/\s+/g, ' ');
  const events = DATES.flatMap((d, i) => {
    const start = new Date(`${d.start}:00+08:00`);
    return ['BEGIN:VEVENT', `UID:${TERM}-${i}@emba-graduation-checker`, `DTSTAMP:${stamp(new Date())}`,
      `DTSTART:${stamp(start)}`, `DTEND:${stamp(new Date(start.getTime() + 30 * 60000))}`,
      `SUMMARY:${escIcs(`中興 EMBA ${TERM} ${d.label}開始`)}`,
      `DESCRIPTION:${escIcs(`到 ${d.end.replace('T', ' ')} 截止`)}`,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT1H', 'END:VALARM', 'END:VEVENT'];
  });
  return new Response(
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//emba-graduation-checker//ZH', ...events, 'END:VCALENDAR', ''].join('\r\n'),
    { headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="emba.ics"', 'Cache-Control': 'no-store' } });
}

async function route(request, env) {
  const url = new URL(request.url);
  const { method } = request;
  const path = url.pathname.replace(/\/+$/, '');

  try {
    if (path === '/api/reviews/stats' && method === 'GET') return await listStats(env);

    if (path === '/api/progress' || path.startsWith('/api/progress/')) {
      return await handleProgress(request, env, path);
    }

    if (path === '/api/calendar.ics' && method === 'GET') return calendar();

    if (path === '/api/reviews') {
      if (method === 'GET')  return await listCourse(env, url.searchParams.get('course'));
      if (method === 'POST') return await createReview(env, await readBody(request));
      return fail(405, 'method not allowed');
    }

    const m = path.match(/^\/api\/reviews\/([0-9a-f-]{36})$/i);
    if (m) {
      if (method === 'PATCH')  return await updateReview(env, m[1], await readBody(request));
      if (method === 'DELETE') return await deleteReview(env, m[1], await readBody(request));
      return fail(405, 'method not allowed');
    }

    return fail(404, 'not found');
  } catch (err) {
    console.error(err);
    return fail(500, 'internal error');
  }
}

export default {
  async fetch(request, env) {
    const allowed  = request.headers.get('Origin') === ALLOWED_ORIGIN;
    const response = request.method === 'OPTIONS'
      ? new Response(null, { status: 204 })
      : await route(request, env);
    response.headers.append('Vary', 'Origin');
    if (allowed) {
      response.headers.set('Access-Control-Allow-Origin', ALLOWED_ORIGIN);
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      response.headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      response.headers.set('Access-Control-Max-Age', '86400');
    }
    return response;
  },
};
