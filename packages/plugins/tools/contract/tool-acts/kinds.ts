/**
 * What a command of a tool with a login DOES, in the five kinds the owner's rows are about (point 129). A command is one kind; when it
 * fits two, the stricter wins ({@link strictest}). `unknown` is a word or flag the table does not know: it asks, and it never counts as
 * a look, so a new version of a tool can only ask more, not less.
 */
export const ACT_KINDS = ['look', 'change', 'unknown', 'keys', 'delete'] as const;
export type ActKind = (typeof ACT_KINDS)[number];

/** The kinds whose row can never be On: a yes is for ONCE only (lizzette and cornelius, 2026-12-28: for an unknown word nobody knows what it did). */
export const NEVER_ON_KINDS: readonly ActKind[] = ['keys', 'delete', 'unknown'];

/** The stricter of two kinds (later in {@link ACT_KINDS} is stricter). */
export const strictest = (a: ActKind, b: ActKind): ActKind => (ACT_KINDS.indexOf(a) >= ACT_KINDS.indexOf(b) ? a : b);

/**
 * What a table says about one command. `target` is what the command itself names about WHERE it acts (the namespace for kubectl),
 * `'*'` for every one; a flag that names another server, a config file or an identity is never read as a look: it is `refused`
 * with the sentence that says so (the target is Ferretry's to set), and nothing runs.
 */
export type ActVerdict =
  | {
      readonly refused: string;
    }
  | {
      /** The strictest of {@link kinds}. */
      readonly kind: ActKind;
      /** EVERY kind the command is (`apply --server-side` is a change and an unknown word): a row that is Off for any of them says no. */
      readonly kinds: readonly ActKind[];
      /** Where it acts: a namespace, the whole cluster, or not surely either. A yes that lasts needs the first or the second, read, never the third. */
      readonly scope: 'namespace' | 'cluster' | 'unsure';
      /** It starts a program inside, opens a way in for one (exec, cp, attach, debug, run, port-forward) or gives rights (a role, a binding): once only, never "the next 3". */
      readonly onceOnly: boolean;
      /** The act in words a person reads: "look at things", "change things", … (the question's title). */
      readonly words: string;
      /** The namespace the command names, `'*'` for all of them, absent when it names none (the context's own applies). */
      readonly namespace?: string;
      /** Files the command reads (`-f`, `-k`): the question shows each, and a yes counts for that content only. */
      readonly files: readonly string[];
    };
