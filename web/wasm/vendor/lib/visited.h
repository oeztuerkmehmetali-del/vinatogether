/*
   Copyright 2026 Mehmet Ali Ozturk and Simon J. Elsasser (University of Freiburg).
   Ported and lock-striped from QuickVina 2 / QuickVina-W (Alhossary et al., 2015;
   Hassan et al., 2017; Apache License, Version 2.0).
   Licensed under the Apache License, Version 2.0 (see ../../../../engine/LICENSE).
*/
#ifndef VISITED_H
#define VISITED_H

#include <stdio.h>
#include <math.h>
#include <stdint.h>
#include <vector>
#include <algorithm>
#include <atomic>
#include "conf.h"
#include "common.h"

#if defined(__EMSCRIPTEN__) && !defined(__EMSCRIPTEN_PTHREADS__)
#define QVINA_HAS_THREADS 0
#else
#define QVINA_HAS_THREADS 1
#include <mutex>
#endif

struct Vec3 {
	float x, y, z;
	Vec3() : x(0), y(0), z(0) {}
	Vec3(float _x, float _y, float _z) : x(_x), y(_y), z(_z) {}
	Vec3 operator+(const Vec3& r) const { return Vec3(x + r.x, y + r.y, z + r.z); }
	Vec3 operator-(const Vec3& r) const { return Vec3(x - r.x, y - r.y, z - r.z); }
	Vec3 operator/(float r) const { return Vec3(x / r, y / r, z / r); }
	bool operator<(const Vec3& o) const { return x < o.x && y < o.y && z < o.z; }
};

struct ele_meta {
	double f;
	uint64_t d_zero;
	uint64_t d_positive;
	int32_t next; // used by GlobalOctree intrusive leaf list
};

inline void encode_deriv_bits(const double* d, int n, uint64_t& d_zero, uint64_t& d_positive) {
	d_zero = 0;
	d_positive = 0;
	const int lim = (n < 64) ? n : 64;
	for (int i = 0; i < lim; ++i) {
		const uint64_t bit = 1ULL << i;
		if (d[i] == 0.0)
			d_zero |= bit;
		else if (d[i] > 0.0)
			d_positive |= bit;
	}
}

inline bool check_entry_fast(const double* ex, double ef, uint64_t ez, uint64_t ep,
                             const double* now_x, double now_f,
                             uint64_t now_zero, uint64_t now_pos, uint64_t var_mask, int n) {
	const bool newYBigger = (now_f - ef) > 0.0;
	if (n <= 64) {
		uint64_t mask = (~(ez | now_zero)) & (~(ep ^ now_pos)) & var_mask;
		const uint64_t want_x_bigger = newYBigger ? (~now_pos) : now_pos;
		while (mask) {
			const int i = __builtin_ctzll(mask);
			mask &= mask - 1;
			const bool newXBigger = (now_x[i] - ex[i]) > 0.0;
			if (newXBigger != (((want_x_bigger >> i) & 1ULL) != 0))
				return false;
		}
		return true;
	}
	// Fallback for n > 64 (rare: >58 rotatable bonds): 64-bit gradient mask does not cover DOFs >= 64,
	// so return true conservatively (interesting_w returns -1 => DO run BFGS when higher-index DOFs may disagree).
	return true;
}

struct OctreeHit {
	double dist;
	int32_t idx;
};

struct OctreeRemHit {
	double dist;
	int32_t pos;
	int32_t idx;
};

struct OctreeScratch {
	std::vector<double> conf_v;
	std::vector<double> change_v;
	std::vector<OctreeHit> hits;
	std::vector<uint8_t> not_checked;
	std::vector<OctreeRemHit> rem;
};

// Thread-safe, leak-free, flat-arena GlobalOctree matching QuickVina-W's spatial history buffer.
// Readers (99.5%+ of calls) acquire only a thread-local cache-line mutex (zero cross-core atomic bouncing);
// rare writers (<0.5% of calls) acquire all active slot mutexes in order.
class GlobalOctree {
public:
	static constexpr float CUTOFF = 5.0f;
	static constexpr int MAX_FRUITS = 8;
	static constexpr int NUM_SLOTS = 64;

	GlobalOctree(const Vec3& origin, const Vec3& halfDimension, bool multi_threaded);

	int interesting(conf& x, double f, change& g, OctreeScratch& scratch) const;
	bool add(conf& conf_v, double f, change& change_v);

	size_t point_count() const { return meta.size(); }

private:
	struct Node {
		Vec3 origin;
		Vec3 halfDimension;
		int32_t children[8];
		int32_t head;
		int32_t tail;
		int32_t count;
		bool internal;
		bool terminal;

		Node(const Vec3& o, const Vec3& hd, bool term)
			: origin(o), halfDimension(hd), head(-1), tail(-1), count(0), internal(false), terminal(term) {
			for (int i = 0; i < 8; ++i) children[i] = -1;
		}
	};

#if QVINA_HAS_THREADS
	struct alignas(64) LockSlot {
		mutable std::mutex mtx;
	};
	LockSlot slots[NUM_SLOTS];
	static int thread_slot() {
		static std::atomic<int> next_slot{0};
		thread_local int slot = next_slot.fetch_add(1, std::memory_order_relaxed) & (NUM_SLOTS - 1);
		return slot;
	}
#endif

	bool multi_threaded_;
	std::atomic<size_t> count_atomic_;
	int n_variable_;
	std::vector<Node> nodes_;
	std::vector<double> coords_;
	std::vector<ele_meta> meta;

	inline int get_octant(const Node& node, const double* pt) const {
		int oct = 0;
		if (pt[0] >= node.origin.x) oct |= 1;
		if (pt[1] >= node.origin.y) oct |= 2;
		if (pt[2] >= node.origin.z) oct |= 4;
		return oct;
	}

	void insert_into_node(int32_t node_idx, int32_t pt_idx);
};

struct visited {
	std::vector<double> coords; // flat storage: entry i occupies [i * n_variable, (i+1) * n_variable)
	std::vector<ele_meta> meta;
	std::vector<double> scratch_x, scratch_d;
	std::vector<double> scratch_dist;
	std::vector<uint8_t> scratch_not_picked;
	std::vector<int32_t> scratch_order;
	OctreeScratch oct_scratch;
	int n_variable;
	int p;
	bool full;

	inline int get_maxCheck() const {
		return 4 * n_variable;
	}

	inline int get_maxSize() const {
		return 5 * n_variable;
	}

	visited() : n_variable(0), p(0), full(false) {}

	bool interesting(conf& x, double f, change& g);
	int interesting_w(conf& x, double f, change& g, int excluded);

	bool add(conf& conf_v, double f, change& change_v) {
		std::vector<double>& tempx = scratch_x; tempx.clear();
		conf_v.getV(tempx);
		std::vector<double>& tempd = scratch_d; tempd.clear();
		change_v.getV(tempd);

		const int n = static_cast<int>(tempx.size());
		if (meta.empty()) {
			n_variable = n;
			const int max_sz = get_maxSize();
			meta.reserve(max_sz);
			coords.reserve(static_cast<size_t>(max_sz) * n_variable);
		} else if (n != n_variable) {
			printf("local search designing variables not the same");
			return false;
		}

		ele_meta m;
		m.f = f;
		encode_deriv_bits(tempd.data(), n, m.d_zero, m.d_positive);
		m.next = -1;

		if (!full) {
			meta.push_back(m);
			coords.insert(coords.end(), tempx.begin(), tempx.end());
			if (static_cast<int>(meta.size()) >= get_maxSize()) {
				full = true;
				p = 0;
			}
		} else {
			meta[p] = m;
			double* dst = coords.data() + static_cast<size_t>(p) * n_variable;
			std::copy(tempx.begin(), tempx.end(), dst);
			p = (p + 1) % get_maxSize();
		}
		return true;
	}

	inline int size() const {
		return static_cast<int>(meta.size());
	}
};

#endif
