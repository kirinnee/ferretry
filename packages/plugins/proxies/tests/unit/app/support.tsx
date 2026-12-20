import { interact, must } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';

interface Call {
  readonly route: string;
  readonly body?: unknown;
  readonly query?: unknown;
  readonly params?: { readonly name: string };
}
type Init = { body?: unknown; query?: unknown; params?: { name: string } };
type Reply = (route: string, init: Init | undefined) => unknown;

/** A shell client with no daemon behind it: every call is recorded and answered from a script; an `Error` reply is thrown. */
export function recordingClient(reply: Reply) {
  const calls: Call[] = [];
  const client = {
    call: async (route: string, init?: Init) => {
      calls.push({
        route,
        ...(init?.body === undefined ? {} : { body: init.body }),
        ...(init?.query === undefined ? {} : { query: init.query }),
        ...(init?.params === undefined ? {} : { params: init.params }),
      });
      const answer = await reply(route, init);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  } as unknown as Pick<PluginClient, 'call'>;
  return { calls, client };
}

export const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
export const click = async (element: Element | null, what: string): Promise<void> => {
  const target = must(element as HTMLElement | null, what);
  await interact(() => target.click());
  await settle();
};
export const typeInto = async (element: Element | null, value: string): Promise<void> => {
  const field = must(element as HTMLInputElement | null, 'the field');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
