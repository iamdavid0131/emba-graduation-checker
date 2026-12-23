// 重設某個學號的 PIN（請先確認是本人），進度保留，已登入的裝置會全部登出。
// 用法：node migration/reset-pin.mjs <學號> [新的 6 位數 PIN] [--remote]
//   沒給 PIN 就隨機產生；沒加 --remote 只會改本機測試資料庫。
import { pbkdf2Sync, randomInt, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { isValidPin, isWeakPin } from '../pin.js';

const args   = process.argv.slice(2);
const remote = args.includes('--remote');
const randomPin = () => {
  let p;
  do p = String(randomInt(1e6)).padStart(6, '0'); while (isWeakPin(p));
  return p;
};
const [rawId = '', pin = randomPin()] = args.filter(a => a !== '--remote');
const id = rawId.toUpperCase();
if (!/^[A-Z0-9]{6,12}$/.test(id) || !isValidPin(pin) || isWeakPin(pin)) {
  console.error('用法：node migration/reset-pin.mjs <學號> [新的 6 位數 PIN] [--remote]（PIN 不可為連號或重複數字）');
  process.exit(1);
}

const salt = randomUUID();
const hash = pbkdf2Sync(pin, salt, 10000, 32, 'sha256').toString('hex');  // 與 worker.js 一致
const sql =
  `UPDATE progress SET pin_hash='${hash}', salt='${salt}', fails=0, locked_until=0 WHERE student_id='${id}' RETURNING student_id; ` +
  `DELETE FROM progress_sessions WHERE student_id='${id}';`;
const out = execFileSync('npx', ['wrangler', 'd1', 'execute', 'emba-reviews',
  remote ? '--remote' : '--local', '--json', '--command', sql], { encoding: 'utf8' });
const found = JSON.parse(out)[0]?.results?.length > 0;
console.log(found ? `已重設 ${id}，新 PIN：${pin}` : `找不到學號 ${id} 的存檔`);
process.exit(found ? 0 : 1);
