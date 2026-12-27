/**
 * THE FIRST FERRET'S DECISIONS, as plain values (no React, no calls): which folders the scan suggests, what the first job says,
 * which runtimes are ready, what the start sends, and the one sentence a refusal gets. `first-ferret-step.tsx` draws and calls;
 * this file is what it decides with, so each rule has one test and one owner.
 */
import type { InitialAttachment } from '@ferretry/core-ferrets/contract';
import {
  type RuntimeCatalog,
  RuntimeCatalogSchema,
  type SetupScan,
  SetupScanSchema,
  type WordsLogin,
  harnessWord,
  runtimeWords,
} from '@ferretry/plugin-runtimes/contract';

/** The choice that makes a new empty folder instead of using a suggested one. */
export const NEW_PROJECT = '__new-project__';

/** The folder name a new empty project gets, directly under the home folder. */
export const NEW_PROJECT_FOLDER = 'my-first-ferret-project';

/** Never more than this many suggested folders. */
const MAX_SUGGESTIONS = 3;

/** One first job: a chip's words and what it sends. */
export interface FirstJob {
  readonly id: string;
  readonly label: string;
  readonly prompt: string;
}

/** The first job is read-only and cheap, the safest demo of value; the others are one press away. */
export const FIRST_JOBS: readonly FirstJob[] = [
  { id: 'explain', label: 'Explain this project', prompt: 'Explain what this project does, in five bullets.' },
  {
    id: 'bug',
    label: 'Find a bug',
    prompt: 'Look for one likely bug in this project and explain it. Do not change any files.',
  },
  { id: 'test', label: 'Write a test', prompt: 'Write one useful test for this project.' },
  {
    id: 'readme',
    label: 'Tidy the README',
    prompt: 'Suggest how to tidy the README. Do not change any files until I agree.',
  },
];

/** The chip pre-selected, and the text prefilled: the first job. */
export const DEFAULT_JOB: FirstJob = FIRST_JOBS[0] as FirstJob;

/** The chip whose words the box holds exactly, if any (typing something else leaves none pressed). */
export const jobOf = (prompt: string): FirstJob | undefined => FIRST_JOBS.find(job => job.prompt === prompt);

/** One folder the scan found a tool already knows. */
export interface SuggestedFolder {
  readonly path: string;
  /** The row's one fact. */
  readonly value: string;
}

/** The scan, read loosely: a scan that does not parse suggests nothing (the page then offers a new empty project). */
export const readScan = (answer: unknown): SetupScan | undefined => {
  const parsed = SetupScanSchema.safeParse(answer);
  return parsed.success ? parsed.data : undefined;
};

/** The folders the setup scan found, in the scan's order, each once, at most {@link MAX_SUGGESTIONS}. */
export const suggestedFolders = (scan: SetupScan | undefined): readonly SuggestedFolder[] => {
  const seen = new Set<string>();
  const found: SuggestedFolder[] = [];
  for (const harness of scan?.harnesses ?? []) {
    for (const hint of harness.projectInstructions ?? []) {
      if (seen.has(hint.path)) continue;
      seen.add(hint.path);
      found.push({
        path: hint.path,
        value: hint.verified ? `Has ${hint.file}` : `${harnessWord(harness.harness)} has worked here`,
      });
    }
  }
  return found.slice(0, MAX_SUGGESTIONS);
};

/** The folder chosen first: the top suggestion, or a new empty project when the scan found none. */
export const defaultFolder = (suggested: readonly SuggestedFolder[]): string => suggested[0]?.path ?? NEW_PROJECT;

/** One runtime a ferret can start on right now. */
export interface ReadyRuntime {
  /** What `POST /v1/ferrets` names: the runtime's wrapper. */
  readonly wrapper: string;
  readonly label: string;
  /** The tool beside the name, and whose account when two read alike: "Codex", "Claude Code · sam@example.test". */
  readonly hint: string;
}

/** The runtimes that can launch now, each by the one name every screen gives it ("Claude", "Claude 2"), worked out over ALL runtimes. */
export const readyRuntimes = (answer: unknown, logins?: readonly WordsLogin[]): readonly ReadyRuntime[] => {
  const parsed = RuntimeCatalogSchema.safeParse(answer);
  if (!parsed.success) return [];
  const catalog: RuntimeCatalog = parsed.data;
  const words = runtimeWords(catalog.runtimes, logins);
  return catalog.runtimes
    .filter(runtime => runtime.launch.available && runtime.disabled === undefined)
    .map(runtime => {
      const each = words.get(runtime.name);
      return {
        wrapper: runtime.wrapper,
        label: each?.name ?? runtime.name,
        hint: each === undefined ? '' : [each.harness, each.who].filter(part => part !== undefined).join(' · '),
      };
    });
};

/** What a person is told when nothing can start a ferret. */
export const NO_RUNTIME_WORDS =
  'No AI tool is ready to start a ferret. Sign in to one in Settings › Logins, then press Start ferret again.';

/** The one sentence a refused start is shown as: the daemon's own words when it gave some. */
export const startFailedWords = (cause: unknown): string => {
  const said = cause instanceof Error ? cause.message.trim() : '';
  return said === '' ? 'The ferret did not start. Try again.' : said;
};

/** The body of `POST /v1/ferrets` for this first ferret: auto mode, the runtime's default model, no label, not fast. */
export const startBody = (
  wrapper: string,
  folder: string,
  prompt: string,
  files: readonly InitialAttachment[] = [],
) => ({
  runtime: wrapper,
  folder,
  mode: 'auto' as const,
  prompt: prompt.trim(),
  ...(files.length === 0 ? {} : { initialAttachments: files.map(file => ({ ...file })) }),
});

/**
 * ONE ATTEMPT AT A START, kept in this browser per machine. A start is idempotent on its request id AND body, so a press
 * repeated after a reload (or after an answer was lost) is sent with the SAME id and the daemon answers the ferret it already
 * started; only a changed body is a new start.
 */
export interface Attempt {
  readonly requestId: string;
  /** The body as sent. Empty for a start restored after a reload that carried files: only its digest was kept. */
  readonly payload: string;
  /** The SHA-256 of the body, worked out for a start with files (see {@link keptAttempt}). */
  readonly digest?: string;
  /** The body carried files: it is kept as its digest, never as the body (the files are the person's own and over the store's size). */
  readonly withFiles?: true;
}

export const attemptFor = (body: object, held: Attempt | undefined, newId: () => string): Attempt => {
  const payload = JSON.stringify(body);
  if (held !== undefined && held.payload === payload) return held;
  return { requestId: newId(), payload, ...('initialAttachments' in body ? { withFiles: true as const } : {}) };
};

/** SHA-256 of a text, as lower-case hex; `undefined` where this browser has no WebCrypto. */
export const sha256Hex = async (text: string): Promise<string | undefined> => {
  if (globalThis.crypto?.subtle === undefined) return undefined;
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
};

/** A start with files, with its digest worked out; any other attempt as it was. */
export const sealedAttempt = async (attempt: Attempt): Promise<Attempt> => {
  if (attempt.withFiles !== true || attempt.digest !== undefined) return attempt;
  const digest = await sha256Hex(attempt.payload).catch(() => undefined);
  return digest === undefined ? attempt : { ...attempt, digest };
};

export const attemptKey = (daemon: string | undefined): string => `fy.projects.first-ferret.${daemon ?? 'machine'}`;

export const readAttempt = (
  storage: Pick<Storage, 'getItem'> | undefined,
  daemon: string | undefined,
): Attempt | undefined => {
  try {
    const raw = storage?.getItem(attemptKey(daemon));
    if (raw === null || raw === undefined) return undefined;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    const { requestId, payload, digest, withFiles } = parsed as Record<string, unknown>;
    if (typeof requestId !== 'string') return undefined;
    if (typeof payload === 'string') return { requestId, payload };
    // A start that carried files is kept as its digest only.
    return withFiles === true && typeof digest === 'string'
      ? { requestId, payload: '', digest, withFiles: true }
      : undefined;
  } catch {
    return undefined;
  }
};

/** The kept start is over (it was answered, or found): a start that carried files must not read as "cut off by a reload" at the next visit. */
export const clearAttempt = (storage: Pick<Storage, 'removeItem'> | undefined, daemon: string | undefined): void => {
  try {
    storage?.removeItem(attemptKey(daemon));
  } catch {
    // Storage that refuses has nothing to clear.
  }
};

export const writeAttempt = (
  storage: Pick<Storage, 'setItem'> | undefined,
  daemon: string | undefined,
  attempt: Attempt,
): void => {
  try {
    // A start with files is never written whole; without its digest it is not written at all.
    if (attempt.withFiles === true) {
      if (attempt.digest !== undefined)
        storage?.setItem(
          attemptKey(daemon),
          JSON.stringify({ requestId: attempt.requestId, digest: attempt.digest, withFiles: true }),
        );
      return;
    }
    storage?.setItem(attemptKey(daemon), JSON.stringify({ requestId: attempt.requestId, payload: attempt.payload }));
  } catch {
    // Storage that refuses keeps the attempt for this visit only (the page holds it in memory too).
  }
};
