/**
 * The digest of every FORM this build stores: for each declared state file its path, store kind and format number (with
 * the steps that upgrade it), and for every database worker the digest of the program that holds its schema list. It is
 * computed from what the build declares and carries, never written by hand, so it moves when a store's form does.
 *
 * It answers one question only: "could the NEW build change what is on disk beyond what the last build could read?"
 * Different digests: yes, so a copy is a must. Equal digests: the build reads and writes the same forms, so a start with
 * no room for a copy loses nothing the old build could not read.
 *
 * A worker program that could not be read is folded in as unreadable together with the build's own stamp, so two builds
 * never compare equal on a program nobody could look at (it fails towards "differs", which asks for the copy).
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '@ferretry/std';
import { type StateStep, stepOf } from '../../contract/define.ts';
import type { Manifest } from '../../manifest/types.ts';

export interface WorkerProgram {
  readonly plugin: string;
  readonly name: string;
  /** The sha-256 of the program's bytes, or `undefined` when it could not be read. */
  readonly digest: string | undefined;
}

type FormsInput = Pick<Manifest, 'id' | 'data'>;

export function storedFormsDigest(
  manifests: readonly FormsInput[],
  programs: readonly WorkerProgram[],
  buildTime: number,
): string {
  const states = manifests
    .flatMap(manifest =>
      (manifest.data?.state ?? []).map(def => ({
        plugin: manifest.id,
        path: def.path,
        store: def.store,
        format: def.format,
        // The upgrade step's own text is part of the form: a different step is a different way the file is read.
        upgrade: stepOf(def) === undefined ? null : stepShape(stepOf(def) as StateStep),
      })),
    )
    .sort((a, b) => (`${a.plugin}/${a.path}` < `${b.plugin}/${b.path}` ? -1 : 1));
  const workers = programs
    .map(program => ({
      plugin: program.plugin,
      name: program.name,
      program: program.digest ?? `unreadable@${buildTime}`,
    }))
    .sort((a, b) => (`${a.plugin}/${a.name}` < `${b.plugin}/${b.name}` ? -1 : 1));
  const canonical = canonicalJson({ states, workers });
  if (!canonical.ok) throw new RangeError(`the stored forms have no canonical form: ${canonical.reason}`);
  return createHash('sha256').update(canonical.text, 'utf8').digest('hex');
}

const stepShape = (step: StateStep): { readonly from: number; readonly add: readonly string[] | null } => ({
  from: step.from,
  add: 'add' in step ? step.add : null,
});
