import './style.css';
import { WorkerDockingClient } from './ui/client';
import { mountPanel } from './ui/panel';
import { POCKETS_VISIBLE } from './ui/box';
import { Viewer } from './ui/viewer';

const el = document.getElementById('viewer')!;
const probe = document.createElement('canvas');
let viewer: Viewer;
try {
  if (!probe.getContext('webgl2') && !probe.getContext('webgl')) throw new Error('WebGL unavailable');
  viewer = new Viewer(el);
} catch (e) {
  // Docking needs no WebGL: keep the panel usable, every viewer call becomes a no-op returning null.
  el.textContent = `3D view off: ${e instanceof Error ? e.message : e}. Docking still works; restart the browser (chrome://restart) to restore graphics.`;
  viewer = new Proxy({}, { get: () => () => null }) as Viewer;
}
// draggable divider: panel width follows the pointer; the viewer takes the rest and 3Dmol is told to re-measure
document.getElementById('split')!.addEventListener('pointerdown', (e) => {
  const panel = document.getElementById('panel')!;
  const move = (m: PointerEvent) => { panel.style.width = `${Math.min(Math.max(m.clientX, 340), innerWidth * 0.8)}px`; window.dispatchEvent(new Event('resize')); };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
  e.preventDefault();
});
// the network library is loaded only when a run is shared or a join link is opened
// (it uses Promise.withResolvers, missing on slightly older browsers: installed here, right before the import, so docking never carries it)
const withResolvers = () => {
  const P = Promise as unknown as { withResolvers?: () => unknown };
  P.withResolvers ??= function (this: PromiseConstructor) {
    let resolve!: (v: unknown) => void, reject!: (e: unknown) => void;
    const promise = new this((a, b) => { resolve = a; reject = b; });
    return { promise, resolve, reject };
  };
};
mountPanel(document.getElementById('panel')!, viewer, new WorkerDockingClient(), async (...a) => { withResolvers(); return (await import('./share/room')).openRoom(...a); });
// pocket show/hide button (a no-op on the no-op viewer)
document.addEventListener(POCKETS_VISIBLE, (e) => viewer.setPocketsVisible((e as CustomEvent<boolean>).detail));
