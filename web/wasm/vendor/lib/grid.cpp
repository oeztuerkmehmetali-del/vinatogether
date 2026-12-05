/*

   Copyright (c) 2006-2010, The Scripps Research Institute

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.

   Author: Dr. Oleg Trott <ot14@columbia.edu>, 
           The Olson Lab, 
           The Scripps Research Institute

*/

#include "grid.h"
#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#endif

void grid::init(const grid_dims& gd) {
	m_data.resize(gd[0].n+1, gd[1].n+1, gd[2].n+1);
	m_init = vec(gd[0].begin, gd[1].begin, gd[2].begin);
	m_range = vec(gd[0].span(), gd[1].span(), gd[2].span());
	assert(m_range[0] > 0);
	assert(m_range[1] > 0);
	assert(m_range[2] > 0);
	m_dim_fl_minus_1 = vec(m_data.dim0() - 1.0, 
	                       m_data.dim1() - 1.0,
			               m_data.dim2() - 1.0);
	VINA_FOR(i, 3) {
		m_factor[i] = m_dim_fl_minus_1[i] / m_range[i];
		m_factor_inv[i] = 1 / m_factor[i];
	}
}

fl grid::evaluate_aux(const vec& location, fl slope, fl v, vec* deriv) const { // sets *deriv if not NULL
	vec s  = elementwise_product(location - m_init, m_factor); 

	vec miss(0, 0, 0);
	boost::array<int, 3> region;
	boost::array<sz, 3> a;

	VINA_FOR(i, 3) {
		if(s[i] < 0) {
			miss[i] = -s[i];
			region[i] = -1;
			a[i] = 0; 
			s[i] = 0;
		}       
		else if(s[i] >= m_dim_fl_minus_1[i]) {
			miss[i] = s[i] - m_dim_fl_minus_1[i];
			region[i] = 1;
			assert(m_data.dim(i) >= 2);
			a[i] = m_data.dim(i) -  2; 
			s[i] = 1;
		}
		else {
			region[i] = 0; // now that region is boost::array, it's not initialized
			const std::ptrdiff_t k = std::ptrdiff_t(s[i]); // signed: same value for 0 <= s < dim, cheaper than unsigned<->double
			a[i] = sz(k);
			s[i] -= fl(k);
		}
		assert(s[i] >= 0);
		assert(s[i] <= 1);
		assert(a[i] >= 0);
		assert(a[i]+1 < m_data.dim(i));
	}
	const fl penalty = slope * (miss * m_factor_inv); // FIXME check that inv_factor is correctly initialized and serialized
	assert(penalty > -epsilon_fl);

	const std::ptrdiff_t sy = std::ptrdiff_t(m_data.dim0());
	const std::ptrdiff_t sz_stride = sy * std::ptrdiff_t(m_data.dim1());
	const float* p = &m_data(a[0], a[1], a[2]);

	const fl f000 = fl(p[0]);
	const fl f100 = fl(p[1]);
	const fl f010 = fl(p[sy]);
	const fl f110 = fl(p[sy + 1]);
	const fl f001 = fl(p[sz_stride]);
	const fl f101 = fl(p[sz_stride + 1]);
	const fl f011 = fl(p[sz_stride + sy]);
	const fl f111 = fl(p[sz_stride + sy + 1]);

	const fl x = s[0];
	const fl y = s[1];
	const fl z = s[2];

	const fl mx = 1-x;
	const fl my = 1-y;
	const fl mz = 1-z;

#if defined(__wasm_simd128__)
	if(deriv) {
		// Bit-identical f64x2 SIMD128 evaluation: a = [f, x_g], b = [y_g, z_g], exact ((f*wx)*wy)*wz & 8-corner order.
		const v128_t wx0_a = wasm_f64x2_make(mx, -1.0);
		const v128_t wx1_a = wasm_f64x2_make( x,  1.0);
		const v128_t wx0_b = wasm_f64x2_splat(mx);
		const v128_t wx1_b = wasm_f64x2_splat( x);

		const v128_t wy0_a = wasm_f64x2_splat(my);
		const v128_t wy1_a = wasm_f64x2_splat( y);
		const v128_t wy0_b = wasm_f64x2_make(-1.0, my);
		const v128_t wy1_b = wasm_f64x2_make( 1.0,  y);

		const v128_t wz0_a = wasm_f64x2_splat(mz);
		const v128_t wz1_a = wasm_f64x2_splat( z);
		const v128_t wz0_b = wasm_f64x2_make(mz, -1.0);
		const v128_t wz1_b = wasm_f64x2_make( z,  1.0);

		#define WD_CORNER(fv, wxa, wya, wza, wxb, wyb, wzb) \
			do { \
				const v128_t cf = wasm_f64x2_splat(fv); \
				acc_a = wasm_f64x2_add(acc_a, wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(cf, wxa), wya), wza)); \
				acc_b = wasm_f64x2_add(acc_b, wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(cf, wxb), wyb), wzb)); \
			} while(0)

		const v128_t c000 = wasm_f64x2_splat(f000);
		v128_t acc_a = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(c000, wx0_a), wy0_a), wz0_a);
		v128_t acc_b = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(c000, wx0_b), wy0_b), wz0_b);
		WD_CORNER(f100, wx1_a, wy0_a, wz0_a, wx1_b, wy0_b, wz0_b);
		WD_CORNER(f010, wx0_a, wy1_a, wz0_a, wx0_b, wy1_b, wz0_b);
		WD_CORNER(f110, wx1_a, wy1_a, wz0_a, wx1_b, wy1_b, wz0_b);
		WD_CORNER(f001, wx0_a, wy0_a, wz1_a, wx0_b, wy0_b, wz1_b);
		WD_CORNER(f101, wx1_a, wy0_a, wz1_a, wx1_b, wy0_b, wz1_b);
		WD_CORNER(f011, wx0_a, wy1_a, wz1_a, wx0_b, wy1_b, wz1_b);
		WD_CORNER(f111, wx1_a, wy1_a, wz1_a, wx1_b, wy1_b, wz1_b);
		#undef WD_CORNER

		fl f = wasm_f64x2_extract_lane(acc_a, 0);
		vec gradient(wasm_f64x2_extract_lane(acc_a, 1), wasm_f64x2_extract_lane(acc_b, 0), wasm_f64x2_extract_lane(acc_b, 1));
		curl(f, gradient, v);
		VINA_FOR(i, 3) {
			const fl g_ev = ((region[i] == 0) ? gradient[i] : 0);
			(*deriv)[i] = m_factor[i] * g_ev + slope * region[i];
		}
		return f + penalty;
	}
	else {
		const v128_t wx = wasm_f64x2_make(mx, x);
		const v128_t wy0 = wasm_f64x2_splat(my);
		const v128_t wy1 = wasm_f64x2_splat( y);
		const v128_t wz0 = wasm_f64x2_splat(mz);
		const v128_t wz1 = wasm_f64x2_splat( z);
		const v128_t t0 = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(f000, f100), wx), wy0), wz0);
		const v128_t t1 = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(f010, f110), wx), wy1), wz0);
		const v128_t t2 = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(f001, f101), wx), wy0), wz1);
		const v128_t t3 = wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_mul(wasm_f64x2_make(f011, f111), wx), wy1), wz1);
		fl f = ((((((wasm_f64x2_extract_lane(t0, 0) + wasm_f64x2_extract_lane(t0, 1))
		            + wasm_f64x2_extract_lane(t1, 0)) + wasm_f64x2_extract_lane(t1, 1))
		            + wasm_f64x2_extract_lane(t2, 0)) + wasm_f64x2_extract_lane(t2, 1))
		            + wasm_f64x2_extract_lane(t3, 0)) + wasm_f64x2_extract_lane(t3, 1);
		curl(f, v);
		return f + penalty;
	}
#else
	fl f = 
		f000 *  mx * my * mz  +
		f100 *   x * my * mz  +
		f010 *  mx *  y * mz  + 
		f110 *   x *  y * mz  +
		f001 *  mx * my *  z  +
		f101 *   x * my *  z  +
		f011 *  mx *  y *  z  +
		f111 *   x *  y *  z  ;

	if(deriv) { // valid pointer
		const fl x_g = 
			f000 * (-1)* my * mz  +
			f100 *   1 * my * mz  +
			f010 * (-1)*  y * mz  + 
			f110 *   1 *  y * mz  +
			f001 * (-1)* my *  z  +
			f101 *   1 * my *  z  +
			f011 * (-1)*  y *  z  +
			f111 *   1 *  y *  z  ;


		const fl y_g = 
			f000 *  mx *(-1)* mz  +
			f100 *   x *(-1)* mz  +
			f010 *  mx *  1 * mz  + 
			f110 *   x *  1 * mz  +
			f001 *  mx *(-1)*  z  +
			f101 *   x *(-1)*  z  +
			f011 *  mx *  1 *  z  +
			f111 *   x *  1 *  z  ;


		const fl z_g =  
			f000 *  mx * my *(-1) +
			f100 *   x * my *(-1) +
			f010 *  mx *  y *(-1) + 
			f110 *   x *  y *(-1) +
			f001 *  mx * my *  1  +
			f101 *   x * my *  1  +
			f011 *  mx *  y *  1  +
			f111 *   x *  y *  1  ;

		vec gradient(x_g, y_g, z_g);
		curl(f, gradient, v);
		vec gradient_everywhere;

		VINA_FOR(i, 3) {
			gradient_everywhere[i] = ((region[i] == 0) ? gradient[i] : 0);
			(*deriv)[i] = m_factor[i] * gradient_everywhere[i] + slope * region[i];
		}

		return f + penalty;
	}
	else {
		curl(f, v);
		return f + penalty;
	}
#endif
} 
