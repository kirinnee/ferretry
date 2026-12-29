import { DaemonCallError, type SocketListeners } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { PhoneView } from '../../contract/index.ts';

export const phoneView = (id: string, extra: Partial<PhoneView> = {}): PhoneView => ({
  id,
  kind: 'android',
  name: `Pixel ${id}`,
  width: 360,
  height: 720,
  worker: 'w1',
  workerName: 'Android VM 1',
  open: false,
  holder: 'free',
  heldByYou: false,
  ...extra,
});

export const refusal = (status: number, message = 'refused'): DaemonCallError =>
  new DaemonCallError(status, `http_${status}`, message);

/** A shell client with no daemon behind it: calls are recorded and answered from a script, and the stream is a handle the test drives. */
export function phoneClient(
  reply: (route: string, init: { params?: Readonly<Record<string, string>>; body?: unknown } | undefined) => unknown,
) {
  const calls: { route: string; params?: Readonly<Record<string, string>>; body?: unknown }[] = [];
  /** For each call, whether it said that nobody asked for it (no passkey is asked for then). */
  const quiets: (boolean | undefined)[] = [];
  const sent: (string | Uint8Array)[] = [];
  const opened: { key: string; params: Readonly<Record<string, string>>; confirm: boolean }[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  let listeners: SocketListeners | undefined;
  const client: PluginClient = {
    call: (async (
      route: string,
      init?: { params?: Readonly<Record<string, string>>; body?: unknown; quiet?: boolean },
    ) => {
      quiets.push(init?.quiet);
      calls.push({
        route,
        ...(init?.params === undefined ? {} : { params: init.params }),
        ...(init?.body === undefined ? {} : { body: init.body }),
      });
      const answer = await reply(route, init);
      if (answer instanceof Error) throw answer;
      return answer;
    }) as PluginClient['call'],
    subscribe: () => () => undefined,
    socket: (key, params, given) => {
      opened.push({ key, params, confirm: given.confirm === true });
      listeners = given as SocketListeners;
      return {
        send: frame => sent.push(frame),
        close: (code, reason) =>
          closes.push({ ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) }),
      };
    },
  };
  return {
    client,
    calls,
    quiets,
    sent,
    opened,
    closes,
    daemon: {
      open: () => listeners?.onOpen?.(),
      frame: (frame: string | Uint8Array) => listeners?.onFrame(frame),
      close: (reason: string, code?: number, refused?: { status: number; body: unknown }) =>
        listeners?.onClose(reason, code, refused),
    },
  };
}
