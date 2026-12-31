import { afterEach, describe, expect, it } from 'bun:test';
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
    [...root.querySelectorAll('button')].find(node => (node.textContent ?? '').includes(label)),
    `the ${label} button`,
  );
const press = async (root: HTMLElement, label: string): Promise<void> => {
  await interact(() =>
    control(root, label).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
  );
  await settle();
};
const modelField = (root: HTMLElement): HTMLInputElement =>
  must(root.querySelector<HTMLInputElement>('input[list]'), 'the model field');
const setValue = async (input: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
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
const datalist = (root: HTMLElement): readonly (string | null)[] =>
  [...root.querySelectorAll('datalist option')].map(option => option.getAttribute('value'));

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
  it('renders the daemon-owned safety contract, with Review disabled until something changes', async () => {
    const { root } = await show();
    const inputs = [...root.querySelectorAll<HTMLInputElement>('input')];
    expect(inputs.map(input => input.value)).toEqual(['gpt-5.6-sol[1m]']);
    expect(text(root)).toContain('Move safety');
    expect(text(root)).toContain('nothing changes until you press Move now');
    expect(text(root)).not.toContain('no force switch');
    expect(control(root, 'Review move').disabled).toBe(true);
    // The statements are a real list: the preflight clears `list-style`, so the class is explicit.
    expect(must(root.querySelector('ul'), 'the safety list').className).toContain('list-disc');
  });

  it('hands the account slot the ferret’s own harness, and lets the slot propose the wrapper', async () => {
    const log: SlotLog = { fields: [] };
    const { root, seen } = await show({ slot: fakeSlot([LOGE, ACORN], log) });
    expect(log.fields[0]?.harness).toBe('codex');
    expect(log.fields[0]?.value).toBe('codex-auto-loge');
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    await press(root, 'Move and relaunch');
    expect(seen.moves[0]?.target.agent).toBe('codex-auto-acorn');
  });

  it('submits one normalised target for the ferret, then reports the authoritative summary', async () => {
    const moved = stopped({ runtime: 'codex-auto-acorn' });
    const { root, seen } = await show({ move: async () => moved, summary: stopped() });
    await pickAccount(root, 'codex-auto-acorn');
    await setValue(modelField(root), '   ');
    await review(root);
    expect(control(root, 'Relaunch on selected runtime')).toBeDefined();
    await press(root, 'Relaunch on selected runtime');

    expect(seen.moves.map(move => move.target)).toEqual([{ agent: 'codex-auto-acorn', allowContextDowngrade: false }]);
    expect(typeof seen.moves[0]?.requestId).toBe('string');
    expect(seen.moved).toEqual([moved]);
  });

  it('allows an explicitly selected model to be cleared for the same account default', async () => {
    const { root, seen } = await show({ summary: stopped() });
    await setValue(modelField(root), '   ');
    expect(control(root, 'Review move').disabled).toBe(false);
    await review(root);
    await press(root, 'Relaunch on selected runtime');
    expect(seen.moves.map(move => move.target)).toEqual([{ agent: 'codex-auto-loge', allowContextDowngrade: false }]);
  });

  it('says the window is unknown for a model whose name states none, and never guesses a smaller one', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await setValue(modelField(root), 'gpt-5.6-terra');
    expect(text(root)).toContain('Context window: unknown here');
    expect(text(root)).not.toContain('200,000');
    expect(text(root)).not.toContain('This appears to reduce the context window');
    expect(control(root, 'Review move').disabled).toBe(false);
  });

  it('says nothing about the window when the model stays the same, even though its name states none', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    expect(text(root)).not.toContain('Context window: unknown');
  });

  it('says nothing about the window when both sides state it', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await setValue(modelField(root), 'gpt-5.6-terra[1m]');
    expect(text(root)).not.toContain('Context window: unknown');
    expect(text(root)).not.toContain('This appears to reduce');
  });

  it('keeps moving a typed wrapper when the slot has no panel', async () => {
    const { root, seen } = await show({ slot: emptySlot, summary: stopped() });
    const typed = must(root.querySelector<HTMLInputElement>('input[data-move-account-fallback]'), 'typed wrapper');
    expect(typed.placeholder).toBe('claude-default');
    await setValue(typed, 'codex-auto-unpublished');
    await review(root);
    await press(root, 'Relaunch on selected runtime');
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
    await setValue(modelField(root), 'gpt-5.6-terra');
    await review(root);
    await press(root, 'Move and relaunch');

    expect(text(root)).toContain('The daemon refused a smaller context window');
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
    await setValue(modelField(root), 'gpt-5.6-terra');
    await review(root);
    await press(root, 'Move and relaunch');
    await press(root, 'Use gpt-5.6-terra[1m] instead');

    expect(modelField(root).value).toBe('gpt-5.6-terra[1m]');
    expect(root.querySelector('form')).not.toBeNull();
  });

  describe('a move the daemon refused because the ferret is running a command', () => {
    /** What the daemon sends: a command the agent runs (no pid-less detail), and optionally a kept `fy job`. */
    const command = (label: string, age = '48s') => ({
      kind: 'process',
      verdict: 're_armable',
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
      await press(shown.root, 'Move and relaunch');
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
      expect(words).toContain('Moving now ends it, and Hadi is told what was cut.');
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
      expect(calm(root)).toContain('Moving now ends it');
    });

    it('lists at most three commands and counts the rest', async () => {
      const { root } = await asked(['a', 'b', 'c', 'd', 'e'].map(name => command(`${name}x run`)));

      expect(root.querySelectorAll('[data-move-commands] li')).toHaveLength(3);
      expect(calm(root)).toContain('Hadi is still running 5 commands');
      expect(calm(root)).toContain('and 2 more, under Details');
      expect(calm(root)).toContain('Moving now ends them');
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
      await press(root, 'Move and relaunch');
      await press(root, 'Move now');
      await interact(() => must(root.querySelector<HTMLInputElement>('input[type="checkbox"]'), 'the box').click());
      await press(root, 'Move with smaller window');

      expect(seen.moves[2]?.target).toMatchObject({ forceInflight: true, allowContextDowngrade: true });
    });

    it('Back returns to the form with nothing moved', async () => {
      const { root, seen } = await asked([command('nix develop')]);
      await press(root, 'Back');

      expect(root.querySelector('form')).not.toBeNull();
      expect(seen.moves).toHaveLength(1);
    });
  });

  it('keeps an actionable typed failure in confirmation and lets the reader return to edit', async () => {
    const { root } = await show({
      move: async () => {
        throw refusal('no account named missing', 'unknown_agent');
      },
    });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    await press(root, 'Move and relaunch');

    expect(text(root)).toContain('Unknown target account');
    expect(text(root)).toContain('no account named missing');
    await press(root, 'Back');
    expect(root.querySelector('form')).not.toBeNull();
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
    await press(root, 'Move and relaunch');
    expect(text(root)).toContain('this device may not use the fleet capability');
  });

  it('locks duplicate submits, then ignores a late response from the previous ferret', async () => {
    let resolveFirst: ((summary: FerretSummary) => void) | undefined;
    const pending = new Promise<FerretSummary>(resolve => {
      resolveFirst = resolve;
    });
    const { root, seen, rerender } = await show({ move: () => pending });
    await pickAccount(root, 'codex-auto-acorn');
    await review(root);
    const action = control(root, 'Move and relaunch');
    await interact(() => {
      action.click();
      action.click();
    });
    expect(seen.moves).toHaveLength(1);
    expect(text(root)).toContain('Keep this page open');

    await rerender({ summary: source({ id: 'another-ferret' }) });
    expect([...root.querySelectorAll<HTMLInputElement>('input')].map(input => input.value)).toEqual([
      'gpt-5.6-sol[1m]',
    ]);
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
    await press(root, 'Move and relaunch');
    await press(root, 'Back');
    await review(root);
    await press(root, 'Move and relaunch');

    expect(seen.moves).toHaveLength(2);
    expect(seen.moves[0]?.requestId).toBe(seen.moves[1]?.requestId);

    await press(root, 'Back');
    // A different model is a different decision.
    await setValue(modelField(root), 'gpt-5.6-terra');
    await review(root);
    await press(root, 'Move and relaunch');
    expect(seen.moves).toHaveLength(3);
    expect(seen.moves[2]?.target.model).toBe('gpt-5.6-terra');
    expect(seen.moves[2]?.requestId).not.toBe(seen.moves[0]?.requestId);
  });

  it('leaves Review disabled when the account chosen is the one already running', async () => {
    const { root } = await show();
    await pickAccount(root, 'codex-auto-loge');
    expect(control(root, 'Review move').disabled).toBe(true);
  });

  it('offers the chosen account’s available models as suggestions without writing one', async () => {
    const { root, seen } = await show({ summary: stopped({ model: undefined }) });
    await pickAccount(root, 'codex-auto-acorn');

    expect(modelField(root).value).toBe('');
    expect(datalist(root)).toEqual(['gpt-5.6-terra', 'gpt-5.6-sol']);

    await review(root);
    await press(root, 'Relaunch on selected runtime');
    // Blank stays blank: the daemon resolves the account's own default.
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
    expect(datalist(root)).toEqual(['gpt-5.6-terra', 'gpt-5.6-sol']);
    await interact(() => seenFields.at(-1)?.onValueChange('codex-auto-elsewhere'));
    expect(datalist(root)).toEqual([]);
  });

  it('resets its draft when another ferret is shown', async () => {
    const { root, rerender } = await show();
    await pickAccount(root, 'codex-auto-acorn');
    await setValue(modelField(root), 'something-else');
    await rerender({ summary: source({ id: 'another-ferret', model: 'gpt-5.6-terra' }) });
    expect(modelField(root).value).toBe('gpt-5.6-terra');
    expect(control(root, 'Review move').disabled).toBe(true);
  });
});
