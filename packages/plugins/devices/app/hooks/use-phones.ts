import { useDocumentVisible } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhoneView } from '../../contract/index.ts';
import { closePhone, listPhones, openPhone, type PhoneAddress, setHolder } from '../lib/devices-api.ts';
import { refusalSentence } from '../lib/phone-model.ts';

/** The daemon pushes no phone events, so the list is read on a slow beat while the page is on screen. */
const PHONE_LIST_POLL_MS = 5_000;
/** How many of those beats lie between two reads behind another tab: the list is read there only to keep the tab row honest. */
const BACKGROUND_BEATS = 3;

export interface Phones {
  /** `undefined` until the first read answers. */
  readonly phones: readonly PhoneView[] | undefined;
  /** One plain sentence when the last read or act was refused or failed; `null` when it went well. */
  readonly problem: string | null;
  readonly refresh: () => Promise<void>;
  /** Each returns whether it worked; a failure is in `problem`. */
  readonly open: (phone: PhoneAddress) => Promise<boolean>;
  readonly close: (phone: PhoneAddress) => Promise<boolean>;
  readonly setHolder: (phone: PhoneAddress, act: 'take-over' | 'hand-back') => Promise<boolean>;
}

/** `looked`: the Phones tab is the one on show. It is read at once when it comes on show. */
export function usePhones(client: PluginClient, looked: boolean, pollMs = PHONE_LIST_POLL_MS): Phones {
  const [phones, setPhones] = useState<readonly PhoneView[]>();
  const [problem, setProblem] = useState<string | null>(null);
  const visible = useDocumentVisible();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const next = await listPhones(client);
      if (!alive.current) return;
      setPhones(next);
      setProblem(null);
    } catch (error) {
      if (alive.current) setProblem(refusalSentence(error));
    }
  }, [client]);

  useEffect(() => {
    if (!visible) return;
    void refresh();
    const timer = setInterval(() => void refresh(), looked ? pollMs : pollMs * BACKGROUND_BEATS);
    return () => clearInterval(timer);
  }, [refresh, visible, looked, pollMs]);

  const act = useCallback(
    async (run: () => Promise<unknown>): Promise<boolean> => {
      try {
        await run();
      } catch (error) {
        if (alive.current) setProblem(refusalSentence(error));
        return false;
      }
      await refresh();
      return true;
    },
    [refresh],
  );

  return {
    phones,
    problem,
    refresh,
    open: phone => act(() => openPhone(client, phone)),
    close: phone => act(() => closePhone(client, phone)),
    setHolder: (phone, how) => act(() => setHolder(client, phone, how)),
  };
}
