// Minimal BSD-3-Clause RDKit ETKDGv3 + MMFF94s ring-pucker conformer generator for VinaTogether (Wasm).
// Takes a pH-protonated isomeric SMILES (from obabel -r -d -p <pH> -osmi), embeds 1 conformer (or up to
// maxPuckers distinct low-energy ring puckers when non-aromatic rings >= 5 atoms exist) with ETKDGv3,
// minimizes each conformer with MMFF94s (fallback UFF), clusters by flexible-ring + 1-bond heavy-neighbor
// RMSD (>= 0.50 A within 10.0 kcal/mol), and returns standard V2000 MDL molblocks separated by "$$$$\n".
#include <algorithm>
#include <cmath>
#include <memory>
#include <set>
#include <sstream>
#include <string>
#include <utility>
#include <vector>

#include <emscripten/emscripten.h>

#include <ForceField/ForceField.h>
#include <GraphMol/DistGeomHelpers/Embedder.h>
#include <GraphMol/FileParsers/FileParsers.h>
#include <GraphMol/ForceFieldHelpers/MMFF/MMFF.h>
#include <GraphMol/ForceFieldHelpers/UFF/UFF.h>
#include <GraphMol/GraphMol.h>
#include <GraphMol/MolAlign/AlignMolecules.h>
#include <GraphMol/MolOps.h>
#include <GraphMol/RingInfo.h>
#include <GraphMol/SmilesParse/SmilesParse.h>
#include <RDGeneral/RDLog.h>

using namespace RDKit;

namespace {

double minimizeConf(ROMol &mol, int cid, MMFF::MMFFMolProperties *mmffProps, int maxIters) {
  std::unique_ptr<ForceFields::ForceField> ff;
  if (mmffProps && mmffProps->isValid()) {
    ff.reset(MMFF::constructForceField(mol, mmffProps, 100.0, cid));
  }
  if (!ff) {
    ff.reset(UFF::constructForceField(mol, 100.0, cid));
  }
  if (!ff) return 0.0;
  ff->initialize();
  ff->minimize(maxIters);
  return ff->calcEnergy();
}

std::string embedPuckers(const std::string &smiles, int maxPuckers, int seed) {
  RDLog::InitLogs();
  boost::logging::disable_logs("rdApp.*");

  if (maxPuckers < 1) maxPuckers = 1;
  if (maxPuckers > 8) maxPuckers = 8;

  std::unique_ptr<RWMol> mol;
  try {
    mol.reset(SmilesToMol(smiles));
  } catch (const std::exception &e) {
    return std::string("ERR:parse:") + e.what();
  }
  if (!mol || mol->getNumAtoms() == 0) {
    return "ERR:invalid SMILES";
  }

  try {
    MolOps::addHs(*mol);
  } catch (const std::exception &e) {
    return std::string("ERR:addHs:") + e.what();
  }

  // Identify heavy atoms in non-aromatic rings of size >= 5 (whose pucker Vina keeps rigid) plus their
  // directly bonded 1-bond heavy neighbors (whose axial/equatorial exit vectors swing 0.6–1.0 A on
  // 5-membered furanose/ribose ring flips while remaining invariant to exocyclic bond torsions).
  std::set<int> ringSet;
  const auto *ri = mol->getRingInfo();
  if (ri && ri->isInitialized()) {
    for (const auto &ring : ri->atomRings()) {
      if (ring.size() < 5) continue;
      bool nonArom = false;
      for (int idx : ring) {
        if (!mol->getAtomWithIdx(idx)->getIsAromatic()) {
          nonArom = true;
          break;
        }
      }
      if (nonArom) {
        for (int idx : ring) {
          if (mol->getAtomWithIdx(idx)->getAtomicNum() > 1) ringSet.insert(idx);
        }
      }
    }
  }
  std::set<int> flexSet(ringSet.begin(), ringSet.end());
  for (int idx : ringSet) {
    for (const auto *nbr : mol->atomNeighbors(mol->getAtomWithIdx(idx))) {
      if (nbr->getAtomicNum() > 1) flexSet.insert(static_cast<int>(nbr->getIdx()));
    }
  }
  // Also include tertiary amide cores (R-C(=O)-N(R1)(R2)) whose cis/trans C-N rotation Vina keeps frozen.
  for (const auto *bond : mol->bonds()) {
    if (bond->getIsAromatic() || bond->getBondType() != Bond::SINGLE) continue;
    const Atom *a1 = bond->getBeginAtom();
    const Atom *a2 = bond->getEndAtom();
    const Atom *cAtom = nullptr;
    const Atom *nAtom = nullptr;
    if (a1->getAtomicNum() == 6 && a2->getAtomicNum() == 7) { cAtom = a1; nAtom = a2; }
    else if (a1->getAtomicNum() == 7 && a2->getAtomicNum() == 6) { cAtom = a2; nAtom = a1; }
    if (!cAtom || !nAtom) continue;
    const Atom *oAtom = nullptr;
    for (const auto *cb : mol->atomBonds(cAtom)) {
      if (cb->getBondType() == Bond::DOUBLE) {
        const Atom *other = cb->getOtherAtom(cAtom);
        if (other->getAtomicNum() == 8) { oAtom = other; break; }
      }
    }
    if (!oAtom) continue;
    std::vector<int> nHeavy;
    for (const auto *nb : mol->atomNeighbors(nAtom)) {
      if (nb->getIdx() != cAtom->getIdx() && nb->getAtomicNum() > 1) nHeavy.push_back(static_cast<int>(nb->getIdx()));
    }
    if (nHeavy.size() >= 2) {
      flexSet.insert(static_cast<int>(cAtom->getIdx()));
      flexSet.insert(static_cast<int>(oAtom->getIdx()));
      flexSet.insert(static_cast<int>(nAtom->getIdx()));
      for (int hIdx : nHeavy) flexSet.insert(hIdx);
      for (const auto *cn : mol->atomNeighbors(cAtom)) {
        if (cn->getAtomicNum() > 1) flexSet.insert(static_cast<int>(cn->getIdx()));
      }
    }
  }
  std::vector<int> flexAtoms(flexSet.begin(), flexSet.end());
  const unsigned int nAtoms = mol->getNumAtoms();
  const bool samplePuckers = (maxPuckers > 1 && !flexAtoms.empty());
  // Keep multi-pucker budget responsive on very large macrolides/peptides (> 105 atoms, e.g. azithromycin).
  const unsigned int numConfs = !samplePuckers ? 1u : (nAtoms > 105 ? 2u : 12u);
  const int mmffIters = nAtoms > 105 ? 100 : 200;

  // Start with standard ETKDGv3 distance-bounds geometry (faster even on 125-atom macrolides like azithromycin),
  // falling back to random initial coordinates only if bounds-matrix embedding fails on strained rings/macrocycles.
  DGeomHelpers::EmbedParameters params = DGeomHelpers::ETKDGv3;
  params.randomSeed = seed;
  params.useSmallRingTorsions = true;
  params.useMacrocycleTorsions = true;
  params.useRandomCoords = false;
  params.maxIterations = 200;
  // Do not prune by whole-molecule RMSD during embedding (Vina rotates acyclic side chains freely);
  // deduplication happens below strictly on ring + 1-bond heavy-neighbor geometry after MMFF94s.
  params.pruneRmsThresh = -1.0;

  std::vector<int> cids = DGeomHelpers::EmbedMultipleConfs(*mol, numConfs, params);
  if (cids.empty()) {
    params.useRandomCoords = true;
    params.maxIterations = 500;
    cids = DGeomHelpers::EmbedMultipleConfs(*mol, numConfs, params);
  }
  if (cids.empty()) {
    return "ERR:3D conformer generation failed";
  }

  std::unique_ptr<MMFF::MMFFMolProperties> mmffProps(new MMFF::MMFFMolProperties(*mol, "MMFF94s"));
  std::vector<std::pair<double, int>> ranked;
  ranked.reserve(cids.size());
  for (int cid : cids) {
    double e = minimizeConf(*mol, cid, mmffProps.get(), mmffIters);
    if (!std::isfinite(e)) e = 1e9;
    ranked.emplace_back(e, cid);
  }
  std::sort(ranked.begin(), ranked.end(),
            [](const std::pair<double, int> &a, const std::pair<double, int> &b) {
              return a.first < b.first;
            });

  std::vector<int> kept;
  kept.push_back(ranked[0].second);
  if (samplePuckers && ranked.size() > 1) {
    const double e0 = ranked[0].first;
    MatchVectType atomMap;
    atomMap.reserve(flexAtoms.size());
    for (int a : flexAtoms) atomMap.emplace_back(a, a);
    for (size_t i = 1; i < ranked.size() && static_cast<int>(kept.size()) < maxPuckers; ++i) {
      if (ranked[i].first - e0 > 10.0) break;
      bool distinct = true;
      for (int k : kept) {
        double rmsd = MolAlign::alignMol(*mol, *mol, ranked[i].second, k, &atomMap);
        if (rmsd < 0.50) {
          distinct = false;
          break;
        }
      }
      if (distinct) kept.push_back(ranked[i].second);
    }
  }

  std::ostringstream out;
  for (size_t i = 0; i < kept.size(); ++i) {
    if (i > 0) out << "$$$$\n";
    out << MolToMolBlock(*mol, true, kept[i], true, false);
  }
  return out.str();
}

} // namespace

static std::string g_lastResult;

extern "C" {
EMSCRIPTEN_KEEPALIVE
const char *rdkit_embed_puckers(const char *smiles, int maxPuckers, int seed) {
  g_lastResult = embedPuckers(smiles ? std::string(smiles) : std::string(), maxPuckers, seed);
  return g_lastResult.c_str();
}
}
