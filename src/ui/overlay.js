import { fitTransform, toDisplay, boundsOf } from '../core/geometry.js';
import { formatLabel } from '../core/formats.js';

export const COLORS = {
  new: '#22c55e', // just logged
  logged: '#38bdf8', // seen, inside cooldown / already in session
  preview: '#facc15', // freeze mode: detected but not logged
  selected: '#22c55e',
  unselected: '#f8fafc',
};

/** Canvas renderer for AR boxes. Knows nothing about scanning, only geometry + styling. */
export class OverlayRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
  }

  /** Match backing store to CSS size × devicePixelRatio. Returns CSS size. */
  resize() {
    const { width, height } = this.canvas.getBoundingClientRect();
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 3);
    const w = Math.round(width * dpr), h = Math.round(height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.dpr = dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { width, height };
  }

  clear() {
    const { width, height } = this.resize();
    this.ctx.clearRect(0, 0, width, height);
  }

  /**
   * @param {Array<{det, color: string, alpha?: number, fill?: boolean, badge?: string}>} items
   * @param {number} srcW source width  @param {number} srcH source height
   * @param {'cover'|'contain'} fit
   * @param {{background?: CanvasImageSource, insets?: {top?: number, bottom?: number}}} [opts]
   *   background: drawn first (frozen frame / photo); insets: keep labels clear of HUD bars
   */
  draw(items, srcW, srcH, fit = 'cover', { background = null, insets = {} } = {}) {
    const { width, height } = this.resize();
    const ctx = this.ctx;
    ctx.clearRect(0, 0, width, height);
    const t = fitTransform(srcW, srcH, width, height, fit);
    if (background) {
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(background, t.dx, t.dy, srcW * t.scale, srcH * t.scale);
    }
    const shapes = items.map((it) => ({ ...it, pts: it.det.points.map((p) => toDisplay(p, t)) }));
    for (const s of shapes) this.#drawShape(s);
    const placed = [];
    const area = { top: (insets.top ?? 0) + 4, bottom: height - (insets.bottom ?? 0) - 4, width };
    // Place labels top-to-bottom so the greedy collision pass is stable between frames.
    for (const s of [...shapes].sort((a, b) => boundsOf(a.pts).y - boundsOf(b.pts).y)) this.#drawLabel(s, area, placed);
    return t;
  }

  #drawShape({ pts, color, alpha = 1, fill = false }) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = 4;
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
    if (fill) {
      ctx.fillStyle = color + '55';
      ctx.fill();
    }
    ctx.stroke();
    ctx.restore();
  }

  #drawLabel({ det, pts, color, alpha = 1, badge }, area, placed) {
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.font = '600 12px system-ui, -apple-system, sans-serif';
    const b = boundsOf(pts);
    // Label width follows the code's width (min 150px) so neighbours rarely collide.
    const maxW = Math.min(area.width - 8, Math.max(150, b.width + 40));
    const head = `${badge ? badge + ' ' : ''}${formatLabel(det.format)} · `;
    const text = fitText(ctx, head, det.value.replace(/\s+/g, ' '), maxW - 14);
    const ph = 20, pw = ctx.measureText(text).width + 14;
    const x = Math.min(Math.max(4, b.x + b.width / 2 - pw / 2), area.width - pw - 4);
    // Candidates: above the code, below it, then stepping further down until free.
    const candidates = [b.y - ph - 4, b.y + b.height + 4];
    for (let k = 1; k <= 6; k++) candidates.push(b.y + b.height + 4 + k * (ph + 2));
    const clampY = (y) => Math.min(Math.max(area.top, y), area.bottom - ph);
    const collides = (y) => placed.some((r) => x < r.x + r.w + 2 && x + pw + 2 > r.x && y < r.y + r.h + 2 && y + ph + 2 > r.y);
    let y = clampY(candidates[0]);
    for (const c of candidates) {
      if (!collides(clampY(c))) { y = clampY(c); break; }
    }
    placed.push({ x, y, w: pw, h: ph });
    ctx.fillStyle = 'rgba(15,23,42,.88)';
    roundRect(ctx, x, y, pw, ph, 6);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.fillRect(x, y + 4, 3, ph - 8);
    ctx.fillStyle = '#f8fafc';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 9, y + ph / 2 + 1);
    ctx.restore();
  }
}

/** Truncate the value with an ellipsis so head+value fits in maxW pixels. */
function fitText(ctx, head, value, maxW) {
  if (ctx.measureText(head + value).width <= maxW) return head + value;
  let lo = 0, hi = value.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(head + value.slice(0, mid) + '…').width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return head + value.slice(0, lo) + '…';
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
