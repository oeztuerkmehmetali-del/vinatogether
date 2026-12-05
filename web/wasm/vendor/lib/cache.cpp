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

#include <cstring>
#include "cache.h"

cache::cache(const grid_dims& gd_, fl slope_, atom_type::t atom_typing_used_)
: slope(slope_), gd(gd_), atu(atom_typing_used_), grids(num_atom_types(atom_typing_used_)) {}

void cache::set_map(sz t, const float* data) {
	grid& g = grids[t];
	g.init(gd);
	const sz n = g.m_data.dim0() * g.m_data.dim1() * g.m_data.dim2();
	std::memcpy(&g.m_data(0, 0, 0), data, n * sizeof(float));
}

fl cache::eval(const model& m, fl v) const { // needs m.coords
	fl e = 0;
	sz nat = num_atom_types(atu);
	VINA_FOR(i, m.num_movable_atoms()) {
		sz t = m.atoms[i].get(atu);
		if(t >= nat) continue;
		e += grids[t].evaluate(m.coords[i], slope, v);
	}
	return e;
}

fl cache::eval_deriv(model& m, fl v) const { // needs m.coords, sets m.minus_forces
	fl e = 0;
	sz nat = num_atom_types(atu);
	VINA_FOR(i, m.num_movable_atoms()) {
		sz t = m.atoms[i].get(atu);
		if(t >= nat) { m.minus_forces[i].assign(0); continue; }
		vec deriv;
		e += grids[t].evaluate(m.coords[i], slope, v, deriv);
		m.minus_forces[i] = deriv;
	}
	return e;
}

bool cache::within(const model& m, fl margin) const {
	VINA_FOR(i, m.num_movable_atoms()) {
		if(m.atoms[i].is_hydrogen()) continue;
		const vec& a = m.coords[i];
		VINA_FOR_IN(j, gd)
			if(a[j] < gd[j].begin - margin || a[j] > gd[j].end + margin)
				return false;
	}
	return true;
}
