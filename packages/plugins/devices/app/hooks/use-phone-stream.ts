import type { PluginClient } from '@ferretry/kernel/manifest';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ViewerInput } from '../../contract/index.ts';
import type { PhoneAddress } from '../lib/devices-api.ts';
import { openPhoneStream, type PhoneStream, type StreamState } from '../lib/phone-stream.ts';

export interface PhoneScreenStream {
  readonly state: StreamState;
  /** The newest picture as an object URL the `<img>` shows, with its own pixel size; `undefined` before the first. */
  readonly picture: { readonly url: string; readonly width: number; readonly height: number } | undefined;
  readonly send: (input: ViewerInput) => void;
  /** Ask again after the stream ended; a person's press, so the shell may ask for the passkey. */
  readonly retry: () => void;
}

/** One phone's live screen. The previous picture's URL is released as soon as the next one replaces it. */
export function usePhoneStream(client: PluginClient, phone: PhoneAddress): PhoneScreenStream {
  const [state, setState] = useState<StreamState>({ state: 'connecting' });
  const [picture, setPicture] = useState<PhoneScreenStream['picture']>();
  const [attempt, setAttempt] = useState(0);
  const stream = useRef<PhoneStream | undefined>(undefined);
  const { worker, id } = phone;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is the retry trigger
  useEffect(() => {
    let current: string | undefined;
    const release = (): void => {
      if (current !== undefined) URL.revokeObjectURL(current);
      current = undefined;
    };
    const opened = openPhoneStream(
      client,
      { worker, id },
      {
        onPicture: next => {
          release();
          current = URL.createObjectURL(new Blob([next.jpeg as BlobPart], { type: 'image/jpeg' }));
          setPicture({ url: current, width: next.width, height: next.height });
        },
        onState: setState,
      },
      attempt > 0,
    );
    stream.current = opened;
    return () => {
      opened.close();
      stream.current = undefined;
      release();
    };
  }, [client, worker, id, attempt]);

  const send = useCallback((input: ViewerInput) => stream.current?.send(input), []);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  return { state, picture, send, retry };
}
