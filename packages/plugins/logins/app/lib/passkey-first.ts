/**
 * The passkey question of a secret write, asked BEFORE the write is sent. Left to the connection, it comes up in the middle
 * of the call, and whatever the page checked before is as old as the person took to answer. Asked first, the page can look
 * once more after it, so only an instant lies between the look and the write.
 */

import { type PasskeyAsk, usePasskeyAsk, useViewPlace, type ViewPlace } from '@ferretry/app';
import { useCallback } from 'react';

/** `not-needed`: this device writes secrets here without a question now, or nothing here can ask (the connection then does). */
export type PasskeyFirst = () => Promise<'confirmed' | 'dismissed' | 'not-needed'>;

export const askPasskeyFirst = async (
  place: Pick<ViewPlace, 'daemon' | 'authority'> | null,
  ask: ((daemon: string, request: PasskeyAsk) => Promise<boolean>) | undefined,
  act: string,
): ReturnType<PasskeyFirst> => {
  if (place === null || ask === undefined) return 'not-needed';
  if (place.authority('secrets', 'configure').kind !== 'step-up') return 'not-needed';
  return (await ask(place.daemon, { act })) ? 'confirmed' : 'dismissed';
};

export function usePasskeyFirst(act: string): PasskeyFirst {
  const place = useViewPlace();
  const ask = usePasskeyAsk();
  return useCallback(() => askPasskeyFirst(place, ask, act), [place, ask, act]);
}
