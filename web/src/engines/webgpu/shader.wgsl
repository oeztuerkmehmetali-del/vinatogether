// Vina-style Monte-Carlo + BFGS docking, one invocation per independent chain. f32 throughout.
// Constants NA_CAP, NT_CAP, DOF_CAP, CS_CAP, WG are prepended by the host (see engine.ts); actual NA, NT, NP travel in Params.
// Scoring: CONTRACT.md section 4 (weights from scip-qvina current_weights.cpp), analytic gradients.

struct Params {
  seed: u32,
  chains: u32,
  step_offset: u32,
  steps: u32,            // MC steps in this dispatch
  box_lo: vec3f,
  chain_offset: u32,     // first chain index processed by this dispatch batch
  box_hi: vec3f,
  chain_count: u32,      // number of chains processed by this dispatch batch
  grid_origin: vec4f,
  grid_dims: vec4f,      // points per axis (as f32), w = unused
  grid_npts: u32,
  bfgs_steps: u32,
  temperature: f32,
  amplitude: f32,
  slope: f32,
  hunt_cap: f32,
  inv_spacing: f32,
  spacing: f32,
  gyration: f32,
  na: u32,
  nt: u32,
  np: u32,
};

struct Atom {
  local: vec3f, owner: u32,
  gtype: i32, radius: f32, flags: u32, mask: u32,
};
struct Frame { rel_origin: vec3f, parent: i32, rel_axis: vec3f, _pad: f32 };

@group(0) @binding(0) var<uniform> P: Params;
@group(0) @binding(1) var<storage, read> grid: array<f32>;
@group(0) @binding(2) var<storage, read> atoms: array<Atom>;
@group(0) @binding(3) var<storage, read> frames: array<Frame>;
@group(0) @binding(4) var<storage, read> pairs: array<vec2u>;
// per chain, SS floats: [cur conf CS][cur e][best conf CS][best e][rng bits]
@group(0) @binding(5) var<storage, read_write> state: array<f32>;
// per chain, NA*3 coords + e_total + e_intra (also the input for score_coords at chain 0)
@group(0) @binding(6) var<storage, read_write> outbuf: array<f32>;

const PI: f32 = 3.14159265358979;
const NT1: u32 = NT_CAP + 1u;
const AUTH_CAP: f32 = 1000.0;

// ---------------------------------------------------------------- RNG (PCG)
var<private> rng: u32;
fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn rnd_u() -> u32 { rng = rng * 747796405u + 2891336453u; return pcg(rng); }
fn rnd() -> f32 { return f32(rnd_u() >> 8u) * (1.0 / 16777216.0); }
fn rnd_range(a: f32, b: f32) -> f32 { return a + (b - a) * rnd(); }
fn rnd_normal() -> f32 {
  let u1 = max(rnd(), 1e-7);
  return sqrt(-2.0 * log(u1)) * cos(2.0 * PI * rnd());
}
fn rnd_in_sphere() -> vec3f {
  for (var i = 0; i < 64; i++) {
    let v = vec3f(rnd_range(-1.0, 1.0), rnd_range(-1.0, 1.0), rnd_range(-1.0, 1.0));
    if (dot(v, v) < 1.0) { return v; }
  }
  return vec3f(0.0);
}

// ---------------------------------------------------------------- conf helpers
// conf = [pos(3), quat w,x,y,z (4), torsions(P.nt)]
var<private> xe: array<f32, CS_CAP>;   // conf to evaluate
var<private> cx: array<f32, CS_CAP>;   // current iterate / working conf
var<private> cn: array<f32, CS_CAP>;
var<private> ge: array<f32, DOF_CAP>;  // gradient of last energy() call
var<private> gx: array<f32, DOF_CAP>;
var<private> gn: array<f32, DOF_CAP>;
var<private> dp: array<f32, DOF_CAP>;
var<private> dy: array<f32, DOF_CAP>;
var<private> hy: array<f32, DOF_CAP>;
var<private> hm: array<f32, DOF_CAP * DOF_CAP>;
var<private> pc: array<vec3f, NA_CAP>;   // lab coords
var<private> pf: array<vec3f, NA_CAP>;   // dE/dr per atom
var<private> forg: array<vec3f, NT1>;
var<private> frot: array<mat3x3f, NT1>;
var<private> faxis: array<vec3f, NT1>;
var<private> ff: array<vec3f, NT1>;      // bottom-up torsion tree net force
var<private> ft: array<vec3f, NT1>;      // bottom-up torsion tree net torque

fn norm_angle(a: f32) -> f32 {
  // Vina normalized_angle: into [-pi, pi]
  return a - 2.0 * PI * floor((a + PI) / (2.0 * PI));
}

fn rot_axis_angle(axis: vec3f, ang: f32) -> mat3x3f {
  let c = cos(ang); let s = sin(ang); let t = 1.0 - c;
  let x = axis.x; let y = axis.y; let z = axis.z;
  return mat3x3f(
    vec3f(t*x*x + c,   t*x*y + s*z, t*x*z - s*y),
    vec3f(t*x*y - s*z, t*y*y + c,   t*y*z + s*x),
    vec3f(t*x*z + s*y, t*y*z - s*x, t*z*z + c));
}

fn quat_to_mat(q: vec4f) -> mat3x3f {
  let a = q.x; let b = q.y; let c = q.z; let d = q.w;
  return mat3x3f(
    vec3f(a*a + b*b - c*c - d*d, 2.0*(a*d + b*c), 2.0*(b*d - a*c)),
    vec3f(2.0*(b*c - a*d), a*a - b*b + c*c - d*d, 2.0*(a*b + c*d)),
    vec3f(2.0*(a*c + b*d), 2.0*(c*d - a*b), a*a - b*b - c*c + d*d));
}

fn quat_mul(p: vec4f, q: vec4f) -> vec4f { // (w,x,y,z)
  return vec4f(
    p.x*q.x - p.y*q.y - p.z*q.z - p.w*q.w,
    p.x*q.y + p.y*q.x + p.z*q.w - p.w*q.z,
    p.x*q.z - p.y*q.w + p.z*q.x + p.w*q.y,
    p.x*q.w + p.y*q.z - p.z*q.y + p.w*q.x);
}

fn quat_increment(q: vec4f, rot: vec3f) -> vec4f {
  let ang = length(rot);
  var inc = vec4f(1.0, 0.0, 0.0, 0.0);
  if (ang > 1e-7) {
    let a = norm_angle(ang);
    let ax = rot / ang;
    let s = sin(a * 0.5);
    inc = vec4f(cos(a * 0.5), s * ax.x, s * ax.y, s * ax.z);
  }
  let r = quat_mul(inc, q);
  return r / max(length(r), 1e-12);
}

fn conf_increment(src: ptr<private, array<f32, CS_CAP>>, dst: ptr<private, array<f32, CS_CAP>>, d: ptr<private, array<f32, DOF_CAP>>, alpha: f32) {
  (*dst)[0] = (*src)[0] + alpha * (*d)[0];
  (*dst)[1] = (*src)[1] + alpha * (*d)[1];
  (*dst)[2] = (*src)[2] + alpha * (*d)[2];
  let q = quat_increment(vec4f((*src)[3], (*src)[4], (*src)[5], (*src)[6]), alpha * vec3f((*d)[3], (*d)[4], (*d)[5]));
  (*dst)[3] = q.x; (*dst)[4] = q.y; (*dst)[5] = q.z; (*dst)[6] = q.w;
  for (var k = 0u; k < P.nt; k++) {
    (*dst)[7u + k] = norm_angle((*src)[7u + k] + norm_angle(alpha * (*d)[6u + k]));
  }
}

// forward kinematics of xe into pc, forg, frot, faxis
fn set_conf() {
  let nt = P.nt;
  let q = vec4f(xe[3], xe[4], xe[5], xe[6]);
  forg[nt] = vec3f(xe[0], xe[1], xe[2]);
  frot[nt] = quat_to_mat(q);
  for (var k = 0u; k < nt; k++) {
    let f = frames[k];
    var p = nt;
    if (f.parent >= 0) { p = u32(f.parent); }
    forg[k] = forg[p] + frot[p] * f.rel_origin;
    let ax = frot[p] * f.rel_axis;
    faxis[k] = ax;
    frot[k] = rot_axis_angle(ax, xe[7u + k]) * frot[p];
  }
  for (var i = 0u; i < P.na; i++) {
    let a = atoms[i];
    pc[i] = forg[a.owner] + frot[a.owner] * a.local;
  }
}

// ---------------------------------------------------------------- energy terms
fn curl_e(e: f32, v: f32) -> vec2f { // (curled e, derivative scale)
  if (e > 0.0) {
    let t = v / (v + e);
    return vec2f(e * t, t * t);
  }
  return vec2f(e, 1.0);
}

// pair energy (Vina terms, surface distance) and d/dr
fn pair_e(ia: u32, ib: u32, r: f32) -> vec2f {
  let a = atoms[ia]; let b = atoms[ib];
  let d = r - (a.radius + b.radius);
  let g1 = exp(-(d * d) * 4.0);
  let d3 = d - 3.0;
  let g2 = exp(-(d3 * d3) * 0.25);
  var e = -0.035579 * g1 - 0.005156 * g2;
  var de = -0.035579 * g1 * (-8.0 * d) - 0.005156 * g2 * (-0.5 * d3);
  if (d < 0.0) { e += 0.840245 * d * d; de += 0.840245 * 2.0 * d; }
  if ((a.flags & 1u) != 0u && (b.flags & 1u) != 0u) {
    if (d <= 0.5) { e += -0.035069; }
    else if (d < 1.5) { e += -0.035069 * (1.5 - d); de += 0.035069; }
  }
  let hb = (((a.flags & 2u) != 0u) && ((b.flags & 4u) != 0u)) || (((b.flags & 2u) != 0u) && ((a.flags & 4u) != 0u));
  if (hb) {
    if (d <= -0.7) { e += -0.587439; }
    else if (d < 0.0) { e += -0.587439 * (-d / 0.7); de += 0.587439 / 0.7; }
  }
  return vec2f(e, de);
}

fn g_at(t: u32, ix: u32, iy: u32, iz: u32, nx: u32, ny: u32) -> f32 {
  return grid[t * P.grid_npts + (iz * ny + iy) * nx + ix];
}

// Grid term of one atom: returns e, writes force. Out-of-box: linear penalty like grid.cpp evaluate_aux.
fn grid_atom(i: u32, vcap: f32, want: bool) -> f32 {
  let t = u32(atoms[i].gtype);
  let nx = u32(P.grid_dims.x); let ny = u32(P.grid_dims.y); let nz = u32(P.grid_dims.z);
  var s = (pc[i] - P.grid_origin.xyz) * P.inv_spacing;
  let dm1 = vec3f(P.grid_dims.xyz) - 1.0;
  var miss = vec3f(0.0);
  var region = vec3f(0.0);
  var a = vec3u(0u);
  for (var d = 0; d < 3; d++) {
    if (!(s[d] >= 0.0)) { miss[d] = -s[d]; region[d] = -1.0; a[d] = 0u; s[d] = 0.0; }
    else if (s[d] >= dm1[d]) { miss[d] = s[d] - dm1[d]; region[d] = 1.0; a[d] = u32(dm1[d]) - 1u; s[d] = 1.0; }
    else { let k = floor(s[d]); a[d] = u32(k); s[d] = s[d] - k; }
  }
  let penalty = P.slope * (miss.x + miss.y + miss.z) * P.spacing;
  let f000 = g_at(t, a.x, a.y, a.z, nx, ny);
  let f100 = g_at(t, a.x + 1u, a.y, a.z, nx, ny);
  let f010 = g_at(t, a.x, a.y + 1u, a.z, nx, ny);
  let f110 = g_at(t, a.x + 1u, a.y + 1u, a.z, nx, ny);
  let f001 = g_at(t, a.x, a.y, a.z + 1u, nx, ny);
  let f101 = g_at(t, a.x + 1u, a.y, a.z + 1u, nx, ny);
  let f011 = g_at(t, a.x, a.y + 1u, a.z + 1u, nx, ny);
  let f111 = g_at(t, a.x + 1u, a.y + 1u, a.z + 1u, nx, ny);
  let x = s.x; let y = s.y; let z = s.z;
  let mx = 1.0 - x; let my = 1.0 - y; let mz = 1.0 - z;
  var f = f000*mx*my*mz + f100*x*my*mz + f010*mx*y*mz + f110*x*y*mz
        + f001*mx*my*z + f101*x*my*z + f011*mx*y*z + f111*x*y*z;
  var grad = vec3f(0.0);
  if (want) {
    grad.x = (f100 - f000)*my*mz + (f110 - f010)*y*mz + (f101 - f001)*my*z + (f111 - f011)*y*z;
    grad.y = (f010 - f000)*mx*mz + (f110 - f100)*x*mz + (f011 - f001)*mx*z + (f111 - f101)*x*z;
    grad.z = (f001 - f000)*mx*my + (f101 - f100)*x*my + (f011 - f010)*mx*y + (f111 - f110)*x*y;
  }
  let c = curl_e(f, vcap);
  f = c.x;
  if (want) {
    grad = grad * c.y;
    // inside the box: scaled trilinear gradient; outside along an axis: penalty slope only (grid.cpp)
    pf[i] = select(vec3f(P.inv_spacing) * grad, vec3f(0.0), region != vec3f(0.0)) + P.slope * region;
  }
  return f + penalty;
}

// Intramolecular energy of pc (pairs list), optional forces.
fn intra(vcap: f32, want: bool) -> f32 {
  var e = 0.0;
  for (var p = 0u; p < P.np; p++) {
    let pr = pairs[p];
    let dv = pc[pr.x] - pc[pr.y];
    let r2 = dot(dv, dv);
    if (r2 < 64.0) {
      let r = sqrt(r2);
      let ed = pair_e(pr.x, pr.y, r);
      let c = curl_e(ed.x, vcap);
      e += c.x;
      if (want) {
        let f = dv * (ed.y * c.y / max(r, 1e-6));
        pf[pr.x] += f;
        pf[pr.y] -= f;
      }
    }
  }
  return e;
}

fn inter(vcap: f32, want: bool) -> f32 {
  var e = 0.0;
  for (var i = 0u; i < P.na; i++) {
    if (atoms[i].gtype >= 0) { e += grid_atom(i, vcap, want); }
    else if (want) { pf[i] = vec3f(0.0); }
  }
  return e;
}

// total energy of xe; gradient in ge when want (O(NA + NT) bottom-up torsion tree). vcap = Vina curl cap.
fn energy(vcap: f32, want: bool) -> f32 {
  set_conf();
  var e = inter(vcap, want);
  e += intra(vcap, want);
  if (want) {
    let nt = P.nt;
    for (var k = 0u; k <= nt; k++) { ff[k] = vec3f(0.0); ft[k] = vec3f(0.0); }
    for (var i = 0u; i < P.na; i++) {
      let o = atoms[i].owner;
      ff[o] += pf[i];
      ft[o] += cross(pc[i] - forg[o], pf[i]);
    }
    var k = nt;
    while (k > 0u) {
      k -= 1u;
      ge[6u + k] = dot(ft[k], faxis[k]);
      let par = frames[k].parent;
      let p = select(nt, u32(par), par >= 0);
      ff[p] += ff[k];
      ft[p] += ft[k] + cross(forg[k] - forg[p], ff[k]);
    }
    ge[0] = ff[nt].x; ge[1] = ff[nt].y; ge[2] = ff[nt].z;
    ge[3] = ft[nt].x; ge[4] = ft[nt].y; ge[5] = ft[nt].z;
  }
  return e;
}

fn dotv(a: ptr<private, array<f32, DOF_CAP>>, b: ptr<private, array<f32, DOF_CAP>>, dof: u32) -> f32 {
  var s = 0.0;
  for (var i = 0u; i < dof; i++) { s += (*a)[i] * (*b)[i]; }
  return s;
}

// Vina bfgs.h, same line search (10 trials, c0 1e-4, halving) and update. Operates on cx; returns energy.
fn bfgs(vcap: f32) -> f32 {
  let dof = 6u + P.nt;
  let cs = 7u + P.nt;
  for (var i = 0u; i < cs; i++) { xe[i] = cx[i]; }
  var f0 = energy(vcap, true);
  for (var i = 0u; i < dof; i++) { gx[i] = ge[i]; }
  let f_orig = f0;
  var x_orig = cx;
  for (var i = 0u; i < dof * dof; i++) { hm[i] = select(0.0, 1.0, i % (dof + 1u) == 0u); }
  for (var step = 0u; step < P.bfgs_steps; step++) {
    for (var i = 0u; i < dof; i++) {
      var s = 0.0;
      for (var j = 0u; j < dof; j++) { s += hm[i * dof + j] * gx[j]; }
      dp[i] = -s;
    }
    var alpha = 1.0;
    let pg = dotv(&dp, &gx, dof);
    var f1 = f0;
    for (var trial = 0u; trial < 10u; trial++) {
      conf_increment(&cx, &cn, &dp, alpha);
      for (var i = 0u; i < cs; i++) { xe[i] = cn[i]; }
      f1 = energy(vcap, trial == 0u);
      if (f1 - f0 < 0.0001 * alpha * pg || trial == 9u) {
        if (trial > 0u) { f1 = energy(vcap, true); }
        for (var i = 0u; i < dof; i++) { gn[i] = ge[i]; }
        break;
      }
      alpha *= 0.5;
    }
    if (!(f1 < 1e30)) { break; }
    for (var i = 0u; i < dof; i++) { dy[i] = gn[i] - gx[i]; }
    f0 = f1;
    for (var i = 0u; i < cs; i++) { cx[i] = cn[i]; }
    for (var i = 0u; i < dof; i++) { gx[i] = gn[i]; }
    if (!(sqrt(dotv(&gx, &gx, dof)) >= 1e-5)) { break; }  // also breaks on NaN
    if (step == 0u) {
      let yy = dotv(&dy, &dy, dof);
      if (abs(yy) > 1e-12) {
        let d = alpha * dotv(&dy, &dp, dof) / yy;
        for (var i = 0u; i < dof * dof; i++) { hm[i] = select(0.0, d, i % (dof + 1u) == 0u); }
      }
    }
    let yp = dotv(&dy, &dp, dof);
    if (alpha * yp >= 1e-12) {
      var yhy = 0.0;
      for (var i = 0u; i < dof; i++) {
        var s = 0.0;
        for (var j = 0u; j < dof; j++) { s += hm[i * dof + j] * dy[j]; }
        hy[i] = -s;
        yhy -= dy[i] * hy[i];
      }
      let r = 1.0 / (alpha * yp);
      let c1 = alpha * r;
      let c2 = alpha * alpha * (r * r * yhy + r);
      if (abs(c1) < 1e20 && abs(c2) < 1e20) {
        for (var i = 0u; i < dof; i++) {
          for (var j = i; j < dof; j++) {
            let u = c1 * (hy[i] * dp[j] + hy[j] * dp[i]) + c2 * dp[i] * dp[j];
            if (abs(u) < 1e20) {
              hm[i * dof + j] += u;
              if (j != i) { hm[j * dof + i] += u; }
            }
          }
        }
      }
    }
  }
  if (!(f0 <= f_orig)) { f0 = f_orig; cx = x_orig; }
  return f0;
}

fn mutate() {
  let which = rnd_u() % (2u + P.nt);
  if (which == 0u) {
    let d = P.amplitude * rnd_in_sphere();
    cn[0] = cx[0] + d.x; cn[1] = cx[1] + d.y; cn[2] = cx[2] + d.z;
  } else if (which == 1u) {
    if (P.gyration > 1e-6) {
      let rot = (P.amplitude / P.gyration) * rnd_in_sphere();
      let q = quat_increment(vec4f(cx[3], cx[4], cx[5], cx[6]), rot);
      cn[3] = q.x; cn[4] = q.y; cn[5] = q.z; cn[6] = q.w;
    }
  } else {
    cn[5u + which] = rnd_range(-PI, PI);
  }
}

fn load_conf(base: u32, cs: u32) { for (var i = 0u; i < cs; i++) { cx[i] = state[base + i]; } }
fn store_conf(base: u32, cs: u32) { for (var i = 0u; i < cs; i++) { state[base + i] = cx[i]; } }

@compute @workgroup_size(WG)
fn mc(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.chain_count) { return; }
  let c = P.chain_offset + gid.x;
  if (c >= P.chains) { return; }
  let cs = 7u + P.nt;
  let ss = 2u * cs + 4u;
  let base = c * ss;
  let ecur_i = base + cs;
  let best_base = base + cs + 1u;
  let ebest_i = best_base + cs;
  let rng_i = ebest_i + 1u;
  if (P.step_offset == 0u) {
    rng = pcg(P.seed ^ pcg(c + 0x9e3779b9u));
    // random start in box
    cx[0] = rnd_range(P.box_lo.x, P.box_hi.x);
    cx[1] = rnd_range(P.box_lo.y, P.box_hi.y);
    cx[2] = rnd_range(P.box_lo.z, P.box_hi.z);
    let q = vec4f(rnd_normal(), rnd_normal(), rnd_normal(), rnd_normal());
    let qn = q / max(length(q), 1e-12);
    cx[3] = qn.x; cx[4] = qn.y; cx[5] = qn.z; cx[6] = qn.w;
    for (var k = 0u; k < P.nt; k++) { cx[7u + k] = rnd_range(-PI, PI); }
    store_conf(base, cs);
    state[ecur_i] = 3.0e38;
    store_conf(best_base, cs);
    state[ebest_i] = 3.0e38;
  } else {
    rng = (u32(state[rng_i]) << 16u) | u32(state[rng_i + 1u]);
  }
  load_conf(base, cs);
  var ecur = state[ecur_i];
  var ebest = state[ebest_i];
  for (var s = 0u; s < P.steps; s++) {
    let g = P.step_offset + s;
    cn = cx;
    mutate();
    let cur_save = cx;
    cx = cn;
    let ec = bfgs(P.hunt_cap);
    var accept = g == 0u || ec < ecur;
    if (!accept) { accept = rnd() < exp((ecur - ec) / P.temperature); }
    if (accept) {
      ecur = ec;
      if (ecur < ebest) {
        ecur = bfgs(AUTH_CAP);
        if (ecur < ebest) { ebest = ecur; store_conf(best_base, cs); }
      }
      store_conf(base, cs);
    } else {
      cx = cur_save;
    }
  }
  state[ecur_i] = ecur;
  state[ebest_i] = ebest;
  state[rng_i] = f32(rng >> 16u);
  state[rng_i + 1u] = f32(rng & 65535u);
}

// Best conf of each chain -> coords + authentic e_total + e_intra
@compute @workgroup_size(WG)
fn finalize(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= P.chain_count) { return; }
  let c = P.chain_offset + gid.x;
  if (c >= P.chains) { return; }
  let cs = 7u + P.nt;
  let ss = 2u * cs + 4u;
  let best_base = c * ss + cs + 1u;
  for (var i = 0u; i < cs; i++) { xe[i] = state[best_base + i]; }
  set_conf();
  let ob = c * (P.na * 3u + 2u);
  for (var i = 0u; i < P.na; i++) {
    outbuf[ob + 3u * i] = pc[i].x; outbuf[ob + 3u * i + 1u] = pc[i].y; outbuf[ob + 3u * i + 2u] = pc[i].z;
  }
  let ei = intra(AUTH_CAP, false);
  outbuf[ob + P.na * 3u] = inter(AUTH_CAP, false) + ei;
  outbuf[ob + P.na * 3u + 1u] = ei;
}

// Score the lab coordinates stored in outbuf[0 .. P.na*3) (no kinematics): e_total, e_intra back into outbuf.
@compute @workgroup_size(1)
fn score_coords() {
  for (var i = 0u; i < P.na; i++) { pc[i] = vec3f(outbuf[3u * i], outbuf[3u * i + 1u], outbuf[3u * i + 2u]); }
  let ei = intra(AUTH_CAP, false);
  outbuf[P.na * 3u] = inter(AUTH_CAP, false) + ei;
  outbuf[P.na * 3u + 1u] = ei;
}
