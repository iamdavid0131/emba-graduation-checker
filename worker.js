// ── 課程評價與學號存檔 API（Cloudflare D1）──────────────────────────────
// 只處理 /api/*，其餘靜態檔由 assets 直接回應（見 wrangler.jsonc）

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
const TRACKS         = ['企管', '財金', '會管', '行銷', '科健'];
const PROGRESS_LISTS = ['required', 'core', 'specialty', 'common', 'remedial'];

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
  out.certSubmitted = d?.certSubmitted === true;
  return out;
}

function credentials(body) {
  const id  = text(body.student_id, 20).toUpperCase();
  const pin = typeof body.pin === 'string' ? body.pin : '';
  return /^[A-Z0-9]{6,12}$/.test(id) && /^\d{6}$/.test(pin) ? { id, pin } : null;
}

async function openSession(env, id) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  await env.DB
    .prepare('INSERT INTO progress_sessions (token_hash, student_id, created_at) VALUES (?, ?, ?)')
    .bind(await sha256(token), id, new Date().toISOString())
    .run();
  return token;
}

async function createProgress(env, body) {
  const cred = credentials(body);
  if (!cred) return fail(400, 'invalid student_id or pin');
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

async function loginProgress(env, body) {
  const cred = credentials(body);
  if (!cred) return fail(400, 'invalid student_id or pin');
  const row = await env.DB
    .prepare('SELECT pin_hash, salt, data FROM progress WHERE student_id = ?').bind(cred.id).first();
  if (!row) return fail(404, 'not found');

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

  await env.DB
    .prepare('UPDATE progress SET fails = 0, locked_until = 0 WHERE student_id = ?').bind(cred.id).run();
  return json({ token: await openSession(env, cred.id), data: JSON.parse(row.data) });
}

async function handleProgress(request, env, path) {
  const { method } = request;
  if (path === '/api/progress/create' && method === 'POST') return createProgress(env, await readBody(request));
  if (path === '/api/progress/login'  && method === 'POST') return loginProgress(env, await readBody(request));

  const token = (request.headers.get('Authorization') || '').replace(/^Bearer /, '');
  if (!token) return fail(401, 'unauthorized');
  const tokenHash = await sha256(token);
  const session = await env.DB
    .prepare('SELECT student_id FROM progress_sessions WHERE token_hash = ?').bind(tokenHash).first();
  if (!session) return fail(401, 'unauthorized');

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { method } = request;
    const path = url.pathname.replace(/\/+$/, '');

    try {
      if (path === '/api/reviews/stats' && method === 'GET') return await listStats(env);

      if (path === '/api/progress' || path.startsWith('/api/progress/')) {
        return await handleProgress(request, env, path);
      }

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
  },
};
