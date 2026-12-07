/**
 * Strips SDF/MDL property blocks between `M  END` and `$$$$` before passing untrusted text to 3Dmol.js.
 * Prevents `> <3DMOL_STYLE>` JSON properties from polluting `Object.prototype` via 3Dmol's `parseSDProperties`.
 */
export function sanitizeMolText(text: string, format: string): string {
  const f = format.trim().toLowerCase();
  if (f !== 'sdf' && f !== 'mol' && f !== 'sd' && !text.includes('3DMOL_')) return text;
  const out: string[] = [];
  let inProps = false;
  for (const line of text.split(/\r?\n/)) {
    const t = line.trimEnd();
    if (!inProps) {
      out.push(line);
      if (t === 'M  END') inProps = true;
    } else if (t === '$$$$') {
      out.push(line);
      inProps = false;
    }
  }
  return out.join('\n');
}
