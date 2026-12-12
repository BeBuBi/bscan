// Pure geometry helpers: mapping between source (video/image pixels) and display coordinates,
// and hit-testing taps against detected code polygons.

/**
 * Transform for drawing a srcW×srcH image into dstW×dstH using CSS object-fit semantics.
 * @param {'cover'|'contain'} mode
 */
export function fitTransform(srcW, srcH, dstW, dstH, mode = 'cover') {
  if (!srcW || !srcH) return { scale: 1, dx: 0, dy: 0 };
  const sx = dstW / srcW;
  const sy = dstH / srcH;
  const scale = mode === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy);
  return { scale, dx: (dstW - srcW * scale) / 2, dy: (dstH - srcH * scale) / 2 };
}

export const toDisplay = (p, t) => ({ x: p.x * t.scale + t.dx, y: p.y * t.scale + t.dy });
export const toSource = (p, t) => ({ x: (p.x - t.dx) / t.scale, y: (p.y - t.dy) / t.scale });

/** Ray-casting point-in-polygon. */
export function pointInPolygon(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i];
    const b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function boundsOf(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

export function centroid(points) {
  const n = points.length || 1;
  return { x: points.reduce((s, p) => s + p.x, 0) / n, y: points.reduce((s, p) => s + p.y, 0) / n };
}

/**
 * Which detection (index) is under the point? Exact polygon hits win; otherwise the closest
 * detection whose padded bounds contain the point (1D codes can be very thin). -1 if none.
 * @param {{x:number,y:number}} pt in source coordinates
 * @param {Array<{points: Array<{x,y}>}>} detections
 * @param {number} pad tolerance in source pixels
 */
export function hitTest(pt, detections, pad = 0) {
  let best = -1;
  let bestDist = Infinity;
  detections.forEach((d, i) => {
    if (pointInPolygon(pt, d.points)) {
      const c = centroid(d.points);
      const dist = Math.hypot(c.x - pt.x, c.y - pt.y) - 1e6; // exact hits always beat padded hits
      if (dist < bestDist) { bestDist = dist; best = i; }
      return;
    }
    const b = boundsOf(d.points);
    if (pt.x >= b.x - pad && pt.x <= b.x + b.width + pad && pt.y >= b.y - pad && pt.y <= b.y + b.height + pad) {
      const c = centroid(d.points);
      const dist = Math.hypot(c.x - pt.x, c.y - pt.y);
      if (dist < bestDist) { bestDist = dist; best = i; }
    }
  });
  return best;
}
