/**
 * Strips SDF/MDL property blocks (`M  END...` through `$$$$`, and any `> <...>` data items) before passing
 * untrusted molecular text to 3Dmol.js. Mirrors 3Dmol's SDF parser line-splitting (`/\r\n|\r|\n/`), `startsWith('M  END')`,
 * and `trim() === '$$$$'` semantics so parser differentials (`M  END 1`, bare `\r`, leading-space ` $$$$`) cannot smuggle
 * `> <3DMOL_STYLE>` JSON properties into `GLModel.setStyle` (`Object.prototype` pollution).
 */
export function sanitizeMolText(text: string, format: string): string {
  const f = format.trim().toLowerCase();
  if (f && f !== 'sdf' && f !== 'mol' && f !== 'sd') return text;
  const out: string[] = [];
  let inProps = false;
  let recLine = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    const trimmedStart = line.trimStart();
    const trimmed = trimmedStart.trimEnd();
    if (!inProps) {
      // Lines 0..2 of each V2000 record are free-text header/title/comment lines; sanitize leading '>' instead of truncating
      if (recLine < 3) {
        out.push(trimmedStart.startsWith('>') ? line.replace(/^(\s*)>+/, '$1_') : line);
        recLine++;
        continue;
      }
      if (trimmedStart.startsWith('>')) {
        inProps = true;
        continue;
      }
      out.push(line);
      recLine++;
      if (trimmedStart.startsWith('M  END')) inProps = true;
    } else if (trimmed === '$$$$') {
      out.push('$$$$');
      inProps = false;
      recLine = 0;
    }
  }
  return out.join('\n');
}
