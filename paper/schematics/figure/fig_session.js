// Hero: none, P2P session workload distribution + measured 5-device runtime plot (300/300 ChEMBL+ZINC)
// Figure 4: Live 5-device heterogeneous WebRTC browser screening (300 ChEMBL/ZINC molecules on PDB 3PTB).
import * as CS from '/engine/cs.js';

export const figure = { width: 183, height: 92, name: 'fig_sessionmerged', format: 'journal' };

function drawMiniDevice(L, p, kind, cx, cy, col) {
  const g = L.group(p, { x: cx, y: cy });
  const s = { fill: '#FFFFFF', stroke: col, width: 0.85 };
  if (kind === 'workstation') {
    L.rect(g.node, -6.0, -7.0, 12, 14, { ...s, r: 1.3 });
    for (const yy of [-3.8, 0, 3.8]) {
      L.line(g.node, [-3.8, yy], [1.8, yy], { stroke: col, width: 0.7 });
      L.circle(g.node, 3.6, yy, 0.75, { fill: col, stroke: 'none' });
    }
  } else if (kind === 'laptop') {
    L.rect(g.node, -7.5, -5.8, 15, 9.4, { ...s, r: 1.1 });
    L.rect(g.node, -5.9, -4.3, 11.8, 6.4, { fill: '#EEF4FA', stroke: 'none' });
    L.polygon(g.node, [[-9.6, 3.8], [9.6, 3.8], [7.9, 5.6], [-7.9, 5.6]], { fill: col, stroke: col, width: 0.4 });
  } else if (kind === 'cloud') {
    const d = 'M -5.8,4.2 H 5.8 C 7.9,4.2 9.2,2.6 9.2,0.8 C 9.2,-0.9 7.9,-2.3 6.2,-2.5 C 5.6,-5.1 3.2,-6.8 0.4,-6.8 C -2.2,-6.8 -4.4,-5.3 -5.2,-3.0 C -7.3,-2.8 -8.9,-1.1 -8.9,1.0 C -8.9,2.8 -7.5,4.2 -5.8,4.2 Z';
    L.path(g.node, d, { fill: '#FAF2F8', stroke: col, width: 0.85 });
    L.line(g.node, [-4.0, 1.2], [2.2, 1.2], { stroke: col, width: 0.65 });
    L.circle(g.node, 4.2, 1.2, 0.75, { fill: col, stroke: 'none' });
  } else if (kind === 'phone') {
    L.rect(g.node, -4.3, -7.0, 8.6, 14, { ...s, r: 1.6 });
    L.rect(g.node, -3.1, -4.8, 6.2, 9.2, { fill: '#EFF8FC', stroke: 'none' });
    L.line(g.node, [-1.3, 5.5], [1.3, 5.5], { stroke: col, width: 0.65 });
  } else if (kind === 'desktop') {
    L.rect(g.node, -8.0, -6.2, 11.0, 8.2, { ...s, r: 1.0 });
    L.line(g.node, [-2.5, 2.0], [-2.5, 4.7], { stroke: col, width: 0.85 });
    L.line(g.node, [-5.5, 4.7], [0.5, 4.7], { stroke: col, width: 0.85 });
    L.rect(g.node, 4.3, -6.2, 4.5, 10.9, { fill: '#FBF6EC', stroke: col, width: 0.75, r: 0.8 });
  }
  return g;
}

function headerCard(L, p, x, y, w, h, hdrH, fill, hdrFill, stroke, sw = 0.85) {
  L.rect(p, x, y, w, h, { r: 4, fill, stroke: 'none' });
  L.rect(p, x, y, w, hdrH, { r: 4, fill: hdrFill, stroke: 'none' });
  L.rect(p, x, y + hdrH - 4, w, 4, { fill: hdrFill, stroke: 'none' });
  L.rect(p, x, y, w, h, { r: 4, fill: 'none', stroke, width: sw });
}

export default function draw(F, L) {
  const INK = '#1F242B';
  const MUTED = '#525A65';
  const BLUE = '#0072B2';
  const GREEN = '#009E73';
  const PURPLE = '#A84A8A';
  const SKY = '#2B8CBE';
  const AMBER = '#D98C00';
  const ORANGE = '#D55E00';

  // ============================================================================
  // PANEL A: Shared session work split across 5 real devices (300/300 docked)
  // ============================================================================
  const a = F.panel('A', { x: 0.5, y: 1, w: 109.5, h: 90, labelSize: 9.2, labelFormat: () => '' });
  L.text(a, 1, 9.5, '**A**   Shared session work split (5 devices)', { size: 9.3, color: INK });

  // Left: Stacked Compound Library Card (x = 0.5..54.5, y = 66..182)
  L.rect(a, 4.5, 71, 54, 112, { r: 4, fill: '#EAEFF5', stroke: '#9AA8B8', width: 0.55 });
  L.rect(a, 2.5, 68.5, 54, 112, { r: 4, fill: '#F4F7FA', stroke: '#7A8A9E', width: 0.6 });
  headerCard(L, a, 0.5, 66, 54, 112, 19, '#FFFFFF', '#EEF4FA', INK, 0.85);
  L.text(a, 27.5, 75.8, '**Input library**', { size: 7.3, color: BLUE, anchor: 'middle', valign: 'middle' });
  L.text(a, 27.5, 98.5, '**300 mol**', { size: 9.2, color: INK, anchor: 'middle', valign: 'middle' });
  L.text(a, 27.5, 112.5, 'ChEMBL + ZINC', { size: 6.7, color: MUTED, anchor: 'middle' });
  L.line(a, [5.5, 122], [49.5, 122], { stroke: '#DCE3EC', width: 0.6 });
  L.text(a, 27.5, 135, '**300 / 300**', { size: 7.8, color: GREEN, anchor: 'middle' });
  L.text(a, 27.5, 147.5, 'valid at pH 7.4', { size: 6.7, color: MUTED, anchor: 'middle' });
  CS.lock(a, 11.5, 164, 5.4, { color: ORANGE, holeColor: '#FFFFFF' });
  L.text(a, 19.0, 164, 'SHA-256', { size: 6.8, color: '#9E3D00', valign: 'middle' });

  // Center: 5 Heterogeneous Peer Device Rows (measured sweep300_20261205_normal_5.log: 129+75+72+19+5 = 300)
  const devs = [
    { kind: 'workstation', name: 'Workstation',   hw: '16T Wasm-SIMD', n: 129, tot: 149.1, col: GREEN },
    { kind: 'cloud',       name: 'Cloud VM',      hw: '16T Ubuntu VM', n: 75,  tot: 137.4, col: PURPLE },
    { kind: 'laptop',      name: 'Laptop (host)', hw: '21T + WebGPU',  n: 72,  tot: 263.9, col: BLUE },
    { kind: 'phone',       name: 'Smartphone',    hw: '8-core ARM',    n: 19,  tot: 162.5, col: SKY },
    { kind: 'desktop',     name: 'Desktop PC',    hw: '5T + WebGPU',   n: 5,   tot: 102.4, col: AMBER },
  ];
  const TOT = 300, NMAX = 129;
  const rowY0 = 22, rowH = 40.2, rowGap = 5.6;
  const cardX = 64.5, cardW = 168.5;

  devs.forEach((d, idx) => {
    const y = rowY0 + idx * (rowH + rowGap);
    const cy = y + rowH / 2;

    L.arrow(a, [55.0, 122], [cardX - 1, cy], { stroke: '#687382', width: 0.7, head: 2.7 });

    L.rect(a, cardX, y, cardW, rowH, { r: 3.8, fill: '#F7F9FB', stroke: '#CBD4E0', width: 0.75 });
    L.rect(a, cardX + 0.4, y + 2, 3.0, rowH - 4, { r: 1.4, fill: d.col, stroke: 'none' });
    drawMiniDevice(L, a, d.kind, cardX + 14.5, cy, d.col);

    L.text(a, cardX + 26.5, y + 12.6, `**${d.name}**`, { size: 7.7, color: INK, valign: 'middle' });
    L.text(a, cardX + 84.5, y + 12.6, d.hw, { size: 6.7, color: MUTED, valign: 'middle' });
    L.text(a, cardX + cardW - 4.5, y + 12.6, `${(d.tot / d.n).toFixed(1)} s/lig`, {
      size: 6.7, color: MUTED, anchor: 'end', valign: 'middle',
    });

    const barX = cardX + 26.5, barMaxW = 66;
    const bw = Math.max(2.8, (barMaxW * d.n) / NMAX);
    L.rect(a, barX, y + 23.4, barMaxW, 10.2, { r: 1.8, fill: '#E8EDF3', stroke: 'none' });
    L.rect(a, barX, y + 23.4, bw, 10.2, { r: 1.8, fill: d.col, stroke: 'none' });
    const pct = Math.round((100 * d.n) / TOT);
    L.text(a, barX + barMaxW + 5.5, y + 28.7, `**${d.n}** mol (${pct}%)`, {
      size: 7.4, color: INK, valign: 'middle',
    });

    L.line(a, [cardX + cardW, cy], [237.5, 122], { stroke: '#687382', width: 0.7 });
  });

  // Arrow into Zero-Trust Verified Ranking Card (x = 243..310, y = 59..185)
  L.arrow(a, [237.5, 122], [243, 122], { stroke: GREEN, width: 0.95, head: 3.2 });

  headerCard(L, a, 243, 59, 67, 126, 19, '#EDF7F3', GREEN, GREEN, 0.95);
  L.text(a, 276.5, 68.8, '**Verified merge**', { size: 7.3, color: '#FFFFFF', anchor: 'middle', valign: 'middle' });

  L.text(a, 276.5, 92.5, '**300 / 300**', { size: 9.0, color: '#006B4E', anchor: 'middle' });
  L.text(a, 276.5, 105.5, 'poses verified', { size: 6.8, color: MUTED, anchor: 'middle' });
  L.text(a, 276.5, 117, '(< 0.3 ms Vina)', { size: 6.6, color: MUTED, anchor: 'middle' });
  L.line(a, [248, 126.5], [305, 126.5], { stroke: '#C2E2D6', width: 0.65 });
  L.text(a, 276.5, 139.5, '**Top-1 hit:**', { size: 7.0, color: INK, anchor: 'middle' });
  L.text(a, 276.5, 151.5, 'CHEMBL354419', { size: 6.6, color: BLUE, anchor: 'middle' });
  L.text(a, 276.5, 165.5, 'Quick vs Std:', { size: 6.7, color: MUTED, anchor: 'middle' });
  L.text(a, 276.5, 177.5, '**ρ = 0.951**', { size: 7.7, color: INK, anchor: 'middle' });

  // ============================================================================
  // PANEL B: Exact Measured Wall-Clock Scaling Plot (sweep300_20261205_{quick,normal}_{1..5}.log)
  // ============================================================================
  const b = F.panel('B', { x: 111.5, y: 1, w: 71, h: 90, labelSize: 9.2, labelFormat: () => '' });
  L.text(b, 2, 9.5, '**B**   Run time as devices join', { size: 9.3, color: INK });

  const px0 = 39, px1 = 188, py0 = 25, py1 = 189;
  const X = (dev) => px0 + ((dev - 1) / 4) * (px1 - px0);
  const logMin = Math.log10(24), logMax = Math.log10(460);
  const Y = (sec) => py1 - ((Math.log10(sec) - logMin) / (logMax - logMin)) * (py1 - py0);

  const yTicks = [30, 50, 100, 200, 400];
  for (const yt of yTicks) {
    const yy = Y(yt);
    L.line(b, [px0, yy], [px1, yy], { stroke: '#EBEEF2', width: 0.55 });
    L.line(b, [px0 - 3.0, yy], [px0, yy], { stroke: INK, width: 0.7 });
    L.text(b, px0 - 5.2, yy, String(yt), { size: 7.6, color: INK, anchor: 'end', valign: 'middle' });
  }

  L.line(b, [px0, py0], [px0, py1], { stroke: INK, width: 0.8 });
  L.line(b, [px0, py1], [px1, py1], { stroke: INK, width: 0.8 });
  L.text(b, 7.8, (py0 + py1) / 2, '300-molecule screen time (s)', {
    size: 8.1, color: INK, anchor: 'middle', rotate: -90,
  });

  const xLabels = [
    [1, 'Laptop', '(1 dev)'],
    [2, '+ Home', 'PC'],
    [3, '+ Work-', 'station'],
    [4, '+ Cloud', 'VM'],
    [5, '+ Phone', '(5 dev)'],
  ];
  for (const [dv, l1, l2] of xLabels) {
    const xx = X(dv);
    L.line(b, [xx, py1], [xx, py1 + 3.0], { stroke: INK, width: 0.7 });
    L.text(b, xx, py1 + 11.8, l1, { size: 7.2, color: INK, anchor: 'middle' });
    L.text(b, xx, py1 + 21.0, l2, { size: 6.7, color: MUTED, anchor: 'middle' });
  }

  const threads5 = [21, 26, 42, 58, 66];
  const stdTimes = [336, 325, 114, 84, 78];
  const qckTimes = [100, 102, 47, 37, 34];

  const stdIdeal = threads5.map((th, i) => [X(i + 1), Y((stdTimes[0] * threads5[0]) / th)]);
  const qckIdeal = threads5.map((th, i) => [X(i + 1), Y((qckTimes[0] * threads5[0]) / th)]);
  L.polyline(b, stdIdeal, { fill: 'none', stroke: ORANGE, width: 0.9, dash: '2.5 1.6', opacity: 0.65 });
  L.polyline(b, qckIdeal, { fill: 'none', stroke: '#444B54', width: 0.9, dash: '2.5 1.6', opacity: 0.65 });

  const stdPts = stdTimes.map((v, i) => [X(i + 1), Y(v)]);
  const qckPts = qckTimes.map((v, i) => [X(i + 1), Y(v)]);
  L.polyline(b, stdPts, { fill: 'none', stroke: ORANGE, width: 1.6 });
  L.polyline(b, qckPts, { fill: 'none', stroke: INK, width: 1.6 });

  for (const [xx, yy] of stdPts) L.circle(b, xx, yy, 2.6, { fill: ORANGE, stroke: '#FFFFFF', width: 0.6 });
  for (const [xx, yy] of qckPts) L.circle(b, xx, yy, 2.6, { fill: INK, stroke: '#FFFFFF', width: 0.6 });

  L.text(b, X(1) + 5.0, Y(336) - 5.5, '**336 s**', { size: 7.7, color: ORANGE });
  L.text(b, X(5) - 1.5, Y(78) - 8.2, '**78 s (4.3×)**', { size: 7.7, color: ORANGE, anchor: 'end', halo: true });

  L.text(b, X(1) + 5.0, Y(100) - 7.2, '**100 s**', { size: 7.7, color: INK });
  L.text(b, X(5) - 1.5, Y(34) - 8.8, '**34 s (2.9×)**', { size: 7.7, color: INK, anchor: 'end', halo: true });

  // Legend below x-axis
  L.line(b, [10, 226.5], [25, 226.5], { stroke: ORANGE, width: 1.6 });
  L.circle(b, 17.5, 226.5, 2.3, { fill: ORANGE, stroke: '#FFFFFF', width: 0.55 });
  L.text(b, 29, 226.8, 'Standard (4.3×)', { size: 7.4, color: INK, valign: 'middle' });

  L.line(b, [111, 226.5], [126, 226.5], { stroke: INK, width: 1.6 });
  L.circle(b, 118.5, 226.5, 2.3, { fill: INK, stroke: '#FFFFFF', width: 0.55 });
  L.text(b, 130, 226.8, 'Quick (2.9×)', { size: 7.4, color: INK, valign: 'middle' });

  L.line(b, [27, 241.5], [42, 241.5], { stroke: '#555E68', width: 0.95, dash: '2.5 1.6' });
  L.text(b, 46, 241.8, 'scaled by cumulative thread count', { size: 7.0, color: MUTED, valign: 'middle' });
}
