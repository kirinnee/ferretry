/**
 * WHAT MERGING IS RIGHT NOW, read for the screen as ONE ROUND (owner, Q4): what is IN FORCE (the daemon's consent answer) and what
 * the settings FILE says (its merge choice, and whether it WAITS for the owner's confirm) are read together and set together, so a
 * quick file read never meets a slow consent read: "waiting" is only ever judged between two answers of the same round.
 *
 * Never the file's choice as if it were in force: until the round has been read, or when the consent read failed, nothing is said
 * about what is in force. Only the NEWEST round counts, and `reload(true)` forgets the old answer at once (after an applied save the
 * old "in force" must never be shown as current while the new one is out).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { MergeConsentSetting } from '../../../contract/index.ts';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { readMergeConsent } from '../../lib/merge-consent-api.ts';
import { readMergeFile } from '../../lib/settings-api.ts';
import type { MergeConsentAnswer } from './merging-model.ts';

export type MergeRound =
  | { readonly phase: 'reading' }
  | {
      readonly phase: 'ready';
      /** The daemon's answer, or null when it could not be read (`message` says why). */
      readonly answer: MergeConsentAnswer | null;
      readonly message: string | null;
      /** The file's merge choice and whether the file WAITS for the owner's confirm; undefined when the file could not be read. */
      readonly file: { readonly merge: MergeConsentSetting; readonly pending: boolean } | undefined;
    };

export const inForceOf = (round: MergeRound): MergeConsentSetting | undefined =>
  round.phase === 'ready' ? round.answer?.setting : undefined;

/** The choice that waits for the owner: the file says it WAITS, and it is not the one in force. Null when nothing is known to wait. */
export const waitingOf = (round: MergeRound): MergeConsentSetting | null =>
  round.phase === 'ready' &&
  round.file?.pending === true &&
  round.answer !== null &&
  round.file.merge !== round.answer.setting
    ? round.file.merge
    : null;

export function useMergeConsent(
  client: ProjectsClient,
  projectId: string,
): { readonly round: MergeRound; readonly reload: (forget: boolean) => void } {
  const [round, setRound] = useState<MergeRound>({ phase: 'reading' });
  const ticket = useRef(0);
  const read = useCallback(
    (forget: boolean) => {
      const mine = ++ticket.current;
      if (forget) setRound({ phase: 'reading' });
      void Promise.allSettled([readMergeConsent(client, projectId), readMergeFile(client, projectId)]).then(
        ([consent, file]) => {
          if (ticket.current !== mine) return;
          setRound({
            phase: 'ready',
            answer: consent.status === 'fulfilled' ? consent.value : null,
            message: consent.status === 'rejected' ? reasonOf(consent.reason) : null,
            file: file.status === 'fulfilled' ? file.value : undefined,
          });
        },
      );
    },
    [client, projectId],
  );
  useEffect(() => {
    read(true);
    return () => {
      ticket.current += 1;
    };
  }, [read]);
  return { round, reload: read };
}
