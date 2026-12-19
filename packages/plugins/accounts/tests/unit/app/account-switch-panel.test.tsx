/**
 * THE ACCOUNT SWITCH ON AN ACCOUNT (W1-10): a choose-one list of Use automatically / Ask first / Never, each with one
 * plain sentence. It shows what the daemon reads, writes nothing until a row is chosen, sends exactly the one body, and a
 * refused change leaves the old choice ticked and says so in fixed words. The passkey itself is the daemon's step-up, asked
 * by the client on the Use automatically write (daemon tests prove it is asked there and nowhere else).
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountSwitchPanel } from '../../../app/features/accounts/account-switch.tsx';
import {
  CODES_HERE_NEEDS_AUTO,
  CODES_HERE_PASSKEY_NOTE,
  CODES_HERE_TITLE,
  SWITCH_OPTIONS,
} from '../../../app/lib/account-switch.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';
import { type Call, fakeClient } from '../../support/app/fake-client.ts';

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
  readonly current?: 'auto' | 'ask-first' | 'never';
  /** Whether the daemon reads codes made here as on. */
  readonly codes?: boolean;
  /** Code seeds the account keeps: the pin is offered only beside one. */
  readonly seeds?: number;
  readonly put?: (call: Call) => unknown;
}

const draw = async (world: World = {}) => {
  const fake = fakeClient(call => {
    if (call.route === 'GET /v1/accounts/switches')
      return { switches: { GITHUB: world.current ?? 'ask-first' }, codesHere: { GITHUB: world.codes ?? false } };
    if (call.route === 'PUT /v1/accounts/:id/switch') {
      const body = call.body as { switch?: string; codesHere?: boolean };
      return (
        world.put?.(call) ?? {
          switches: { GITHUB: body.switch ?? world.current ?? 'ask-first' },
          codesHere: { GITHUB: body.codesHere ?? false },
        }
      );
    }
    throw new Error(`no answer for ${call.route}`);
  });
  const view = await mount(<AccountSwitchPanel account="GITHUB" client={fake.client} seeds={world.seeds ?? 0} />);
  mounted.push(view);
  await settle();
  return { view, writes: () => fake.calls.filter(call => call.method === 'PUT') };
};

describe('the account switch on an account', () => {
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

  it('writes exactly one body for the row chosen, then ticks what the daemon answered', async () => {
    const shown = await draw();
    const auto = must(
      rows(shown.view.container).find(row => row.textContent?.includes('Use automatically')),
      'auto row',
    );
    await click(radio(auto));
    await settle();
    expect(shown.writes()).toHaveLength(1);
    expect(shown.writes()[0]?.path).toBe('/v1/accounts/GITHUB/switch');
    expect(shown.writes()[0]?.body).toEqual({ switch: 'auto' });
    expect(ticked(shown.view.container)[0]).toContain('Use automatically');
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

describe('the "codes made here" pin under Use automatically', () => {
  const box = (root: ParentNode): HTMLInputElement =>
    must(root.querySelector<HTMLInputElement>('[data-accounts-codes-here-box]'), 'pin box');

  it('is not offered when the account keeps no code seed', async () => {
    const shown = await draw({ current: 'auto', seeds: 0 });
    expect(shown.view.container.querySelector('[data-accounts-codes-here]')).toBeNull();
  });

  it('is offered beside a seed, off until Use automatically is on, and says why', async () => {
    const shown = await draw({ current: 'ask-first', seeds: 1 });
    expect(box(shown.view.container).disabled).toBe(true);
    expect(must(shown.view.container.querySelector('[data-accounts-codes-here-note]'), 'note').textContent).toBe(
      CODES_HERE_NEEDS_AUTO,
    );
  });

  it('shows what the daemon reads, says it asks the passkey, and writes exactly one body to turn it on or off', async () => {
    const shown = await draw({ current: 'auto', codes: false, seeds: 2 });
    expect(box(shown.view.container).checked).toBe(false);
    expect(box(shown.view.container).disabled).toBe(false);
    expect(shown.view.container.textContent).toContain(CODES_HERE_TITLE);
    expect(must(shown.view.container.querySelector('[data-accounts-codes-here-note]'), 'note').textContent).toBe(
      CODES_HERE_PASSKEY_NOTE,
    );
    await click(box(shown.view.container));
    await settle();
    expect(shown.writes()).toHaveLength(1);
    expect(shown.writes()[0]?.body).toEqual({ codesHere: true });
    expect(box(shown.view.container).checked).toBe(true);
  });

  it('leaves the box as it was and says so in fixed words when the write is refused', async () => {
    const shown = await draw({
      current: 'auto',
      seeds: 1,
      put: () => {
        throw Object.assign(new Error('internal: token abc123'), { status: 500 });
      },
    });
    await click(box(shown.view.container));
    await settle();
    expect(box(shown.view.container).checked).toBe(false);
    expect(must(shown.view.container.querySelector('[data-accounts-switch-failure]'), 'failure').textContent).toBe(
      'Could not change that. Nothing changed.',
    );
  });
});
