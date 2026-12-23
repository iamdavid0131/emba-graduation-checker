// ── 顏色常數 ──────────────────────────────────────────────────
const C = {
  indigo: "#4338ca", indigoD: "#312e81", indigoL: "#eef0ff", onIndigo: "#d9dcff",
  green:  "#047857",
  amber:  "#9a3412", amberL: "#fff4e5",
  text:   "#1b1f3b", muted: "#5b6178",
  ground: "#f1f2f9", white: "#ffffff",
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

// 文字超過寬度時逐字換行，回傳各行
function wrap(ctx, text, maxWidth) {
  const lines = [""];
  for (const ch of text) {
    if (ctx.measureText(lines.at(-1) + ch).width > maxWidth) lines.push("");
    lines[lines.length - 1] += ch;
  }
  return lines;
}

// ── 主繪圖函式：進度與已修課程 ────────────────────────────────
const W = 820, PAD = 40, BW = W - PAD * 2;
const font = (weight, size) => `${weight} ${size}px 'Noto Sans TC', sans-serif`;

// 畫出整張圖並回傳需要的高度；H 未知時先量一次
function draw(ctx, state, r, H) {
  const text = (str, x, y, f, color, align = "left") => {
    ctx.font = f; ctx.fillStyle = color; ctx.textAlign = align;
    ctx.fillText(str, x, y);
    const w = ctx.measureText(str).width;
    ctx.textAlign = "left";
    return w;
  };
  const box = (x, y, w, h, radius, fill, stroke) => {
    roundRect(ctx, x, y, w, h, radius);
    if (fill)   { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke(); }
  };

  ctx.fillStyle = C.ground;
  ctx.fillRect(0, 0, W, H);

  // 頁首：組別、日期、總進度與結論
  ctx.font = font(900, 40);
  const long   = r.title.detail.length > 10;
  const detail = long ? (ctx.font = font(700, 20), wrap(ctx, r.title.detail, BW)) : [r.title.detail];
  const lineH  = long ? 30 : 52;
  const headH  = 248 + detail.length * lineH;
  ctx.fillStyle = C.indigo;
  ctx.fillRect(0, 0, W, headH);
  text(`中興 EMBA 畢業進度${state.track ? `｜${state.track}組` : ""}`, PAD, 54, font(700, 20), C.white);
  text(new Date().toLocaleDateString("zh-TW", { year: "numeric", month: "long", day: "numeric" }),
    W - PAD, 54, font(500, 16), C.onIndigo, "right");
  text(r.title.main, PAD, 122, font(900, 40), C.white);
  detail.forEach((line, k) => text(line, PAD, (long ? 160 : 174) + k * lineH, font(long ? 700 : 900, long ? 20 : 40), C.white));
  let Y = 122 + detail.length * lineH + 62;
  const w = text(`${r.totalDone}`, PAD, Y, font(900, 30), C.white);
  text(`/ ${r.totalNeed} 學分`, PAD + w + 10, Y, font(500, 18), C.onIndigo);
  text(`${r.pct}%`, W - PAD, Y, font(700, 18), C.white, "right");
  box(PAD, Y + 16, BW, 14, 7, C.indigoD);
  if (r.pct > 0) box(PAD, Y + 16, Math.max(14, BW * r.pct / 100), 14, 7, C.white);
  Y = headH + 24;

  // 各條件與已修課程
  const chipH = 38, gap = 10, inner = BW - 48;
  r.rows.forEach(row => {
    ctx.font = font(500, 17);
    const chips = row.courses.flatMap(name => {
      const lines = wrap(ctx, name, inner - 32);           // 過長的課名在標籤內換行
      return [{ lines, w: Math.max(...lines.map(l => ctx.measureText(l).width)) + 32 }];
    });
    if (row.gap) {
      const label = `還差 ${row.gap} ${row.unit}`;
      chips.push({ lines: [label], w: ctx.measureText(label).width + 36, missing: true });
    }
    let x = 0, y = 0, rowH = 0;
    chips.forEach(c => {
      c.h = chipH + (c.lines.length - 1) * 24;
      if (x && x + c.w > inner) { x = 0; y += rowH + gap; rowH = 0; }
      c.x = x; c.y = y;
      x += c.w + gap; rowH = Math.max(rowH, c.h);
    });
    const cardH = 66 + y + rowH + 22;

    box(PAD, Y, BW, cardH, 18, C.white);
    const color = row.gap ? C.amber : C.green;
    text(row.label, PAD + 24, Y + 42, font(700, 21), C.text);
    text(`${row.gap ? "" : "✓ "}${row.done} / ${row.need} ${row.unit}`, W - PAD - 24, Y + 42, font(700, 19), color, "right");
    chips.forEach(c => {
      const cx = PAD + 24 + c.x, cy = Y + 66 + c.y;
      if (c.missing) {
        ctx.setLineDash([6, 4]);
        box(cx, cy, c.w, c.h, 12, C.amberL, C.amber);
        ctx.setLineDash([]);
      } else box(cx, cy, c.w, c.h, 12, C.indigoL);
      c.lines.forEach((l, k) =>
        text(l, cx + (c.missing ? 18 : 16), cy + 25 + k * 24, font(c.missing ? 700 : 500, 17), c.missing ? C.amber : C.text));
    });
    Y += cardH + 14;
  });

  // 口試前
  box(PAD, Y, BW, 72, 18, C.white);
  text("口試前", PAD + 24, Y + 44, font(700, 21), C.text);
  let ox = PAD + 130;
  r.oral.forEach(o => {
    ox += text(`${o.done ? "✓" : "○"} ${o.label}`, ox, Y + 43, font(500, 18), o.done ? C.green : C.muted) + 32;
  });
  Y += 72 + 38;

  text("依據畢業條件自我勾稽表及 114 學年度聯招群畢業條件明細表，僅供個人參考", W / 2, Y, font(500, 13), C.muted, "center");
  text("網頁製作：114 財金 陳家祥", W / 2, Y + 24, font(700, 14), C.text, "center");
  return Y + 52;
}

export async function exportInfographic(state, analyze) {
  // 先開分頁再等字型，否則手機瀏覽器會擋下彈出視窗
  const win = window.open("", "_blank");
  await Promise.all([500, 700, 900].map(weight => document.fonts.load(font(weight, 20), "畢業進度"))).catch(() => {});

  const r = analyze();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  const H = draw(ctx, state, r, 0);
  canvas.width  = W * 2;   // retina
  canvas.height = H * 2;
  ctx.scale(2, 2);
  draw(ctx, state, r, H);

  // ── 開新分頁顯示圖片（手機長按即可儲存）────────────────────
  const dataUrl = canvas.toDataURL("image/png");
  if (win) {
    win.document.write(`<!DOCTYPE html>
<html><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EMBA 畢業進度</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { background:#1e293b; display:flex; flex-direction:column; align-items:center; min-height:100vh; padding:16px; }
  p { color:#94a3b8; font-size:14px; margin-bottom:12px; font-family:sans-serif; text-align:center; }
  img { max-width:100%; border-radius:12px; box-shadow:0 8px 32px rgba(0,0,0,.4); }
</style>
</head><body>
<p>長按圖片即可儲存到相簿</p>
<img src="${dataUrl}" alt="EMBA 畢業進度">
</body></html>`);
    win.document.close();
  }
}
