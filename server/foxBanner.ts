import { FOX_FACE, FOX_PALETTE } from '../shared/foxSprites';

const RESET = '\u{1B}[0m';

function rgb(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  return `${(n >> 16) & 255};${(n >> 8) & 255};${n & 255}`;
}

function cell(top: string | undefined, bottom: string | undefined): string {
  if (top === undefined && bottom === undefined) return ' ';
  if (top === undefined) return `\u{1B}[38;2;${rgb(bottom ?? '')}m▄${RESET}`;
  if (bottom === undefined) return `\u{1B}[38;2;${rgb(top)}m▀${RESET}`;
  return `\u{1B}[38;2;${rgb(top)};48;2;${rgb(bottom)}m▀${RESET}`;
}

export function foxBanner(): string[] {
  const rows = FOX_FACE.frames[0] ?? [];
  const lines: string[] = [];
  for (let y = 0; y < rows.length; y += 2) {
    const top = rows[y] ?? '';
    const bottom = rows[y + 1] ?? '';
    let line = '';
    for (let x = 0; x < top.length; x++) {
      line += cell(FOX_PALETTE[top.charAt(x)], FOX_PALETTE[bottom.charAt(x)]);
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
