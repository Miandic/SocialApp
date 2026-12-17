// Choose line breaks that keep rows near the target height.
export function computeGalleryLayout(items, totalWidth) {
  const GAP = 3;
  const TARGET = 170;
  const MIN_H = 60;
  const MAX_H = 280;
  const MAX_ROW = 4;
  const n = items.length;

  const ars = items.map((it) => (it.w > 0 && it.h > 0 ? it.w / it.h : 1));

  const INF = 1e18;
  const dp = new Float64Array(n + 1).fill(INF);
  const from = new Int32Array(n + 1);
  dp[0] = 0;

  for (let i = 0; i < n; i++) {
    if (dp[i] >= INF) continue;
    let sumAr = 0;
    for (let k = 1; k <= MAX_ROW && i + k <= n; k++) {
      sumAr += ars[i + k - 1];
      const avail = totalWidth - (k - 1) * GAP;
      const idealH = avail / sumAr;
      if (idealH < MIN_H) break; // too many items → too short
      const h = Math.min(MAX_H, idealH);
      const cost = dp[i] + (h !== idealH ? 1e6 : 0) + Math.abs(h - TARGET);
      if (cost < dp[i + k]) {
        dp[i + k] = cost;
        from[i + k] = i;
      }
    }
  }

  // Reconstruct row boundaries
  const breaks = [];
  for (let j = n; j > 0; j = from[j]) breaks.unshift(from[j]);
  breaks.push(n);

  return breaks.slice(0, -1).map((start, ri) => {
    const end = breaks[ri + 1];
    const slice = items.slice(start, end);
    const arSlice = ars.slice(start, end);
    const sumAr = arSlice.reduce((s, a) => s + a, 0);
    const avail = totalWidth - (slice.length - 1) * GAP;
    const h = Math.min(MAX_H, Math.max(MIN_H, avail / sumAr));
    return { height: Math.round(h), items: slice, ars: arSlice };
  });
}
