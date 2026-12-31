import { afterEach, describe, expect, it } from 'bun:test';
import { useEffect } from 'react';
import type { FerretSummary } from '../../../../contract/index.ts';
import {
  type AccountMoveSummary,
  ChangeAccount,
  type ChangeAccountProps,
  type MoveFerret,
  moveRequestKey,
} from '../../../../app/features/move/change-account.tsx';
import { chosenAccount, emptySlot, fakeSlot, type SlotLog } from './slot.tsx';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { summaryOf } from './support.ts';

/** A refusal as the page reads it: the shell client's fields, and the body when the client carries it. */
const refusal = (message: string, code: string, body?: unknown) =>
  Object.assign(new Error(message), { status: 409, code, ...(body === undefined ? {} : { body }) });

type Over = Parameters<typeof summaryOf>[0];
const source = (over: Over = {}): AccountMoveSummary =>
  summaryOf({
    id: 'same-ferret',
    harness: 'codex',
    runtime: 'codex-auto-loge',
    model: 'gpt-5.6-sol[1m]',
    state: 'working',
    ...over,
  });
const stopped = (over: Over = {}): AccountMoveSummary => source({ state: 'stopped', ...over });

const ACORN = chosenAccount('codex-auto-acorn', 'codex', {
  displayName: 'Acorn Codex',
  defaultModel: 'gpt-5.6-terra',
  models: [
    { id: 'gpt-5.6-terra', available: true },
    { id: 'gpt-5.6-sol', available: true },
    { id: 'gpt-5.5-retiring', available: false },
  ],
});
const LOGE = chosenAccount('codex-auto-loge', 'codex', { displayName: 'Loge Codex' });

let live: Mounted | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

interface Seen {
  moves: { target: Parameters<MoveFerret>[0]; requestId: string }[];
  moved: FerretSummary[];
  cancels: number;
}

const show = async (over: Partial<ChangeAccountProps> & { move?: MoveFerret } = {}) => {
  const seen: Seen = { moves: [], moved: [], cancels: 0 };
  const { move, ...rest } = over;
  const element = (props: Partial<ChangeAccountProps>) => (
    <ChangeAccount
      move={async (target, requestId) => {
        seen.moves.push({ target, requestId });
        return await (move ?? (async () => stopped()))(target, requestId);
      }}
      onCancel={() => {
        seen.cancels += 1;
      }}
      onMoved={next => seen.moved.push(next)}
      slot={fakeSlot([LOGE, ACORN])}
      summary={source()}
      {...rest}
      {...props}
    />
  );
  live = await mount(element({}));
  await settle();
  const root = live.container;
  return {
    seen,
    root,
    rerender: async (props: Partial<ChangeAccountProps>) => {
      await must(live, 'mounted').render(element(props));
      await settle();
    },
  };
};

const text = (root: HTMLElement): string => root.textContent ?? '';
const control = (root: HTMLElement, label: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(
      node => (node.textContent ?? '').includes(label) && node.closest('[hidden]') === null,
    ),
    `the ${label} button`,
  );
const press = async (root: HTMLElement, label: string): Promise<void> => {
  await interact(() =>
    control(root, label).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
  );
  await settle();
};
const setValue = async (input: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
/** The Model drop-down is the app's own select box: a combobox that opens a list in the document body. */
const modelBox = (root: HTMLElement): HTMLElement =>
  must(root.querySelector<HTMLElement>('[role="combobox"]'), 'the model drop-down');
const customBox = (root: HTMLElement): HTMLInputElement | null =>
  root.querySelector<HTMLInputElement>('input[aria-label="Custom model id"]');
const labelOf = (option: HTMLElement): string | null | undefined => option.querySelector('[data-label]')?.textContent;
const openModels = async (root: HTMLElement): Promise<HTMLElement[]> => {
  await interact(() => modelBox(root).click());
  return [...document.querySelectorAll<HTMLElement>('[role="option"]')];
};
/** What the Model drop-down offers, in order. */
const modelLabels = async (root: HTMLElement): Promise<(string | null | undefined)[]> => {
  const labels = (await openModels(root)).map(labelOf);
  await interact(() => modelBox(root).click());
  return labels;
};
/** Picks a model by its name; one the list does not have goes through "Another model…". */
const chooseModel = async (root: HTMLElement, model: string): Promise<void> => {
  const options = await openModels(root);
  const named = options.find(option => labelOf(option) === model || labelOf(option)?.startsWith(model) === true);
  if (named !== undefined) {
    await interact(() => named.click());
    return;
  }
  await interact(() =>
    must(
      options.find(option => labelOf(option) === 'Another model…'),
      'Another model…',
    ).click(),
  );
  await setValue(must(customBox(root), 'the custom box'), model);
};
/** The model the form holds, in the words it shows. */
const shownModel = (root: HTMLElement): string => customBox(root)?.value ?? modelBox(root).textContent ?? '';
const pickAccount = async (root: HTMLElement, wrapper: string): Promise<void> => {
  await interact(() => must(root.querySelector<HTMLElement>(`[data-account="${wrapper}"]`), wrapper).click());
};
const review = async (root: HTMLElement): Promise<void> => {
  await interact(() =>
    must(root.querySelector('form'), 'the move form').dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true }),
    ),
  );
};

describe('moveRequestKey', () => {
  it('is stable for one target and distinct for every field a reader can change', () => {
    const target = { agent: 'codex-auto-acorn', model: 'gpt-5.6-sol', allowContextDowngrade: false } as const;
    expect(moveRequestKey('f1', target)).toBe(moveRequestKey('f1', { ...target }));
    expect(moveRequestKey('f1', target)).not.toBe(moveRequestKey('f1', { ...target, agent: 'codex-auto-loge' }));
    expect(moveRequestKey('f1', target)).not.toBe(moveRequestKey('f1', { ...target, model: 'other' }));
    expect(moveRequestKey('f1', target)).not.toBe(moveRequestKey('f1', { ...target, allowContextDowngrade: true }));
    // The account default is a real target, and must not collide with a named model.
    expect(moveRequestKey('f1', { agent: target.agent, allowContextDowngrade: false })).not.toBe(
      moveRequestKey('f1', target),
    );
    // Another ferret is a different move.
    expect(moveRequestKey('f1', target)).not.toBe(moveRequestKey('f2', target));
  });
});

describe('ChangeAccount', () => {
  it('is one card in plain words, with Move disabled until something changes and the rest under Details', async () => {
    const { root } = await show();
    const words = text(must(root.querySelector('[data-move-card]'), 'the card'));
    expect(words).toContain('Login');
    expect(words).toContain('Model');
    expect(words).toContain('Its chat goes along. A command it is running now would end.');
    expect(words).not.toMatch(/daemon|wrapper|\bpane\b|preflight|forensic|force switch|Move safety|Review/iu);
    expect(modelBox(root).textContent).toContain('gpt-5.6-sol with 1M context');
    expect(customBox(root)).toBeNull();
    expect(control(root, 'Move').disabled).toBe(true);
    // Everything else is folded, as a real list (the preflight clears `list-style`, so the class is explicit).
    const details = must(root.querySelector<HTMLDetailsElement>('[data-move-details]'), 'Details');
    expect(details.open).toBe(false);
    expect(must(details.querySelector('ul'), 'the details list').className).toContain('list-disc');
    expect(details.textContent).toContain('Now on codex-auto-loge');
  });

  it('draws the Model as the app’s own drop-down: the login’s usual model first, its models by name, Another model… last', async () => {
    const named = chosenAccount('codex-auto-acorn', 'codex', {
      displayName: 'Acorn Codex',
      defaultModel: 'gpt-5.6-terra',
      models: [
        { id: 'gpt-5.6-terra', label: 'GPT 5.6 Terra', available: true },
        { id: 'gpt-5.6-sol', label: 'GPT 5.6 Sol', available: true },
        { id: 'gpt-5.5-retiring', label: 'GPT 5.5', available: false },
      ],
    });
    const { root } = await show({ slot: fakeSlot([LOGE, named]), summary: source({ model: 'gpt-5.6-sol' }) });
    await pickAccount(root, 'codex-auto-acorn');

    expect(root.querySelector('datalist')).toBeNull();
    expect(root.querySelector('input[list]')).toBeNull();
    expect(await modelLabels(root)).toEqual([
      'The login’s usual model (GPT 5.6 Terra)',
      'GPT 5.6 Terra',
      'GPT 5.6 Sol',
      'GPT 5.6 Sol with 1M context',
      'Another model…',
    ]);
  });

  it('draws only “The login’s usual model” and Another model… for a login with no models known', async () => {
    const { root } = await show({ summary: stopped({ model: undefined }) });
    await pickAccount(root, 'codex-auto-loge');
    expect(await modelLabels(root)).toEqual(['The login’s usual model', 'Another model…']);
  });

  it('opens a text field only from Another model…, and sends what is typed there', async () => {
    const { root, seen } = await show({ summary: stopped({ model: undefined }) });
    await pickAccount(root, 'codex-auto-acorn');
    expect(customBox(root)).toBeNull();
    await chooseModel(root, 'gpt-5.7-preview');
    expect(must(customBox(root), 'the custom box').value).toBe('gpt-5.7-preview');
    await review(root);
    expect(seen.moves.map(move => move.target)).toEqual([
      { agent: 'codex-auto-acorn', model: 'gpt-5.7-preview', allowContextDowngrade: false },
    ]);
  });

  it('hands the account slot the ferret’s own harness, and lets the slot propose the wrapper', async () => {
    const log: SlotLog = { fields: [] };
    const { root, seen } = await show({ slot: fakeSlot([LOGE, ACORN], log) });
    expect(log.fields[0]?.harness).toBe('codex');
    expect(log.fields[0]?.value).toBe('codex-auto-loge');
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    expect(seen.moves[0]?.target.agent).toBe('codex-auto-acorn');
  });

  it('submits one normalised target for the ferret, then reports the authoritative summary', async () => {
    const moved = stopped({ runtime: 'codex-auto-acorn' });
    const { root, seen } = await show({ move: async () => moved, summary: stopped() });
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'The login’s usual model');
    await review(root);

    expect(seen.moves.map(move => move.target)).toEqual([{ agent: 'codex-auto-acorn', allowContextDowngrade: false }]);
    expect(typeof seen.moves[0]?.requestId).toBe('string');
    expect(seen.moved).toEqual([moved]);
  });

  it('allows an explicitly selected model to be cleared for the login’s usual model', async () => {
    const { root, seen } = await show({ summary: stopped() });
    await chooseModel(root, 'The login’s usual model');
    expect(control(root, 'Move').disabled).toBe(false);
    await review(root);
    expect(seen.moves.map(move => move.target)).toEqual([{ agent: 'codex-auto-loge', allowContextDowngrade: false }]);
  });

  it('says the window is unknown for a model whose name states none, and never guesses a smaller one', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'gpt-5.6-terra');
    expect(text(must(root.querySelector('[data-move-details]'), 'Details'))).toContain(
      'The window of that model is not known here',
    );
    expect(text(root)).not.toContain('200,000');
    expect(text(root)).not.toContain('This appears to reduce the context window');
    expect(control(root, 'Move').disabled).toBe(false);
  });

  it('says nothing about the window when the model stays the same, even though its name states none', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    expect(root.querySelector('[data-testid="move-window-unknown"]')).toBeNull();
  });

  it('says nothing about the window when both sides state it', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'gpt-5.6-terra[1m]');
    expect(root.querySelector('[data-testid="move-window-unknown"]')).toBeNull();
    expect(text(root)).not.toContain('This appears to reduce');
  });

  it('keeps moving a typed wrapper when the slot has no panel', async () => {
    const { root, seen } = await show({ slot: emptySlot, summary: stopped() });
    const typed = must(root.querySelector<HTMLInputElement>('input[data-move-account-fallback]'), 'typed wrapper');
    expect(typed.placeholder).toBe('claude-default');
    await setValue(typed, 'codex-auto-unpublished');
    await review(root);
    expect(seen.moves.map(move => move.target)).toEqual([
      { agent: 'codex-auto-unpublished', model: 'gpt-5.6-sol[1m]', allowContextDowngrade: false },
    ]);
  });

  it('draws no typed wrapper while a panel is contributed to the slot', async () => {
    const { root } = await show();
    expect(root.querySelector('input[data-move-account-fallback]')).toBeNull();
  });

  it('requires a second explicit action before accepting a daemon-confirmed context downgrade', async () => {
    const calls: Parameters<MoveFerret>[0][] = [];
    const moved = source();
    const { root, seen } = await show({
      move: async target => {
        calls.push(target);
        if (calls.length === 1) {
          throw refusal(
            'codex-auto-acorn serves gpt-5.6-terra with a 200000-token window and this session is running in 1000000',
            'context_downgrade_refused',
          );
        }
        return moved;
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'gpt-5.6-terra');
    await review(root);

    expect(text(root)).toContain('Ferretry refused a smaller context window');
    expect(text(root)).toContain('200,000 tokens instead of 1,000,000');
    expect(control(root, 'Move with smaller window').disabled).toBe(true);
    await press(root, 'Move with smaller window');
    expect(calls).toHaveLength(1);

    await interact(() => must(root.querySelector<HTMLElement>('input[type="checkbox"]'), 'acknowledge').click());
    await press(root, 'Move with smaller window');

    expect(calls).toEqual([
      { agent: 'codex-auto-acorn', model: 'gpt-5.6-terra', allowContextDowngrade: false },
      { agent: 'codex-auto-acorn', model: 'gpt-5.6-terra', allowContextDowngrade: true },
    ]);
    expect(seen.moved).toEqual([moved]);
  });

  it('offers the daemon-suggested 1M model without silently accepting a downgrade', async () => {
    const { root } = await show({
      move: async () => {
        throw refusal('codex-auto-acorn serves gpt-5.6-terra with a 200000-token window', 'context_downgrade_refused');
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'gpt-5.6-terra');
    await review(root);
    await press(root, 'Use gpt-5.6-terra[1m] instead');

    expect(shownModel(root)).toBe('gpt-5.6-terra[1m]');
    expect(root.querySelector('form')).not.toBeNull();
  });

  describe('a move the daemon refused because the ferret is running a command', () => {
    /** What the daemon sends: a command the agent runs (no pid-less detail), and optionally a kept `fy job`. */
    const command = (label: string, age = '48s') => ({
      kind: 'process',
      verdict: 'unknown',
      title: `${label} — a command the agent is running; it stops when the ferret moves.`,
      age,
      blocks: true,
      backgroundJob: true,
      pid: 5100,
    });
    const keptJob = {
      kind: 'process',
      verdict: 'safe_to_kill',
      title: 'attachment to job build (kept; re-attach after the move)',
      detail: 'fy job attach j-7',
      age: '3m',
      blocks: false,
    };
    const refusedWith = (items: readonly object[]) =>
      refusal('a command is running\nin-flight inventory — worst: DESTRUCTIVE', 'move_refused', {
        error: 'refused',
        code: 'move_refused',
        inflight: { status: 'working', turn: 4, blockedBy: 'unknown', restartsWithCli: 2, items },
      });
    const asked = async (items: readonly object[], then: MoveFerret = async () => stopped()) => {
      let attempts = 0;
      const shown = await show({
        move: async (target, requestId) => {
          attempts += 1;
          if (attempts === 1) throw refusedWith(items);
          return await then(target, requestId);
        },
      });
      await pickAccount(shown.root, 'codex-auto-acorn');
      await review(shown.root);
      return shown;
    };
    /** The card without its folded Details, which is where the daemon's own words belong. */
    const calm = (root: HTMLElement): string => {
      const card = must(root.querySelector('[data-move-running]'), 'the card').cloneNode(true) as HTMLElement;
      for (const folded of card.querySelectorAll('[data-move-details]')) folded.remove();
      return card.textContent ?? '';
    };

    it('is one plain card: the command in short form, what becomes of it, and two presses', async () => {
      const { root } = await asked([command('git clone https://example.test/repo.git')]);

      const words = calm(root);
      expect(words).toContain('Hadi is still running a command');
      expect(words).toContain('codex-auto-loge');
      expect(words).toContain('codex-auto-acorn');
      expect(words).toContain('git clone');
      expect(words).not.toContain('example.test');
      expect(words).toContain('48 s');
      expect(words).toContain('ends');
      expect(words).toContain('Moving now ends git clone. Hadi is told what was cut.');
      expect(words).not.toMatch(/\bjobs?\b|pid|DESTRUCTIVE|shield|There is no force|Retry safety/iu);
      expect(root.querySelector('[data-move-running] svg[class*="err"]')).toBeNull();
      expect(control(root, 'Move now')).toBeDefined();
      expect(control(root, 'Back')).toBeDefined();
      expect(text(root)).not.toContain('Retry safety check');
      expect(text(root)).not.toContain('There is no force control');
    });

    it('folds the whole command, the numbers and the daemon’s inventory under Details, where they can be copied', async () => {
      const { root } = await asked([command('git clone https://example.test/repo.git')]);

      const details = must(root.querySelector<HTMLDetailsElement>('[data-move-details]'), 'Details');
      expect(details.open).toBe(false);
      expect(details.textContent).toContain('git clone https://example.test/repo.git');
      expect(details.textContent).toContain('working, turn 4; 2 helper processes of its own restart with it');
      expect(details.textContent).toContain('worst: DESTRUCTIVE');
      expect(details.querySelector('[aria-label="Copy git clone"]')).not.toBeNull();
    });

    it('says "job" only for a real `fy job`, which goes on, and "ends" for the plain command beside it', async () => {
      const { root } = await asked([command('git clone https://example.test/repo.git', '30s'), keptJob]);

      const lines = [...root.querySelectorAll('[data-move-commands] li')].map(item => item.textContent ?? '');
      expect(lines).toEqual(['git clone30 sends', 'job build3 mingoes on']);
      expect(root.querySelector('[data-move-commands] li[data-fate="goes-on"]')?.textContent).toContain('job build');
      // The heading counts only what ends; the sentence names what ends and says the job goes on.
      expect(calm(root)).toContain('Hadi is still running a command');
      expect(calm(root)).not.toContain('2 commands');
      expect(calm(root)).toContain('Moving now ends git clone. The job goes on. Hadi is told what was cut.');
    });

    it('lists at most three commands and counts the rest', async () => {
      const { root } = await asked(['a', 'b', 'c', 'd', 'e'].map(name => command(`${name}x run`)));

      expect(root.querySelectorAll('[data-move-commands] li')).toHaveLength(3);
      expect(calm(root)).toContain('Hadi is still running 5 commands');
      expect(calm(root)).toContain('and 2 more, under Details');
      expect(calm(root)).toContain('Moving now ends 5 commands.');
    });

    it('reads a refusal that names nothing as "could not check", and still offers the press', async () => {
      const { root } = await asked([]);

      expect(calm(root)).toContain('Hadi may still be running something');
      expect(calm(root)).toContain('Moving now ends anything it runs');
      expect(control(root, 'Move now')).toBeDefined();
    });

    it('Move now asks the daemon again with the flag, under a new request id; two presses are one move', async () => {
      const { root, seen } = await asked([command('nix develop')]);
      expect(seen.moves.map(move => move.target.forceInflight)).toEqual([undefined]);

      const now = control(root, 'Move now');
      await interact(() => {
        now.click();
        now.click();
      });
      await settle();

      expect(seen.moves).toHaveLength(2);
      expect(seen.moves[1]?.target).toMatchObject({ agent: 'codex-auto-acorn', forceInflight: true });
      expect(seen.moves[1]?.requestId).not.toBe(seen.moves[0]?.requestId);
      expect(seen.moved).toHaveLength(1);
    });

    it('keeps the press when a smaller window is asked next, and forgets it once the target changes', async () => {
      let attempts = 0;
      const { root, seen } = await show({
        move: async () => {
          attempts += 1;
          if (attempts === 1) throw refusedWith([command('nix develop')]);
          if (attempts === 2)
            throw refusal(
              'codex-auto-acorn serves gpt-5.6-terra with a 200000-token window',
              'context_downgrade_refused',
            );
          return stopped();
        },
      });
      await pickAccount(root, 'codex-auto-acorn');
      await review(root);
      await press(root, 'Move now');
      await interact(() => must(root.querySelector<HTMLInputElement>('input[type="checkbox"]'), 'the box').click());
      await press(root, 'Move with smaller window');

      expect(seen.moves[2]?.target).toMatchObject({ forceInflight: true, allowContextDowngrade: true });
    });

    it('takes the press back when Move now fails for another reason, so a later press is never forced over a command nobody saw', async () => {
      let attempts = 0;
      const { root, seen } = await show({
        move: async () => {
          attempts += 1;
          if (attempts === 1) throw refusedWith([command('nix develop')]);
          if (attempts === 2) throw refusal('the login is unavailable', 'unknown_agent');
          return stopped();
        },
      });
      await pickAccount(root, 'codex-auto-acorn');
      await review(root);
      await press(root, 'Move now');
      expect(seen.moves[1]?.target.forceInflight).toBe(true);
      await review(root);

      expect(seen.moves[2]?.target.forceInflight).toBeUndefined();
    });

    it('says there may be more when part of what runs could not be checked, beside commands that were read', async () => {
      const blind = {
        kind: 'unreadable',
        verdict: 'unknown',
        title: 'could not read the process table',
        detail: 'ps failed',
        blocks: true,
      };
      const { root } = await asked([command('git clone https://example.test/repo.git'), blind]);

      expect(calm(root)).toContain(
        'Moving now ends git clone. There may be more: Ferretry could not check everything.',
      );
    });

    it('says the agent is in the middle of its turn when the daemon knows that but could not read the commands', async () => {
      const blind = {
        kind: 'unreadable',
        verdict: 'unknown',
        title: 'could not read the process table',
        detail: 'ps failed',
        blocks: true,
      };
      const turn = { kind: 'turn', verdict: 're_armable', title: 'The agent is mid-turn, working', blocks: false };
      const { root } = await asked([blind, turn]);

      expect(calm(root)).toContain('Hadi is in the middle of a turn');
      expect(calm(root)).toContain('Moving now interrupts it');
      expect(calm(root)).not.toContain('may still be running something');
    });

    it('keeps the form and its slot mounted, hidden, while the question is asked: the slot is never built again', async () => {
      const mounts = { count: 0 };
      const Probe = () => {
        useEffect(() => {
          mounts.count += 1;
        }, []);
        return null;
      };
      const inner = fakeSlot([LOGE, ACORN]);
      let attempts = 0;
      const shown = await show({
        slot: field => (
          <>
            {inner(field)}
            <Probe />
          </>
        ),
        move: async () => {
          attempts += 1;
          if (attempts === 1) throw refusedWith([command('nix develop')]);
          return stopped();
        },
      });
      await pickAccount(shown.root, 'codex-auto-acorn');
      await review(shown.root);
      const hidden = must(shown.root.querySelector('[data-move-card]'), 'the form, still there').closest('[hidden]');
      expect(hidden).not.toBeNull();
      expect(hidden?.hasAttribute('inert')).toBe(true);
      await press(shown.root, 'Back');
      expect(mounts.count).toBe(1);
      expect(shown.root.querySelector('[data-move-card]')?.closest('[hidden]')).toBeNull();
      expect(shown.root.querySelector('[data-account="codex-auto-acorn"]')?.getAttribute('aria-pressed')).toBe('true');
    });

    it('Back returns to the form with nothing moved', async () => {
      const { root, seen } = await asked([command('nix develop')]);
      await press(root, 'Back');

      expect(root.querySelector('form')).not.toBeNull();
      expect(seen.moves).toHaveLength(1);
    });
  });

  it('ignores what the hidden slot does while the ferret is being moved: the page stays on "Moving" until it is done', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    const { root, seen } = await show({
      move: async () => {
        await gate;
        return stopped();
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    expect(root.querySelector('[data-move-submitting]')).not.toBeNull();
    await interact(() =>
      must(root.querySelector('[data-account="codex-auto-loge"]'), 'the hidden slot').dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true }),
      ),
    );
    await settle();
    expect(root.querySelector('[data-move-submitting]')).not.toBeNull();
    release();
    await settle();
    expect(seen.moved).toHaveLength(1);
  });

  it('keeps an actionable typed failure on the form, where the reader can edit', async () => {
    const { root } = await show({
      move: async () => {
        throw refusal('no account named missing', 'unknown_agent');
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);

    // The reason stands on the form itself: there is no second step to go back from.
    expect(root.querySelector('form')).not.toBeNull();
    expect(text(root)).toContain('Unknown login');
    expect(text(root)).toContain('no account named missing');
  });

  it('says a refusal for a daemon-side reason in the daemon’s own words (a device without the capability)', async () => {
    const forbidden = Object.assign(new Error('this device may not use the fleet capability'), {
      status: 403,
      code: 'forbidden',
    });
    const { root } = await show({
      move: async () => {
        throw forbidden;
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    expect(text(root)).toContain('this device may not use the fleet capability');
  });

  it('locks duplicate submits, then ignores a late response from the previous ferret', async () => {
    let resolveFirst: ((summary: FerretSummary) => void) | undefined;
    const pending = new Promise<FerretSummary>(resolve => {
      resolveFirst = resolve;
    });
    const { root, seen, rerender } = await show({ move: () => pending });
    await pickAccount(root, 'codex-auto-acorn');
    const form = must(root.querySelector('form'), 'the move form');
    await interact(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(seen.moves).toHaveLength(1);
    expect(text(root)).toContain('Keep this page open');

    await rerender({ summary: source({ id: 'another-ferret' }) });
    expect(shownModel(root)).toBe('gpt-5.6-sol with 1M context');
    await interact(async () => {
      resolveFirst?.(source());
      await pending;
    });
    await settle();
    expect(seen.moved).toEqual([]);
  });

  it('reuses one request id for a repeated confirmation of the same target, and mints a new one when it changes', async () => {
    // A move is destructive and the client retries its POST, so a second confirmation of the SAME target must be
    // the same operation to the daemon — while a changed target must not be.
    const { root, seen } = await show({
      move: async () => {
        throw refusal('in-flight work refuses this move', 'move_refused');
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    await press(root, 'Back');
    await review(root);

    expect(seen.moves).toHaveLength(2);
    expect(seen.moves[0]?.requestId).toBe(seen.moves[1]?.requestId);

    await press(root, 'Back');
    // A different model is a different decision.
    await chooseModel(root, 'gpt-5.6-terra');
    await review(root);
    expect(seen.moves).toHaveLength(3);
    expect(seen.moves[2]?.target.model).toBe('gpt-5.6-terra');
    expect(seen.moves[2]?.requestId).not.toBe(seen.moves[0]?.requestId);
  });

  it('leaves Review disabled when the account chosen is the one already running', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-loge');
    expect(control(root, 'Move').disabled).toBe(true);
  });

  it('offers the chosen account’s available models as suggestions without writing one', async () => {
    const { root, seen } = await show({ summary: stopped({ model: undefined }) });
    await pickAccount(root, 'codex-auto-acorn');

    expect(shownModel(root)).toContain('The login’s usual model');
    expect(await modelLabels(root)).toEqual([
      'The login’s usual model (gpt-5.6-terra)',
      'gpt-5.6-terra',
      'gpt-5.6-sol',
      'Another model…',
    ]);

    await review(root);
    // Blank stays blank: Ferretry resolves the login's own default.
    expect(seen.moves.map(move => move.target)).toEqual([{ agent: 'codex-auto-acorn', allowContextDowngrade: false }]);
  });

  it('drops the previous account’s suggestions as soon as the wrapper is typed over', async () => {
    const seenFields: { onValueChange: (next: string) => void }[] = [];
    const base = fakeSlot([LOGE, ACORN]);
    const { root } = await show({
      summary: stopped({ model: undefined }),
      slot: field => {
        seenFields.push(field);
        return base(field);
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    expect(await modelLabels(root)).toContain('gpt-5.6-terra');
    await interact(() => seenFields.at(-1)?.onValueChange('codex-auto-elsewhere'));
    expect(await modelLabels(root)).toEqual(['The login’s usual model', 'Another model…']);
  });

  it('resets its draft when another ferret is shown', async () => {
    const { root, rerender } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await chooseModel(root, 'something-else');
    await rerender({ summary: source({ id: 'another-ferret', model: 'gpt-5.6-terra' }) });
    expect(shownModel(root)).toContain('gpt-5.6-terra');
    expect(control(root, 'Move').disabled).toBe(true);
  });
});
