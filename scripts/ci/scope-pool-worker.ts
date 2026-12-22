/**
 * One worker of the scope's pool (scope-pool.ts). It is given a job and the files it covers and answers for each file with the
 * hash of the bytes it read, so the caller can tell that the answer still fits the file:
 *   records   the file's module record (imports.ts); a file that does not parse is left out, and the caller parses it itself
 *             and reports the error exactly as it always did;
 *   reads     the reasons the file may read the source tree (scope-readers.ts `readsOf`, as a test); a file the text gate
 *             clears is left out, the caller settles it without building a tree.
 */
import { readFileSync } from 'node:fs';
import { hashOfSource, moduleRecordOfSource } from '../gen/lib/imports.ts';
import { MAY_READ, readsOf } from './scope-readers.ts';

export interface Job {
  readonly kind: 'records' | 'reads';
  readonly files: readonly string[];
}
export type Answer = readonly (readonly [file: string, hash: string, value: unknown])[];

declare const self: {
  onmessage: ((event: MessageEvent<Job>) => void) | null;
  postMessage(message: Answer): void;
};

self.onmessage = event => {
  const answers: (readonly [string, string, unknown])[] = [];
  for (const file of event.data.files) {
    try {
      const source = readFileSync(file, 'utf8');
      if (event.data.kind === 'records') answers.push([file, hashOfSource(source), moduleRecordOfSource(file, source)]);
      else if (MAY_READ.test(source)) answers.push([file, hashOfSource(source), readsOf(file, source, true)]);
    } catch {
      // not parseable or not readable: the caller meets the same error on its own
    }
  }
  self.postMessage(answers);
};
