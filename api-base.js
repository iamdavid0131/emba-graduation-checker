// GitHub Pages 只有靜態檔，API 一律連到 Cloudflare Worker；其他網址用同源 API
export const API_BASE = location.hostname === 'iamdavid0131.github.io'
  ? 'https://emba-graduation-checker.tea-shop-frontend.workers.dev'
  : '';
