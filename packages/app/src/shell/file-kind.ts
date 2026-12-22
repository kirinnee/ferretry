/** WHAT KIND OF FILE a path is, for the icon its tab draws: one pure map by exact name, then by extension. */
export type FileKind = 'code' | 'data' | 'text' | 'image' | 'archive' | 'shell' | 'spreadsheet' | 'lock' | 'file';

const BY_NAME: Readonly<Record<string, FileKind>> = {
  'package-lock.json': 'lock',
  'bun.lockb': 'lock',
  dockerfile: 'code',
  makefile: 'code',
  '.env': 'data',
  '.gitignore': 'text',
  license: 'text',
};
const BY_EXTENSION: Readonly<Record<FileKind, readonly string[]>> = {
  code: 'ts tsx js jsx mjs cjs py rs go java kt swift rb php c h cc cpp hpp cs css scss html vue svelte sql nix lua'.split(
    ' ',
  ),
  data: 'json jsonc yaml yml toml ini xml env cfg conf'.split(' '),
  text: 'md mdx txt rst log'.split(' '),
  image: 'png jpg jpeg gif webp svg ico bmp avif'.split(' '),
  archive: 'zip tar gz tgz bz2 xz 7z rar'.split(' '),
  shell: 'sh bash zsh fish ps1'.split(' '),
  spreadsheet: 'csv tsv xls xlsx ods'.split(' '),
  lock: ['lock'],
  file: [],
};
const EXTENSION_KIND = new Map<string, FileKind>(
  Object.entries(BY_EXTENSION).flatMap(([kind, list]) => list.map(ext => [ext, kind as FileKind] as const)),
);

/** The kind of `path` (a folder part is ignored); anything unknown is a plain `file`. */
export function fileKindOf(path: string): FileKind {
  const name = (path.split('/').pop() ?? path).toLowerCase();
  const named = BY_NAME[name];
  if (named !== undefined) return named;
  const dot = name.lastIndexOf('.');
  return dot < 0 ? 'file' : (EXTENSION_KIND.get(name.slice(dot + 1)) ?? 'file');
}
