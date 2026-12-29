/**
 * The names a ferret's own credential may have in its shell, in the order the client asks them. The launch sets the first; the second is its
 * older name; the third is the first one's value under a name dsh lets through to its shell (dsh keeps every name with TOKEN in it from there).
 * It comes LAST: a ferret of another kind started out of a dsh shell speaks as itself. Everything that hides, clears or refuses such a name
 * reads this one list.
 */
export const FERRET_CREDENTIAL_NAMES = [
  'FY_SESSION_TOKEN',
  'FY_SESSION_BOARD_CAPABILITY',
  'DSH_FERRETRY_SESSION',
] as const;

/** Whether a variable of this name would hold a ferret's own credential. */
export const isFerretCredentialName = (name: string): boolean =>
  (FERRET_CREDENTIAL_NAMES as readonly string[]).includes(name);

/**
 * The variables a launch leaves in EVERY ferret's environment, whatever its harness: its credential under each of its names, its id, its
 * mode, whether it is a helper, and its own two files. One list, read by both sides that must agree:
 * - the client takes any ONE of them as "this runs inside a ferret", so a ferret that lost its credential is never taken for the owner;
 * - Terminals clears ALL of them from its tmux server, so a person's terminal is never taken for a ferret.
 * A ferret's launch adds to this list whatever it starts to hand to every ferret (Ferrets' `ferret-marks.test.ts` holds it to that).
 */
export const FERRET_MARKS = [
  ...FERRET_CREDENTIAL_NAMES,
  'FY_SESSION_ID',
  'FY_SESSION_MODE',
  'FY_SUB_FERRET',
  'FY_QUESTION_FILE',
  'FY_MEDIA_DIR',
] as const;
