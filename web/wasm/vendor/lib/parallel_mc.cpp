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

#include "parallel_mc.h"
#include "coords.h"

std::vector<std::unique_ptr<mc_task> > parallel_mc::make_tasks(const model& m, rng& generator) const {
	std::vector<std::unique_ptr<mc_task> > tasks;
	VINA_FOR(i, num_tasks)
		tasks.emplace_back(new mc_task(m, random_int(0, 1000000, generator)));
	return tasks;
}

void parallel_mc::run_task(mc_task& t, const precalculate& p, const igrid& ig, const vec& corner1, const vec& corner2, incrementable* progress, GlobalOctree* octree) const {
	mc(t.m, t.out, p, ig, p, ig, corner1, corner2, progress, t.generator, octree);
}

void parallel_mc::merge(const std::vector<std::unique_ptr<mc_task> >& tasks, output_container& out) const {
	const fl min_rmsd = 2; // as in the original: separate from the in-search min_rmsd? FIXME upstream
	for(const auto& t : tasks)
		VINA_FOR_IN(i, t->out)
			add_to_output_container(out, t->out[i], min_rmsd, mc.num_saved_mins);
	out.sort();
}
