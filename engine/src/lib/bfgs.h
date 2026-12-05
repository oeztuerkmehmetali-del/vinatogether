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

#ifndef VINA_BFGS_H
#define VINA_BFGS_H

#include "matrix.h"
#include "visited.h"

typedef triangular_matrix<fl> flmat;

// Contiguous n x n symmetric Hessian scratch + reusable Conf/Change buffers so bfgs() performs zero heap allocations per step.
template<typename Conf, typename Change>
struct bfgs_scratch {
	sz n;
	flv h;          // n * n symmetric matrix, row-major
	Change g_new, g_orig, p, y, minus_hy;
	Conf x_new, x_orig;
	flv v_scr, pv, hy;
	bfgs_scratch(const Conf& x, const Change& g)
		: n(g.num_floats()), h(n * n, 0), g_new(g), g_orig(g), p(g), y(g), minus_hy(g),
		  x_new(x), x_orig(x), v_scr(n), pv(n), hy(n) {}
};

// change::operator() walks the ligand/torsion structure on every call; the O(n^2) loops below read from a flat copy instead (same values, same order)
template<typename Change>
inline void flat_fill(const Change& c, flv& v) { // v is caller-owned scratch of the right size: no per-call allocation
	VINA_FOR_IN(i, v) v[i] = c(i);
}

template<typename Change>
inline void minus_mat_vec_product(const flv& h, sz n, const Change& in, Change& out, flv& v) {
	flat_fill(in, v);
	const fl* vp = v.data();
	VINA_FOR(i, n) {
		const fl* row = h.data() + i * n;
		fl sum = 0;
		VINA_FOR(j, n)
			sum += row[j] * vp[j];
		out(i) = -sum;
	}
}

template<typename Change>
inline fl scalar_product(const Change& a, const Change& b, sz n) {
	fl tmp = 0;
	VINA_FOR(i, n)
		tmp += a(i) * b(i);
	return tmp;
}

template<typename Change>
inline bool bfgs_update(flv& h, sz n, const Change& p, const Change& y, const fl alpha, Change& minus_hy, flv& pv, flv& hy, flv& v) {
	const fl yp  = scalar_product(y, p, n);
	if(alpha * yp < epsilon_fl) return false; // FIXME?
	minus_mat_vec_product(h, n, y, minus_hy, v); // minus_hy is fully overwritten
	const fl yhy = - scalar_product(y, minus_hy, n);
	const fl r = 1 / (alpha * yp); // 1 / (s^T * y) , where s = alpha * p // FIXME   ... < epsilon
	flat_fill(p, pv);
	flat_fill(minus_hy, hy);
	const fl ar = alpha * r;
	const fl c2 = alpha * alpha * (r*r * yhy + r);
	VINA_FOR(i, n) {
		const fl hyi = hy[i], pvi = pv[i];
		fl* row_i = h.data() + i * n;
		VINA_RANGE(j, i, n) { // includes i
			const fl delta = ar * (hyi * pv[j] + hy[j] * pvi) + c2 * pvi * pv[j];
			row_i[j] += delta;
			if(j != i) h[j * n + i] += delta;
		}
	}
	return true;
}

template<typename F, typename Conf, typename Change>
fl line_search(F& f, sz n, const Conf& x, const Change& g, const fl f0, const Change& p, Conf& x_new, Change& g_new, fl& f1) { // returns alpha
	const fl c0 = 0.0001;
	const unsigned max_trials = 10;
	const fl multiplier = 0.5;
	fl alpha = 1;

	const fl pg = scalar_product(p, g, n);

	VINA_U_FOR(trial, max_trials) {
		x_new = x; x_new.increment(p, alpha);//x(k+1) = x(k) + delta x (k)
		// energy-only trials: the derivative is only needed at the point that is kept (first trial, last trial, or the accepted one)
		const bool need_deriv = (trial == 0) || (trial + 1 == max_trials);
		f1 = need_deriv ? f(x_new, g_new) : f.energy(x_new);
		if(f1 - f0 < c0 * alpha * pg) { // FIXME check - div by norm(p) ? no?
			if(!need_deriv) f1 = f(x_new, g_new);
			break;
		}
		alpha *= multiplier;
	}
	return alpha;
}

inline void set_diagonal(flv& h, sz n, fl x) {
	VINA_FOR(i, n)
		h[i * n + i] = x;
}

template<typename Change>
inline void subtract_change(Change& b, const Change& a, sz n) { // b -= a
	VINA_FOR(i, n)
		b(i) -= a(i);
}

//the calling function was
//void quasi_newton::operator()(model& m, const precalculate& p, const igrid& ig, output_type& out, change& g, const vec& v) const { // g must have correct size
//	quasi_newton_aux aux(&m, &p, &ig, v);
//	fl res = bfgs(aux, out.c, g, max_steps, average_required_improvement, 10);
//	out.e = res;
//}
//// N.B. y = individual numbers, f = function= y(x), g = delta f = first order derivative
template<typename F, typename Conf, typename Change>
fl bfgs_with_scratch(F& f, Conf& x, Change& g, const unsigned max_steps, const fl average_required_improvement, const sz over,
        bfgs_scratch<Conf, Change>& ws, GlobalOctree* octree = NULL, bool global = true, bool use_tried = true) { // x is I/O, final value is returned

	const sz n = ws.n;

	fl f0 = f(x, g); //evaluate the derivative of conf x in change g, and returns the the function value in f0

	if (use_tried) {
		if (octree) {
			const int ret = octree->interesting(x, f0, g, f.m->tried.oct_scratch);
			if (ret >= 0 && f.m->tried.interesting_w(x, f0, g, ret) >= 0) {
				return f0;
			}
		} else {
			if (!(f.m->tried.interesting(x, f0, g))) {
				return f0;
			}
		}
		f.m->tried.add(x, f0, g);
	}

	std::fill(ws.h.begin(), ws.h.end(), fl(0));
	set_diagonal(ws.h, n, 1);

	fl f_orig = f0;
	ws.g_orig = g;
	ws.x_orig = x;

	VINA_U_FOR(step, max_steps) {
		minus_mat_vec_product(ws.h, n, g, ws.p, ws.v_scr);//find and fill direction p
		fl f1 = 0;
		const fl alpha = line_search(f, n, x, g, f0, ws.p, ws.x_new, ws.g_new, f1);//find amplitudes of change vector and update from p to f1
		ws.y = ws.g_new; subtract_change(ws.y, g, n);//y(k) = del f(x(k+1)) - del f(x(k))

		f0 = f1;
		x = ws.x_new;
		g = ws.g_new; // ?
		if(!(std::sqrt(scalar_product(g, g, n)) >= 1e-5)) break; // breaks for nans too // FIXME !!?? 

		if(step == 0) {
			const fl yy = scalar_product(ws.y, ws.y, n);
			if(std::abs(yy) > epsilon_fl)
				set_diagonal(ws.h, n, alpha * scalar_product(ws.y, ws.p, n) / yy);
  	 	}

		bfgs_update(ws.h, n, ws.p, ws.y, alpha, ws.minus_hy, ws.pv, ws.hy, ws.v_scr);//updates h only
		if (use_tried)
			f.m->tried.add(x, f0, g);
 	}
	if (octree && !global)
		octree->add(x, f0, g);
	if(!(f0 <= f_orig)) { // succeeds for nans too
		f0 = f_orig;
		x = ws.x_orig;
		g = ws.g_orig;
	}

	return f0;
}

template<typename F, typename Conf, typename Change>
fl bfgs(F& f, Conf& x, Change& g, const unsigned max_steps, const fl average_required_improvement, const sz over,
        GlobalOctree* octree = NULL, bool global = true, bool use_tried = true) {
	bfgs_scratch<Conf, Change> ws(x, g);
	return bfgs_with_scratch(f, x, g, max_steps, average_required_improvement, over, ws, octree, global, use_tried);
}

#endif
