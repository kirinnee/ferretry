/**
 * THE ACCOUNT SWITCH ON AN ACCOUNT (W1-10): a choose-one list of Use automatically / Ask first / Never, each with one
 * plain sentence. It shows what the daemon reads, writes nothing until a row is chosen, sends exactly the one body, and a
 * refused change leaves the old choice ticked and says so in fixed words. Use automatically (W1-12) is the account's rule:
 * the daemon stages it, the shell's one prompt is asked once, bound to that stage, and the commit follows; Ask first and
 * Never ask nothing. A paused switch reads Ask first and says why.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountSwitchPanel } from '../../../app/features/accounts/account-switch.tsx';
import { SWITCH_OPTIONS } from '../../../app/lib/account-switch.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';
import { RULE_ID, STAGE_ID, stagedRule, handRule } from '../../support/app/sign-in-rule-fixtures.ts';
import { DAEMON, installShellAsk, onMachine, promptAnswers, shellAsks } from '../../support/app/shell-ask.ts';

installShellAsk();

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

/** ChoiceList's rows are native radios inside `[data-choice]` rows. */
const rows = (root: ParentNode): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[data-choice]')];
const radio = (row: HTMLElement): HTMLInputElement => must(row.querySelector<HTMLInputElement>('input'), 'radio');
const ticked = (root: ParentNode): string[] =>
  rows(root)
    .filter(row => radio(row).checked)
    .map(row => row.textContent ?? '');

interface World {
  readonly sshKey?: boolean;
  readonly current?: 'auto' | 'ask-first' | 'never';
  readonly paused?: string;
  /** Whether the rule in force makes the codes here. */
  readonly codes?: boolean;
  /** Code seeds the account keeps: the choice is offered only beside one. */
  readonly seeds?: number;
  readonly put?: (call: Call) => unknown;
  readonly stage?: (call: Call) => unknown;
}

const draw = async (world: World = {}) => {
  const seen = { current: world.current ?? 'ask-first' };
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts/switches')
      return {
        switches: { GITHUB: seen.current },
        ...(world.paused === undefined ? {} : { paused: { GITHUB: world.paused } }),
        ...(world.codes === true && seen.current === 'auto' ? { codes: { GITHUB: true } } : {}),
      };
    if (call.route === 'DELETE /v1/accounts/:id/switch/codes') {
      world = { ...world, codes: false };
      return { account: 'GITHUB', codes: false };
    }
    if (call.route === 'POST /v1/accounts/:id/switch/stage')
      return world.stage?.(call) ?? stagedRule({ fields: ['username', 'password'] });
    if (call.route === 'POST /v1/sign-in-rules/stages/:stage/commit') {
      seen.current = 'auto';
      return handRule({ id: RULE_ID as never });
    }
    if (call.route === 'DELETE /v1/sign-in-rules/stages/:stage') return { stage: STAGE_ID, dropped: true };
    if (call.route === 'PUT /v1/accounts/:id/switch')
      return world.put?.(call) ?? { switches: { GITHUB: (call.body as { switch: string }).switch } };
    throw new Error(`no answer for ${call.route}`);
  });
  const view = await mount(
    <AccountSwitchPanel
      account="GITHUB"
      client={onMachine(fake.client, DAEMON)}
      seeds={world.seeds ?? 0}
      sshKey={world.sshKey}
    />,
  );
  mounted.push(view);
  await settle();
  return {
    view,
    writes: () => fake.calls.filter(call => call.method === 'PUT'),
    routes: () => fake.calls.map(call => call.route),
  };
};

describe('the account switch on an account', () => {
  it('offers an SSH key only Ask first and Never, even when an inherited website rule reads automatic', async () => {
    const shown = await draw({ current: 'auto', sshKey: true });
    expect(rows(shown.view.container)).toHaveLength(2);
    expect(shown.view.container.textContent).not.toContain('Use automatically');
    expect(ticked(shown.view.container).join(' ')).toContain('Ask first');
    expect(shown.writes()).toEqual([]);
  });

  it('draws the three choices, each with one plain sentence, and ticks what the daemon reads', async () => {
    const shown = await draw({ current: 'never' });
    expect(rows(shown.view.container)).toHaveLength(3);
    for (const option of SWITCH_OPTIONS) {
      expect(shown.view.container.textContent).toContain(option.title);
      expect(shown.view.container.textContent).toContain(option.value);
    }
    expect(ticked(shown.view.container)).toHaveLength(1);
    expect(ticked(shown.view.container)[0]).toContain('Never');
    expect(shown.writes()).toEqual([]);
  });

  it('says in one line that only Use automatically takes the passkey, and that ferrets do not follow it yet', async () => {
    const shown = await draw();
    const note = must(shown.view.container.querySelector('[data-accounts-switch-note]'), 'note').textContent;
    expect(note).toContain('Use automatically asks for your passkey');
    expect(note).toContain('Ask first and Never never do');
    // The switch is stored only: the screen must not promise a fill that does not happen yet.
    expect(note).toContain('Saved now; ferrets start following it in a coming update');
  });

  const chooseAuto = async (shown: Awaited<ReturnType<typeof draw>>) => {
    await click(
      radio(
        must(
          rows(shown.view.container).find(row => row.textContent?.includes('Use automatically')),
          'auto row',
        ),
      ),
    );
    await settle();
  };

  it('W1-12 turns Use automatically on with ONE passkey bound to the staged rule, then commits it, and writes no switch', async () => {
    promptAnswers('yes');
    const shown = await draw();
    await chooseAuto(shown);
    expect(shellAsks()).toHaveLength(1);
    expect(shellAsks()[0]?.request).toMatchObject({ actId: 'approve-sign-in-rule', subject: STAGE_ID });
    expect(shown.routes()).toEqual([
      'GET /v1/accounts/switches',
      'POST /v1/accounts/:id/switch/stage',
      'POST /v1/sign-in-rules/stages/:stage/commit',
      'GET /v1/accounts/switches',
    ]);
    expect(shown.writes()).toEqual([]);
    expect(ticked(shown.view.container)[0]).toContain('Use automatically');
  });

  const box = (root: ParentNode): HTMLInputElement =>
    must(root.querySelector<HTMLInputElement>('[data-accounts-codes-here-box]'), 'codes box');

  it('W1-19b offers "codes made here" only beside a seed', async () => {
    const none = await draw({ seeds: 0 });
    expect(none.view.container.querySelector('[data-accounts-codes-here]')).toBeNull();
    const one = await draw({ seeds: 1 });
    expect(box(one.view.container).checked).toBe(false);
  });

  it('W1-19b carries the choice made BEFORE Use automatically into the one stage, with no second passkey', async () => {
    promptAnswers('yes');
    let body: unknown;
    const shown = await draw({
      seeds: 1,
      stage: call => {
        body = call.body;
        return stagedRule({ fields: ['username', 'password'] });
      },
    });
    await click(box(shown.view.container));
    await chooseAuto(shown);
    expect(body).toEqual({ codes: true });
    expect(shellAsks()).toHaveLength(1);
    expect(shown.writes()).toEqual([]);
  });

  it('W1-19b stages with no codes when the owner did not choose them', async () => {
    promptAnswers('yes');
    let body: unknown;
    const shown = await draw({
      seeds: 1,
      stage: call => {
        body = call.body;
        return stagedRule({ fields: ['username', 'password'] });
      },
    });
    await chooseAuto(shown);
    expect(body).toEqual({ codes: false });
  });

  it('W1-19b turns codes off with no passkey while Use automatically is on, and cannot add them back without restaging', async () => {
    const shown = await draw({ current: 'auto', seeds: 1, codes: true });
    expect(box(shown.view.container).checked).toBe(true);
    await click(box(shown.view.container));
    await settle();
    expect(shown.routes()).toContain('DELETE /v1/accounts/:id/switch/codes');
    expect(shellAsks()).toHaveLength(0);
    expect(box(shown.view.container).checked).toBe(false);
    expect(box(shown.view.container).disabled).toBe(true);
  });

  it('W1-12 commits nothing and drops the stage when the passkey is dismissed or this device has none', async () => {
    for (const answer of ['no', 'none'] as const) {
      promptAnswers(answer);
      const shown = await draw();
      await chooseAuto(shown);
      expect(shown.routes()).not.toContain('POST /v1/sign-in-rules/stages/:stage/commit');
      expect(shown.routes()).toContain('DELETE /v1/sign-in-rules/stages/:stage');
      expect(ticked(shown.view.container)[0]).toContain('Ask first');
    }
  });

  it('W1-12 says why when the daemon refuses to stage (Never, or no sign-in the owner has done twice)', async () => {
    promptAnswers('yes');
    const shown = await draw({
      current: 'never',
      stage: () => {
        throw Object.assign(new Error('x'), { status: 409, code: 'switch_is_never' });
      },
    });
    await chooseAuto(shown);
    const alert = must(shown.view.container.querySelector('[data-accounts-switch-failure]'), 'failure');
    expect(alert.textContent).toContain('set to Never');
    expect(shellAsks()).toHaveLength(0);
    expect(ticked(shown.view.container)[0]).toContain('Never');
  });

  it('W1-12 reads a paused switch as Ask first and says why', async () => {
    const shown = await draw({ paused: 'Paused: the 2FA keys changed' });
    const note = must(shown.view.container.querySelector('[data-accounts-switch-paused]'), 'paused').textContent;
    expect(note).toContain('Paused: the 2FA keys changed');
    expect(ticked(shown.view.container)[0]).toContain('Ask first');
  });

  it('turning it down asks no passkey and writes the one body', async () => {
    promptAnswers('yes');
    const shown = await draw({ current: 'never' });
    await click(
      radio(
        must(
          rows(shown.view.container).find(row => row.textContent?.includes('Ask first')),
          'ask row',
        ),
      ),
    );
    await settle();
    expect(shellAsks()).toHaveLength(0);
    expect(shown.writes()).toHaveLength(1);
    expect(shown.writes()[0]?.body).toEqual({ switch: 'ask-first' });
  });

  it('keeps the old choice ticked and says a refusal in fixed words, echoing nothing', async () => {
    const shown = await draw({
      put: () => {
        throw Object.assign(new Error('internal: token abc123'), { status: 500 });
      },
    });
    await click(
      must(
        rows(shown.view.container).find(row => row.textContent?.includes('Never')),
        'never row',
      ),
    );
    await settle();
    const alert = must(shown.view.container.querySelector('[data-accounts-switch-failure]'), 'failure');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toBe('Could not change that. Nothing changed.');
    expect(shown.view.container.textContent).not.toContain('abc123');
    expect(ticked(shown.view.container)[0]).toContain('Ask first');
  });
});
