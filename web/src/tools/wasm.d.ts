// Emscripten MODULARIZE/ES6 factories built by tools/build-*.sh (no upstream typings).
interface EmModule {
  _fflush?(f: number): number; // fpocket build only: stdio buffers are not flushed without runtime exit
  FS: {
    writeFile(p: string, d: string | Uint8Array): void;
    readFile(p: string, o: { encoding: 'utf8' }): string;
    mkdir(p: string): void;
    readdir(p: string): string[];
  };
  callMain(args: string[]): number | undefined;
}
interface EmOpts { print?: (l: string) => void; printErr?: (l: string) => void }
interface RdkitEtkdgModule {
  _rdkit_embed_puckers(smilesPtr: number, maxPuckers: number, seed: number): number;
  _free(ptr: number): void;
  stringToNewUTF8(str: string): number;
  UTF8ToString(ptr: number): string;
}
declare module '*/reduce.js' { const f: (o?: EmOpts) => Promise<EmModule>; export default f }
declare module '*/fpocket.js' { const f: (o?: EmOpts) => Promise<EmModule>; export default f }
declare module '*/obabel.js' { const f: (o?: EmOpts) => Promise<EmModule>; export default f }
declare module '*/rdkit_etkdg.js' { const f: (o?: EmOpts) => Promise<RdkitEtkdgModule>; export default f }
declare module '*.txt?raw' { const s: string; export default s }
