/**
 * THE CARD OF A LIST OF HELD CHANGES (one approval): every sentence open, one passkey touch for exactly the ticked files, a
 * file that moved or joined is marked and not ticked, one refusal never stops the others.
 */
import { describe, expect, it } from 'bun:test';
import { footButtons, interact, mount, must } from '@ferretry/app/testing';
import type { ConfigPending } from '../../../app/config-files/api.ts';
import {
  type AskSetPasskey,
  HeldSetCard,
  heldSetCard,
  type Mark,
  SET_EDITED_WORDS,
  SET_JOINED_WORDS,
  SET_NOT_CONFIRMED,
} from '../../../app/config-files/held-set-request.tsx';
import { recordingClient, Refusal } from '../../support/app-client.ts';

const file = (path: string, changes: string[], etag = `${path}-e1`): ConfigPending => ({
  path,
  etag,
  changes,
  madeByLine: 'Made by the ferret :wren (named by its session credential).',
});
const FILES = [
  file('logins/a.yaml', ['a new login may spend up to 50 a day']),
  file('runtimes/a.yaml', ['a runtime may run tools without asking']),
  file('models/a.yaml', ['a model costing up to 15 per million tokens']),
];

/** The paths named in the body of the n-th call the card made. */
const sentPaths = (calls: readonly { readonly init?: { readonly body?: unknown } }[], n: number): string[] =>
  ((calls[n]?.init?.body as { items: { path: string }[] } | undefined)?.items ?? []).map(item => item.path);

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
const press = async (root: HTMLElement, selector: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLButtonElement>(selector), selector).click());
  await settle();
};
const demand = (subject: string) =>
  new Refusal(403, 'grant_step_up_required', 'step up', { code: 'grant_step_up_required', demand: { subject } });
const everyone = (files: readonly ConfigPending[]) => ({
  results: files.map(each => ({ path: each.path, outcome: 'confirmed' })),
});

function card(
  reply: (route: string, body: unknown) => unknown,
  extra: {
    readonly files?: readonly ConfigPending[];
    readonly markOf?: (file: ConfigPending) => Mark;
    readonly askSetPasskey?: AskSetPasskey;
  } = {},
) {
  const recorded = recordingClient((route, init) => reply(route, init?.body));
  const done: string[] = [];
  const taken: string[] = [];
  const element = (
    <HeldSetCard
      client={recorded.client}
      files={extra.files ?? FILES}
      markOf={extra.markOf ?? (() => undefined)}
      {...(extra.askSetPasskey === undefined ? {} : { askSetPasskey: extra.askSetPasskey })}
      onLooked={each => void done.push(`looked ${each.path}`)}
      onDone={() => void done.push('done')}
      onTaken={() => void taken.push('taken')}
      onRefresh={() => void done.push('refresh')}
    />
  );
  return { ...recorded, done, taken, element };
}

describe('the card of a list of held changes', () => {
  it('names the asking ferret by its session id but is never drawn whole outside the window (it has tick boxes)', async () => {
    const client = recordingClient(() => ({})).client;
    const base = {
      client,
      set: 'f-wren',
      files: FILES,
      raisedAt: '2026-12-29T00:00:00.000Z',
      markOf: () => undefined,
      warnings: [],
    };
    const named = heldSetCard({ ...base, from: 'f-wren' });
    expect(named.from).toBe('f-wren');
    expect(named.anywhere).toBeUndefined();
    expect(heldSetCard(base).from).toBeUndefined();
    // Nothing waits for the end of the list: the yes and the refusal both stand at the foot of the window from the start.
    const alone = heldSetCard({ ...base, files: FILES.map(each => ({ ...each, alone: true })) });
    expect(await footButtons(alone)).toEqual(['Approve 3 changes', 'Refuse 3']);
    expect(await footButtons(named)).toEqual(['Approve 3 changes', 'Refuse 3']);
  });

  it('puts every file on top under Can cost money or give a right today (no sentence is known harmless yet) and hides nothing', async () => {
    const quiet = file('models/quiet.yaml', ['a new model may be listed']);
    const money = file('limits.yaml', ['the daily spend cap was raised from 50 to 200']);
    const unknown = file('proxy.yaml', ['the proxy goes out directly']);
    const w = card(() => ({}), { files: [quiet, money, unknown] });
    const view = await mount(w.element);
    const groups = [...view.container.querySelectorAll('[data-held-set-group]')];
    expect(groups.map(group => group.getAttribute('data-held-set-group'))).toEqual(['top']);
    expect(groups[0]?.textContent).toContain('Can cost money or give a right');
    for (const each of [quiet, money, unknown]) expect(groups[0]?.textContent).toContain(each.path);
    expect(view.container.querySelectorAll('[data-held-set-file]')).toHaveLength(3);
    expect(view.container.querySelectorAll('input[type="checkbox"]')).toHaveLength(3);
    expect(view.container.querySelector('input[type="checkbox"]')?.className).toContain('accent-accent');
    await view.unmount();
  });

  it('draws every sentence of every file open, with the maker, and sends nothing by itself', async () => {
    const w = card(() => ({}));
    const view = await mount(w.element);
    const text = view.container.textContent ?? '';
    for (const each of FILES) {
      expect(text).toContain(each.path);
      for (const change of each.changes) expect(text).toContain(change.charAt(0).toUpperCase() + change.slice(1));
    }
    expect(text).toContain('wren wants to change 3 things. Nothing changes until you say yes.');
    expect(text).toContain('One touch approves what is ticked. The rest keeps waiting.');
    expect(text).not.toContain('session credential');
    expect(text).not.toContain('loosen what this machine allows');
    expect(text).toContain('Approve 3 changes');
    expect(view.container.querySelectorAll('details')).toHaveLength(0);
    expect(w.calls).toEqual([]);
    await view.unmount();
  });

  it('asks the passkey for the subject the daemon named, then sends the SAME list again, once touched', async () => {
    const subjects: string[] = [];
    let first = true;
    const w = card(
      route => {
        if (route !== 'POST /v1/config/confirm-set') return {};
        if (first) {
          first = false;
          return demand('confirm-set:v1:abc');
        }
        return everyone(FILES);
      },
      {
        askSetPasskey: async subject => {
          subjects.push(subject);
          return true;
        },
      },
    );
    const view = await mount(w.element);
    await press(view.container, '[data-held-set-allow]');
    expect(subjects).toEqual(['confirm-set:v1:abc']);
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/config/confirm-set', 'POST /v1/config/confirm-set']);
    expect(w.calls[0]?.init?.body).toEqual(w.calls[1]?.init?.body);
    expect(sentPaths(w.calls, 0)).toHaveLength(3);
    expect(w.done).toContain('done');
    expect(view.container.querySelector('[data-held-set-decided="allow"]')).not.toBeNull();
    await view.unmount();
  });

  it('a passkey that is not confirmed leaves every file waiting and says so', async () => {
    const w = card(route => (route === 'POST /v1/config/confirm-set' ? demand('confirm-set:v1:abc') : {}), {
      askSetPasskey: async () => false,
    });
    const view = await mount(w.element);
    await press(view.container, '[data-held-set-allow]');
    expect(view.container.querySelector('[data-held-set-failed]')?.textContent).toBe(SET_NOT_CONFIRMED);
    expect(w.calls).toHaveLength(1);
    await view.unmount();
  });

  it('a file that moved or joined is marked and is NOT in the list until the owner has looked at it again', async () => {
    const marks: Record<string, Mark> = { 'runtimes/a.yaml': 'edited', 'models/a.yaml': 'joined' };
    const w = card(() => everyone(FILES), { markOf: each => marks[each.path] });
    const view = await mount(w.element);
    const text = view.container.textContent ?? '';
    expect(text).toContain(SET_EDITED_WORDS);
    expect(text).toContain(SET_JOINED_WORDS);
    expect(text).toContain('Approve 1 change');
    await press(view.container, '[data-held-set-allow]');
    expect(sentPaths(w.calls, 0)).toEqual(['logins/a.yaml']);
    await view.unmount();
    // After looking at the moved file again it may be ticked.
    const again = card(() => everyone(FILES), { markOf: each => marks[each.path] });
    const second = await mount(again.element);
    await press(second.container, '[data-held-set-looked="runtimes/a.yaml"]');
    expect(second.container.textContent).toContain('Approve 2 changes');
    expect(again.done).toContain('looked runtimes/a.yaml');
    await second.unmount();
  });

  it('a file that cannot be allowed here has no tick and is never sent', async () => {
    const cannot = file('browsers.yaml', ['a program the app cannot show whole: you cannot allow it here']);
    const hidden = card(() => everyone([FILES[0] as ConfigPending]), { files: [FILES[0] as ConfigPending, cannot] });
    const view = await mount(hidden.element);
    await press(view.container, '[data-held-set-allow]');
    expect(sentPaths(hidden.calls, 0).includes('browsers.yaml')).toBe(false);
    await view.unmount();
  });

  it('one refusal never stops the others: the answer says per file what is left', async () => {
    const w = card(() => ({
      results: [
        { path: 'logins/a.yaml', outcome: 'confirmed' },
        { path: 'runtimes/a.yaml', outcome: 'changed' },
        { path: 'models/a.yaml', outcome: 'confirmed' },
      ],
    }));
    const view = await mount(w.element);
    await press(view.container, '[data-held-set-allow]');
    const left = view.container.querySelector('[data-held-set-left]')?.textContent ?? '';
    expect(left).toContain('runtimes/a.yaml changed since this page was drawn');
    expect(left).not.toContain('logins/a.yaml');
    expect(w.done).toContain('refresh');
    await view.unmount();
  });

  it('says the machine took his press once it decided something: all of it, or a part of it with some left; never when nothing was decided or it was refused', async () => {
    const all = card(() => everyone(FILES));
    const first = await mount(all.element);
    await press(first.container, '[data-held-set-allow]');
    expect(all.taken).toEqual(['taken']);
    await first.unmount();
    const part = card(() => ({
      results: [
        { path: 'logins/a.yaml', outcome: 'confirmed' },
        { path: 'runtimes/a.yaml', outcome: 'changed' },
        { path: 'models/a.yaml', outcome: 'confirmed' },
      ],
    }));
    const second = await mount(part.element);
    await press(second.container, '[data-held-set-allow]');
    expect(second.container.querySelector('[data-held-set-left]')).not.toBeNull();
    expect(part.taken).toEqual(['taken']);
    await second.unmount();
    const none = card(() => ({ results: FILES.map(each => ({ path: each.path, outcome: 'changed' })) }));
    const third = await mount(none.element);
    await press(third.container, '[data-held-set-allow]');
    expect(none.taken).toEqual([]);
    await third.unmount();
    const refused = card(() => demand('confirm-set:v1:abc'), { askSetPasskey: async () => false });
    const fourth = await mount(refused.element);
    await press(fourth.container, '[data-held-set-allow]');
    expect(refused.taken).toEqual([]);
    await fourth.unmount();
  });

  it('a Refuse that is answered with a step-up never asks a passkey and never sends an approve', async () => {
    const asked: string[] = [];
    const w = card(() => demand('confirm-set:v1:abc'), {
      askSetPasskey: async subject => {
        asked.push(subject);
        return true;
      },
    });
    const view = await mount(w.element);
    await press(view.container, '[data-held-set-refuse]');
    expect(asked).toEqual([]);
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/config/discard-set']);
    expect(view.container.querySelector('[data-held-set-failed]')?.textContent).toBe(SET_NOT_CONFIRMED);
    await view.unmount();
  });

  it('Refuse sends the list to discard-set and asks for no passkey', async () => {
    const asked: string[] = [];
    const w = card(() => ({ results: FILES.map(each => ({ path: each.path, outcome: 'discarded' })) }), {
      askSetPasskey: async subject => {
        asked.push(subject);
        return true;
      },
    });
    const view = await mount(w.element);
    await press(view.container, '[data-held-set-refuse]');
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/config/discard-set']);
    expect(asked).toEqual([]);
    await view.unmount();
  });
});
