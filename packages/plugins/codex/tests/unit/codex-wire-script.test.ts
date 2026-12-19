import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import {
  buildWireTree,
  checkTree,
  closureOf,
  diffTrees,
  importsOf,
  parseRoots,
  pickRelease,
  renderIndex,
  verifyArchive,
  type WirePorts,
  type WireRelease,
} from '../../../../../scripts/local/codex-wire.ts';

const sha = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');
const tree = (entries: Record<string, string>): Map<string, string> => new Map(Object.entries(entries));

/** A tiny ts-rs-shaped tree: `a` imports `./b` and `../c`-style paths from `v2/`, `b` and `c` import each other (a cycle). */
const FIXTURE = tree({
  'A.ts': 'import type { B } from "./B";\nimport type { V } from "./v2/V";\nexport type A = {b: B, v: V};',
  'B.ts': 'import type { C } from "./C";\nexport type B = {c: C};',
  'C.ts': 'import type { B } from "./B";\nexport type C = {b?: B};',
  'Z.ts': 'export type Z = string;',
  'v2/V.ts': 'import type { J } from "../serde_json/J";\nimport type { W } from "./W";\nexport type V = {j: J, w: W};',
  'v2/W.ts': 'export type W = number;',
  'v2/Unused.ts': 'export type Unused = never;',
  'serde_json/J.ts': "import type { Z } from '../Z';\nexport type J = Z | null;",
  'index.ts': 'export type { A } from "./A";',
});

describe('importsOf', () => {
  test('reads relative type imports and re-exports, either quote, and ignores bare packages', () => {
    const source = [
      'import type { B } from "./B";',
      "import type { C } from '../C';",
      'export type { D } from "./v2/D";',
      'import type { E } from "some-package";',
      'import type { F } from "/abs/F";',
    ].join('\n');
    expect(importsOf(source)).toEqual(['./B', '../C', './v2/D']);
  });

  test('reads nothing from a file with no imports', () => {
    expect(importsOf('export type Z = string;')).toEqual([]);
  });
});

describe('closureOf', () => {
  const read = (path: string): string | undefined => FIXTURE.get(path);

  test('follows ./x and ../x, adds .ts, sorts, and leaves the unreached files out', () => {
    expect(closureOf(read, ['A'])).toEqual(['A', 'B', 'C', 'Z', 'serde_json/J', 'v2/V', 'v2/W']);
  });

  test('a cycle terminates and lists each file once', () => {
    expect(closureOf(read, ['B', 'C'])).toEqual(['B', 'C']);
  });

  test('several roots join into one sorted, de-duplicated list', () => {
    expect(closureOf(read, ['v2/W', 'Z', 'v2/W'])).toEqual(['Z', 'v2/W']);
  });

  test('a root that is not in the tree is refused by name', () => {
    expect(() => closureOf(read, ['Nope'])).toThrow('Nope.ts');
  });

  test('an import that is not in the tree is refused, naming who imported it', () => {
    const broken = tree({ 'A.ts': 'import type { X } from "./X";' });
    expect(() => closureOf(p => broken.get(p), ['A'])).toThrow('A.ts imports ./X');
  });

  test('an import that climbs out of the tree is refused', () => {
    const broken = tree({ 'A.ts': 'import type { X } from "../X";' });
    expect(() => closureOf(p => broken.get(p), ['A'])).toThrow('leaves the tree');
  });
});

describe('parseRoots', () => {
  test('reads one path per line, skipping blanks and # comments', () => {
    expect(parseRoots('# the client\n\nInitializeParams\nv2/TurnStartParams # why\nv2/TurnSteerParams\n')).toEqual([
      'InitializeParams',
      'v2/TurnStartParams',
      'v2/TurnSteerParams',
    ]);
  });

  test('refuses an unsorted list, naming the line that is out of order', () => {
    expect(() => parseRoots('b\na\n')).toThrow('roots.txt line 2: "a" must come after "b"');
  });

  test('refuses a duplicate', () => {
    expect(() => parseRoots('a\na\n')).toThrow('roots.txt line 2: "a" is listed twice');
  });

  test('refuses a path that is not a plain relative path', () => {
    expect(() => parseRoots('../x\n')).toThrow('roots.txt line 1');
    expect(() => parseRoots('/x\n')).toThrow('roots.txt line 1');
    expect(() => parseRoots('x.ts\n')).toThrow('roots.txt line 1');
  });

  test('refuses an empty list', () => {
    expect(() => parseRoots('# nothing\n')).toThrow('lists no root');
  });
});

describe('renderIndex', () => {
  test('re-exports every type by its file name, in order, and pins the version', () => {
    const out = renderIndex('0.174.0', ['A', 'serde_json/JsonValue', 'v2/Thread']);
    expect(out).toContain("export const PINNED_WIRE_VERSION = '0.174.0';");
    const lines = out.split('\n').filter(line => line.startsWith('export type'));
    expect(lines).toEqual([
      "export type { A } from './A';",
      "export type { JsonValue } from './serde_json/JsonValue';",
      "export type { Thread } from './v2/Thread';",
    ]);
  });

  test('a name Codex wrote twice keeps its first file and the later one gets its folder as a prefix', () => {
    const out = renderIndex('0.174.0', ['Thread', 'v2/Thread']);
    expect(out).toContain("export type { Thread } from './Thread';");
    expect(out).toContain("export type { Thread as V2Thread } from './v2/Thread';");
  });

  test('a clash the prefix does not settle is refused', () => {
    expect(() => renderIndex('0.174.0', ['T', 'a_b/T', 'ab/T'])).toThrow('"AbT" is exported by both a_b/T and ab/T');
  });
});

describe('diffTrees', () => {
  const committed = tree({ 'A.ts': 'a', 'B.ts': 'b', 'C.ts': 'c' });

  test('equal trees have no difference', () => {
    expect(diffTrees(committed, tree({ 'C.ts': 'c', 'B.ts': 'b', 'A.ts': 'a' }))).toEqual({
      changed: [],
      added: [],
      removed: [],
    });
  });

  test('a changed file, an added file and a removed file each show, sorted', () => {
    const built = tree({ 'A.ts': 'a2', 'C.ts': 'c', 'Z.ts': 'z', 'D.ts': 'd' });
    expect(diffTrees(committed, built)).toEqual({ changed: ['A.ts'], added: ['D.ts', 'Z.ts'], removed: ['B.ts'] });
  });
});

describe('checkTree', () => {
  const committed = tree({ 'A.ts': 'a', 'B.ts': 'b' });

  test('passes on an identical tree', () => {
    expect(checkTree(committed, tree({ 'A.ts': 'a', 'B.ts': 'b' }))).toEqual([]);
  });

  test('FAILS on a changed file', () => {
    expect(checkTree(committed, tree({ 'A.ts': 'x', 'B.ts': 'b' }))).toEqual(['changed: A.ts']);
  });

  test('FAILS on an added file (the pin made one the checked-in tree does not have)', () => {
    expect(checkTree(committed, tree({ 'A.ts': 'a', 'B.ts': 'b', 'C.ts': 'c' }))).toEqual(['missing: C.ts']);
  });

  test('FAILS on a removed file (the checked-in tree holds one the pin no longer makes)', () => {
    expect(checkTree(committed, tree({ 'A.ts': 'a' }))).toEqual(['stale: B.ts']);
  });
});

const BYTES = new TextEncoder().encode('a pretend tarball');
const RELEASE: WireRelease = {
  target: 'linux-x64',
  url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.174.0-linux-x64.tgz',
  bytes: BYTES.byteLength,
  sha256: sha(BYTES),
};

describe('pickRelease', () => {
  const releases: readonly WireRelease[] = [RELEASE, { ...RELEASE, target: 'darwin-arm64' }];

  test('finds the release for a target', () => {
    expect(pickRelease(releases, 'darwin-arm64').target).toBe('darwin-arm64');
  });

  test('an unpinned target is refused, listing the pinned ones', () => {
    expect(() => pickRelease(releases, 'linux-riscv')).toThrow(
      'no pinned release for linux-riscv (pinned: linux-x64, darwin-arm64)',
    );
  });
});

describe('verifyArchive', () => {
  test('accepts the pinned size and SHA-256', () => {
    expect(() => verifyArchive(BYTES, RELEASE)).not.toThrow();
  });

  test('refuses a size that differs, before it looks at the hash', () => {
    expect(() => verifyArchive(BYTES, { ...RELEASE, bytes: 5 })).toThrow('17 bytes, the pin says 5');
  });

  test('refuses a SHA-256 that differs', () => {
    const swapped = new Uint8Array(BYTES);
    swapped[0] = (swapped[0] ?? 0) ^ 1;
    expect(() => verifyArchive(swapped, RELEASE)).toThrow('SHA-256');
  });
});

/** Ports that answer from memory and write what they were asked into `calls`. */
const ports = (served: Uint8Array, calls: string[], full = FIXTURE): WirePorts => ({
  download: async url => {
    calls.push(`download ${url}`);
    return served;
  },
  unpack: async (_bytes, target) => {
    calls.push(`unpack ${target}`);
    return '/fake/codex';
  },
  generate: async bin => {
    calls.push(`generate ${bin}`);
    return full;
  },
});

describe('buildWireTree', () => {
  const input = (p: WirePorts, roots = 'A\n') => ({
    version: '0.174.0',
    releases: [RELEASE],
    target: 'linux-x64',
    roots,
    ports: p,
  });

  test('downloads, verifies, unpacks, generates and prunes to the closure, then adds the index', async () => {
    const calls: string[] = [];
    const built = await buildWireTree(input(ports(BYTES, calls)));
    expect(calls).toEqual([`download ${RELEASE.url}`, 'unpack linux-x64', 'generate /fake/codex']);
    expect([...built.keys()]).toEqual([
      'A.ts',
      'B.ts',
      'C.ts',
      'Z.ts',
      'index.ts',
      'serde_json/J.ts',
      'v2/V.ts',
      'v2/W.ts',
    ]);
    expect(built.get('B.ts')).toBe(FIXTURE.get('B.ts') as string);
    expect(built.get('index.ts')).toContain("export const PINNED_WIRE_VERSION = '0.174.0';");
    expect(built.has('v2/Unused.ts')).toBe(false);
  });

  test('a SHA-256 mismatch REFUSES before the archive is unpacked or the program run', async () => {
    const calls: string[] = [];
    const swapped = new Uint8Array(BYTES);
    swapped[0] = (swapped[0] ?? 0) ^ 1;
    await expect(buildWireTree(input(ports(swapped, calls)))).rejects.toThrow('SHA-256');
    expect(calls).toEqual([`download ${RELEASE.url}`]);
  });

  test('a size mismatch REFUSES before the archive is unpacked or the program run', async () => {
    const calls: string[] = [];
    await expect(buildWireTree(input(ports(new Uint8Array(3), calls)))).rejects.toThrow('3 bytes');
    expect(calls).toEqual([`download ${RELEASE.url}`]);
  });

  test('an unsorted roots list is refused before anything is downloaded', async () => {
    const calls: string[] = [];
    await expect(buildWireTree(input(ports(BYTES, calls), 'b\na\n'))).rejects.toThrow('roots.txt line 2');
    expect(calls).toEqual([]);
  });

  test('a root the program no longer generates is refused by name', async () => {
    await expect(buildWireTree(input(ports(BYTES, []), 'Gone\n'))).rejects.toThrow('Gone.ts');
  });
});
