// Test-data tool (NOT part of the product): builds the maps with the ORIGINAL scip-qvina receptor code and
// writes one binary "case" file = exactly the arrays wd_begin takes. Compile against the unmodified qvina tree
// (see ../test/README in build.sh gridgen). Usage: gridgen rec.pdbqt lig.pdbqt cx cy cz sx sy sz out.bin
#include <sstream>
#include <memory>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <atomic>
#include <algorithm>
#include <functional>
#include <map>
#include <set>
#include <iomanip>
#include <boost/optional.hpp>
#include <boost/array.hpp>
#include <boost/lexical_cast.hpp>
#include <boost/random.hpp>
#define private public
#include <fstream>
#include <iostream>
#include <cmath>
#include "model.h"
#include "grid.h"
#include "igrid.h"
#include <cstdio>
#include <fstream>
#include "everything.h"
#include "parse_pdbqt.h"
#include "weighted_terms.h"
#include "precalculate.h"
#undef private
using namespace std;
static const char* XS[] = {"C_H","C_P","N_P","N_D","N_A","N_DA","O_P","O_D","O_A","O_DA","S_P","P_P","F_H","Cl_H","Br_H","I_H","Met_D"};
template<class T> static void put(ostream& o, const T& v) { o.write((const char*)&v, sizeof v); }
int main(int argc, char** argv) {
	if(argc != 10) return 2;
	double c[3] = {atof(argv[3]), atof(argv[4]), atof(argv[5])}, s[3] = {atof(argv[6]), atof(argv[7]), atof(argv[8])};
	const double g = 0.375;
	grid_dims gd;
	for(int i = 0; i < 3; ++i) { gd[i].n = sz(ceil(s[i] / g)); double span = g * gd[i].n; gd[i].begin = c[i] - span / 2; gd[i].end = gd[i].begin + span; }
	model m = parse_receptor_pdbqt(argv[1]);
	m.append(parse_ligand_pdbqt(argv[2]));
	flv w = {-0.035579, -0.005156, 0.840245, -0.035069, -0.587439, 5 * 0.05846 / 0.1 - 1};
	everything t; weighted_terms wt(&t, w); precalculate prec(wt);
	szv types = m.get_movable_atom_types(atom_type::XS);
	const sz nat = num_atom_types(atom_type::XS);
	const fl cut2 = prec.cutoff_sqr();
	int dims[3] = {int(gd[0].n + 1), int(gd[1].n + 1), int(gd[2].n + 1)};
	const size_t npts = size_t(dims[0]) * dims[1] * dims[2];
	std::vector<std::vector<float> > maps(types.size(), std::vector<float>(npts));
	// brute force over receptor atoms (no szv_grid): x fastest, matching array3d's (x,y,z) layout used below
	for(int x = 0; x < dims[0]; ++x) for(int y = 0; y < dims[1]; ++y) for(int z = 0; z < dims[2]; ++z) {
		vec p(gd[0].begin + g * x, gd[1].begin + g * y, gd[2].begin + g * z);
		std::vector<fl> aff(types.size(), 0);
		for(const atom& a : m.grid_atoms) {
			sz t1 = a.get(atom_type::XS); if(t1 >= nat) continue;
			fl r2 = vec_distance_sqr(a.coords, p); if(r2 > cut2) continue;
			for(size_t j = 0; j < types.size(); ++j) aff[j] += prec.eval_fast(triangular_matrix_index_permissive(nat, t1, types[j]), r2);
		}
		for(size_t j = 0; j < types.size(); ++j) maps[j][x + size_t(dims[0]) * (y + size_t(dims[1]) * z)] = float(aff[j]);
	}
	{ fl raw = 0; sz na = m.num_movable_atoms();
		for(sz i = 0; i < na; ++i) { sz t1 = m.atoms[i].get(atom_type::XS); if(t1 >= nat) continue;
			for(const atom& b : m.grid_atoms) { sz t2 = b.get(atom_type::XS); if(t2 >= nat) continue; fl r2 = vec_distance_sqr(m.coords[i], b.coords); if(r2 < cut2) raw += prec.eval_fast(triangular_matrix_index_permissive(nat, t1, t2), r2); } }
		fprintf(stderr, "exact raw inter (no curl) %.4f -> /1.3515 = %.4f ; movable %zu grid_atoms %zu\n", raw, raw / 1.3515, (size_t)na, (size_t)m.grid_atoms.size()); }
	ofstream o(argv[9], ios::binary);
	int magic = 0x57444b31; put(o, magic);
	for(int i = 0; i < 3; ++i) put(o, gd[i].begin);
	put(o, g);
	for(int i = 0; i < 3; ++i) put(o, dims[i]);
	string names; for(sz t2 : types) names += string(names.empty() ? "" : "\n") + XS[t2];
	int nt = int(types.size()); put(o, nt); int nl = int(names.size()); put(o, nl); o.write(names.data(), nl);
	for(auto& mp : maps) o.write((const char*)mp.data(), npts * 4);
	// ligand text -> arrays
	ifstream in(argv[2]); string line; vector<double> xyzq; string ad; vector<int> bonds, off{0}, moves; int natoms = 0;
	vector<int> serial2idx(100000, -1); vector<pair<int,size_t> > stack; vector<vector<int> > bm; vector<pair<int,int> > ab;
	vector<vector<int> > open; 
	while(getline(in, line)) {
		if(line.rfind("ATOM", 0) == 0 || line.rfind("HETATM", 0) == 0) {
			int ser = stoi(line.substr(6, 5)); serial2idx[ser] = natoms++;
			xyzq.push_back(stod(line.substr(30, 8))); xyzq.push_back(stod(line.substr(38, 8))); xyzq.push_back(stod(line.substr(46, 8))); xyzq.push_back(stod(line.substr(70, 6)));
			string ty = line.substr(77); while(!ty.empty() && isspace(ty.back())) ty.pop_back(); while(!ty.empty() && isspace(ty.front())) ty.erase(0, 1);
			ad += (ad.empty() ? "" : "\n") + ty;
			for(auto& v : open) v.push_back(serial2idx[ser]);
		} else if(line.rfind("BRANCH", 0) == 0) {
			int a, b; sscanf(line.c_str() + 6, "%d %d", &a, &b); ab.push_back({a, b}); open.push_back({}); stack.push_back({int(ab.size()) - 1, 0});
		} else if(line.rfind("ENDBRANCH", 0) == 0) { int k = stack.back().first; stack.pop_back(); if(bm.size() < ab.size()) bm.resize(ab.size()); bm[k] = open.back(); open.pop_back(); }
	}
	// axis atoms are serial numbers; the b atom is the first atom of the branch
	put(o, natoms); for(double v : xyzq) put(o, v);
	int al = int(ad.size()); put(o, al); o.write(ad.data(), al);
	int nb = int(ab.size()); put(o, nb);
	for(int k = 0; k < nb; ++k) { int a = serial2idx[ab[k].first], b = serial2idx[ab[k].second]; put(o, a); put(o, b); }
	int acc = 0; put(o, acc); for(int k = 0; k < nb; ++k) { acc += int(bm[k].size()); put(o, acc); }
	for(int k = 0; k < nb; ++k) for(int v : bm[k]) put(o, v);
	{ // receptor atoms (heavy+polar H as the parser keeps them), XS index per atom (255 = not scored)
		int nr = int(m.grid_atoms.size()); put(o, nr);
		for(const atom& a : m.grid_atoms) { float v[3] = {float(a.coords[0]), float(a.coords[1]), float(a.coords[2])}; o.write((const char*)v, 12); }
		for(const atom& a : m.grid_atoms) { sz t = a.get(atom_type::XS); unsigned char b = t < nat ? (unsigned char)t : 255; o.write((const char*)&b, 1); }
	}
	fprintf(stderr, "dims %d %d %d, %d types, %d atoms, %d bonds\n", dims[0], dims[1], dims[2], nt, natoms, nb);
}
