// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepAwake, phoneNote, throttledSave } from './keepalive';

const setVisibility = (v: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v });
  document.dispatchEvent(new Event('visibilitychange'));
};
afterEach(() => { vi.useRealTimers(); setVisibility('visible'); });

/** A navigator whose wake lock counts requests and releases like the browser's (hidden page = lock dropped). */
function lockNav() {
  const st = { requests: 0, active: 0, sentinels: [] as EventTarget[] };
  const nav = { wakeLock: { request: async () => {
    st.requests++; st.active++;
    const s = Object.assign(new EventTarget(), { release: async () => { st.active--; s.dispatchEvent(new Event('release')); } });
    st.sentinels.push(s); return s;
  } } } as unknown as Navigator;
  return { st, nav };
}

describe('keepAwake', () => {
  it('holds one lock for overlapping holds and releases it with the last one', async () => {
    const { st, nav } = lockNav();
    const a = keepAwake(nav, document), r1 = a.hold(), r2 = a.hold();
    await vi.waitFor(() => expect(st.active).toBe(1));
    r1(); r1(); // a double release counts once
    expect(st.active).toBe(1);
    r2();
    expect(st.active).toBe(0);
    expect(st.requests).toBe(1);
    a.dispose();
  });

  it('asks again when the page comes back after the browser dropped the lock', async () => {
    const { st, nav } = lockNav();
    const a = keepAwake(nav, document);
    a.hold();
    await vi.waitFor(() => expect(st.active).toBe(1));
    setVisibility('hidden');
    st.sentinels[0].dispatchEvent(new Event('release')); // what the browser does to a hidden page
    setVisibility('visible');
    await vi.waitFor(() => expect(st.requests).toBe(2));
    a.dispose();
  });

  it('is a no-op without the API and survives a refused request', async () => {
    const none = keepAwake({} as Navigator, document);
    expect(() => none.hold()()).not.toThrow();
    const refuse = keepAwake({ wakeLock: { request: async () => { throw new Error('NotAllowedError'); } } } as unknown as Navigator, document);
    const rel = refuse.hold();
    await Promise.resolve();
    expect(() => rel()).not.toThrow();
  });
});

describe('throttledSave', () => {
  it('saves the first change at once and coalesces the rest of the window into one more', () => {
    vi.useFakeTimers();
    const save = vi.fn(), t = throttledSave(save, 5000, document, window);
    t.soon();
    expect(save).toHaveBeenCalledTimes(1); // a finished ligand is on disk without delay
    t.soon(); t.soon();
    expect(save).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(save).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10000);
    expect(save).toHaveBeenCalledTimes(2);
    t.dispose();
  });

  it('hiding the page writes the pending save at once, and only once', () => {
    vi.useFakeTimers();
    const save = vi.fn(), t = throttledSave(save, 5000, document, window);
    t.soon(); t.soon();
    expect(save).toHaveBeenCalledTimes(1);
    setVisibility('hidden');
    expect(save).toHaveBeenCalledTimes(2); // the change still waiting for the end of the window
    vi.advanceTimersByTime(10000);
    expect(save).toHaveBeenCalledTimes(2);
    setVisibility('hidden'); // nothing pending: nothing written
    expect(save).toHaveBeenCalledTimes(2);
    t.dispose();
  });

  it('pagehide flushes too, and a visible page does not', () => {
    vi.useFakeTimers();
    const save = vi.fn(), t = throttledSave(save, 5000, document, window);
    t.soon(); t.soon();
    setVisibility('visible');
    expect(save).toHaveBeenCalledTimes(1); // only the first change, which never waits
    window.dispatchEvent(new Event('pagehide'));
    expect(save).toHaveBeenCalledTimes(2); // the second one is written on pagehide
    t.dispose();
  });
});

describe('phoneNote', () => {
  const win = (coarse: boolean) => ({ matchMedia: () => ({ matches: coarse }) }) as unknown as Window;
  it('names phones and low memory, stays empty on a desktop', () => {
    expect(phoneNote(win(true), {} as Navigator)).toContain('docking runs on this device');
    expect(phoneNote(win(false), { deviceMemory: 2 } as unknown as Navigator)).toContain('about 2 GB');
    expect(phoneNote(win(false), { deviceMemory: 8 } as unknown as Navigator)).toBe('');
    expect(phoneNote({} as Window, {} as Navigator)).toBe('');
  });
});
