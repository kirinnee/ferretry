/**
 * B5-24: a button in Accounts that starts a daemon call shows a spinner on ITSELF while the call runs, stops on success
 * AND on failure, and a second press sends once. Each case holds the call open with a gate so the wait can be looked at.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { installManualClock, type ManualClock } from '@ferretry/app/testing';
import type { PasteRule } from '../../../contract/routes/index.ts';
import { CopyRulesCard } from '../../../app/features/secure-copy/copy-rules-card.tsx';
import { PhoneApprovalCard } from '../../../app/features/sign-in-approval/phone-approval-card.tsx';
import { RecipeProposalCard } from '../../../app/features/sign-in-approval/recipe-proposal-card.tsx';
import { type Mounted, interact, mount, must } from '../../support/app/dom.ts';
import { click } from '../../support/app/dom-form.ts';

const mounted: Mounted[] = [];
let clock: ManualClock;
beforeEach(() => {
  clock = installManualClock();
});
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
  clock.restore();
});

/** Longer than the 150 ms before a spinner draws. */
const PAST_SPINNER_DELAY_MS = 220;
/** Moves the page's clock; nothing really waits. */
const wait = async (ms: number): Promise<void> => {
  clock.advance(ms);
  await new Promise(resolve => setImmediate(resolve));
};

const gate = () => {
  let open = (): void => undefined;
  let fail = (_reason: unknown): void => undefined;
  const promise = new Promise<boolean>((resolve, reject) => {
    open = () => resolve(true);
    fail = reject;
  });
  return { promise, open, fail };
};

const spinners = (element: Element): number => element.querySelectorAll('[data-spinner]').length;

const RULE: PasteRule = {
  id: 'a'.repeat(32),
  from: { kind: 'command', program: 'gh' },
  to: { kind: 'terminal', program: 'vercel' },
  remaining: 1,
  used: 0,
  createdAt: '2026-08-05T09:00:00.000Z',
  createdBy: { kind: 'host' },
};

describe('Accounts: waiting actions show a spinner (B5-24)', () => {
  it('a rule Remove spins while the daemon works, sends once, and frees the button after', async () => {
    const held = gate();
    const removed: string[] = [];
    const view = await mount(
      <CopyRulesCard
        onAdd={() => true}
        onRemove={id => {
          removed.push(id);
          return held.promise;
        }}
        rules={[RULE]}
      />,
    );
    mounted.push(view);
    const remove = must(
      view.container.querySelector<HTMLButtonElement>(`[data-copy-rule="${RULE.id}"] button`),
      'Remove',
    );

    await click(remove);
    expect(remove.getAttribute('aria-disabled')).toBe('true');
    expect(spinners(remove)).toBe(0);
    await interact(() => wait(PAST_SPINNER_DELAY_MS));
    expect(spinners(remove)).toBe(1);
    expect(remove.textContent).toBe('Removing…');

    await interact(() => remove.click());
    expect(removed).toHaveLength(1);

    await interact(async () => {
      held.open();
      await held.promise;
    });
    expect(spinners(remove)).toBe(0);
    expect(remove.disabled).toBe(false);
  });

  it('a rule Remove that fails stops the spinner and says why', async () => {
    const held = gate();
    const view = await mount(<CopyRulesCard onAdd={() => true} onRemove={() => held.promise} rules={[RULE]} />);
    mounted.push(view);
    const remove = must(
      view.container.querySelector<HTMLButtonElement>(`[data-copy-rule="${RULE.id}"] button`),
      'Remove',
    );

    await click(remove);
    await interact(() => wait(PAST_SPINNER_DELAY_MS));
    expect(spinners(remove)).toBe(1);
    await interact(async () => {
      held.fail(new Error('The machine said no'));
      await held.promise.catch(() => undefined);
    });
    expect(spinners(remove)).toBe(0);
    expect(remove.disabled).toBe(false);
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('The machine said no');
  });

  it('"Not me — stop" on the phone card spins, sends once, and stops when it fails', async () => {
    const held = gate();
    let sent = 0;
    const view = await mount(
      <PhoneApprovalCard
        approval={PHONE}
        onRefuse={async () => {
          sent += 1;
          await held.promise;
        }}
      />,
    );
    mounted.push(view);
    const refuse = must(
      view.container.querySelector<HTMLButtonElement>('[data-phone-approval-refuse]'),
      'the refuse button',
    );

    await click(refuse);
    expect(refuse.getAttribute('aria-disabled')).toBe('true');
    expect(spinners(refuse)).toBe(1);
    await interact(() => refuse.click());
    expect(sent).toBe(1);
    await interact(async () => {
      held.fail(new Error('No route'));
      await held.promise.catch(() => undefined);
    });
    expect(spinners(refuse)).toBe(0);
    expect(refuse.disabled).toBe(false);
    expect(view.container.querySelector('[data-phone-approval-failure]')?.textContent).toBe('No route');
  });

  it('on a recipe proposal only the pressed answer spins, and both wait', async () => {
    const held = gate();
    const answers: string[] = [];
    const view = await mount(
      <RecipeProposalCard
        model={{
          kind: 'ready',
          signIn: 'si_0000000000000001',
          proposal: 'rp_0123456789abcdef',
          who: 'GitHub',
          place: 'github.com',
          why: 'The page changed.',
          base: undefined,
          recipe: 'Click Sign in.',
          hosts: undefined,
          steps: undefined,
          pin: 'a'.repeat(64),
        }}
        onDecide={async (_model, decision) => {
          answers.push(decision);
          await held.promise;
        }}
      />,
    );
    mounted.push(view);
    const approve = must(view.container.querySelector<HTMLButtonElement>('[data-recipe-proposal-approve]'), 'Approve');
    const decline = must(view.container.querySelector<HTMLButtonElement>('[data-recipe-proposal-decline]'), 'Decline');

    await click(approve);
    expect(spinners(approve)).toBe(1);
    expect(spinners(decline)).toBe(0);
    expect(approve.disabled).toBe(true);
    expect(decline.disabled).toBe(true);
    await interact(() => approve.click());
    expect(answers).toEqual(['approve']);
    await interact(async () => {
      held.fail(new Error('Pin changed'));
      await held.promise.catch(() => undefined);
    });
    expect(spinners(approve)).toBe(0);
    expect(approve.disabled).toBe(false);
    expect(view.container.querySelector('[data-recipe-proposal-refused]')?.textContent).toBe('Pin changed');
  });
});

const PHONE = {
  id: `pa_${'0'.repeat(23)}1`,
  sessionId: 'mvwxxxhv-11b529cb',
  agentName: 'lizzette',
  surface: 'browser',
  origin: 'https://company.okta.com',
  signIn: 'si_0123456789abcdef',
  account: { id: 'CLICKUP', label: 'ClickUp' },
  username: 'a@gmail.com',
  via: { id: 'OKTA', label: 'Okta' },
  raisedAt: '2026-10-31T14:02:00.000Z',
  expiresAt: '2099-10-31T14:04:00.000Z',
  state: 'waiting',
  number: { value: '42', from: 'okta', direction: 'tap-on-phone', readAt: '2026-10-31T14:02:00.000Z' },
} as unknown as Parameters<typeof PhoneApprovalCard>[0]['approval'];
