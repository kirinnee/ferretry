/** THE `plugin-ask` REQUEST CARD: what a ferret asks to have turned on or off, the yes with its passkey, the no, and the restart after. */
import { describe, expect, it } from 'bun:test';
import { type RequestKind, useRequestKinds } from '@ferretry/app';
import { interact, mount, must, unseenFoot } from '@ferretry/app/testing';
import { RESTART_AND_FERRETS } from '@ferretry/std';
import { NOT_CONFIRMED } from '../../../../app/config-files/held-change-request.tsx';
import {
  PluginAskCard,
  PluginAskSource,
  pluginAskKind,
  pluginAskTitle,
} from '../../../../app/plugins/plugin-ask-request.tsx';
import type { KernelClient } from '../../../../app/lib/client.ts';
import { type PluginAskView, PluginAsksChanged } from '../../../../contract/index.ts';
import { recordingClient, Refusal } from '../../../support/app-client.ts';

const ASK: PluginAskView = {
  id: 'ask-1',
  etag: 'etag-1',
  phase: 'open',
  to: 'on',
  plugins: [
    { id: 'mcp', title: 'MCP', brings: 'Ferrets can then use the MCP servers you set up.' },
    { id: 'skills', title: 'Skills', with: 'MCP' },
  ],
  why: 'I want <b>lanes</b> [press](x)',
  ferret: 'ferret-1',
  ferretName: 'wren',
  raisedAt: '2026-12-29T18:00:00.000Z',
  ask: 'A7',
};
const ANSWER = 'POST /v1/plugins/asks/answer';
const wantsPasskey = () =>
  new Refusal(403, 'grant_step_up_required', 'step up', { code: 'grant_step_up_required', demand: {} });

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
const press = async (root: HTMLElement, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLButtonElement>(selector), selector).click());
  await settle();
};

async function drawn(
  reply: (route: string) => unknown,
  ask: PluginAskView = ASK,
  askPasskey?: (act: string) => Promise<boolean>,
) {
  const recorded = recordingClient(route => reply(route));
  const done: string[] = [];
  const view = await mount(
    <PluginAskCard
      client={recorded.client}
      ask={ask}
      {...(askPasskey === undefined ? {} : { askPasskey })}
      onDone={() => void done.push('done')}
      onRefresh={() => void done.push('refresh')}
    />,
  );
  return { ...recorded, done, view, text: () => view.container.textContent ?? '' };
}
const throwing = (error: unknown) => (): unknown => {
  throw error;
};

describe('the card of a plugin a ferret asks for', () => {
  it('says every plugin that changes and what it brings before the ferret’s reason, which stays plain text', async () => {
    const w = await drawn(() => ({}));
    const text = w.text();
    expect(text).toContain('Asked by wren');
    expect(text).toContain('MCP: off now, on after your yes');
    expect(text).toContain('MCP servers ferrets can use.');
    expect(text).toContain('Ferrets can then use the MCP servers you set up.');
    expect(text).toContain('MCP needs it.');
    expect(text.indexOf('wren says why:')).toBeGreaterThan(text.indexOf('MCP needs it.'));
    expect(text).toContain('I want <b>lanes</b> [press](x)');
    expect(w.view.container.querySelector('[data-plugin-ask-why] a, [data-plugin-ask-why] b')).toBeNull();
    expect(w.calls).toEqual([]);
    await w.view.unmount();
  });

  it('names the restart and the question for one, for two, and for off', () => {
    expect(pluginAskTitle(ASK)).toBe('Turn on MCP?');
    expect(pluginAskTitle({ ...ASK, phase: 'restart' })).toBe('Restart to start MCP?');
    const two = { ...ASK, to: 'off' as const, plugins: ASK.plugins.map(({ id, title }) => ({ id, title })) };
    expect(pluginAskTitle(two)).toBe('Turn off MCP and Skills?');
    expect(pluginAskTitle({ ...two, phase: 'restart' })).toBe('Restart to stop MCP and Skills?');
  });

  it('is not allowed unseen: at the foot of the window only No stands until the end was in sight', async () => {
    const recorded = recordingClient(() => ({ asks: [ASK] }));
    const [listed] = await pluginAskKind(recorded.client).list();
    expect(await unseenFoot(must(listed, 'a card'))).toEqual({ look: true, atOnce: ['No'], other: [] });
  });

  it('yes: tried first, then the passkey once, then the very same yes', async () => {
    let tries = 0;
    const prompts: string[] = [];
    const w = await drawn(
      () => {
        tries += 1;
        if (tries === 1) throw wantsPasskey();
        return { outcome: 'allowed', restartNeeded: true };
      },
      ASK,
      async act => {
        prompts.push(act);
        return true;
      },
    );
    await press(w.view.container, '[data-plugin-ask-yes]');
    expect(prompts).toEqual(['turn on MCP and Skills']);
    expect(w.calls.map(call => [call.route, call.init?.body])).toEqual([
      [ANSWER, { id: 'ask-1', etag: 'etag-1', answer: 'yes' }],
      [ANSWER, { id: 'ask-1', etag: 'etag-1', answer: 'yes' }],
    ]);
    // It is not over: the machine's list says what comes next (the restart).
    expect(w.done).toEqual(['refresh']);
    await w.view.unmount();
  });

  it('no passkey, or a refusal: said on the card, and nothing counts as decided', async () => {
    const none = await drawn(throwing(wantsPasskey()), ASK, async () => false);
    await press(none.view.container, '[data-plugin-ask-yes]');
    expect(none.text()).toContain(NOT_CONFIRMED);
    expect(none.done).toEqual(['refresh']);
    expect(none.calls).toHaveLength(1);
    await none.view.unmount();
    const twice = await drawn(throwing(wantsPasskey()), ASK, async () => true);
    await press(twice.view.container, '[data-plugin-ask-yes]');
    expect(twice.text()).toContain(NOT_CONFIRMED);
    await twice.view.unmount();
    const moved = await drawn(
      throwing(new Refusal(409, 'config_conflict', 'The plugins changed since you opened this.')),
    );
    await press(moved.view.container, '[data-plugin-ask-yes]');
    expect(moved.text()).toContain('The plugins changed since you opened this.');
    await moved.view.unmount();
  });

  it('no: one press, no passkey', async () => {
    const w = await drawn(() => ({ outcome: 'refused', restartNeeded: false }));
    await press(w.view.container, '[data-plugin-ask-no]');
    expect(w.calls.map(call => call.init?.body)).toEqual([{ id: 'ask-1', etag: 'etag-1', answer: 'no' }]);
    expect(w.text()).toContain('Refused. Everything stays as it is.');
    expect(w.done).toEqual(['done']);
    await w.view.unmount();
    const failed = await drawn(throwing(new Refusal(409, 'gone', 'This was decided already.')));
    await press(failed.view.container, '[data-plugin-ask-no]');
    expect(failed.text()).toContain('This was decided already.');
    await failed.view.unmount();
  });

  it('allowed: the same card offers the restart, says what it does to the ferrets, and nothing restarts by itself', async () => {
    const restart: PluginAskView = { ...ASK, phase: 'restart' };
    const w = await drawn(() => ({}), restart);
    expect(w.text()).toContain(RESTART_AND_FERRETS);
    expect(w.calls).toEqual([]);
    await press(w.view.container, '[data-plugin-ask-restart]');
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/daemon/restart']);
    expect(w.text()).toContain('Restarting.');
    await w.view.unmount();
    const refused = await drawn(throwing(new Refusal(404, 'not_found', 'no route')), restart);
    await press(refused.view.container, '[data-plugin-ask-restart]');
    expect(refused.text()).toContain('fy daemon restart');
    await refused.view.unmount();
    const later = await drawn(() => ({ outcome: 'later', restartNeeded: true }), restart);
    await press(later.view.container, '[data-plugin-ask-later]');
    expect(later.calls.map(call => call.init?.body)).toEqual([{ id: 'ask-1', etag: 'etag-1', answer: 'later' }]);
    expect(later.text()).toContain('with the next restart');
    await later.view.unmount();
  });

  it('one that left by itself says why, with nothing to press', async () => {
    const w = await drawn(() => ({}), { ...ASK, phase: 'gone', says: 'The ferret that asked has ended.' });
    expect(w.text()).toBe('The ferret that asked has ended.');
    expect(w.view.container.querySelector('button')).toBeNull();
    await w.view.unmount();
    const plain = await drawn(() => ({}), { ...ASK, phase: 'gone' });
    expect(plain.text()).toBe('This was decided already.');
    await plain.view.unmount();
  });
});

describe('the kind', () => {
  it('lists each ask as a card that may be drawn anywhere, with its item only while it is open', async () => {
    const asks = [ASK, { ...ASK, id: 'ask-2', phase: 'restart' }, { ...ASK, id: 'ask-3', phase: 'gone' }];
    const cards = await pluginAskKind(recordingClient(() => ({ asks })).client).list();
    expect(cards.map(card => [card.key, card.ask, card.pending, card.anywhere, card.from])).toEqual([
      ['plugin-ask:ask-1', 'A7', true, true, 'ferret-1'],
      ['plugin-ask:ask-2', undefined, true, true, 'ferret-1'],
      ['plugin-ask:ask-3', undefined, false, true, 'ferret-1'],
    ]);
  });

  it('a machine without the route has none; any other failure is one', async () => {
    const old = recordingClient(throwing(new Refusal(404, 'not_found', 'no route')));
    expect(await pluginAskKind(old.client).list()).toEqual([]);
    const down = recordingClient(throwing(new Refusal(500, 'oops', 'down')));
    await expect(pluginAskKind(down.client).list()).rejects.toThrow('down');
  });

  it('reads again when the machine says that the asks moved, and registers once per machine', async () => {
    const heard: unknown[] = [];
    const client = {
      ...recordingClient(() => ({ asks: [] })).client,
      subscribe: (event: unknown) => {
        heard.push(event);
        return () => undefined;
      },
    } as unknown as KernelClient;
    pluginAskKind(client).subscribe?.(() => undefined);
    expect(heard).toEqual([PluginAsksChanged]);
    pluginAskKind(recordingClient(() => ({})).client).subscribe?.(() => undefined)();
    const kinds: (readonly RequestKind[])[] = [];
    const Probe = () => {
      kinds.push(useRequestKinds('m-asks'));
      return null;
    };
    const view = await mount(
      <>
        <PluginAskSource daemon="m-asks" client={client as never} />
        <Probe />
      </>,
    );
    await settle();
    expect(kinds.at(-1)).toHaveLength(1);
    await view.unmount();
  });
});
