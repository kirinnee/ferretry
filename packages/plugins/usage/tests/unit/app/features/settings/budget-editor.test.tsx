import { describe, expect, it } from 'bun:test';
import { type LoginBudget, LoginBudgetSchema } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import type { BudgetStanding } from '../../../../../contract/index.ts';
import { BudgetsSettings } from '../../../../../app/features/settings/budgets-settings.tsx';
import { interact, mount, must } from '@ferretry/app/testing';
import {
  FILE_PROBLEM_WORDS,
  replacedWaitingWords,
  savedBesideWaitingWords,
  waitingValueWords,
} from '@ferretry/kernel/contract';
import { fakeClient, type RecordedCall } from '../../support/client.ts';
import { DaemonCallError, daemonConnection } from '../../support/shell.ts';

const LOGINS = 'GET /v1/logins';
const STANDING = 'GET /v1/usage/budgets';
const GET_FILE = 'GET /v1/config/file';
const PATCH = 'PATCH /v1/usage/budget';
const CONFIRM = 'POST /v1/config/confirm';
const USAGE_FILE = 'usage.yaml';

/** America/New_York, EDT: local midnight is 04:00Z, so the reset words are pinned by these instants. */
const period = (overrides: Readonly<Record<string, unknown>> = {}) => ({
  trigger: 40,
  hard: 60,
  spentUsd: 12.4,
  level: 'ok',
  startsAt: '2026-10-13T04:00:00.000Z',
  resetsAt: '2026-10-14T04:00:00.000Z',
  ...overrides,
});

const budget = (overrides: Readonly<Record<string, unknown>> = {}): LoginBudget =>
  LoginBudgetSchema.parse({
    timeZone: 'America/New_York',
    timeZoneSet: true,
    daily: period(),
    weekly: period({ trigger: 200, hard: 300, spentUsd: 150.01, resetsAt: '2026-10-19T04:00:00.000Z' }),
    level: 'ok',
    unpriced: 0,
    measured: true,
    ...overrides,
  });

const PERSONAL_BUDGET = budget();
const WORK_BUDGET = budget({ level: 'over_trigger', daily: period({ level: 'over_trigger' }) });
const CODEX_BUDGET = budget({ level: 'over_hard', weekly: period({ level: 'over_hard', trigger: 200, hard: 300 }) });

const standing = (...entries: readonly (readonly [string, LoginBudget])[]): readonly BudgetStanding[] =>
  entries.map(([login, value]) => ({ login: login as BudgetStanding['login'], budget: value }));

const DEFAULT_STANDING = standing(
  ['claude-personal', PERSONAL_BUDGET],
  ['claude-work', WORK_BUDGET],
  ['codex', CODEX_BUDGET],
);

/**
 * `GET /v1/usage/budgets` as the daemon answers it: the METER (`budgets`, spend and level) and what is IN EFFECT (`limits`, `timeZone`,
 * `etag`), made here from the same standing. The limits are the standing's own, as if the meter had just measured them: tests that
 * need the two to differ give `limits` themselves.
 */
const viewOf = (
  budgets: readonly BudgetStanding[],
  inEffect: {
    readonly limits?: Record<string, unknown>;
    readonly etag?: string;
    readonly timeZone?: string | null;
  } = {},
) => ({
  budgets,
  limits:
    inEffect.limits ??
    Object.fromEntries(
      budgets.map(entry => [
        entry.login,
        {
          ...(entry.budget.daily === undefined
            ? {}
            : { daily: { trigger: entry.budget.daily.trigger, hard: entry.budget.daily.hard } }),
          ...(entry.budget.weekly === undefined
            ? {}
            : { weekly: { trigger: entry.budget.weekly.trigger, hard: entry.budget.weekly.hard } }),
        },
      ]),
    ),
  // A machine with no budget yet names no zone in usage.yaml (the first save sends this device's).
  ...(inEffect.timeZone === null || (inEffect.timeZone === undefined && budgets.length === 0)
    ? {}
    : { timeZone: inEffect.timeZone ?? 'America/New_York' }),
  etag: inEffect.etag ?? 'etag-usage-1',
});

const USAGE_TEXT =
  '# usage\nbudgets:\n  claude-personal:\n    daily:\n      trigger: 40\n      hard: 60\n    weekly:\n      trigger: 200\n      hard: 300\ntimeZone: America/New_York\n';

/** What the route answers: the version IN EFFECT (its zone named unless none is set), what still waits, what this save replaced. */
const answer = (
  outcome: 'applied' | 'pending',
  etag: string,
  over: Record<string, unknown> = {},
): Record<string, unknown> => ({
  outcome,
  etag,
  budgets: {},
  timeZone: 'America/New_York',
  waiting: [],
  replaced: [],
  problem: false,
  ...over,
});
const applied = (etag: string, over: Record<string, unknown> = {}): unknown => answer('applied', etag, over);
const held = (etag: string, ...waiting: string[]): unknown => answer('pending', etag, { waiting });

type Promisable<T> = T | Promise<T>;

interface Options {
  readonly standing?: readonly BudgetStanding[];
  readonly fileText?: string;
  readonly patch?: unknown;
  /** The text of the file on disk, and whether a change of it waits for the owner (the disk text is then the waiting one). */
  readonly waitingFile?: boolean;
  readonly confirm?: unknown;
  readonly deviceTimeZone?: string;
  /** The version in effect, read every time (a test changes it between reads); `standing` is its first value. */
  readonly standingNow?: () => readonly BudgetStanding[] | Promise<readonly BudgetStanding[]>;
  /** What is IN EFFECT per login, when it must differ from what the meter last measured (a lowering the meter has not seen yet). */
  readonly limitsNow?: () => Record<string, unknown>;
  /** The zone usage.yaml names IN EFFECT, read every time; the default is the standing's. */
  readonly zoneNow?: () => string | null | undefined;
  /** The file state the disk read answers, read every time. */
  readonly fileNow?: () => Promisable<{ readonly text?: string; readonly state?: string; readonly etag?: string }>;
}

/** The frames the kernel would send: `emit` calls every listener of `kernel.config-changed`. */
const frames = () => {
  const listeners = new Set<(payload: unknown) => void>();
  return {
    subscribe: (_event: unknown, listener: (payload: unknown) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit: (payload: unknown) => {
      for (const listener of [...listeners]) listener(payload);
    },
  };
};

const open = async (options: Options = {}) => {
  const client = fakeClient({
    [LOGINS]: {
      format: 1,
      machine: 'studio-mac',
      logins: [
        sampleLogin('claude-personal', { label: 'personal' }),
        sampleLogin('codex', { harness: 'codex', harnesses: ['codex'] }),
        sampleLogin('claude-work', { label: 'work' }),
      ],
    },
    [STANDING]: async () => {
      const meter = (await options.standingNow?.()) ?? options.standing ?? DEFAULT_STANDING;
      const limits = options.limitsNow?.();
      const timeZone = options.zoneNow?.();
      return viewOf(meter, {
        ...(limits === undefined ? {} : { limits }),
        ...(timeZone === undefined ? {} : { timeZone }),
      });
    },
    [GET_FILE]: async () => ({
      path: USAGE_FILE,
      exists: true,
      text: options.fileText ?? USAGE_TEXT,
      etag: 'etag-usage-1',
      ...(options.waitingFile === true ? { state: 'pending' } : {}),
      ...((await options.fileNow?.()) ?? {}),
    }),
    [PATCH]: options.patch ?? applied('etag-usage-2'),
    [CONFIRM]: options.confirm ?? { path: USAGE_FILE, confirmed: true },
  });
  const live = frames();
  const view = await mount(
    <BudgetsSettings
      connection={daemonConnection({ daemonId: 'studio' })}
      client={Object.assign(client, { subscribe: live.subscribe }) as typeof client}
      deviceTimeZone={options.deviceTimeZone ?? 'Asia/Tokyo'}
    />,
  );
  for (let turn = 0; turn < 12; turn += 1) await interact(async () => await Promise.resolve());
  return { view, client, live };
};

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 12; turn += 1)
    await interact(async () => {
      for (let inner = 0; inner < 10; inner += 1) await Promise.resolve();
    });
};

const editorOf = (container: HTMLElement, login = 'claude-personal'): HTMLElement =>
  must(container.querySelector<HTMLElement>(`[data-budget-editor="${login}"]`), `the ${login} budget editor`);

const input = (container: HTMLElement, key: string, login = 'claude-personal'): HTMLInputElement =>
  must(editorOf(container, login).querySelector<HTMLInputElement>(`[data-budget-input="${key}"]`), `the ${key} field`);

const button = (container: HTMLElement, label: string, login = 'claude-personal'): HTMLButtonElement =>
  must(
    Array.from(editorOf(container, login).querySelectorAll('button')).find(
      candidate => candidate.textContent?.trim() === label,
    ),
    `the "${label}" button`,
  );

const type = async (field: HTMLInputElement, value: string): Promise<void> => {
  await interact(() => {
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
    setter?.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

const press = async (container: HTMLElement, label: string): Promise<void> => {
  await interact(() => button(container, label).click());
  await settle();
};

/** The bodies of every `PATCH /v1/usage/budget` the editor sent, in order. */
const patches = (calls: readonly RecordedCall[]): Record<string, unknown>[] =>
  calls.filter(call => call.route === PATCH).map(call => call.body as Record<string, unknown>);

const refusal = (status: number, code: string, message: string) => () => {
  throw new DaemonCallError(status, code, message);
};

describe('BudgetsSettings · the list', () => {
  it('meters every login with a budget, with its scope note', async () => {
    const { view } = await open();
    const personal = editorOf(view.container);
    const bars = Array.from(personal.querySelectorAll('[data-credential-budget] [role="img"]'));
    expect(bars.map(bar => bar.getAttribute('aria-label'))).toEqual([
      '$12.40 of $40.00 · resets Wed',
      '$150.01 of $200.00 · resets Mon',
    ]);
    expect(personal.textContent).toContain('Spent on studio-mac only');
    expect(personal.querySelector('[data-budget-held]')).toBeNull();
    await view.unmount();
  });

  it('says what the hold stops for a login over its budget', async () => {
    const { view } = await open();
    const work = editorOf(view.container, 'claude-work').querySelector('[data-budget-held]');
    expect(work?.textContent).toBe('Over budget — not routing');
    expect(work?.className).toContain('text-warn');
    const codex = editorOf(view.container, 'codex').querySelector('[data-budget-held]');
    expect(codex?.textContent).toBe('Hard limit — ferrets stopped');
    expect(codex?.className).toContain('text-err');
    await view.unmount();
  });

  it('names each login by its label, and says so when there are none', async () => {
    const { view } = await open();
    expect(
      Array.from(view.container.querySelectorAll('[data-budgets-login] [data-setting-group]')).map(group =>
        group.getAttribute('data-setting-group'),
      ),
    ).toEqual(['personal', 'codex', 'work']);
    await view.unmount();

    const none = fakeClient({
      [LOGINS]: { format: 1, machine: 'studio-mac', logins: [] },
      [STANDING]: viewOf([]),
    });
    const empty = await mount(<BudgetsSettings connection={daemonConnection({ daemonId: 'studio' })} client={none} />);
    await settle();
    expect(empty.container.querySelector('[data-budgets-empty]')).not.toBeNull();
    await empty.unmount();
  });

  it('says why the budgets could not load', async () => {
    const client = fakeClient({ [LOGINS]: refusal(503, 'daemon_unreachable', 'the studio daemon is offline') });
    const view = await mount(<BudgetsSettings connection={daemonConnection({ daemonId: 'studio' })} client={client} />);
    await settle();
    expect(view.container.querySelector('[data-budgets-failed]')?.textContent).toBe(
      'Budgets could not load: the studio daemon is offline',
    );
    await view.unmount();
  });
});

describe('BudgetEditor · the fields', () => {
  it('fills the four fields from the budget and says where its zone comes from', async () => {
    const { view } = await open();
    const c = view.container;
    const editor = editorOf(c);
    expect(editor.querySelector('[data-setting-group]')?.getAttribute('data-setting-group')).toBe('personal');
    expect(['dailyTrigger', 'dailyHard', 'weeklyTrigger', 'weeklyHard'].map(key => input(c, key).value)).toEqual([
      '40',
      '60',
      '200',
      '300',
    ]);
    // The hour the day ends comes first, in the browser's own zone (the real clock: its value depends on summer time, so only its shape is pinned here).
    expect(editor.querySelector('[data-budget-zone]')?.textContent).toMatch(
      /^The day ends at (?:midnight|\d{1,2}:\d{2} [AP]M)\. Days are counted in America\/New_York \(written in usage\.yaml\); weeks start on Monday\.$/u,
    );
    expect(editor.querySelector('[data-budget-problem]')).toBeNull();
    // Nothing to save until a field changes: the Save bar is there from the start, with Save off.
    expect((editor.querySelector('[data-change-submit]') as HTMLButtonElement).disabled).toBe(true);

    await view.unmount();
  });

  it('shows the meter and the unpriced, unmeasured notes with it', async () => {
    const { view } = await open({
      standing: standing(['claude-personal', budget({ unpriced: 2, measured: false })]),
    });
    const editor = editorOf(view.container);
    expect(editor.querySelector('[data-budget-scope]')?.textContent).toBe(
      'Spent on studio-mac only · Sub-agents are not counted yet · 2 requests without a price, so the amount is at least that and the hard limit can act late · Counting…',
    );
    expect(
      Array.from(editor.querySelectorAll('[data-budget-bar]')).map(bar => bar.getAttribute('data-budget-bar')),
    ).toEqual(['$/day', '$/week']);
    // Both limits are marks inside the bar, never at its clipped end.
    expect(
      Array.from(editor.querySelectorAll<HTMLElement>('[data-budget-hard], [data-budget-trigger]')).map(
        mark => mark.style.left,
      ),
    ).toEqual(['56%', '83%', '56%', '83%']);
    await view.unmount();
  });

  it('refuses a draft that is not dollars, or whose hard limit is below its trigger', async () => {
    const { view } = await open();
    const c = view.container;
    const editor = editorOf(c);
    await type(input(c, 'dailyTrigger'), 'lots');
    expect(editor.querySelector('[data-budget-problem]')?.textContent).toBe(
      'Give every limit as dollars above 0, like 40 or 12.50.',
    );
    await type(input(c, 'dailyTrigger'), '20');
    await type(input(c, 'dailyHard'), '10');
    expect(editor.querySelector('[data-budget-problem]')?.textContent).toBe(
      'The daily hard limit must not be below its trigger.',
    );
    expect(button(c, 'Save budget').disabled).toBe(true);
    // Undo puts the draft back as the daemon last said.
    await interact(() => button(c, 'Undo').click());
    expect(editor.querySelector('[data-budget-problem]')).toBeNull();
    expect(input(c, 'dailyTrigger').value).toBe('40');
    await view.unmount();
  });
});

describe('BudgetEditor · saving', () => {
  it('sends ONE login’s whole entry, made from what is in effect, never a text; the first time the zone follows as its OWN second call', async () => {
    const { view, client } = await open({
      standing: [],
      fileText: '# usage\nnote: kept\n',
      patch: (call: RecordedCall) =>
        'timeZone' in (call.body as object)
          ? held('etag-usage-3', "budgets now reset in Asia/Tokyo instead of the host's time zone")
          : applied('etag-usage-2', { timeZone: undefined }),
    });
    const c = view.container;
    expect(editorOf(c).querySelector('[data-budget-zone]')?.textContent).toContain('counted in your zone');
    await type(input(c, 'dailyTrigger'), '10');
    await press(c, 'Save budget');
    expect(patches(client.calls)).toEqual([
      { login: 'claude-personal', budget: { daily: { trigger: 10 } }, etag: 'etag-usage-1', from: null },
      // The zone call carries the etag the budget call's ANSWER left.
      { timeZone: 'Asia/Tokyo', etag: 'etag-usage-2', from: null },
    ]);
    // No text was read for a write and none was written: the old whole-text route is not called at all.
    expect(client.calls.some(call => call.route === 'PUT /v1/config/file')).toBe(false);
    // The budget is in effect; the zone alone waits, and the page says so (and Confirm confirms what it shows).
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')?.textContent).toContain(
      "waiting for your confirmation: budgets now reset in Asia/Tokyo instead of the host's time zone",
    );
    expect(client.calls.filter(call => call.route === STANDING).length).toBeGreaterThan(1);
    await view.unmount();
  });

  it('changes one login’s fields from what is in effect: the other period goes along unchanged, nothing else is sent', async () => {
    const { view, client } = await open();
    await type(input(view.container, 'dailyTrigger'), '30');
    await press(view.container, 'Save budget');
    expect(patches(client.calls)).toEqual([
      {
        login: 'claude-personal',
        budget: { daily: { trigger: 30, hard: 60 }, weekly: { trigger: 200, hard: 300 } },
        etag: 'etag-usage-1',
        // What the edit STARTED FROM: the route answers 409 when that is no longer what is in effect.
        from: { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 200, hard: 300 } },
      },
    ]);
    expect(editorOf(view.container).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    await view.unmount();
  });

  it('holds a loosening for the owner, the field goes back to what is in effect, and Confirm confirms the etag of the answer', async () => {
    const { view, client } = await open({ patch: held('etag-usage-2', 'this login may spend more each day') });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')?.textContent).toContain(
      'Saved — waiting for your confirmation: this login may spend more each day',
    );
    // The field is what is IN EFFECT again, not the raise that waits.
    expect(input(c, 'dailyHard').value).toBe('60');
    // The save bar stands down while an edit waits: Save is off.
    expect((editorOf(c).querySelector('[data-change-submit]') as HTMLButtonElement).disabled).toBe(true);

    await press(c, 'Confirm');
    expect(client.calls.filter(call => call.route === CONFIRM).map(call => call.body)).toEqual([
      { path: USAGE_FILE, etag: 'etag-usage-2' },
    ]);
    expect(editorOf(c).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    await view.unmount();
  });

  it('a lowering is in effect while another login’s raise still waits: said beside "Saved", with what waits and no value', async () => {
    const { view } = await open({
      patch: applied('etag-usage-2', {
        waiting: ['login "claude-work"’s daily hard limit in dollars goes up from 60 to 600'],
      }),
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '50');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    const beside = editorOf(c).querySelector('[data-budget-beside]')?.textContent ?? '';
    // The words come from the kernel's one function, never copied here: its sentence may change.
    expect(beside).toBe(
      savedBesideWaitingWords(['login "claude-work"’s daily hard limit in dollars goes up from 60 to 600']),
    );
    await view.unmount();
  });

  it('says what the save REPLACED of a change waiting for this login, and that the file has a problem when it has one', async () => {
    const { view } = await open({
      patch: applied('etag-usage-2', {
        replaced: ['login "claude-personal"’s weekly hard limit in dollars goes up from 300 to 500'],
        problem: true,
      }),
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-replaced]')?.textContent).toBe(
      replacedWaitingWords(['login "claude-personal"’s weekly hard limit in dollars goes up from 300 to 500']),
    );
    expect(editorOf(c).querySelector('[data-budget-file-problem]')?.textContent).toBe(FILE_PROBLEM_WORDS);
    await view.unmount();
  });

  it('a waiting value stands BESIDE its field, the field itself is what is in effect, and the replace note shows only for the login that waits', async () => {
    // The file as the owner sees it with a raise waiting: every login in effect is in it as it is, and personal's weekly hard limit is raised.
    const same = '    daily:\n      trigger: 40\n      hard: 60\n    weekly:\n      trigger: 200\n      hard: 300\n';
    const waitingText = USAGE_TEXT.replace('hard: 300', 'hard: 500').replace(
      'timeZone:',
      `  claude-work:\n${same}  codex:\n${same}timeZone:`,
    );
    const { view } = await open({ fileText: waitingText, waitingFile: true });
    const c = view.container;
    await settle();
    expect(input(c, 'weeklyHard').value).toBe('300');
    expect(editorOf(c).querySelector('[data-budget-waiting="weeklyHard"]')?.textContent).toBe('Waiting for you: $500');
    expect(editorOf(c).querySelector('[data-budget-waiting="dailyHard"]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-replaces]')?.textContent).toBe(
      'A change is waiting for this login. Keep what is in effect to take it out of the file.',
    );
    // Another login's editor says none of it: nothing waits for it.
    expect(editorOf(c, 'claude-work').querySelector('[data-budget-replaces]')).toBeNull();
    expect(editorOf(c, 'claude-work').querySelector('[data-budget-waiting]')).toBeNull();
    await view.unmount();
  });

  it('13) a raise waits and nothing is typed: "Keep $300" sends the limits in effect as the person’s word; with something typed, or nothing waiting, there is no such button', async () => {
    const waitingText = USAGE_TEXT.replace('hard: 300', 'hard: 500');
    const { view, client } = await open({ fileText: waitingText, waitingFile: true });
    const c = view.container;
    await settle();
    expect(editorOf(c).querySelector('[data-budget-keep]')?.textContent).toBe('Keep $300');
    await interact(() => (editorOf(c).querySelector('[data-budget-keep]') as HTMLButtonElement).click());
    await settle();
    expect(patches(client.calls)).toEqual([
      expect.objectContaining({
        login: 'claude-personal',
        budget: expect.objectContaining({ weekly: expect.objectContaining({ hard: 300 }) }),
      }),
    ]);
    await view.unmount();
    const typed = await open({ fileText: waitingText, waitingFile: true });
    await settle();
    await type(input(typed.view.container, 'dailyTrigger'), '41');
    expect(editorOf(typed.view.container).querySelector('[data-budget-keep]')).toBeNull();
    expect(editorOf(typed.view.container).querySelector('[data-budget-replaces]')?.textContent).toBe(
      'A change is waiting for this login. Saving replaces it.',
    );
    await typed.view.unmount();
    const none = await open({ fileText: waitingText });
    await settle();
    expect(editorOf(none.view.container).querySelector('[data-budget-keep]')).toBeNull();
    await none.view.unmount();
  });

  it('B1) Keep is ONE call about the limits: with no zone in effect and none waiting it never sends the time zone', async () => {
    const waitingText = USAGE_TEXT.replace('hard: 300', 'hard: 500').replace('timeZone: America/New_York\n', '');
    const noZone = applied('etag-usage-2', { timeZone: undefined });
    const { view, client } = await open({
      fileText: waitingText,
      waitingFile: true,
      zoneNow: () => null,
      patch: noZone,
    });
    const c = view.container;
    await settle();
    await interact(() => (editorOf(c).querySelector('[data-budget-keep]') as HTMLButtonElement).click());
    await settle();
    const sent = patches(client.calls);
    expect(sent, 'one call: the login’s limits').toHaveLength(1);
    expect(sent.some(body => 'timeZone' in body)).toBe(false);
    // The same press through "Save budget" (something typed) still sends the zone, as its own second call.
    await view.unmount();
    const typed = await open({ fileText: waitingText, waitingFile: true, zoneNow: () => null, patch: noZone });
    await settle();
    await type(input(typed.view.container, 'dailyTrigger'), '41');
    await press(typed.view.container, 'Save budget');
    expect(patches(typed.client.calls).map(body => 'timeZone' in body)).toEqual([false, true]);
    await typed.view.unmount();
  });

  it('B3) a 409 on Keep says Keep, never "what you typed" or "Save"; once nothing waits any more it does not send the person to a button that is gone', async () => {
    const waitingText = USAGE_TEXT.replace('hard: 300', 'hard: 500');
    let file: { text: string; state?: string } = { text: waitingText, state: 'pending' };
    const { view, client, live } = await open({
      fileText: waitingText,
      waitingFile: true,
      fileNow: () => file,
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
    });
    const c = view.container;
    await settle();
    await interact(() => (editorOf(c).querySelector('[data-budget-keep]') as HTMLButtonElement).click());
    await settle();
    const words = editorOf(c).querySelector('[data-budget-save="conflict"]')?.textContent ?? '';
    expect(words).toBe(
      'The budgets file changed on the machine, so nothing was saved. Check what is in effect now, then press Keep again if you still want it.',
    );
    expect(words).not.toContain('typed');
    expect(words).not.toContain('Save');
    expect(patches(client.calls), 'one send, no automatic second one').toHaveLength(1);
    // usage.yaml is deleted meanwhile and its removal waits: Keep is not offered, so the words do not send the person to it.
    file = { text: '', state: 'pending', exists: false } as never;
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'held', etag: 'etag-deleted' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-keep]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')?.textContent).toBe(
      'The budgets file changed on the machine, so nothing was saved. Check what is in effect now.',
    );
    // The waiting change goes (confirmed or taken out elsewhere): no Keep button, so no "then press Keep".
    file = { text: USAGE_TEXT, state: 'ok' };
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'applied', etag: 'etag-elsewhere' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-keep]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')?.textContent).toBe(
      'The budgets file changed on the machine, so nothing was saved. Check what is in effect now.',
    );
    await view.unmount();
  });

  it('F3) usage.yaml is gone and its removal waits: no Keep (a save would not take the removal out), the waiting value still shows', async () => {
    const { view } = await open({
      fileText: '',
      waitingFile: true,
      fileNow: () => ({ text: '', state: 'pending', exists: false }) as never,
    });
    const c = view.container;
    await settle();
    expect(editorOf(c).querySelector('[data-budget-waiting]'), 'the removal is still shown').not.toBeNull();
    expect(editorOf(c).querySelector('[data-budget-keep]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-replaces]')?.textContent ?? '').not.toContain('Keep');
    await view.unmount();
  });

  it('nothing waits: no replace note and no waiting value, whatever the file says', async () => {
    const { view } = await open({ fileText: USAGE_TEXT.replace('hard: 300', 'hard: 500') });
    await settle();
    expect(editorOf(view.container).querySelector('[data-budget-replaces]')).toBeNull();
    expect(editorOf(view.container).querySelector('[data-budget-waiting]')).toBeNull();
    await view.unmount();
  });

  it('the zone call fails after the budget was saved: the budget is said to be in effect and the zone not saved', async () => {
    const { view } = await open({
      standing: [],
      fileText: '# usage\n',
      patch: (call: RecordedCall) => {
        if ('timeZone' in (call.body as object))
          throw new DaemonCallError(409, 'config_conflict', 'usage.yaml changed since it was read');
        return applied('etag-usage-2', { timeZone: undefined });
      },
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '10');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    expect(editorOf(c).querySelector('[data-budget-zone-failed]')?.textContent).toContain(
      'The budget is in effect, but the time zone was not saved: usage.yaml changed since it was read',
    );
    await view.unmount();
  });

  it('Confirm spins while the machine confirms, confirms once on a double press, and is free again after (B5-24)', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => (release = resolve));
    const { view, client } = await open({
      patch: held('etag-usage-2', 'this login may spend more each day'),
      confirm: async () => {
        await hold;
        return { path: USAGE_FILE, confirmed: true };
      },
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    const confirm = button(c, 'Confirm');
    await interact(() => {
      confirm.click();
      confirm.click();
    });
    expect(confirm.getAttribute('aria-busy')).toBe('true');
    expect(confirm.getAttribute('aria-disabled')).toBe('true');
    expect(confirm.textContent).toBe('Confirming…');
    expect(confirm.querySelector('.kt-btn__lead')).not.toBeNull();
    await interact(async () => release());
    await settle();
    expect(client.calls.filter(call => call.route === CONFIRM)).toHaveLength(1);
    expect(editorOf(c).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    await view.unmount();
  });

  it('says when the edit it confirmed is no longer the one waiting', async () => {
    const { view } = await open({
      patch: held('etag-usage-2', 'this login may spend more each day'),
      confirm: { path: USAGE_FILE, confirmed: false },
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    await press(c, 'Confirm');
    expect(editorOf(c).querySelector('[data-budget-confirm-failed]')?.textContent).toContain(
      'no longer the one waiting',
    );
    await view.unmount();
  });

  it('says a confirm the daemon refused in the daemon’s own words', async () => {
    const { view } = await open({
      patch: held('etag-usage-2', 'this login may spend more each day'),
      confirm: refusal(403, 'step_up_required', 'this device may not confirm'),
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    await press(c, 'Confirm');
    expect(editorOf(c).querySelector('[data-budget-confirm-failed]')?.textContent).toBe('this device may not confirm');
    await view.unmount();
  });

  it('B1 c) the fields are what is IN EFFECT, never the meter’s last measurement: a lowering the meter has not seen yet stays lowered when another field is saved', async () => {
    // The meter still says weekly hard 300; the file (in effect) was lowered to 50 a moment ago.
    const { view, client } = await open({
      limitsNow: () => ({
        'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 40, hard: 50 } },
      }),
    });
    const c = view.container;
    expect(input(c, 'weeklyHard').value).toBe('50');
    await type(input(c, 'dailyHard'), '45');
    await press(c, 'Save budget');
    // The weekly limit sent along is the one in effect (50), never the stale 300, with the etag that view came with.
    expect(patches(client.calls)).toEqual([
      {
        login: 'claude-personal',
        budget: { daily: { trigger: 40, hard: 45 }, weekly: { trigger: 40, hard: 50 } },
        etag: 'etag-usage-1',
        from: { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 40, hard: 50 } },
      },
    ]);
    await view.unmount();
  });

  it('B1 409) the file moved: nothing is saved, the fields show what is in effect NOW, what was typed is kept, and nothing is sent by itself', async () => {
    let moved = false;
    const { view, client } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
      limitsNow: () =>
        moved
          ? { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 100, hard: 120 } } }
          : { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 200, hard: 300 } } },
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '50');
    moved = true;
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')?.textContent).toContain('press Save again');
    expect(input(c, 'dailyHard').value, 'what was typed stays').toBe('50');
    expect(input(c, 'weeklyHard').value, 'the others show what is in effect now').toBe('120');
    expect(patches(client.calls), 'one send, no automatic second one').toHaveLength(1);
    await view.unmount();
  });

  it('B2) a budget that is HELD and a zone call that fails: never "the budget is in effect"', async () => {
    const { view } = await open({
      standing: standing(['claude-personal', budget({ timeZoneSet: false })]),
      fileText: '# usage\n',
      waitingFile: true,
      patch: (call: RecordedCall) => {
        if ('timeZone' in (call.body as object)) throw new DaemonCallError(503, 'unavailable', 'the machine went away');
        return answer('pending', 'etag-usage-2', {
          timeZone: undefined,
          waiting: ['login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90'],
        });
      },
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    const note = editorOf(c).querySelector('[data-budget-zone-failed]')?.textContent ?? '';
    expect(note).toContain('The time zone was not saved: the machine went away');
    expect(note).not.toContain('is in effect');
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')?.textContent).toContain(
      'waiting for your confirmation',
    );
    await view.unmount();
  });

  it('the Confirm after TWO calls (a held budget, then a held zone) confirms the etag of the LAST answer', async () => {
    const { view, client } = await open({
      standing: [],
      fileText: '# usage\n',
      waitingFile: true,
      patch: (call: RecordedCall) =>
        'timeZone' in (call.body as object)
          ? held('etag-usage-3', "budgets now reset in Asia/Tokyo instead of the host's time zone")
          : answer('pending', 'etag-usage-2', {
              timeZone: undefined,
              waiting: ['login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90'],
            }),
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    await press(c, 'Confirm');
    expect(client.calls.filter(call => call.route === CONFIRM).map(call => call.body)).toEqual([
      { path: USAGE_FILE, etag: 'etag-usage-3' },
    ]);
    // The zone call went with the etag the budget call's answer left.
    expect(patches(client.calls).map(body => body['etag'])).toEqual(['etag-usage-1', 'etag-usage-2']);
    await view.unmount();
  });

  it('what waits in usage.yaml but is no login’s limit (the zone, publicFeed) is shown on the tab from the start, in the shared words', async () => {
    const { view } = await open({
      waitingFile: true,
      fileText: USAGE_TEXT.replace('America/New_York', 'Asia/Tokyo').replace('timeZone', 'publicFeed: true\ntimeZone'),
    });
    const lines = Array.from(view.container.querySelectorAll('[data-budgets-waiting] li')).map(
      item => item.textContent,
    );
    expect(lines).toEqual([
      'Time zone — Waiting for you: Asia/Tokyo',
      `Public usage feed — ${waitingValueWords(true)}`,
    ]);
    await view.unmount();
  });

  it('nothing waits: no waiting note on the tab', async () => {
    const { view } = await open();
    expect(view.container.querySelector('[data-budgets-waiting]')).toBeNull();
    await view.unmount();
  });

  it('N2) a HELD budget and a failed zone call: after the next frame nothing is said about the budget, only that the zone was not saved', async () => {
    const { view, live } = await open({
      standing: standing(['claude-personal', budget({ timeZoneSet: false })]),
      fileText: '# usage\n',
      waitingFile: true,
      patch: (call: RecordedCall) => {
        if ('timeZone' in (call.body as object)) throw new DaemonCallError(503, 'unavailable', 'the machine went away');
        return answer('pending', 'etag-usage-2', {
          timeZone: undefined,
          waiting: ['login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90'],
        });
      },
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'held', etag: 'etag-elsewhere' }));
    await settle();
    const note = editorOf(c).querySelector('[data-budget-zone-failed]')?.textContent ?? '';
    expect(note).toBe('The time zone was not saved: the machine went away');
    expect(note).not.toContain('in effect');
    await view.unmount();
  });

  it('N3) bar and zone line come from what is in effect: only the spend and the reset times are the meter’s', async () => {
    // The meter still says daily 40/60, weekly 200/300 in the file’s old zone; in effect: weekly lowered to 50 and zone Asia/Tokyo.
    const { view } = await open({
      limitsNow: () => ({
        'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 40, hard: 50 } },
      }),
    });
    const personal = editorOf(view.container);
    const weekly = personal.querySelector('[data-budget-bar="$/week"]')?.getAttribute('aria-label') ?? '';
    expect(weekly).toContain('of $40.00');
    expect(weekly).not.toContain('of $200.00');
    // The zone IN EFFECT (the view's), never the measurement's.
    expect(personal.querySelector('[data-budget-zone]')?.textContent).toContain(
      'in America/New_York (written in usage.yaml)',
    );
    await view.unmount();
  });

  it('N3) a login with no budget names the zone usage.yaml names when it has one', async () => {
    const { view } = await open({ standing: [], limitsNow: () => ({}), zoneNow: () => 'Asia/Tokyo' });
    expect(editorOf(view.container).querySelector('[data-budget-zone]')?.textContent).toContain(
      'in Asia/Tokyo (written in usage.yaml)',
    );
    await view.unmount();
  });

  it('F) after a 409 the value now in effect stands beside the field that was typed', async () => {
    let moved = false;
    const { view } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
      limitsNow: () =>
        moved
          ? { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 100, hard: 120 } } }
          : { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 200, hard: 300 } } },
    });
    const c = view.container;
    await type(input(c, 'weeklyHard'), '250');
    moved = true;
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-now="weeklyHard"]')?.textContent).toBe('Now in effect: $120');
    expect(input(c, 'weeklyHard').value).toBe('250');
    // A field that was not typed shows no such line, and typing again ends the message.
    expect(editorOf(c).querySelector('[data-budget-now="dailyHard"]')).toBeNull();
    await type(input(c, 'weeklyHard'), '251');
    expect(editorOf(c).querySelector('[data-budget-now]')).toBeNull();
    await view.unmount();
  });

  it('after a 409 no old value is called current: not before the new read is there, and not at all when it FAILS', async () => {
    let moved = false;
    let failReads = false;
    let release: () => void = () => undefined;
    let gate: Promise<void> | undefined;
    const { view } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
      standingNow: async () => {
        if (gate !== undefined) await gate;
        if (failReads) throw new Error('the daemon went away');
        return DEFAULT_STANDING;
      },
      limitsNow: () =>
        moved
          ? { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 100, hard: 120 } } }
          : { 'claude-personal': { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 200, hard: 300 } } },
    });
    const c = view.container;
    await type(input(c, 'weeklyHard'), '250');
    // The read again is SLOW: while it is not there nothing is said to be "now in effect".
    moved = true;
    gate = new Promise<void>(resolve => (release = resolve));
    await interact(() => button(c, 'Save budget').click());
    await settle();
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')).not.toBeNull();
    expect(editorOf(c).querySelector('[data-budget-now]')).toBeNull();
    release();
    await settle();
    expect(editorOf(c).querySelector('[data-budget-now="weeklyHard"]')?.textContent).toBe('Now in effect: $120');
    // A read that FAILS after a conflict: the old value is never called current, the page says it could not read.
    await type(input(c, 'weeklyHard'), '251');
    failReads = true;
    gate = undefined;
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-now]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-now-unknown]')?.textContent).toContain(
      'Could not read what is in effect now.',
    );
    await view.unmount();
  });

  it('a read that a NEWER read overtook answers what the newest says: when that one failed, the old value is not "now in effect"', async () => {
    let reads = 0;
    let armed = false;
    let release: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (release = resolve));
    const { view, live } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
      standingNow: async () => {
        if (!armed) return DEFAULT_STANDING;
        reads += 1;
        if (reads === 1) {
          await gate;
          return DEFAULT_STANDING;
        }
        throw new Error('the daemon went away');
      },
    });
    const c = view.container;
    await type(input(c, 'weeklyHard'), '250');
    armed = true;
    await interact(() => button(c, 'Save budget').click());
    await settle();
    // The conflict's read is slow; a newer read (a frame of the file) starts and FAILS before it comes back.
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-from-elsewhere' }));
    await settle();
    release();
    await settle();
    expect(editorOf(c).querySelector('[data-budget-now]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-now-unknown]')?.textContent).toContain(
      'Could not read what is in effect now.',
    );
    await view.unmount();
  });

  it('"Saving here writes yours" is not said while another zone waits for the owner', async () => {
    const { view } = await open({
      zoneNow: () => null,
      standing: standing(['claude-personal', budget({ timeZoneSet: false })]),
      waitingFile: true,
      fileText: USAGE_TEXT.replace('America/New_York', 'Asia/Tokyo'),
    });
    const line = editorOf(view.container).querySelector('[data-budget-zone]')?.textContent ?? '';
    expect(line).toContain('A time zone is waiting for you.');
    expect(line).not.toContain('Saving here writes yours');
    await view.unmount();
  });

  it('a login called "constructor" has no entry of limits, whatever the prototype holds', async () => {
    const { loginLimits, LoginIdSchema } = await import('../../../../../contract/index.ts');
    const login = LoginIdSchema.parse('claude-personal');
    expect(loginLimits({}, 'constructor')).toBeUndefined();
    expect(loginLimits({ [login]: { daily: { hard: 5 } } }, login)).toEqual({ daily: { hard: 5 } });
  });

  it('F) a REMOVAL of the zone that waits is shown on the tab from the start', async () => {
    const { view } = await open({ waitingFile: true, fileText: USAGE_TEXT.replace(/timeZone:.*\n/u, '') });
    const lines = Array.from(view.container.querySelectorAll('[data-budgets-waiting] li')).map(
      item => item.textContent,
    );
    expect(lines).toEqual(["Time zone — Waiting for you: none (this machine's own zone)"]);
    await view.unmount();
  });

  it('says a conflict plainly and saves nothing', async () => {
    const { view, client } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')?.textContent).toContain('changed on the machine');
    expect(client.calls.filter(call => call.route === CONFIRM)).toEqual([]);
    await view.unmount();
  });

  it('removes the budget when every field is emptied: the login is sent with no budget', async () => {
    const { view, client } = await open();
    const c = view.container;
    for (const key of ['dailyTrigger', 'dailyHard', 'weeklyTrigger', 'weeklyHard']) await type(input(c, key), '');
    await press(c, 'Remove budget');
    expect(patches(client.calls)).toEqual([
      {
        login: 'claude-personal',
        budget: null,
        etag: 'etag-usage-1',
        from: { daily: { trigger: 40, hard: 60 }, weekly: { trigger: 200, hard: 300 } },
      },
    ]);
    await view.unmount();
  });

  it('says a failure that is not about the file in the machine’s own words', async () => {
    const { view } = await open({ patch: refusal(503, 'daemon_unreachable', 'the studio daemon is offline') });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="failed"]')?.textContent).toBe(
      'Nothing was saved. the studio daemon is offline',
    );
    await view.unmount();
  });

  it('follows a change made elsewhere: the version in effect is read again, what waits appears beside the field, an old save’s notes go, a typed draft stays', async () => {
    let inEffect = DEFAULT_STANDING;
    let file: { text: string; state?: string } = { text: USAGE_TEXT };
    const { view, live } = await open({
      patch: applied('etag-usage-2', {
        replaced: ['login "claude-personal"’s weekly hard limit in dollars goes up from 300 to 500'],
      }),
      standingNow: () => inEffect,
      fileNow: () => file,
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-replaced]')).not.toBeNull();
    // Another device lowers the daily hard limit and a ferret's raise of the weekly one waits: the frame names usage.yaml.
    inEffect = standing(
      ['claude-personal', budget({ daily: period({ trigger: 30, hard: 45 }) })],
      ['claude-work', WORK_BUDGET],
      ['codex', CODEX_BUDGET],
    );
    file = { text: USAGE_TEXT.replace('hard: 60', 'hard: 45').replace('hard: 300', 'hard: 500'), state: 'pending' };
    await type(input(c, 'weeklyTrigger'), '150');
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'held', etag: 'etag-from-elsewhere' }));
    await settle();
    // The old save's notes are gone and the page says what waits; the draft the person was typing is still theirs.
    expect(editorOf(c).querySelector('[data-budget-replaced]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-waiting="weeklyHard"]')?.textContent).toBe('Waiting for you: $500');
    expect(input(c, 'weeklyTrigger').value).toBe('150');
    expect(input(c, 'dailyHard').value).toBe('45');
    // A frame of another file, or of another plugin, changes nothing.
    const before = editorOf(c).innerHTML;
    await interact(() => live.emit({ plugin: 'usage', path: 'other.yaml', state: 'held', etag: 'x' }));
    await interact(() => live.emit({ plugin: 'runtimes', path: USAGE_FILE, state: 'held', etag: 'x' }));
    await settle();
    expect(editorOf(c).innerHTML).toBe(before);
    await view.unmount();
  });

  it('a CONFIRM elsewhere sends a frame with the SAME etag as this panel’s own held save: the page reads again, shows the value in effect, no waiting mark, no Confirm', async () => {
    let inEffect = DEFAULT_STANDING;
    let file: { text?: string; state?: string; etag?: string } = {
      text: USAGE_TEXT.replace('hard: 60', 'hard: 90'),
      state: 'pending',
      etag: 'etag-usage-2',
    };
    const { view, live } = await open({
      patch: held('etag-usage-2', 'this login may spend more each day'),
      standingNow: () => inEffect,
      fileNow: () => file,
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')).not.toBeNull();
    expect(editorOf(c).querySelector('[data-budget-waiting="dailyHard"]')?.textContent).toBe('Waiting for you: $90');
    expect(input(c, 'dailyHard').value).toBe('60');
    // The phone confirms it: the text does not change, so the frame carries the same etag and the file is no longer pending.
    inEffect = standing(
      ['claude-personal', budget({ daily: period({ trigger: 40, hard: 90 }) })],
      ['claude-work', WORK_BUDGET],
      ['codex', CODEX_BUDGET],
    );
    file = { text: USAGE_TEXT.replace('hard: 60', 'hard: 90'), state: 'ok', etag: 'etag-usage-2' };
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-usage-2' }));
    await settle();
    expect(input(c, 'dailyHard').value).toBe('90');
    expect(editorOf(c).querySelector('[data-budget-waiting]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')).toBeNull();
    expect(() => button(c, 'Confirm')).toThrow();
    await view.unmount();
  });

  it('the frame of this panel’s own HELD save, read again, still agrees: the waiting mark and the Confirm button stay', async () => {
    const { view, live } = await open({
      patch: held('etag-usage-2', 'this login may spend more each day'),
      fileNow: () => ({ text: USAGE_TEXT.replace('hard: 60', 'hard: 90'), state: 'pending', etag: 'etag-usage-2' }),
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'held', etag: 'etag-usage-2' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-save="pending"]')).not.toBeNull();
    expect(editorOf(c).querySelector('[data-budget-waiting="dailyHard"]')?.textContent).toBe('Waiting for you: $90');
    expect(button(c, 'Confirm')).toBeDefined();
    await view.unmount();
  });

  it('the file turns INVALID elsewhere with the same etag as this panel’s own save: the old notes go and the problem line shows', async () => {
    let file: { text?: string; state?: string; etag?: string } = { etag: 'etag-usage-2' };
    const { view, live } = await open({
      patch: applied('etag-usage-2', {
        replaced: ['login "claude-personal"’s weekly hard limit in dollars goes up from 300 to 500'],
      }),
      fileNow: () => file,
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-replaced]')).not.toBeNull();
    file = { state: 'invalid', etag: 'etag-usage-2' };
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'invalid', etag: 'etag-usage-2' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-replaced]')).toBeNull();
    expect(editorOf(c).querySelector('[data-budget-file-problem]')).not.toBeNull();
    await view.unmount();
  });

  it('“was not saved: reason” stays until the next save starts or a field is typed in: a fresh read after a 409 does not wipe it', async () => {
    const { view, live } = await open({
      patch: refusal(409, 'config_conflict', 'usage.yaml changed since it was read'),
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')).not.toBeNull();
    // The file moved (that is why it was a conflict): its frame comes and the page reads again.
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-from-elsewhere' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')).not.toBeNull();
    // The person's typed value is still theirs, and typing in a field is what ends the message.
    expect(input(c, 'dailyTrigger').value).toBe('30');
    await type(input(c, 'dailyTrigger'), '31');
    expect(editorOf(c).querySelector('[data-budget-save="conflict"]')).toBeNull();
    await view.unmount();
  });

  it('a refusal of another kind (the daemon’s own words) and a zone that was not saved are kept the same way', async () => {
    const refused = await open({ patch: refusal(503, 'daemon_unreachable', 'the studio daemon is offline') });
    await type(input(refused.view.container, 'dailyTrigger'), '30');
    await press(refused.view.container, 'Save budget');
    await interact(() =>
      refused.live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-from-elsewhere' }),
    );
    await settle();
    expect(editorOf(refused.view.container).querySelector('[data-budget-save="failed"]')?.textContent).toContain(
      'the studio daemon is offline',
    );
    await refused.view.unmount();

    const zone = await open({
      standing: [],
      fileText: '# usage\n',
      patch: (call: RecordedCall) => {
        if ('timeZone' in (call.body as object))
          throw new DaemonCallError(409, 'config_conflict', 'usage.yaml changed since it was read');
        return applied('etag-usage-2', { timeZone: undefined });
      },
    });
    await type(input(zone.view.container, 'dailyTrigger'), '10');
    await press(zone.view.container, 'Save budget');
    await interact(() =>
      zone.live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-from-elsewhere' }),
    );
    await settle();
    expect(editorOf(zone.view.container).querySelector('[data-budget-zone-failed]')).not.toBeNull();
    await zone.view.unmount();
  });

  it('the Confirm button lists EVERYTHING that waits and confirms exactly the etag of the answer it was drawn from', async () => {
    const { view, client } = await open({
      patch: held(
        'etag-usage-2',
        'login "claude-personal"’s daily hard limit in dollars goes up from 60 to 90',
        'login "claude-work"’s weekly hard limit in dollars goes up from 120 to 500',
      ),
    });
    const c = view.container;
    await type(input(c, 'dailyHard'), '90');
    await press(c, 'Save budget');
    const said = editorOf(c).querySelector('[data-budget-save="pending"]')?.textContent ?? '';
    expect(said).toContain('claude-personal');
    expect(said).toContain('claude-work');
    await press(c, 'Confirm');
    expect(client.calls.filter(call => call.route === CONFIRM).map(call => call.body)).toEqual([
      { path: USAGE_FILE, etag: 'etag-usage-2' },
    ]);
    await view.unmount();
  });

  it('what this panel’s own save wrote is not “a change made elsewhere”: its notes stay', async () => {
    const { view, live } = await open({
      fileNow: () => ({ etag: 'etag-usage-2' }),
      patch: applied('etag-usage-2', {
        replaced: ['login "claude-personal"’s weekly hard limit in dollars goes up from 300 to 500'],
      }),
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    await interact(() => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-usage-2' }));
    await settle();
    expect(editorOf(c).querySelector('[data-budget-replaced]')).not.toBeNull();
    await view.unmount();
  });

  it('a file that does not check says so (from its state, not from its text), and a readable text in a file that is only “ok” shows no waiting value', async () => {
    const broken = await open({ waitingFile: false, fileNow: () => ({ state: 'invalid' }) });
    await settle();
    expect(editorOf(broken.view.container).querySelector('[data-budget-file-problem]')).not.toBeNull();
    await broken.view.unmount();
    // The text names a raise, but the file is not "pending": nothing waits and nothing can be confirmed.
    const ok = await open({ fileText: USAGE_TEXT.replace('hard: 300', 'hard: 500'), fileNow: () => ({ state: 'ok' }) });
    await settle();
    expect(editorOf(ok.view.container).querySelector('[data-budget-waiting]')).toBeNull();
    expect(editorOf(ok.view.container).querySelector('[data-budget-file-problem]')).toBeNull();
    await ok.view.unmount();
  });

  it('on the real host view: two frames close together, and a background read that fails, never empty the panel or lose what was typed; only the newest read counts', async () => {
    let inEffect = DEFAULT_STANDING;
    let failing = false;
    const { view, live } = await open({
      standingNow: () => {
        if (failing) throw new DaemonCallError(503, 'daemon_unreachable', 'the studio daemon is offline');
        return inEffect;
      },
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger', 'claude-work'), '7');
    await type(input(c, 'weeklyHard'), '250');
    const frame = () => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'etag-from-elsewhere' });
    // 1) the background read fails twice in a row: the editors stay, the typed fields stay, no "could not load".
    failing = true;
    await interact(async () => {
      frame();
      frame();
    });
    await settle();
    expect(c.querySelector('[data-budgets-failed]')).toBeNull();
    expect(input(c, 'dailyTrigger', 'claude-work').value).toBe('7');
    expect(input(c, 'weeklyHard').value).toBe('250');
    // 2) the next two frames read what is in effect NOW; the page shows the newest answer, and the typed fields are still theirs.
    failing = false;
    inEffect = standing(
      ['claude-personal', budget({ daily: period({ trigger: 40, hard: 55 }) })],
      ['claude-work', WORK_BUDGET],
      ['codex', CODEX_BUDGET],
    );
    await interact(async () => {
      frame();
      frame();
    });
    await settle();
    expect(input(c, 'dailyHard').value).toBe('55');
    expect(input(c, 'dailyTrigger', 'claude-work').value).toBe('7');
    expect(input(c, 'weeklyHard').value).toBe('250');
    await view.unmount();
  });

  it('only the NEWEST read counts: an older answer that arrives last does not put old values back', async () => {
    const held: (() => void)[] = [];
    let slow = false;
    let current = DEFAULT_STANDING;
    const { view, live } = await open({
      standingNow: async () => {
        if (!slow) return current;
        // A read that STARTED before the change: it answers with the old standing, but only when it is let go.
        const old = current;
        await new Promise<void>(resolve => held.push(resolve));
        return old;
      },
    });
    const c = view.container;
    const frame = (etag: string) => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag });
    slow = true;
    await interact(async () => frame('e-first'));
    // The file then moves again and a read started now is fast and answers with the new standing.
    slow = false;
    current = standing(
      ['claude-personal', budget({ daily: period({ trigger: 40, hard: 55 }) })],
      ['claude-work', WORK_BUDGET],
      ['codex', CODEX_BUDGET],
    );
    await interact(async () => frame('e-second'));
    await settle();
    expect(input(c, 'dailyHard').value).toBe('55');
    // The old reads finish LAST: their answers are older than what is shown and are dropped.
    expect(held.length).toBeGreaterThan(0);
    for (const release of held) await interact(async () => release());
    await settle();
    expect(input(c, 'dailyHard').value).toBe('55');
    await view.unmount();
  });

  it('only the newest read of the FILE counts too: an older read that says “waiting” and lands last does not bring the mark back', async () => {
    const held: (() => void)[] = [];
    let slow = false;
    const waitingText = USAGE_TEXT.replace('hard: 300', 'hard: 500');
    const { view, live } = await open({
      fileNow: async () => {
        if (!slow) return { text: USAGE_TEXT, state: 'ok' };
        await new Promise<void>(resolve => held.push(resolve));
        return { text: waitingText, state: 'pending' };
      },
    });
    const c = view.container;
    slow = true;
    await interact(async () => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'held', etag: 'e-first' }));
    slow = false;
    await interact(async () => live.emit({ plugin: 'usage', path: USAGE_FILE, state: 'valid', etag: 'e-second' }));
    await settle();
    for (const release of held) await interact(async () => release());
    await settle();
    expect(held.length).toBeGreaterThan(0);
    expect(editorOf(c).querySelector('[data-budget-waiting]')).toBeNull();
    await view.unmount();
  });

  it('while a save runs the fields and the buttons are off', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>(resolve => (release = resolve));
    const { view } = await open({
      patch: async () => {
        await hold;
        return applied('etag-usage-2');
      },
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await interact(() => button(c, 'Save budget').click());
    expect(input(c, 'dailyTrigger').disabled).toBe(true);
    expect(input(c, 'weeklyHard').disabled).toBe(true);
    await interact(async () => release());
    await settle();
    expect(input(c, 'dailyTrigger').disabled).toBe(false);
    await view.unmount();
  });

  it('one login’s save does not throw away what was typed for another login', async () => {
    const { view } = await open();
    const c = view.container;
    await type(input(c, 'dailyTrigger', 'claude-work'), '7');
    await type(input(c, 'weeklyHard', 'claude-work'), '99');
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="applied"]')?.textContent).toBe('In effect');
    expect(input(c, 'dailyTrigger', 'claude-work').value).toBe('7');
    expect(input(c, 'weeklyHard', 'claude-work').value).toBe('99');
    await view.unmount();
  });

  it('shows the daemon’s sentence when a write is refused as invalid (a raise over a text that is no YAML)', async () => {
    const { view } = await open({
      patch: refusal(422, 'config_invalid', 'usage.yaml does not check (a text that is no YAML); nothing was written'),
    });
    const c = view.container;
    await type(input(c, 'dailyTrigger'), '30');
    await press(c, 'Save budget');
    expect(editorOf(c).querySelector('[data-budget-save="invalid"]')?.textContent).toContain('nothing was written');
    await view.unmount();
  });
});

describe('BudgetsSettings · a login event during the first read', () => {
  /** The first read of the budgets is held; every later one answers `later` (a standing, or an Error to fail). */
  const heldFirst = (later: () => readonly BudgetStanding[]) => {
    let release: () => void = () => undefined;
    const open$ = new Promise<void>(resolve => (release = resolve));
    let asked = 0;
    return {
      standingNow: async (): Promise<readonly BudgetStanding[]> => {
        asked += 1;
        if (asked === 1) {
          await open$;
          return DEFAULT_STANDING;
        }
        return later();
      },
      asked: () => asked,
      release: async (): Promise<void> => {
        release();
        await settle();
      },
    };
  };
  const loginAdded = { loginId: 'claude-work', change: 'added' };

  it('the event read FAILS: the page does not say it failed, the first read still draws (red before: "could not load")', async () => {
    const run = heldFirst(() => {
      throw new Error('relay dropped');
    });
    const { view, live } = await open({ standingNow: run.standingNow });
    expect(run.asked()).toBe(1);
    await interact(() => live.emit(loginAdded));
    await settle();
    expect(run.asked()).toBe(2);
    await run.release();
    expect(editorOf(view.container).textContent).toContain('Spent on studio-mac only');
    await view.unmount();
  });

  it('the event read answers FIRST: its meter stands, and the older first answer never lands over it', async () => {
    const run = heldFirst(() => standing(['claude-personal', budget({ daily: period({ spentUsd: 20 }) })]));
    const { view, live } = await open({ standingNow: run.standingNow });
    await interact(() => live.emit(loginAdded));
    await settle();
    const bars = (): (string | null)[] =>
      Array.from(editorOf(view.container).querySelectorAll('[data-credential-budget] [role="img"]')).map(bar =>
        bar.getAttribute('aria-label'),
      );
    expect(bars()[0]).toBe('$20.00 of $40.00 · resets Wed');
    await run.release();
    expect(bars()[0]).toBe('$20.00 of $40.00 · resets Wed');
    await view.unmount();
  });
});
