const TAU = Math.PI * 2;
export const FIELD = { width: 520, height: 300 };

/** A cross-section of a twisting ribbon. Its spine and its fold travel at different speeds. */
function section(u: number, time: number, tilt: number) {
  const crest = TAU * u * 0.95 - time * 0.46 - 0.25;
  const fold = TAU * u * 0.91 - 0.62 + 0.72 * Math.sin(time * 0.38 - u * 1.7) + tilt * 0.38;
  const width = 34 + 43 * Math.sin(Math.PI * u);
  return {
    x: 44 + 432 * u, y: 152 + (0.5 - u) * 87 + 48 * Math.sin(crest) + 9 * Math.sin(2 * crest + 1),
    dx: width * (0.24 + 0.53 * Math.sin(fold)), dy: width * Math.cos(fold), bow: 17 * Math.sin(crest - 0.7),
  };
}

export function drawRibbon(ctx: CanvasRenderingContext2D, ink: CanvasGradient, width: number, time: number, tilt: number) {
  const compact = width < 220;
  const rows = compact ? 8 : 24, steps = compact ? 30 : 64;
  const weight = Math.max(1, Math.min(2.4, 240 / width));
  const sections = Array.from({ length: steps + 1 }, (_, i) => section(i / steps, time, tilt));

  function trace(v: number, reverse = false) {
    for (let i = 0; i <= steps; i++) {
      const s = sections[reverse ? steps - i : i];
      const x = s.x + v * s.dx, y = s.y + v * s.dy + (1 - v * v) * s.bow;
      if (i === 0 && !reverse) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
  }

  ctx.clearRect(0, 0, FIELD.width, FIELD.height);
  ctx.fillStyle = ctx.strokeStyle = ink;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.beginPath();
  trace(-1);
  trace(1, true);
  ctx.closePath();
  ctx.globalAlpha = 0.08;
  ctx.fill();

  // Long, unbroken threads give the point field a readable silhouette even at phone sizes.
  for (let i = 0; i <= rows; i++) {
    const solid = i % (rows / 4) === 0;
    ctx.beginPath();
    trace(2 * i / rows - 1);
    ctx.setLineDash(solid ? [] : [0.1, compact ? 12 : 6.4]);
    ctx.lineDashOffset = i * 1.4 - time * 4;
    ctx.lineWidth = weight * (solid ? 1.45 : 1.5 + 0.8 * i / rows);
    ctx.globalAlpha = solid ? 0.86 : 0.54 + 0.34 * i / rows;
    ctx.stroke();
  }

  ctx.setLineDash([]);
  for (const [lane, start, speed] of [[-0.5, 0.22, 0.105], [0.5, 0.70, 0.082]]) {
    const u = (start + time * speed) % 1;
    const s = section(u, time, tilt);
    const x = s.x + lane * s.dx, y = s.y + lane * s.dy + (1 - lane * lane) * s.bow;
    const fade = Math.min(1, u * 18, (1 - u) * 18);
    for (const [radius, alpha] of [[7, 0.15], [3, 1]]) {
      ctx.beginPath();
      ctx.arc(x, y, radius * weight, 0, TAU);
      ctx.globalAlpha = alpha * fade;
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}
