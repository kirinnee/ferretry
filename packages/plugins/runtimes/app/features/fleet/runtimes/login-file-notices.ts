/**
 * WHAT A LOGIN FILE THAT IS NOT IN ORDER SAYS ON SETTINGS › RUNTIMES, in the same words whether it waits for the owner or has a
 * mistake. One bad file stops nothing else, so the page says it where a person works with the runtimes: the file, what is wrong,
 * and what happens meanwhile. Names, lines and sentences only, never a value.
 *
 * WHICH VERSION IS USED is not in the kernel's status, and the answer differs: a login the page has already loaded HAS a version in
 * effect (the list is made of versions in effect, so an old version while an edit waits, the last good one while the file is
 * broken); a login that is not in that list has none — its first file is broken or waits, or the record of what was in effect was
 * lost — and no ferret can start on it. The notice compares with the list the page already holds, so no daemon answer changed.
 *
 * Pure. The status is the kernel's own read (`GET /v1/config/status`); a login file is `logins/<id>.yaml` in it.
 */
import type { ConfigStatusView } from '../../../lib/config-files.ts';

const LOGIN_FILE = /^logins\/([^/]+)\.yaml$/u;

/** Where the held change always is: its request in Settings › Files stays there whether or not a page has it open. */
const WAITS = 'Allow it from its request in Settings › Files, or run fy config confirm.';
const NONE_IN_EFFECT = 'No version of it is in effect, so no ferret can start on this login until then.';
const NOT_USED = 'Until then this file is not used, so no ferret can start on this login.';

/** One sentence per login file that waits for the owner or does not check, in file-name order. */
export const loginFileNotices = (status: ConfigStatusView, knownLogins: ReadonlySet<string>): readonly string[] => {
  const removals = new Set((status.pending ?? []).filter(item => item.removal === true).map(item => item.path));
  return status.files
    .flatMap(file => {
      const id = LOGIN_FILE.exec(file.path)?.[1];
      if (id === undefined) return [];
      const known = knownLogins.has(id);
      if (file.state === 'pending') {
        if (removals.has(file.path))
          return [
            `Taking away config/logins/${id}.yaml waits for your yes. ${WAITS} Until then the login stays as it is.`,
          ];
        return [
          `config/logins/${id}.yaml waits for your yes. ${WAITS} ${known ? 'Until then the version before it is used.' : NOT_USED}`,
        ];
      }
      if (file.state !== 'invalid') return [];
      const line = (status.issues ?? []).find(issue => issue.path === file.path && issue.severity === 'error')?.line;
      return [
        `config/logins/${id}.yaml has a mistake${line === undefined ? '' : ` in line ${String(line)}`}. Correct it in Settings › Files. ${known ? 'Until then the last good version is used.' : NONE_IN_EFFECT}`,
      ];
    })
    .toSorted((left, right) => left.localeCompare(right));
};
