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

//#include <boost/date_time/posix_time/posix_time.hpp> // for time in microseconds
#include <algorithm> // fill, etc

#if 0 // use binary cache
	// for some reason, binary archive gives four huge warnings in VC2008
	#include <boost/archive/binary_oarchive.hpp>
	#include <boost/archive/binary_iarchive.hpp>
	typedef boost::archive::binary_iarchive iarchive;
	typedef boost::archive::binary_oarchive oarchive;
#else // use text cache
	#include <boost/archive/text_oarchive.hpp>
	#include <boost/archive/text_iarchive.hpp>
	typedef boost::archive::text_iarchive iarchive;
	typedef boost::archive::text_oarchive oarchive;
#endif 

#include <boost/serialization/split_member.hpp>
#include <boost/thread/thread.hpp>
#include <boost/atomic.hpp>
#include <boost/filesystem/fstream.hpp>
#include <boost/static_assert.hpp>
#include "cache.h"
#include "file.h"
#include "szv_grid.h"

cache::cache(const std::string& scoring_function_version_, const grid_dims& gd_, fl slope_, atom_type::t atom_typing_used_) 
: scoring_function_version(scoring_function_version_), gd(gd_), slope(slope_), atu(atom_typing_used_), grids(num_atom_types(atom_typing_used_)) {}

#if defined(__x86_64__)
static const bool have_avx2 = __builtin_cpu_supports("avx2");
#endif

fl cache::eval      (const model& m, fl v) const { // needs m.coords
#if defined(__x86_64__)
	if(have_avx2) return eval_avx2(m, v);
#endif
	fl e = 0;
	sz nat = num_atom_types(atu);

	VINA_FOR(i, m.num_movable_atoms()) {
		const atom& a = m.atoms[i];
		sz t = a.get(atu);
		if(t >= nat) continue;
		const grid& g = grids[t];
		assert(g.initialized());
		e += g.evaluate(m.coords[i], slope, v);
	}
	return e;
}

fl cache::eval_deriv(      model& m, fl v) const { // needs m.coords, sets m.minus_forces
#if defined(__x86_64__)
	if(have_avx2) return eval_deriv_avx2(m, v);
#endif
	fl e = 0;
	sz nat = num_atom_types(atu);

	VINA_FOR(i, m.num_movable_atoms()) {
		const atom& a = m.atoms[i];
		sz t = a.get(atu);
		if(t >= nat) { m.minus_forces[i].assign(0); continue; }
		const grid& g = grids[t];
		assert(g.initialized());
		vec deriv;
		e += g.evaluate(m.coords[i], slope, v, deriv);
		m.minus_forces[i] = deriv;
	}
	return e;
}

#if 0 // No longer doing I/O of the cache
void cache::read(const path& p) {
	ifile in(p, std::ios::binary);
	iarchive ar(in);
	ar >> *this;
}

void cache::write(const path& p) const {
	ofile out(p, std::ios::binary);
	oarchive ar(out);
	ar << *this;
}
#endif

template<class Archive>
void cache::save(Archive& ar, const unsigned version) const {
	ar & scoring_function_version;
	ar & gd;
	ar & atu;
	ar & grids;
}

template<class Archive>
void cache::load(Archive& ar, const unsigned version) {
	std::string name_tmp;       ar & name_tmp;       if(name_tmp != scoring_function_version) throw energy_mismatch();
	grid_dims   gd_tmp;         ar &   gd_tmp;       if(!eq(gd_tmp, gd))                    throw grid_dims_mismatch();
	atom_type::t atu_tmp;       ar &  atu_tmp;       if(atu_tmp != atu)                       throw cache_mismatch();

	ar & grids;
}


// Fills the maps for the atom types not yet present. Every grid point is independent, so the result
// does not depend on num_threads. (The former populateparalell/populateChunk pair computed a wrong
// last chunk - total % noOfCpus instead of the remainder - and was never called.)
void cache::populate(const model& m, const precalculate& p, const szv& atom_types_needed, int num_threads) {
	szv needed;
	VINA_FOR_IN(i, atom_types_needed) {
		sz t = atom_types_needed[i];
		if(!grids[t].initialized()) {
			needed.push_back(t);
			grids[t].init(gd);
		}
	}

	if(needed.empty())
		return;

	const sz nat = num_atom_types(atu);
	grid& g = grids[needed.front()];
	const fl cutoff_sqr = p.cutoff_sqr();
	grid_dims gd_reduced = szv_grid_dims(gd);
	const szv_grid ig(m, gd_reduced, cutoff_sqr);

	const sz nx = g.m_data.dim0(), ny = g.m_data.dim1(), nz = g.m_data.dim2();
	const sz rows = ny * nz; // one task = one contiguous x-row (array3d is x-fastest)
	const sz threads = (std::max)(sz(1), (std::min)(sz((std::max)(num_threads, 1)), rows));

	// Compact 32-byte receptor atom table avoids chasing ~88-byte atom structs with bond vectors in the inner grid loop.
	struct compact_atom { fl x, y, z; sz t1; };
	std::vector<compact_atom> catoms(m.grid_atoms.size());
	VINA_FOR_IN(i, m.grid_atoms) {
		const atom& a = m.grid_atoms[i];
		catoms[i] = { a.coords[0], a.coords[1], a.coords[2], a.get(atu) };
	}

	boost::atomic<sz> next_row(0);
	auto fill = [&]() {
		flv affinities(needed.size());
		// tables[t1 * J + j] = the smooth-fast table of (receptor type t1, needed type j): looked up once, not per grid point
		std::vector<const fl*> tables(nat * needed.size());
		VINA_FOR(t1, nat)
			VINA_FOR_IN(j, needed)
				tables[t1 * needed.size() + j] = p.fast_table(triangular_matrix_index_permissive(nat, t1, needed[j])).data();
		const fl factor = p.table_factor();
		const sz J = needed.size();
		std::vector<fl*> gdata(J);
		VINA_FOR(j, J) gdata[j] = &grids[needed[j]].m_data(0, 0, 0);
		while(true) {
			const sz row_idx = next_row++;
			if(row_idx >= rows) return;
			const sz y = row_idx % ny, z = row_idx / ny;
			const sz base = nx * (y + ny * z);
			VINA_FOR(x, nx) {
				std::fill(affinities.begin(), affinities.end(), 0);
				const vec probe_coords = g.index_to_argument(x, y, z);
				const szv& possibilities = ig.possibilities(probe_coords);
				VINA_FOR_IN(possibilities_i, possibilities) {
					const compact_atom& a = catoms[possibilities[possibilities_i]];
					if(a.t1 >= nat) continue;
					const fl dy = a.y - probe_coords[1];
					const fl dz = a.z - probe_coords[2];
					if(dy * dy + dz * dz > cutoff_sqr) continue;
					const fl dx = a.x - probe_coords[0];
					const fl r2 = (dx * dx + dy * dy) + dz * dz;
					if(r2 <= cutoff_sqr) {
						const std::ptrdiff_t idx = std::ptrdiff_t(factor * r2); // same value as eval_fast's sz(), r2 >= 0
						const fl* const* row = &tables[a.t1 * J];
						VINA_FOR(j, J)
							affinities[j] += row[j][idx];
					}
				}
				VINA_FOR(j, J)
					gdata[j][base + x] = affinities[j];
			}
		}
	};

	if(threads == 1) { fill(); return; }
	boost::thread_group group;
	VINA_FOR(w, threads)
		group.create_thread(fill);
	group.join_all();
}
