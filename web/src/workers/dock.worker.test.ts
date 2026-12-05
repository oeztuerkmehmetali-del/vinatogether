// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => ({ args: [] as unknown[][] }));
vi.mock('../engines/wasm/engine', () => ({ WasmEngine: class { constructor(...a: unknown[]) { made.args.push(a); } init = async () => {}; dispose() {} } }));

describe('dock.worker init', () => {
  it('hands maxThreads from the init message to WasmEngine (3rd argument)', async () => {
    await import('./dock.worker');
    const post = vi.spyOn(self, 'postMessage').mockImplementation(() => {});
    const init = async (payload: unknown) => { post.mockClear(); await (self.onmessage as (e: unknown) => Promise<void>)({ data: { id: 1, kind: 'init', payload } }); expect(post.mock.calls[0][0]).toMatchObject({ ok: true }); };
    await init({ backend: 'wasm-mt', maxThreads: 4 });
    expect(made.args[0]).toEqual(['wasm-mt', undefined, 4]);
    await init({ backend: 'wasm-st' });
    expect(made.args[1]).toEqual(['wasm-st', undefined, undefined]); // no value: the engine's own default applies
  });
});
