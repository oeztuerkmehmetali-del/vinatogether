// Hero: none, architectural & algorithmic search-mode comparison schematic (P1/P2/P3)
// Figure 1: VinaTogether browser P2P architecture & unified 2x2 engine search modes.
// Native journal width 170 mm (= LaTeX \textwidth, 1.00x scale) for >= 6.8 pt printed legibility.
import * as CS from '/engine/cs.js';
import * as CH from '/engine/chem.js';

export const figure = { width: 170, height: 104, name: 'fig_design', format: 'journal' };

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
  L.path(g.node, d, { fill: '#DCE8F5', stroke: '#355C87', width: 0.9 });
  L.path(g.node, 'M -14,-9 C -10,-13 -4,-13 -1,-9 C 2,-5 -3,-1 -8,-3', { fill: 'none', stroke: '#8AAAD0', width: 0.7 });
  L.path(g.node, 'M -12,6 C -7,11 2,12 9,8', { fill: 'none', stroke: '#8AAAD0', width: 0.7 });

  if (octree) {
    const x0 = -23, y0 = -21, w = 44, h = 40;
    L.rect(g.node, x0, y0, w, h, { fill: 'none', stroke: '#88419D', width: 0.8 });
    L.line(g.node, [x0 + w / 2, y0], [x0 + w / 2, y0 + h], { stroke: '#88419D', width: 0.5, opacity: 0.8 });
    L.line(g.node, [x0, y0 + h / 2], [x0 + w, y0 + h / 2], { stroke: '#88419D', width: 0.5, opacity: 0.8 });
    const qx = x0 + w / 2, qy = y0, qw = w / 2, qh = h / 2;
    L.rect(g.node, qx, qy + qh / 2, qw / 2, qh / 2, { fill: '#F3E0F7', fillOpacity: 0.7, stroke: '#88419D', width: 0.5 });
    L.line(g.node, [qx + qw / 2, qy], [qx + qw / 2, qy + qh], { stroke: '#88419D', width: 0.45, opacity: 0.75 });
    L.line(g.node, [qx, qy + qh / 2], [qx + qw, qy + qh / 2], { stroke: '#88419D', width: 0.45, opacity: 0.75 });
    L.line(g.node, [qx + qw / 4, qy + qh / 2], [qx + qw / 4, qy + qh], { stroke: '#88419D', width: 0.4 });
    L.line(g.node, [qx, qy + 0.75 * qh], [qx + qw / 2, qy + 0.75 * qh], { stroke: '#88419D', width: 0.4 });
  }

  if (cleftDot) {
    L.circle(g.node, 9.5, -2.5, 2.3, { fill: '#FDE0C5', stroke: '#D55E00', width: 0.65 });
    L.circle(g.node, 13.2, -1.0, 1.8, { fill: '#FDE0C5', stroke: '#D55E00', width: 0.6 });
  }
  return g;
}

function drawDeviceIcon(L, p, kind, cx, cy, col) {
  const g = L.group(p, { x: cx, y: cy });
  const s = { fill: '#FFFFFF', stroke: col, width: 0.9 };
  if (kind === 'laptop') {
    L.rect(g.node, -9.5, -7.2, 19, 11.5, { ...s, r: 1.3 });
    L.rect(g.node, -7.6, -5.4, 15.2, 7.9, { fill: '#EEF4FA', stroke: 'none' });
    L.polygon(g.node, [[-12, 4.5], [12, 4.5], [10, 6.5], [-10, 6.5]], { fill: col, stroke: col, width: 0.4 });
  } else if (kind === 'workstation') {
    L.rect(g.node, -7.5, -8.2, 15, 15.5, { ...s, r: 1.5 });
    for (const yy of [-4.5, -0.4, 3.7]) {
      L.line(g.node, [-4.8, yy], [2.4, yy], { stroke: col, width: 0.8 });
      L.circle(g.node, 4.6, yy, 0.9, { fill: col, stroke: 'none' });
    }
  } else if (kind === 'desktop') {
    L.rect(g.node, -10, -7.8, 13.5, 9.8, { ...s, r: 1.1 });
    L.line(g.node, [-3.2, 2], [-3.2, 5.2], { stroke: col, width: 0.95 });
    L.line(g.node, [-6.8, 5.2], [0.4, 5.2], { stroke: col, width: 0.95 });
    L.rect(g.node, 5.2, -7.8, 5.5, 13.0, { fill: '#FBF6EC', stroke: col, width: 0.85, r: 0.9 });
    L.circle(g.node, 8.0, -4.6, 0.9, { fill: col, stroke: 'none' });
  } else if (kind === 'phone') {
    L.rect(g.node, -5.0, -8.2, 10.0, 15.5, { ...s, r: 1.8 });
    L.rect(g.node, -3.7, -5.8, 7.4, 10.4, { fill: '#EFF8FC', stroke: 'none' });
    L.line(g.node, [-1.6, 5.9], [1.6, 5.9], { stroke: col, width: 0.7 });
  }
  return g;
}

function drawShieldCheck(L, p, cx, cy, col = '#009E73') {
  const g = L.group(p, { x: cx, y: cy });
  const d = 'M 0,-8.5 L 7.4,-5.4 L 7.4,0.7 C 7.4,5.4 4.0,8.4 0,10.0 C -4.0,8.4 -7.4,5.4 -7.4,0.7 L -7.4,-5.4 Z';
  L.path(g.node, d, { fill: '#E6F5F0', stroke: col, width: 0.95 });
  L.polyline(g.node, [[-3.1, 0.4], [-0.7, 2.9], [3.5, -2.3]], { fill: 'none', stroke: col, width: 1.25, cap: 'round', join: 'round' });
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
  const MUTED = '#4A525D';
  const BLUE = '#0072B2';
  const GREEN = '#009E73';
  const PURPLE = '#88419D';
  const ORANGE = '#D55E00';
  const SKY = '#2B8CBE';
  const AMBER = '#C67D00';

  // ============================================================================
  // PANEL A: Zero-install browser & P2P workflow (x: 0.5..84.5 mm = 238 pt wide)
  // ============================================================================
  const a = F.panel('A', { x: 0.5, y: 0.5, w: 84, h: 103, labelSize: 9, labelFormat: () => '' });
  L.text(a, 1, 9.5, '**A**   Browser & peer-to-peer architecture', { size: 9.2, color: INK });

  // --- Stage 1: Client-side Preparation (y = 18..90 pt) ---
  L.rect(a, 1, 18, 236, 72, { r: 4.5, fill: '#F4F7FB', stroke: '#B8C9DF', width: 0.75 });
  L.rect(a, 1.5, 21, 3.2, 66, { r: 1.5, fill: BLUE, stroke: 'none' });
  L.text(a, 9, 29, '**1. In-browser preparation**', { size: 7.8, color: BLUE });
  L.text(a, 232, 29, 'WebAssembly', { size: 6.9, color: MUTED, anchor: 'end', italic: true });

  // Receptor card
  L.rect(a, 9, 36, 105, 48, { r: 3.2, fill: '#FFFFFF', stroke: '#CFD9E6', width: 0.65 });
  drawProteinPocket(L, a, 25.5, 60.5, 0.60, { cleftDot: true });
  L.text(a, 43, 48, '**Receptor**', { size: 7.4, color: INK });
  L.text(a, 43, 59.5, 'p*K*_{a} + Reduce', { size: 6.8, color: MUTED });
  L.text(a, 43, 71, 'fpocket box', { size: 6.8, color: '#B85000' });

  CS.opNode(a, 119.5, 60, 4.6, { op: '+', fill: '#FFFFFF', stroke: '#8A99AD', width: 0.7, size: 7.5 });

  // Ligand library card
  L.rect(a, 125, 36, 107, 48, { r: 3.2, fill: '#FFFFFF', stroke: '#CFD9E6', width: 0.65 });
  CH.molecule(a, TRYPSIN_LIG, {
    at: [148, 60.5], bond: 2.9, lw: 0.6, size: 5.2, color: '#2B303A',
    hetero: { N: '#0055B3', O: '#C82829' },
  });
  L.text(a, 171, 48, '**Ligands**', { size: 7.4, color: INK });
  L.text(a, 171, 59.5, 'Open Babel 3D', { size: 6.8, color: MUTED });
  L.text(a, 171, 71, 'pH 7.4 + rotors', { size: 6.8, color: MUTED });

  L.arrow(a, [119, 90], [119, 102], { stroke: INK, width: 0.85, head: 3.3 });

  // --- Stage 2: Cryptographic WebRTC Room Link (y = 102..133 pt) ---
  L.rect(a, 5, 102, 228, 31, { r: 15, fill: '#FDF4EC', stroke: ORANGE, width: 0.85 });
  CS.lock(a, 21, 117.5, 7.6, { color: ORANGE, holeColor: '#FDF4EC' });
  L.text(a, 33, 113.5, '**2. Shared room link**   {#7A3B00|#join=...}', { size: 7.6, color: INK });
  L.text(a, 33, 125.5, '128-bit secret · SHA-256 · save & resume', { size: 6.8, color: MUTED });

  // Fan-out to 4 Peer Devices
  const peerCenters = [29, 89, 149, 209];
  L.line(a, [119, 133], [119, 142], { stroke: INK, width: 0.8 });
  L.line(a, [peerCenters[0], 142], [peerCenters[3], 142], { stroke: INK, width: 0.8 });
  for (const px of peerCenters) {
    L.arrow(a, [px, 142], [px, 153], { stroke: INK, width: 0.75, head: 3.0 });
  }
  L.text(a, 236, 139.5, 'pull 1 ligand', { size: 6.8, color: MUTED, anchor: 'end', italic: true });

  // --- Stage 3: Heterogeneous Peer Worker Pool (y = 153..211 pt) ---
  const peers = [
    { kind: 'laptop',      title: 'Host laptop',  sub: 'GPU + Wasm',  col: BLUE,  w: 56, x: 1 },
    { kind: 'workstation', title: 'Workstation',  sub: '16T Wasm',    col: GREEN, w: 56, x: 61 },
    { kind: 'desktop',     title: 'Desktop PC',   sub: '5T + GPU',    col: AMBER, w: 56, x: 121 },
    { kind: 'phone',       title: 'Smartphone',   sub: '8-core ARM',  col: SKY,   w: 56, x: 181 },
  ];
  for (const pr of peers) {
    L.rect(a, pr.x, 153, pr.w, 58, { r: 4, fill: '#FFFFFF', stroke: pr.col, width: 0.9 });
    drawDeviceIcon(L, a, pr.kind, pr.x + pr.w / 2, 169, pr.col);
    L.text(a, pr.x + pr.w / 2, 191, `**${pr.title}**`, { size: 7.2, color: INK, anchor: 'middle' });
    L.text(a, pr.x + pr.w / 2, 203, pr.sub, { size: 6.8, color: MUTED, anchor: 'middle' });
  }

  // Converging connectors -> Stage 4 Zero-Trust Verification
  for (const px of peerCenters) {
    L.line(a, [px, 211], [px, 219], { stroke: INK, width: 0.75 });
  }
  L.line(a, [peerCenters[0], 219], [peerCenters[3], 219], { stroke: INK, width: 0.8 });
  L.arrow(a, [66, 219], [66, 230], { stroke: GREEN, width: 0.9, head: 3.2 });
  L.text(a, 134, 227, 'return docked pose', { size: 6.8, color: MUTED, italic: true });

  // --- Stage 4: Zero-Trust Pose Check & Live Shared Ranking (y = 230..288 pt) ---
  L.rect(a, 1, 230, 129, 58, { r: 4.2, fill: '#EDF7F3', stroke: GREEN, width: 0.85 });
  drawShieldCheck(L, a, 16, 259, GREEN);
  L.text(a, 29, 244, '**3. Zero-trust check**', { size: 7.5, color: '#006B4E' });
  L.text(a, 29, 257.5, '< 0.3 ms Vina rescore', { size: 6.9, color: INK });
  L.text(a, 29, 270.5, 'Bonds & box check', { size: 6.8, color: MUTED });

  L.arrow(a, [130, 259], [140, 259], { stroke: INK, width: 0.9, head: 3.3 });

  headerCard(L, a, 140, 230, 97, 58, 16, '#FFFFFF', '#222831', INK, 0.85);
  L.text(a, 188.5, 238.2, '**Ranking (kcal/mol)**', { size: 7.1, color: '#FFFFFF', anchor: 'middle', valign: 'middle' });

  const hits = [
    ['#1', '-9.4', 36, ORANGE],
    ['#2', '-8.9', 27, BLUE],
    ['#3', '-8.5', 19, GREEN],
  ];
  hits.forEach(([rk, sc, bw, col], idx) => {
    const yy = 254.5 + idx * 12.2;
    L.text(a, 145, yy, `**${rk}**`, { size: 7.0, color: INK, valign: 'middle' });
    L.rect(a, 161, yy - 3.3, bw, 6.4, { r: 1.2, fill: col, fillOpacity: 0.88, stroke: 'none' });
    L.text(a, 232, yy, sc, { size: 7.0, color: INK, anchor: 'end', valign: 'middle' });
  });

  // ============================================================================
  // PANEL B: Unified VinaTogether engine & 2x2 search modes (x: 85.5..169.5 mm)
  // ============================================================================
  const b = F.panel('B', { x: 85.5, y: 0.5, w: 84, h: 103, labelSize: 9, labelFormat: () => '' });
  L.text(b, 1, 9.5, '**B**   Unified engine & search modes', { size: 9.2, color: INK });

  // Shared Core header block (y = 18..58 pt)
  L.rect(b, 15, 18, 222, 40, { r: 4.5, fill: '#EEF4FA', stroke: BLUE, width: 0.9 });
  L.text(b, 126, 28.5, '**C++ / Wasm Core (+ WebGPU Pocket)**', { size: 7.6, color: '#00558F', anchor: 'middle' });
  const corePills = [
    [20, 68, 'Vina torsion'],
    [92, 68, 'SIMD + grids'],
    [164, 68, 'Safe octree'],
  ];
  for (const [px, pw, lbl] of corePills) {
    L.rect(b, px, 36, pw, 16.5, { r: 8, fill: '#FFFFFF', stroke: '#9BBCE0', width: 0.65 });
    L.text(b, px + pw / 2, 44.5, lbl, { size: 6.9, color: INK, anchor: 'middle', valign: 'middle' });
  }

  // Column Headers (Spatial Memory Axis)
  L.text(b, 69, 69, '**Independent chains**', { size: 7.5, color: INK, anchor: 'middle' });
  L.text(b, 69, 79.5, 'QuickVina 2.1 model', { size: 6.8, color: MUTED, anchor: 'middle', italic: true });

  L.text(b, 183, 69, '**Shared octree**', { size: 7.5, color: INK, anchor: 'middle' });
  L.text(b, 183, 79.5, 'QuickVina-W model', { size: 6.8, color: MUTED, anchor: 'middle', italic: true });

  // Row Headers
  L.text(b, 7, 135, '**Full budget (100%)**', { size: 7.4, color: INK, anchor: 'middle', rotate: -90 });
  L.text(b, 7, 239, '**DOF Quick (20%)**', { size: 7.4, color: INK, anchor: 'middle', rotate: -90 });

  // --- Card 1 (Top-Left): VT Standard (x=15..123, y=87..183) ---
  headerCard(L, b, 15, 87, 108, 96, 17.5, '#FFFFFF', '#EAF2FA', BLUE, 0.95);
  L.text(b, 20.5, 96, '**VT Standard**', { size: 7.6, color: BLUE, valign: 'middle' });
  L.text(b, 118, 96, 'pocket', { size: 6.8, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  drawProteinPocket(L, b, 41, 134, 0.78, { cleftDot: true });
  L.rect(b, 40, 121, 20, 20, { fill: 'none', stroke: BLUE, width: 0.75, dash: '2 1.3' });
  L.path(b, 'M 71,118 C 63,120 58,125 50,130', { fill: 'none', stroke: BLUE, width: 0.85 });
  L.path(b, 'M 74,133 C 65,133 59,132 51,132', { fill: 'none', stroke: '#2B8CBE', width: 0.85 });
  L.path(b, 'M 70,147 C 62,144 57,138 50,134', { fill: 'none', stroke: '#56B4E9', width: 0.85 });
  L.circle(b, 50, 132, 2.1, { fill: BLUE, stroke: '#FFFFFF', width: 0.5 });
  L.text(b, 76, 129, 'per-chain', { size: 6.9, color: MUTED });
  L.text(b, 76, 140, 'memory', { size: 6.9, color: MUTED });

  L.line(b, [20, 162], [118, 162], { stroke: '#E3E8EF', width: 0.6 });
  L.text(b, 69, 172.5, '**1.7×** · **61.1%** Top-1', { size: 7.1, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 2 (Top-Right): VT Wide (x=129..237, y=87..183) ---
  headerCard(L, b, 129, 87, 108, 96, 17.5, '#FFFFFF', '#F4EAF7', PURPLE, 0.95);
  L.text(b, 134.5, 96, '**VT Wide**', { size: 7.6, color: PURPLE, valign: 'middle' });
  L.text(b, 232, 96, 'blind', { size: 6.8, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  drawProteinPocket(L, b, 156, 134, 0.76, { octree: true, cleftDot: true });
  L.text(b, 185, 129, '3D octree', { size: 6.9, color: PURPLE });
  L.text(b, 185, 140, '(= QV-W)', { size: 6.8, color: MUTED });

  L.line(b, [134, 162], [232, 162], { stroke: '#EAE2EE', width: 0.6 });
  L.text(b, 183, 172.5, '**1.6×** · **+5.9 pp** blind', { size: 7.1, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 3 (Bottom-Left): VT Quick (x=15..123, y=191..288) ---
  headerCard(L, b, 15, 191, 108, 97, 17.5, '#FFFFFF', '#E8F6F1', GREEN, 0.95);
  L.text(b, 20.5, 200, '**VT Quick**', { size: 7.6, color: '#007A58', valign: 'middle' });
  L.text(b, 118, 200, 'fast', { size: 6.8, color: MUTED, anchor: 'end', valign: 'middle', italic: true });

  L.line(b, [28, 256], [115, 256], { stroke: '#7A8490', width: 0.65 });
  L.line(b, [28, 217], [28, 256], { stroke: '#7A8490', width: 0.65 });
  L.text(b, 25, 236, 'E', { size: 7.0, color: MUTED, italic: true, anchor: 'end', valign: 'middle' });
  L.path(b, 'M 63,249 L 112,249', { fill: 'none', stroke: '#B0B8C2', width: 1.0, dash: '2.4 1.6' });
  L.path(b, 'M 30,220 C 36,220 40,235 46,243 C 52,248.5 57,249 63,249', { fill: 'none', stroke: GREEN, width: 1.4 });
  L.line(b, [63, 215], [63, 257], { stroke: ORANGE, width: 0.85, dash: '2 1.3' });
  L.circle(b, 63, 249, 2.2, { fill: ORANGE, stroke: '#FFFFFF', width: 0.5 });
  L.text(b, 66.5, 224.5, 'stop (0.20·*N*)', { size: 6.8, color: '#B84A00' });
  L.text(b, 90, 241, 'trimmed', { size: 6.8, color: '#7A8490', anchor: 'middle', italic: true });

  L.line(b, [20, 267], [118, 267], { stroke: '#E0EFEA', width: 0.6 });
  L.text(b, 69, 277.5, '**4.4×** · **55.4%** Top-1', { size: 7.1, color: INK, anchor: 'middle', valign: 'middle' });

  // --- Card 4 (Bottom-Right): VT Wide-Quick (x=129..237, y=191..288) ---
  headerCard(L, b, 129, 191, 108, 97, 17.5, '#FFF9F4', '#FDE9D9', ORANGE, 1.1);
  L.text(b, 134.5, 200, '**VT Wide-Quick**', { size: 7.4, color: '#B84800', valign: 'middle' });
  L.text(b, 232, 200, 'balanced', { size: 6.7, color: '#B84800', anchor: 'end', valign: 'middle', italic: true });

  // Mini subdivided octree on left
  L.rect(b, 136, 217, 25, 25, { fill: '#FFFFFF', stroke: PURPLE, width: 0.75 });
  L.line(b, [148.5, 217], [148.5, 242], { stroke: PURPLE, width: 0.5 });
  L.line(b, [136, 229.5], [161, 229.5], { stroke: PURPLE, width: 0.5 });
  L.rect(b, 148.5, 217, 12.5, 12.5, { fill: '#F3E0F7', stroke: PURPLE, width: 0.5 });
  L.line(b, [154.75, 217], [154.75, 229.5], { stroke: PURPLE, width: 0.4 });
  L.line(b, [148.5, 223.25], [161, 223.25], { stroke: PURPLE, width: 0.4 });
  L.text(b, 148.5, 255.5, 'octree', { size: 6.8, color: PURPLE, anchor: 'middle' });

  CS.opNode(b, 169.5, 229.5, 4.3, { op: '+', fill: '#FFFFFF', stroke: '#B8866B', width: 0.65, size: 6.8 });

  // Flexible multi-rotor chain with curved torsion arrows
  const rotPts = [[180, 237], [190, 225], [202, 234], [214, 222], [226, 232]];
  L.polyline(b, rotPts, { fill: 'none', stroke: INK, width: 1.2, cap: 'round', join: 'round' });
  for (const [rx, ry] of rotPts) {
    L.circle(b, rx, ry, 2.2, { fill: ORANGE, stroke: '#FFFFFF', width: 0.5 });
  }
  L.path(b, 'M 193,223 A 4.8,4.8 0 1,1 198,232', { fill: 'none', stroke: ORANGE, width: 0.7 });
  L.chevron(b, [198, 232], [-0.4, 0.9], { len: 2.1, stroke: ORANGE, width: 0.7 });
  L.path(b, 'M 205,231 A 4.8,4.8 0 1,1 210,222', { fill: 'none', stroke: ORANGE, width: 0.7 });
  L.chevron(b, [210, 222], [0.4, -0.9], { len: 2.1, stroke: ORANGE, width: 0.7 });
  L.text(b, 204, 255.5, 'DOF-scaled', { size: 6.8, color: '#9E3D00', anchor: 'middle' });

  L.line(b, [134, 267], [232, 267], { stroke: '#F3DEC9', width: 0.6 });
  L.text(b, 183, 277.5, '**3.6×** · **58.9%** Top-1', { size: 7.1, color: INK, anchor: 'middle', valign: 'middle' });
}
