import type { Backend, DockResult, Ligand, Pose } from '../core/types';
import { detectBackend } from '../core/capabilities';
import { prepareAll } from '../tools/api';
import { parseSmilesList, type LigandFormat, type LigandJob, type ReceptorFormat } from '../tools/types';
import { splitLigandFile } from '../tools/library';
import { CORRECTIONS, correct, sizes } from './rerank';
import { autoBox, boxHtml, gridSpacingForBox, keyClick, mountBox, MAX_SIZE, parseCoords, PHONE_AUTO_CAP, pocketBox, POCKETS_VISIBLE, type Pocket } from './box';
import { PHONE_THREADS, type DockingClient, type DockOutcome, type MolInput } from './client';
import { buildPymolSession, buildResultsCsv, type ExportRow } from './export';
import { buildSession, type RunSettings } from './session';
import { clearLast, decodeState, encodeState, loadLast, okPoses, pack, pendingRows, saveLast, settingsKey, sharedInputs, unpack, type RunState } from './resume';
import { left as campaignLeft } from '../share/campaign';
import { guest, host, makeLink, newSecret, parseLink, type Join } from '../share/join';
import { isCoarse, keepAwake, phoneNote, throttledSave } from './keepalive';
import { share, type Share } from '../share/share';
import { createRoomSigner, type RoomSigner } from '../share/sign';
import { createResultVerifier, type ResultVerifier } from '../share/verify';
import type { OpenRoom, Room } from '../share/room';
import { isLigandCapError, withEngineFallback } from './engine';
import { cpuWidth, runLanes, type Lane } from './lanes';
import type { Viewer } from './viewer';
import { cleanReceptor } from '../prep/clean';
import qrcode from 'qrcode-generator';

const RECEPTOR_FORMATS: Record<string, ReceptorFormat> = { pdb: 'pdb', pdbqt: 'pdbqt' };
const LIGAND_FORMATS: Record<string, LigandFormat | 'pdbqt'> = { pdb: 'pdb', pdbqt: 'pdbqt', sdf: 'sdf', mol: 'sdf', mol2: 'mol2', smi: 'smi', smiles: 'smi', txt: 'smi', csv: 'smi', tsv: 'smi' };
/** Two speed modes, independent of exhaustiveness and of Pocket vs. Whole-protein (QuickVina-W) route:
 *  normal = full search; quick = each chain stops once 20% of its own step budget passes without a new best pose (RESULT-CHANGING). */
const VERSIONS = {
  normal: { label: 'optimized', early: 0 },
  quick: { label: 'quick', early: 0.2 },
} as const;
let unbindKeys: (() => void) | null = null;

type RecInput = MolInput & { format: ReceptorFormat };
interface LigandInput extends MolInput { smiles: string }
/** t0/t1 = ISO time this computer started / finished docking the ligand (absent on old saves and on results docked by another computer). */
interface Row { name: string; smiles: string; mol: LigandInput | null; ligand: Ligand | null; poses: Pose[]; shown: number; input: string; inputFormat: string; secs: number | null; lag?: number | null; status: string; t0?: string | null; t1?: string | null } // secs = the search itself; lag = what the computer spent on this ligand besides it (grids, engine start, queue)
const clock = (iso?: string | null) => (iso ? new Date(iso).toLocaleTimeString([], { hour12: false }) : '');
const span = (a: number, b: number) => { const s = Math.max(0, Math.round((b - a) / 1000)); return `${Math.floor(s / 3600)} h ${Math.floor(s / 60) % 60} min ${s % 60} s`; };

const MAX_DOM_ROWS = 2000;

const dataUrlToBytes = (dataUrl: string): Uint8Array => {
  const comma = dataUrl.indexOf(',');
  const bin = atob(comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const html = `
<h3 id="brand"><a id="home" href="./" title="Back to the start page">VinaTogether</a><span class="brand-spacer"></span><a class="brand-logo" href="https://www.uni-freiburg.de" target="_blank" rel="noopener noreferrer"><img src="unifreiburg_transparent.png" alt="University of Freiburg"></a></h3>
<div id="brand-links"><a class="navlink" href="./VinaTogether_paper.pdf" target="_blank" rel="noopener noreferrer" title="Read the VinaTogether manuscript (PDF)">(paper)</a><a class="navlink" href="./VinaTogether_paper.tex" target="_blank" rel="noopener noreferrer" title="Download the VinaTogether manuscript LaTeX source (.tex)">(.tex)</a><a class="navlink" href="https://github.com/oeztuerkmehmetali-del/vinatogether" target="_blank" rel="noopener noreferrer" title="Open the VinaTogether GitHub repository">(github)</a><a class="navlink" href="./security.html" target="_blank" rel="noopener noreferrer" title="Read the University IT, CISO &amp; GDPR security architecture brief">(security)</a></div>
<p id="tagline">Fast molecular docking in the browser by sharing the compute of many devices</p>
<svg id="schema" viewBox="0 0 340 100" role="img" aria-label="Laptop, desktop, tablet and phone join one shared link; the ligand list is split across them and every result comes back to all">
<defs><marker id="ar" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M0 0L6 3L0 6z" fill="#8fa2dc"/></marker></defs>
<g stroke="#8fa2dc" marker-start="url(#ar)" marker-end="url(#ar)"><path d="M66 18 150 33"/><path d="M62 64 151 48"/><path d="M282 18 190 33"/><path d="M287 64 189 48"/></g>
<g stroke="#344a9a"><rect x="28" y="8" width="30" height="18" rx="2"/><path d="M24 29h38"/></g>
<g stroke="#e69f00"><rect x="28" y="54" width="30" height="20" rx="2"/><path d="M43 74v4M37 79h12"/></g>
<rect x="288" y="4" width="22" height="30" rx="3" stroke="#009e73"/>
<rect x="293" y="52" width="12" height="26" rx="2" stroke="#cc79a7"/>
<circle cx="170" cy="40" r="20" fill="#344a9a"/>
<g fill="#fff" text-anchor="middle"><text x="170" y="38">shared</text><text x="170" y="49">link</text></g>
<g fill="#344a9a" text-anchor="middle"><text x="43" y="42">laptop</text><text x="43" y="92">desktop</text><text x="299" y="44">tablet</text><text x="299" y="92">phone</text></g>
<rect x="130" y="68" width="20" height="9" fill="#344a9a"/><rect x="150" y="68" width="20" height="9" fill="#e69f00"/><rect x="170" y="68" width="20" height="9" fill="#009e73"/><rect x="190" y="68" width="20" height="9" fill="#cc79a7"/>
<text x="170" y="92" fill="#555" text-anchor="middle">ligands split, results pooled</text>
</svg>
<div id="computebar"><button id="gpubtn" class="tog" type="button" aria-pressed="true" title="Dock on the graphics card">GPU</button><button id="cpubtn" class="tog" type="button" aria-pressed="true" title="Dock on the processor. With GPU also on, both dock at the same time.">CPU</button><span id="qc">Compute: detecting…</span><button id="example" type="button" title="Load the completed trypsin (3PTB) 300-compound ChEMBL/ZINC screen to inspect 3D poses, scores, and size corrections immediately.">Load example</button></div>
<div id="env" hidden></div>
<div id="phone" hidden></div>
<div id="joinconsent" hidden role="region" aria-label="Join shared docking session"><p class="joinconsent-title"><b>Join shared docking session?</b></p><p class="joinconsent-body">Connects directly to devices holding this link, sharing your IP address and molecules. Docking stays local (<a href="./security.html" target="_blank" rel="noopener">Privacy &amp; Security</a>).</p><div class="row"><button id="join-confirm" class="primary" type="button">Join shared session</button><button id="join-cancel" type="button">Cancel</button></div></div>
<div id="resume" hidden></div>
<fieldset><legend><b>1</b> Inputs</legend><p class="hint">Load a receptor (PDB) and ligands: a single molecule or a whole library (no size limit; docking runs in this browser, one ligand at a time). Library files: SDF (many records), MOL2, PDB or PDBQT with several models, SMILES lists (.smi .smiles .txt .csv .tsv, one <code>SMILES name</code> per line).</p>
  <label>Receptor (pdb / pdbqt) <input id="rec" type="file" accept=".pdb,.pdbqt"></label>
  <label>Ligand file(s) <input id="lig" type="file" multiple accept=".pdb,.pdbqt,.sdf,.mol,.mol2,.smi,.smiles,.txt,.csv,.tsv"></label>
  <label title="Upload any VinaTogether session file (.json) to inspect a completed run for peer review and reproducibility, or to continue an interrupted run.">Upload session file (.json) — peer review, reproducibility, or resume <input id="open" type="file" accept=".json"></label>
  <div class="smihead"><label for="smiles">Ligands from SMILES: comma- or newline-separated, optional <code>SMILES&nbsp;name</code></label><button id="smihelp-btn" type="button" class="helpbtn" aria-expanded="false" aria-controls="smihelp-note" title="How SMILES are handled" aria-label="How SMILES are handled">?</button></div>
  <div id="smihelp-note" class="helpnote" hidden><b>How SMILES are handled:</b> Each SMILES is protonated at the chosen pH (Open Babel) and built into 3D with RDKit (ETKDGv3 + MMFF94s). Whenever RDKit generates 2–4 distinct 3D ring shapes (or tertiary-amide conformers) for a SMILES ligand, VinaTogether loops over every shape, runs a full docking call on each shape sequentially, and keeps the single lowest-energy winning pose. The browser simply hides this loop inside one ligand row and exports only that winning pose. Flat/aromatic SMILES and uploaded 3D files dock once.</div>
  <textarea id="smiles" rows="4" cols="44" placeholder="CC(=O)Oc1ccccc1C(=O)O aspirin&#10;NC(=N)c1ccccc1 benzamidine&#10;CN1C=NC2=C1C(=O)N(C(=O)N2C)C&#10;CCO ethanol, c1ccccc1 benzene"></textarea>
</fieldset>
<fieldset><legend><b>2</b> Pocket and search box (Å)</legend><p class="hint">Detect pockets or select Whole protein (blind docking with QuickVina-W); the next step unlocks afterwards.</p><div id="boxui">${boxHtml}</div>
  <label class="stk" title="Show the picked pocket's residues as sticks (off: cartoon only)"><input type="checkbox" id="stk" checked><span>Sticks</span></label></fieldset>
<fieldset><legend>Search settings</legend>
  <div class="row"><span>speed</span><input type="hidden" id="preset" value="quick"><button type="button" class="tog" data-preset="quick" title="VinaTogether quick: converges faster, best for screening">Quick</button><button type="button" class="tog" data-preset="normal" title="VinaTogether standard: full search, best for pose accuracy">Standard</button><button type="button" id="widetog" class="tog" aria-pressed="false" title="Shared 3D spatial octree across CPU threads (Wide / Wide-Quick). Available on both defined pockets and whole-protein boxes.">Wide</button></div>
  <div id="widenote" class="hint" hidden></div>
  <label>exhaustiveness <input id="exh" type="number" min="1" max="128" value="8"></label>
  <label>seed <input id="seed" type="number" min="0" max="2147483647" step="1" value="42"></label>
  <label>modes <input id="modes" type="number" min="1" max="20" value="9"></label>
</fieldset>
<fieldset><legend><b>3</b> Prepare</legend><p class="hint">Adds hydrogens at the chosen pH and builds 3D ligands. Unlocks after pocket detection.</p>
<div class="row"><label>pH <input id="ph" type="number" min="0" max="14" step="0.1" value="7.4"></label><button id="prep" class="big primary" disabled title="Ligands: protonate at the chosen pH (Open Babel with clean-room pKa rules) and build 3D (lazy RDKit ETKDGv3 multi-pucker on SMILES/2D). Receptor: PROPKA 3-inspired empirical pKa estimation + reduce H-bond network flips.">Prepare</button></div>
<div id="prepout"></div></fieldset>
<fieldset><legend><b>4</b> Run</legend><p class="hint">Saved in this browser after every ligand. You can close the page and continue later.</p>
<div class="row"><button id="run" class="big primary" disabled>Run docking</button><button id="session" class="big" disabled title="Save the run to a file now, also while docking. Open it later, here or on another computer, to continue.">Save to file</button></div>
<div class="row exportrow"><button id="expcsv" type="button" disabled title="Download ranked screening table (.csv) with box and parameter metadata">Export CSV</button><button id="exppymol" type="button" disabled title="Download a self-contained PyMOL session (.p1m) with the receptor and every docked ligand named ligand_affinity">PyMOL session</button></div>
<div class="row storerow"><div id="storenote" class="hint" role="status">Not saved yet</div><button id="clearsaved" type="button" class="mini" title="Erase the locally autosaved browser copy (IndexedDB webdock) from this device">Clear saved copy</button></div>
<div id="sharebox" class="grp" hidden><div class="tiny">Several computers</div><div class="row"><button id="share" type="button" disabled title="Other computers that open the link dock ligands of this run too. The browsers talk to each other directly; inputs and results pass through no server.">Add compute &amp; share</button>
<input id="sharelink" readonly hidden size="44" aria-label="Link that joins this shared run"> <button id="leave" type="button" hidden title="Drop out of this shared run and start your own from the plain address. Nothing of the shared run is deleted for the others.">Leave shared run</button></div>
<div class="row"><div id="qrph">QR code appears here after Share</div><img id="qrimg" hidden alt="QR code of the link that joins this shared run"><button id="sendlink" type="button" disabled title="Send the link and its QR code with WhatsApp, e-mail or another app; where the browser cannot, the link is copied.">Send</button></div>
<span id="sharemsg" role="status"></span><div class="hint sharehint">Encrypted room secret • SHA-256 verified inputs • ECDSA-signed &amp; physically rescored poses • institutional zero-retention relay.</div></div></fieldset>
<progress id="prog" value="0" max="1"></progress> <span id="stage"></span>
<div id="log"></div>
<div id="post" hidden><label><b>Post-analysis</b>: size correction <select id="corr"></select></label> <span id="corrmsg" role="status"></span>
<details><summary>What is size correction?</summary><p>Docking scores get better with ligand size alone: more atoms make more contacts, so large ligands rank high even when they fit poorly. A size correction removes that trend, so ligands of different sizes can be compared. It only changes what the table shows; docked affinities and poses stay as they are.</p><ul id="corrlist"></ul></details></div>
<div class="row viewbar"><button type="button" id="showlast" class="tog" aria-pressed="true" title="Always show the newest result">Show last</button><button type="button" id="pockvis2" class="tog" aria-pressed="true" title="Show or hide the search box and all pockets in the 3D view">Box</button><button type="button" id="stk2" class="tog" aria-pressed="true" title="Show the picked pocket's residues as sticks (off: cartoon only)">Sticks</button></div>
<div class="hint vinanote">AutoDock Vina scores (kcal/mol) are empirical ranking estimates for non-covalent binding, not calibrated thermodynamic ΔG.</div>
<div class="tw"><table id="results"><thead><tr><th>#</th><th data-k="ligand" title="Sort">ligand</th><th id="besth" data-k="best" title="Sort">best kcal/mol</th><th data-k="device" title="Sort">device</th><th data-k="time" title="Sort">time s</th><th data-k="source" title="Sort">source</th><th data-k="status" title="Sort">status</th><th data-k="smiles" title="Sort">SMILES</th></tr></thead><tbody></tbody><tfoot><tr><td colspan="8" id="runtime" role="status"></td></tr></tfoot></table></div>
<footer class="foot">
<div class="foot-authors"><b>Mehmet Ali Öztürk</b> (<a href="mailto:mehmet.oeztuerk@biologie.uni-freiburg.de">E-mail</a> · <a href="https://orcid.org/0000-0002-0840-1402" target="_blank" rel="noopener noreferrer">ORCID</a>) &amp; <b>Simon J. Elsässer</b> (<a href="mailto:simon.elsasser@bio.uni-freiburg.de">E-mail</a> · <a href="https://orcid.org/0000-0001-8724-4849" target="_blank" rel="noopener noreferrer">ORCID</a>)<div class="foot-affil">Institute for Biology II &amp; CIBSS · University of Freiburg</div></div>
<details class="legal"><summary>Software &amp; Open-Source Licenses</summary>
<div class="legal-card">
<ul class="legal-list">
  <li><b>Core licenses:</b> VinaTogether web/GPU code is <b>MIT</b> and its docking core (derived from <i>AutoDock Vina</i>, <i>QuickVina 2/W</i>, and <i>scip-qvina</i>; zero AutoDock 4 or MGLTools code) is <b>Apache-2.0</b>, © 2026 M. A. Öztürk &amp; S. J. Elsässer.</li>
  <li><b>Bundled prep &amp; demo terms:</b> <code>Open Babel</code> (<code>obabel.wasm</code>) is <b>GPL-2.0-only</b> (copyleft applies if redistributing or embedding the bundle), <code>RDKit</code> (<code>rdkit_etkdg.wasm</code>) is <b>BSD-3-Clause</b>, <code>reduce</code> is <b>Apache-2.0 / UC Regents</b>, <code>fpocket</code> is <b>MIT / Qhull / UIUC VMD plugin headers</b>, and the built-in ChEMBL 300 demo set is <b>CC BY-SA 3.0</b>.</li>
  <li><b>Research tool, no warranty:</b> Provided "AS IS" without warranty; commercial or redistributing users must verify upstream copyleft/data terms and third-party chemical or patent rights independently.</li>
</ul>
<div class="legal-more"><a href="./licenses.html" target="_blank" rel="noopener noreferrer">License guide, source download &amp; legal notices &rarr;</a></div>
</div>
</details>
<details class="legal"><summary>Imprint &amp; Privacy (Impressum &amp; Datenschutz)</summary>
<div class="legal-card">
<div class="legal-h">Impressum (§ 5 DDG)</div>
<dl class="legal-dl">
  <dt>Institution</dt><dd><i>Albert-Ludwigs-Universität Freiburg</i> (Körperschaft des öffentlichen Rechts, Friedrichstr. 39, 79098 Freiburg, Germany, legally represented by the Rector; <a href="https://uni-freiburg.de/impressum/" target="_blank" rel="noopener noreferrer">central University Imprint</a>)</dd>
  <dt>Responsible</dt><dd>Prof. Dr. Simon J. Elsässer &amp; Dr. Mehmet Ali Öztürk, Institute for Biology II &amp; CIBSS, Schänzlestr. 1, 79104 Freiburg, Germany</dd>
  <dt>Contact</dt><dd><a href="mailto:mehmet.oeztuerk@biologie.uni-freiburg.de">mehmet.oeztuerk@biologie.uni-freiburg.de</a> · <a href="mailto:simon.elsasser@bio.uni-freiburg.de">simon.elsasser@bio.uni-freiburg.de</a> · Tel. +49 761 203-2693</dd>
  <dt>Data Protection</dt><dd>Datenschutzbeauftragter der Universität Freiburg (<a href="mailto:datenschutzbeauftragter@uni-freiburg.de">datenschutzbeauftragter@uni-freiburg.de</a>)</dd>
</dl>
<div class="legal-h">Privacy &amp; Browser Storage (GDPR Art. 13 · LDSG BW · TDDDG § 25)</div>
<ul class="legal-list">
  <li><b>Local compute &amp; browser autosave:</b> All preparation and docking run locally in your browser; receptors, SMILES, and ligands are never uploaded to our server, and no cookies or user IDs are used. Active runs autosave locally in <code>IndexedDB</code> (<code>webdock</code>, requesting <code>navigator.storage.persist()</code> once a ligand finishes; § 25(2) Nr. 2 TDDDG) and can be deleted anytime in one click via <i>Clear saved copy</i> or <i>Discard</i>.</li>
  <li><b>Server security logs (7 days):</b> Static HTTPS file requests on bwCloud (University of Freiburg) are logged for <b>7 days</b> solely to protect server security and availability (Art. 6(1)(e) GDPR with § 4 LDSG BW; Art. 6(1)(f) GDPR) and then deleted automatically.</li>
  <li><b>Opt-in multi-device sharing:</b> Only after you click <i>Add compute &amp; share</i> or <i>Join shared session</i> (Art. 6(1)(a) GDPR, § 25(1) TDDDG; revocable anytime under Art. 7(3) GDPR via <i>Leave shared run</i>) does your browser contact our zero-disk-log bwCloud signaling and TLS-443 TURN relays and <b>Cloudflare, Inc. (USA)</b> STUN (<code>stun:stun.cloudflare.com:3478</code>, EU-US Data Privacy Framework, Art. 45 GDPR) to open DTLS-encrypted WebRTC channels, which shares participating client IP addresses and exchanges the receptor, ligand library, and docked poses directly with every device holding the non-expiring invite link.</li>
  <li><b>Your rights:</b> Access, rectification, erasure, restriction, and objection (Arts. 15–18, 21 GDPR) via the contacts above, and complaint right with <i>Der Landesbeauftragte für den Datenschutz und die Informationsfreiheit Baden-Württemberg (LfDI BW)</i>, Lautenschlagerstr. 20, 70173 Stuttgart.</li>
</ul>
<div class="legal-more"><a href="./security.html" target="_blank" rel="noopener noreferrer">Full Security, CISO &amp; GDPR Architecture Brief &rarr;</a></div>
</div>
</details>
</footer>
`;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clampInt = (v: number, lo: number, hi: number, def: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : def);
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A docked ligand as it travels between the browsers of a shared run (packed: typed arrays tagged). */
interface SharedResult { engine: string; secs: number; lag?: number; ligand: Ligand | null; poses: Pose[] }

export function mountPanel(root: HTMLElement, viewer: Viewer, client: DockingClient, openRoom?: OpenRoom) {
  root.innerHTML = html;
  const $ = <T extends HTMLElement>(id: string) => root.querySelector<T>('#' + id)!;
  const num = (id: string) => Number($<HTMLInputElement>(id).value);
  let valid_ = true, busy = false, prepared = false, pocketsDone = false, wideMode = false, wholeProt = false; // steps unlock in order: pocket or whole-protein -> prepare -> run
  let raw: RecInput | null = null; // receptor as uploaded (fpocket input)
  let receptor: RecInput | null = null; // what docking uses: prepared after Prepare
  let files: LigandInput[] = []; // uploaded ligand files, one entry per molecule, dockable as is
  let libSmiles: { smiles: string; name: string }[] = []; // SMILES lists from uploaded files (need Prepare)
  let ligands: LigandInput[] = [];
  let pockets: Pocket[] = [], pocketRank: number | null = null;
  let rows: Row[] = [], selected: Row | null = null;
  let lastRun: RunSettings | null = null;
  let loaded = false; // a saved run was put back: its inputs, box and settings are fixed, only Continue docking and the GPU switch remain
  let running = false, sharing = false, follow = true, showAllRows = false, latest: Row | null = null; const chosen = new Set<Row>(); let lastSorted: Row[] = []; // a docking run in flight; sharing: a Share click is connecting; "Show last" (follow) shows the newest result alone, otherwise the chosen rows
  let sortBy: { k: string; dir: number } | null = null; // a clicked column header; null = best score first
  let room: Room | null = null, sh: Share<unknown> | null = null, signer: RoomSigner | null = null, verifier: ResultVerifier | null = null, sharedKey = '', linkId = '', left = false, deadN = 0, beatTimer = 0; // shared run (see below)
  let openPick: Row | null = null; // the ligand whose mode list is open
  let poseFocus = false; // ArrowDown/ArrowUp step poses only after clicking the pose section (.pp)
  const peerNo = new Map<string, number>(); // other computers of a shared run, numbered from 2 in the order their results arrive
  /** A row's status as the table shows it: [device, source, status]. Rows keep "engine, n modes[, origin]" (session files, shared runs); only a docked row has a device and a source. */
  const parts = (s: string): [string, string, string] => {
    const m = /^(webgpu|webgl|wasm(?:-mt|-st)?), (\d+ modes)(?:, (?:this computer|computer (\S+)))?$/.exec(s);
    if (!m) return ['', '', s];
    if (m[3] && !peerNo.has(m[3])) peerNo.set(m[3], peerNo.size + 2);
    return [m[3] ? `computer ${peerNo.get(m[3])}` : isCoarse() ? 'this phone' : 'this computer', m[1].startsWith('web') ? 'GPU' : 'CPU', m[2]];
  };
  let engine: Backend = 'wasm-st';
  const prepLog = (m: string) => { $('prepout').textContent = m; };

  const log = (m: string) => { $('log').textContent = m; };
  /** 3D drawing must never break docking: a WebGL/3Dmol error is logged and dropped. */
  const view = <T>(draw: () => T): T | null => { try { return draw(); } catch (e) { log(`3D view error: ${msg(e)}`); return null; } };
  const prog = $<HTMLProgressElement>('prog'), stage = (s: string) => { $('stage').textContent = s; };
  /** Aggregates concurrent lane progress monotonically and avoids multi-lane status-line flicker. */
  const createProgressTracker = (total: number, doneCount: () => number) => {
    const active = new Map<string, { f: number; name: string; st: string }>();
    let peak = 0;
    const paint = () => {
      const done = doneCount();
      let sum = 0;
      for (const v of active.values()) sum += v.f;
      peak = Math.min(1, Math.max(peak, (done + sum) / Math.max(1, total)));
      prog.value = peak;
      if (active.size > 1) stage(`Docking ${done} / ${total} (${active.size} active)`);
      else if (active.size === 1) {
        const only = active.values().next().value!;
        stage(`Docking ${done} / ${total}: ${only.name} (${only.st})`);
      }
    };
    return {
      update(key: string, f: number, name: string, st: string) { active.set(key, { f: Math.max(0, Math.min(1, f)), name, st }); paint(); },
      done(key: string) { active.delete(key); paint(); },
    };
  };

  /** Ligand jobs for Prepare: uploaded molecules, uploaded SMILES, then the SMILES text. */
  function jobs(): LigandJob[] {
    const f: LigandJob[] = files.map((x) => ({ name: x.name.replace(/\.\w+$/, ''), smiles: '', text: x.text, format: x.format as LigandJob['format'] }));
    return [...f, ...[...libSmiles, ...parseSmilesList($<HTMLTextAreaElement>('smiles').value)].map((l) => ({ ...l, text: l.smiles, format: 'smi' as const }))];
  }

  let stickAt: { center: [number, number, number]; radius: number } | null = null; // picked pocket: its residues stay as sticks after a redraw
  /** After a receptor redraw: restore pocket sticks without altering the user's camera view. */
  const reStick = () => { if (stickAt) viewer.pocketSticks(stickAt.center, stickAt.radius); };

  const isBlind = () => wholeProt;
  /** The run settings as set in the panel right now. */
  const settings = (): RunSettings => {
    const v = VERSIONS[$<HTMLInputElement>('preset').value === 'quick' ? 'quick' : 'normal'];
    const box = boxCtl.get(), spacing = gridSpacingForBox(box);
    const rawPh = num('ph');
    const ph = Number.isFinite(rawPh) ? Math.round(Math.max(0, Math.min(14, rawPh)) * 100) / 100 : 7.4;
    return { engine, gpuShare: effShare(), version: wideMode ? `${v.label}-w` : v.label, quickShare: v.early, ...(wideMode && { wideMode: true }), ...(spacing !== 0.375 && { spacing }),
      exhaustiveness: clampInt(num('exh'), 1, 128, 8), seed: clampInt(num('seed'), 0, 2147483647, 42), numModes: clampInt(num('modes'), 1, 20, 9), ph,
      box, prepared, environment: $('env').textContent ?? '', startedAt: new Date().toISOString() };
  };

  const refresh = () => {
    const linked = !$('sharelink').hidden; // not shared: a dashed placeholder stands where the QR code will be
    $('qrimg').hidden = !linked; $('qrph').style.display = linked ? 'none' : 'grid'; $<HTMLButtonElement>('sendlink').disabled = !linked;
    const preset = $<HTMLInputElement>('preset').value;
    root.querySelectorAll<HTMLElement>('[data-preset]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.preset === preset)));
    $('widetog').setAttribute('aria-pressed', String(wideMode));
    const wn = $('widenote');
    wn.hidden = !wideMode;
    wn.textContent = wideMode
      ? (wholeProt
        ? (preset === 'quick'
          ? 'Whole-protein Wide-Quick mode (shared 3D octree on CPU; GPU disabled): faster for triage; switch to Standard + Wide for blind pose accuracy.'
          : 'Whole-protein Wide mode: using QuickVina-W shared 3D spatial octree on CPU (GPU disabled).')
        : (preset === 'quick'
          ? 'Pocket Wide-Quick mode (shared 3D octree + early stopping on CPU; GPU disabled): preserves flexible-ligand recovery & early enrichment.'
          : 'Pocket Wide mode: using shared 3D spatial octree on CPU (GPU disabled).'))
      : '';
    const off = (id: string, disabled: boolean) => { $<HTMLButtonElement>(id).disabled = disabled; };
    off('widetog', busy || !!room);
    off('gpubtn', busy || !gpuB || wideMode); // read when a run starts; disabled in Wide mode where CPU runs shared 3D octree search
    const hasDocked = rows.some((r) => r.ligand && r.poses.length);
    for (const id of ['expcsv', 'exppymol']) off(id, !hasDocked);
    $('post').hidden = busy || !hasDocked; // post-analysis: only on a finished run
    off('prep', busy || !!room || !raw || !(pocketsDone || isBlind() || boxCtl.detectFailed()) || !jobs().length); // failed pocket detection or Whole-protein blind mode: no fpocket required
    $('prep').classList.toggle('done', prepared); // grey once prepared, so the step reads as finished
    off('run', busy || !prepared || !receptor || !ligands.length || !valid_);
    off('session', !raw || !receptor || !(prepared || rows.some((r) => r.poses.length))); // also during a run: the file carries what is finished so far
    off('share', (busy && !running) || !!room || !prepared || !receptor || !ligands.length || !valid_); // a running local run can be shared: its finished ligands go into the room and a peer's finished ones are skipped
    $('leave').hidden = !room;
    const left = running && !sh ? rows.filter((r) => r.mol && !r.poses.length && !r.t1).length : lastRun ? pendingRows(rows, lastRun, settings()).length : 0; // during a run: what no ligand has finished yet (failed ones count as finished)
    const open = sh?.campaign ? campaignLeft(sh.campaign) : null, dead = sh?.stuck().length ?? 0; // dead: failed on this and every connected computer
    $('run').textContent = open !== null ? (open - dead ? `Dock for the shared run (${open - dead} left)` : dead ? `Shared run finished (${dead} failed)` : 'Shared run finished') : left ? `${running && !lastRun?.resumed ? 'Docking' : 'Continue docking'} (${left} left)` : 'Run docking';
    for (const id of ['rec', 'lig', 'smiles', 'ph', 'open', 'example']) $<HTMLInputElement>(id).disabled = busy || !!room; // inputs locked while a run or prepare is in flight, and for a shared run (every browser must hold the same inputs)
    root.querySelectorAll('fieldset').forEach((f, i) => { f.disabled = loaded && i < 4; }); // steps 1-3 and the search settings; the Run step stays usable
    $('rec').classList.toggle('done', !!raw); $('lig').classList.toggle('done', files.length + libSmiles.length > 0); // green upload button: this input is loaded (also after a restored run)
  };

  const snapshot = (): RunState | null => (raw && receptor ? {
    v: 1, saved: new Date().toISOString(), raw, receptor, smilesText: $<HTMLTextAreaElement>('smiles').value, prepared,
    preset: $<HTMLInputElement>('preset').value, ...(wideMode && { wideMode: true }), exhaustiveness: clampInt(num('exh'), 1, 128, 8), seed: clampInt(num('seed'), 0, 2147483647, 42), numModes: clampInt(num('modes'), 1, 20, 9), box: boxCtl.get(),
    rows: rows.map(({ shown: _shown, ...r }) => r), lastRun,
    gpuShare: rawShare(), sticks: $<HTMLInputElement>('stk').checked, pockets, pocket: pocketRank,
  } : null);
  /** A saved run still on offer is never overwritten without the user saying so. */
  const offerOpen = () => !$('resume').hidden;
  const replaceSaved = () => {
    if (!offerOpen()) return true;
    if (!confirm('A saved run is still waiting. Going on replaces it. Continue?')) return false;
    $('resume').hidden = true; return true;
  };
  /** Where the run is kept: the browser store always, plus the session file where the browser lets the page rewrite a file it was given (Chromium). */
  type Handle = { name: string; createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> };
  let fileH: Handle | null = null, writing = false, dirty = false;
  /** Status line under the Run row: the last successful save, or the error that stopped one (an error stays until a save succeeds again). */
  const storeNote = (m: string) => { $('storenote').textContent = m || 'Not saved yet'; };
  const sessionFilename = (s: RunSettings) => `vinatogether-session-${s.startedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
  const sessionBlob = (state: RunState) => {
    const s = lastRun ?? settings();
    const data = { ...buildSession({ name: raw!.name, format: raw!.format, original: raw!.text, used: receptor!.text },
      rows.map((r) => ({ name: r.name, smiles: r.smiles, input: r.input, inputFormat: r.inputFormat, dockedText: r.mol?.text ?? null, status: r.status, secs: r.secs, started: r.t0 ?? null, finished: r.t1 ?? null, ligand: r.ligand, poses: r.poses })), s),
      // shortcut: the resume block repeats inputs and poses already in the readable part (about 2x file size), split it out if session files of big libraries get too large
      resume: encodeState(state) };
    return { blob: new Blob([JSON.stringify(data)], { type: 'application/json' }), name: sessionFilename(s) };
  };
  /** createWritable writes a swap file and replaces the real one on close: an aborted write leaves the old file whole. */
  const writeFile = async (h: Handle, blob: Blob) => { const w = await h.createWritable(); try { await w.write(blob); await w.close(); } catch (e) { await w.abort().catch(() => {}); throw e; } };
  /** Writes the whole current state to the browser store and the session file. One write at a time; a call during a write only marks the state dirty, so the
   *  next write takes the newest state (two lanes finishing together end in one more write, never an older state over a newer one). Never throws: a run goes on without storage. */
  let fileErr = ''; // why the linked file stopped updating; a browser-copy success must not hide it
  const persist = async () => {
    if (writing) { dirty = true; return; }
    writing = true;
    try {
      do {
        dirty = false;
        const s = snapshot(); if (!s) break;
        const h = fileH, file = h ? sessionBlob(s).blob : null; // both copies are taken before the first await
        let saved = false, bad = false;
        await Promise.all([
          offerOpen() ? null : saveLast(s).then(() => { saved = true; }, (e) => { bad = true; storeNote(`This browser cannot keep the run between visits (${msg(e)}). Use Save to file to keep it.`); }), // a saved run still on offer is not overwritten
          h && file ? writeFile(h, file).then(() => { saved = true; fileErr = ''; }, (e) => { bad = true; if (fileH === h) fileH = null; fileErr = `The session file is no longer updated (${msg(e)}). Press Save to file to choose it again.`; storeNote(fileErr); }) : null,
        ]);
        if (saved && !bad && !fileErr) {
          const n = s.rows.filter((r) => r.poses.length).length;
          storeNote(`${h ? 'File updated' : 'Autosaved'} ${clock(s.saved)}${s.rows.length > 1 ? `, ${n} of ${s.rows.length} docked` : ''}`);
        }
      } while (dirty);
    } catch (e) { storeNote(`The run could not be saved (${msg(e)}). Use Save to file to keep it.`); } finally { writing = false; }
  };
  let throttlePending = false;
  const saver = throttledSave(() => { throttlePending = false; void persist(); }, 5000);
  const autosave = () => {
    // Small runs save after every ligand; large libraries (>20 ligands) throttle full-state writes to every 5 s (plus flush on hide/unload/finish).
    if (rows.length > 20) { throttlePending = true; saver.soon(); }
    else void persist();
  };
  const flushSave = () => { if (throttlePending) saver.flush(); else void persist(); };

  // a run on a phone: screen stays on, and the autosave is written out before a hidden tab can be killed
  // shortcut: per-ligand saves are throttled to one per 5 s (each rewrites every row); a kill loses at most the ligands since the last save
  // once a ligand has finished the saved run is worth protecting from storage eviction (phones evict first); asked once
  let askedPersist = false;
  const keepStored = () => { if (askedPersist) return; askedPersist = true; void navigator.storage?.persist?.().catch(() => {}); };
  const awake = keepAwake();
  let shareHold: (() => void) | null = null;
  const coarse = isCoarse(), boxCap = coarse ? PHONE_AUTO_CAP : MAX_SIZE, note = phoneNote();
  if (note) { $('phone').textContent = note; $('phone').hidden = false; }

  /** Puts a saved run (browser autosave or session file) back: inputs, settings, box, finished poses. */
  function restore(s: RunState, from: string) {
    raw = s.raw as RecInput; receptor = s.receptor as RecInput; prepared = s.prepared; pocketsDone = true; pockets = s.pockets ?? []; pocketRank = null; stickAt = null; openPick = null; poseFocus = false; selected = null; showAllRows = false;
    $<HTMLTextAreaElement>('smiles').value = s.smilesText; $<HTMLInputElement>('preset').value = s.preset === 'blind' ? 'normal' : s.preset;
    wideMode = Boolean(s.wideMode || s.preset === 'blind');
    wholeProt = wideMode && s.pocket == null;
    $<HTMLInputElement>('exh').value = String(s.exhaustiveness); $<HTMLInputElement>('seed').value = String(s.seed); $<HTMLInputElement>('modes').value = String(s.numModes);
    rows = s.rows.map((r) => ({ ...r, shown: 0, status: r.status === 'docking' ? 'interrupted, will be docked again' : r.status }));
    ligands = rows.flatMap((r) => (r.mol ? [r.mol] : []));
    files = rows.filter((r) => r.inputFormat !== 'smi').map((r) => ({ name: `${r.name}.${r.inputFormat}`, format: r.inputFormat, text: r.input, smiles: '' }));
    let typed = 0; try { typed = parseSmilesList(s.smilesText).length; } catch { /* over-long text: no rows were made from it */ }
    const smi = rows.filter((r) => r.inputFormat === 'smi'); // order: uploaded lists, then the text
    libSmiles = smi.slice(0, Math.max(0, smi.length - typed)).map((r) => ({ smiles: r.smiles, name: r.name }));
    lastRun = s.lastRun; loaded = true;
    $<HTMLInputElement>('rec').value = ''; $<HTMLInputElement>('lig').value = ''; boxCtl.receptorChanged();
    const r = raw;
    view(() => viewer.setReceptor(r.text, r.format));
    if (pockets.length) boxCtl.setPockets(pockets);
    view(() => viewer.setPockets(pockets, pick));
    if (s.pocket != null) {
      const keepWide = wideMode;
      pick(s.pocket);
      wideMode = keepWide;
    }
    boxCtl.setWhole(wholeProt);
    boxCtl.set(s.box); // after the pocket: a box edited by hand wins over the pocket's own box
    if (s.sticks !== undefined) { $<HTMLInputElement>('stk').checked = s.sticks; mirror(); view(() => viewer.setPocketSticks(s.sticks!)); }
    if (s.gpuShare !== undefined && rawShare() !== s.gpuShare) { setOn(s.gpuShare); }
    applyShare(); // ensures Blind mode updates GPU/CPU display and engine cleanly on restore
    renderRows(); refresh();
    show();
    $('resume').hidden = true;
    const left = lastRun ? pendingRows(rows, lastRun, settings()).length : 0;
    log(`${from}: ${rows.filter((x) => x.poses.length).length} of ${ligands.length} ligand(s) docked${left ? `; press "Continue docking" for the remaining ${left}` : ''}`);
  }

  /** A pocket chosen from the list or clicked in 3D: it becomes the box (wireframe redrawn) and is highlighted in both. */
  function pick(rank: number) {
    const p = pockets.find((q) => q.rank === rank);
    if (!p) return;
    pocketRank = rank;
    if (wholeProt) { wholeProt = false; wideMode = false; boxCtl.setWhole(false); applyShare(); }
    boxCtl.set(pocketBox(p));
    view(() => viewer.setPockets(pockets, pick, rank));
    view(() => viewer.focus(p.center, Math.max(...pocketBox(p).size) * 0.75));
    stickAt = { center: p.center, radius: Math.max(...p.size) / 2 + 2 };
    view(() => viewer.pocketSticks(stickAt!.center, stickAt!.radius));
    root.querySelectorAll<HTMLLIElement>('#pockets li').forEach((li) => li.classList.toggle('sel', Number(li.dataset.rank) === rank));
  }

  const boxCtl = mountBox($('boxui'), {
    onChange: (b, valid) => { valid_ = valid; view(() => viewer.setBox(b)); showEngine(); refresh(); },
    getReceptor: () => raw,
    onPockets: (ps) => { pockets = ps; pocketRank = null; pocketsDone = true; view(() => { viewer.setPockets(ps, pick); viewer.centre(); }); refresh(); },
    onWholeProtein: (on) => {
      wholeProt = on;
      wideMode = on;
      if (on) {
        pocketRank = null;
        pocketsDone = true;
        const p = $<HTMLInputElement>('preset');
        if (p.value !== 'normal') { p.value = 'normal'; }
        view(() => viewer.centre());
      }
      applyShare();
      refresh();
    },
  });
  root.querySelectorAll<HTMLElement>('[data-preset]').forEach((b) => b.addEventListener('click', () => { const p = $<HTMLInputElement>('preset'); p.value = b.dataset.preset!; p.dispatchEvent(new Event('input')); }));
  $('preset').addEventListener('input', () => { applyShare(); refresh(); });
  $('widetog').addEventListener('click', () => { wideMode = !wideMode; applyShare(); refresh(); });
  { // both pocket view switches sit on the Detect pockets line
    const row = $('pockvis').parentElement!;
    $('wholeprot').after($('pockvis'), $('stk').closest('label')!);
    row.remove();
  }
  // the same two switches again beside Show last (owner: wanted in both places): they act directly, since the originals are locked after a session is loaded
  const mirror = () => { $('pockvis2').setAttribute('aria-pressed', $('pockvis').getAttribute('aria-pressed')!); $('stk2').setAttribute('aria-pressed', String($<HTMLInputElement>('stk').checked)); };
  $('pockvis2').addEventListener('click', () => boxCtl.togglePockets());
  $('stk2').addEventListener('click', () => { const s = $<HTMLInputElement>('stk'); s.checked = !s.checked; s.dispatchEvent(new Event('change')); });
  root.addEventListener(POCKETS_VISIBLE, mirror);
  $('stk').addEventListener('change', mirror);
  $('sendlink').addEventListener('click', async () => {
    const url = $<HTMLInputElement>('sharelink').value;
    try {
      const qrSrc = $<HTMLImageElement>('qrimg').src;
      const bytes = dataUrlToBytes(qrSrc) as BlobPart;
      const file = new File([bytes], 'vinatogether-qr.gif', { type: 'image/gif' });
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ title: 'VinaTogether run', text: url, files: [file] });
      else if (navigator.share) await navigator.share({ title: 'VinaTogether run', url });
      else { await navigator.clipboard.writeText(url); $('sharemsg').textContent = 'link copied'; }
    } catch (e) { if ((e as Error).name !== 'AbortError') $('sharemsg').textContent = `could not send: ${(e as Error).message}`; } // AbortError = the user closed the share sheet
  });
  root.addEventListener('click', (e) => { const li = (e.target as Element).closest<HTMLLIElement>('#pockets li'); if (li) pick(Number(li.dataset.rank)); });
  // left click = explore a residue (sticks + label); right click = centre the search box on it, size kept
  view(() => viewer.enableResidueClicks((c, name) => { boxCtl.set({ center: c, size: boxCtl.get().size }); log(`box centred on ${name}`); }));

  const gpuOn = (x: Backend) => x === 'webgpu' || x === 'webgl';
  let gpuWanted = true; // the GPU button, on by default; the CPU always docks (no GPU-only mode: the CPU is what catches a ligand stuck on the GPU)
  const rawShare = () => (gpuWanted ? 50 : 0); // GPU on = ligands dealt half and half, an idle side takes over the other's
  const setOn = (share: number) => { gpuWanted = share > 0; };
  let gpuB: Backend | null = null, cpuB: Backend = 'wasm-st'; // what this browser offers per kind of hardware; the GPU one is null without a usable GPU
  const effShare = () => (gpuB && !wideMode ? rawShare() : 0); // percent of ligands starting on GPU; 0 in Whole-protein blind mode so all ligands use QuickVina-W CPU octree
  const cores = () => navigator.hardwareConcurrency || 1;
  /** CPU threads while the GPU works alongside: one core is left to drive the GPU; null = all of them. */
  const cpuThreads = () => (effShare() > 0 && effShare() < 100 && cpuB === 'wasm-mt' ? Math.max(1, cores() - 1) : null);
  /** What the CPU does on this device: `w` ligands at once, `threads` each (a search never uses more threads than its exhaustiveness). */
  const cpuPlan = (exh = num('exh'), wide = wideMode) => {
    const avail = cpuThreads() ?? cores(), mt = cpuB === 'wasm-mt', per = Math.max(1, Math.min(exh || 8, isCoarse() ? PHONE_THREADS : Infinity)); // a phone search is held to PHONE_THREADS, so several run side by side to fill the cores
    const bx = boxCtl.get(), largeBox = isBlind() || (bx.size[0] * bx.size[1] * bx.size[2] > 45 * 45 * 45);
    // Safari (macOS/iOS) and Firefox do not expose navigator.deviceMemory; cap coarse-pointer phones conservatively to 2 GB so they don't OOM with many parallel Wasm workers.
    const memGB = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? (isCoarse() ? 2 : undefined);
    // Wide mode runs 1 thread per ligand across parallel workers so QuickVina-W's shared spatial octree stays sequential and deterministic.
    if (wide) {
      const capGB = largeBox ? Math.max(1, Math.floor((memGB ?? (isCoarse() ? 2 : 4)) / 2)) : memGB;
      return { w: cpuWidth(avail, 1, capGB), share: 1, threads: 1 };
    }
    const w = largeBox ? 1 : cpuWidth(avail, mt ? per : 1, memGB);
    return { w, share: Math.floor(avail / w), threads: mt ? Math.min(per, Math.floor(avail / w)) : 1 };
  };
  const showEngine = (why = '') => {
    const g = effShare(), gpu = gpuB === 'webgpu' ? 'WebGPU' : 'WebGL2', { w, threads } = cpuPlan(), n = w > 1 ? w * threads : wideMode ? 1 : cpuThreads() ?? cores();
    const cpu = !wideMode && cpuB === 'wasm-mt' ? `CPU, parallel (${n} threads)` : w > 1 ? `CPU, ${w} threads` : 'CPU, single thread';
    $('qc').textContent = g > 0
      ? (isBlind() ? `Compute: GPU (${gpu}) + ${cpu} (Blind: CPU QVina-W + GPU)` : `Compute: GPU (${gpu}) + ${cpu}`)
      : (isBlind() ? `Compute: ${cpu} (Blind QVina-W)` : `Compute: ${cpu}`);
    $('gpubtn').setAttribute('aria-pressed', String(g > 0));
    if (why.includes('fell back')) $('qc').textContent += ` (${why})`; // only a runtime step-down is worth showing
  };
  /** The primary engine (shared runs, the session file) is the GPU one when the GPU gets any work. */
  const applyShare = () => { engine = effShare() > 0 ? gpuB! : wideMode ? 'wasm-st' : cpuB; showEngine(); };
  $('exh').addEventListener('input', () => showEngine()); // the thread count shown follows the exhaustiveness
  $<HTMLInputElement>('stk').addEventListener('change', (e) => { const on = (e.target as HTMLInputElement).checked; view(() => viewer.setPocketSticks(on)); });
  let gen = 0;
  const probe = async () => { // GPU and CPU are probed once; a missing GPU says so and leaves the slider at CPU 100%
    const my = ++gen;
    const [g, c] = await Promise.all([detectBackend(undefined, true), detectBackend(undefined, false)]);
    if (my !== gen) return;
    gpuB = gpuOn(g.backend) ? g.backend : null; cpuB = c.backend;
    // #env is hidden: the technical detail goes into the session file and the GPU button's tooltip only
    if (!gpuB) { setOn(0); $('env').textContent = `GPU is not offered by this browser (${g.reason}); staying on CPU.`; $('gpubtn').title = 'No usable GPU in this browser'; }
    else {
      $('env').textContent = `${g.reason}; crossOriginIsolated=${self.crossOriginIsolated}`; $('gpubtn').title = `Dock on the graphics card (${gpuB === 'webgpu' ? 'WebGPU' : 'WebGL2'})`; // both lanes start on (owner rule); an idle CPU takes over a ligand a slow GPU holds (lanes.ts)
    }
    $('env').dataset.isolated = String(self.crossOriginIsolated);
    applyShare(); refresh();
  };
  $<HTMLButtonElement>('cpubtn').disabled = true; $('cpubtn').title = 'The processor always docks; the GPU works alongside it';
  $('gpubtn').addEventListener('click', () => { gpuWanted = !gpuWanted; applyShare(); refresh(); });
  void probe(); // GPU 100% unless the browser has none; a runtime failure on the GPU steps down the ladder (src/ui/engine.ts)

  /** All files chosen in an input, in order; unsupported extensions are reported and skipped. */
  async function loadAll<F extends string>(id: string, formats: Record<string, F>): Promise<Array<MolInput & { format: F }>> {
    const out: Array<MolInput & { format: F }> = [];
    for (const f of Array.from($<HTMLInputElement>(id).files ?? [])) {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
      if (!Object.hasOwn(formats, ext)) { log(`unsupported file type .${ext}`); continue; }
      out.push({ name: f.name, format: formats[ext], text: await f.text() });
    }
    return out;
  }

  const sizeCache = new WeakMap<Ligand, ReturnType<typeof sizes>>();
  const cachedSizes = (l: Ligand) => { let s = sizeCache.get(l); if (!s) { s = sizes(l); sizeCache.set(l, s); } return s; };

  function renderRows() {
    const when = (iso: string) => new Date(iso).toLocaleString([], { hour12: false }), t0s = rows.flatMap((r) => r.t0 ?? []).sort(), t1s = rows.flatMap((r) => r.t1 ?? []).sort();
    const t0 = lastRun?.startedAt ?? t0s[0], allDone = rows.every((r) => !r.mol || r.t1 || r.poses.length); // a run with ligands still queued is not finished
    const compute = rows.reduce((s, r) => s + (r.secs ?? 0), 0), lag = rows.reduce((s, r) => s + (r.lag ?? 0), 0); // search time summed over every result, whichever computer or device made it; preparing and waiting is summed apart
    const devs = new Set(rows.filter((r) => r.poses.length).map((r) => parts(r.status)).filter((p) => p[0]).map((p) => p[0])); // each computer/phone counts once across GPU + CPU lanes
    $('runtime').textContent = !t0s.length ? '' : `Started: ${when(t0)}, ` + (busy ? 'running…' : !t1s.length || !allDone ? 'not finished' : `finished: ${when(t1s[t1s.length - 1])}\nDuration: ${span(Date.parse(t0), Date.parse(t1s[t1s.length - 1]))}`) + (compute ? `\nTotal compute in ${devs.size} device${devs.size === 1 ? '' : 's'}: ${span(0, compute * 1000)} (sum of docking times)` : '') + (lag >= 1 ? `\nPreparing and waiting: ${span(0, lag * 1000)} (grids, engine start, queue; not docking)` : ''); // one fact per line (#runtime is white-space: pre-line)
    const tb = $('results').querySelector('tbody')!;
    const refocus = tb.contains(document.activeElement); // the rebuild destroys the focused control: keyboard users keep their place
    tb.innerHTML = '';
    const dead = new Set((sh?.stuck() ?? []).map((i) => ligands[i])); deadN = dead.size;
    const idc = busy ? 'N0' : $<HTMLSelectElement>('corr').value || 'N0'; // a correction is a view of the finished run: raw while docking
    const docked = rows.filter((r) => r.ligand && r.poses.length);
    const vals = new Map<Row, Array<number | null>>(); let why = '';
    if (idc !== 'N0') {
      try { // every pose of every docked ligand, corrected for its ligand's size; the N7 line is fitted on the best poses
        const best = docked.map((r) => ({ affinity: r.poses[0].affinity, ...cachedSizes(r.ligand!) }));
        const all = docked.flatMap((r) => r.poses.map((p) => ({ affinity: p.affinity, ...cachedSizes(r.ligand!) })));
        const v = correct(idc, all, best); let at = 0;
        docked.forEach((r) => { vals.set(r, v.slice(at, at + r.poses.length)); at += r.poses.length; });
      } catch (e) { why = msg(e); vals.clear(); } // not computable: the raw values stay, with the reason shown
    }
    const on = vals.size > 0;
    $('besth').textContent = on ? `best, ${idc} corrected` : 'best kcal/mol'; // the same column and modes, in corrected units
    $('corrmsg').textContent = why || (on ? 'View only: every score and mode below is the corrected value; docked affinities and poses are unchanged. Choose N0 to return to the docked values.' : '');
    const shown = (r: Row, k: number) => { const v = vals.get(r); return !v ? r.poses[k].affinity.toFixed(2) : v[k] === null ? '—' : v[k]!.toFixed(3); };
    const key = (r: Row) => (on ? vals.get(r)?.[0] ?? Infinity : r.poses[0]?.affinity ?? Infinity);
    const sorted = [...rows].sort((a, b) => key(a) - key(b) || (a.poses[0]?.affinity ?? Infinity) - (b.poses[0]?.affinity ?? Infinity) || a.name.localeCompare(b.name));
    const col: Record<string, (r: Row) => string | number> = { ligand: (r) => r.name, best: key, time: (r) => r.secs ?? Infinity, device: (r) => parts(r.status)[0], source: (r) => parts(r.status)[1], status: (r) => parts(r.status)[2], smiles: (r) => r.smiles };
    if (sortBy) { const f = col[sortBy.k], d = sortBy.dir; sorted.sort((a, b) => { const x = f(a), y = f(b); return (x < y ? -1 : x > y ? 1 : 0) * d; }); } // stable: ties keep the score order
    const by = sortBy;
    root.querySelectorAll<HTMLElement>('#results th[data-k]').forEach((th) => th.setAttribute('aria-sort', by && by.k === th.dataset.k ? (by.dir > 0 ? 'ascending' : 'descending') : 'none'));
    const visible = showAllRows || sorted.length <= MAX_DOM_ROWS ? sorted : sorted.slice(0, MAX_DOM_ROWS);
    let selTr: HTMLTableRowElement | null = null;
    visible.forEach((r, i) => {
      const tr = document.createElement('tr');
      const lit = follow ? r === selected && !!r.poses.length : chosen.has(r);
      if (lit) tr.classList.add('sel');
      if (r === selected) selTr = tr;
      const [device, source, status] = parts(r.mol && !r.poses.length && dead.has(r.mol) ? `failed on every connected computer: ${r.status.replace(/^failed on this computer: /, '')}` : r.status);
      tr.innerHTML = `<td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.poses.length ? '' : '—'}</td><td>${esc(device)}</td><td>${r.secs === null ? '' : r.secs.toFixed(1)}</td><td>${esc(source)}</td><td>${esc(status)}</td><td>${esc(r.smiles)}</td>`;
      if (r.poses.length) { // every mode of this ligand: the top one is shown first; the open list follows the arrow keys live
        const wrap = document.createElement('div'); wrap.className = 'pp';
        const btn = document.createElement('button');
        btn.type = 'button'; btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', String(openPick === r));
        btn.textContent = `mode ${r.shown + 1}: ${shown(r, r.shown)}`;
        btn.onclick = (e) => { e.stopPropagation(); poseFocus = true; openPick = openPick === r ? null : r; pickMode(r); show(); };
        wrap.append(btn);
        if (openPick === r) {
          const ul = document.createElement('ul'); ul.setAttribute('role', 'listbox');
          r.poses.forEach((_p, k) => {
            const li = document.createElement('li');
            li.textContent = `mode ${k + 1}: ${shown(r, k)}`;
            if (k === r.shown) li.className = 'cur';
            li.setAttribute('role', 'option'); li.setAttribute('aria-selected', String(k === r.shown)); keyClick(li);
            li.onclick = (e) => { e.stopPropagation(); poseFocus = true; r.shown = k; openPick = null; pickMode(r); show(); };
            ul.append(li);
          });
          wrap.append(ul);
        }
        tr.children[2].append(wrap);
      }
      tr.tabIndex = 0; tr.setAttribute('aria-selected', String(tr.classList.contains('sel')));
      tr.onkeydown = (e) => { if (e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tr.click(); } };
      tr.onclick = () => {
        poseFocus = false;
        if (openPick) openPick = null; // clicking a ligand row exits pose selection
        if (follow) { follow = false; chosen.clear(); syncPill(); } // the first manual pick leaves "Show last"
        if (!chosen.delete(r)) { chosen.add(r); selected = r; } else selected = [...chosen].pop() ?? r;
        show(); refresh();
      };
      tb.appendChild(tr);
    });
    if (visible.length < sorted.length) {
      const more = document.createElement('tr');
      more.className = 'more-row';
      const td = document.createElement('td');
      td.colSpan = 8;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'showall';
      btn.textContent = `Showing top ${visible.length} of ${sorted.length} rows — Show all ${sorted.length} rows (Exports always include all rows)`;
      btn.onclick = () => { showAllRows = true; renderRows(); };
      td.appendChild(btn);
      more.appendChild(td);
      tb.appendChild(more);
    }
    const targetTr = selTr ?? tb.querySelector<HTMLTableRowElement>('tr.sel');
    if (refocus && targetTr) (poseFocus ? targetTr.querySelector<HTMLElement>('.pp button') ?? targetTr : targetTr).focus();
    lastSorted = sorted;
    return sorted;
  }

  /** The mode list decides what is shown: its ligand replaces "Show last" and any clicked rows it is not part of. */
  const pickMode = (r: Row) => {
    if (follow ? selected !== r : !chosen.has(r)) { follow = false; chosen.clear(); chosen.add(r); syncPill(); }
    selected = r;
  };
  const syncPill = () => $('showlast').setAttribute('aria-pressed', String(follow));
  $('showlast').addEventListener('click', () => { follow = true; chosen.clear(); syncPill(); show(); }); // always jumps to the newest result; picking a row leaves it
  root.querySelectorAll<HTMLElement>('#results th[data-k]').forEach((th) => { // click: ascending, again: descending, again: back to best first
    th.tabIndex = 0; keyClick(th);
    th.onclick = () => { const k = th.dataset.k!; sortBy = sortBy?.k !== k ? { k, dir: 1 } : sortBy.dir > 0 ? { k, dir: -1 } : null; renderRows(); };
  });
  /** The viewer shows exactly one set: the newest docked result (Show last) or the rows the user picked. */
  function show() {
    const rec = receptor ?? undefined;
    const done = rows.filter((x) => x.poses.length && x.t1).sort((a, b) => (a.t1! < b.t1! ? 1 : -1))[0]; // after a reload: the ligand that finished last
    const newest = latest?.poses.length ? latest : done ?? lastSorted.find((x) => x.poses.length) ?? null; // no finish times (old save): the best one
    const set = follow ? (newest ? [newest] : []) : [...chosen];
    if (follow && newest) selected = newest;
    const docked = set.filter((x) => x.ligand && x.poses.length).map((x) => ({ ligand: x.ligand!, pose: x.poses[x.shown], row: x }));
    if (docked.length) { const at = Math.max(0, docked.findIndex((d) => d.row === selected)); view(() => { if (viewer.showPoses(docked, at, rec)) reStick(); }); }
    else if (set.length === 1 && set[0].mol && rec) view(() => { if (viewer.showPrepared(rec, ligands, ligands.indexOf(set[0].mol!), boxCtl.get())) reStick(); });
    renderRows(); // the highlight follows what is shown
  }

  /** Inputs changed: prepared ligands are stale (the receptor keeps its hydrogens). An uploaded file is dockable as is. */
  const resetLigands = () => {
    ligands = [...files]; selected = null; openPick = null; poseFocus = false; prepared = false; showAllRows = false;
    rows = ligands.map((mol) => ({ name: mol.name.replace(/\.\w+$/, ''), smiles: '', mol, ligand: null, poses: [], shown: 0, input: mol.text, inputFormat: mol.format, secs: null, status: 'not prepared (pH 7.4)' }));
    renderRows();
  };

  // state and box controls first in every handler: a 3D error must not leave them stale
  $('rec').addEventListener('change', async () => {
    files = []; libSmiles = []; pockets = []; pocketRank = null; stickAt = null; pocketsDone = false; wideMode = false;
    raw = (await loadAll('rec', RECEPTOR_FORMATS))[0] ?? null;
    receptor = raw;
    $<HTMLInputElement>('lig').value = ''; boxCtl.receptorChanged();
    applyShare();
    resetLigands();
    const r = raw;
    if (r) view(() => viewer.setReceptor(r.text, r.format));
    view(() => viewer.setPockets([], pick));
    refresh();
  });
  $('lig').addEventListener('change', async () => {
    const picked = await loadAll('lig', LIGAND_FORMATS);
    files = []; libSmiles = []; // cleared after the read: two overlapping change events must not both append
    for (const x of picked) {
      for (const j of splitLigandFile(x.name, x.format, x.text)) {
        if (j.format === 'smi') libSmiles.push({ smiles: j.smiles, name: j.name });
        else files.push({ name: j.name, format: j.format, text: j.text, smiles: '' });
      }
    }
    const f = files.at(-1); // 3D preview follows the last file; all files are docked
    if (f) {
      const boxes = files.map((x) => autoBox(parseCoords(x.text), undefined, boxCap)).filter((b): b is NonNullable<typeof b> => !!b); // one box per ligand, the biggest wins
      const big = boxes.reduce<(typeof boxes)[number] | null>((a, b) => (!a || b.size[0] > a.size[0] ? b : a), null);
      boxCtl.set(big ?? boxCtl.get());
      view(() => viewer.setLigand(f.text, f.format));
    }
    resetLigands();
    refresh();
  });
  $('smihelp-btn').addEventListener('click', () => {
    const note = $('smihelp-note');
    const open = note.hidden;
    note.hidden = !open;
    $('smihelp-btn').setAttribute('aria-expanded', String(open));
  });
  $('smiles').addEventListener('input', () => { resetLigands(); refresh(); });
  for (const id of ['preset', 'exh', 'seed', 'modes']) $(id).addEventListener('input', refresh); // changed settings turn "Continue" back into a full run
  $('corr').innerHTML = CORRECTIONS.map((c) => `<option value="${c.id}" title="${esc(c.hint)}">${esc(c.label)}</option>`).join('');
  $('corrlist').innerHTML = CORRECTIONS.map((c) => `<li><b>${esc(c.label)}</b>: ${esc(c.hint)}</li>`).join('');
  $('corr').addEventListener('change', () => { renderRows(); });
  // a setting or pocket changed after Prepare is saved too, so a restored run shows the panel as it was left
  const saveChoice = () => { if (prepared && !busy) autosave(); };
  root.addEventListener('change', saveChoice);
  root.addEventListener('click', (e) => { if ((e.target as Element).closest('#pockets li')) saveChoice(); });

  $('clearsaved').addEventListener('click', async () => {
    await clearLast().catch(() => {});
    $('resume').hidden = true;
    storeNote('Saved browser copy cleared');
  });

  $('example').addEventListener('click', async () => {
    if (busy || room || !replaceSaved()) return;
    try {
      const res = await fetch('./example-session.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      restore(decodeState(await res.json()), 'loaded example run (3PTB trypsin)');
      autosave();
    } catch (e) { log(`cannot load example: ${msg(e)}`); }
  });
  $('open').addEventListener('change', async () => {
    const input = $<HTMLInputElement>('open'), f = input.files?.[0];
    if (!f || busy) return;
    if (replaceSaved()) {
      try {
        const decoded = decodeState(JSON.parse(await f.text()));
        // Physically verify all pre-existing docked poses via ResultVerifier and badge any unverified rows
        const molList: MolInput[] = [];
        for (const r of decoded.rows) if (r.mol) molList.push(r.mol);
        let unverified = 0;
        const hasAnyPoses = decoded.rows.some((r) => r.poses.length > 0);
        if (hasAnyPoses) {
          const checkBox = decoded.lastRun?.box ?? decoded.box;
          const checkModes = decoded.lastRun?.numModes ?? decoded.numModes;
          const v = createResultVerifier(decoded.receptor, molList, checkBox, checkModes);
          let mAt = 0;
          for (const r of decoded.rows) {
            const idx = r.mol ? mAt++ : -1;
            if (!r.poses.length) continue;
            if (idx < 0 || !r.ligand) {
              unverified++;
              if (!r.status.includes('[unverified]')) r.status = `${r.status} [unverified]`;
              continue;
            }
            const payload = { engine: decoded.lastRun?.engine ?? 'wasm-st', secs: r.secs ?? 0, ligand: r.ligand, poses: r.poses };
            if (v.verify(idx, payload)) {
              r.poses = v.canonicalPoses(idx, r.poses);
            } else {
              unverified++;
              if (!r.status.includes('[unverified]')) r.status = `${r.status} [unverified]`;
            }
          }
        }
        restore(decoded, `opened ${f.name}`);
        if (unverified > 0) log(`${$('log').textContent} — warning: ${unverified} pose set(s) failed local AutoDock Vina physics verification ([unverified])`);
        autosave();
      } catch (e) { log(`cannot open session: ${msg(e)}`); }
    }
    input.value = '';
  });
  // a run left behind by a reload, a crash or a closed browser is offered once, never restored silently (deferred on #join= links until explicit user action)
  let checkedSaved: Promise<void> | null = null;
  const checkSavedRun = (): Promise<void> => {
    if (checkedSaved) return checkedSaved;
    checkedSaved = loadLast().then((s) => {
      if (!s || raw) return;
      const el = $('resume');
      el.innerHTML = `Saved run found: ${esc(s.raw.name)}, ${s.rows.filter((r) => r.poses.length).length} of ${s.rows.filter((r) => r.mol).length} ligand(s) docked, saved ${esc(s.saved.slice(0, 16).replace('T', ' '))} UTC. <button id="resume-go" type="button">Restore</button> <button id="resume-no" type="button">Discard</button>`;
      el.hidden = false;
      $('resume-go').onclick = async () => {
        if (busy || (raw && !confirm('Replace what is loaded now with the saved run?'))) return;
        let j: Join | null = null;
        if (room) { // in a shared run only the copy of its inputs can be restored, and then this browser holds them
          j = await host(sharedInputs(s));
          if (j.id !== linkId) { shareMsg('this saved run is not the one of the shared link; not restored'); return; }
          if (busy || sh?.campaign) return; // the inputs arrived from a peer meanwhile
        }
        el.hidden = true; restore(s, 'restored the saved run');
        if (j) await hold(j);
      };
      // discarding inside a shared run also leaves it (like "Leave shared run"): otherwise the inputs stay locked with nothing loaded
      $('resume-no').onclick = async () => {
        if (!confirm(room ? 'Delete the saved run and leave the shared run? This cannot be undone.' : 'Delete the saved run? This cannot be undone.')) return;
        el.hidden = true;
        await clearLast().catch(() => {}); // finished before the page reloads at the plain address
        if (room) $('leave').click();
      };
    }).catch(() => { /* no browser store: the session file still works */ });
    return checkedSaved;
  };
  if (!openRoom || !parseLink(location.hash)) void checkSavedRun();

  $('prep').addEventListener('click', async () => {
    if (!raw) return;
    const list = jobs();
    if (!raw || !list.length || !replaceSaved()) return;
    const src = raw;
    busy = true; refresh(); prepLog(''); log(''); prog.value = 0;
    try {
      // Preserve pre-prepared PDBQT receptors untouched (do not strip user cofactors/bridging waters/protonation)
      const cleaned = raw.format === 'pdbqt'
        ? { text: raw.text, report: { removedHeterogens: [], waters: 0, altlocs: 0, chainBreaks: [], models: 0, mse: 0 } }
        : cleanReceptor(raw.text);
      const rawPh = num('ph');
      const ph = Number.isFinite(rawPh) ? Math.round(Math.max(0, Math.min(14, rawPh)) * 100) / 100 : 7.4;
      const res = await prepareAll({ receptor: { text: cleaned.text, format: raw.format }, ligands: list, ph }, (f, s) => { prog.value = f; stage(s); });
      const cr = cleaned.report;
      prepLog(raw.format === 'pdbqt'
        ? 'receptor PDBQT kept unchanged (already prepared)'
        : `receptor clean-up: ${cr.waters} waters, ${cr.removedHeterogens.length ? cr.removedHeterogens.join('/') : 'no'} heterogens, ${cr.altlocs} alt-conformer atoms removed; ${cr.chainBreaks.length ? 'chain breaks (missing residues are not rebuilt): ' + cr.chainBreaks.join(', ') : 'no chain breaks'}`);
      receptor = { name: src.name, format: res.receptor.format, text: res.receptor.text };
      ligands = []; rows = []; selected = null;
      list.forEach((j, i) => {
        const l = res.ligands[i];
        const puckers = l.ok && l.puckers && l.puckers.length > 1 ? l.puckers : undefined;
        const mol = l.ok && l.mol ? { name: j.name, smiles: j.smiles, format: j.format === 'pdbqt' ? 'pdbqt' : 'sdf', text: l.mol, ...(puckers && { puckers }) } : null;
        if (mol) ligands.push(mol);
        rows.push({ name: j.name, smiles: j.smiles, mol, ligand: null, poses: [], shown: 0, input: j.text, inputFormat: j.format, secs: null,
          status: mol ? `${l.atoms} atoms, charge ${l.charge}${l.gen3d ? (puckers ? `, 3D built (${puckers.length} ring puckers)` : ', 3D built') : ''}` : `prepare failed: ${l.error}` });
      });
      prepared = true;
      // prepared ligands (SMILES, SDF) are only known now: widen the box, never shrink it, keep its center (loop avoids spread call-stack overflow on >50k ligands)
      let need = 0;
      for (const m of ligands) need = Math.max(need, autoBox(parseCoords(m.text), undefined, boxCap)?.size[0] ?? 0);
      const cur = boxCtl.get();
      if (need > Math.min(...cur.size)) boxCtl.set({ center: cur.center, size: cur.size.map((s) => Math.max(s, need)) as [number, number, number] });
      prog.value = 1;
      const shiftNote = res.receptor.pkaShifted?.length
        ? `empirical pKa pH ${ph} shifted ${res.receptor.pkaShifted.length} residue(s): ${res.receptor.pkaShifted.slice(0, 6).map((s) => `${s.residue}→${s.state}(${s.pka})`).join(', ')}`
        : `empirical pKa pH ${ph} (no shifted residues)`;
      prepLog(`${$('prepout').textContent}\nreceptor ${src.name}: ${res.receptor.added} H added (reduce + ${shiftNote}); ${ligands.length} of ${list.length} ligand(s) ready`);
      view(() => { if (viewer.showPrepared(receptor!, ligands, ligands.length - 1, boxCtl.get())) reStick(); });
    } catch (e) { prepLog(msg(e)); } finally { busy = false; renderRows(); refresh(); flushSave(); }
  });

  const laneEngine: Record<Lane, Backend> = { gpu: 'wasm-st', cpu: 'wasm-st' }; // the engine each lane works on (set at the start of a run)
  /** One docking job on the lane's engine; docks multiple ring puckers (when present) and keeps the lowest-energy pose. */
  async function dock(mol: MolInput, s: RunSettings, lane: Lane, onProgress: (f: number, s: string) => void, stale?: () => boolean, slot = 0): Promise<DockOutcome & { backend: Backend }> {
    const rec = receptor!, plan = cpuPlan(s.exhaustiveness, Boolean(s.wideMode)), threads = plan.threads === 1 ? 1 : plan.w > 1 ? plan.share : cpuThreads(); // several ligands at once: each search gets its share of the cores
    const runOne = async (cand: MolInput, progFn: (f: number, st: string) => void): Promise<DockOutcome & { backend: Backend }> => {
      const startB: Backend = s.wideMode && lane === 'cpu' ? 'wasm-st' : laneEngine[lane];
      const out = await withEngineFallback(startB, (b) =>
        client.run(rec, cand, { box: s.box, exhaustiveness: s.exhaustiveness, seed: s.seed, numModes: s.numModes, quickShare: s.quickShare, ...(s.wideMode && { wideMode: true }), ...(s.spacing !== undefined && { spacing: s.spacing }), ...(threads !== null && { cpuThreads: threads }), ...(slot && { cpuSlot: slot }) }, b, progFn), stale);
      if (out.failed.length) {
        const ligandOnly = out.failed.every((f) => isLigandCapError(f.error));
        if (!ligandOnly) {
          laneEngine[lane] = out.backend;
          if (lane === 'gpu' && !gpuOn(out.backend)) { gpuB = null; setOn(0); } // the GPU device failed while searching: nothing is sent to it any more
          if (lane === 'gpu' || !gpuB) { applyShare(); s.engine = engine; s.gpuShare = effShare(); } // the session file names the engine that produced the poses
        }
        showEngine(`${out.failed.map((f) => `${f.backend} ${ligandOnly ? 'skipped' : 'failed'} (${f.error})`).join('; ')} -> fell back`);
      }
      return { ...out.value, backend: out.backend };
    };
    const puckers = mol.puckers && mol.puckers.length > 1 ? mol.puckers : null;
    if (!puckers) return runOne(mol, onProgress);
    let best: (DockOutcome & { backend: Backend }) | null = null;
    let totalMs = 0;
    for (let pi = 0; pi < puckers.length; pi++) {
      if (stale?.()) break;
      const cand: MolInput = { name: mol.name, format: mol.format, text: puckers[pi] };
      const cur = await runOne(cand, (f, st) => onProgress((pi + f) / puckers.length, `${st} (pucker ${pi + 1}/${puckers.length})`));
      totalMs += cur.result.elapsedMs;
      const curAff = cur.result.poses[0]?.affinity ?? Infinity;
      const bestAff = best?.result.poses[0]?.affinity ?? Infinity;
      if (!best || curAff < bestAff) best = cur;
    }
    if (!best) throw new Error('no pucker docked');
    return { ...best, result: { ...best.result, elapsedMs: totalMs } };
  }

  $('home').addEventListener('click', (ev) => { // the name goes back to the start page; finished ligands are kept by the autosave and come back with "Continue"
    ev.preventDefault();
    if ((running || room) && !confirm('Leave this page? A running ligand is lost; finished ones are saved and can be continued.')) return;
    if (room) leaveRoom();
    location.assign(location.pathname + location.search);
  });

  $('run').addEventListener('click', async () => {
    $<HTMLSelectElement>('corr').value = 'N0'; // a new run is shown as docked; the correction is chosen again after it
    if (sh) { await runShared(sh); return; }
    if (!receptor || !ligands.length) return;
    const rc = parseCoords(receptor.text), bx = boxCtl.get();
    const gap = rc.reduce((t, p) => Math.min(t, Math.hypot(p[0] - bx.center[0], p[1] - bx.center[1], p[2] - bx.center[2])), Infinity);
    if (gap > Math.max(...bx.size) / 2 + 5) { log('Search box is not near the target (ligand file in another coordinate frame?). Pick a pocket or right-click a residue to place the box.'); return; }
    busy = running = true; follow = true; chosen.clear(); latest = null; syncPill(); refresh(); log(''); prog.value = 0;
    const unhold = awake.hold();
    let n = 0;
    try {
      // same settings and an unfinished run: only the ligands without poses are docked (a ligand cut off mid-search starts again)
      const now = settings(), todo = pendingRows(rows, lastRun, now);
      lastRun = todo.length ? { ...now, startedAt: lastRun!.startedAt, resumed: true } : now;
      const queue = todo.length ? ligands.filter((m) => todo.some((r) => r.mol === m)) : ligands;
      for (const m of queue) { const r = rows.find((x) => x.mol === m); if (r) r.t1 = null; } // unfinished until its own result lands, also a ligand that failed in the earlier run
      n = queue.length;
      laneEngine.gpu = gpuB ?? 'wasm-st'; laneEngine.cpu = cpuB; // both lanes take their share at the same time; an idle lane takes over the other's ligands
      const tracker = createProgressTracker(n, () => rows.filter((r) => r.t1).length);
      // a fresh run drops every old result first, so a save made part-way never files old poses under the new settings
      if (!todo.length) for (const r of rows) if (r.mol) { r.poses = []; r.ligand = null; r.secs = null; r.lag = null; r.t0 = r.t1 = null; r.shown = 0; r.status = 'queued'; }
      const tries = new Map<Row, number>(); // searches running per ligand: 2 while the idle CPU also docks the one the GPU is still on
      // Search effort per ligand grows with 50 + heavy atoms (Vina's step rule; torsions are not known before docking).
      // shortcut: atom count only, add torsions once the prepared ligand carries them
      const size = (m: MolInput) => 50 + (m.text.match(/^(?:ATOM|HETATM)|^\s*-?\d+\.\d{4}\s*-?\d+\.\d{4}\s*-?\d+\.\d{4} (?!H )[A-Z]/gm)?.length ?? 0);
      // Longest-Job-First scheduling reduces tail stragglers across multi-lane CPU/GPU runs (stable sort preserves order on equal sizes).
      const ordered = queue.length > 2 ? [...queue].sort((a, b) => size(b) - size(a)) : queue;
      const cpuRate: number[] = []; // seconds per size unit of each ligand the CPU docked in this run: carries this run's box, exhaustiveness and hardware
      const cpuSlot = new Map<Row, number>(); // the CPU worker each ligand is on
      const localCpuW = cpuPlan(lastRun.exhaustiveness, Boolean(lastRun.wideMode)).w;
      await runLanes(ordered, effShare(), async (m, lane, i, rescue, slot = 0) => {
        const row = rows.find((r) => r.mol === m);
        if (!row || (rescue && row.t1)) return; // inputs were replaced (busy locks them, kept as a guard); or the GPU delivered it in the same instant
        if (sh?.campaign?.done[ligands.indexOf(m)]) return; // shared while running: another computer finished this ligand already
        if (!rescue) { row.status = 'docking'; row.poses = []; row.shown = 0; row.ligand = null; row.t0 = new Date().toISOString(); row.t1 = null; renderRows(); }
        tries.set(row, (tries.get(row) ?? 0) + 1);
        const workerSlot = lane === 'gpu' ? localCpuW : slot; // dedicated fallback slot prevents colliding with cpu0 if GPU steps down mid-run
        if (lane === 'cpu') cpuSlot.set(row, slot);
        if (rescue === 'stuck' && gpuOn(laneEngine.gpu)) client.cancel?.(laneEngine.gpu); // the ligand is the CPU's now: the GPU drops it and takes its next one
        const t0 = performance.now();
        const key = `${lane}:${workerSlot}`;
        const onProgress = (f: number, s: string) => tracker.update(key, f, m.name, s);
        let search: number | null = null; // the engine's own time for the search; null when it failed
        try {
          const { result, ligand, backend } = await dock(m, lastRun!, lane, onProgress, () => !!row.t1 || (lane === 'gpu' && tries.get(row)! > 1), workerSlot); // a GPU search the CPU took over is not retried down the ladder
          if (row.t1 || sh?.campaign?.done[ligands.indexOf(m)]) return; // other side delivered this ligand first, or (shared while running) another computer did
          row.ligand = ligand; row.poses = result.poses; row.shown = 0; row.status = `${backend}, ${result.poses.length} modes`; // the engine that made these poses, also for a ligand moved to the CPU
          search = result.elapsedMs / 1000;
          latest = row;
          keepStored();
        } catch (e) {
          if (row.t1 || tries.get(row)! > 1) return; // already delivered, or the other side is still on it and decides
          row.status = `failed: ${msg(e)}`;
        } finally { tries.set(row, tries.get(row)! - 1); tracker.done(key); }
        const el = (performance.now() - t0) / 1000;
        row.secs = search ?? el; row.lag = search === null ? null : Math.max(0, el - search); row.t1 = new Date().toISOString();
        if (lane === 'cpu' && row.poses.length) cpuRate.push(el / size(m)); // the stuck rule compares against the whole time a ligand takes here
        if (tries.get(row)) client.cancel?.(laneEngine[lane === 'gpu' ? 'cpu' : 'gpu'], cpuSlot.get(row)); // first result wins: the slower side stops at once (on the CPU only the worker on this ligand)
        if (latest === row) { refresh(); show(); } else { renderRows(); refresh(); } // show() updates the table too: avoid rebuilding DOM twice per ligand
        const si = ligands.indexOf(m), packed = row.poses.length ? pack({ engine: /^([^,]+), \d+ modes/.exec(row.status)?.[1] ?? lastRun!.engine, secs: row.secs ?? 0, ...(row.lag != null && { lag: row.lag }), ligand: row.ligand, poses: row.poses } satisfies SharedResult) : null;
        if (sh?.campaign && packed && !sh.campaign.done[si] && okShared(si, packed)) await sh.finish(si, packed); // shared while running: this result goes to the other computers too; one they would refuse never enters the run
        autosave(); // this ligand's result (or failure) is kept at once, from either lane
      }, (m) => { // stuck = on the GPU longer than 5 times what the CPU needs for a ligand of this size in this run, at least 20 s; no CPU result yet = no limit
        const s = [...cpuRate].sort((a, b) => a - b);
        return s.length ? Math.max(20000, 5000 * s[s.length >> 1] * size(m)) : Infinity;
      }, cpuPlan(lastRun.exhaustiveness, Boolean(lastRun.wideMode)).w);
    } finally { busy = running = false; unhold(); flushSave(); }
    prog.value = 1;
    const ok = rows.filter((r) => r.poses.length).length, bad = rows.filter((r) => !r.poses.length && /^(prepare )?failed/.test(r.status)).length;
    stage(`Done: ${ok} docked${bad ? `, ${bad} failed` : ''} on ${engine}`);
    renderRows();
    refresh();
    show(); // newest result (follow) or the chosen rows
  });

  const downloadBlob = (blob: Blob, name: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30_000); // delayed revoke prevents download cancellation in Firefox/Safari
  };
  const downloadText = (text: string, name: string, mime: string) => downloadBlob(new Blob([text], { type: mime }), name);
  const exportRows = (): { list: ExportRow[]; corrId: string; stamp: string } => {
    const s = lastRun ?? settings();
    const corrId = busy ? 'N0' : ($<HTMLSelectElement>('corr').value || 'N0');
    const docked = rows.filter((r) => r.ligand && r.poses.length);
    const vals = new Map<Row, Array<number | null>>();
    if (corrId !== 'N0' && docked.length) {
      try {
        const best = docked.map((r) => ({ affinity: r.poses[0].affinity, ...cachedSizes(r.ligand!) }));
        const all = docked.flatMap((r) => r.poses.map((p) => ({ affinity: p.affinity, ...cachedSizes(r.ligand!) })));
        const v = correct(corrId, all, best); let at = 0;
        docked.forEach((r) => { vals.set(r, v.slice(at, at + r.poses.length)); at += r.poses.length; });
      } catch { vals.clear(); }
    }
    const ordered = lastSorted.length ? lastSorted : rows;
    const list: ExportRow[] = ordered.map((r) => {
      const [device, source, status] = parts(r.status);
      return { name: r.name, smiles: r.smiles, ligand: r.ligand, poses: r.poses, secs: r.secs, device, source, status, corrected: vals.get(r) };
    });
    return { list, corrId, stamp: s.startedAt.slice(0, 19).replace(/[:T]/g, '-') };
  };
  $('expcsv').addEventListener('click', () => {
    const { list, corrId, stamp } = exportRows();
    downloadText(buildResultsCsv(list, lastRun ?? settings(), corrId), `vinatogether-results-${stamp}.csv`, 'text/csv;charset=utf-8');
  });
  $('exppymol').addEventListener('click', () => {
    const { list, stamp } = exportRows();
    const rec = receptor ?? raw;
    const p1m = buildPymolSession(rec ? { name: rec.name, text: rec.text, format: rec.format } : null, list, lastRun ?? settings());
    const name = `vinatogether-pymol-${stamp}.p1m`;
    downloadText(p1m, name, 'text/plain;charset=utf-8');
    storeNote(`Exported ${name}`);
    log(`Exported PyMOL session ${name} (${list.filter((r) => r.ligand && r.poses.length).length} docked ligand(s)).`);
  });

  $('session').addEventListener('click', async () => {
    const state = snapshot();
    if (!state) return;
    const suggestedName = sessionFilename(lastRun ?? settings());
    const pick = (window as unknown as { showSaveFilePicker?: (o: unknown) => Promise<Handle> });
    if (pick.showSaveFilePicker) { // Chromium: open picker immediately before JSON serialization so user activation never expires
      try {
        const h = await pick.showSaveFilePicker({ suggestedName, types: [{ description: 'VinaTogether session', accept: { 'application/json': ['.json'] } }] });
        const latest = snapshot() ?? state;
        const { blob } = sessionBlob(latest);
        await writeFile(h, blob);
        fileH = h; fileErr = '';
        storeNote(`Saved to ${h.name}`);
        log(`Saved to ${h.name}; the file is updated after every ligand.`);
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return; // user explicitly cancelled the save dialog
        // Fallback cleanly to standard browser download when File System Access is blocked/unavailable (SecurityError, portal failure, etc.)
      }
    }
    const latest = snapshot() ?? state;
    const { blob, name } = sessionBlob(latest);
    downloadBlob(blob, name);
    storeNote(`Downloaded ${name}`);
    log(`Saved session file ${name}. The run is also kept in this browser.`);
  });

  // --- shared run: other browsers that open the link dock ligands of the same list (src/share) ---
  const shareMsg = (m: string) => { $('sharemsg').textContent = m; };
  let alone = false, aloneTimer = 0; // set when nobody has joined 30 s after the room opened
  const peersLine = () => { if (!room) return; const n = room?.peers().length ?? 0; shareMsg(`${n} other computer(s) connected${sh?.campaign ? '' : '; waiting for one that holds the inputs'}${n === 0 && alone ? '. No other computer found yet. Mobile networks often block direct links; try Wi-Fi.' : ''}`); };
  const syncVerifier = () => { verifier = createResultVerifier(receptor, ligands, boxCtl.get(), clampInt(num('modes'), 1, 20, 9)); };
  const okShared = (i: number, r: unknown) => {
    try {
      const u = unpack(r, 200_000);
      if (verifier) return verifier.verify(i, u);
      const sr = u as SharedResult;
      return typeof sr.engine === 'string' && Number.isFinite(sr.secs) && sr.secs >= 0 && okPoses(sr.ligand, sr.poses);
    } catch { return false; }
  };
  let bulk = false; // carry-over: one render and one save for the whole batch
  const sharedDocking = new Map<number, () => void>(); // shared run: ligand -> stop this computer's search of it
  /** Shows the kept result of ligand `i`, whoever docked it; the status names engine and machine (scores are engine-specific). */
  const showShared = (i: number) => {
    const d = sh?.campaign?.done[i], row = rows.find((r) => r.mol === ligands[i]);
    if (!d || !row) return;
    const u = unpack(d.result) as SharedResult;
    row.ligand = u.ligand ? (verifier ? verifier.canonicalLigand(i, u.ligand, u.poses) : u.ligand) : null;
    row.poses = verifier ? verifier.canonicalPoses(i, u.poses, u.engine as Backend) : u.poses;
    row.shown = 0; row.secs = u.secs; row.lag = typeof u.lag === 'number' && Number.isFinite(u.lag) && u.lag >= 0 ? u.lag : null;
    const now = new Date().toISOString(); row.t1 ??= now; row.t0 ??= now; // shortcut: a peer's result carries no clock times, so arrival stands in; results carried over on join count from the join time
    const isMine = d.peer === room?.me && (!signer || d.author === signer.author);
    row.status = `${u.engine}, ${u.poses.length} modes, ${isMine ? 'this computer' : `computer ${(d.author ?? d.peer).slice(0, 6)}`}`;
    if (!isMine) sharedDocking.get(i)?.(); // another computer delivered it first: this computer's copy would only hold up the finish
    if (!bulk) { renderRows(); refresh(); autosave(); }
  };
  const clearHash = () => { try { history.replaceState(null, '', location.pathname + location.search); } catch { location.hash = ''; } };
  const leaveRoom = () => { left = true; clearTimeout(aloneTimer); alone = false; clearInterval(beatTimer); room?.leave(); room = null; sh = null; signer = null; verifier = null; shareHold?.(); shareHold = null; $('joinconsent').hidden = true; clearHash(); $('sharelink').hidden = true; refresh(); }; // the hash goes too: a reload must not join and ask again
  /** Starts this browser's side of the campaign; `n` = ligand count when it holds the inputs, null when it must ask for them. */
  function start(r: Room, j: Join, n: number | null) {
    clearInterval(beatTimer);
    if (n !== null) syncVerifier();
    const s = sh = share<unknown>(r, j, n, {
      ready: (text) => {
        const incoming = decodeState({ resume: JSON.parse(text) });
        if (incoming.lastRun !== null || incoming.rows.some((row) => row.poses.length > 0 || row.ligand !== null || row.secs !== null)) {
          throw new Error('shared campaign inputs cannot carry pre-computed results');
        }
        if (!replaceSaved()) { leaveRoom(); throw new Error('not joined: a saved run is still waiting'); }
        restore(incoming, 'joined the shared run'); syncVerifier(); sharedKey = settingsKey(settings()); return ligands.length;
      },
      ok: okShared,
      tier: (i, r) => {
        if (!verifier) return 0;
        try {
          const aff = verifier.canonicalAffinity(i, unpack(r, 200_000));
          return aff !== undefined ? Math.max(-5000, Math.min(5000, Math.floor(aff / 2.0))) : 0;
        } catch { return 0; }
      },
      result: showShared,
    }, signer ?? undefined);
    beatTimer = window.setInterval(() => { s.tick(); if (s.campaign) { if (s.stuck().length !== deadN) renderRows(); refresh(); } }, 5000);
    return s;
  }
  const startOver = () => { lastRun = null; for (const r of rows) if (r.mol) { r.poses = []; r.ligand = null; r.secs = null; r.lag = null; r.t0 = r.t1 = null; r.shown = 0; r.status = 'queued'; } };
  /** Ligands docked with the settings now set go into the shared run as this computer's results: one render and one save for all. */
  const carryOver = async (run: RunSettings | null) => {
    // the engine is the one the row's status names (a peer's result keeps its engine); the origin cannot be kept: the campaign records every carried result as this computer's
    const engineOf = (st: string) => /^([^,]+), \d+ modes/.exec(st)?.[1] ?? run?.engine ?? 'wasm-st';
    bulk = true;
    try {
      for (let i = 0; i < ligands.length; i++) {
        const m = ligands[i], r = rows.find((x) => x.mol === m);
        if (r?.poses.length) {
          const packed = pack({ engine: engineOf(r.status), secs: r.secs ?? 0, ...(r.lag != null && { lag: r.lag }), ligand: r.ligand, poses: r.poses } satisfies SharedResult);
          if (okShared(i, packed)) await sh!.finish(i, packed);
        }
      }
    } finally { bulk = false; }
    renderRows(); refresh(); flushSave();
  };
  /** This browser holds the inputs of the run (it restored them from its own saved copy): every saved result stays. */
  async function hold(j: Join) {
    const run = lastRun; // the hash match proves inputs and settings are the shared run's, so every saved result stays
    sharedKey = settingsKey(settings());
    const s = start(room!, j, ligands.length);
    for (const p of room!.peers()) s.peerJoined(p);
    await carryOver(run);
    peersLine();
  }
  async function connect(link: { id: string; secret: string }, j: Join, n: number | null, deferReveal = false) {
    left = false;
    $('joinconsent').hidden = true;
    signer = await createRoomSigner();
    const r = room = await openRoom!(link.id, link.secret, {
      message: (from, m) => { const had = !!sh?.campaign; sh?.message(from, m).then(() => { if (!had && sh?.campaign) { peersLine(); refresh(); } }, (e) => shareMsg(`shared run: ${msg(e)}`)); },
      joined: (p) => { alone = false; sh?.peerJoined(p); peersLine(); }, // a later departure must not bring the old hint back
      left: (p) => { sh?.peerLeft(p); peersLine(); },
      error: (t) => { if (!left && !t.endsWith('peer disconnected')) shareMsg(`network: ${t}`); }, // after leaving, a queued send fails; a send to a peer that just left ("Trystero: peer disconnected") fails too and `left` already handles that peer
    }, { acceptLargeInputs: () => n === null && !sh?.campaign });
    signer.bindSelf(r.me, (pid) => r.peers().includes(pid));
    try {
      linkId = link.id;
      const lb = $<HTMLInputElement>('sharelink'); // also after a reload that rejoined the room by its address: Share is grey then (already sharing), the link is what it offers
      const baseHref = `${location.origin}${location.pathname}`; // strip any query string so tokens never enter shared URLs or overflow QR capacity
      lb.value = makeLink(baseHref, link.id, link.secret);
      const qr = qrcode(0, 'M'); qr.addData(lb.value); qr.make(); // drawn here: the link holds the run's secret and must not go to a QR service
      $<HTMLImageElement>('qrimg').src = qr.createDataURL(4);
      if (!deferReveal) lb.hidden = false;
      alone = false; clearTimeout(aloneTimer); aloneTimer = window.setTimeout(() => { alone = true; peersLine(); }, 30000);
      shareHold ??= awake.hold();
      const s = start(r, j, n);
      for (const p of r.peers()) s.peerJoined(p);
      peersLine();
      if (!deferReveal) refresh();
    } catch (e) {
      r.leave();
      room = null;
      signer = null;
      throw e;
    }
  }
  async function runShared(s: Share<unknown>) {
    const c = s.campaign;
    if (!c) return;
    if (settingsKey(settings()) !== sharedKey) { log('Settings or box differ from the shared run. Set them back, or reload the link, to dock for it.'); return; }
    busy = true; refresh(); log('');
    const unhold = awake.hold();
    try {
      const run = lastRun = settings(), skip = new Set<number>();
      const share_ = effShare(), both = !!gpuB && share_ > 0 && share_ < 100; // two lanes: this computer claims two ligands at once, one per kind of hardware
      laneEngine.gpu = gpuB ?? 'wasm-st'; laneEngine.cpu = cpuB;
      const busyNow = new Set<number>(); // what my two lanes are docking now, told to the other computers as claimed
      const oneLane = share_ > 0 ? 'gpu' : 'cpu'; // the lane that works when the share is 0 or 100 percent: GPU off (share 0) means the CPU lane, also when a graphics card exists
      const take = (lane: Lane): number | null => {
        if (!both && lane !== oneLane) return null;
        const i = s.next(busyNow.size ? new Set([...skip, ...busyNow]) : skip, [...busyNow]); // what my other lane is docking now is not picked again: two lanes never search the same ligand
        if (i !== null) busyNow.add(i);
        return i;
      };
      // each lane claims its ligands one after the other; the two lanes work at the same time
      const tracker = createProgressTracker(c.done.length, () => c.done.length - campaignLeft(c));
      const cpuW = cpuPlan(run.exhaustiveness, Boolean(run.wideMode)).w;
      await Promise.all(['gpu', ...Array<string>(cpuW).fill('cpu')].map(async (l, k) => { // the CPU claims as many ligands at once as this device can dock side by side
        const lane = l as Lane;
        const slot = lane === 'gpu' ? cpuW : k - 1; // dedicated fallback slot cpuW prevents colliding with cpu0 (k=1) if GPU steps down mid-run
        const key = `${lane}:${slot}`;
        for (let i = take(lane); i !== null; i = take(lane)) {
        const m = ligands[i], row = rows.find((r) => r.mol === m);
        if (!row) { skip.add(i); busyNow.delete(i); continue; }
        row.status = 'docking'; row.t0 = new Date().toISOString(); row.t1 = null; renderRows();
        const t0 = performance.now();
        sharedDocking.set(i, () => client.cancel?.(laneEngine[lane], slot));
        try {
          const { result, ligand, backend } = await dock(m, run, lane, (f, st) => tracker.update(key, f, m.name, st), () => !!c.done[i], slot); // done meanwhile = stopped on purpose: not an engine failure, so no retry on a slower engine
          const secs = result.elapsedMs / 1000, packed = pack({ engine: backend, secs, lag: Math.max(0, (performance.now() - t0) / 1000 - secs), ligand, poses: result.poses } satisfies SharedResult); // the engine that really ran (a fallback changes it); secs = the search alone
          // a result the other computers would refuse must not enter the run: the copies could never agree on it
          if (!okShared(i, packed)) throw new Error('the engine returned an unusable result');
          await s.finish(i, packed); row.t1 = new Date().toISOString();
        } catch (e) { if (!c.done[i]) { skip.add(i); s.fail(i); row.status = `failed on this computer: ${msg(e)}`; } renderRows(); } // done meanwhile: another computer's result arrived (and stopped this search), its row stays and nothing failed
        finally { tracker.done(key); }
        sharedDocking.delete(i); busyNow.delete(i);
        }
      }));
    } finally { busy = false; unhold(); flushSave(); }
    const dead = s.stuck().length, live = campaignLeft(c) - dead; // a ligand every connected computer failed cannot be finished by waiting
    prog.value = (c.done.length - live) / c.done.length;
    stage(live ? `this computer is done; ${live} ligand(s) left to the others`
      : dead ? `shared run finished: ${c.done.length - dead} ligand(s) docked, ${dead} failed on every connected computer` : `shared run finished: ${c.done.length} ligand(s)`);
    renderRows(); refresh();
  }
  if (openRoom) {
    $('sharebox').hidden = false;
    $('leave').onclick = () => { leaveRoom(); location.replace(location.pathname + location.search); }; // like a refresh at the plain address; peers and their results stay untouched
    $('share').addEventListener('click', async () => {
      const state = snapshot();
      if (!state || room || sharing || (busy && !running)) return;
      // ligands already docked with the settings set now go into the shared run as this computer's results;
      // docked with other settings they would not belong to it, so only then the run starts from the first ligand
      const run = lastRun, keep = !!run && settingsKey(run) === settingsKey(settings()), live = running; // live: a local run is still docking and keeps going
      if (live && !keep) { shareMsg('The settings were changed after the run started. Set them back, or share after the run.'); return; } // the room would advertise settings the finished ligands were not docked with
      if (!keep && !live && rows.some((r) => r.poses.length) && !confirm('The settings changed since these ligands were docked, so the shared run starts from the first ligand. Continue?')) return;
      if (!keep && !live) startOver();
      sharing = true; // a second click while connecting would open a second room, also during a live run where busy stays off
      if (!live) { busy = true; refresh(); } // connecting takes a moment: a second Share or a Run in between would start a second room or wipe the rows
      try {
        const j = await host(sharedInputs(state)); // no results (those reach a joining browser like any other finished ligand), no GPU choice (each computer's own)
        const link = { id: j.id, secret: newSecret() };
        sharedKey = settingsKey(settings());
        await connect(link, j, ligands.length, true);
        await carryOver(run);
        $<HTMLInputElement>('sharelink').hidden = false;
        location.hash = makeLink('', link.id, link.secret).slice(1); // a reload of this tab prompts to rejoin the run
        $<HTMLInputElement>('sharelink').select();
        log('Send the link to the other computers, then press the dock button here too.');
      } catch (e) { if (room) leaveRoom(); shareMsg(`could not share: ${msg(e)}`); } finally { sharing = false; } // leaves the room, its wake lock and the hint timer
      if (!live) busy = false;
      renderRows(); refresh();
    });
    const link = parseLink(location.hash);
    if (link) {
      // Explicit consent gate (GDPR / zero-click network hardening): never open WebRTC/WebSocket connections on page load without a user click.
      const banner = $('joinconsent');
      banner.hidden = false;
      shareMsg('click "Join shared session" above to connect');
      $('join-confirm').onclick = async () => {
        banner.hidden = true;
        shareMsg('joining the shared run…');
        await checkSavedRun();
        connect(link, guest(link.id), null).catch((e) => shareMsg(`could not join: ${msg(e)}`));
      };
      $('join-cancel').onclick = () => {
        banner.hidden = true;
        clearHash();
        shareMsg('');
        void checkSavedRun();
      };
    }
  }

  // ArrowDown / ArrowUp move between ligands by default; they step poses only after clicking the pose section (.pp)
  const onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (e.key === 'Escape' && (openPick || poseFocus)) { openPick = null; poseFocus = false; renderRows(); return; }
    if ((e.key !== 'ArrowDown' && e.key !== 'ArrowUp') || t.closest('input,textarea,select')) return;
    const dir = e.key === 'ArrowDown' ? 1 : -1;
    const inPose = poseFocus || openPick !== null || !!t.closest('.pp');
    if (inPose) {
      if (!selected?.poses.length) return;
      e.preventDefault();
      selected.shown = Math.min(selected.poses.length - 1, Math.max(0, selected.shown + dir));
      show();
      return;
    }
    if (!lastSorted.length) return;
    e.preventDefault();
    const curIdx = selected ? lastSorted.indexOf(selected) : -1;
    const nextIdx = curIdx < 0 ? (dir > 0 ? 0 : lastSorted.length - 1) : Math.min(lastSorted.length - 1, Math.max(0, curIdx + dir));
    const next = lastSorted[nextIdx];
    if (nextIdx >= MAX_DOM_ROWS && !showAllRows) showAllRows = true;
    follow = false; chosen.clear(); chosen.add(next); selected = next;
    syncPill();
    show();
    refresh();
    $('results').querySelector<HTMLElement>('tbody tr.sel')?.scrollIntoView?.({ block: 'nearest' });
  };
  const onDocClick = (e: MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest('.pp')) return;
    const hadOpen = !!openPick;
    poseFocus = false;
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.pp')) document.activeElement.blur();
    if (hadOpen) { openPick = null; renderRows(); }
  };
  document.addEventListener('click', onDocClick);
  unbindKeys?.(); // a remount must not leave the old panel's handler stepping stale state
  document.addEventListener('keydown', onKey);
  unbindKeys = () => { document.removeEventListener('keydown', onKey); document.removeEventListener('click', onDocClick); clearInterval(beatTimer); clearTimeout(aloneTimer); room?.leave(); shareHold?.(); awake.dispose(); saver.dispose(); };
  refresh();
}

// keeps the unused-type check honest for DockResult, re-exported through DockOutcome
export type { DockResult };
