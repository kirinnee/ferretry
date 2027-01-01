/**
 * THE "COPY TO ANOTHER MACHINE" PANEL, every step, drawn from the real panel over scripted machines: pick, tick, send and save,
 * and the ends (copied, part-way, not known, ran out, stopped). The run's own rules are in `copy-run.test.ts`; here is what a
 * person sees and can press.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import { fakeReachRow, installManualClock, interact } from '@ferretry/app/testing';
import {
  bundleOf,
  CIPHER_MARKER,
  DESK,
  dropped,
  FILE,
  HERE,
  LAPTOP,
  LIST,
  listOf,
  offerOf,
  OPEN,
  Refused,
  SEAL,
  stepUp,
} from '../../support/app/copy-fixtures.ts';
import { typeInto } from '../../support/app/dom-form.ts';
import {
  buttonByText,
  click,
  openPanel,
  paired,
  q,
  qa,
  SECRETS,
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

const sealedOk = { bundle: bundleOf(), names: ['API_KEY'] };
const RESULT = { importId: offerOf().importId, sourceDaemonId: HERE, imported: ['API_KEY'], kept: ['DB_PASSWORD'] };

/** Through step (a) and (b): Home Desk picked, API_KEY ticked, on the "send and save" screen. */
async function toSend(options: WorldOptions = {}) {
  const world = await open({
    ...options,
    here: { [SEAL]: sealedOk, ...options.here },
    target: { [OPEN]: offerOf(), [FILE]: RESULT, ...options.target },
  });
  await click(q('[data-copy-machine] button'));
  await click(q('[data-copy-row="API_KEY"] input'));
  await click(buttonByText('Next'));
  return world;
}

describe('(a) pick the machine', () => {
  it('lists only the paired machines other than this one, by name', async () => {
    await open();
    expect(qa('[data-copy-machine]').map(row => row.textContent)).toEqual(['Home Desk']);
    expect(text()).toContain('Only machines this device has paired are listed.');
    expect(q('input[type="text"]')).toBeNull();
  });

  it('says so, and links to where one is paired, when no other machine is paired', async () => {
    await open({ pairs: [paired(HERE, 'This laptop')] });
    expect(text()).toContain('No other machine is paired with this device.');
    expect(q('[data-copy-no-machine] a')?.getAttribute('href')).toBe('/pair');
  });

  it('leaves out a replaced pairing and tells two of one name apart', async () => {
    await open({
      pairs: [
        paired(HERE, 'This laptop'),
        paired(DESK, 'Box', { address: 'https://a.test', pairedAt: 1 }),
        paired(LAPTOP, 'Box', { address: 'https://b.test', pairedAt: 2 }),
      ],
      rows: ({ here, target }) => [
        fakeReachRow({ daemon: HERE, machine: 'This laptop', client: here }),
        fakeReachRow({ daemon: DESK, machine: 'Box', client: target }),
        fakeReachRow({ daemon: LAPTOP, machine: 'Box', client: target }),
      ],
    });
    expect(qa('[data-copy-machine]').map(row => row.textContent)).toEqual(['Box (a.test)', 'Box (b.test)']);
  });

  it('shows an offline machine with the reason, and it cannot be chosen', async () => {
    await open({
      rows: ({ here, target }) => [
        fakeReachRow({ daemon: HERE, machine: 'This laptop', client: here }),
        fakeReachRow({ daemon: DESK, machine: 'Home Desk', client: target, online: false }),
      ],
    });
    const button = q('[data-copy-machine] button') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(q('[data-copy-machine-why]')?.textContent).toBe('Offline');
  });

  it('shows a locked machine with its own Unlock, and the press unlocks that machine', async () => {
    const unlocked: string[] = [];
    await open({
      rows: ({ here, target }) => [
        fakeReachRow({ daemon: HERE, machine: 'This laptop', client: here }),
        {
          ...fakeReachRow({ daemon: DESK, machine: 'Home Desk', client: target, locked: true }),
          unlock: async () => {
            unlocked.push(DESK);
            return true;
          },
        },
      ],
    });
    expect((q('[data-copy-machine] button') as HTMLButtonElement).disabled).toBe(true);
    expect(buttonByText('Unlock')?.getAttribute('aria-label')).toBe('Unlock Home Desk');
    await click(buttonByText('Unlock'));
    expect(unlocked).toEqual([DESK]);
  });

  it('puts focus on the step heading', async () => {
    await open();
    expect(document.activeElement).toBe(q('[data-copy-heading]'));
  });
});

describe('(b) tick what to copy', () => {
  it('lists this machine’s secrets, marks one the other machine holds, and lists a sign-in with its reason, not tickable', async () => {
    await open();
    await click(q('[data-copy-machine] button'));
    expect(qa('[data-copy-section="secrets"] [data-copy-row]').map(row => row.getAttribute('data-copy-row'))).toEqual(
      SECRETS,
    );
    expect(q('[data-copy-row="DB_PASSWORD"]')?.textContent).toContain('Already there. Nothing changes there.');
    expect(q('[data-copy-row="API_KEY"]')?.textContent).not.toContain('already there');
    const signIn = q('[data-copy-row="MCP_GITHUB_0123456789ABCDEF_ACCESS"]');
    expect((signIn?.querySelector('input') as HTMLInputElement | null)?.disabled).toBe(true);
    expect(signIn?.textContent).toContain('A sign-in is not copied');
  });

  it('says it is not known when the other machine’s list cannot be read', async () => {
    await open({ target: { [LIST]: new Refused(500, 'broken', 'no') } });
    await click(q('[data-copy-machine] button'));
    expect(q('[data-copy-row="API_KEY"]')?.textContent).toContain('not known if it is there');
    expect(q('[data-copy-row="DB_PASSWORD"]')?.textContent).toContain('not known if it is there');
  });

  it('searches, selects all of what the search shows, and keeps Next off until something is ticked', async () => {
    await open();
    await click(q('[data-copy-machine] button'));
    const next = buttonByText('Next') as HTMLButtonElement;
    expect(next.disabled).toBe(true);
    expect(text()).toContain('Tick at least one thing to copy.');
    const search = q('input[type="search"]') as HTMLInputElement;
    await typeInto(search, 'db_');
    await settle();
    expect(qa('[data-copy-section="secrets"] [data-copy-row]').map(row => row.getAttribute('data-copy-row'))).toEqual([
      'DB_PASSWORD',
    ]);
    // Only a secret the other machine holds is shown: there is nothing to select, and Select all is off.
    expect((q('[data-copy-section="secrets"] h4 + label input') as HTMLInputElement).disabled).toBe(true);
    await typeInto(search, '');
    await settle();
    await click(q('[data-copy-section="secrets"] h4 + label input'));
    // Select all ticks what is new there and leaves alone what is already there.
    expect((q('[data-copy-row="API_KEY"] input') as HTMLInputElement).checked).toBe(true);
    expect((q('[data-copy-row="DB_PASSWORD"] input') as HTMLInputElement).checked).toBe(false);
    expect((buttonByText('Next') as HTMLButtonElement).disabled).toBe(false);
  });

  it('draws no Accounts part when no one provides the hook, and the secrets still copy', async () => {
    await open();
    await click(q('[data-copy-machine] button'));
    expect(q('[data-copy-section="accounts"]')).toBeNull();
  });
});

const ROWS = [
  { id: 'GITHUB', title: 'GitHub · kirin', seed: true },
  { id: 'GOOGLE', title: 'Google · kirin', seed: false },
  { id: 'DEPLOY', title: 'Deploy key', seed: false, blocked: 'ssh-key' },
  { id: 'github-octo', title: 'GitHub · octo', seed: false, blocked: 'git-account' },
];
const withAccounts = (rows: unknown = ROWS, daemon = HERE) => ({
  [daemon]: { 'vault.copy-accounts': { list: async () => rows } },
});

const tick = async (attr: string) => await click(q(`[data-copy-row="${attr}"] input`));

describe('(b) accounts, and the 2FA tick', () => {
  it('lists the accounts, an SSH key account and a Git account with their reasons and not tickable', async () => {
    await open({ hooks: withAccounts() });
    await click(q('[data-copy-machine] button'));
    expect(qa('[data-copy-section="accounts"] [data-copy-row]').map(row => row.getAttribute('data-copy-row'))).toEqual([
      'GITHUB',
      'GOOGLE',
      'DEPLOY',
      'github-octo',
    ]);
    const deploy = q('[data-copy-row="DEPLOY"]');
    expect((deploy?.querySelector('input') as HTMLInputElement | null)?.disabled).toBe(true);
    expect(deploy?.textContent).toContain('A private key never leaves its machine');
    expect(q('[data-copy-row="github-octo"]')?.textContent).toContain('Connect this Git account again');
  });

  it('draws “Copy 2FA codes too” only once a ticked account has a seed, off by default, with one line on what it means', async () => {
    await open({ hooks: withAccounts() });
    await click(q('[data-copy-machine] button'));
    expect(q('[data-copy-seeds]')).toBeNull();
    await tick('GOOGLE');
    expect(q('[data-copy-seeds]')).toBeNull();
    await tick('GITHUB');
    const seeds = q('[data-copy-seeds]');
    expect(seeds?.textContent).toContain('Copy 2FA codes too');
    expect(seeds?.textContent).toContain('Both machines can then make your login codes.');
    expect((seeds?.querySelector('input') as HTMLInputElement | null)?.checked).toBe(false);
    await tick('GITHUB');
    expect(q('[data-copy-seeds]')).toBeNull();
  });

  it('says the accounts could not be listed, and still copies secrets, when the provider’s rows are not the shape', async () => {
    await open({ hooks: withAccounts([{ id: 'GITHUB' }]) });
    await click(q('[data-copy-machine] button'));
    expect(text()).toContain('The accounts could not be listed. Secrets can still be copied.');
    await tick('API_KEY');
    expect((buttonByText('Next') as HTMLButtonElement).disabled).toBe(false);
  });

  it('asks for the passkey with a press when the accounts list wants one, and lists them after', async () => {
    let calls = 0;
    await open({
      hooks: {
        [HERE]: {
          'vault.copy-accounts': {
            list: async (read?: { pressed?: boolean }) => {
              calls += 1;
              if (read?.pressed !== true) throw stepUp();
              return ROWS;
            },
          },
        },
      },
    });
    await click(q('[data-copy-machine] button'));
    expect(q('[data-confirm-to-see]')).not.toBeNull();
    await click(q('[data-confirm-to-see] button'));
    expect(qa('[data-copy-section="accounts"] [data-copy-row]')).toHaveLength(4);
    expect(calls).toBe(2);
  });
});

describe('(c) send and save', () => {
  it('says what goes where in one sentence, keeps the machine’s id in the details, and says there are two presses', async () => {
    await toSend();
    expect(q('[data-copy-sentence]')?.textContent).toBe('Copy 1 secret to Home Desk.');
    expect(q('[data-copy-sentence]')?.textContent).not.toMatch(/fingerprint/iu);
    // A copy of secrets alone asks for the passkeys the routes ask today, and neither prompt shows an id: nothing is said of one.
    expect(q('[data-copy-fingerprint]')).toBeNull();
    expect(text()).not.toMatch(/fingerprint/iu);
    expect(q('[data-copy-steps]')?.textContent).toBe('Confirm here, then save on Home Desk.');
    expect(q('[data-copy-press="1"]')?.textContent).toContain('1. Send from this machine');
    expect(q('[data-copy-press="2"]')?.textContent).toContain('2. Save on Home Desk');
    expect((q('[data-copy-press="2"] button') as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves focus to the step heading', async () => {
    await toSend();
    expect(document.activeElement).toBe(q('[data-copy-heading]'));
    expect(q('[data-copy-heading]')?.textContent).toBe('Confirm the copy');
  });

  it('does not claim a passkey it does not ask: a copy of secrets promises none on the other machine', async () => {
    await toSend();
    expect(q('[data-copy-press="1"]')?.textContent).toContain(
      'Use your passkey. The copy is locked so only Home Desk can open it.',
    );
    expect(q('[data-copy-press="2"]')?.textContent).toContain('Saves it on Home Desk.');
    expect(q('[data-copy-press="2"]')?.textContent).not.toMatch(/passkey/iu);
    expect(q('[data-copy-heading]')?.textContent).not.toMatch(/passkeys/iu);
  });

  it('a copy with accounts says two passkeys, in normal-size words, and names both', async () => {
    await open({
      hooks: withAccounts(),
      here: {
        [SEAL]: {
          bundle: bundleOf({ accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } }),
          names: [],
          accounts: ['GITHUB'],
        },
      },
      target: { [OPEN]: offerOf({ names: [] }), [FILE]: RESULT },
    });
    await click(q('[data-copy-machine] button'));
    await tick('GITHUB');
    await click(buttonByText('Next'));
    expect(q('[data-copy-heading]')?.textContent).toBe('Confirm with two passkeys');
    expect(q('[data-copy-steps]')?.textContent).toBe('Once here, then once on Home Desk.');
    expect(q('[data-copy-steps]')?.className).not.toContain('text-meta');
    expect(q('[data-copy-press="2"]')?.textContent).toContain('Use your passkey again to save it on Home Desk.');
  });

  it('press 1 seals; press 2 then stays disabled until then, and saves on the other machine', async () => {
    const { world } = await toSend();
    await click(q('[data-copy-press="1"] button'));
    expect(world.target.calls.map(c => c.route)).toEqual([LIST, OPEN]);
    expect(world.here.calls.map(c => c.route)).toContain(SEAL);
    expect(world.target.calls.map(c => c.route)).not.toContain(FILE);
    expect(q('[data-copy-until]')?.textContent).toContain('Ready until');
    // Step 1 reads as done: a tick and "Sent", not a greyed-out button.
    expect(q('[data-copy-press="1"] button')).toBeNull();
    expect(q('[data-copy-sent]')?.textContent).toContain('Sent');
    expect(q('[data-copy-press="1"]')?.textContent).toContain('Sent and locked. Nothing is saved on Home Desk yet.');
    expect((q('[data-copy-press="2"] button') as HTMLButtonElement).disabled).toBe(false);
    await click(q('[data-copy-press="2"] button'));
    expect(world.target.calls.map(c => c.route)).toEqual([LIST, OPEN, FILE]);
  });

  it('a cancelled passkey keeps the step, says nothing was sent and until when, and a second press goes on', async () => {
    let attempt = 0;
    const { world } = await toSend({ here: { [SEAL]: () => (++attempt === 1 ? stepUp() : sealedOk) } });
    await click(q('[data-copy-press="1"] button'));
    expect(q('[data-copy-notice]')?.textContent).toContain('Passkey cancelled. Nothing was sent.');
    expect(q('[data-copy-notice]')?.getAttribute('role')).toBe('status');
    expect((q('[data-copy-press="1"] button') as HTMLButtonElement).disabled).toBe(false);
    await click(q('[data-copy-press="1"] button'));
    expect((q('[data-copy-press="2"] button') as HTMLButtonElement).disabled).toBe(false);
    expect(world.target.calls.filter(c => c.route === OPEN)).toHaveLength(1);
  });

  it('a mismatched offer stops, says so, and sends nothing to this machine', async () => {
    const { world } = await toSend({ target: { [OPEN]: offerOf({ daemonId: LAPTOP }) } });
    await click(q('[data-copy-press="1"] button'));
    expect(q('[data-copy-step="stopped"]')?.textContent).toContain('This did not come from Home Desk.');
    expect(q('[data-copy-step="stopped"]')?.textContent).toContain('Nothing was sent');
    expect(world.here.calls.map(c => c.route)).not.toContain(SEAL);
  });

  it('a mismatched bundle stops before the second press', async () => {
    const { world } = await toSend({
      here: { [SEAL]: { bundle: bundleOf({ importId: offerOf({}).importId.replace('a', 'b') }), names: ['API_KEY'] } },
    });
    await click(q('[data-copy-press="1"] button'));
    expect(q('[data-copy-step="stopped"]')?.textContent).toContain('Nothing was saved on Home Desk');
    expect(world.target.calls.map(c => c.route)).not.toContain(FILE);
  });

  it('an offer the daemon says ran out says when and offers to start again', async () => {
    await toSend({
      target: { [OPEN]: offerOf({ expiresAt: new Date(Date.now() - 1000).toISOString() }) },
      here: { [SEAL]: new Refused(400, 'offer_expired', 'This offer ran out.') },
    });
    await click(q('[data-copy-press="1"] button'));
    const step = q('[data-copy-step="stopped"]');
    expect(step?.textContent).toContain('It ran out at');
    expect(step?.textContent).toContain('Nothing was copied');
    await click(buttonByText('Start again'));
    expect(q('[data-copy-step="choose"]')).not.toBeNull();
  });
});

describe('an offer lives five minutes', () => {
  it('runs out while the person waits: the page says so at that moment and drops the sealed copy', async () => {
    // The clock is moved by hand: however slow the machine is, the offer lives its five minutes and not one more.
    const clock = installManualClock();
    try {
      const life = 5 * 60_000;
      const { world } = await toSend({
        target: { [OPEN]: offerOf({ expiresAt: new Date(Date.now() + life).toISOString() }) },
      });
      await click(q('[data-copy-press="1"] button'));
      await interact(() => clock.advance(life - 1));
      await settle();
      expect(q('[data-copy-press="2"]')).not.toBeNull();
      expect(q('[data-copy-step="stopped"]')).toBeNull();
      await interact(() => clock.advance(100));
      await settle();
      expect(q('[data-copy-step="stopped"]')?.textContent).toContain('It ran out at');
      expect(world.target.calls.map(c => c.route)).not.toContain(FILE);
      expect(buttonByText('Start again')).not.toBeNull();
    } finally {
      clock.restore();
    }
  });
});

describe('the ends', () => {
  const sendAndSave = async (options: WorldOptions = {}) => {
    const world = await toSend(options);
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    return world;
  };

  it('copied: names only — copied, kept, already there', async () => {
    await sendAndSave();
    expect(q('[data-copy-step="done"]')).not.toBeNull();
    expect(q('[data-copy-copied]')?.textContent).toBe('Copied: API_KEY');
    expect(q('[data-copy-kept]')?.textContent).toBe('Kept, already there: DB_PASSWORD');
    expect(q('[data-copy-result]')?.parentElement?.getAttribute('role')).toBe('status');
    expect(document.activeElement).toBe(q('[data-copy-heading]'));
  });

  it('copied with accounts: skipped as "already there, as X", and new accounts arrive Ask first', async () => {
    const result = {
      ...RESULT,
      accounts: { imported: ['GITHUB'], skipped: [{ id: 'GOOGLE', as: 'GOOGLE_2', why: 'already-here' }] },
    };
    await open({
      hooks: withAccounts(),
      here: {
        [SEAL]: {
          bundle: bundleOf({ accounts: { ids: ['GITHUB', 'GOOGLE'], seeds: false, nonce: 'n', ciphertext: 'c' } }),
          names: ['API_KEY'],
          accounts: ['GITHUB', 'GOOGLE'],
        },
      },
      target: { [OPEN]: offerOf(), [FILE]: result },
    });
    await click(q('[data-copy-machine] button'));
    for (const attr of ['API_KEY', 'GITHUB', 'GOOGLE']) await tick(attr);
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-accounts]')?.textContent).toContain(
      'Accounts copied: GitHub · kirin. 2FA codes stayed behind. New accounts on Home Desk ask you before a ferret uses them.',
    );
    // The title as picked; the other handle only in the details.
    expect(q('[data-copy-skipped]')?.textContent).toContain('Already there, not copied: Google · kirin');
    expect(q('[data-copy-skipped] details')?.textContent).toContain('Google · kirin is already there as GOOGLE_2.');
  });

  const PART_WAY = 'This copy stopped part-way: the secret store could not be written. Do not copy the accounts again.';
  const accountsBundle = (seeds = false) => ({
    bundle: bundleOf({ accounts: { ids: ['GITHUB'], seeds, nonce: 'n', ciphertext: 'c' } }),
    names: ['API_KEY'],
    accounts: ['GITHUB'],
  });
  /** Secrets and one account ticked, sent and saved on a machine whose store then fails part-way. */
  const partWay = async () => {
    const world = await open({
      hooks: withAccounts(),
      here: { [SEAL]: accountsBundle() },
      target: { [OPEN]: offerOf(), [FILE]: new Refused(500, 'copy_incomplete', PART_WAY) },
    });
    await click(q('[data-copy-machine] button'));
    await tick('API_KEY');
    await tick('GITHUB');
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    return world;
  };

  it('part-way: the daemon’s own sentence, in a live region, with one button that copies the secrets again', async () => {
    await partWay();
    const step = q('[data-copy-step="partway"]');
    expect(step?.querySelector('[data-copy-notice]')?.textContent).toBe(PART_WAY);
    expect(step?.querySelector('[data-copy-notice]')?.getAttribute('role')).toBe('status');
    expect(buttonByText('Copy the secrets again')).not.toBeNull();
    expect(buttonByText(/accounts again/iu)).toBeNull();
    expect(document.activeElement).toBe(q('[data-copy-heading]'));
  });

  it('“Copy the secrets again” opens a new copy with only those secrets ticked and no accounts, and sends no accounts', async () => {
    const { world } = await partWay();
    await click(buttonByText('Copy the secrets again'));
    expect(q('[data-copy-step="choose"]')).not.toBeNull();
    expect((q('[data-copy-row="API_KEY"] input') as HTMLInputElement).checked).toBe(true);
    expect((q('[data-copy-row="DB_PASSWORD"] input') as HTMLInputElement).checked).toBe(false);
    expect((q('[data-copy-row="GITHUB"] input') as HTMLInputElement).checked).toBe(false);
    expect(q('[data-copy-seeds]')).toBeNull();
    world.here.calls.length = 0;
    world.target.calls.length = 0;
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    const asked = world.here.calls.find(call => call.route === SEAL)?.body as { names: string[]; accounts?: unknown };
    expect(asked.names).toEqual(['API_KEY']);
    expect(asked.accounts).toBeUndefined();
    expect(world.target.calls.find(call => call.route === OPEN)?.body).toEqual({
      sourceDaemonId: HERE,
      names: ['API_KEY'],
    });
  });

  it('a copy of accounts alone that stops part-way offers no second copy at all: there is nothing to copy again', async () => {
    await open({
      hooks: withAccounts(),
      here: {
        [SEAL]: {
          bundle: bundleOf({ names: [], accounts: { ids: ['GITHUB'], seeds: false, nonce: 'n', ciphertext: 'c' } }),
          names: [],
          accounts: ['GITHUB'],
        },
      },
      target: { [OPEN]: offerOf({ names: [] }), [FILE]: new Refused(500, 'copy_incomplete', PART_WAY) },
    });
    await click(q('[data-copy-machine] button'));
    await tick('GITHUB');
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-step="partway"]')).not.toBeNull();
    expect(buttonByText('Copy the secrets again')).toBeNull();
  });

  const withFacts = async (incomplete: unknown) => {
    await open({
      hooks: withAccounts(),
      here: { [SEAL]: accountsBundle() },
      target: { [OPEN]: offerOf(), [FILE]: new Refused(500, 'copy_incomplete', PART_WAY, undefined, { incomplete }) },
    });
    await click(q('[data-copy-machine] button'));
    await tick('API_KEY');
    await tick('GITHUB');
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
  };
  const factLines = (): string[] => qa('[data-copy-fact]').map(line => line.textContent ?? '');

  it('part-way with facts: short lines in names, the daemon’s long sentence is not drawn', async () => {
    await withFacts({
      accounts: { filed: ['GITHUB'], notConfirmed: [], skipped: [{ id: 'GOOGLE', as: 'GOOGLE_2' }] },
      secrets: { held: [], notHeld: ['API_KEY'], notConfirmed: [] },
    });
    expect(q('[data-copy-heading]')?.textContent).toBe('Only partly copied');
    expect(factLines()).toEqual(['Copied: GitHub · kirin', 'Already there: Google · kirin', 'Not copied: API_KEY']);
    expect(text()).not.toContain('This copy stopped part-way');
    expect(text()).not.toMatch(/this machine/iu);
    expect(q('[data-copy-step="partway"] [role="status"]')).not.toBeNull();
    expect(buttonByText('Copy the secrets again')).not.toBeNull();
  });

  it('part-way: accounts that are not confirmed say so, and the secrets button stays only because it is true advice', async () => {
    await withFacts({
      accounts: { filed: [], notConfirmed: ['GITHUB'], skipped: [] },
      secrets: { held: [], notHeld: ['API_KEY'], notConfirmed: [] },
    });
    expect(factLines()).toContain('Not sure: GitHub · kirin');
    expect(text()).toContain('Look at the accounts list on Home Desk first.');
    expect(buttonByText('Copy the secrets again')).not.toBeNull();
  });

  it('part-way: when every secret is held there is no secrets button', async () => {
    await withFacts({
      accounts: { filed: ['GITHUB'], notConfirmed: [], skipped: [] },
      secrets: { held: ['API_KEY'], notHeld: [], notConfirmed: [] },
    });
    expect(factLines()).toEqual(['Copied: GitHub · kirin, API_KEY']);
    expect(buttonByText('Copy the secrets again')).toBeNull();
  });

  it('a lost answer: “Check again” reads the lists once more, sends nothing, and says what is true about trying again', async () => {
    let reads = 0;
    const { world } = await toSend({
      target: {
        [FILE]: dropped(),
        [LIST]: () => (++reads <= 2 ? listOf('DB_PASSWORD') : listOf('DB_PASSWORD', 'API_KEY')),
      },
    });
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-heading]')?.textContent).toBe('We can’t tell yet');
    expect(q('[data-copy-try-again]')?.textContent).toContain('Secrets are safe to copy again');
    expect(q('[data-copy-readback-secrets]')?.textContent).toBe('None of the ticked secrets are there.');
    await click(buttonByText('Check again'));
    await settle();
    expect(q('[data-copy-readback-secrets]')?.textContent).toBe('Secrets there: API_KEY.');
    expect(world.target.calls.filter(call => call.route === FILE)).toHaveLength(1);
  });

  it('a lost answer after press 2 says it is not known, reads the other machine’s lists, and sends nothing again', async () => {
    let reads = 0;
    const { world } = await toSend({
      target: {
        [FILE]: dropped(),
        [LIST]: () => (++reads === 1 ? listOf('DB_PASSWORD') : listOf('DB_PASSWORD', 'API_KEY')),
      },
    });
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    const step = q('[data-copy-step="unknown"]');
    expect(step?.textContent).toContain('The copy may or may not be saved.');
    expect(step?.textContent).not.toMatch(/failed|done/iu);
    expect(q('[data-copy-readback-secrets]')?.textContent).toBe('Secrets there: API_KEY.');
    expect(world.target.calls.filter(call => call.route === FILE)).toHaveLength(1);
    expect(buttonByText(/Save on/u)).toBeNull();
  });

  it('a lost answer whose read-back also fails says so', async () => {
    let reads = 0;
    await toSend({
      target: {
        [FILE]: dropped(),
        [LIST]: () => (++reads === 1 ? listOf('DB_PASSWORD') : new Refused(500, 'x', 'no')),
      },
    });
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-readback-secrets]')?.textContent).toBe('Its secrets could not be read.');
  });

  it('a cancelled passkey on the other machine keeps press 2 and says nothing was saved there', async () => {
    let attempt = 0;
    const { world } = await toSend({ target: { [FILE]: () => (++attempt === 1 ? stepUp() : RESULT) } });
    await click(q('[data-copy-press="1"] button'));
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-notice]')?.textContent).toContain('Passkey cancelled. Nothing was saved on Home Desk.');
    expect((q('[data-copy-press="2"] button') as HTMLButtonElement).disabled).toBe(false);
    await click(q('[data-copy-press="2"] button'));
    expect(q('[data-copy-step="done"]')).not.toBeNull();
    expect(world.target.calls.filter(call => call.route === FILE)).toHaveLength(2);
  });

  it('keeps the offer and the sealed copy out of storage, the address and every attribute, at every step', async () => {
    const before = window.location.href;
    await toSend();
    await click(q('[data-copy-press="1"] button'));
    const everything = (): string =>
      document.documentElement.outerHTML + JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
    for (const secret of [CIPHER_MARKER, 'BBBB', 'CCCC', 'EEEE', 'NNNN']) expect(everything()).not.toContain(secret);
    await click(q('[data-copy-press="2"] button'));
    for (const secret of [CIPHER_MARKER, 'BBBB', 'CCCC', 'EEEE', 'NNNN']) expect(everything()).not.toContain(secret);
    expect(window.location.href).toBe(before);
  });
});

describe('leaving the panel', () => {
  it('drops the offer and the sealed copy: the panel is gone and a closed panel sends nothing', async () => {
    const { world } = await open({
      viaButton: true,
      here: { [SEAL]: sealedOk },
      target: { [OPEN]: offerOf(), [FILE]: RESULT },
    });
    await click(q('[data-copy-open]'));
    await click(q('[data-copy-machine] button'));
    await click(q('[data-copy-row="API_KEY"] input'));
    await click(buttonByText('Next'));
    await click(q('[data-copy-press="1"] button'));
    await click(buttonByText('Close'));
    expect(q('[data-copy-step]')).toBeNull();
    await settle();
    expect(world.target.calls.map(call => call.route)).not.toContain(FILE);
    await click(q('[data-copy-open]'));
    expect(q('[data-copy-step="machine"]')).not.toBeNull();
  });
});
