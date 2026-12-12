import type { ProjectJobPhase } from '../../../contract/index.ts';

/** What one line of `git clone --progress` says: the phase it belongs to, git's own percent for it, and git's words. */
export interface CloneProgress {
  readonly phase: Extract<ProjectJobPhase, 'connecting' | 'receiving' | 'resolving' | 'checkout'>;
  readonly percent?: number;
  readonly message: string;
}

/** git's step names, as it prints them, and the phase each belongs to. The server's own steps are `remote: …`. */
const STEPS: ReadonlyMap<string, CloneProgress['phase']> = new Map([
  ['enumerating objects', 'connecting'],
  ['counting objects', 'connecting'],
  ['compressing objects', 'connecting'],
  ['receiving objects', 'receiving'],
  ['resolving deltas', 'resolving'],
  // `Updating files` is the current spelling; older git printed `Checking out files`.
  ['updating files', 'checkout'],
  ['checking out files', 'checkout'],
  ['filtering content', 'checkout'],
]);

/** `Receiving objects:  45% (45/100), 1.20 MiB | 3.00 MiB/s` / `remote: Counting objects: 100% (5/5), done.` */
const STEP_LINE = /^(?:remote:\s+)?([A-Za-z][A-Za-z ]*?):\s+(?:(\d{1,3})%|[\d,]+)/u;

/**
 * Reads one line of git's progress. A line that is not a known step (a warning, `Cloning into …`, `done.` alone) answers
 * `undefined`. Only a number git printed becomes `percent`; `remote: Enumerating objects: 123, done.` has none.
 */
export function parseProgressLine(raw: string): CloneProgress | undefined {
  const line = raw.trim();
  if (line === '') return undefined;
  if (/^Cloning into\b/u.test(line)) return { phase: 'connecting', message: 'Connecting' };
  const match = STEP_LINE.exec(line);
  const name = match?.[1];
  const phase = name === undefined ? undefined : STEPS.get(name.toLowerCase());
  if (name === undefined || phase === undefined) return undefined;
  const percent = match?.[2] === undefined ? undefined : Math.min(100, Number(match[2]));
  return { phase, ...(percent === undefined ? {} : { percent }), message: name };
}

/**
 * git redraws one progress line over itself with `\r`, and ends a finished one with `\n`; a chunk can also end half way
 * through a line. `push` takes a chunk and answers every whole line in it (split on either), keeping the unfinished
 * tail for the next chunk; `finish` answers that tail at the end.
 */
export class ProgressLines {
  private tail = '';

  push(chunk: string): readonly string[] {
    const parts = (this.tail + chunk).split(/[\r\n]+/u);
    this.tail = parts.pop() ?? '';
    return parts;
  }

  finish(): readonly string[] {
    const rest = this.tail;
    this.tail = '';
    return rest === '' ? [] : [rest];
  }
}

/**
 * The one sentence a failed clone says, in git's words: the LAST `fatal:` (else `error:`) line. The address the person gave
 * may carry a password or token, and git echoes it, so every copy of it is taken out, and any `//user:secret@` is dropped.
 */
export function failureSentence(lines: readonly string[], address: string): string | undefined {
  const pick = (prefix: string): string | undefined =>
    [...lines]
      .reverse()
      .map(line => line.trim())
      .find(line => line.toLowerCase().startsWith(prefix));
  const found = pick('fatal:') ?? pick('error:');
  if (found === undefined) return undefined;
  const clean = (address === '' ? found : found.split(address).join('the repository address'))
    .replace(/\/\/[^/\s@]*@/gu, '//')
    .replace(/\s+/gu, ' ')
    .trim();
  return clean.length > 300 ? `${clean.slice(0, 299)}…` : clean;
}
