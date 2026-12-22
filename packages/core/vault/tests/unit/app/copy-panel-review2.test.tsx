/**
 * THE SECOND REVIEW OF THE COPY PANEL (#4231), one test per blocker, each written to fail before its fix:
 *
 *   1. after press 2 only a daemon's own answer (status 400 or higher) is a refusal; everything else is "We can't tell yet";
 *   2. no "Start again" while saving, and closing the panel does not lose the result;
 *   3. a dropped run stays dropped: nothing more is sent after it;
 *   4. the 2FA tick turns off when the ticked accounts change, when a machine is picked and on Start again;
 *   5. a handle on the other machine is never looked up in this machine's list;
 *   6. the passkey prompt's id is said only for a copy with accounts, each beside its own press.
 *
 * Plus the small ones: a provider that throws at once, a very long account title, and every list of names capped at 10.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import { bundleOf, DESK, FILE, HERE, offerOf, OPEN, Refused, SEAL } from '../../support/app/copy-fixtures.ts';
import {
  buttonByText,
  click,
  openPanel,
  q,
  qa,
  settle,
  text,
  type WorldOptions,
  onFixtureClock,
} from '../../support/app/copy-world.tsx';

onFixtureClock();

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});
const open = async (options: WorldOptions = {}) => {
  const opened = await openPanel(options);
  mounted = opened.mounted;
  return opened;
};
const later = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => {
    resolve = r;
  });
  return { promise, resolve };
};

const ROWS = [
  { id: 'GITHUB', title: 'GitHub · kirin', seed: true },
  { id: 'GOOGLE', title: 'Google · kirin', seed: false },
];
const hook = (rows: unknown = ROWS) => ({ [HERE]: { 'vault.copy-accounts': { list: async () => rows } } });
const tick = async (attr: string) => await click(q(`[data-copy-row="${attr}"] input`));
const box = () => q('[data-copy-seeds] input') as HTMLInputElement | null;
const accountsSealed = (ids: string[], seeds = false, names: string[] = []) => ({
  bundle: bundleOf({ names, accounts: { ids, seeds, nonce: 'n', ciphertext: 'c' } }),
  names,
  accounts: ids,
});
const FILED = { importId: offerOf().importId, sourceDaemonId: HERE, imported: [], kept: [] };
const pick = async () => await click(q('[data-copy-machine] button'));
const press = async (n: 1 | 2) => await click(q(`[data-copy-press="${n}"] button`));

/** Accounts alone, through to the send screen. */
async function accountsToSend(ids: string[], options: WorldOptions = {}, seeds = false) {
  const world = await open({
    hooks: hook(),
    here: { [SEAL]: accountsSealed(ids, seeds), ...options.here },
    target: { [OPEN]: offerOf({ names: [] }), [FILE]: FILED, ...options.target },
    ...(options.viaButton === undefined ? {} : { viaButton: options.viaButton }),
  });
  if (options.viaButton === true) await click(q('[data-copy-open]'));
  await pick();
  for (const id of ids) await tick(id);
  if (seeds) await click(box());
  await click(buttonByText('Next'));
  return world;
}

describe('1. after press 2 only a daemon’s own answer is a refusal', () => {
  const cases: [string, unknown][] = [
    ['an answer with a field this app does not know', { ...FILED, extra: 1 }],
    [
      'a session error that is not a carrier outage',
      Object.assign(new Error('x'), { name: 'RelaySessionError', code: 4400 }),
    ],
    [
      'a device refused in the middle of the request',
      new Refused(0, 'device_refused', 'This machine no longer accepts this device.'),
    ],
  ];
  for (const [what, answer] of cases) {
    it(`${what}: “We can’t tell yet”, never “Nothing was saved”`, async () => {
      await accountsToSend(['GITHUB'], { target: { [FILE]: answer } });
      await press(1);
      await press(2);
      expect(q('[data-copy-step="unknown"]')).not.toBeNull();
      expect(text()).not.toContain('Nothing was saved. Start again');
    });
  }

  it('a real refusal from the daemon (status 400 or higher) still says its own sentence', async () => {
    await accountsToSend(['GITHUB'], {
      target: { [FILE]: new Refused(400, 'bundle_invalid', 'This copy cannot be opened here.') },
    });
    await press(1);
    await press(2);
    expect(q('[data-copy-step="stopped"]')?.textContent).toContain('This copy cannot be opened here.');
  });
});

describe('2. no Start again while saving, and closing does not lose the result', () => {
  it('Start again cannot be pressed while the save is on its way', async () => {
    const answer = later<unknown>();
    await accountsToSend(['GITHUB'], { target: { [FILE]: () => answer.promise } });
    await press(1);
    await press(2);
    expect((buttonByText('Start again') as HTMLButtonElement | null)?.disabled).toBe(true);
    answer.resolve({ ...FILED, accounts: { imported: ['GITHUB'], skipped: [] } });
    await settle();
  });

  it('closed while saving: opening it again shows that copy, not the same accounts ticked as if nothing happened', async () => {
    const answer = later<unknown>();
    const { world } = await accountsToSend(['GITHUB'], { viaButton: true, target: { [FILE]: () => answer.promise } });
    await press(1);
    await press(2);
    await click(buttonByText('Close'));
    expect(q('[data-copy-step]')).toBeNull();
    await click(q('[data-copy-open]'));
    expect(q('[data-copy-step="choose"]')).toBeNull();
    expect(q('[data-copy-step="send"]')).not.toBeNull();
    expect(text()).toContain('Saving');
    answer.resolve({ ...FILED, accounts: { imported: ['GITHUB'], skipped: [] } });
    await settle();
    expect(q('[data-copy-step="done"]')?.textContent).toContain('GitHub · kirin');
    expect(world.target.calls.filter(call => call.route === FILE)).toHaveLength(1);
    await click(buttonByText('Done'));
    await click(q('[data-copy-open]'));
    expect(q('[data-copy-step="machine"]')).not.toBeNull();
  });
});

describe('3. a dropped run stays dropped', () => {
  it('closed while press 1 waits for the other machine: this machine is never asked to lock the copy', async () => {
    const offer = later<unknown>();
    const { world } = await open({
      viaButton: true,
      here: { [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } },
      target: { [OPEN]: () => offer.promise },
    });
    await click(q('[data-copy-open]'));
    await pick();
    await tick('API_KEY');
    await click(buttonByText('Next'));
    await press(1);
    await click(buttonByText('Close'));
    offer.resolve(offerOf());
    await settle();
    expect(world.here.calls.map(call => call.route)).not.toContain(SEAL);
  });
});

describe('4. the 2FA tick turns off', () => {
  const start = async () => {
    await open({ hooks: hook([...ROWS, { id: 'BANK', title: 'Bank', seed: true }]) });
    await pick();
    await tick('GITHUB');
    await click(box());
    expect(box()?.checked).toBe(true);
  };

  it('when the ticked accounts change', async () => {
    await start();
    await tick('GITHUB');
    await tick('BANK');
    expect(box()?.checked).toBe(false);
  });

  it('when a machine is picked', async () => {
    await start();
    await click(buttonByText('Back'));
    await pick();
    expect(box()?.checked).toBe(false);
    expect((q('[data-copy-row="GITHUB"] input') as HTMLInputElement).checked).toBe(true);
  });

  it('on Start again', async () => {
    await open({
      hooks: hook(),
      here: { [SEAL]: accountsSealed(['GITHUB'], true) },
      target: { [OPEN]: offerOf({ names: [] }) },
    });
    await pick();
    await tick('GITHUB');
    await click(box());
    await click(buttonByText('Next'));
    expect(q('[data-copy-sentence]')?.textContent).toContain('2FA codes go too');
    await click(buttonByText('Start again'));
    expect(box()?.checked).toBe(false);
    await click(buttonByText('Next'));
    expect(q('[data-copy-sentence]')?.textContent).toContain('2FA codes stay behind');
  });
});

describe('5. the result never looks a target handle up in this machine’s list', () => {
  const BANKS = [
    { id: 'BANK', title: 'Bank · alice', seed: false },
    { id: 'BANK_2', title: 'Bank · bob', seed: false },
  ];

  it('names the asked accounts minus the skipped ones, and the new handle only as “saved as”', async () => {
    await open({
      hooks: hook(BANKS),
      here: { [SEAL]: accountsSealed(['BANK']) },
      target: { [OPEN]: offerOf({ names: [] }), [FILE]: { ...FILED, accounts: { imported: ['BANK_2'], skipped: [] } } },
    });
    await pick();
    await tick('BANK');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    const line = q('[data-copy-accounts]');
    expect(line?.textContent).toContain('Bank · alice');
    expect(line?.textContent).not.toContain('Bank · bob');
    expect(line?.querySelector('details')?.textContent).toContain('BANK_2');
  });

  it('a skipped account is not called copied', async () => {
    await accountsToSend(['GITHUB', 'GOOGLE'], {
      target: {
        [FILE]: {
          ...FILED,
          accounts: { imported: ['GOOGLE'], skipped: [{ id: 'GITHUB', as: 'GITHUB_2', why: 'already-here' }] },
        },
      },
      here: { [SEAL]: accountsSealed(['GITHUB', 'GOOGLE']) },
    });
    await press(1);
    await press(2);
    expect(q('[data-copy-accounts]')?.textContent).toContain('Google · kirin');
    expect(q('[data-copy-accounts]')?.textContent).not.toContain('GitHub');
    expect(q('[data-copy-skipped]')?.textContent).toContain('GitHub · kirin');
  });

  it('says 2FA codes went too only when an account that was filed has one', async () => {
    await accountsToSend(
      ['GITHUB', 'GOOGLE'],
      {
        here: { [SEAL]: accountsSealed(['GITHUB', 'GOOGLE'], true) },
        target: {
          [FILE]: {
            ...FILED,
            accounts: { imported: ['GOOGLE'], skipped: [{ id: 'GITHUB', as: 'GITHUB_2', why: 'already-here' }] },
          },
        },
      },
      true,
    );
    await press(1);
    await press(2);
    expect(q('[data-copy-accounts]')?.textContent).not.toContain('2FA codes went too');
  });

  it('says 2FA codes went too when the account that has one was filed', async () => {
    await accountsToSend(
      ['GITHUB'],
      {
        here: { [SEAL]: accountsSealed(['GITHUB'], true) },
        target: { [FILE]: { ...FILED, accounts: { imported: ['GITHUB'], skipped: [] } } },
      },
      true,
    );
    await press(1);
    await press(2);
    expect(q('[data-copy-accounts]')?.textContent).toContain('2FA codes went too');
  });

  it('part-way: copied accounts are the asked ones, not a lookup of the other machine’s handle', async () => {
    await open({
      hooks: hook(BANKS),
      here: { [SEAL]: accountsSealed(['BANK']) },
      target: {
        [OPEN]: offerOf({ names: [] }),
        [FILE]: new Refused(500, 'copy_incomplete', 'Stopped.', undefined, {
          incomplete: {
            accounts: { filed: ['BANK_2'], notConfirmed: [], skipped: [] },
            secrets: { held: [], notHeld: [], notConfirmed: [] },
          },
        }),
      },
    });
    await pick();
    await tick('BANK');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    const copied = q('[data-copy-fact="copied"]');
    expect(copied?.textContent).toContain('Bank · alice');
    expect(copied?.textContent).not.toContain('Bank · bob');
  });
});

describe('6. the passkey prompt’s id, only where it is true, beside its own press', () => {
  it('a copy of secrets alone says nothing about an id: its prompt shows none', async () => {
    await open({ here: { [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } }, target: { [OPEN]: offerOf() } });
    await pick();
    await tick('API_KEY');
    await click(buttonByText('Next'));
    expect(q('[data-copy-fingerprint]')).toBeNull();
    expect(text()).not.toMatch(/fingerprint|passkey prompt shows/iu);
  });

  it('a copy with accounts: press 1 shows the other machine’s id, press 2 shows this machine’s id', async () => {
    await accountsToSend(['GITHUB']);
    const one = q('[data-copy-press="1"] [data-copy-fingerprint]');
    const two = q('[data-copy-press="2"] [data-copy-fingerprint]');
    expect(one?.textContent).toContain(DESK);
    expect(one?.textContent).not.toContain(HERE);
    expect(two?.textContent).toContain(HERE);
    // The exact sentence the sheet's other side (access, step-up-shell.test.tsx) keeps as a literal: PROMPT_SHOWS_THIS(machine).
    expect(two?.textContent).toContain(
      `The passkey prompt on Home Desk shows this fingerprint for this machine: ${HERE}`,
    );
    expect(two?.textContent).not.toContain(DESK);
    expect(q('[data-copy-sentence]')?.textContent).not.toMatch(/fingerprint/iu);
  });
});

describe('small ones', () => {
  it('a provider that throws at once hides only the accounts part', async () => {
    await open({
      hooks: {
        [HERE]: {
          'vault.copy-accounts': {
            list: () => {
              throw new Error('boom');
            },
          },
        },
      },
    });
    await pick();
    expect(q('[data-copy-section="secrets"]')).not.toBeNull();
    expect(q('[data-copy-section="accounts"]')?.textContent).toContain('The accounts could not be listed');
  });

  it('one account with a very long title is listed with a shortened title, and the rest still are', async () => {
    await open({ hooks: hook([...ROWS, { id: 'LONG', title: 'x'.repeat(339), seed: false }]) });
    await pick();
    expect(qa('[data-copy-section="accounts"] [data-copy-row]').map(row => row.getAttribute('data-copy-row'))).toEqual([
      'GITHUB',
      'GOOGLE',
      'LONG',
    ]);
    const label = q('[data-copy-row="LONG"]')?.textContent ?? '';
    expect(label.length).toBeLessThanOrEqual(200);
    expect(label).toContain('…');
  });
});

describe('every list of names shows 10, then “and N more” and a “Show all” button', () => {
  const many = Array.from({ length: 25 }, (_, index) => `BULK_${String(index).padStart(2, '0')}`);

  it('done: the copied secrets', async () => {
    await open({
      secrets: ['API_KEY'],
      here: { [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } },
      target: {
        [OPEN]: offerOf(),
        [FILE]: { importId: offerOf().importId, sourceDaemonId: HERE, imported: many, kept: [] },
      },
    });
    await pick();
    await tick('API_KEY');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    const line = q('[data-copy-copied]');
    expect(line?.textContent).toBe(`Copied: ${many.slice(0, 10).join(', ')} and 15 more Show all`);
    expect(line?.textContent).not.toContain('BULK_10');
    await click(buttonByText('Show all'));
    expect(q('[data-copy-copied]')?.textContent).toContain('BULK_24');
    expect(q('[data-copy-copied]')?.textContent).not.toContain('more');
  });

  it('part-way: a long list is cut with its count, never a short list that looks complete', async () => {
    await open({
      hooks: hook(),
      here: { [SEAL]: accountsSealed(['GITHUB'], false, ['API_KEY']) },
      target: {
        [OPEN]: offerOf(),
        [FILE]: new Refused(500, 'copy_incomplete', 'Stopped.', undefined, {
          incomplete: {
            accounts: { filed: [], notConfirmed: [], skipped: [] },
            secrets: { held: [], notHeld: many, notConfirmed: [] },
          },
        }),
      },
    });
    await pick();
    await tick('API_KEY');
    await tick('GITHUB');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    const line = q('[data-copy-fact="not-copied"]');
    expect(line?.textContent).toBe(`Not copied: ${many.slice(0, 10).join(', ')} and 15 more Show all`);
    await click(buttonByText('Show all'));
    expect(q('[data-copy-fact="not-copied"]')?.textContent).toContain('BULK_24');
  });
});

describe('the ends, in names', () => {
  const gone = () => Object.assign(new Error('gone'), { carrier: true });
  const both = (there: unknown) => ({
    [HERE]: { 'vault.copy-accounts': { list: async () => ROWS } },
    [DESK]: { 'vault.copy-accounts': { list: async () => there } },
  });
  const lost = async (there: unknown) => {
    await open({
      hooks: both(there),
      here: { [SEAL]: accountsSealed(['GITHUB', 'GOOGLE']) },
      target: { [OPEN]: offerOf({ names: [] }), [FILE]: gone() },
    });
    await pick();
    await tick('GITHUB');
    await tick('GOOGLE');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
  };

  it('a result that says accounts were saved when none were asked for says so without a name', async () => {
    await open({
      secrets: ['API_KEY'],
      here: { [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } },
      target: {
        [OPEN]: offerOf(),
        [FILE]: { ...FILED, imported: ['API_KEY'], accounts: { imported: ['BANK'], skipped: [] } },
      },
    });
    await pick();
    await tick('API_KEY');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    expect(q('[data-copy-accounts]')?.textContent).toContain('Accounts were saved there.');
  });

  it('a copy that carried nothing says nothing was copied', async () => {
    await open({
      secrets: ['API_KEY'],
      here: { [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } },
      target: { [OPEN]: offerOf(), [FILE]: FILED },
    });
    await pick();
    await tick('API_KEY');
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    expect(q('[data-copy-result]')?.textContent).toBe('Nothing was copied.');
  });

  it('more than 10 accounts that were already there: 10 are named, the rest are counted, details say the same', async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `ACC_${String(index).padStart(2, '0')}`);
    const skipped = ids.map(id => ({ id, as: `${id}_2`, why: 'already-here' }));
    await open({
      hooks: hook(ids.map(id => ({ id, title: `Account ${id}`, seed: false }))),
      here: { [SEAL]: accountsSealed(ids) },
      target: { [OPEN]: offerOf({ names: [] }), [FILE]: { ...FILED, accounts: { imported: [], skipped } } },
    });
    await pick();
    await click(q('[data-copy-section="accounts"] input[type="checkbox"]'));
    await click(buttonByText('Next'));
    await press(1);
    await press(2);
    const line = q('[data-copy-skipped]');
    expect(line?.textContent).toContain('and 2 more');
    expect(line?.textContent).toContain('Show all');
    expect(line?.querySelector('details')?.textContent).toContain('and 2 more');
    expect(line?.querySelector('details')?.textContent).not.toContain('ACC_10');
  });

  it('a lost answer: the ticked accounts the other machine holds now', async () => {
    await lost([{ id: 'GITHUB', title: 'GitHub · kirin', seed: false }]);
    expect(q('[data-copy-readback-accounts]')?.textContent).toBe('Accounts there now: GitHub · kirin.');
  });

  it('a lost answer: none of the ticked accounts are there yet', async () => {
    await lost([]);
    expect(q('[data-copy-readback-accounts]')?.textContent).toBe('Accounts there now: none of the ticked ones.');
  });

  it('a lost answer whose accounts cannot be read says so', async () => {
    await lost('not rows');
    expect(q('[data-copy-readback-accounts]')?.textContent).toBe('Its accounts could not be read.');
  });
});

describe('an empty list says why', () => {
  it('no secrets here, and a search that matches nothing', async () => {
    await open({ secrets: [], hooks: hook([]) });
    await pick();
    expect(q('[data-copy-section="secrets"]')?.textContent).toContain('No secrets on this machine.');
    expect(q('[data-copy-section="accounts"]')?.textContent).toContain('No accounts on this machine.');
  });

  it('a search that matches nothing says so in each part', async () => {
    await open({ hooks: hook() });
    await pick();
    const search = q('input[type="search"]') as HTMLInputElement;
    const { typeInto } = await import('../../support/app/dom-form.ts');
    await typeInto(search, 'zzzz');
    expect(q('[data-copy-section="secrets"]')?.textContent).toContain('Nothing matches.');
    expect(q('[data-copy-section="accounts"]')?.textContent).toContain('Nothing matches.');
  });
});
