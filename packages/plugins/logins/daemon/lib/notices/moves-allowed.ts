/**
 * What the Warden is told about each login's automatic moves (docs/auto-moves.md). Every login is allowed for automatic moves until the owner takes it out (a
 * written `allowAutoMove: false`), and that holds from the first moment: there is no notice and no hour before a login nobody answered for may be moved to
 * and from, so `from` and `jobsFrom` are zero. A written "no" to stopping the background jobs in the way still holds (the Warden reads `warden.yaml` for
 * it before it reads `jobsFrom`).
 */
import { type AutoMoveAnswers, type LoginFile, allowsAutoMove } from '../../../contract/index.ts';
import { addressOf, credentialOf } from '../shared/credential.ts';

/** What was said about each allowed login, from the files that are in effect. */
export function autoMoveAnswers(
  files: ReadonlyMap<string, LoginFile>,
  inEffect: (id: string) => boolean,
): AutoMoveAnswers {
  const allowed = [...files].filter(([id, file]) => allowsAutoMove(file) && inEffect(id));
  return {
    logins: Object.fromEntries(allowed.map(([id, file]) => [id, file.allowAutoMove === true ? 'yes' : 'unset'])),
    addresses: Object.fromEntries(allowed.map(([id, file]) => [id, addressOf(credentialOf(file))])),
    from: 0,
    jobsFrom: 0,
  };
}
