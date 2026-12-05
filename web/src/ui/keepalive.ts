// Phone survival: keep the screen on while docking, and write the run state out before a hidden tab can be killed.

/** Screen Wake Lock, counted: `hold()` returns its release. Unsupported or refused = no-op; the browser drops the lock
 *  when the page is hidden, so it is asked for again when the page is visible. */
export function keepAwake(nav: Navigator = navigator, doc: Document = document) {
  let holds = 0, lock: WakeLockSentinel | null = null, asking = false;
  const grab = async () => {
    if (!holds || lock || asking || doc.visibilityState !== 'visible' || !nav.wakeLock) return;
    asking = true;
    try {
      const l = await nav.wakeLock.request('screen');
      if (!holds) { void l.release().catch(() => {}); return; }
      lock = l;
      l.addEventListener('release', () => { if (lock === l) lock = null; });
    } catch { /* refused (battery saver, permissions): docking goes on, the screen may sleep */ } finally { asking = false; }
  };
  doc.addEventListener('visibilitychange', grab);
  return {
    hold(): () => void {
      let on = true;
      holds++; void grab();
      return () => { if (!on) return; on = false; if (--holds === 0 && lock) { void lock.release().catch(() => {}); lock = null; } };
    },
    dispose() { doc.removeEventListener('visibilitychange', grab); holds = 0; void lock?.release().catch(() => {}); lock = null; },
  };
}

/** Throttled save: `soon()` runs `save` at most once per `ms` (rewriting the whole run after every ligand is O(n) each);
 *  `flush()` runs a pending save now. The page being hidden or unloaded flushes, since a mobile tab may be killed there. */
export function throttledSave(save: () => void, ms: number, doc: Document = document, win: Window = window) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => { if (timer === null) return; clearTimeout(timer); timer = null; save(); };
  const onHide = () => { if (doc.visibilityState === 'hidden') flush(); };
  doc.addEventListener('visibilitychange', onHide);
  win.addEventListener('pagehide', flush);
  return {
    soon() { if (timer === null) save(); timer ??= setTimeout(() => { timer = null; save(); }, ms); }, // the first change of a burst is saved at once, later ones at most every `ms`
    flush,
    dispose() { if (timer !== null) clearTimeout(timer); timer = null; doc.removeEventListener('visibilitychange', onHide); win.removeEventListener('pagehide', flush); },
  };
}

/** A touch screen as the main pointer: a phone or tablet. */
export const isCoarse = (win: Window = window): boolean => !!win.matchMedia?.('(pointer: coarse)').matches;

/** One plain line for phones and low-memory devices, else ''. */
export function phoneNote(win: Window = window, nav: Navigator = navigator): string {
  const mem = (nav as Navigator & { deviceMemory?: number }).deviceMemory;
  const phone = isCoarse(win), low = mem !== undefined && mem <= 4;
  return phone || low ? `${phone ? 'Phone' : 'Low-memory device'}${mem ? ` (about ${mem} GB)` : ''}: docking runs on this device, not on a server. Keep the screen on and this tab open until it finishes.` : '';
}
