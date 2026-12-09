// webdock: C API around the scip-qvina (QuickVina 2 fork, Apache-2.0) search core.
// Inputs are plain arrays (GridSet maps, optional receptor atoms, ligand atoms/bonds), never files.
// Search and BFGS refinement run on the interpolated f32 grid maps (*J->ig), followed by exact direct-sum
// receptor-atom rescoring (*J->ex, exact_igrid) when receptor coordinates are supplied via wd_set_receptor.
#include <atomic>
#include <cstdio>
#include <cmath>
#include <cstring>
#include <memory>
#include <sstream>
#include <thread>

#include "cache.h"
#include "curl.h"
#include "terms.h"
#include "coords.h"
#include "current_weights.h"
#include "everything.h"
#include "parallel_mc.h"
#include "parse_error.h"
#include "parse_pdbqt.h"
#include "precalculate.h"
#include "quasi_newton.h"
#include "weighted_terms.h"

#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
#define WD_THREADS 0
#else
#define WD_THREADS 1
#endif

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define WD_API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define WD_API extern "C"
#endif

namespace {

const char* const XS_NAMES[XS_TYPE_SIZE] = {"C_H", "C_P", "N_P", "N_D", "N_A", "N_DA", "O_P", "O_D", "O_A",
	"O_DA", "S_P", "P_P", "F_H", "Cl_H", "Br_H", "I_H", "Met_D"};

struct counter : incrementable {
	std::atomic<unsigned long> n{0};
	void operator++() override { n.fetch_add(1, std::memory_order_relaxed); }
};

// Exact direct-sum inter energy over receptor atoms: the same table lookup (precalculate::eval_fast) and
// per-atom soft cap (curl) as qvina's naive_non_cache, so it is not subject to grid interpolation error.
struct exact_igrid : igrid {
	std::vector<vec> xyz;
	std::vector<sz> types;
	const precalculate* p = nullptr;
	fl eval(const model& m, fl v) const override { return m.eval_inter_exact(xyz, types, *p, v); }
	fl eval_deriv(model&, fl) const override { throw std::runtime_error("exact_igrid has no derivatives"); }
};

struct job {
	exact_igrid* ex = nullptr; // borrowed from persistent S_ex when set
	everything* t = nullptr;   // borrowed from module singleton S_t
	weighted_terms* wt = nullptr;
	precalculate* prec = nullptr;
	cache* ig = nullptr;       // borrowed from persistent S_ig
	std::unique_ptr<model> mp;
	parallel_mc par;
	std::unique_ptr<GlobalOctree> octree;
	bool wide_mode = false;
	std::vector<std::unique_ptr<mc_task> > tasks;
	std::vector<int> order; // order[new index in the synthesized PDBQT] = original atom index
	std::vector<int> pos;   // pos[original atom index] = new index
	vec corner1, corner2;
	sz num_modes = 9;
	counter progress;
	unsigned long total_steps = 1;
	std::atomic<size_t> next{0};
	std::atomic<int32_t> done{0};
	std::atomic<bool> failed{false};
	std::string worker_err;
	std::vector<std::thread> pool;
	bool async = false;
	~job() {
		next.store(tasks.size(), std::memory_order_release);
		for(auto& th : pool) if(th.joinable()) th.join();
	}
};

std::unique_ptr<everything> S_t;
std::unique_ptr<weighted_terms> S_wt;
std::unique_ptr<precalculate> S_prec;
std::unique_ptr<cache> S_ig;
grid_dims S_gd;
bool S_has_gd = false;
std::unique_ptr<exact_igrid> S_ex;

void ensure_prec() {
	if(S_prec) return;
	flv weights = {-0.035579, -0.005156, 0.840245, -0.035069, -0.587439, 5 * 0.05846 / 0.1 - 1};
	S_t.reset(new everything);
	S_wt.reset(new weighted_terms(S_t.get(), weights));
	S_prec.reset(new precalculate(*S_wt));
}

std::unique_ptr<job> J;
std::string last_error;

int fail(const std::string& msg) { last_error = msg; return -1; }

// Synthesizes the PDBQT torsion tree from the flat ligand arrays: bond k rotates the atom set moves[k];
// nested sets are child branches. Throws std::runtime_error on a malformed tree.
std::string build_pdbqt(int natoms, const double* xyzq, const std::vector<std::string>& ad, int nb, const int* bonds,
		const int* off, const int* moves, std::vector<int>& order, std::vector<int>& pos, double shift_out[3]) {
	if(nb < 0 || nb > 256 || natoms < 1 || natoms > 2000) throw std::runtime_error("ligand size or torsion count out of bounds");
	if(nb > 0 && off[0] != 0) throw std::runtime_error("invalid bond moves_off[0]");
	double lo[3] = { 1e300, 1e300, 1e300 }, hi[3] = { -1e300, -1e300, -1e300 };
	for(int a = 0; a < natoms; ++a) {
		if(ad[a].empty() || ad[a].size() > 2) throw std::runtime_error("invalid AutoDock atom type length");
		for(int d = 0; d < 3; ++d) {
			const double c = xyzq[4*a + d];
			if(!std::isfinite(c) || std::abs(c) > 100000.0)
				throw std::runtime_error("ligand coordinate out of allowed range");
			if(c < lo[d]) lo[d] = c;
			if(c > hi[d]) hi[d] = c;
		}
		if(!std::isfinite(xyzq[4*a + 3]) || std::abs(xyzq[4*a + 3]) > 99.999)
			throw std::runtime_error("ligand charge out of PDBQT fixed-column range");
	}
	for(int d = 0; d < 3; ++d) {
		shift_out[d] = (lo[d] < -999.0 || hi[d] > 9999.0) ? std::round(0.5 * (lo[d] + hi[d])) : 0.0;
		if(lo[d] - shift_out[d] < -999.999 || hi[d] - shift_out[d] > 9999.999)
			throw std::runtime_error("ligand coordinate span exceeds PDBQT fixed-column width");
	}
	std::vector<std::vector<char> > in(nb, std::vector<char>(natoms, 0));
	std::vector<int> size(nb, 0);
	for(int k = 0; k < nb; ++k) {
		if(off[k] < 0 || off[k + 1] < off[k] || off[k + 1] - off[k] > natoms)
			throw std::runtime_error("bond moves_off non-monotonic or out of bounds");
		for(int i = off[k]; i < off[k + 1]; ++i) {
			if(moves[i] < 0 || moves[i] >= natoms) throw std::runtime_error("bond moves index out of range");
			in[k][moves[i]] = 1;
		}
		size[k] = off[k + 1] - off[k];
		if(bonds[2*k] < 0 || bonds[2*k] >= natoms || bonds[2*k + 1] < 0 || bonds[2*k + 1] >= natoms || !in[k][bonds[2*k + 1]] || in[k][bonds[2*k]])
			throw std::runtime_error("bond axis inconsistent with its moving set");
	}
	std::vector<int> parent(nb, -1);
	for(int k = 0; k < nb; ++k)
		for(int j = 0; j < nb; ++j) {
			if(j == k || size[j] <= size[k]) continue;
			bool sub = true;
			for(int i = off[k]; i < off[k + 1] && sub; ++i) sub = in[j][moves[i]];
			if(sub && (parent[k] < 0 || size[j] < size[parent[k]])) parent[k] = j;
		}
	std::vector<std::vector<int> > children(nb);
	std::vector<int> top;
	for(int k = 0; k < nb; ++k) (parent[k] < 0 ? top : children[parent[k]]).push_back(k);
	std::vector<char> owned(natoms, 0); // claimed by a branch
	std::vector<int> own_root;
	order.clear();
	std::vector<std::vector<int> > own(nb);
	for(int k = 0; k < nb; ++k) {
		own[k].push_back(bonds[2*k + 1]); // the axis atom comes first
		for(int i = off[k]; i < off[k + 1]; ++i) {
			int a = moves[i];
			if(a == bonds[2*k + 1]) continue;
			bool deeper = false;
			for(int c : children[k]) deeper = deeper || in[c][a];
			if(!deeper) own[k].push_back(a);
		}
		std::sort(own[k].begin() + 1, own[k].end());
	}
	std::vector<char> anymoved(natoms, 0);
	for(int k = 0; k < nb; ++k) for(int i = off[k]; i < off[k + 1]; ++i) anymoved[moves[i]] = 1;
	for(int a = 0; a < natoms; ++a) if(!anymoved[a]) own_root.push_back(a);
	if(own_root.empty()) throw std::runtime_error("ligand has no root atoms");

	std::vector<int> ser(natoms, -1);
	auto layout = [&](auto&& self, int k) -> void {
		for(int a : own[k]) { ser[a] = int(order.size()) + 1; order.push_back(a); }
		for(int c : children[k]) self(self, c);
	};
	for(int a : own_root) { ser[a] = int(order.size()) + 1; order.push_back(a); }
	for(int k : top) layout(layout, k);
	if(int(order.size()) != natoms) throw std::runtime_error("torsion tree does not cover every atom exactly once");

	std::ostringstream out;
	auto atom_line = [&](int a) {
		char buf[128];
		std::snprintf(buf, sizeof buf, "ATOM  %5d %-4s %3s %c%4d    %8.3f%8.3f%8.3f%6.2f%6.2f    %+6.3f %-2s\n", ser[a], ad[a].c_str(),
			"LIG", 'A', 1, xyzq[4*a] - shift_out[0], xyzq[4*a + 1] - shift_out[1], xyzq[4*a + 2] - shift_out[2], 1.0, 0.0, xyzq[4*a + 3], ad[a].c_str());
		out << buf;
	};
	auto emit = [&](auto&& self, int k) -> void {
		char buf[40];
		std::snprintf(buf, sizeof buf, "BRANCH %4d %4d\n", ser[bonds[2*k]], ser[bonds[2*k + 1]]);
		out << buf;
		for(int a : own[k]) atom_line(a);
		for(int c : children[k]) self(self, c);
		std::snprintf(buf, sizeof buf, "ENDBRANCH %4d %4d\n", ser[bonds[2*k]], ser[bonds[2*k + 1]]);
		out << buf;
	};
	out << "ROOT\n";
	for(int a : own_root) atom_line(a);
	out << "ENDROOT\n";
	for(int k : top) emit(emit, k);
	out << "TORSDOF " << nb << "\n";
	pos.assign(natoms, 0);
	for(int i = 0; i < natoms; ++i) pos[order[i]] = i;
	return out.str();
}

void refine_structure(model& m, const precalculate& prec, cache& ig, output_type& out, const vec& cap, sz max_steps, bool use_tried = true) {
	change g(m.get_size());
	quasi_newton qn;
	qn.max_steps = max_steps;
	const fl slope_orig = ig.slope;
	VINA_FOR(p, 5) {
		ig.slope = 100 * std::pow(10.0, 2.0*p);
		qn(m, prec, ig, out, g, cap, NULL, false, use_tried);
		m.set(out.c);
		if(ig.within(m)) break;
	}
	out.coords = m.get_heavy_atom_movable_coords();
	if(!ig.within(m)) out.e = max_fl;
	ig.slope = slope_orig;
}

void run_chain(size_t i) {
	try {
		J->par.run_task(*J->tasks[i], *J->prec, *J->ig, J->corner1, J->corner2, &J->progress, J->octree.get());
	}
	catch(const std::exception& e) {
		if(!J->failed.exchange(true)) J->worker_err = e.what();
	}
	catch(const internal_error& e) {
		if(!J->failed.exchange(true)) J->worker_err = std::string("internal error ") + e.file + ":" + std::to_string(e.line);
	}
	catch(...) {
		if(!J->failed.exchange(true)) J->worker_err = "unknown worker error";
	}
	const int32_t d = J->done.fetch_add(1, std::memory_order_release) + 1;
#if defined(__EMSCRIPTEN_PTHREADS__)
	if(size_t(d) >= J->tasks.size())
		__builtin_wasm_memory_atomic_notify(reinterpret_cast<int*>(&J->done), 1);
#else
	(void)d;
#endif
}

void worker() {
	for(size_t i; !J->failed.load(std::memory_order_relaxed) && (i = J->next.fetch_add(1)) < J->tasks.size();) run_chain(i);
}

int load_grids(const double* origin, double spacing, const int* dims, int ntypes, const char* type_names, const float* maps, bool reset_if_diff) {
	if(!std::isfinite(spacing) || !(spacing > 0)) return fail("grid spacing must be finite and > 0");
	grid_dims gd;
	uint64_t npts64 = 1;
	for(int i = 0; i < 3; ++i) {
		if(dims[i] < 2 || dims[i] > 1024 || !std::isfinite(origin[i])) return fail("grid needs 2..1024 points per axis and finite origin");
		npts64 *= uint64_t(dims[i]);
		gd[i].n = sz(dims[i] - 1);
		gd[i].begin = origin[i];
		gd[i].end = origin[i] + spacing * gd[i].n;
	}
	if(ntypes < 0 || ntypes > int(XS_TYPE_SIZE) || npts64 * uint64_t(std::max(1, ntypes)) > (1ULL << 28))
		return fail("grid dimensions exceed maximum safe Wasm allocation");
	bool same = S_has_gd && S_ig;
	if(same) {
		for(int i = 0; i < 3; ++i)
			if(S_gd[i].n != gd[i].n || S_gd[i].begin != gd[i].begin || S_gd[i].end != gd[i].end) { same = false; break; }
	}
	if(!same || !reset_if_diff) {
		if(!same) {
			S_ig.reset(new cache(gd, 1e6, atom_type::XS));
			S_gd = gd;
			S_has_gd = true;
		}
	}
	S_ig->slope = 1e6;
	if(maps && ntypes > 0) {
		const size_t npts = size_t(dims[0]) * dims[1] * dims[2];
		std::istringstream names(type_names);
		std::string nm;
		for(int i = 0; i < ntypes && std::getline(names, nm, '\n'); ++i) {
			int t = -1;
			for(int x = 0; x < int(XS_TYPE_SIZE); ++x) if(nm == XS_NAMES[x]) t = x;
			if(t < 0) return fail("unknown grid type name: " + nm);
			S_ig->set_map(t, maps + size_t(i) * npts);
		}
	}
	return 0;
}

} // namespace

WD_API const char* wd_error() { return last_error.c_str(); }

// Persistent receptor grid upload: preserves already-loaded atom-type maps for the same box geometry,
// so multi-ligand screening uploads each XS map once instead of copying 5-280 MB per ligand.
WD_API int wd_set_grids(const double* origin, double spacing, const int* dims, int ntypes, const char* type_names, const float* maps) {
	try {
		return load_grids(origin, spacing, dims, ntypes, type_names, maps, true);
	}
	catch(const std::exception& e) { return fail(e.what()); }
	catch(const internal_error& e) { return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { return fail("wd_set_grids failed"); }
}

// Address of the current job's atomic int32 `done` counter (for JS Atomics.waitAsync wakeup).
WD_API int* wd_done_ptr() { return J ? reinterpret_cast<int*>(&J->done) : nullptr; }

// origin[3] A, spacing A, dims[3] points per axis, type_names '\n'-separated XS names (one per map),
// maps = ntypes * dims0*dims1*dims2 f32 (or NULL to reuse persistent grids from wd_set_grids),
// xyzq = natoms * {x,y,z,charge}, ad_types '\n'-separated AutoDock names,
// bonds = nb * {a,b}, moves_off nb+1 offsets into moves. Returns 0, or -1 and wd_error().
WD_API int wd_begin(const double* origin, double spacing, const int* dims, int ntypes, const char* type_names, const float* maps,
		int natoms, const double* xyzq, const char* ad_types, int nb, const int* bonds, const int* moves_off, const int* moves,
		int exhaustiveness, int seed, int num_modes, double quick_share, int wide_mode) {
	try {
		ensure_prec();
		J.reset();
		if(!origin || !dims || !type_names || !xyzq || !ad_types || (nb > 0 && (!bonds || !moves_off || !moves)))
			return fail("null pointer passed to wd_begin");
		if(natoms < 1 || natoms > 2000 || nb < 0 || nb > 256 || exhaustiveness < 1 || exhaustiveness > 512 || num_modes < 1 || num_modes > 100)
			return fail("natoms, torsions, exhaustiveness, or numModes out of bounds");
		std::unique_ptr<job> nj(new job);
		if(load_grids(origin, spacing, dims, ntypes, type_names, maps, true) != 0) return -1;
		nj->corner1 = vec(S_gd[0].begin, S_gd[1].begin, S_gd[2].begin);
		nj->corner2 = vec(S_gd[0].end, S_gd[1].end, S_gd[2].end);
		nj->ig = S_ig.get();
		nj->t = S_t.get();
		nj->wt = S_wt.get();
		nj->prec = S_prec.get();
		nj->ex = S_ex.get();
		std::vector<std::string> ad;
		std::string nm;
		std::istringstream adn(ad_types);
		while(std::getline(adn, nm, '\n')) ad.push_back(nm);
		if(int(ad.size()) != natoms) return fail("ad_types count != natoms");
		double shift[3] = { 0.0, 0.0, 0.0 };
		std::istringstream pdbqt(build_pdbqt(natoms, xyzq, ad, nb, bonds, moves_off, moves, nj->order, nj->pos, shift));
		nj->mp.reset(new model(parse_ligand_buffer(pdbqt.str())));
		(*nj->mp).set((*nj->mp).get_initial_conf()); // coords = the parsed ones
		// The PDBQT parser reorders atoms (branch atoms follow their parent atom), so the layout order from
		// build_pdbqt is not the model order. Recover the true mapping from the (3-decimal) coordinates and AD type.
		{
			const sz nm = (*nj->mp).num_movable_atoms();
			if(int(nm) != natoms) return fail("parsed ligand has a different atom count");
			vecv pc = (*nj->mp).get_ligand_coords();
			std::vector<char> used(natoms, 0);
			for(int i = 0; i < natoms; ++i) {
				const sz m_ad = (*nj->mp).movable_atom(i).ad;
				int hit = -1;
				for(int a = 0; a < natoms; ++a) {
					if(used[a]) continue;
					const std::string& tname = (ad[a] == "Se") ? std::string("S") : ad[a];
					const sz a_ad = string_to_ad_type(tname);
					if(a_ad != m_ad) continue;
					if(std::abs(pc[i][0] - (xyzq[4*a] - shift[0])) < 6e-4 && std::abs(pc[i][1] - (xyzq[4*a + 1] - shift[1])) < 6e-4 && std::abs(pc[i][2] - (xyzq[4*a + 2] - shift[2])) < 6e-4) { hit = a; break; }
				}
				if(hit < 0) return fail("could not map parsed ligand atoms to the input (duplicate or unmatched coordinates)");
				used[hit] = 1; nj->order[i] = hit; nj->pos[hit] = i;
			}
		}
		VINA_CHECK(int((*nj->mp).num_movable_atoms()) == natoms);
		for(sz i = 0; i < (*nj->mp).num_movable_atoms(); ++i) { // every heavy atom needs its map
			const sz t = (*nj->mp).movable_atom(i).get(atom_type::XS);
			if(t < XS_TYPE_SIZE && !nj->ig->has_map(t))
				return fail(std::string("grid has no map for ligand atom type ") + XS_NAMES[t] + " (atom " + std::to_string(nj->pos.empty() ? 0 : nj->order[i]) + ")");
		}
		// precalculate/weighted_terms are module-level singletons (initialized by ensure_prec)
		sz heuristic = (*nj->mp).num_movable_atoms() + 10 * (*nj->mp).get_size().num_degrees_of_freedom();
		nj->par.mc.num_steps = unsigned(70 * 3 * (50 + heuristic) / 2);
		nj->par.mc.ssd_par.evals = unsigned((25 + (*nj->mp).num_movable_atoms()) / 3);
		nj->par.mc.min_rmsd = 1.0;
		nj->par.mc.num_saved_mins = 20;
		nj->par.mc.hunt_cap = vec(10, 10, 10);
		// quick version: stop a chain after quick_share * its own step budget without a new best (0 = off = qvina as-is)
		nj->par.mc.early_stop_steps = quick_share > 0 ? unsigned(std::max(1.0, quick_share * nj->par.mc.num_steps)) : 0;
		nj->wide_mode = wide_mode != 0;
		nj->par.num_tasks = exhaustiveness;
		nj->num_modes = num_modes;
		nj->total_steps = (unsigned long)(nj->par.mc.num_steps) * exhaustiveness;
		rng master(static_cast<rng::result_type>(seed));
		nj->tasks = nj->par.make_tasks((*nj->mp), master);
		J = std::move(nj);
		return 0;
	}
	catch(const std::exception& e) { J.reset(); return fail(e.what()); }
	catch(const parse_error& e) { J.reset(); return fail("internal PDBQT: line " + std::to_string(e.line) + ": " + e.reason); }
	catch(const internal_error& e) { J.reset(); return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { J.reset(); return fail("wd_begin failed"); }
}

// Optional receptor atoms (xyz 3*n f32, types = index into '\n'-separated type_names, 255 = unscored) for exact
// rescoring in wd_score_pose and wd_finish. Persists across ligands; pass n < 0 to clear. Returns 0 or -1.
WD_API int wd_set_receptor(const float* xyz, const unsigned char* types, int n, const char* type_names) {
	try {
		ensure_prec();
		if(n < 0) {
			S_ex.reset();
			if(J) J->ex = nullptr;
			return 0;
		}
		if(n > 500000) return fail("receptor atom count exceeds 500,000 limit");
		if(!type_names || (n > 0 && (!xyz || !types))) return fail("null pointer passed to wd_set_receptor");
		std::vector<sz> map;
		std::istringstream names(type_names);
		std::string nm;
		while(std::getline(names, nm, '\n')) {
			sz t = XS_TYPE_SIZE;
			for(int x = 0; x < int(XS_TYPE_SIZE); ++x) if(nm == XS_NAMES[x]) t = x;
			map.push_back(t);
		}
		S_ex.reset(new exact_igrid);
		S_ex->p = S_prec.get();
		S_ex->xyz.reserve(size_t(n));
		S_ex->types.reserve(size_t(n));
		for(int i = 0; i < n; ++i) {
			S_ex->xyz.push_back(vec(xyz[3*i], xyz[3*i + 1], xyz[3*i + 2]));
			S_ex->types.push_back(types[i] < map.size() ? map[types[i]] : XS_TYPE_SIZE);
		}
		if(J) J->ex = S_ex.get();
		return 0;
	}
	catch(const std::exception& e) { return fail(e.what()); }
	catch(const internal_error& e) { return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { return fail("wd_set_receptor failed"); }
}

// Intramolecular ligand pair energy (qvina's eval_intramolecular terms, curled) of coordinates in original atom order.
WD_API double wd_intra(const float* coords) {
	try {
		if(!J || !J->mp || !J->prec) { last_error = "no active job"; return 1e30; }
		vecv c(J->pos.size());
		for(size_t i = 0; i < c.size(); ++i) { const int o = J->order[i]; c[i] = vec(coords[3*o], coords[3*o + 1], coords[3*o + 2]); }
		(*J->mp).set_ligand_coords(c);
		return (*J->mp).intra_of_coords(*J->prec, vec(1000, 1000, 1000));
	}
	catch(...) { last_error = "intra failed"; return 1e30; }
}

// Score of the coordinates (3*natoms, original atom order) as given: sum of map values, divided by the
// rotatable-bond term, the same quantity as vina --score_only without a receptor.
WD_API double wd_score_pose(const float* coords) {
	try {
		if(!J || !J->mp || !J->wt || (!J->ex && !J->ig)) { last_error = "no active job"; return 1e30; }
		vecv c(J->pos.size());
		for(size_t i = 0; i < c.size(); ++i) {
			const int o = J->order[i];
			c[i] = vec(coords[3*o], coords[3*o + 1], coords[3*o + 2]);
		}
		(*J->mp).set_ligand_coords(c);
		const fl e = J->ex ? J->ex->eval((*J->mp), 1000) : J->ig->eval((*J->mp), 1000);
		return J->wt->conf_independent((*J->mp), e); // inter terms with exact Vina num_tors divisor, matching qvina --score_only
	}
	catch(...) { last_error = "scoring failed"; return 1e30; }
}

// Starts the chains on `threads` std::threads and returns at once (pthread builds). With threads <= 1 or
// without pthreads nothing starts; wd_pump then runs one chain per call on the calling thread.
WD_API int wd_start(int threads) {
	try {
		if(!J || !J->mp || !J->ig || !J->prec) return fail("no active job");
		J->async = WD_THREADS && threads > 1;
		if(J->wide_mode) {
			const vec center = fl(0.5) * (J->corner1 + J->corner2);
			const vec span = J->corner2 - J->corner1;
			J->octree.reset(new GlobalOctree(
				Vec3(float(center[0]), float(center[1]), float(center[2])),
				Vec3(float(span[0]),   float(span[1]),   float(span[2])),
				J->async));
		}
		if(!J->async) return 0;
		const size_t n = std::min<size_t>(size_t(std::min(threads, 32)), J->tasks.size());
		for(size_t i = 0; i < n; ++i) J->pool.emplace_back(worker);
		return 0;
	}
	catch(const std::exception& e) { return fail(e.what()); }
	catch(const internal_error& e) { return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { return fail("wd_start failed"); }
}

WD_API int wd_pump() {
	try {
		if(!J || !J->mp || !J->ig || !J->prec) return fail("no active job");
		if(!J->async) {
			const size_t i = J->next.fetch_add(1);
			if(i < J->tasks.size()) run_chain(i);
		}
		if(J->failed.load(std::memory_order_acquire)) return fail(J->worker_err.empty() ? "worker failed" : J->worker_err);
		return int(J->done.load());
	}
	catch(const std::exception& e) { return fail(e.what()); }
	catch(const internal_error& e) { return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { return fail("wd_pump failed"); }
}

WD_API double wd_progress() {
	if(!J || J->tasks.empty() || J->total_steps == 0) return 0.0;
	const double steps = double(J->progress.n.load(std::memory_order_relaxed)) / double(J->total_steps);
	const double chains = double(J->done.load()) / double(J->tasks.size()); // early-stopped chains never fill the step count
	return (std::min)(1.0, (std::max)(steps, chains));
}

// Joins, merges, refines. Writes coords (npose * 3 * natoms f32, original atom order) and per pose
// {affinity, rmsd l.b., rmsd u.b.}; returns the pose count or -1.
WD_API int wd_finish(float* coords_out, double* stats_out) {
	try {
		if(!J || !J->mp || !J->ig || !J->prec) return fail("no active job");
		for(auto& th : J->pool) if(th.joinable()) th.join();
		J->pool.clear();
		if(J->failed.load(std::memory_order_acquire)) return fail(J->worker_err.empty() ? "worker failed" : J->worker_err);
		const precalculate& prec = *J->prec;
		const vec authentic_v(1000, 1000, 1000);
		model& m = (*J->mp);
		output_container out_cont;
		J->par.merge(J->tasks, out_cont);
		VINA_FOR_IN(i, out_cont)
			refine_structure(m, prec, *J->ig, out_cont[i], authentic_v, J->par.mc.ssd_par.evals, !J->wide_mode);
		if(out_cont.empty()) return 0;
		if(J->ex) {
			// Evaluate exact total energy first so best_intra comes from the true exact-best pose (matching Vina & shared.ts).
			VINA_FOR_IN(i, out_cont)
				if(not_max(out_cont[i].e))
					out_cont[i].e = m.eval(prec, *J->ex, authentic_v, out_cont[i].c);
			out_cont.sort();
			const fl best_intra = m.eval_intramolecular(prec, authentic_v, out_cont[0].c);
			VINA_FOR_IN(i, out_cont)
				if(not_max(out_cont[i].e))
					out_cont[i].e = J->wt->conf_independent(m, out_cont[i].e - best_intra);
		} else {
			out_cont.sort();
			const fl best_intra = m.eval_intramolecular(prec, authentic_v, out_cont[0].c);
			VINA_FOR_IN(i, out_cont)
				if(not_max(out_cont[i].e))
					out_cont[i].e = m.eval_adjusted(*J->wt, prec, *J->ig, authentic_v, out_cont[i].c, best_intra);
		}
		out_cont.sort();
		output_container uniq;
		VINA_FOR_IN(i, out_cont) add_to_output_container(uniq, out_cont[i], 1, out_cont.size());
		model best = m;
		best.set(uniq.front().c);
		const sz natoms = J->pos.size();
		int count = 0;
		VINA_FOR_IN(i, uniq) {
			if(count >= int(J->num_modes) || !not_max(uniq[i].e) || uniq[i].e > uniq[0].e + 3.0) break;
			m.set(uniq[i].c);
			stats_out[3*count] = uniq[i].e;
			stats_out[3*count + 1] = m.rmsd_lower_bound(best);
			stats_out[3*count + 2] = m.rmsd_upper_bound(best);
			const vecv lc = m.get_ligand_coords();
			for(sz a = 0; a < natoms; ++a) {
				const vec& p = lc[J->pos[a]];
				for(int d = 0; d < 3; ++d) coords_out[size_t(count) * 3 * natoms + 3*a + d] = float(p[d]);
			}
			++count;
		}
		return count;
	}
	catch(const std::exception& e) { return fail(e.what()); }
	catch(const internal_error& e) { return fail(std::string("internal error ") + e.file + ":" + std::to_string(e.line)); }
	catch(...) { return fail("wd_finish failed"); }
}

WD_API void wd_end() { J.reset(); }
