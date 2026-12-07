/**
 * Strips SDF/MDL property blocks (`M  END...` through `$$$$`, and any `> <...>` data items) before passing
 * untrusted molecular text to 3Dmol.js. Mirrors 3Dmol's SDF parser line-splitting (`/\r\n|\r|\n/`), `startsWith('M  END')`,
 * and `trim() === '$$$$'` semantics so parser differentials (`M  END 1`, bare `\r`, leading-space ` $$$$`) cannot smuggle
 * `> <3DMOL_STYLE>` JSON properties into `GLModel.setStyle` (`Object.prototype` pollution).
 */
export function sanitizeMolText(text: string, format: string): string {
  const f = format.trim().toLowerCase();
  if (f !== 'sdf' && f !== 'mol' && f !== 'sd' && !/3dmol_|>\s*</i.test(text)) return text;
  const out: string[] = [];
  let inProps = false;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const trimmedStart = line.trimStart();
    const trimmed = trimmedStart.trimEnd();
    if (!inProps) {
      if (trimmedStart.startsWith('>')) {
        inProps = true;
        continue;
      }
      out.push(line);
      if (trimmedStart.startsWith('M  END')) inProps = true;
    } else if (trimmed === '$$$$') {
      out.push('$$$$');
      inProps = false;
    }
  }
  return out.join('\n');
}
