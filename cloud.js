// ── 學號雲端存檔（Cloudflare Worker + D1，見 worker.js）──
// 裝置只記住學號與登入 token，不儲存 PIN
import { API_BASE } from './api-base.js?v=23';
import { isValidPin, isWeakPin } from './pin.js?v=23';

const API         = `${API_BASE}/api/progress`;
const ACCOUNT_KEY = 'emba_account';
const DIRTY_KEY   = 'emba_progress_dirty';   // 有尚未上傳的變更

let _hooks   = null;   // { getData, applyData, hasProgress, clearData, onSignedIn }
let _account = null;   // { id, token }
let _version = 0;      // 每次本機變更 +1，避免上傳途中的新變更被當成已同步
let _timer   = null;
let _pending = null;   // 等待確認建立的 { id, pin }

const $ = id => document.getElementById(id);

function readAccount() {
  try {
    const a = JSON.parse(localStorage.getItem(ACCOUNT_KEY));
    return a?.id && a?.token ? a : null;
  } catch { return null; }
}

function setAccount(account) {
  _account = account;
  if (account) localStorage.setItem(ACCOUNT_KEY, JSON.stringify(account));
  else {
    localStorage.removeItem(ACCOUNT_KEY);
    localStorage.removeItem(DIRTY_KEY);
  }
  renderAccount();
}

async function call(path, method, body, token, keepalive = false) {
  try {
    const res = await fetch(API + path, {
      method, keepalive,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { status: 0, data: {} };
  }
}

// ── 畫面 ──────────────────────────────────────────────────────
function message(text, isError = false) {
  const el = $('acct-msg');
  el.textContent = text;
  el.classList.toggle('acct-msg-err', isError);
  renderStatus(isError);
}

// 頁首的同步狀態
function renderStatus(isError = false) {
  const btn = $('btn-sync');
  btn.textContent = !_account ? '雲端存檔'
    : isError ? '未同步' : localStorage.getItem(DIRTY_KEY) ? '儲存中…' : '已同步';
  btn.dataset.state = !_account ? 'off' : isError ? 'error' : 'on';
}

function setBusy(busy) {
  document.querySelectorAll('#acct-card button').forEach(b => { b.disabled = busy; });
}

function renderAccount() {
  $('acct-form').hidden = !!_account;
  $('acct-info').hidden = !_account;
  $('acct-id-text').textContent = _account?.id ?? '';
  renderStatus();
  hideCreate();
}

function hideCreate() {
  _pending = null;
  $('acct-create').hidden = true;
}

function expired() {
  setAccount(null);
  message('登入已失效，請重新輸入學號與 PIN。', true);
}

// ── 同步 ──────────────────────────────────────────────────────
export function isSignedIn() { return !!_account; }

// 本機進度有變更時呼叫
export function queueSync() {
  if (!_account) return;
  _version++;
  localStorage.setItem(DIRTY_KEY, '1');
  message('儲存中…');
  clearTimeout(_timer);
  _timer = setTimeout(pushNow, 800);
}

async function pushNow(keepalive = false) {
  clearTimeout(_timer);
  if (!_account) return true;
  const account = _account, version = _version;
  const { status } = await call('', 'PUT', { data: _hooks.getData() }, account.token, keepalive === true);
  if (_account !== account) return false;
  if (status === 401) { expired(); return false; }
  if (status !== 200) {
    message('目前無法同步，進度已先存在這台裝置。', true);
    return false;
  }
  if (version === _version) {
    localStorage.removeItem(DIRTY_KEY);
    message('已同步到雲端');
  }
  return true;
}

async function pullLatest() {
  const account = _account, version = _version;
  message('同步中…');
  const { status, data } = await call('', 'GET', null, account.token);
  if (_account !== account || version !== _version) return;  // 期間已有新操作
  if (status === 401) return expired();
  if (status !== 200) return message('目前無法同步，顯示的是這台裝置上的進度。', true);
  _hooks.applyData(data.data);
  message('已同步到雲端');
}

// ── 登入／建立／登出 ──────────────────────────────────────────
async function signIn(id, pin, create) {
  setBusy(true);
  message(create ? '建立中…' : '載入中…');
  const { status, data } = await call(create ? '/create' : '/login', 'POST',
    create ? { student_id: id, pin, data: _hooks.getData() } : { student_id: id, pin });
  setBusy(false);

  if (status === 404) {
    if (isWeakPin(pin)) return message('這個學號還沒有存檔。建立時請換一組不容易猜到的 PIN，不要用連號或重複數字。', true);
    _pending = { id, pin };
    $('acct-create-id').textContent = id;
    $('acct-create').hidden = false;
    return message('');
  }
  if (status === 401) return message('PIN 不正確，請再試一次。', true);
  if (status === 409) { hideCreate(); return message('這個學號已經有存檔，請輸入原本的 PIN。', true); }
  if (status === 429) return message('嘗試次數過多，請稍後再試（最久 1 小時）。', true);
  if (status !== 200 && status !== 201) return message('連線失敗，請稍後再試。', true);

  const same = JSON.stringify(data.data) === JSON.stringify(_hooks.getData());
  if (!same && _hooks.hasProgress() &&
      !confirm('載入雲端存檔會取代這台裝置目前的勾選，要繼續嗎？')) {
    call('/session', 'DELETE', null, data.token);
    hideCreate();
    return message('已取消載入，這台裝置的勾選沒有變動。');
  }
  $('acct-pin').value = '';
  localStorage.removeItem(DIRTY_KEY);
  _hooks.applyData(data.data);
  setAccount({ id, token: data.token });
  message(status === 201 ? '存檔已建立，之後的勾選會自動同步。' : '已載入雲端進度');
  _hooks.onSignedIn();
}

async function signOut() {
  if (!confirm('登出後會清除這台裝置上的勾選，雲端存檔會保留。要登出嗎？')) return;
  setBusy(true);
  const synced = !localStorage.getItem(DIRTY_KEY) || await pushNow();
  setBusy(false);
  if (!_account) return;
  if (!synced) return message('還有變更沒有同步，請確認網路後再登出。', true);
  call('/session', 'DELETE', null, _account.token);
  setAccount(null);
  _hooks.clearData();
  message('已登出');
}

// ── 初始化 ────────────────────────────────────────────────────
export function initCloud(hooks) {
  _hooks   = hooks;
  _account = readAccount();
  renderAccount();

  $('acct-form').addEventListener('submit', e => {
    e.preventDefault();
    hideCreate();
    const id  = $('acct-id').value.trim().toUpperCase();
    const pin = $('acct-pin').value.trim();
    if (!/^[A-Z0-9]{6,12}$/.test(id)) return message('請輸入正確的學號（6–12 碼英數字）。', true);
    if (!isValidPin(pin))              return message('PIN 必須是 6 位數字。', true);
    signIn(id, pin, false);
  });
  $('acct-form').addEventListener('input', hideCreate);
  $('acct-create-btn').addEventListener('click', () => {
    if (_pending) signIn(_pending.id, _pending.pin, true);
  });
  $('acct-logout').addEventListener('click', signOut);

  // 離開頁面前把還沒上傳的變更送出；恢復連線時補傳
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && localStorage.getItem(DIRTY_KEY)) pushNow(true);
  });
  window.addEventListener('online', () => {
    if (localStorage.getItem(DIRTY_KEY)) pushNow();
  });

  if (_account) localStorage.getItem(DIRTY_KEY) ? pushNow() : pullLatest();
}
