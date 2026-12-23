// ── 顏色常數 ──────────────────────────────────────────────────
const C = {
  indigo: "#6366f1",
  green:  "#047857",
  amber:  "#92400e",
  amberL: "#fffbeb",
  greenL: "#d1fae5",
  text:   "#1e293b",
  muted:  "#64748b",
  border: "#e2e8f0",
  white:  "#ffffff",
};

// ── 工具 ──────────────────────────────────────────────────────
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

function drawProgressBar(ctx, x, y, w, h, pct, color) {
  roundRect(ctx, x, y, w, h, h / 2);
  ctx.fillStyle = C.border;
  ctx.fill();
  if (pct > 0) {
    const fw = Math.max(h, w * pct / 100);
    roundRect(ctx, x, y, fw, h, h / 2);
    ctx.fillStyle = color;
    ctx.fill();
  }
}

// 文字超過寬度時逐字換行，回傳各行
function wrap(ctx, text, maxWidth) {
  const lines = [""];
  for (const ch of text) {
    if (ctx.measureText(lines.at(-1) + ch).width > maxWidth) lines.push("");
    lines[lines.length - 1] += ch;
  }
  return lines;
}

// ── 主繪圖函式（內容與頁面上的「畢業進度」卡片一致）──────────
export function exportInfographic(state, analyze) {
  const r = analyze();
  const W = 820, PAD = 48, BW = W - PAD * 2;
  const font = (weight, size) => `${weight} ${size}px 'Noto Sans TC', sans-serif`;

  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  ctx.font = font("bold", 22);
  const headline = wrap(ctx, r.headline, BW - 40);
  const boxH = headline.length * 32 + 28;
  const H = 610 + boxH;
  canvas.width  = W * 2;   // retina
  canvas.height = H * 2;
  ctx.scale(2, 2);

  const text = (str, x, y, f, color, align = "left") => {
    ctx.font = f; ctx.fillStyle = color; ctx.textAlign = align;
    ctx.fillText(str, x, y);
    const w = ctx.measureText(str).width;
    ctx.textAlign = "left";
    return w;
  };

  ctx.fillStyle = C.white;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = C.indigo;
  ctx.fillRect(0, 0, W, 72);
  text("🎓  EMBA 畢業進度", PAD, 45, font("bold", 22), C.white);
  const dateStr = new Date().toLocaleDateString("zh-TW", { year: "numeric", month: "long", day: "numeric" });
  text(`${state.track ? `${state.track}組` : "（未選組別）"}　${dateStr}`, W - PAD, 45, font(500, 14), C.white, "right");

  let Y = 140;
  const w = text(`${r.totalDone}`, PAD, Y, font("bold", 48), C.text);
  text(`/ ${r.totalNeed} 學分`, PAD + w + 12, Y, font(500, 20), C.muted);
  Y += 24;
  drawProgressBar(ctx, PAD, Y, BW, 16, r.pct, r.creditsComplete ? C.green : C.indigo);
  Y += 40;

  roundRect(ctx, PAD, Y, BW, boxH, 12);
  ctx.fillStyle = r.creditsComplete ? C.greenL : C.amberL;
  ctx.fill();
  headline.forEach((line, i) =>
    text(line, PAD + 20, Y + 38 + i * 32, font("bold", 22), r.creditsComplete ? C.green : C.amber));
  Y += boxH + 44;

  r.rows.forEach(x => {
    const f = font(x.gap ? "bold" : 500, 19), color = x.gap ? C.amber : C.text;
    text(x.gap ? "○" : "✓", PAD, Y, font("bold", 19), x.gap ? C.amber : C.green);
    text(x.label, PAD + 34, Y, f, color);
    text(`${x.done} / ${x.need} ${x.unit}`, W - PAD, Y, f, color, "right");
    ctx.fillStyle = C.border;
    ctx.fillRect(PAD, Y + 18, BW, 1);
    Y += 50;
  });

  Y += 12;
  text("口試前", PAD, Y, font("bold", 16), C.muted);
  Y += 34;
  let x = PAD;
  r.oral.forEach(o => {
    x += text(`${o.done ? "✓" : "○"} ${o.label}`, x, Y, font(500, 18), o.done ? C.green : C.text) + 36;
  });

  text("依據畢業條件自我勾稽表及 114 學年度聯招群畢業條件明細表，僅供個人參考", W / 2, H - 50, font(500, 12), C.muted, "center");
  text("網頁製作：114 財金 陳家祥", W / 2, H - 26, font(600, 13), C.text, "center");

  // ── 開新分頁顯示圖片（手機長按即可儲存）────────────────────
  const dataUrl = canvas.toDataURL("image/png");
  const win = window.open("", "_blank");
  if (win) {
    win.document.write(`<!DOCTYPE html>
<html><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EMBA畢業勾稽</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { background:#1e293b; display:flex; flex-direction:column; align-items:center; min-height:100vh; padding:16px; }
  p { color:#94a3b8; font-size:14px; margin-bottom:12px; font-family:sans-serif; text-align:center; }
  img { max-width:100%; border-radius:12px; box-shadow:0 8px 32px rgba(0,0,0,.4); }
</style>
</head><body>
<p>📱 長按圖片即可儲存到相簿</p>
<img src="${dataUrl}" alt="EMBA畢業勾稽">
</body></html>`);
    win.document.close();
  }
}
