/**
 * One config file, evaluated: what is in effect, what is wrong, and what waits for the owner (§7.2). Today's
 * `evaluateConfigFiles` without its per-file knowledge: the schema and the `loosens` judgement now come from the
 * plugin's own `defineConfig`.
 *
 * TWO RULES, in this order, for every file:
 *
 * 1. **Last good wins.** A file that does not parse, holds a raw secret or breaks its schema is reported, located,
 *    and its LAST GOOD version stays in effect — the one accepted before, kept in `state/kernel/accepted-config/`. A
 *    file never half-applies: all of it is in effect or none.
 * 2. **Loosening waits.** A valid edit for which `loosens(before, after)` names something is HELD: the tighter
 *    version stays in effect until the owner confirms the edit by its etag. Tightening applies at once. Deleting a
 *    file is an edit to its defaults, judged the same way.
 *
 * "Accepted" is the record of what was put into effect, with the text it was in effect as. A file whose etag
 * matches its accepted entry is in effect as written without a loosening check: the owner confirmed it, or the
 * daemon wrote it on the owner's behalf.
 *
 * Pure: the caller reads the file and the accepted record, and stores the next record.
 */
import type { AnyConfigDef as ConfigDef } from './claims.ts';
import { judgeLoosening, type LooseningPlace } from '../../contract/define.ts';
import { heldForAgentsSentences } from './held-for-agents.ts';
import { addedSecretReferenceSentences } from '../secrets.ts';
import { type ConfigIssue, checkConfigText, keyBesideWordRefusal } from './check.ts';

/** What was put into effect for one file: the text, and its etag. */
export interface AcceptedConfig {
  readonly etag: string;
  readonly text: string;
}

/** The etag a file that does not exist has. */
export const ABSENT_CONFIG_ETAG = 'absent';

/**
 * The etag a held REMOVAL is confirmed or discarded by. The disk has nothing to digest (its etag, the one `ifMatch` is
 * compared with, stays {@link ABSENT_CONFIG_ETAG}), and one fixed word for every removal let a "yes" given to one shown
 * sentence confirm a later removal of a file that said something else by then. So it is made of what the removal would
 * end: the text in effect, and the very sentences a person is shown.
 *
 * THE SENTENCES ARE PART OF THE DIGEST: changing the words a plugin says for a held removal gives it a new etag, so a removal
 * held across that update is raised again (its old Request closes, an Allow with the old etag is refused as changed).
 */
const heldRemovalEtag = (digest: (text: string) => string, text: string, sentences: readonly string[]): string =>
  `${ABSENT_CONFIG_ETAG}:${digest(JSON.stringify([text, sentences]))}`;

export type DiskState =
  | {
      readonly kind: 'text';
      readonly text: string;
      /** Its bytes are not UTF-8 (read with U+FFFD for them): a write over it would change bytes nobody edited. */
      readonly lossy?: true;
    }
  /** A link, or larger than a configuration file may be: never read, its last good version stays. */
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'absent' };

export type ConfigEntryState = 'ok' | 'invalid' | 'pending' | 'absent';

export interface EvaluatedConfig {
  readonly state: ConfigEntryState;
  /** The parsed value in effect, or `undefined` when nothing is. */
  readonly value: unknown;
  /** The text and etag in effect. */
  readonly inEffect: AcceptedConfig | undefined;
  readonly issues: readonly ConfigIssue[];
  /** Set when an edit is held: its etag ({@link heldRemovalEtag} for a removal) and what it would loosen. */
  readonly held?: { readonly etag: string; readonly sentences: readonly string[]; readonly removal?: true };
  /** The record to store for the next evaluation; `undefined` removes it. */
  readonly accepted: AcceptedConfig | undefined;
}

export interface EvaluateInput {
  readonly def: ConfigDef;
  /** The file, relative to `config/`. */
  readonly path: string;
  readonly disk: DiskState;
  readonly accepted: AcceptedConfig | undefined;
  /** The etag of a text: the service's keyed digest of its UTF-8 bytes (`./etag.ts`); a caller with no key may use a plain sha256. */
  digest(text: string): string;
  readonly binary: string;
  /** The file's name and which other files there are, for a def that judges a first file by what stood without one. */
  readonly place?: LooseningPlace;
  /** How a text of this file is checked, when the caller keeps checks it already made; else {@link checkConfigText}. */
  check?(text: string): ReturnType<typeof checkConfigText>;
}

const checkOf = (input: EvaluateInput, text: string): ReturnType<typeof checkConfigText> =>
  input.check?.(text) ?? checkConfigText(input.def, input.path, text, input.binary);

interface Candidate {
  readonly value: unknown;
  readonly text: string;
  readonly etag: string;
}

/** What an empty file means, when the schema has a default for everything; `undefined` otherwise. */
export function defaultsOf(def: ConfigDef): unknown {
  const parsed = def.schema.safeParse({});
  return parsed.success ? parsed.data : undefined;
}

/** A stored accepted entry, checked again: a release that changed a schema retires an old good file. */
function acceptedCandidate(input: EvaluateInput): Candidate | undefined {
  const accepted = input.accepted;
  if (accepted === undefined) return undefined;
  const checked = checkOf(input, accepted.text);
  // The stored etag is never trusted: it was made under whatever key (or none: a sha256) wrote it, and a stale one would
  // read every kept file as changed. The etag in effect is the text's own under this caller's digest.
  return checked.ok ? { value: checked.value, text: accepted.text, etag: input.digest(accepted.text) } : undefined;
}

const kept = (
  state: ConfigEntryState,
  previous: Candidate | undefined,
  issues: readonly ConfigIssue[],
  held?: EvaluatedConfig['held'],
): EvaluatedConfig => ({
  state,
  value: previous?.value,
  inEffect: previous === undefined ? undefined : { etag: previous.etag, text: previous.text },
  issues,
  accepted: previous === undefined ? undefined : { etag: previous.etag, text: previous.text },
  ...(held === undefined ? {} : { held }),
});

/** A file's own name: `logins/walk.yaml` is `walk` (a collection item's id). */
export const configNameOf = (path: string): string => (path.split('/').at(-1) ?? path).replace(/\.ya?ml$/u, '');

/** The "not active yet" sentences a def says about a file that checks, as warnings: the file stays in effect as written. */
function notesOf(def: ConfigDef, path: string, written: unknown): readonly ConfigIssue[] {
  try {
    return (def.notes?.(written, configNameOf(path)) ?? []).map(note => ({
      path,
      severity: 'warning' as const,
      message: typeof note === 'string' ? note : note.message,
      fix: typeof note === 'string' ? 'nothing needs doing; remove the key if you do not want the reminder' : note.fix,
    }));
  } catch {
    return [];
  }
}

/** Evaluate one file. Total: every problem is an issue, never a throw. */
export function evaluateConfig(input: EvaluateInput): EvaluatedConfig {
  const previous = acceptedCandidate(input);
  const { def, path, disk } = input;

  if (disk.kind === 'unreadable') {
    return kept('invalid', previous, [
      {
        path,
        severity: 'error',
        message: 'this file is not read: it is a link, or larger than the 256 KiB a configuration file may be',
        fix: 'make it an ordinary file (a copy, not a link) of a sensible size',
      },
    ]);
  }

  if (disk.kind === 'absent') {
    if (previous === undefined)
      return { state: 'absent', value: undefined, inEffect: undefined, issues: [], accepted: undefined };
    // A file that was in effect and is gone: a deletion, which is an edit to the defaults.
    const defaults = defaultsOf(def);
    // judged even with no defaults: `after` is `undefined`, so a deletion can be a loosening (K5)
    // What a def holds for an agent is asked of a deletion nobody acknowledged too: a removed guard (a hook, a rule) is a loosening.
    const sentences = [
      ...judgeLoosening(def, previous.value, defaults, input.place),
      ...heldForAgentsSentences(def, path, previous.value, undefined),
    ];
    if (sentences.length > 0)
      return kept('pending', previous, [], {
        etag: heldRemovalEtag(text => input.digest(text), previous.text, sentences),
        sentences,
        removal: true,
      });
    return { state: 'absent', value: undefined, inEffect: undefined, issues: [], accepted: undefined };
  }

  const checked = checkOf(input, disk.text);
  if (!checked.ok) return kept('invalid', previous, checked.issues);
  const etag = input.digest(disk.text);
  if (etag !== previous?.etag) {
    // A hand edit (or a file nothing accepted yet) that writes a key beside its word the accepted text does not hold is
    // refused like any raw secret, and the last good version stays in effect. A file whose etag IS the accepted one is
    // never judged here: it is what was put into effect before, with every value it has.
    // Nothing is in effect for a file with no accepted record, so there is no last good version to say keeps running.
    const refused = keyBesideWordRefusal(
      path,
      disk.text,
      checked.written,
      previous?.text,
      input.binary,
      previous !== undefined,
    );
    if (refused !== undefined) return kept('invalid', previous, refused.issues);
    // A file changed on disk that nobody acknowledged (a plugin's own write, a hand edit) and that adds a secret
    // reference waits for the owner: only an owner-written reference may be resolved by `kernel.secrets` (NN2). So does one
    // that a def holds for an agent (`heldForAgents`: a program that would start in every new ferret): the owner's own writes
    // and a plugin's own are acknowledged, so a text that reaches here unacknowledged is a hand edit, a copy, or an agent's.
    const sentences = [
      ...judgeLoosening(def, previous?.value, checked.value, input.place),
      ...heldForAgentsSentences(def, path, previous?.value, checked.value),
      ...addedSecretReferenceSentences(previous?.value, checked.value),
    ];
    if (sentences.length > 0) {
      // No yes may be given beside a silent dead setting: the notes of the waiting text stay on it, and when only the text in
      // effect still names such a key, that one's notes do.
      const waiting = notesOf(def, path, checked.written);
      const inEffect = previous === undefined ? undefined : checkOf(input, previous.text);
      const notes = waiting.length > 0 || inEffect?.ok !== true ? waiting : notesOf(def, path, inEffect.written);
      return kept('pending', previous, notes, { etag, sentences });
    }
  }
  return {
    state: 'ok',
    value: checked.value,
    inEffect: { etag, text: disk.text },
    issues: notesOf(def, path, checked.written),
    accepted: { etag, text: disk.text },
  };
}
