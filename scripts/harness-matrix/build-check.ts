/**
 * A build is what its name says, or the run refuses. On 2026-12-23 test builds named after a new sha were compiled from an OLD
 * checkout, and a whole morning of results described the wrong program. Every run therefore prints, for each build it uses,
 *   sha asked = sha the build was compiled from (the HEAD of its tree, written beside it by `compile-build.sh`) = sha256 of the
 *   programs it will start,
 * and stops when the first two differ or the file is missing. The third is printed so two runs can be compared by hash.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildFiles } from './world.ts';

export interface CheckedBuild {
  readonly dir: string;
  readonly sha: string;
  readonly fy: string;
  readonly fyd: string;
}

const hash = (file: string): string => createHash('sha256').update(readFileSync(file)).digest('hex');

export const checkBuild = (label: string, dir: string, asked: string): CheckedBuild => {
  if (!/^[0-9a-f]{40}$/u.test(asked))
    throw new Error(`${label}: the sha asked must be the full 40 characters, got '${asked}'`);
  const marker = join(dir, 'BUILT-FROM-SHA');
  if (!existsSync(marker))
    throw new Error(
      `${label}: ${dir} has no BUILT-FROM-SHA, so nothing says which commit it was compiled from (build it with compile-build.sh)`,
    );
  const compiled = readFileSync(marker, 'utf8').trim();
  if (compiled !== asked) throw new Error(`${label}: asked for ${asked} but ${dir} was compiled from ${compiled}`);
  const files = buildFiles(dir);
  const fy = hash(files.fy ?? '');
  const fyd = hash(files.fyd ?? '');
  console.log(
    `build ${label}: sha asked ${asked.slice(0, 10)} = compiled from ${compiled.slice(0, 10)}; fy sha256 ${fy.slice(0, 16)}, fyd sha256 ${fyd.slice(0, 16)} (${dir})`,
  );
  return { dir, sha: asked, fy, fyd };
};
