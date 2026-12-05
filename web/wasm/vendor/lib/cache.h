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

#ifndef VINA_CACHE_H
#define VINA_CACHE_H

#include "igrid.h"
#include "grid.h"
#include "model.h"

// webdock: the maps are not computed from a receptor, they are loaded from f32 arrays (GridSet).
struct cache : public igrid {
	cache(const grid_dims& gd_, fl slope_, atom_type::t atom_typing_used_);
	fl eval      (const model& m, fl v) const; // needs m.coords
	fl eval_deriv(      model& m, fl v) const; // needs m.coords, sets m.minus_forces
	fl eval_energy_only(model& m, fl v) const { return eval(m, v); }
	// data: (n+1)^3 values, x fastest; one map per atom type index
	void set_map(sz t, const float* data);
	bool has_map(sz t) const { return grids[t].initialized(); }
	bool within(const model& m, fl margin = 0.0001) const; // heavy movable atoms inside the box
	fl slope; // out-of-box penalty, refine_structure raises it step by step
private:
	grid_dims gd;
	atom_type::t atu;
	std::vector<grid> grids;
};

#endif
