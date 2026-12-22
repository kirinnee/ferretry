/**
 * WHAT IS IN FORCE FOR MERGING, read for the screen (owner, Q4): the daemon's own answer, read by the screen itself so the folded
 * line, the radios and "In force now" all stand on ONE read, whether or not the Merging section is open. Never the file's choice
 * (a waiting `always` is in the file and not in force): until it has been read, or when the read failed, nothing is said.
 * Only the NEWEST read counts; a read can be asked again (after a save, a frame of the file, copied settings applied).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { type ProjectsClient, reasonOf } from '../../lib/client.ts';
import { readMergeConsent } from '../../lib/merge-consent-api.ts';
import type { MergeConsentAnswer } from './merging-model.ts';

export type MergeConsentReading =
  | { readonly phase: 'reading' }
  | { readonly phase: 'failed'; readonly message: string }
  | { readonly phase: 'ready'; readonly answer: MergeConsentAnswer };

export function useMergeConsent(
  client: ProjectsClient,
  projectId: string,
): { readonly reading: MergeConsentReading; readonly reload: () => void } {
  const [reading, setReading] = useState<MergeConsentReading>({ phase: 'reading' });
  const ticket = useRef(0);
  const read = useCallback(() => {
    const mine = ++ticket.current;
    readMergeConsent(client, projectId).then(
      answer => ticket.current === mine && setReading({ phase: 'ready', answer }),
      (cause: unknown) => ticket.current === mine && setReading({ phase: 'failed', message: reasonOf(cause) }),
    );
  }, [client, projectId]);
  useEffect(() => {
    read();
    return () => {
      ticket.current += 1;
    };
  }, [read]);
  return { reading, reload: read };
}
