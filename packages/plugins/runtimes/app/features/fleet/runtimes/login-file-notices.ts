/**
 * WHAT A LOGIN FILE THAT IS NOT IN ORDER SAYS ON SETTINGS › RUNTIMES: one line per LOGIN, by its name, worst first, in the same
 * words whether the file waits for the owner or has a mistake. One bad file stops nothing else, so the page says it where a person
 * works with the runtimes: which login, what is wrong, and what happens meanwhile. Names, lines and sentences only, never a value.
 *
 * ORDER: a login no ferret can start on comes first (its first file is broken or waits, or the record of what was in effect was
 * lost), then a broken file whose last good version is used, then a change that waits, then a removal that waits. Inside one kind,
 * by name.
 *
 * WHICH VERSION IS USED is not in the kernel's status, and the answer differs: a login the page has already loaded HAS a version in
 * effect (the list is made of versions in effect, so an old version while an edit waits, the last good one while the file is
 * broken); a login that is not in that list has none and no ferret can start on it. The notice compares with the list the page
 * already holds, so no daemon answer changed.
 *
 * Pure. The status is the kernel's own read (`GET /v1/config/status`); a login file is `logins/<id>.yaml` in it.
 */
import type { ConfigStatusView } from '../../../lib/config-files.ts';

const LOGIN_FILE = /^logins\/([^/]+)\.yaml$/u;

/** One login's line: its name, the part that says what cannot be done (drawn in the danger colour, empty when the login still works), and the rest. */
export interface LoginFileNotice {
  readonly id: string;
  readonly danger: string;
  readonly words: string;
}

/** The part that names what cannot be done, in the danger colour. */
const NO_FERRET = 'No ferret can use this login.';

const mistake = (line: number | undefined): string =>
  line === undefined ? 'The file has a mistake.' : `Mistake in line ${String(line)}.`;

/** The kind of a login's file, worst first: the order the card draws them in. */
const BLOCKED = 0;
const FALLBACK = 1;
const WAITING = 2;
const REMOVAL = 3;

/** One line per login whose file waits for the owner or does not check: no ferret can start on it, or what is used meanwhile. */
export const loginFileNotices = (
  status: ConfigStatusView,
  knownLogins: ReadonlySet<string>,
): readonly LoginFileNotice[] => {
  const removals = new Set((status.pending ?? []).filter(item => item.removal === true).map(item => item.path));
  // A held removal is a request on a file the status may no longer list (its disk version is "absent"): it is still said.
  const listed = new Set(status.files.map(file => file.path));
  const entries = [
    ...status.files,
    ...[...removals].filter(path => !listed.has(path)).map(path => ({ path, state: 'pending' })),
  ];
  return entries
    .flatMap((file): { readonly kind: number; readonly notice: LoginFileNotice }[] => {
      const id = LOGIN_FILE.exec(file.path)?.[1];
      if (id === undefined) return [];
      const known = knownLogins.has(id);
      if (file.state === 'pending') {
        if (removals.has(file.path))
          return [
            {
              kind: REMOVAL,
              notice: { id, danger: '', words: 'Its removal waits for your yes. Until then it stays.' },
            },
          ];
        return known
          ? [
              {
                kind: WAITING,
                notice: { id, danger: '', words: 'A change waits for your yes. Until then the old version is used.' },
              },
            ]
          : [
              {
                kind: BLOCKED,
                notice: { id, danger: 'No ferret can use this login', words: 'until you confirm its file.' },
              },
            ];
      }
      if (file.state !== 'invalid') return [];
      const line = (status.issues ?? []).find(issue => issue.path === file.path && issue.severity === 'error')?.line;
      return known
        ? [{ kind: FALLBACK, notice: { id, danger: '', words: `${mistake(line)} The last good version is used.` } }]
        : [{ kind: BLOCKED, notice: { id, danger: NO_FERRET, words: `${mistake(line)}` } }];
    })
    .toSorted((left, right) => left.kind - right.kind || left.notice.id.localeCompare(right.notice.id))
    .map(item => item.notice);
};
