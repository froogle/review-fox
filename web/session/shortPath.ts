export interface ShortPath {
  folder: string;
  name: string;
}

const GAP = '…';

export function shortPath(path: string, fit: number | null): ShortPath {
  const cut = path.lastIndexOf('/') + 1;
  const name = path.slice(cut);
  const full = { folder: path.slice(0, cut), name };
  if (fit === null || full.folder.length + name.length <= fit) return full;
  const room = fit - name.length;
  const folder = shortFolders(path.slice(0, cut).split('/').slice(0, -1), room);
  if (folder !== null) return { folder, name };
  return { folder: '', name: fit > 1 ? name.slice(0, fit - 1) + GAP : GAP };
}

function shortFolders(folders: string[], room: number): string | null {
  const [top] = folders;
  if (top === undefined) return null;
  const tails = folders.map((_, i) =>
    folders
      .slice(i + 1)
      .map((f) => `${f}/`)
      .join(''),
  );
  const shown = [
    folders.map((f) => `${f}/`).join(''),
    ...tails.slice(1).map((tail) => `${top}/${GAP}/${tail}`),
    `${GAP}/`,
  ];
  return shown.find((s) => s.length <= room) ?? null;
}
