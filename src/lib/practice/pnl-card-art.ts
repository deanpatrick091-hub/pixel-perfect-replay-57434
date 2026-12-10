import { pnlCardCopy, type PnlCardData } from "./pnl-card";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 800;
export const CARD_THEMES = {
  ember: { name: "Ember", swatch: "linear-gradient(140deg,#140c0a,#a44825)", ink: "#ed7440", pale: "#ffc18b", floor: "#120e0e" },
  midnight: { name: "Midnight", swatch: "linear-gradient(140deg,#0c1020,#555fd6)", ink: "#8792ff", pale: "#d1ceff", floor: "#0b0e1c" },
  blackout: { name: "Blackout", swatch: "linear-gradient(140deg,#08090a,#4d5358)", ink: "#9aa8b4", pale: "#e3e8ed", floor: "#0d1013" },
} as const;
export type PnlTheme = keyof typeof CARD_THEMES;

export function readPnlTheme(): PnlTheme {
  try {
    const key = localStorage.getItem("bondfire-pnl-background");
    if (key === "blackout" || key === "midnight" || key === "ember") return key;
  } catch { /* optional preference */ }
  return "ember";
}

function path(ctx: CanvasRenderingContext2D, points: readonly (readonly [number, number])[]) {
  ctx.beginPath();
  points.forEach(([x, y], i) => i ? ctx.lineTo(x, y) : ctx.moveTo(x, y));
}

function text(ctx: CanvasRenderingContext2D, content: string, x: number, y: number, width: number, px: number,
  weight = 600, color = "#f5f6f8", align: CanvasTextAlign = "left") {
  while (px > 18) {
    ctx.font = `${weight} ${px}px system-ui, -apple-system, sans-serif`;
    if (ctx.measureText(content).width <= width) break;
    px -= 2;
  }
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(content, x, y, width);
}

function artwork(ctx: CanvasRenderingContext2D, theme: PnlTheme) {
  const c = CARD_THEMES[theme];
  const glow = ctx.createRadialGradient(964, 384, 0, 964, 384, 620);
  glow.addColorStop(0, c.ink + "38");
  glow.addColorStop(0.55, c.ink + "0b");
  glow.addColorStop(1, c.ink + "00");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // Original Bondfire artwork: ascending spark inside a wire-frame chamber.
  ctx.save();
  ctx.translate(950, 394);
  ctx.rotate(-0.23);
  const rim = ctx.createLinearGradient(-180, 170, 170, -160);
  rim.addColorStop(0, c.ink + "13");
  rim.addColorStop(0.54, c.ink + "94");
  rim.addColorStop(1, c.pale + "e8");
  const chamber = [[0, -187], [155, -98], [155, 91], [0, 187], [-155, 95], [-155, -91]] as const;
  for (let i = 0; i < 7; i++) {
    ctx.save();
    ctx.translate(-15 * i, 11 * i);
    ctx.scale(1 + i * 0.115, 1 + i * 0.115);
    ctx.globalAlpha = 1 - i * 0.128;
    ctx.strokeStyle = rim;
    ctx.lineWidth = i === 0 ? 2.2 : 1.2;
    path(ctx, chamber);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  }

  const flame = ctx.createLinearGradient(-70, 104, 50, -125);
  flame.addColorStop(0, c.ink + "32");
  flame.addColorStop(0.54, c.ink);
  flame.addColorStop(1, c.pale);
  ctx.fillStyle = flame;
  ctx.shadowColor = c.ink;
  ctx.shadowBlur = 34;
  path(ctx, [[4,-132],[71,-29],[32,-36],[87,50],[31,102],[-34,102],[-90,46],[-53,-31],[-37,4],[4,-132]]);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = c.floor;
  path(ctx, [[1,-16],[37,39],[22,73],[-22,73],[-38,44],[1,-16]]);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  ctx.fillStyle = c.pale;
  for (const [x,y,r] of [[739,226,2],[1070,195,2],[1072,566,2.5],[810,604,2],[1140,284,3],[1122,484,1.5],[813,210,1.5],[727,559,2]] as const) {
    ctx.beginPath(); ctx.arc(x,y,r,0,2*Math.PI); ctx.fill();
  }
}

export function drawPnlCard(canvas: HTMLCanvasElement, data: PnlCardData, theme: PnlTheme, photo: HTMLImageElement | null, showDetails: boolean) {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("Image preview unavailable");
  const { floor, pale } = CARD_THEMES[theme];
  const copy = pnlCardCopy(data);
  ctx.fillStyle = floor;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  if (photo) {
    const ratio = Math.max(CARD_WIDTH / photo.naturalWidth, CARD_HEIGHT / photo.naturalHeight);
    const w = photo.naturalWidth * ratio, h = photo.naturalHeight * ratio;
    ctx.drawImage(photo, (CARD_WIDTH - w) / 2, (CARD_HEIGHT - h) / 2, w, h);
    const shield = ctx.createLinearGradient(0, 0, CARD_WIDTH, 0);
    shield.addColorStop(0, "#080a10f7");
    shield.addColorStop(0.53, "#080a10e0");
    shield.addColorStop(1, "#080a105c");
    ctx.fillStyle = shield;
    ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  } else {
    artwork(ctx, theme);
  }
  const veil = ctx.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  veil.addColorStop(0, "#08090e8c");
  veil.addColorStop(0.28, "#08090e08");
  veil.addColorStop(0.72, "#08090e08");
  veil.addColorStop(1, "#08090ee5");
  ctx.fillStyle = veil;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  ctx.lineWidth = 2;
  ctx.strokeStyle = "#ffffff2b";
  ctx.strokeRect(24, 24, CARD_WIDTH - 48, CARD_HEIGHT - 48);
  ctx.fillStyle = "#e6f880";
  ctx.beginPath();
  ctx.roundRect(66, 64, 46, 46, 11);
  ctx.fill();
  text(ctx, "B", 89, 97, 33, 30, 900, "#141a0b", "center");
  text(ctx, "BONDFIRE", 126, 98, 315, 31, 800);
  text(ctx, "PRACTICE MODE", 1133, 94, 330, 24, 700, "#ffffff", "right");

  text(ctx, copy.label.toUpperCase(), 66, 204, 570, 28, 750, pale);
  text(ctx, copy.title, 66, 265, 970, 62, 720);
  const positive = "#b1f97e", negative = "#ff8888", amount = copy.sign > 0 ? positive : copy.sign < 0 ? negative : "#eef2f6";
  text(ctx, copy.pnl, 62, 424, 745, 132, 850, amount);
  text(ctx, copy.percent, 67, 492, 610, 47, 740, amount);

  if (showDetails) {
    ctx.strokeStyle = "#ffffff35";
    path(ctx, [[67,537],[615,537]]);
    ctx.stroke();
    const labels = [[copy.basisLabel, copy.basis], [copy.valueLabel, copy.value]] as const;
    labels.forEach(([label, value], i) => {
      text(ctx, label, 67, 591 + i * 52, 250, 30, 550, "#e0e5eb");
      text(ctx, value, 616, 591 + i * 52, 290, 33, 730, "#ffffff", "right");
    });
  }
  ctx.fillStyle = "#e6f880";
  ctx.fillRect(67, 710, 34, 3);
  text(ctx, copy.note, 67, 742, 735, 25, 750, "#e9edf1");
  if (data.estimated) text(ctx, "VIRTUAL USD", 1133, 742, 255, 25, 650, "#e9edf1", "right");
}

export async function isPnlPhoto(file: File): Promise<boolean> {
  if (file.size > 8 * 1024 * 1024 || file.size < 12) return false;
  const [a,b,c,d,e,f,g,h,i,j,k,l] = new Uint8Array(await file.slice(0,12).arrayBuffer());
  return (a === 0xff && b === 0xd8 && c === 0xff)
    || (a === 0x89 && b === 0x50 && c === 0x4e && d === 0x47 && e === 13 && f === 10 && g === 26 && h === 10)
    || (a === 0x52 && b === 0x49 && c === 0x46 && d === 0x46 && i === 0x57 && j === 0x45 && k === 0x42 && l === 0x50);
}
