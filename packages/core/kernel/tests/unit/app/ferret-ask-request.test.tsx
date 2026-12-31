/** THE `ferret-ask` REQUEST CARD: what a ferret asks to have turned on or off, or changed in the settings, the yes with its passkey, the no, and the restart after. */
import { describe, expect, it } from 'bun:test';
import { useState } from 'react';
import { type RequestKind, useRequestKinds } from '@ferretry/app';
import { footButtons, interact, mount, must } from '@ferretry/app/testing';
import { RESTART_AND_FERRETS } from '@ferretry/std';
import { NOT_CONFIRMED } from '../../../app/config-files/held-change-request.tsx';
import {
  FerretAskCard,
  FerretAskSource,
  ferretAskKind,
  ferretAskTitle,
} from '../../../app/config-files/ferret-ask-request.tsx';
import type { KernelClient } from '../../../app/lib/client.ts';
import { type FerretAskView, FerretAsksChanged } from '../../../contract/index.ts';
import { recordingClient, Refusal } from '../../support/app-client.ts';

const ASK: FerretAskView = {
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
const ANSWER = 'POST /v1/config/asks/answer';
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
  ask: FerretAskView = ASK,
  askPasskey?: (act: string, subject?: string) => Promise<boolean>,
) {
  const recorded = recordingClient(route => reply(route));
  const done: string[] = [];
  const taken: string[] = [];
  const view = await mount(
    <FerretAskCard
      client={recorded.client}
      ask={ask}
      {...(askPasskey === undefined ? {} : { askPasskey })}
      onDone={() => void done.push('done')}
      onTaken={() => void taken.push('taken')}
      onRefresh={() => void done.push('refresh')}
    />,
  );
  return { ...recorded, done, taken, view, text: () => view.container.textContent ?? '' };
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
    expect(w.view.container.querySelector('[data-ferret-ask-why] a, [data-ferret-ask-why] b')).toBeNull();
    expect(w.calls).toEqual([]);
    await w.view.unmount();
  });

  it('names the restart and the question for one, for two, and for off', () => {
    expect(ferretAskTitle(ASK)).toBe('Turn on MCP?');
    expect(ferretAskTitle({ ...ASK, phase: 'restart' })).toBe('Restart to start MCP?');
    const two = { ...ASK, to: 'off' as const, plugins: ASK.plugins?.map(({ id, title }) => ({ id, title })) };
    expect(ferretAskTitle(two)).toBe('Turn off MCP and Skills?');
    expect(ferretAskTitle({ ...two, phase: 'restart' })).toBe('Restart to stop MCP and Skills?');
  });

  it('draws both answers at the foot of the window from the start: nothing waits for the end of the card', async () => {
    const recorded = recordingClient(() => ({ asks: [ASK] }));
    const [listed] = await ferretAskKind(recorded.client).list();
    const buttons = await footButtons(must(listed, 'a card'));
    expect(buttons).toHaveLength(2);
    expect(buttons.at(-1)).toBe('No');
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
    await press(w.view.container, '[data-ferret-ask-yes]');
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
    await press(none.view.container, '[data-ferret-ask-yes]');
    expect(none.text()).toContain(NOT_CONFIRMED);
    expect(none.done).toEqual(['refresh']);
    expect(none.calls).toHaveLength(1);
    await none.view.unmount();
    const twice = await drawn(throwing(wantsPasskey()), ASK, async () => true);
    await press(twice.view.container, '[data-ferret-ask-yes]');
    expect(twice.text()).toContain(NOT_CONFIRMED);
    await twice.view.unmount();
    const moved = await drawn(
      throwing(new Refusal(409, 'config_conflict', 'The plugins changed since you opened this.')),
    );
    await press(moved.view.container, '[data-ferret-ask-yes]');
    expect(moved.text()).toContain('The plugins changed since you opened this.');
    await moved.view.unmount();
  });

  it('no: one press, no passkey', async () => {
    const w = await drawn(() => ({ outcome: 'refused', restartNeeded: false }));
    await press(w.view.container, '[data-ferret-ask-no]');
    expect(w.calls.map(call => call.init?.body)).toEqual([{ id: 'ask-1', etag: 'etag-1', answer: 'no' }]);
    expect(w.text()).toContain('Refused. Everything stays as it is.');
    expect(w.done).toEqual(['done']);
    await w.view.unmount();
    const failed = await drawn(throwing(new Refusal(409, 'gone', 'This was decided already.')));
    await press(failed.view.container, '[data-ferret-ask-no]');
    expect(failed.text()).toContain('This was decided already.');
    await failed.view.unmount();
  });

  it('allowed: the same card offers the restart, says what it does to the ferrets, and nothing restarts by itself', async () => {
    const restart: FerretAskView = { ...ASK, phase: 'restart' };
    const w = await drawn(() => ({}), restart);
    // One short line in sight; which ferrets, on which computer, is one press away.
    const which = w.view.container.querySelector('details[data-ferret-ask-which]');
    expect(which?.previousElementSibling?.textContent).toBe(
      'A restart takes a moment. Some ferrets can lose the turn they are in.',
    );
    expect([(which as HTMLDetailsElement).open, which?.querySelector('p')?.textContent]).toEqual([
      false,
      RESTART_AND_FERRETS,
    ]);
    expect(w.calls).toEqual([]);
    await press(w.view.container, '[data-ferret-ask-restart]');
    expect(w.calls.map(call => call.route)).toEqual(['POST /v1/daemon/restart']);
    expect(w.text()).toContain('Restarting.');
    await w.view.unmount();
    const refused = await drawn(throwing(new Refusal(404, 'not_found', 'no route')), restart);
    await press(refused.view.container, '[data-ferret-ask-restart]');
    expect(refused.text()).toContain('fy daemon restart');
    await refused.view.unmount();
    const later = await drawn(() => ({ outcome: 'later', restartNeeded: true }), restart);
    await press(later.view.container, '[data-ferret-ask-later]');
    expect(later.calls.map(call => call.init?.body)).toEqual([{ id: 'ask-1', etag: 'etag-1', answer: 'later' }]);
    expect(later.text()).toContain('with the next restart');
    await later.view.unmount();
  });

  it('says the machine took his press once it did: a yes, a no, and never for a refusal or a card that left by itself', async () => {
    const yes = await drawn(() => ({ outcome: 'allowed', restartNeeded: false }));
    await press(yes.view.container, '[data-ferret-ask-yes]');
    expect(yes.taken).toEqual(['taken']);
    await yes.view.unmount();
    const no = await drawn(() => ({ outcome: 'refused', restartNeeded: false }));
    await press(no.view.container, '[data-ferret-ask-no]');
    expect(no.taken).toEqual(['taken']);
    await no.view.unmount();
    const refused = await drawn(throwing(new Refusal(409, 'gone', 'This was decided already.')));
    await press(refused.view.container, '[data-ferret-ask-no]');
    expect(refused.taken).toEqual([]);
    await refused.view.unmount();
    const left = await drawn(() => ({}), { ...ASK, phase: 'gone', says: 'The ferret that asked has ended.' });
    expect(left.done).toEqual(['done']);
    expect(left.taken).toEqual([]);
    await left.view.unmount();
  });

  it('one that left by itself says why, with nothing to press', async () => {
    const w = await drawn(() => ({}), { ...ASK, phase: 'gone', says: 'The ferret that asked has ended.' });
    expect(w.text()).toBe('The ferret that asked has ended.');
    expect(w.view.container.querySelector('button')).toBeNull();
    // It counts as settled, so the window goes by itself and the next request can come.
    expect(w.done).toEqual(['done']);
    await w.view.unmount();
    const plain = await drawn(() => ({}), { ...ASK, phase: 'gone' });
    expect(plain.text()).toBe('This was decided already.');
    await plain.view.unmount();
  });
});

describe('the card of settings a ferret asks for', () => {
  const SETTINGS: FerretAskView = {
    id: 'ask-9',
    etag: 'etag-9',
    phase: 'open',
    names: ['Limits for ferrets'],
    files: [
      {
        path: 'limits.yaml',
        title: 'Limits for ferrets',
        isNew: false,
        loosens: ['all ferrets together may use 40G of memory'],
        lines: [
          { key: 'fleet › memoryMax', from: '20G', to: '40G' },
          { key: 'fleet › swapMax', from: '2G' },
          { key: 'ionice', to: '<b>true</b>' },
        ],
      },
    ],
    why: 'The big build needs more room',
    ferret: 'ferret-1',
    ferretName: 'wren',
    raisedAt: '2026-12-29T18:00:00.000Z',
    ask: 'A8',
  };

  it('frames a value that could read like a line of the request', async () => {
    const fake = '5G\nAfter your yes: 1G';
    const wide = `5G${' '.repeat(60)}After your yes: 1G`;
    const lines = [
      { key: 'a', from: '1G', to: fake },
      { key: 'b', from: '1G', to: wide },
    ];
    const w = await drawn(() => ({}), { ...SETTINGS, files: SETTINGS.files?.map(file => ({ ...file, lines })) });
    const values = [...w.view.container.querySelectorAll('[data-ferret-ask-value]')].map(value => [
      value.getAttribute('data-ferret-ask-value'),
      value.textContent,
    ]);
    expect(values).toEqual([
      ['', '1G'],
      ['framed', fake],
      ['', '1G'],
      ['framed', wide],
    ]);
    await w.view.unmount();
  });

  it('says what a person has to know of a file above its lines, and frames a long text that holds today', async () => {
    const note = 'Every ferret is told this text when it starts.';
    const today = 'Write plainly.\nThe answer comes first.';
    const lines = [{ key: 'prompt', fromHolds: today, to: 'Short.' }];
    const w = await drawn(() => ({}), { ...SETTINGS, files: SETTINGS.files?.map(file => ({ ...file, note, lines })) });
    const text = w.text();
    expect(text.indexOf(note)).toBeGreaterThan(-1);
    expect(text.indexOf(note)).toBeLessThan(text.indexOf('Now: not set, Ferretry uses'));
    expect(w.view.container.querySelector('[data-ferret-ask-value="framed"]')?.textContent).toBe(today);
    await w.view.unmount();
  });

  it('calls a setting by its plain name with its key small under it, and says what holds where the file says nothing', async () => {
    const lines = [
      { key: 'fleet › memoryMax', name: 'Memory for all ferrets together', fromHolds: '28 GB', to: '40G' },
      { key: 'fleet › swapMax', from: '10%', fromHolds: '3 GB', toHolds: '2 GB' },
    ];
    const w = await drawn(() => ({}), {
      ...SETTINGS,
      files: SETTINGS.files?.map(file => ({ ...file, lines })),
    });
    const [first, second] = [...w.view.container.querySelectorAll('[data-ferret-ask-line]')].map(line =>
      [...line.children].map(each => each.textContent),
    );
    expect(first).toEqual([
      'Memory for all ferrets togetherfleet › memoryMax',
      'Now: not set, Ferretry uses 28 GB',
      'After your yes: 40G',
    ]);
    expect(second).toEqual([
      'fleet › swapMax',
      'Now: 10%, that is 3 GB',
      'After your yes: not set any more, Ferretry uses 2 GB',
    ]);
    await w.view.unmount();
  });

  it('says each file, what it allows more of, and every line as it is and as it would be, before the ferret’s reason', async () => {
    const w = await drawn(() => ({}), SETTINGS);
    const text = w.text();
    expect(ferretAskTitle(SETTINGS)).toBe('Change Limits for ferrets?');
    for (const words of [
      'limits.yaml',
      'This allows more: all ferrets together may use 40G of memory',
      'Now: 20G',
      'After your yes: 40G',
      'After your yes: not set any more',
      'Now: not set',
      'After your yes: <b>true</b>',
      'It changes as soon as you allow it.',
    ])
      expect(text).toContain(words);
    expect(text).not.toContain('It takes hold after a restart');
    expect(text.indexOf('wren says why:')).toBeGreaterThan(text.indexOf('<b>true</b>'));
    expect(w.view.container.querySelector('b')).toBeNull();
    await w.view.unmount();
  });

  it('yes: the passkey is bound to what the machine named, and the card says that it is done', async () => {
    let tries = 0;
    const prompts: unknown[] = [];
    const w = await drawn(
      () => {
        tries += 1;
        if (tries === 1)
          throw new Refusal(403, 'grant_step_up_required', 'step up', {
            code: 'grant_step_up_required',
            demand: { subject: 'ferret-ask:v1:abc' },
          });
        return { outcome: 'allowed', restartNeeded: false };
      },
      SETTINGS,
      async (act, subject) => {
        prompts.push([act, subject]);
        return true;
      },
    );
    await press(w.view.container, '[data-ferret-ask-yes]');
    expect(prompts).toEqual([['change Limits for ferrets', 'ferret-ask:v1:abc']]);
    expect(w.calls.map(call => call.init?.body)).toEqual([
      { id: 'ask-9', etag: 'etag-9', answer: 'yes' },
      { id: 'ask-9', etag: 'etag-9', answer: 'yes' },
    ]);
    // The card goes on: the machine's list says what became of it (the Undo line, or why it is over).
    expect(w.done).toEqual(['refresh']);
    await w.view.unmount();
  });

  it('a new file says so; several are named while that is short, else counted; one that is over keeps its name', async () => {
    const [file] = SETTINGS.files ?? [];
    const two = {
      ...SETTINGS,
      names: ['Limits for ferrets', 'Voice settings'],
      files: [
        { ...must(file, 'a file'), isNew: true },
        { ...must(file, 'a file'), path: 'voice.yaml' },
      ],
    };
    expect(ferretAskTitle(two)).toBe('Change Limits for ferrets and Voice settings?');
    const w = await drawn(() => ({}), two);
    expect(w.text()).toContain('limits.yaml (new)');
    await w.view.unmount();
    const { files: _files, ...over } = SETTINGS;
    expect(ferretAskTitle({ ...over, phase: 'gone' })).toBe('Change Limits for ferrets?');
    const many = ['Claude Code setup of the garden', 'Codex setup of the garden', 'Voice settings'];
    expect(ferretAskTitle({ ...over, names: many })).toBe('Change 3 settings files?');
  });
});

const UNDONE = {
  id: 'ask-9',
  etag: 'etag-9',
  phase: 'gone' as const,
  names: ['Limits for ferrets'],
  why: '',
  ferret: 'ferret-1',
  ferretName: 'wren',
  raisedAt: '2026-12-29T18:00:00.000Z',
  says: 'Allowed.',
  undo: {
    etag: 'undo-1',
    kind: 'undo' as const,
    leftMs: 10_000,
    passkey: false,
    words: 'Puts Limits for ferrets back as they were.',
  },
};
const UNDO = 'POST /v1/config/asks/undo';

describe('after a yes: the seconds in which it can be taken back', () => {
  it('says it is changed, for how long, what a press does, and stays until the daemon says it is over', async () => {
    const w = await drawn(() => ({}), UNDONE);
    expect(w.text()).toContain('Changed. You can undo it for 10 s.');
    expect(w.text()).toContain('Puts Limits for ferrets back as they were.');
    expect(w.view.container.querySelector('[data-ferret-undo-keep]')).toBeNull();
    expect(w.done).toEqual([]);
    expect(ferretAskTitle(UNDONE)).toBe('Changed Limits for ferrets');
    await w.view.unmount();
  });

  it('Undo is pressed with the etag of its own line, and says what became of it', async () => {
    const w = await drawn(
      () => ({ outcome: 'undone', restartNeeded: false, says: 'Put back: Limits for ferrets as before.' }),
      UNDONE,
    );
    await press(w.view.container, '[data-ferret-undo-press]');
    expect(w.calls.map(call => [call.route, call.init?.body])).toEqual([
      [UNDO, { id: 'ask-9', etag: 'undo-1', answer: 'undo' }],
    ]);
    expect(w.text()).toBe('Put back: Limits for ferrets as before.');
    expect(w.done).toEqual(['done']);
    await w.view.unmount();
  });

  it('a look that goes back by itself says so and offers Keep', async () => {
    const back = { ...UNDONE, undo: { ...UNDONE.undo, kind: 'return' as const } };
    const w = await drawn(() => ({ outcome: 'kept', restartNeeded: false, says: 'Kept as it is.' }), back);
    expect(w.text()).toContain('How the app looks goes back by itself in 10 s unless you keep it.');
    await press(w.view.container, '[data-ferret-undo-keep]');
    expect(w.calls.map(call => call.init?.body)).toEqual([{ id: 'ask-9', etag: 'undo-1', answer: 'keep' }]);
    expect(w.text()).toBe('Kept as it is.');
    await w.view.unmount();
  });

  it('a way back that allows more says so on the button, and the passkey is asked once, bound to that press', async () => {
    let tries = 0;
    const prompts: unknown[] = [];
    const more = { ...UNDONE, undo: { ...UNDONE.undo, passkey: true } };
    const w = await drawn(
      () => {
        tries += 1;
        if (tries === 1)
          throw new Refusal(403, 'grant_step_up_required', 'step up', {
            code: 'grant_step_up_required',
            demand: { subject: 'ferret-undo:v1:abc' },
          });
        return { outcome: 'undone', restartNeeded: false, says: 'Put back.' };
      },
      more,
      async (act, subject) => {
        prompts.push([act, subject]);
        return true;
      },
    );
    expect(w.text()).toContain('Undo (asks for your passkey)');
    await press(w.view.container, '[data-ferret-undo-press]');
    expect(prompts).toEqual([['put it back', 'ferret-undo:v1:abc']]);
    expect(w.calls).toHaveLength(2);
    expect(w.text()).toBe('Put back.');
    await w.view.unmount();
  });

  it('a refusal is said in its words and the card is read again; the seconds out on this page ask the daemon what became of it', async () => {
    const w = await drawn(
      throwing(new Refusal(409, 'config_conflict', 'limits.yaml changed since, so nothing was put back.')),
      UNDONE,
    );
    await press(w.view.container, '[data-ferret-undo-press]');
    expect(w.text()).toContain('limits.yaml changed since, so nothing was put back.');
    // The reason, the note and the buttons stand in ONE held box, so a rolling strip holds them together and the reason lies over nothing.
    const foot = w.view.container.querySelector('[data-ferret-undo-foot]');
    expect(foot?.querySelector('[data-ferret-ask-failed]')).not.toBeNull();
    expect(foot?.querySelector('[data-ferret-undo-press]')).not.toBeNull();
    expect(w.done).toContain('refresh');
    await w.view.unmount();
    const out = await drawn(() => ({}), { ...UNDONE, undo: { ...UNDONE.undo, leftMs: 0 } });
    await settle();
    expect(out.done).toContain('refresh');
    await out.view.unmount();
  });

  it('with the restart of a plugin the line stands beside it; a card that is over with no Undo still leaves', async () => {
    const restart = { ...ASK, phase: 'restart' as const, undo: UNDONE.undo };
    const w = await drawn(() => ({}), restart);
    expect(w.text()).toContain('Changed. You can undo it for 10 s.');
    expect(w.view.container.querySelector('[data-ferret-ask-restart]')).not.toBeNull();
    await w.view.unmount();
    const { undo: _undo, ...plain } = UNDONE;
    const over = await drawn(() => ({}), plain);
    expect(over.done).toEqual(['done']);
    await over.view.unmount();
  });
});

describe('a press of Undo while the passkey is asked for', () => {
  const more = { ...UNDONE, undo: { ...UNDONE.undo, passkey: true } };

  it('keeps its line while the machine lists it no more, says how it ended, and a refusal stays until it is closed', async () => {
    let tries = 0;
    let hand: (ask: FerretAskView) => void = () => undefined;
    let allow: (yes: boolean) => void = () => undefined;
    const done: string[] = [];
    const recorded = recordingClient(() => {
      tries += 1;
      if (tries === 1)
        throw new Refusal(403, 'grant_step_up_required', 'step up', {
          code: 'grant_step_up_required',
          demand: { subject: 'ferret-undo:v1:abc' },
        });
      throw new Refusal(409, 'gone', 'The time to take this back is over (10 seconds).');
    });
    const Holder = () => {
      const [ask, set] = useState<FerretAskView>(more);
      hand = set;
      return (
        <FerretAskCard
          client={recorded.client}
          ask={ask}
          askPasskey={() =>
            new Promise<boolean>(resolve => {
              allow = resolve;
            })
          }
          onDone={() => void done.push('done')}
          onRefresh={() => void done.push('refresh')}
        />
      );
    };
    const view = await mount(<Holder />);
    await press(view.container, '[data-ferret-undo-press]');
    expect(view.container.textContent, view.container.textContent ?? '').toContain('Putting back');
    // The seconds ran out while the finger was on the key: the machine lists no Undo any more (it holds this one for the press, but a list may be read late).
    const { undo: _gone, ...without } = more;
    await interact(() => hand(without));
    await settle();
    expect(view.container.querySelector('[data-ferret-undo]')).not.toBeNull();
    expect(done).not.toContain('done');
    await interact(() => allow(true));
    await settle();
    expect(view.container.textContent).toContain('The time to take this back is over');
    expect(view.container.querySelector('[data-ferret-undo-over]')).not.toBeNull();
    expect(view.container.querySelector('[data-ferret-undo-press]')).toBeNull();
    // A refusal is not an end: the window is not told it may go.
    expect(done).not.toContain('done');
    await view.unmount();
  });

  it('is not lost either when the press is answered while the list has moved: the words of the answer stand', async () => {
    let hand: (ask: FerretAskView) => void = () => undefined;
    const recorded = recordingClient(() => ({
      outcome: 'undone',
      restartNeeded: false,
      says: 'Put back: limits as before.',
    }));
    const Holder = () => {
      const [ask, set] = useState<FerretAskView>(UNDONE);
      hand = set;
      return <FerretAskCard client={recorded.client} ask={ask} onDone={() => undefined} onRefresh={() => undefined} />;
    };
    const view = await mount(<Holder />);
    await press(view.container, '[data-ferret-undo-press]');
    const { undo: _gone, ...without } = UNDONE;
    await interact(() => hand(without));
    await settle();
    expect(view.container.textContent).toBe('Put back: limits as before.');
    await view.unmount();
  });
});

describe('the card stands wherever the Request was answered', () => {
  it('after a yes the card keeps its Request number, says it has more to press, and stays as long as the seconds', async () => {
    const asks = [{ ...UNDONE, ask: 'A9' }];
    const [card] = await ferretAskKind(recordingClient(() => ({ asks })).client).list();
    expect(card).toMatchObject({ ask: 'A9', afterwards: true, pending: false });
    expect(card?.leaveAfterMs).toBe(12_000);
    const { undo: _undo, ...over } = asks[0] as typeof UNDONE & { ask: string };
    const [ended] = await ferretAskKind(recordingClient(() => ({ asks: [over] })).client).list();
    expect(ended?.ask).toBeUndefined();
    expect(ended?.afterwards).toBeUndefined();
  });
});

describe('the kind', () => {
  it('lists each ask as a card that may be drawn anywhere, with its item only while it is open', async () => {
    const asks = [ASK, { ...ASK, id: 'ask-2', phase: 'restart' }, { ...ASK, id: 'ask-3', phase: 'gone' }];
    const cards = await ferretAskKind(recordingClient(() => ({ asks })).client).list();
    expect(cards.map(card => [card.key, card.ask, card.pending, card.anywhere, card.from])).toEqual([
      ['ferret-ask:ask-1', 'A7', true, true, 'ferret-1'],
      ['ferret-ask:ask-2', undefined, true, true, 'ferret-1'],
      ['ferret-ask:ask-3', undefined, false, true, 'ferret-1'],
    ]);
  });

  it('a machine without the route has none; any other failure is one', async () => {
    const old = recordingClient(throwing(new Refusal(404, 'not_found', 'no route')));
    expect(await ferretAskKind(old.client).list()).toEqual([]);
    const down = recordingClient(throwing(new Refusal(500, 'oops', 'down')));
    await expect(ferretAskKind(down.client).list()).rejects.toThrow('down');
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
    ferretAskKind(client).subscribe?.(() => undefined);
    expect(heard).toEqual([FerretAsksChanged]);
    ferretAskKind(recordingClient(() => ({})).client).subscribe?.(() => undefined)();
    const kinds: (readonly RequestKind[])[] = [];
    const Probe = () => {
      kinds.push(useRequestKinds('m-asks'));
      return null;
    };
    const view = await mount(
      <>
        <FerretAskSource daemon="m-asks" client={client as never} />
        <Probe />
      </>,
    );
    await settle();
    expect(kinds.at(-1)).toHaveLength(1);
    await view.unmount();
  });
});
