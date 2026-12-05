// Native harness for the same webdock_api.cpp: wdtest case.bin exhaustiveness seed threads
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iterator>
#include <thread>
#include <vector>
#include <cstring>
#include <string>
extern "C" {
const char* wd_error(); int wd_begin(const double*, double, const int*, int, const char*, const float*, int, const double*, const char*, int, const int*, const int*, const int*, int, int, int, double, int);
double wd_score_pose(const float*); int wd_set_receptor(const float*, const unsigned char*, int, const char*); double wd_intra(const float*); int wd_start(int); int wd_pump(); double wd_progress(); int wd_finish(float*, double*); void wd_end();
}
struct rd { std::vector<char> b; size_t p = 0; template<class T> T get() { T v; memcpy(&v, &b[p], sizeof v); p += sizeof v; return v; } const char* skip(size_t n) { const char* r = &b[p]; p += n; return r; } };
int main(int argc, char** argv) {
	std::ifstream f(argv[1], std::ios::binary); rd r{std::vector<char>(std::istreambuf_iterator<char>(f), {})};
	int exh = atoi(argv[2]), seed = atoi(argv[3]), thr = atoi(argv[4]);
	r.get<int>(); double origin[3]; for(auto& o : origin) o = r.get<double>(); double sp = r.get<double>(); int dims[3]; for(auto& d : dims) d = r.get<int>();
	int nt = r.get<int>(); int nl = r.get<int>(); std::string names(r.skip(nl), nl);
	size_t npts = size_t(dims[0]) * dims[1] * dims[2]; const float* maps = (const float*)r.skip(nt * npts * 4);
	int na = r.get<int>(); const double* xyzq = (const double*)r.skip(na * 32); int al = r.get<int>(); std::string ad(r.skip(al), al);
	int nb = r.get<int>(); const int* bonds = (const int*)r.skip(nb * 8); const int* off = (const int*)r.skip((nb + 1) * 4); const int* moves = (const int*)r.skip(off[nb] * 4);
	auto t0 = std::chrono::steady_clock::now();
	if(wd_begin(origin, sp, dims, nt, names.c_str(), maps, na, xyzq, ad.c_str(), nb, bonds, off, moves, exh, seed, 9, getenv("WD_EARLY") ? atof(getenv("WD_EARLY")) : 0, getenv("WD_WIDE") ? atoi(getenv("WD_WIDE")) : 0)) { printf("ERR %s\n", wd_error()); return 1; }
	int nr = r.get<int>(); const float* rxyz = (const float*)r.skip(size_t(nr) * 12); const unsigned char* rty = (const unsigned char*)r.skip(nr);
	const char* XSN = "C_H\nC_P\nN_P\nN_D\nN_A\nN_DA\nO_P\nO_D\nO_A\nO_DA\nS_P\nP_P\nF_H\nCl_H\nBr_H\nI_H\nMet_D";
	if(!getenv("WD_NOEXACT") && wd_set_receptor(rxyz, rty, nr, XSN)) { printf("ERR %s\n", wd_error()); return 1; }
	std::vector<float> in(3 * na); for(int i = 0; i < na; ++i) for(int d = 0; d < 3; ++d) in[3*i + d] = float(xyzq[4*i + d]);
	printf("score of input pose: %.4f\n", wd_score_pose(in.data()));
	for(int a = 5; a < argc; ++a) { // extra args: PDBQT pose files; score their ATOM coordinates
		std::ifstream pf(argv[a]); std::string ln; std::vector<float> pc;
		while(std::getline(pf, ln)) { if(ln.rfind("ENDMDL", 0) == 0) break; if(ln.rfind("ATOM", 0) == 0 || ln.rfind("HETATM", 0) == 0) for(int d = 0; d < 3; ++d) pc.push_back(std::stof(ln.substr(30 + 8 * d, 8))); }
		if(int(pc.size()) == 3 * na) printf("pose %s score %.4f intra %.4f\n", argv[a], wd_score_pose(pc.data()), wd_intra(pc.data())); else printf("pose %s: %zu atoms\n", argv[a], pc.size() / 3);
	}
	wd_start(thr); while(wd_pump() < exh) {}
	std::vector<float> co(9 * 3 * na); std::vector<double> st(27);
	int n = wd_finish(co.data(), st.data());
	if(n > 0) printf("grid-score of returned pose 1: %.4f\n", wd_score_pose(co.data()));
	for(int i = 0; i < na && n > 0; ++i) printf("XYZ %.3f %.3f %.3f\n", co[3*i], co[3*i+1], co[3*i+2]);
	double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
	if(n < 0) { printf("ERR %s\n", wd_error()); return 1; }
	for(int i = 0; i < n; ++i) printf("%d %9.4f %8.3f %8.3f  c0=%.4f %.4f %.4f\n", i + 1, st[3*i], st[3*i+1], st[3*i+2], co[i*3*na], co[i*3*na+1], co[i*3*na+2]);
	printf("elapsed_ms %.0f\n", ms);
}
