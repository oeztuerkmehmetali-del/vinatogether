// WebGL2 port of ../webgpu/shader.wgsl: one vertex invocation per MC chain, results captured by transform feedback. f32.
// WebGL2 has no compute shaders; a vertex shader with RASTERIZER_DISCARD is the portable substitute (every WebGL2 browser).
// Host prepends: #version, precision, #define MODE (0 search slice, 1 finalize, 2 score coords) and bucketed consts NA_CAP NT_CAP DOF_CAP CS_CAP SS.
// Chain state per chain, SS floats: [cur conf cs][cur e][best conf cs][best e][rng hi16][rng lo16]  (rng split so no float NaN/denormal traps).

uniform sampler2D u_grid;    // RGBA32F, width 4096 (16384 floats/row), map-major
uniform sampler2D u_atomF;   // RGBA32F, width 1024: local.xyz, radius
uniform usampler2D u_atomI;  // RGBA32UI, width 1024: owner, gtype+1, flags, mask
uniform sampler2D u_frame;   // RGBA32F, width 1024, 2 texels per torsion: (relOrigin.xyz, parent), (relAxis.xyz, 0)
uniform usampler2D u_pairs;  // RGBA32UI, width 1024: i, j
uniform sampler2D u_state;   // R32F, SS x chains
uniform sampler2D u_coords;  // RGBA32F, width 1024: lab xyz per atom (MODE 2)
uniform uint u_seed;
uniform uint u_offset;
uniform int u_steps;
uniform int u_npts;
uniform int u_bfgs;
uniform int u_na;
uniform int u_nt;
uniform int u_np;
uniform vec3 u_lo;
uniform vec3 u_hi;
uniform vec3 u_origin;
uniform vec3 u_dims;
uniform float u_temp;
uniform float u_amp;
uniform float u_slope;
uniform float u_cap;
uniform float u_inv;
uniform float u_spacing;
uniform float u_gyr;

float res[RN];  // host-declared `out vec4 vo0..` + EMIT copy it out (arrays cannot be transform-feedback captured)

const float PI = 3.14159265358979;
const int NT1 = NT_CAP + 1;
const float AUTH_CAP = 1000.0;
const int GW = 4096;

ivec2 at1k(int i) { return ivec2(i & 1023, i >> 10); }
vec4 AF(int i) { return texelFetch(u_atomF, at1k(i), 0); }
uvec4 AI(int i) { return texelFetch(u_atomI, at1k(i), 0); }

// ---------------------------------------------------------------- RNG (PCG)
uint rng;
uint pcg(uint v) {
  uint s = v * 747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
uint rnd_u() { rng = rng * 747796405u + 2891336453u; return pcg(rng); }
float rnd() { return float(rnd_u() >> 8u) * (1.0 / 16777216.0); }
float rnd_range(float a, float b) { return a + (b - a) * rnd(); }
float rnd_normal() {
  float u1 = max(rnd(), 1e-7);
  return sqrt(-2.0 * log(u1)) * cos(2.0 * PI * rnd());
}
vec3 rnd_in_sphere() {
  for (int i = 0; i < 64; i++) {
    vec3 v = vec3(rnd_range(-1.0, 1.0), rnd_range(-1.0, 1.0), rnd_range(-1.0, 1.0));
    if (dot(v, v) < 1.0) { return v; }
  }
  return vec3(0.0);
}

// ---------------------------------------------------------------- conf helpers
// conf = [pos(3), quat w,x,y,z (4), torsions(u_nt)]
float xe[CS_CAP];   // conf to evaluate
float cx[CS_CAP];   // current iterate / working conf
float cn[CS_CAP];
float bx[CS_CAP];   // best conf of the chain
float ge[DOF_CAP];  // gradient of last energy() call
float gx[DOF_CAP];
float gn[DOF_CAP];
float dp[DOF_CAP];
float dy[DOF_CAP];
float hy[DOF_CAP];
float hm[DOF_CAP * DOF_CAP];
float cw[CS_CAP];   // bfgs working iterate; cx is written only when the result is not worse
float cur_save[CS_CAP];
vec3 pc[NA_CAP];    // lab coords
vec3 pf[NA_CAP];    // dE/dr per atom
vec3 forg[NT1];
mat3 frot[NT1];
vec3 faxis[NT1];
vec3 ff[NT1];       // bottom-up torsion tree net force
vec3 ft[NT1];       // bottom-up torsion tree net torque

float norm_angle(float a) { return a - 2.0 * PI * floor((a + PI) / (2.0 * PI)); }

mat3 rot_axis_angle(vec3 axis, float ang) {
  float c = cos(ang); float s = sin(ang); float t = 1.0 - c;
  float x = axis.x; float y = axis.y; float z = axis.z;
  return mat3(
    vec3(t*x*x + c,   t*x*y + s*z, t*x*z - s*y),
    vec3(t*x*y - s*z, t*y*y + c,   t*y*z + s*x),
    vec3(t*x*z + s*y, t*y*z - s*x, t*z*z + c));
}

mat3 quat_to_mat(vec4 q) {
  float a = q.x; float b = q.y; float c = q.z; float d = q.w;
  return mat3(
    vec3(a*a + b*b - c*c - d*d, 2.0*(a*d + b*c), 2.0*(b*d - a*c)),
    vec3(2.0*(b*c - a*d), a*a - b*b + c*c - d*d, 2.0*(a*b + c*d)),
    vec3(2.0*(a*c + b*d), 2.0*(c*d - a*b), a*a - b*b - c*c + d*d));
}

vec4 quat_mul(vec4 p, vec4 q) { // (w,x,y,z)
  return vec4(
    p.x*q.x - p.y*q.y - p.z*q.z - p.w*q.w,
    p.x*q.y + p.y*q.x + p.z*q.w - p.w*q.z,
    p.x*q.z - p.y*q.w + p.z*q.x + p.w*q.y,
    p.x*q.w + p.y*q.z - p.z*q.y + p.w*q.x);
}

vec4 quat_increment(vec4 q, vec3 rot) {
  float ang = length(rot);
  vec4 inc = vec4(1.0, 0.0, 0.0, 0.0);
  if (ang > 1e-7) {
    float a = norm_angle(ang);
    vec3 ax = rot / ang;
    float s = sin(a * 0.5);
    inc = vec4(cos(a * 0.5), s * ax.x, s * ax.y, s * ax.z);
  }
  vec4 r = quat_mul(inc, q);
  return r / max(length(r), 1e-12);
}

// cn = cw advanced by alpha * dp
void conf_increment(float alpha) {
  cn[0] = cw[0] + alpha * dp[0];
  cn[1] = cw[1] + alpha * dp[1];
  cn[2] = cw[2] + alpha * dp[2];
  vec4 q = quat_increment(vec4(cw[3], cw[4], cw[5], cw[6]), alpha * vec3(dp[3], dp[4], dp[5]));
  cn[3] = q.x; cn[4] = q.y; cn[5] = q.z; cn[6] = q.w;
  for (int k = 0; k < u_nt; k++) {
    cn[7 + k] = norm_angle(cw[7 + k] + norm_angle(alpha * dp[6 + k]));
  }
}

// forward kinematics of xe into pc, forg, frot, faxis
void set_conf() {
  int nt = u_nt;
  vec4 q = vec4(xe[3], xe[4], xe[5], xe[6]);
  forg[nt] = vec3(xe[0], xe[1], xe[2]);
  frot[nt] = quat_to_mat(q);
  for (int k = 0; k < nt; k++) {
    vec4 f0 = texelFetch(u_frame, at1k(2 * k), 0);
    vec4 f1 = texelFetch(u_frame, at1k(2 * k + 1), 0);
    int p = nt;
    if (f0.w >= 0.0) { p = int(f0.w); }
    forg[k] = forg[p] + frot[p] * f0.xyz;
    vec3 ax = frot[p] * f1.xyz;
    faxis[k] = ax;
    frot[k] = rot_axis_angle(ax, xe[7 + k]) * frot[p];
  }
  for (int i = 0; i < u_na; i++) {
    vec4 a = AF(i);
    int o = int(AI(i).x);
    pc[i] = forg[o] + frot[o] * a.xyz;
  }
}

// ---------------------------------------------------------------- energy terms
vec2 curl_e(float e, float v) { // (curled e, derivative scale)
  if (e > 0.0) {
    float t = v / (v + e);
    return vec2(e * t, t * t);
  }
  return vec2(e, 1.0);
}

// pair energy (Vina terms, surface distance) and d/dr
vec2 pair_e(int ia, int ib, float r) {
  vec4 fa = AF(ia); vec4 fb = AF(ib);
  uint la = AI(ia).z; uint lb = AI(ib).z;
  float d = r - (fa.w + fb.w);
  float g1 = exp(-(d * d) * 4.0);
  float d3 = d - 3.0;
  float g2 = exp(-(d3 * d3) * 0.25);
  float e = -0.035579 * g1 - 0.005156 * g2;
  float de = -0.035579 * g1 * (-8.0 * d) - 0.005156 * g2 * (-0.5 * d3);
  if (d < 0.0) { e += 0.840245 * d * d; de += 0.840245 * 2.0 * d; }
  if ((la & 1u) != 0u && (lb & 1u) != 0u) {
    if (d <= 0.5) { e += -0.035069; }
    else if (d < 1.5) { e += -0.035069 * (1.5 - d); de += 0.035069; }
  }
  bool hb = ((la & 2u) != 0u && (lb & 4u) != 0u) || ((lb & 2u) != 0u && (la & 4u) != 0u);
  if (hb) {
    if (d <= -0.7) { e += -0.587439; }
    else if (d < 0.0) { e += -0.587439 * (-d / 0.7); de += 0.587439 / 0.7; }
  }
  return vec2(e, de);
}

float g_at(int t, int ix, int iy, int iz, int nx, int ny) {
  uint idx = uint(t * u_npts + (iz * ny + iy) * nx + ix);
  uint texIdx = idx >> 2u;
  vec4 v = texelFetch(u_grid, ivec2(int(texIdx & uint(GW - 1)), int(texIdx >> 12u)), 0);
  uint comp = idx & 3u;
  return comp == 0u ? v.x : (comp == 1u ? v.y : (comp == 2u ? v.z : v.w));
}

// Grid term of one atom: returns e, writes force. Out-of-box: linear penalty like grid.cpp evaluate_aux.
float grid_atom(int i, float vcap, bool want) {
  int t = int(AI(i).y) - 1;
  int nx = int(u_dims.x); int ny = int(u_dims.y);
  vec3 s = (pc[i] - u_origin) * u_inv;
  vec3 dm1 = u_dims - 1.0;
  vec3 miss = vec3(0.0);
  vec3 region = vec3(0.0);
  ivec3 a = ivec3(0);
  for (int d = 0; d < 3; d++) {
    if (!(s[d] >= 0.0)) { miss[d] = -s[d]; region[d] = -1.0; a[d] = 0; s[d] = 0.0; }
    else if (s[d] >= dm1[d]) { miss[d] = s[d] - dm1[d]; region[d] = 1.0; a[d] = int(dm1[d]) - 1; s[d] = 1.0; }
    else { float k = floor(s[d]); a[d] = int(k); s[d] = s[d] - k; }
  }
  float penalty = u_slope * (miss.x + miss.y + miss.z) * u_spacing;
  float f000 = g_at(t, a.x, a.y, a.z, nx, ny);
  float f100 = g_at(t, a.x + 1, a.y, a.z, nx, ny);
  float f010 = g_at(t, a.x, a.y + 1, a.z, nx, ny);
  float f110 = g_at(t, a.x + 1, a.y + 1, a.z, nx, ny);
  float f001 = g_at(t, a.x, a.y, a.z + 1, nx, ny);
  float f101 = g_at(t, a.x + 1, a.y, a.z + 1, nx, ny);
  float f011 = g_at(t, a.x, a.y + 1, a.z + 1, nx, ny);
  float f111 = g_at(t, a.x + 1, a.y + 1, a.z + 1, nx, ny);
  float x = s.x; float y = s.y; float z = s.z;
  float mx = 1.0 - x; float my = 1.0 - y; float mz = 1.0 - z;
  float f = f000*mx*my*mz + f100*x*my*mz + f010*mx*y*mz + f110*x*y*mz
          + f001*mx*my*z + f101*x*my*z + f011*mx*y*z + f111*x*y*z;
  vec3 grad = vec3(0.0);
  if (want) {
    grad.x = (f100 - f000)*my*mz + (f110 - f010)*y*mz + (f101 - f001)*my*z + (f111 - f011)*y*z;
    grad.y = (f010 - f000)*mx*mz + (f110 - f100)*x*mz + (f011 - f001)*mx*z + (f111 - f101)*x*z;
    grad.z = (f001 - f000)*mx*my + (f101 - f100)*x*my + (f011 - f010)*mx*y + (f111 - f110)*x*y;
  }
  vec2 c = curl_e(f, vcap);
  f = c.x;
  if (want) {
    grad = grad * c.y;
    // inside the box: scaled trilinear gradient; outside along an axis: penalty slope only (grid.cpp)
    vec3 inside = mix(vec3(u_inv) * grad, vec3(0.0), vec3(notEqual(region, vec3(0.0))));
    pf[i] = inside + u_slope * region;
  }
  return f + penalty;
}

// Intramolecular energy of pc (pairs list), optional forces.
float intra(float vcap, bool want) {
  float e = 0.0;
  for (int p = 0; p < u_np; p++) {
    uvec4 pr = texelFetch(u_pairs, at1k(p), 0);
    int ia = int(pr.x); int ib = int(pr.y);
    vec3 dv = pc[ia] - pc[ib];
    float r2 = dot(dv, dv);
    if (r2 < 64.0) {
      float r = sqrt(r2);
      vec2 ed = pair_e(ia, ib, r);
      vec2 c = curl_e(ed.x, vcap);
      e += c.x;
      if (want) {
        vec3 f = dv * (ed.y * c.y / max(r, 1e-6));
        pf[ia] += f;
        pf[ib] -= f;
      }
    }
  }
  return e;
}

float inter(float vcap, bool want) {
  float e = 0.0;
  for (int i = 0; i < u_na; i++) {
    if (int(AI(i).y) > 0) { e += grid_atom(i, vcap, want); }
    else if (want) { pf[i] = vec3(0.0); }
  }
  return e;
}

// total energy of xe; gradient in ge when want (O(NA + NT) bottom-up torsion tree).
float energy(float vcap, bool want) {
  set_conf();
  float e = inter(vcap, want);
  e += intra(vcap, want);
  if (want) {
    int nt = u_nt;
    for (int k = 0; k <= nt; k++) { ff[k] = vec3(0.0); ft[k] = vec3(0.0); }
    for (int i = 0; i < u_na; i++) {
      int o = int(AI(i).x);
      ff[o] += pf[i];
      ft[o] += cross(pc[i] - forg[o], pf[i]);
    }
    for (int k = nt - 1; k >= 0; k--) {
      ge[6 + k] = dot(ft[k], faxis[k]);
      float pw = texelFetch(u_frame, at1k(2 * k), 0).w;
      int p = pw >= 0.0 ? int(pw) : nt;
      ff[p] += ff[k];
      ft[p] += ft[k] + cross(forg[k] - forg[p], ff[k]);
    }
    ge[0] = ff[nt].x; ge[1] = ff[nt].y; ge[2] = ff[nt].z;
    ge[3] = ft[nt].x; ge[4] = ft[nt].y; ge[5] = ft[nt].z;
  }
  return e;
}

#if MODE == 0
float dot_dp_gx(int dof) { float s = 0.0; for (int i = 0; i < dof; i++) { s += dp[i] * gx[i]; } return s; }
float dot_gx_gx(int dof) { float s = 0.0; for (int i = 0; i < dof; i++) { s += gx[i] * gx[i]; } return s; }
float dot_dy_dy(int dof) { float s = 0.0; for (int i = 0; i < dof; i++) { s += dy[i] * dy[i]; } return s; }
float dot_dy_dp(int dof) { float s = 0.0; for (int i = 0; i < dof; i++) { s += dy[i] * dp[i]; } return s; }

// Vina bfgs.h, same line search (10 trials, c0 1e-4, halving) and update. Operates on cx; returns energy.
float bfgs(float vcap) {
  int dof = 6 + u_nt;
  int cs = 7 + u_nt;
  for (int i = 0; i < cs; i++) { cw[i] = cx[i]; xe[i] = cx[i]; }
  float f0 = energy(vcap, true);
  for (int i = 0; i < dof; i++) { gx[i] = ge[i]; }
  float f_orig = f0;
  for (int i = 0; i < dof * dof; i++) { hm[i] = (i % (dof + 1) == 0) ? 1.0 : 0.0; }
  for (int it = 0; it < u_bfgs; it++) {
    for (int i = 0; i < dof; i++) {
      float s = 0.0;
      for (int j = 0; j < dof; j++) { s += hm[i * dof + j] * gx[j]; }
      dp[i] = -s;
    }
    float alpha = 1.0;
    float pg = dot_dp_gx(dof);
    float f1 = f0;
    for (int trial = 0; trial < 10; trial++) {
      conf_increment(alpha);
      for (int i = 0; i < cs; i++) { xe[i] = cn[i]; }
      f1 = energy(vcap, trial == 0);
      if (f1 - f0 < 0.0001 * alpha * pg || trial == 9) {
        if (trial > 0) { f1 = energy(vcap, true); }
        for (int i = 0; i < dof; i++) { gn[i] = ge[i]; }
        break;
      }
      alpha *= 0.5;
    }
    if (!(f1 < 1e30)) { break; }
    for (int i = 0; i < dof; i++) { dy[i] = gn[i] - gx[i]; }
    f0 = f1;
    for (int i = 0; i < cs; i++) { cw[i] = cn[i]; }
    for (int i = 0; i < dof; i++) { gx[i] = gn[i]; }
    if (!(sqrt(dot_gx_gx(dof)) >= 1e-5)) { break; }  // also breaks on NaN
    if (it == 0) {
      float yy = dot_dy_dy(dof);
      if (abs(yy) > 1e-12) {
        float d = alpha * dot_dy_dp(dof) / yy;
        for (int i = 0; i < dof * dof; i++) { hm[i] = (i % (dof + 1) == 0) ? d : 0.0; }
      }
    }
    float yp = dot_dy_dp(dof);
    if (alpha * yp >= 1e-12) {
      float yhy = 0.0;
      for (int i = 0; i < dof; i++) {
        float s = 0.0;
        for (int j = 0; j < dof; j++) { s += hm[i * dof + j] * dy[j]; }
        hy[i] = -s;
        yhy -= dy[i] * hy[i];
      }
      float r = 1.0 / (alpha * yp);
      float c1 = alpha * r;
      float c2 = alpha * alpha * (r * r * yhy + r);
      if (abs(c1) < 1e20 && abs(c2) < 1e20) {
        for (int i = 0; i < dof; i++) {
          for (int j = i; j < dof; j++) {
            float u = c1 * (hy[i] * dp[j] + hy[j] * dp[i]) + c2 * dp[i] * dp[j];
            if (abs(u) < 1e20) {
              hm[i * dof + j] += u;
              if (j != i) { hm[j * dof + i] += u; }
            }
          }
        }
      }
    }
  }
  if (f0 > f_orig || f0 != f0) { return f_orig; }  // Vina: keep the start conf
  for (int i = 0; i < cs; i++) { cx[i] = cw[i]; }
  return f0;
}

void mutate() {
  uint which = rnd_u() % (2u + uint(u_nt));
  if (which == 0u) {
    vec3 d = u_amp * rnd_in_sphere();
    cn[0] = cx[0] + d.x; cn[1] = cx[1] + d.y; cn[2] = cx[2] + d.z;
  } else if (which == 1u) {
    if (u_gyr > 1e-6) {
      vec3 rot = (u_amp / u_gyr) * rnd_in_sphere();
      vec4 q = quat_increment(vec4(cx[3], cx[4], cx[5], cx[6]), rot);
      cn[3] = q.x; cn[4] = q.y; cn[5] = q.z; cn[6] = q.w;
    }
  } else {
    cn[5 + int(which)] = rnd_range(-PI, PI);
  }
}

float sf(int c, int k) { return texelFetch(u_state, ivec2(k, c), 0).r; }

void main() {
  gl_Position = vec4(0.0);
  int c = gl_VertexID;
  int cs = 7 + u_nt;
  float ecur; float ebest;
  if (u_offset == 0u) {
    rng = pcg(u_seed ^ pcg(uint(c) + 0x9e3779b9u));
    cx[0] = rnd_range(u_lo.x, u_hi.x);
    cx[1] = rnd_range(u_lo.y, u_hi.y);
    cx[2] = rnd_range(u_lo.z, u_hi.z);
    vec4 q = vec4(rnd_normal(), rnd_normal(), rnd_normal(), rnd_normal());
    vec4 qn = q / max(length(q), 1e-12);
    cx[3] = qn.x; cx[4] = qn.y; cx[5] = qn.z; cx[6] = qn.w;
    for (int k = 0; k < u_nt; k++) { cx[7 + k] = rnd_range(-PI, PI); }
    for (int i = 0; i < cs; i++) { bx[i] = cx[i]; }
    ecur = 3.0e38;
    ebest = 3.0e38;
  } else {
    for (int i = 0; i < cs; i++) { cx[i] = sf(c, i); bx[i] = sf(c, cs + 1 + i); }
    ecur = sf(c, cs);
    ebest = sf(c, 2 * cs + 1);
    rng = (uint(sf(c, 2 * cs + 2)) << 16u) | uint(sf(c, 2 * cs + 3));
  }
  for (int s = 0; s < u_steps; s++) {
    uint g = u_offset + uint(s);
    for (int i = 0; i < cs; i++) { cn[i] = cx[i]; }
    mutate();
    for (int i = 0; i < cs; i++) { cur_save[i] = cx[i]; cx[i] = cn[i]; }
    float ec = bfgs(u_cap);
    bool accept = g == 0u || ec < ecur;
    if (!accept) { accept = rnd() < exp((ecur - ec) / u_temp); }
    if (accept) {
      ecur = ec;
      if (ecur < ebest) {
        ecur = bfgs(AUTH_CAP);
        if (ecur < ebest) { ebest = ecur; for (int i = 0; i < cs; i++) { bx[i] = cx[i]; } }
      }
    } else {
      for (int i = 0; i < cs; i++) { cx[i] = cur_save[i]; }
    }
  }
  for (int i = 0; i < cs; i++) { res[i] = cx[i]; res[cs + 1 + i] = bx[i]; }
  res[cs] = ecur;
  res[2 * cs + 1] = ebest;
  res[2 * cs + 2] = float(rng >> 16u);
  res[2 * cs + 3] = float(rng & 65535u);
  EMIT
}
#endif

#if MODE == 1
// Best conf of each chain -> authentic e_total, e_intra (coords are rebuilt on the host from the conf)
void main() {
  gl_Position = vec4(0.0);
  int c = gl_VertexID;
  int cs = 7 + u_nt;
  for (int i = 0; i < cs; i++) { xe[i] = texelFetch(u_state, ivec2(cs + 1 + i, c), 0).r; }
  set_conf();
  float ei = intra(AUTH_CAP, false);
  res[0] = inter(AUTH_CAP, false) + ei;
  res[1] = ei;
  EMIT
}
#endif

#if MODE == 2
// Score the lab coordinates in u_coords: e_total, e_intra.
void main() {
  gl_Position = vec4(0.0);
  for (int i = 0; i < u_na; i++) { pc[i] = texelFetch(u_coords, at1k(i), 0).xyz; }
  float ei = intra(AUTH_CAP, false);
  res[0] = inter(AUTH_CAP, false) + ei;
  res[1] = ei;
  EMIT
}
#endif
