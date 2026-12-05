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

#ifndef VINA_PARALLEL_MC_H
#define VINA_PARALLEL_MC_H

#include <memory>
#include "monte_carlo.h"

// webdock: independent Monte-Carlo chains. Chain i gets seed #i drawn from the master generator, and the
// outputs are merged in chain order, so the result does not depend on how many threads ran the chains.
struct mc_task {
	model m;
	output_container out;
	rng generator;
	mc_task(const model& m_, int seed) : m(m_), generator(static_cast<rng::result_type>(seed)) {}
};

struct parallel_mc {
	monte_carlo mc;
	sz num_tasks;
	parallel_mc() : num_tasks(8) {}
	std::vector<std::unique_ptr<mc_task> > make_tasks(const model& m, rng& generator) const;
	void run_task(mc_task& t, const precalculate& p, const igrid& ig, const vec& corner1, const vec& corner2, incrementable* progress, GlobalOctree* octree = NULL) const;
	void merge(const std::vector<std::unique_ptr<mc_task> >& tasks, output_container& out) const;
};

#endif
