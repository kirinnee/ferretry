/**
 * WHAT A LOGIN FILE THAT IS NOT IN ORDER SAYS ON SETTINGS › RUNTIMES, in the same words whether it waits for the owner or has a
 * mistake. One bad file stops nothing else (the version in effect goes on), so the page says it where a person works with the
 * runtimes: the file, what is wrong, and which version is used meanwhile. Names, lines and sentences only, never a value.
 *
 * Pure. The status is the kernel's own read (`GET /v1/config/status`); a login file is `logins/<id>.yaml` in it.
 */
import type { ConfigStatusView } from '../../../lib/config-files.ts';

const LOGIN_FILE = /^logins\/([^/]+)\.yaml$/u;

/** One sentence per login file that waits for the owner or does not check, in file-name order. */
export const loginFileNotices = (status: ConfigStatusView): readonly string[] =>
  status.files
    .flatMap(file => {
      const id = LOGIN_FILE.exec(file.path)?.[1];
      if (id === undefined) return [];
      if (file.state === 'pending')
        return [
          `config/logins/${id}.yaml waits for your yes. The version in effect is used until you allow it (Allow it from the request on this page, or run fy config confirm).`,
        ];
      if (file.state !== 'invalid') return [];
      const line = (status.issues ?? []).find(issue => issue.path === file.path && issue.severity === 'error')?.line;
      return [
        `config/logins/${id}.yaml has a mistake${line === undefined ? '' : ` in line ${String(line)}`}. The last good version is used.`,
      ];
    })
    .toSorted((left, right) => left.localeCompare(right));
