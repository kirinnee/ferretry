import { restGate, useDocumentVisible } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PhonesChanged, type PhoneView } from '../../contract/index.ts';
import { closePhone, listPhones, openPhone, type PhoneAddress, setHolder } from '../lib/devices-api.ts';
import { refusalSentence } from '../lib/phone-model.ts';

/**
 * The daemon says when the list changed (`devices.phones-changed`); beside that it is read on this beat while the page is on
 * screen, and once a minute while the feed is live and nothing stirs (`restGate`).
 */
const PHONE_LIST_POLL_MS = 5_000;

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

export function usePhones(client: PluginClient, pollMs = PHONE_LIST_POLL_MS): Phones {
  const [phones, setPhones] = useState<readonly PhoneView[]>();
  const [problem, setProblem] = useState<string | null>(null);
  const visible = useDocumentVisible();
  const alive = useRef(true);
  const rest = useMemo(() => restGate(client.feed), [client]);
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
      rest.answered(true);
      setPhones(next);
      setProblem(null);
    } catch (error) {
      rest.answered(false);
      if (alive.current) setProblem(refusalSentence(error));
    }
  }, [client, rest]);

  useEffect(() => {
    if (!visible) return;
    const stirred = (): void => {
      rest.stir();
      void refresh();
    };
    stirred();
    const timer = setInterval(() => {
      if (rest.due()) void refresh();
    }, pollMs);
    const cancel = client.subscribe(PhonesChanged, stirred);
    const recovered = client.feed?.subscribeLive(on => {
      if (on) stirred();
    });
    return () => {
      clearInterval(timer);
      cancel();
      recovered?.();
    };
  }, [client, refresh, rest, visible, pollMs]);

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
