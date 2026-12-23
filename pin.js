// PIN 規則（前端、worker.js、migration/reset-pin.mjs 共用）
const COMMON = new Set(['112233', '123321', '520520', '147258', '159753', '789456', '456789', '101010']);

export const isValidPin = pin => /^\d{6}$/.test(pin);

// 太好猜：連號、重複（111111、121212、123123）、常見組合
export function isWeakPin(pin) {
  return '01234567890'.includes(pin) || '09876543210'.includes(pin) ||
    /^(\d{1,3})\1+$/.test(pin) || COMMON.has(pin);
}
