/*
   Copyright 2026 Mehmet Ali Ozturk and Simon J. Elsasser (University of Freiburg).
   Ported and lock-striped from QuickVina 2 / QuickVina-W (Alhossary et al., 2015;
   Hassan et al., 2017; Apache License, Version 2.0).
   Licensed under the Apache License, Version 2.0 (see ../../../../engine/LICENSE).
*/
#include "visited.h"
#include <cstring>

static inline double dist2_flat(const double* a, const double* b, int n) {
	double out = 0.0;
	for (int i = 0; i < n; ++i) {
		const double d = a[i] - b[i];
		out += d * d;
	}
	return out;
}

static inline double dist2_tail(const double* a, const double* b, int n, double d3) {
	double out = d3;
	for (int i = 3; i < n; ++i) {
		const double d = a[i] - b[i];
		out += d * d;
	}
	return out;
}

// ---------- GlobalOctree (QuickVina-W spatial history) ----------

static const Vec3 OCTREE_MIN_HALFDIM(0.1f, 0.1f, 0.1f);

GlobalOctree::GlobalOctree(const Vec3& origin, const Vec3& halfDimension, bool multi_threaded)
	: multi_threaded_(multi_threaded), count_atomic_(0), n_variable_(0) {
	nodes_.reserve(256);
	nodes_.emplace_back(origin, halfDimension, false);
}

void GlobalOctree::insert_into_node(int32_t node_idx, int32_t pt_idx) {
	const double* pt = coords_.data() + static_cast<size_t>(pt_idx) * n_variable_;
	while (true) {
		if (nodes_[node_idx].internal) {
			node_idx = nodes_[node_idx].children[get_octant(nodes_[node_idx], pt)];
			continue;
		}
		Node& node = nodes_[node_idx];
		if (node.terminal || node.count < MAX_FRUITS) {
			meta[pt_idx].next = -1;
			if (node.head < 0) {
				node.head = node.tail = pt_idx;
			} else {
				meta[node.tail].next = pt_idx;
				node.tail = pt_idx;
			}
			++node.count;
			return;
		}
		// Split leaf into 8 children
		const Vec3 orig = node.origin;
		const Vec3 newHD = node.halfDimension / 2.0f;
		const bool child_term = newHD < OCTREE_MIN_HALFDIM;
		const int32_t base = static_cast<int32_t>(nodes_.size());
		// Reserve before emplace so node references aren't used across realloc
		if (nodes_.size() + 8 > nodes_.capacity()) {
			nodes_.reserve(nodes_.capacity() * 2 + 8);
		}
		for (int i = 0; i < 8; ++i) {
			Vec3 cOrig(
				(i & 1) ? (orig.x + newHD.x) : (orig.x - newHD.x),
				(i & 2) ? (orig.y + newHD.y) : (orig.y - newHD.y),
				(i & 4) ? (orig.z + newHD.z) : (orig.z - newHD.z)
			);
			nodes_.emplace_back(cOrig, newHD, child_term);
		}
		Node& parent = nodes_[node_idx];
		for (int i = 0; i < 8; ++i) parent.children[i] = base + i;
		int32_t old_head = parent.head;
		parent.head = -1;
		parent.tail = -1;
		parent.count = 0;
		parent.internal = true;

		// Re-insert old points in exact original insertion order
		while (old_head >= 0) {
			int32_t nxt = meta[old_head].next;
			meta[old_head].next = -1;
			const double* old_pt = coords_.data() + static_cast<size_t>(old_head) * n_variable_;
			const int oct = get_octant(nodes_[node_idx], old_pt);
			insert_into_node(nodes_[node_idx].children[oct], old_head);
			old_head = nxt;
		}
		// Continue loop to insert the new point into its child
		node_idx = nodes_[node_idx].children[get_octant(nodes_[node_idx], pt)];
	}
}

bool GlobalOctree::add(conf& conf_v, double f, change& change_v) {
	std::vector<double> tempx;
	conf_v.getV(tempx);
	std::vector<double> tempd;
	change_v.getV(tempd);
	const int n = static_cast<int>(tempx.size());

	ele_meta m;
	m.f = f;
	encode_deriv_bits(tempd.data(), n, m.d_zero, m.d_positive);
	m.next = -1;

#if QVINA_HAS_THREADS
	struct AllSlotsGuard {
		LockSlot* s;
		int locked;
		explicit AllSlotsGuard(LockSlot* slots, bool on) : s(slots), locked(0) {
			if (on) { for (; locked < NUM_SLOTS; ++locked) s[locked].mtx.lock(); }
		}
		~AllSlotsGuard() {
			for (int i = locked - 1; i >= 0; --i) s[i].mtx.unlock();
		}
	} guard(slots, multi_threaded_);
#endif

	if (n_variable_ == 0) {
		n_variable_ = n;
	}
	const int32_t pt_idx = static_cast<int32_t>(meta.size());
	meta.push_back(m);
	coords_.insert(coords_.end(), tempx.begin(), tempx.end());
	insert_into_node(0, pt_idx);
	count_atomic_.store(meta.size(), std::memory_order_release);
	return true;
}

int GlobalOctree::interesting(conf& x, double f, change& g, OctreeScratch& sc) const {
	if (count_atomic_.load(std::memory_order_acquire) == 0)
		return 0;

	sc.conf_v.clear();
	x.getV(sc.conf_v);
	sc.change_v.clear();
	g.getV(sc.change_v);
	const int n = static_cast<int>(sc.conf_v.size());
	const double* qx = sc.conf_v.data();
	const double* qd = sc.change_v.data();

	uint64_t now_zero = 0, now_pos = 0;
	encode_deriv_bits(qd, n, now_zero, now_pos);
	const uint64_t var_mask = (n >= 64) ? ~0ULL : ((1ULL << n) - 1ULL);

	const Vec3 bmin(static_cast<float>(qx[0]) - CUTOFF, static_cast<float>(qx[1]) - CUTOFF, static_cast<float>(qx[2]) - CUTOFF);
	const Vec3 bmax(static_cast<float>(qx[0]) + CUTOFF, static_cast<float>(qx[1]) + CUTOFF, static_cast<float>(qx[2]) + CUTOFF);
	const float cutoff2 = CUTOFF * CUTOFF;
	const float cutoff2_quarter = cutoff2 * 0.25f;

	sc.hits.clear();

#if QVINA_HAS_THREADS
	std::unique_lock<std::mutex> rlock;
	if (multi_threaded_) {
		rlock = std::unique_lock<std::mutex>(slots[thread_slot()].mtx);
	}
#endif

	// Iterative DFS matching exact upstream child order 0..7
	int32_t stack[256];
	int sp = 0;
	stack[sp++] = 0;

	while (sp > 0) {
		const Node& node = nodes_[stack[--sp]];
		if (node.internal) {
			// Push 7..0 so 0..7 are popped in order
			for (int i = 7; i >= 0; --i) {
				const int32_t ci = node.children[i];
				const Node& ch = nodes_[ci];
				if (!ch.internal && ch.count == 0) continue;
				if (ch.origin.x + ch.halfDimension.x < bmin.x ||
				    ch.origin.y + ch.halfDimension.y < bmin.y ||
				    ch.origin.z + ch.halfDimension.z < bmin.z) continue;
				if (ch.origin.x - ch.halfDimension.x > bmax.x ||
				    ch.origin.y - ch.halfDimension.y > bmax.y ||
				    ch.origin.z - ch.halfDimension.z > bmax.z) continue;
				if (sp < 256) stack[sp++] = ci;
			}
		} else if (node.count > 0) {
			bool add_all = false;
			if (node.terminal) {
				const double dx = qx[0] - node.origin.x;
				const double dy = qx[1] - node.origin.y;
				const double dz = qx[2] - node.origin.z;
				add_all = (dx * dx + dy * dy + dz * dz) < cutoff2_quarter;
			}
			for (int32_t p = node.head; p >= 0; p = meta[p].next) {
				const double* ex = coords_.data() + static_cast<size_t>(p) * n_variable_;
				const double d0 = ex[0] - qx[0];
				const double d1 = ex[1] - qx[1];
				const double d2 = ex[2] - qx[2];
				const double d3 = d0 * d0 + d1 * d1 + d2 * d2;
				if (add_all || d3 <= cutoff2) {
					const double d = dist2_tail(ex, qx, n, d3);
					sc.hits.push_back({d, p});
				}
			}
		}
	}

	const int len = static_cast<int>(sc.hits.size());
	if (len == 0) return 0;

	const int grandMaxCheck = n; // 1 * n_variable
	const int maxCheck = (len <= grandMaxCheck) ? len : grandMaxCheck;

	// Fast path: check first 4 nearest by linear scan; if still not found, sort top maxCheck once.
	// Note: upstream uses `distances[j] <= min` (later traversal index wins on exact tie, min sentinel 1e10).
	const int quick_k = (maxCheck < 4) ? maxCheck : 4;
	sc.not_checked.assign(len, 1);
	int checked = 0;
	for (; checked < quick_k; ++checked) {
		double min_d = 1e10;
		int best_j = -1;
		for (int j = 0; j < len; ++j) {
			if (sc.not_checked[j] && sc.hits[j].dist <= min_d) {
				best_j = j;
				min_d = sc.hits[j].dist;
			}
		}
		if (best_j < 0) return checked;
		sc.not_checked[best_j] = 0;
		const int32_t pt_idx = sc.hits[best_j].idx;
		const ele_meta& em = meta[pt_idx];
		const double* ex = coords_.data() + static_cast<size_t>(pt_idx) * n_variable_;
		if (check_entry_fast(ex, em.f, em.d_zero, em.d_positive, qx, f, now_zero, now_pos, var_mask, n))
			return -1;
	}
	if (checked >= maxCheck) return checked;

	// Compact remaining eligible hits (dist <= 1e10) and partial-sort to top (maxCheck - checked)
	// Preserve original traversal order index in high/secondary key for exact tie-breaking (later wins).
	sc.rem.clear();
	sc.rem.reserve(len - checked);
	for (int j = 0; j < len; ++j) {
		if (sc.not_checked[j] && sc.hits[j].dist <= 1e10) {
			sc.rem.push_back({sc.hits[j].dist, j, sc.hits[j].idx});
		}
	}
	const int need = maxCheck - checked;
	const int avail = static_cast<int>(sc.rem.size());
	const int take = (avail < need) ? avail : need;
	auto cmp = [](const OctreeRemHit& a, const OctreeRemHit& b) {
		return (a.dist < b.dist) || (a.dist == b.dist && a.pos > b.pos);
	};
	if (take < avail) {
		std::nth_element(sc.rem.begin(), sc.rem.begin() + take, sc.rem.end(), cmp);
	}
	std::sort(sc.rem.begin(), sc.rem.begin() + take, cmp);

	for (int k = 0; k < take; ++k, ++checked) {
		const int32_t pt_idx = sc.rem[k].idx;
		const ele_meta& em = meta[pt_idx];
		const double* ex = coords_.data() + static_cast<size_t>(pt_idx) * n_variable_;
		if (check_entry_fast(ex, em.f, em.d_zero, em.d_positive, qx, f, now_zero, now_pos, var_mask, n))
			return -1;
	}
	return checked;
}

// ---------- Local circular visited (shared by default and wide modes) ----------

int visited::interesting_w(conf& x, double f, change& g, int excluded) {
	const int len = size();
	if (len == 0 || !full) {
		return -1;
	}

	std::vector<double>& conf_v = scratch_x; conf_v.clear();
	x.getV(conf_v);
	std::vector<double>& change_v = scratch_d; change_v.clear();
	g.getV(change_v);
	const int n = n_variable;
	const double* qx = conf_v.data();
	const double* qd = change_v.data();

	uint64_t now_zero = 0, now_pos = 0;
	encode_deriv_bits(qd, n, now_zero, now_pos);
	const uint64_t var_mask = (n >= 64) ? ~0ULL : ((1ULL << n) - 1ULL);

	scratch_dist.resize(len);
	double* dist = scratch_dist.data();
	for (int i = 0; i < len; ++i) {
		dist[i] = dist2_flat(coords.data() + static_cast<size_t>(i) * n, qx, n);
	}

	const int maxCheck = get_maxCheck() - excluded;
	if (maxCheck <= 0) return 0;

	// Check first 4 nearest with linear scan (handles fast-accept cases with zero sort overhead)
	const int quick_k = (maxCheck < 4) ? maxCheck : 4;
	scratch_not_picked.assign(len, 1);
	uint8_t* notPicked = scratch_not_picked.data();

	int checked = 0;
	int last_p = 0;
	for (; checked < quick_k; ++checked) {
		double min_d = 1e10;
		int best_j = -1;
		for (int j = 0; j < len; ++j) {
			if (notPicked[j] && dist[j] < min_d) {
				best_j = j;
				min_d = dist[j];
			}
		}
		// Match upstream exact behavior even if all remaining >= 1e10 (upstream reuses last_p)
		if (best_j < 0) best_j = last_p;
		last_p = best_j;
		notPicked[best_j] = 0;
		const ele_meta& em = meta[best_j];
		const double* ex = coords.data() + static_cast<size_t>(best_j) * n;
		if (check_entry_fast(ex, em.f, em.d_zero, em.d_positive, qx, f, now_zero, now_pos, var_mask, n))
			return -1;
	}
	if (checked >= maxCheck) return checked;

	// Sort remaining eligible (< 1e10) indices once: O(L log L) instead of O(L * maxCheck)
	scratch_order.clear();
	scratch_order.reserve(len - checked);
	for (int j = 0; j < len; ++j) {
		if (notPicked[j] && dist[j] < 1e10) {
			scratch_order.push_back(j);
		}
	}
	const int need = maxCheck - checked;
	const int avail = static_cast<int>(scratch_order.size());
	const int take = (avail < need) ? avail : need;
	auto cmp = [dist](int32_t a, int32_t b) {
		return (dist[a] < dist[b]) || (dist[a] == dist[b] && a < b);
	};
	if (take < avail) {
		std::nth_element(scratch_order.begin(), scratch_order.begin() + take, scratch_order.end(), cmp);
	}
	std::sort(scratch_order.begin(), scratch_order.begin() + take, cmp);

	for (int k = 0; k < take; ++k, ++checked) {
		const int idx = scratch_order[k];
		const ele_meta& em = meta[idx];
		const double* ex = coords.data() + static_cast<size_t>(idx) * n;
		if (check_entry_fast(ex, em.f, em.d_zero, em.d_positive, qx, f, now_zero, now_pos, var_mask, n))
			return -1;
	}
	return checked;
}

bool visited::interesting(conf& x, double f, change& g) {
	return interesting_w(x, f, g, 0) < 0;
}
