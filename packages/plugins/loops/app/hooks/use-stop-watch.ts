/** STOP ONE WATCH, wherever it is shown: exactly the start that stands on the screen (its digest), so a page out of date stops nothing. */
import { controlState, useViewPlace } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useState } from 'react';
import type { WatchRow } from '../../contract/index.ts';
import { refusalWords } from '../lib/ask-words.ts';

const STOP_WATCH = 'POST /v1/watches/:task/stop';

/** Whether this device may stop a watch here. Not known yet is no refusal: the machine judges the press. */
export const useMayStop = (): boolean => {
  const place = useViewPlace();
  return place === null || controlState(place.authorityOf(STOP_WATCH)).shown;
};

export function useStopWatch(
  client: Pick<PluginClient, 'call'>,
  /** Read it again: after a stop, and after one the machine refused because the watch changed. */
  again: () => void,
): {
  readonly sending: boolean;
  readonly refusal: string | null;
  readonly stop: (row: Pick<WatchRow, 'task' | 'digest'>) => Promise<void>;
} {
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const stop = async ({ task, digest }: Pick<WatchRow, 'task' | 'digest'>): Promise<void> => {
    if (sending) return;
    setSending(true);
    setRefusal(null);
    try {
      await client.call(STOP_WATCH, { params: { task }, body: { digest } });
    } catch (failure) {
      setRefusal(refusalWords(failure));
    } finally {
      setSending(false);
      again();
    }
  };
  return { sending, refusal, stop };
}
