/**
 * A build is what its name says, or the run refuses. On 2026-12-23 test builds named after a new sha were compiled from an OLD
 * checkout, and a whole morning of results described the wrong program. Every run therefore prints, for each build it uses,
 *   sha asked = sha the build was compiled from (the HEAD of its tree, written beside it by `compile-build.sh`) = sha256 of the
 *   programs it will start,
 * and stops when the first two differ, when the tree it was compiled from was not clean (`TREE-CLEAN`), or when any program no
 * longer has the hash `compile-build.sh` wrote down (`SHA256SUMS`: a file replaced or edited after the compile). The daemon that
 * then runs is checked once more against these hashes (`world.ts`, from `/proc/<pid>/exe`).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RigFault, buildFiles, sha256File } from './world.ts';

export interface CheckedBuild {
  readonly dir: string;
  readonly sha: string;
  readonly fy: string;
  readonly fyd: string;
}

/** The pure part: what the three marker files say about a build, against the sha asked and the hashes of the files. Returns the problems. */
export const buildProblems = (input: {
  readonly asked: string;
  readonly builtFrom: string | undefined;
  readonly treeClean: string | undefined;
  readonly sums: string | undefined;
  readonly actual: Readonly<Record<string, string>>;
}): string[] => {
  const problems: string[] = [];
  if (!/^[0-9a-f]{40}$/u.test(input.asked))
    problems.push(`the sha asked must be the full 40 characters, got '${input.asked}'`);
  if (input.builtFrom === undefined) problems.push('no BUILT-FROM-SHA: nothing says which commit it was compiled from');
  else if (input.builtFrom.trim() !== input.asked)
    problems.push(`asked for ${input.asked} but it was compiled from ${input.builtFrom.trim()}`);
  if (input.treeClean === undefined || !input.treeClean.includes(input.asked))
    problems.push('no TREE-CLEAN for this commit: it was not proven that the tree it was compiled from had no edit');
  if (input.sums === undefined)
    problems.push('no SHA256SUMS: the hashes of the compiled programs were never written down');
  else {
    const wanted = new Map<string, string>();
    for (const line of input.sums.split('\n')) {
      const m = /^([0-9a-f]{64})\s+\*?(\S+)$/u.exec(line.trim());
      if (m !== null) wanted.set(m[2] ?? '', m[1] ?? '');
    }
    for (const name of ['fy', 'fyd']) if (!wanted.has(name)) problems.push(`SHA256SUMS lists no ${name}`);
    for (const [name, hash] of wanted)
      if (input.actual[name] !== undefined && input.actual[name] !== hash)
        problems.push(
          `${name} is not the file that was compiled (sha256 ${input.actual[name]?.slice(0, 16)} vs ${hash.slice(0, 16)})`,
        );
  }
  return problems;
};

export const checkBuild = (label: string, dir: string, asked: string): CheckedBuild => {
  const read = (name: string): string | undefined =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined;
  const files = buildFiles(dir);
  const actual: Record<string, string> = {};
  for (const [name, file] of Object.entries(files)) actual[name] = sha256File(file);
  const problems = buildProblems({
    asked,
    builtFrom: read('BUILT-FROM-SHA'),
    treeClean: read('TREE-CLEAN'),
    sums: read('SHA256SUMS'),
    actual,
  });
  if (problems.length > 0) throw new RigFault(`build ${label} (${dir}) is refused: ${problems.join('; ')}`);
  const fy = actual.fy ?? '';
  const fyd = actual.fyd ?? '';
  console.log(
    `build ${label}: sha asked ${asked.slice(0, 10)} = compiled from ${asked.slice(0, 10)}, clean tree; fy sha256 ${fy.slice(0, 16)}, fyd sha256 ${fyd.slice(0, 16)}, all programs match SHA256SUMS (${dir})`,
  );
  return { dir, sha: asked, fy, fyd };
};
