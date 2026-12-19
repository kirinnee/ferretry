#!/usr/bin/env bun
/**
 * Which test GROUP runs a test file (config/test-groups.json): the ONE answer `group-files.sh` (the runner) and
 * `scripts/validate/test-tiers.sh` (the partition gate) both read, so they cannot disagree.
 *
 *   A file's group is decided in two steps.
 *   1. PINS: every group lists `prefixes`; a group owns the files that start with one of them. A pin is an explicit
 *      placement, kept where measured test time balanced the shards (docs/standards/ci-cd/index.md).
 *   2. FOLDER DEFAULT (int tier only): a file that NO pin claims and that lives under `packages/core/<id>/` or
 *      `packages/plugins/<id>/` goes to a group chosen from the FOLDER by a stable hash, among the groups that set
 *      `"folderDefault": true` (the group names sorted, so the order of the file is not part of the answer):
 *      index = first 4 bytes of sha256("packages/plugins/<id>") as an unsigned integer, mod the number of groups.
 *      A plugin therefore lands whole in ONE group (the coverage ledger needs that), and a NEW plugin with
 *      integration tests needs no edit to the shared config. To place a folder somewhere else on purpose, add a pin.
 *   A file no pin claims outside those folders (packages/app, packages/std, ...) has NO owner: the gate fails it.
 *
 *   bun scripts/ci/test-group-owners.ts <unit|int>           stdin: one path per line -> stdout `path<TAB>owner,owner`
 *   bun scripts/ci/test-group-owners.ts <unit|int> <group>   stdin: one path per line -> stdout `./path` the group runs
 *
 * The unit tier nests its groups on purpose: the FIRST owner wins (as before). An int file with more than one owner
 * is the gate's failure, never a choice made here.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export interface TestGroup {
  readonly name: string;
  readonly prefixes: readonly string[];
  readonly folderDefault?: boolean;
}

export type Tier = 'unit' | 'int';

const FOLDER = /^(packages\/(?:core|plugins)\/[^/]+)\//;

/** The `packages/core|plugins/<id>` folder of a path, or undefined for a file outside one. */
export const folderOf = (file: string): string | undefined => FOLDER.exec(file)?.[1];

/** The group names that receive unpinned folders, sorted: the hash indexes this list. */
export const defaultGroups = (groups: readonly TestGroup[]): readonly string[] =>
  groups
    .filter(group => group.folderDefault === true)
    .map(group => group.name)
    .sort();

/** The stable group of one folder among `names`, or undefined when no group takes folders. */
export const hashedGroup = (folder: string, names: readonly string[]): string | undefined => {
  if (names.length === 0) return undefined;
  const digest = createHash('sha256').update(folder).digest();
  return names[digest.readUInt32BE(0) % names.length];
};

/** Every group that owns `file`, in the file's order; empty means the file is in no group. */
export const ownersOf = (tier: Tier, file: string, groups: readonly TestGroup[]): readonly string[] => {
  const pinned = groups.filter(group => group.prefixes.some(prefix => file.startsWith(prefix))).map(g => g.name);
  if (pinned.length > 0 || tier !== 'int') return pinned;
  const folder = folderOf(file);
  const chosen = folder === undefined ? undefined : hashedGroup(folder, defaultGroups(groups));
  return chosen === undefined ? [] : [chosen];
};

const main = async (): Promise<void> => {
  const [tier, group] = process.argv.slice(2);
  if ((tier !== 'unit' && tier !== 'int') || process.argv.length > 4) {
    console.error('usage: test-group-owners.ts <unit|int> [group]  (paths on stdin)');
    process.exit(2);
  }
  const config = JSON.parse(readFileSync('config/test-groups.json', 'utf8')) as Record<string, TestGroup[] | undefined>;
  const groups = config[tier] ?? [];
  const files = (await Bun.stdin.text()).split('\n').filter(line => line !== '');
  const out: string[] = [];
  for (const file of files) {
    const owners = ownersOf(tier, file, groups);
    if (group === undefined) out.push(`${file}\t${owners.join(',')}`);
    else if (owners[0] === group) out.push(`./${file}`);
  }
  if (out.length > 0) process.stdout.write(`${out.join('\n')}\n`);
};

if (import.meta.main) await main();
