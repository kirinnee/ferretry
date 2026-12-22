#!/usr/bin/env bun
/**
 * THE INTEGRATION LAYOUT: deals every integration test file into `groups` groups of near-equal measured seconds
 * (config/test-seconds.tsv) and the groups into `jobs` parts, under the constraints in config/int-layout.json, and writes the `int`
 * section of config/test-groups.json. Run it after a batch of cuts or a refresh of the table, so no group outgrows its part:
 *
 *   bun scripts/ci/int-layout.ts            print the layout and each group's seconds (writes nothing)
 *   bun scripts/ci/int-layout.ts --write    write config/test-groups.json
 *   ... --allow-over                        write even when a group is over the 780 s limit: ONLY for a measuring run, whose seconds replace the
 *                                           stale table rows (then deal again without it)
 *
 * WHAT IT KEEPS (each is a ledger or a port, never a taste):
 *   - a plugin's NON-visual tests stay whole in one group: the integration ledger judges `adapters/` and needs a source file to reach
 *     100 % inside ONE group. Only the `movable` files (the visual files: no adapters source) are placed one by one.
 *   - `wholeFolders` are bundles of their own inside a folder (the ferrets daemon tests: one process, ~4.5 GB, one ledger unit).
 *   - EVERY BROWSER TEST FILE (scripts/ci/browser-tests.ts: one that imports playwright or the browser kit) shares ONE group: the ~90
 *     browser tests that remain run as one process, one Chrome, one scene server built once (visual-app, 2026-12-22), in under 3 minutes.
 *   - `together` sets share one group (tests that bind one fixed port, so two in different groups of a part would collide).
 *   - `spread` bundles go to different parts (their memory must never add up inside one 8x16).
 *   - a group's own pins are LONGEST-prefix: a file pin beats its folder's pin (scripts/ci/test-group-owners.ts).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { folderOf, ownersOf, type TestGroup } from './test-group-owners.ts';
import { isBrowserFile } from './browser-tests.ts';
import { LIMIT_SECONDS, loadTable, weightOf } from './test-seconds.ts';

export interface Together {
  readonly why: string;
  /** Files, or folders (ending in `/`), whose tests must run in one group. */
  readonly members: readonly string[];
}

export interface LayoutConfig {
  readonly groups: number;
  readonly jobs: readonly string[];
  /** Regular expressions: a file matching one is placed on its own instead of staying with its folder. */
  readonly movable: readonly string[];
  /** A movable file this heavy (seconds) is placed before the bundles, so it never lands on top of a full group. */
  readonly heavySeconds: number;
  readonly wholeFolders: readonly string[];
  readonly together: readonly Together[];
  /** A file that must NEVER share a group (one bun process) with any other file under `from`: it passes alone and fails beside them. */
  readonly apart?: readonly { readonly file: string; readonly from: string; readonly why: string }[];
  /** Bundles (a `wholeFolders` entry or a plugin folder with a trailing `/`) that must land in different parts. */
  readonly spread: readonly string[];
}

export interface Laid {
  readonly name: string;
  readonly job: string;
  readonly prefixes: string[];
  readonly seconds: number;
  readonly folderDefault?: true;
}

const startsWithAny = (file: string, prefixes: readonly string[]): string | undefined =>
  prefixes.filter(p => file.startsWith(p)).sort((a, b) => b.length - a.length)[0];

/** The prefix that names the file's bundle: the longest `wholeFolders` entry, else its plugin folder, else its directory. */
const atomOf = (file: string, config: LayoutConfig): string =>
  startsWithAny(file, config.wholeFolders) ??
  (folderOf(file) !== undefined ? `${folderOf(file)}/` : `${file.slice(0, file.lastIndexOf('/') + 1)}`);

interface Item {
  readonly key: string;
  readonly files: string[];
  readonly seconds: number;
  /** A bundle holds the files that must stay together; a mover is placed alone. */
  readonly bundle: boolean;
}

export const layout = (files: readonly string[], seconds: (file: string) => number, config: LayoutConfig): Laid[] => {
  const N = config.groups;
  const movable = config.movable.map(source => new RegExp(source));
  const merged: Together[] = [];
  const sum = (fs: readonly string[]) => fs.reduce((s, f) => s + seconds(f), 0);
  const load = new Array<number>(N).fill(0);
  const own: string[][] = Array.from({ length: N }, () => []);
  const assign = (g: number, fs: readonly string[]) => {
    load[g] = (load[g] ?? 0) + sum(fs);
    own[g]!.push(...fs);
  };
  const rules = config.apart ?? [];
  /** Would putting `fs` into group `g` put an `apart` file beside the files it must stay away from? */
  const clash = (g: number, fs: readonly string[]): boolean =>
    rules.some(
      r =>
        (fs.includes(r.file) && own[g]!.some(o => o !== r.file && o.startsWith(r.from))) ||
        (fs.some(f => f !== r.file && f.startsWith(r.from)) && own[g]!.includes(r.file)),
    );
  /** Does this set of files itself hold an `apart` file together with files it must stay away from? Then it cannot be placed whole. */
  const split = (fs: readonly string[]): boolean =>
    rules.some(r => fs.includes(r.file) && fs.some(f => f !== r.file && f.startsWith(r.from)));
  const lightest = (fs: readonly string[] = []): number => {
    let best = -1;
    for (let i = 0; i < N; i++) if (!clash(i, fs) && (best < 0 || (load[i] ?? 0) < (load[best] ?? 0))) best = i;
    if (best < 0) throw new Error(`no group can take ${fs[0]} without breaking an apart rule`);
    return best;
  };

  // 1. together sets: one item each, removed from everything else. Two sets that share a file are ONE set (a fixed-port file that
  // is also a browser file ties both to one group).
  const pinnedFiles = new Set<string>();
  const items: Item[] = [];
  const resolved: { set: Together; files: Set<string> }[] = [];
  for (const set of config.together) {
    const hit = new Set(files.filter(f => set.members.some(m => (m.endsWith('/') ? f.startsWith(m) : f === m))));
    if (hit.size === 0) continue;
    const touching = resolved.filter(r => [...hit].some(f => r.files.has(f)));
    for (const r of touching) {
      r.files.forEach(f => hit.add(f));
      resolved.splice(resolved.indexOf(r), 1);
    }
    resolved.push({
      set: { why: set.why, members: [...new Set([...touching.flatMap(r => r.set.members), ...set.members])] },
      files: hit,
    });
  }
  for (const { set, files: hit } of resolved) {
    const members = [...hit];
    members.forEach(f => pinnedFiles.add(f));
    items.push({ key: `together:${set.members[0]}`, files: members, seconds: sum(members), bundle: true });
  }
  merged.push(...resolved.map(r => r.set));
  // 2. bundles (immovable) and movers (placed one by one) per atom.
  const bundles = new Map<string, string[]>();
  const movers = new Map<string, string[]>();
  for (const file of files) {
    if (pinnedFiles.has(file)) continue;
    const atom = atomOf(file, config);
    const bag = movable.some(re => re.test(file)) ? movers : bundles;
    bag.set(atom, [...(bag.get(atom) ?? []), file]);
  }
  for (const [atom, fs] of bundles) items.push({ key: atom, files: fs, seconds: sum(fs), bundle: true });
  const light = new Map<string, string[]>();
  for (const [atom, fs] of movers) {
    const keep: string[] = [];
    for (const f of fs) {
      if (seconds(f) >= config.heavySeconds) items.push({ key: atom, files: [f], seconds: seconds(f), bundle: false });
      else keep.push(f);
    }
    if (keep.length > 0) light.set(atom, keep);
  }
  items.sort((a, b) => b.seconds - a.seconds || a.key.localeCompare(b.key));
  const total = sum(files);
  const cap = Math.ceil((total / N) * 1.03);
  const home = new Map<string, number>(); // bundle key -> group
  const pieces = new Map<string, Map<number, string[]>>(); // atom -> group -> files placed there (movers and together)
  const place = (key: string, g: number, fs: readonly string[]) => {
    assign(g, fs);
    const m = pieces.get(key) ?? new Map<number, string[]>();
    m.set(g, [...(m.get(g) ?? []), ...fs]);
    pieces.set(key, m);
  };
  for (const item of items) {
    const g = lightest(item.files);
    if (item.bundle) {
      home.set(item.key, g);
      assign(g, item.files);
    } else place(item.key, g, item.files);
  }
  // 3. the light movers: the whole atom to its bundle's group when it fits, else the lightest group, else file by file.
  for (const [atom, fs] of [...light].sort((a, b) => sum(b[1]) - sum(a[1]))) {
    const s = sum(fs);
    const h = home.get(atom);
    if (split(fs)) {
      // an apart file's folder is dealt file by file
    } else if (h !== undefined && (load[h] ?? 0) + s <= cap && !clash(h, fs)) {
      place(atom, h, fs);
      continue;
    }
    if (!split(fs)) {
      const l = lightest(fs);
      if (h === undefined && (load[l] ?? 0) + s <= cap) {
        place(atom, l, fs);
        continue;
      }
    }
    for (const f of [...fs].sort((a, b) => seconds(b) - seconds(a))) {
      let g = h !== undefined && (load[h] ?? 0) + seconds(f) <= cap && !clash(h, [f]) ? h : lightest([f]);
      if ((load[g] ?? 0) + seconds(f) > cap) g = lightest([f]);
      place(atom, g, [f]);
    }
  }

  // 4. groups -> parts: at most ceil(N/J) groups a part, `spread` bundles in different parts, the rest longest first.
  const J = config.jobs.length;
  const perJob = Math.ceil(N / J);
  const jobOf = new Array<number>(N).fill(-1);
  const jobGroups: number[][] = config.jobs.map(() => []);
  const jobLoad = config.jobs.map(() => 0);
  const put = (g: number, j: number) => {
    jobOf[g] = j;
    jobGroups[j]!.push(g);
    jobLoad[j] = (jobLoad[j] ?? 0) + (load[g] ?? 0);
  };
  const spreadGroups = config.spread.map(key => home.get(key)).filter((g): g is number => g !== undefined);
  // Put the spread bundles into the LIGHTEST distinct parts, heaviest first, so the part that holds one has room for the rest.
  for (const g of [...new Set(spreadGroups)].sort((a, b) => (load[b] ?? 0) - (load[a] ?? 0))) {
    const j = jobLoad.reduce(
      (best, l, i) => (jobGroups[i]!.length === 0 && (best < 0 || l < (jobLoad[best] ?? 0)) ? i : best),
      -1,
    );
    put(g, j >= 0 ? j : jobLoad.indexOf(Math.min(...jobLoad)));
  }
  for (const g of [...Array(N).keys()].sort((a, b) => (load[b] ?? 0) - (load[a] ?? 0))) {
    if (jobOf[g]! >= 0) continue;
    let best = -1;
    for (let j = 0; j < J; j++)
      if (jobGroups[j]!.length < perJob && (best < 0 || (jobLoad[j] ?? 0) < (jobLoad[best] ?? 0))) best = j;
    put(g, best);
  }
  // 5. names (part a first, longest first inside a part) and prefixes.
  const names = new Array<string>(N).fill('');
  let n = 1;
  for (let j = 0; j < J; j++)
    for (const g of jobGroups[j]!.sort((a, b) => (load[b] ?? 0) - (load[a] ?? 0))) names[g] = `shard-${n++}`;
  const prefixes: string[][] = Array.from({ length: N }, () => []);
  for (const item of items.filter(i => i.key.startsWith('together:'))) {
    const g = home.get(item.key)!;
    const set = merged.find(t => `together:${t.members[0]}` === item.key)!;
    prefixes[g]!.push(...set.members.filter(m => item.files.some(f => (m.endsWith('/') ? f.startsWith(m) : f === m))));
  }
  const atoms = new Set([...bundles.keys(), ...movers.keys()]);
  for (const atom of atoms) {
    const h = home.get(atom);
    const where = pieces.get(atom);
    const homeGroup = h ?? [...(where ?? [])].sort((x, y) => sum(y[1]) - sum(x[1]))[0]?.[0];
    if (homeGroup === undefined) continue;
    prefixes[homeGroup]!.push(atom);
    if (where) for (const [g, fs] of where) if (g !== homeGroup) prefixes[g]!.push(...fs);
  }
  // 6. every part's lightest group takes the folders no pin claims (a new plugin needs no edit to this file).
  const defaults = new Set(
    config.jobs.map((_, j) => jobGroups[j]!.reduce((best, g) => ((load[g] ?? 0) < (load[best] ?? 0) ? g : best))),
  );
  return [...Array(N).keys()]
    .map(g => ({
      name: names[g]!,
      job: config.jobs[jobOf[g]!]!,
      prefixes: [...new Set(prefixes[g]!)].sort(),
      seconds: load[g] ?? 0,
      ...(defaults.has(g) ? { folderDefault: true as const } : {}),
    }))
    .sort((a, b) => Number(a.name.slice(6)) - Number(b.name.slice(6)));
};

/** Every file must have exactly one owner under the new groups, and be where the layout dealt it. Returns the faults. */
/**
 * The browser test files, in the FEW sets that each run as one process (one Chrome, one scene server built once): the app's own visual files
 * (they share a scene server: visual-app, 2026-12-22), the browsers plugin's Chrome files, the conversation plugin's, and every other
 * plugin's. A set is one group; the groups of one part run side by side, so the whole browser tier is as long as its longest set.
 */
export const browserSets = (browserFiles: readonly string[]): Together[] => {
  const key = (f: string): string =>
    f.startsWith('packages/app/')
      ? 'app'
      : f.startsWith('packages/plugins/browsers/')
        ? 'browsers'
        : f.startsWith('packages/plugins/conversation/')
          ? 'conversation'
          : 'other';
  const sets = new Map<string, string[]>();
  for (const f of browserFiles) sets.set(key(f), [...(sets.get(key(f)) ?? []), f]);
  return [...sets].map(([name, members]) => ({
    why: `browser test files: ${name} (one process, one Chrome)`,
    members,
  }));
};

export const verify = (laid: readonly Laid[], files: readonly string[]): string[] => {
  const groups: TestGroup[] = laid.map(g => ({
    name: g.name,
    prefixes: g.prefixes,
    ...(g.folderDefault ? { folderDefault: true } : {}),
  }));
  const faults: string[] = [];
  for (const file of files) {
    const owners = ownersOf('int', file, groups);
    if (owners.length !== 1) faults.push(`${file}: ${owners.length} owners (${owners.join(', ')})`);
  }
  return faults;
};

const main = (): number => {
  const write = process.argv.includes('--write');
  const allowOver = process.argv.includes('--allow-over');
  const configPath = 'config/int-layout.json';
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as LayoutConfig;
  const listing = Bun.spawnSync([
    'bash',
    '-c',
    "find packages -path '*/node_modules' -prune -o -type f \\( -name '*.test.ts' -o -name '*.test.tsx' \\) -not -path '*/tests/unit/*' -not -path '*/tests/sit/*' -not -path '*/tests/realworld/*' -not -path '*/tests/perf/*' -print | sort",
  ]);
  const files = listing.stdout.toString().split('\n').filter(Boolean);
  const table = loadTable();
  const browserFiles = files.filter(f => isBrowserFile(readFileSync(f, 'utf8')));
  const withBrowser: LayoutConfig = {
    ...config,
    together: [...config.together, ...browserSets(browserFiles)],
  };
  const laid = layout(files, f => weightOf(table, 'int', f), withBrowser);
  const faults = verify(laid, files);
  for (const g of [...laid].sort((a, b) => b.seconds - a.seconds))
    console.log(`${String(Math.round(g.seconds)).padStart(6)} s  job ${g.job}  ${g.name}  ${g.prefixes.length} pins`);
  for (const j of config.jobs)
    console.log(
      `job ${j}: ${Math.round(laid.filter(g => g.job === j).reduce((s, g) => s + g.seconds, 0))} s in ${laid.filter(g => g.job === j).length} groups`,
    );
  for (const fault of faults.slice(0, 10)) console.error(`❌ ${fault}`);
  if (faults.length > 0) return 1;
  // A layout group group-files.sh would refuse must never be written (a bundle bigger than a group is the cuts' job, not the layout's).
  const over = laid.filter(g => g.seconds > LIMIT_SECONDS);
  for (const g of over)
    console.error(
      `❌ ${g.name} would hold ${Math.round(g.seconds)} s, over the ${LIMIT_SECONDS} s a group may hold: a bundle that cannot be split (a plugin's tests, one process for the browser tests) is too big; cut or split it first`,
    );
  if (over.length > 0 && !allowOver) return 1;
  if (!write) return 0;
  const target = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as Record<string, unknown>;
  target.int = laid.map(g => ({
    name: g.name,
    job: g.job,
    prefixes: g.prefixes,
    ...(g.folderDefault ? { folderDefault: true } : {}),
  }));
  writeFileSync('config/test-groups.json', `${JSON.stringify(target, null, 2)}\n`);
  console.log('config/test-groups.json: int rewritten');
  return 0;
};

if (import.meta.main && existsSync('config/int-layout.json')) process.exit(main());
