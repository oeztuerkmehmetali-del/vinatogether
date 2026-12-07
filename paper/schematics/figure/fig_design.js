// Hero: none, architectural & algorithmic search-mode comparison schematic (P1/P2/P3)
// Figure 1: VinaTogether browser P2P architecture & unified 2x2 engine search modes.
import * as CS from '/engine/cs.js';
import * as CH from '/engine/chem.js';

export const figure = { width: 183, height: 85, name: 'fig_design', format: 'journal' };

// Real Kekulized 2D coordinates of 4-(benzamidomethyl)benzamidine (trypsin active scaffold) from RDKit
const TRYPSIN_LIG = {
  atoms: [
    ['N', -6.818, -0.108, 0], ['C', -5.635, 0.813, 0], ['N', -5.841, 2.299, 0],
    ['C', -4.245, 0.249, 0],  ['C', -4.039, -1.237, 1], ['C', -2.649, -1.802, 1],
    ['C', -1.466, -0.881, 0], ['C', -0.076, -1.445, 2], ['N', 1.108, -0.524, 0],
    ['C', 2.498, -1.088, 0],  ['O', 2.704, -2.574, 0],  ['C', 3.681, -0.167, 0],
    ['C', 3.476, 1.319, 1],   ['C', 4.659, 2.24, 1],    ['C', 6.049, 1.675, 1],
    ['C', 6.255, 0.189, 1],   ['C', 5.071, -0.732, 1],  ['C', -1.671, 0.605, 1],
    ['C', -3.061, 1.17, 1],
  ],
  bonds: [
    [0, 1, 1], [1, 2, 2], [1, 3, 1], [3, 4, 1], [4, 5, 2], [5, 6, 1], [6, 7, 1],
    [7, 8, 1], [8, 9, 1], [9, 10, 2], [9, 11, 1], [11, 12, 2], [12, 13, 1],
    [13, 14, 2], [14, 15, 1], [15, 16, 2], [6, 17, 2], [17, 18, 1], [18, 3, 2], [16, 11, 1],
  ],
};

function drawProteinPocket(L, p, cx, cy, scale = 1.0, { octree = false, cleftDot = true } = {}) {
  const g = L.group(p, { x: cx, y: cy, scale });
  const d = [
    'M -20,-12',
    'C -24,-2 -23,12 -14,16',
    'C -5,20 10,19 17,13',
    'C 21,9 20,4 14,3',
    'C 7,2 4,-2 6,-6',
    'C 8,-10 15,-9 18,-13',
    'C 20,-17 11,-21 -1,-20',
    'C -12,-19 -17,-18 -20,-12 Z',
  ].join(' ');
  L.path(g.node, d, { fill: '#DCE8F5', stroke: '#355C87', width: 0.8 });
  L.path(g.node, 'M -14,-9 C -10,-13 -4,-13 -1,-9 C 2,-5 -3,-1 -8,-3', { fill: 'none', stroke: '#8AAAD0', width: 0.65 });
  L.path(g.node, 'M -12,6 C -7,11 2,12 9,8', { fill: 'none', stroke: '#8AAAD0', width: 0.65 });

  if (octree) {
    const x0 = -23, y0 = -21, w = 44, h = 40;
    L.rect(g.node, x0, y0, w, h, { fill: 'none', stroke: '#88419D', width: 0.7 });
    L.line(g.node, [x0 + w / 2, y0], [x0 + w / 2, y0 + h], { stroke: '#88419D', width: 0.45, opacity: 0.8 });
    L.line(g.node, [x0, y0 + h / 2], [x0 + w, y0 + h / 2], { stroke: '#88419D', width: 0.45, opacity: 0.8 });
    const qx = x0 + w / 2, qy = y0, qw = w / 2, qh = h / 2;
    L.rect(g.node, qx, qy + qh / 2, qw / 2, qh / 2, { fill: '#F3E0F7', fillOpacity: 0.7, stroke: '#88419D', width: 0.45 });
    L.line(g.node, [qx + qw / 2, qy], [qx + qw / 2, qy + qh], { stroke: '#88419D', width: 0.4, opacity: 0.75 });
    L.line(g.node, [qx, qy + qh / 2], [qx + qw, qy + qh / 2], { stroke: '#88419D', width: 0.4, opacity: 0.75 });
    L.line(g.node, [qx + qw / 4, qy + qh / 2], [qx + qw / 4, qy + qh], { stroke: '#88419D', width: 0.35 });
    L.line(g.node, [qx, qy + 0.75 * qh], [qx + qw / 2, qy + 0.75 * qh], { stroke: '#88419D', width: 0.35 });
  }

  if (cleftDot) {
    L.circle(g.node, 9.5, -2.5, 2.2, { fill: '#FDE0C5', stroke: '#D55E00', width: 0.6 });
    L.circle(g.node, 13.2, -1.0, 1.7, { fill: '#FDE0C5', stroke: '#D55E00', width: 0.55 });
  }
  return g;
}

function drawDeviceIcon(L, p, kind, cx, cy, col) {
  const g = L.group(p, { x: cx, y: cy });
  const s = { fill: '#FFFFFF', stroke: col, width: 0.85 };
  if (kind === 'laptop') {
    L.rect(g.node, -9.5, -7.2, 19, 11.5, { ...s, r: 1.3 });
    L.rect(g.node, -7.6, -5.4, 15.2, 7.9, { fill: '#EEF4FA', stroke: 'none' });
    L.polygon(g.node, [[-12, 4.5], [12, 4.5], [10, 6.5], [-10, 6.5]], { fill: col, stroke: col, width: 0.4 });
  } else if (kind === 'workstation') {
    L.rect(g.node, -7.5, -8.2, 15, 15.5, { ...s, r: 1.5 });
    for (const yy of [-4.5, -0.4, 3.7]) {
      L.line(g.node, [-4.8, yy], [2.4, yy], { stroke: col, width: 0.75 });
      L.circle(g.node, 4.6, yy, 0.85, { fill: col, stroke: 'none' });
    }
  } else if (kind === 'desktop') {
    L.rect(g.node, -10, -7.8, 13.5, 9.8, { ...s, r: 1.1 });
    L.line(g.node, [-3.2, 2], [-3.2, 5.2], { stroke: col, width: 0.9 });
    L.line(g.node, [-6.8, 5.2], [0.4, 5.2], { stroke: col, width: 0.9 });
    L.rect(g.node, 5.2, -7.8, 5.5, 13.0, { fill: '#FBF6EC', stroke: col, width: 0.8, r: 0.9 });
    L.circle(g.node, 8.0, -4.6, 0.85, { fill: col, stroke: 'none' });
  } else if (kind === 'phone') {
    L.rect(g.node, -5.0, -8.2, 10.0, 15.5, { ...s, r: 1.8 });
    L.rect(g.node, -3.7, -5.8, 7.4, 10.4, { fill: '#EFF8FC', stroke: 'none' });
    L.line(g.node, [-1.6, 5.9], [1.6, 5.9], { stroke: col, width: 0.65 });
  }
  return g;
}

function drawShieldCheck(L, p, cx, cy, col = '#009E73') {
  const g = L.group(p, { x: cx, y: cy });
  const d = 'M 0,-8.0 L 7.0,-5.1 L 7.0,0.6 C 7.0,5.1 3.8,7.9 0,9.4 C -3.8,7.9 -7.0,5.1 -7.0,0.6 L -7.0,-5.1 Z';
  L.path(g.node, d, { fill: '#E6F5F0', stroke: col, width: 0.9 });
  L.polyline(g.node, [[-2.9, 0.4], [-0.7, 2.7], [3.3, -2.2]], { fill: 'none', stroke: col, width: 1.15, cap: 'round', join: 'round' });
  return g;
}

function headerCard(L, p, x, y, w, h, hdrH, fill, hdrFill, stroke, sw = 0.9) {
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
  const PURPLE = '#88419D';
  const ORANGE = '#D55E00';
  const SKY = '#2B8CBE';
  const AMBER = '#C67D00';

  // ============================================================================
  // PANEL A: Zero-install browser & P2P workflow (x: 1..92 mm = 258 pt wide)
  // ============================================================================
  const a = F.panel('A', { x: 1, y: 1, w: 91, h: 83, labelSize: 8, labelFormat: () => '' });
  L.text(a, 2, 7.5, '**A**   Browser & peer-to-peer architecture', { size: 7.8, color: INK });

  // --- Stage 1: Client-side Preparation (y = 15..75 pt) ---
  L.rect(a, 2, 15, 253, 60, { r: 4, fill: '#F4F7FB', stroke: '#B8C9DF', width: 0.7 });
  L.rect(a, 2.4, 18, 3.0, 54, { r: 1.5, fill: BLUE, stroke: 'none' });
  L.text(a, 10, 24, '**1. In-browser preparation**', { size: 6.5, color: BLUE });
  L.text(a, 249, 24, 'WebAssembly', { size: 5.5, color: MUTED, anchor: 'end', italic: true });

  // Receptor card
  L.rect(a, 10, 30, 111, 40, { r: 3, fill: '#FFFFFF', stroke: '#CFD9E6', width: 0.6 });
  drawProteinPocket(L, a, 33, 50.5, 0.78, { cleftDot: true });
  L.text(a, 57, 40, '**Receptor**', { size: 6.0, color: INK });
  L.text(a, 57, 49.5, 'Empirical pKa + Reduce', { size: 5.3, color: MUTED });
  L.text(a, 57, 58.5, 'fpocket cavity box', { size: 5.3, color: '#B85000' });

  CS.opNode(a, 128, 50, 5.0, { op: '+', fill: '#FFFFFF', stroke: '#8A99AD', width: 0.65, size: 6.8 });

  // Ligand library card
  L.rect(a, 135, 30, 114, 40, { r: 3, fill: '#FFFFFF', stroke: '#CFD9E6', width: 0.6 });
  CH.molecule(a, TRYPSIN_LIG, {
    at: [164, 50.5], bond: 3.6, lw: 0.6, size: 5.1, color: '#2B303A',
    hetero: { N: '#0055B3', O: '#C82829' },
  });
  L.text(a, 193, 40, '**Ligand library**', { size: 6.0, color: INK });
  L.text(a, 193, 49.5, 'Open Babel 3D', { size: 5.3, color: MUTED });
  L.text(a, 193, 58.5, 'pH 7.4 + rotors', { size: 5.3, color: MUTED });

  L.arrow(a, [128.5, 75], [128.5, 86], { stroke: INK, width: 0.8, head: 3.1 });

  // --- Stage 2: Cryptographic WebRTC Room Link (y = 86..109 pt) ---
  L.rect(a, 24, 86, 209, 23, { r: 11.5, fill: '#FDF4EC', stroke: ORANGE, width: 0.8 });
  CS.lock(a, 39, 98, 6.6, { color: ORANGE, holeColor: '#FDF4EC' });
  L.text(a, 49, 95, '**2. WebRTC room link**   {#7A3B00|#join=...}', { size: 6.2, color: INK });
  L.text(a, 49, 103.5, '128-bit secret + SHA-256 input digest', { size: 5.4, color: MUTED });

  // Fan-out to 4 Peer Devices
  const peerCenters = [33, 96.5, 160.5, 224];
  L.line(a, [128.5, 109], [128.5, 116], { stroke: INK, width: 0.75 });
  L.line(a, [peerCenters[0], 116], [peerCenters[3], 116], { stroke: INK, width: 0.75 });
  for (const px of peerCenters) {
    L.arrow(a, [px, 116], [px, 124], { stroke: INK, width: 0.7, head: 2.8 });
  }
  L.text(a, 249, 113, 'pull 1 ligand', { size: 5.2, color: MUTED, anchor: 'end', italic: true });

  // --- Stage 3: Heterogeneous Peer Worker Pool (y = 124..173 pt) ---
  const peers = [
    { kind: 'laptop',      title: 'Host laptop',  sub: 'WebGPU + Wasm', col: BLUE,  w: 59, x: 3.5 },
    { kind: 'workstation', title: 'Workstation',  sub: '16T Wasm-SIMD', col: GREEN, w: 59, x: 67 },
    { kind: 'desktop',     title: 'Desktop PC',   sub: 'WebGPU shader', col: AMBER, w: 59, x: 131 },
    { kind: 'phone',       title: 'Smartphone',   sub: '8-core ARM',    col: SKY,   w: 59, x: 194.5 },
  ];
  for (const pr of peers) {
    L.rect(a, pr.x, 124, pr.w, 49, { r: 3.8, fill: '#FFFFFF', stroke: pr.col, width: 0.85 });
    drawDeviceIcon(L, a, pr.kind, pr.x + pr.w / 2, 138, pr.col);
    L.text(a, pr.x + pr.w / 2, 156, `**${pr.title}**`, { size: 5.8, color: INK, anchor: 'middle' });
    L.text(a, pr.x + pr.w / 2, 165, pr.sub, { size: 5.2, color: MUTED, anchor: 'middle' });
  }

  // Converging connectors -> Stage 4 Zero-Trust Verification
  for (const px of peerCenters) {
    L.line(a, [px, 173], [px, 179.5], { stroke: INK, width: 0.7 });
  }
  L.line(a, [peerCenters[0], 179.5], [peerCenters[3], 179.5], { stroke: INK, width: 0.75 });
  L.arrow(a, [74, 179.5], [74, 188], { stroke: GREEN, width: 0.85, head: 3.0 });
  L.text(a, 148, 185.5, 'return docked pose', { size: 5.2, color: MUTED, italic: true });

  // --- Stage 4: Zero-Trust Pose Check & Live Shared Ranking (y = 188..233 pt) ---
  L.rect(a, 2, 188, 143, 45, { r: 4, fill: '#EDF7F3', stroke: GREEN, width: 0.8 });
  drawShieldCheck(L, a, 17, 210.5, GREEN);
  L.text(a, 29, 199, '**3. Zero-trust verification**', { size: 6.1, color: '#006B4E' });
  L.text(a, 29, 209, '< 0.3 ms Vina re-score', { size: 5.4, color: INK });
  L.text(a, 29, 218.5, 'Bond & box bounds check', { size: 5.3, color: MUTED });

  L.arrow(a, [145, 210.5], [156, 210.5], { stroke: INK, width: 0.85, head: 3.1 });

  headerCard(L, a, 156, 188, 99, 45, 13, '#FFFFFF', '#222831', INK, 0.8);
  L.text(a, 205.5, 194.8, '**Live shared ranking**', { size: 5.7, color: '#FFFFFF', anchor: 'middle', valign: 'middle' });

  const hits = [
    ['#1', '-9.4 kcal/mol', 32, ORANGE],
    ['#2', '-8.9 kcal/mol', 24, BLUE],
    ['#3', '-8.5 kcal/mol', 18, GREEN],
  ];
  hits.forEach(([rk, sc, bw, col], idx) => {
    const yy = 207 + idx * 9.2;
    L.text(a, 161, yy, `**${rk}**`, { size: 5.3, color: INK, valign: 'middle' });
    L.rect(a, 173, yy - 2.8, bw, 5.4, { r: 1, fill: col, fillOpacity: 0.85, stroke: 'none' });
    L.text(a, 251, yy, sc, { size: 5.2, color: INK, anchor: 'end', valign: 'middle' });
  });

  // ============================================================================
  // PANEL B: Unified VinaTogether engine & 2x2 search modes (x: 95..182 mm)
  // ============================================================================
  const b = F.panel('B', { x: 95, y: 1, w: 87, h: 83, labelSize: 8, labelFormat: () => '' });
  L.text(b, 2, 7.5, '**B**   Unified engine & search modes', { size: 7.8, color: INK });

  // Shared Core header block (y = 15..48 pt)
  L.rect(b, 18, 15, 226, 32, { r: 4, fill: '#EEF4FA', stroke: BLUE, width: 0.85 });
  L.text(b, 131, 24, '**Accelerated C++ / Wasm Core  (+ WebGPU Pocket Lane)**', { size: 5.9, color: '#00558F', anchor: 'middle' });
  const corePills = [
    [23, 68, 'Exact Vina torsion'],
    [95, 70, 'SIMD & parallel grids'],
    [169, 70, 'Lock-striped octree'],
  ];
  for (const [px, pw, lbl] of corePills) {
    L.rect(b, px, 30, pw, 13, { r: 6.5, fill: '#FFFFFF', stroke: '#9BBCE0', width: 0.6 });
    L.text(b, px + pw / 2, 36.8, lbl, { size: 5.2, color: INK, anchor: 'middle', valign: 'middle' });
  }

  // Column Headers (Spatial Memory Axis)
  L.text(b, 73, 56, '**Independent trajectories**', { size: 6.1, color: INK, anchor: 'middle' });
  L.text(b, 73, 63.5, 'QuickVina 2.1 pocket model', { size: 5.2, color: MUTED, anchor: 'middle', italic: true });

  L.text(b, 189, 56, '**Shared spatial octree**', { size: 6.1, color: INK, anchor: 'middle' });
  L.text(b, 189, 63.5, 'QuickVina-W global model', { size: 5.2, color: MUTED, anchor: 'middle', italic: true });

  // Row Headers
  L.text(b, 7.5, 106, '**Full budget (100%)**', { size: 5.9, color: INK, anchor: 'middle', rotate: -90 });
  L.text(b, 7.5, 191, '**DOF Quick (20%)**', { size: 5.9, color: INK, anchor: 'middle', rotate: -90 });

  // --- Card 1 (Top-Left): VT Standard (x=18..128, y=69..147) ---
  headerCard(b ? L : L, b, 18, 69, 110, 78, 14, '#FFFFFF', '#EAF2FA', BLUE, 0.9);
  L.text(b, 24, 76.2, '**VT Standard**', { size: 6.3, color: BLUE, valign: 'middle' });
  L.text(b, 122, 76.2, 'pocket', { size: 5.2, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  drawProteinPocket(L, b, 49, 107, 0.82, { cleftDot: true });
  L.rect(b, 47, 94, 21, 20, { fill: 'none', stroke: BLUE, width: 0.7, dash: '2 1.3' });
  L.path(b, 'M 80,91 C 72,93 67,98 59,103', { fill: 'none', stroke: BLUE, width: 0.8 });
  L.path(b, 'M 83,106 C 74,106 68,105 60,105', { fill: 'none', stroke: '#2B8CBE', width: 0.8 });
  L.path(b, 'M 79,120 C 71,117 66,111 59,107', { fill: 'none', stroke: '#56B4E9', width: 0.8 });
  L.circle(b, 58.5, 105, 2.0, { fill: BLUE, stroke: '#FFFFFF', width: 0.45 });
  L.text(b, 87, 101.5, 'per-chain', { size: 5.3, color: MUTED });
  L.text(b, 87, 110, 'memory', { size: 5.3, color: MUTED });

  L.line(b, [23, 130], [123, 130], { stroke: '#E3E8EF', width: 0.55 });
  L.text(b, 73, 139, '**1.7×** faster  ·  **61.1%** Top-1', { size: 5.5, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 2 (Top-Right): VT Wide (x=134..244, y=69..147) ---
  headerCard(L, b, 134, 69, 110, 78, 14, '#FFFFFF', '#F4EAF7', PURPLE, 0.9);
  L.text(b, 140, 76.2, '**VT Wide**', { size: 6.3, color: PURPLE, valign: 'middle' });
  L.text(b, 238, 76.2, 'blind / wide', { size: 5.2, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  drawProteinPocket(L, b, 166, 107, 0.80, { octree: true, cleftDot: true });
  L.text(b, 197, 98, 'lock-striped', { size: 5.3, color: PURPLE });
  L.text(b, 197, 106.5, '3D octree', { size: 5.3, color: PURPLE });
  L.text(b, 197, 115, '(= QV-W)', { size: 5.2, color: MUTED });

  L.line(b, [139, 130], [239, 130], { stroke: '#EAE2EE', width: 0.55 });
  L.text(b, 189, 139, '**2.2×** vs QV-W  ·  **+6.0 pp** blind', { size: 5.5, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 3 (Bottom-Left): VT Quick (x=18..128, y=153..233) ---
  headerCard(L, b, 18, 153, 110, 80, 14, '#FFFFFF', '#E8F6F1', GREEN, 0.9);
  L.text(b, 24, 160.2, '**VT Quick**', { size: 6.3, color: '#007A58', valign: 'middle' });
  L.text(b, 122, 160.2, 'fast triage', { size: 5.2, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  L.line(b, [30, 207], [118, 207], { stroke: '#7A8490', width: 0.6 });
  L.line(b, [30, 173], [30, 207], { stroke: '#7A8490', width: 0.6 });
  L.text(b, 26.5, 190, 'E', { size: 5.5, color: MUTED, italic: true, anchor: 'end', valign: 'middle' });
  L.path(b, 'M 70,201 L 114,201', { fill: 'none', stroke: '#B0B8C2', width: 0.9, dash: '2.2 1.5' });
  L.path(b, 'M 32,176 C 39,176 42,189 49,195.5 C 56,200.5 62,201 70,201', { fill: 'none', stroke: GREEN, width: 1.25 });
  L.line(b, [70, 172], [70, 208], { stroke: ORANGE, width: 0.75, dash: '1.8 1.2' });
  L.circle(b, 70, 201, 2.0, { fill: ORANGE, stroke: '#FFFFFF', width: 0.45 });
  L.text(b, 73.5, 179, 'stop (0.20·*N*)', { size: 5.2, color: '#B84A00' });
  L.text(b, 93, 194, 'trimmed', { size: 5.2, color: '#8A94A0', anchor: 'middle', italic: true });

  L.line(b, [23, 215], [123, 215], { stroke: '#E0EFEA', width: 0.55 });
  L.text(b, 73, 224.5, '**4.4–4.5×** faster  ·  **24.6%** Hit_{1%}', { size: 5.5, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 4 (Bottom-Right): VT Wide-Quick (x=134..244, y=153..233) ---
  headerCard(L, b, 134, 153, 110, 80, 14, '#FFF9F4', '#FDE9D9', ORANGE, 1.05);
  L.text(b, 140, 160.2, '**VT Wide-Quick**', { size: 6.3, color: '#B84800', valign: 'middle' });
  L.text(b, 238, 160.2, 'sweet spot', { size: 5.2, color: '#B84800', anchor: 'end', valign: 'middle', italic: true });

  // Mini subdivided octree on left
  L.rect(b, 142, 174, 25, 25, { fill: '#FFFFFF', stroke: PURPLE, width: 0.7 });
  L.line(b, [154.5, 174], [154.5, 199], { stroke: PURPLE, width: 0.45 });
  L.line(b, [142, 186.5], [167, 186.5], { stroke: PURPLE, width: 0.45 });
  L.rect(b, 154.5, 174, 12.5, 12.5, { fill: '#F3E0F7', stroke: PURPLE, width: 0.45 });
  L.line(b, [160.75, 174], [160.75, 186.5], { stroke: PURPLE, width: 0.35 });
  L.line(b, [154.5, 180.25], [167, 180.25], { stroke: PURPLE, width: 0.35 });
  L.text(b, 154.5, 207, 'octree', { size: 5.2, color: PURPLE, anchor: 'middle' });

  CS.opNode(b, 175, 186.5, 4.0, { op: '+', fill: '#FFFFFF', stroke: '#B8866B', width: 0.6, size: 5.8 });

  // Flexible multi-rotor chain with curved torsion arrows
  const rotPts = [[185, 194], [195, 182], [207, 191], [219, 179], [231, 189]];
  L.polyline(b, rotPts, { fill: 'none', stroke: INK, width: 1.1, cap: 'round', join: 'round' });
  for (const [rx, ry] of rotPts) {
    L.circle(b, rx, ry, 2.0, { fill: ORANGE, stroke: '#FFFFFF', width: 0.45 });
  }
  L.path(b, 'M 198,180 A 4.6,4.6 0 1,1 203,189', { fill: 'none', stroke: ORANGE, width: 0.65 });
  L.chevron(b, [203, 189], [-0.4, 0.9], { len: 2.0, stroke: ORANGE, width: 0.65 });
  L.path(b, 'M 210,188 A 4.6,4.6 0 1,1 215,179', { fill: 'none', stroke: ORANGE, width: 0.65 });
  L.chevron(b, [215, 179], [0.4, -0.9], { len: 2.0, stroke: ORANGE, width: 0.65 });
  L.text(b, 209, 207, 'DOF-scaled (10+ bonds)', { size: 5.2, color: '#9E3D00', anchor: 'middle' });

  L.line(b, [139, 215], [239, 215], { stroke: '#F3DEC9', width: 0.55 });
  L.text(b, 189, 224.5, '**3.9×** screen  ·  **33.3%** flex Top-1', { size: 5.5, color: INK, anchor: 'middle', valign: 'middle' });
}
