/*
   Copyright 2026 Mehmet Ali Ozturk and Simon J. Elsasser (University of Freiburg)
   Licensed under the Apache License, Version 2.0 (see ../../LICENSE).
*/
// AVX2 version of cache::eval_deriv. Every lane computes ((f*a)*b)*c with the same operands and the 8 corners are
// summed in the same order as grid::evaluate_aux, so the result is bit-identical (multiplying by 1 and negating are
// exact; no FMA is enabled). Selected at run time, the default build stays plain x86-64.
// The target attribute sits on the two functions only: a file-wide target pragma would also put AVX2
// instructions into this file's static initialisation, which runs before the CPU check.
#if defined(__x86_64__)
#include <immintrin.h>
#include "cache.h"

struct grid_fast {
	// lanes = [value, d/dx, d/dy, d/dz]
	static inline __attribute__((always_inline, target("avx2"))) fl evaluate_deriv(const grid& g, const vec& location, fl slope, fl v, vec& deriv) {
		vec s = elementwise_product(location - g.m_init, g.m_factor);
		vec miss(0, 0, 0);
		int region[3];
		std::ptrdiff_t a[3];
		VINA_FOR(i, 3) {
			if(s[i] < 0) { miss[i] = -s[i]; region[i] = -1; a[i] = 0; s[i] = 0; }
			else if(s[i] >= g.m_dim_fl_minus_1[i]) { miss[i] = s[i] - g.m_dim_fl_minus_1[i]; region[i] = 1; a[i] = std::ptrdiff_t(g.m_data.dim(i)) - 2; s[i] = 1; }
			else { region[i] = 0; const std::ptrdiff_t k = std::ptrdiff_t(s[i]); a[i] = k; s[i] -= fl(k); }
		}
		const fl penalty = slope * (miss * g.m_factor_inv);
		const std::ptrdiff_t sy = std::ptrdiff_t(g.m_data.dim0()), sz = sy * std::ptrdiff_t(g.m_data.dim1());
		const fl* p = &g.m_data(a[0], a[1], a[2]);
		const fl X[2] = {1 - s[0], s[0]}, Y[2] = {1 - s[1], s[1]}, Z[2] = {1 - s[2], s[2]};
		__m256d S = _mm256_setzero_pd();
#pragma GCC unroll 2
		for(int k = 0; k < 2; ++k) {
			const __m256d w3 = _mm256_setr_pd(Z[k], 1, 1, 1);
#pragma GCC unroll 2
			for(int j = 0; j < 2; ++j) {
				const __m256d w2 = _mm256_setr_pd(Y[j], Z[k], Z[k], Y[j]);
#pragma GCC unroll 2
				for(int i = 0; i < 2; ++i) {
					const __m256d w1 = _mm256_setr_pd(X[i], Y[j], X[i], X[i]);
					const __m256d sgn = _mm256_setr_pd(0, i ? 0 : -0.0, j ? 0 : -0.0, k ? 0 : -0.0);
					__m256d t = _mm256_mul_pd(_mm256_mul_pd(_mm256_mul_pd(_mm256_broadcast_sd(p + i + j*sy + k*sz), w1), w2), w3);
					t = _mm256_xor_pd(t, sgn);
					S = (i|j|k) ? _mm256_add_pd(S, t) : t;
				}
			}
		}
		alignas(32) fl o[4];
		_mm256_store_pd(o, S);
		fl f = o[0];
		vec gradient(o[1], o[2], o[3]);
		curl(f, gradient, v);
		VINA_FOR(i, 3)
			deriv[i] = g.m_factor[i] * ((region[i] == 0) ? gradient[i] : 0) + slope * region[i];
		return f + penalty;
	}

	static inline __attribute__((always_inline, target("avx2"))) fl evaluate_energy(const grid& g, const vec& location, fl slope, fl v) {
		vec s = elementwise_product(location - g.m_init, g.m_factor);
		vec miss(0, 0, 0);
		std::ptrdiff_t a[3];
		VINA_FOR(i, 3) {
			if(s[i] < 0) { miss[i] = -s[i]; a[i] = 0; s[i] = 0; }
			else if(s[i] >= g.m_dim_fl_minus_1[i]) { miss[i] = s[i] - g.m_dim_fl_minus_1[i]; a[i] = std::ptrdiff_t(g.m_data.dim(i)) - 2; s[i] = 1; }
			else { const std::ptrdiff_t k = std::ptrdiff_t(s[i]); a[i] = k; s[i] -= fl(k); }
		}
		const fl penalty = slope * (miss * g.m_factor_inv);
		const std::ptrdiff_t sy = std::ptrdiff_t(g.m_data.dim0()), sz = sy * std::ptrdiff_t(g.m_data.dim1());
		const fl* p = &g.m_data(a[0], a[1], a[2]);
		const fl x = s[0], y = s[1], z = s[2];
		const fl mx = 1 - x, my = 1 - y, mz = 1 - z;
		const __m256d wx = _mm256_setr_pd(mx, x, mx, x);
		const __m256d wy = _mm256_setr_pd(my, my, y, y);
		const __m256d v0 = _mm256_insertf128_pd(_mm256_castpd128_pd256(_mm_loadu_pd(p)), _mm_loadu_pd(p + sy), 1);
		const __m256d v1 = _mm256_insertf128_pd(_mm256_castpd128_pd256(_mm_loadu_pd(p + sz)), _mm_loadu_pd(p + sz + sy), 1);
		const __m256d t0 = _mm256_mul_pd(_mm256_mul_pd(_mm256_mul_pd(v0, wx), wy), _mm256_set1_pd(mz));
		const __m256d t1 = _mm256_mul_pd(_mm256_mul_pd(_mm256_mul_pd(v1, wx), wy), _mm256_set1_pd(z));
		alignas(32) fl o[8];
		_mm256_store_pd(o, t0);
		_mm256_store_pd(o + 4, t1);
		fl f = ((((((o[0] + o[1]) + o[2]) + o[3]) + o[4]) + o[5]) + o[6]) + o[7];
		curl(f, v);
		return f + penalty;
	}
};

__attribute__((target("avx2"))) fl cache::eval_avx2(const model& m, fl v) const {
	fl e = 0;
	const sz nat = num_atom_types(atu);
	VINA_FOR(i, m.num_movable_atoms()) {
		const sz t = m.atoms[i].get(atu);
		if(t >= nat) continue;
		e += grid_fast::evaluate_energy(grids[t], m.coords[i], slope, v);
	}
	return e;
}

__attribute__((target("avx2"))) fl cache::eval_deriv_avx2(model& m, fl v) const {
	fl e = 0;
	const sz nat = num_atom_types(atu);
	VINA_FOR(i, m.num_movable_atoms()) {
		const sz t = m.atoms[i].get(atu);
		if(t >= nat) { m.minus_forces[i].assign(0); continue; }
		vec deriv;
		e += grid_fast::evaluate_deriv(grids[t], m.coords[i], slope, v, deriv);
		m.minus_forces[i] = deriv;
	}
	return e;
}
#endif
