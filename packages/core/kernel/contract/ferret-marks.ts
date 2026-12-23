/**
 * The variables a launch leaves in EVERY ferret's environment, whatever its harness: its credential under both names, its id, its
 * mode, whether it is a helper, and its own two files. One list, read by both sides that must agree:
 * - the client takes any ONE of them as "this runs inside a ferret", so a ferret that lost its credential is never taken for the owner;
 * - Terminals clears ALL of them from its tmux server, so a person's terminal is never taken for a ferret.
 * A ferret's launch adds to this list whatever it starts to hand to every ferret (Ferrets' `ferret-marks.test.ts` holds it to that).
 */
export const FERRET_MARKS = [
  'FY_SESSION_TOKEN',
  'FY_SESSION_BOARD_CAPABILITY',
  'FY_SESSION_ID',
  'FY_SESSION_MODE',
  'FY_SUB_FERRET',
  'FY_QUESTION_FILE',
  'FY_MEDIA_DIR',
] as const;
