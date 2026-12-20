import type { PluginClient } from '@ferretry/kernel/manifest';
import type { ViewerInput } from '../../contract/index.ts';
import type { PhoneAddress } from './devices-api.ts';
import { type PhonePicture, PictureReader } from './picture-reader.ts';
import { refusalSentence } from './phone-model.ts';

const STREAM = 'GET /v1/devices/:worker/:phone/stream';

export type StreamState =
  | { readonly state: 'connecting' }
  | { readonly state: 'live' }
  /** `refused`: the grant or the unlock is missing and asking again cannot change that; the sentence says so. */
  | { readonly state: 'ended'; readonly sentence: string; readonly refused: boolean };

export interface PhoneStream {
  /** A person's touch, key or text. Dropped while the stream is not open (a frame sent before it opens is lost anyway). */
  send(input: ViewerInput): void;
  close(): void;
}

/**
 * One screen's stream of one phone: whole pictures up to `onPicture` (newest wins on the daemon, so every picture handed
 * here is the one to paint), the stream's state to `onState`. It opens once and never retries by itself: a drop says so and
 * the person presses Try again (a refused one must never be asked the same question in a loop).
 */
export function openPhoneStream(
  client: PluginClient,
  phone: PhoneAddress,
  handlers: { readonly onPicture: (picture: PhonePicture) => void; readonly onState: (state: StreamState) => void },
  confirm = false,
): PhoneStream {
  const reader = new PictureReader();
  let socket: ReturnType<NonNullable<PluginClient['socket']>> | undefined;
  let open = false;
  let over = false;
  const end = (sentence: string, refused: boolean): void => {
    if (over) return;
    over = true;
    open = false;
    handlers.onState({ state: 'ended', sentence, refused });
  };
  handlers.onState({ state: 'connecting' });
  if (client.socket === undefined) {
    end('This app cannot open a phone screen here.', false);
    return { send: () => undefined, close: () => undefined };
  }
  try {
    socket = client.socket(
      STREAM,
      { worker: phone.worker, phone: phone.id },
      {
        ...(confirm ? { confirm: true as const } : {}),
        onOpen: () => {
          open = true;
          handlers.onState({ state: 'live' });
        },
        onFrame: frame => {
          if (typeof frame === 'string') return;
          const picture = reader.push(frame);
          if (picture !== undefined) handlers.onPicture(picture);
        },
        onClose: (reason, code, refusal) => {
          const status = refusal?.status ?? (code === 1008 ? 403 : 0);
          // The daemon's own sentence for a refusal that says why (the phone is not open, the worker left); the plain
          // grant sentence only when the refusal is the grant or the unlock.
          const refused = status === 401 || status === 403;
          end(refused ? refusalSentence({ status }) : reason === '' ? 'The phone screen ended.' : reason, refused);
        },
      },
    );
  } catch (error) {
    end(refusalSentence(error), false);
  }
  return {
    send: input => {
      if (open) socket?.send(JSON.stringify(input));
    },
    close: () => {
      over = true;
      open = false;
      socket?.close(1000, 'closed');
    },
  };
}
