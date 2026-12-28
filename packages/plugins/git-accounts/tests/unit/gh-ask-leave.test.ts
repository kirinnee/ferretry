import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import { GhAsksState, type GhLeave } from '../../contract/index.ts';
import { hashOf } from '../../daemon/features/gh-ask/book.ts';
import { endOf, leaveScope, longButtons, midnightAfter } from '../../daemon/features/gh-ask/leave.ts';
import { ALLOW, EVERYDAY_ASKS, everyday, NO } from '../support/gh-ask-world.ts';

/** "For 1 hour" and "For today": what a yes that lasts lets through, and everything that ends it. */

const HOUR = { ...ALLOW, choice: 'For 1 hour' } as const;
const TODAY = { ...ALLOW, choice: 'For today' } as const;
const PIN = ['issue', 'pin', '12'] as const;
const COMMENT = ['issue', 'comment', '12', '--body', 'Hello'] as const;
const MIN = 60_000;
const WAITS = { refused: expect.stringContaining('Still waiting') };
const SENT = { exitCode: 0, stdout: 'done', stderr: '' };
type World = ReturnType<typeof everyday>;

/** Asks for this command, answers it, and lets it through. */
const allowed = async (argv: readonly string[] = PIN, said: object = HOUR, by?: string) => {
  const w = everyday();
  expect(await w.gh(argv)).toEqual(WAITS);
  const ask = w.last()?.id as string;
  await w.press(ask, said, by);
  expect(await w.gh(argv)).toEqual(SENT);
  return { w, ask };
};
const labels = (w: World) => (w.raised.at(-1)?.options ?? []).map(option => option.label);
/** The question stands anew, so nothing went through. */
const asksAnew = async (w: World, argv: readonly string[] = ['issue', 'unpin', '12'], ferret?: string) => {
  const [sent, asked] = [w.sent.length, w.raised.length];
  expect(await w.gh(argv, ferret)).toEqual(WAITS);
  expect([w.sent.length, w.raised.length]).toEqual([sent, asked + 1]);
};
const book = async (w: World, ferret = 'willow') => {
  const read = await w.state.read(GhAsksState, hashOf(ferret));
  return read.ok ? (read.value?.asks ?? []) : [];
};

describe('what a yes that lasts lets through', () => {
  test('for an hour, later commands of the row go without a question; then they are asked again', async () => {
    const { w, ask } = await allowed();
    for (const argv of [['issue', 'unpin', '12'], PIN, ['label', 'create', 'garden'], ['pr', 'lock', '41']])
      expect(await w.gh(argv), argv.join(' ')).toEqual(SENT);
    expect(w.raised).toHaveLength(1);
    expect(w.audits.at(-1)).toMatchObject({
      outcome: 'succeeded',
      detail: { command: 'pr lock', consent: 'owner-yes-for-a-while', consentRef: ask },
    });
    await w.clock.advance(58 * MIN);
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
    await w.clock.advance(2 * MIN);
    await asksAnew(w);
  });

  test('today ends at midnight on this computer', async () => {
    const { w } = await allowed(PIN, TODAY);
    const pressed = w.clock.nowMs();
    await w.clock.advance(midnightAfter(pressed) - pressed - 2 * MIN);
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
    await w.clock.advance(2 * MIN);
    await asksAnew(w);
  });

  test('in the last hour of the day only the hour is offered', () => {
    const midnight = () => 100 * 3_600_000;
    expect(longButtons(98 * 3_600_000, midnight)).toEqual(['For 1 hour', 'For today']);
    expect(longButtons(99 * 3_600_000, midnight)).toEqual(['For 1 hour']);
    expect(endOf('Allow once', 5, midnight)).toBeUndefined();
    expect(endOf('For today', 5, midnight)).toBe(midnight());
    const now = new Date(2027, 0, 5, 23, 59);
    expect(midnightAfter(now.getTime())).toBe(new Date(2027, 0, 6).getTime());
  });

  test('Allow once, No and words beside a long yes let nothing later through', async () => {
    const { w } = await allowed(PIN, ALLOW);
    await asksAnew(w);
    for (const said of [NO, { ...HOUR, text: 'but only labels' }]) {
      const other = everyday();
      await other.gh(PIN);
      await other.press(other.last()?.id as string, said);
      await other.gh(PIN);
      await asksAnew(other);
      expect(other.sent).toEqual([]);
    }
  });

  test('only a paired device gives it', async () => {
    const w = everyday();
    await w.gh(PIN);
    await expect(w.press(w.last()?.id as string, HOUR, 'host')).rejects.toThrow('Ferretry app');
    await asksAnew(w);
  });

  test('the question says what the long buttons open, and who reads it', async () => {
    const w = everyday();
    await w.gh(COMMENT);
    expect(labels(w)).toEqual(['Allow once', 'No', 'For 1 hour', 'For today']);
    const input = w.raised.at(-1);
    // The number stands beside what it belongs to, in the order it is sent.
    expect(input?.why).toContain('gh issue comment\n  -R acme/app 12\n  --body');
    // Under the button itself, so that nobody has to open anything to know how far it goes.
    expect(input?.options?.[2]?.description).toBe(
      'Also what comes later in Pull requests, issues and CI in acme/app. Never approving, asking for changes, another base, deleting a branch or running again. Everybody can read what it writes at once, before you do.',
    );
    const more = input?.tabs?.[0]?.body;
    expect(more).toContain(
      'later in “Pull requests, issues and CI” in `acme/app`, without asking. Never approving, asking',
    );
    expect(more).toContain('- **For today** ends at the next midnight of the ferret’s computer.');
    checkNoticeWords(input as never);
    const own = everyday();
    own.github['/repos/acme/app'] = { default_branch: 'main', visibility: 'private', private: true };
    await own.gh(PIN);
    expect(labels(own)).toHaveLength(4);
    expect(own.raised.at(-1)?.options?.[2]?.description).toBe(
      'Also what comes later in Labels, pin and lock in acme/app.',
    );
  });
});

describe('what is asked every time', () => {
  const each: readonly (readonly string[])[] = [
    ['pr', 'review', '41', '--approve'],
    ['pr', 'review', '41', '-a', '--body', 'Good'],
    ['pr', 'review', '41', '-r', '--body', 'No'],
    ['pr', 'close', '41', '--delete-branch'],
    ['pr', 'close', '41', '-d'],
    ['pr', 'edit', '41', '--base', 'next'],
    ['pr', 'edit', '41', '-B', 'next'],
    ['run', 'rerun', '900'],
  ];
  for (const argv of each)
    test(`gh ${argv.join(' ')}: no long button, and a yes that lasts does not cover it`, async () => {
      const { w } = await allowed(COMMENT);
      await asksAnew(w, argv);
      expect(labels(w)).toEqual(['Allow once', 'No']);
    });

  test('a command of two rows, and one of another row', async () => {
    const { w } = await allowed(COMMENT);
    await asksAnew(w, ['pr', 'edit', '41', '--title', 'New', '--add-label', 'bug']);
    expect(labels(w)).toEqual(['Allow once', 'No']);
    await asksAnew(w, PIN);
  });

  test('what cannot be taken back has no long button', async () => {
    const w = everyday();
    await w.set({ ...EVERYDAY_ASKS, delete: 'ask', workflow: 'ask' });
    for (const argv of [
      ['label', 'delete', 'bug'],
      ['workflow', 'run', 'release.yml'],
    ]) {
      await w.gh(argv);
      expect(labels(w)).toEqual(['Allow once', 'No']);
    }
  });
});

describe('what ends it', () => {
  test('another ferret, and another repository, are asked', async () => {
    const { w } = await allowed();
    await asksAnew(w, PIN, 'birch');
    w.repos.push('acme/garden');
    w.github['/repos/acme/garden'] = w.github['/repos/acme/app'];
    w.github['/repos/acme/garden/issues/12'] = w.github['/repos/acme/app/issues/12'];
    await asksAnew(w, [...PIN, '-R', 'acme/garden']);
  });

  test('who can see the repository changed, before or right before the send', async () => {
    const { w } = await allowed();
    w.github['/repos/acme/app'] = { default_branch: 'main', visibility: 'private', private: true };
    await asksAnew(w);
  });

  test('a row that left Ask me, also when it comes back', async () => {
    for (const between of [
      { ...EVERYDAY_ASKS, label: 'off' },
      { ...EVERYDAY_ASKS, label: 'on' },
    ] as const) {
      const { w } = await allowed();
      await w.set(between);
      await w.clock.advance(MIN);
      await w.set(EVERYDAY_ASKS);
      expect(await book(w)).toEqual([]);
      await asksAnew(w);
      // A yes given after it came back counts.
      await w.press(w.last()?.id as string, HOUR);
      expect(await w.gh(PIN)).toEqual(SENT);
    }
  });

  test('a settings file that cannot be read ends it; another row moving does not', async () => {
    const { w } = await allowed();
    await w.set({ ...EVERYDAY_ASKS, work: 'off' });
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
    await w.set(EVERYDAY_ASKS, true);
    await w.set(EVERYDAY_ASKS);
    await asksAnew(w);
  });

  test('a row that left while the agenda was away, so its file still holds the question', async () => {
    const { w } = await allowed();
    w.agenda = false;
    await w.set({ ...EVERYDAY_ASKS, label: 'off' });
    await w.set(EVERYDAY_ASKS);
    w.agenda = true;
    expect(await book(w)).toHaveLength(1);
    await asksAnew(w);
  });

  test('a row that was turned off while the daemon was off', async () => {
    const { w } = await allowed();
    w.rules = { rows: { ...EVERYDAY_ASKS, label: 'off' }, damaged: false };
    await w.restart();
    await w.set(EVERYDAY_ASKS);
    await asksAnew(w);
  });

  test('a question that is open while its row leaves and comes back stays the same question', async () => {
    const w = everyday();
    await w.gh(PIN);
    await w.set({ ...EVERYDAY_ASKS, label: 'off' });
    await w.set(EVERYDAY_ASKS);
    expect(await w.gh(PIN)).toEqual(WAITS);
    expect(w.raised).toHaveLength(1);
  });

  test('the device that gave it was removed, or nobody can say which are paired', async () => {
    for (const devices of [['laptop'], [], undefined]) {
      const { w } = await allowed();
      w.devices = devices;
      await asksAnew(w);
    }
  });

  test('the ferret ended, or gave it back', async () => {
    const { w } = await allowed();
    await w.ended('willow');
    await asksAnew(w);
    const { w: other, ask } = await allowed();
    const list = (await other.gh(['ask'])) as { stdout: string };
    expect(list.stdout).toMatch(new RegExp(`^\\^${ask}  Allowed until .+: “Labels, pin and lock” in acme/app\n`, 'u'));
    expect(await other.gh(['ask', 'back', ask])).toMatchObject({ stdout: `^${ask} is taken back.\n` });
    await asksAnew(other);
    expect(other.log.map(each => each.detail)).toEqual([
      { ferret: 'willow', row: 'label', repo: 'acme/app', consentRef: ask, choice: 'For 1 hour' },
      { ferret: 'willow', row: 'label', repo: 'acme/app', consentRef: ask, choice: 'For 1 hour' },
    ]);
  });

  test('a restart of the daemon does not end it', async () => {
    const { w } = await allowed();
    await w.restart();
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
    expect(w.log).toHaveLength(1);
  });

  test('a clock that stands before the yes', async () => {
    const { w, ask } = await allowed();
    const answer = w.store.answers.find(each => each.ask === ask);
    (answer as { at: string }).at = new Date(w.clock.nowMs() + MIN).toISOString();
    await asksAnew(w);
  });

  test('it is looked at once more right before the send', async () => {
    const { w } = await allowed();
    const sent = w.sent.length;
    const devices = w.devices;
    let looks = 0;
    // Paired when it is first read, gone at the second look.
    Object.defineProperty(w, 'devices', { get: () => (++looks === 1 ? devices : []) });
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual({
      refused: expect.stringContaining('is over, or it was taken back'),
    });
    expect([looks, w.sent.length]).toEqual([2, sent]);
  });

  test('a refusal of today still refuses', async () => {
    const { w } = await allowed();
    expect(await w.gh(['issue', 'pin', '13'])).toEqual({ refused: expect.stringContaining('There is no issue 13') });
    w.beforeSend = () => {
      w.rules = { rows: { ...EVERYDAY_ASKS, label: 'off' }, damaged: false };
    };
    const sent = w.sent.length;
    expect(await w.gh(PIN)).toEqual({ refused: expect.any(String) });
    expect(w.sent).toHaveLength(sent);
  });
});

describe('what the page shows, and Take back', () => {
  test('every yes that stands, whose, where and until when, the one that ends first at the top; nothing else', async () => {
    const { w, ask } = await allowed(PIN, TODAY);
    const pressed = w.clock.nowMs();
    await w.gh(COMMENT, 'birch');
    const second = w.last()?.id as string;
    expect(await w.leaves()).toHaveLength(1);
    await w.press(second, HOUR);
    const lines = await w.leaves();
    expect(lines).toEqual([
      { ask: second, ferret: 'birch', name: 'birch', row: 'work', repo: 'acme/app', until: expect.any(String) },
      {
        ask,
        ferret: 'willow',
        name: 'willow',
        row: 'label',
        repo: 'acme/app',
        until: new Date(midnightAfter(pressed)).toISOString(),
      },
    ]);
    await w.clock.advance(61 * MIN);
    expect((await w.leaves()).map(line => line.ask)).toEqual([ask]);
  });

  test('Take back counts for the next command at once; the ferret is told and the log names the device', async () => {
    const { w, ask } = await allowed();
    expect(await w.takeBack(ask)).toEqual([]);
    expect(w.told.at(-1)).toEqual({
      ferret: 'willow',
      text: `The person took back what they allowed (^${ask}): what you do in “Labels, pin and lock” in acme/app is asked for again.`,
    });
    expect(w.log.at(-1)).toMatchObject({
      event: 'git-account.gh.leave-taken-back',
      actor: { kind: 'device', deviceId: 'phone' },
      detail: { consentRef: ask },
    });
    const [told, logged] = [w.told.length, w.log.length];
    // The same press again, and one on a question that is open or not there, change nothing.
    expect(await w.takeBack(ask)).toEqual([]);
    await asksAnew(w);
    const open = w.last()?.id;
    expect(await w.takeBack(open ?? '')).toEqual([]);
    expect(await w.takeBack('A999')).toEqual([]);
    expect(w.open()).toEqual([open as never]);
    expect([w.told.length, w.log.length]).toEqual([told, logged]);
  });

  test('while the agenda is off or still starting nothing is said to be taken back, and it stands when it is there again', async () => {
    const { w, ask } = await allowed();
    w.agenda = false;
    await expect(w.takeBack(ask)).rejects.toThrow('It still stands: the agenda is off or still starting. Try again.');
    w.agenda = true;
    expect((await w.leaves()).map(line => line.ask)).toEqual([ask]);
    expect(await w.takeBack(ask)).toEqual([]);
    await asksAnew(w);
  });

  test('two presses at once are one in the log, and the ferret is told once', async () => {
    const { w, ask } = await allowed();
    const [told, logged] = [w.told.length, w.log.length];
    expect(await Promise.all([w.takeBack(ask), w.takeBack(ask)])).toEqual([[], []]);
    expect(w.log).toHaveLength(logged + 1);
    expect(w.told).toHaveLength(told + 1);
  });

  test('one that could not be written down still stands: it says so, and nobody hears that it was taken back', async () => {
    const { w, ask } = await allowed();
    await w.gh(['issue', 'unpin', '12']);
    const [told, logged] = [w.told.length, w.log.length];
    const update = w.state.update;
    // As a full disk does it: the change is worked out, and then it cannot be written.
    w.state.update = (async (_file: unknown, change: (now: undefined) => unknown) => {
      await change(undefined);
      return { ok: false };
    }) as never;
    await expect(w.takeBack(ask)).rejects.toThrow('It still stands: it could not be written down. Try again.');
    expect(await w.gh(['ask', 'back', ask])).toMatchObject({
      stdout: `^${ask} is NOT taken back: it could not be written down. Try again.\n`,
    });
    w.state.update = update;
    expect([w.told.length, w.log.length]).toEqual([told, logged]);
    expect((await w.leaves()).map(line => line.ask)).toEqual([ask]);
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
  });

  test('it counts for a command that is about to be sent', async () => {
    const { w, ask } = await allowed();
    const sent = w.sent.length;
    const issue = w.github['/repos/acme/app/issues/12'];
    let reads = 0;
    let back: Promise<unknown> | undefined;
    Object.defineProperty(w.github, '/repos/acme/app/issues/12', {
      get: () => {
        // The second read is the plan right before the send.
        if (++reads !== 2) return issue;
        back = w.takeBack(ask);
        return back.then(() => issue);
      },
    });
    const answer = await w.gh(['issue', 'unpin', '12']);
    await back;
    expect(answer).toEqual({ refused: expect.stringContaining('is over, or it was taken back') });
    expect(w.sent).toHaveLength(sent);
  });

  test('a ferret reads no list and takes nothing of another back', async () => {
    const { w, ask } = await allowed();
    await expect(w.leaves('birch')).rejects.toThrow('Only the person');
    await expect(w.takeBack(ask, 'birch')).rejects.toThrow('Only the person');
    expect(await w.gh(['ask', 'back', ask], 'birch')).toMatchObject({
      stdout: `^${ask} is no question of yours about a gh command.\n`,
    });
    expect(await w.gh(['issue', 'unpin', '12'])).toEqual(SENT);
  });

  test('a file under another name shows nothing', async () => {
    const { w } = await allowed();
    const read = await w.state.read(GhAsksState, hashOf('willow'));
    if (read.ok && read.value !== undefined) await w.state.write(GhAsksState, read.value, hashOf('birch'));
    expect((await w.leaves()).map(line => line.ferret)).toEqual(['willow']);
  });

  test('a repository with a very long name is said as the one above, never cut', () => {
    const leave = { project: 'p', account: 'github-1', repo: 'x', seenBy: 'everybody', row: 'work' } as never;
    const said = leaveScope(leave, `acme/${'a'.repeat(90)}`);
    expect(said).toStartWith(
      'Also what comes later in Pull requests, issues and CI in this repository. Never approving,',
    );
    expect(said).toEndWith('before you do.');
    expect(said.length).toBeLessThanOrEqual(240);
  });

  test('what stands under the long buttons is right whenever they are pressed', async () => {
    const w = everyday();
    await w.gh(PIN);
    expect(w.raised.at(-1)?.options).toEqual([
      { label: 'Allow once' },
      { label: 'No' },
      {
        label: 'For 1 hour',
        description:
          'Also what comes later in Labels, pin and lock in acme/app. Everybody can read what it writes at once, before you do.',
      },
      {
        label: 'For today',
        // Which midnight, in words: a clock of this computer would be wrong on a device in another zone.
        description: 'The same, until midnight on the ferret’s computer.',
      },
    ]);
  });
});

describe('the file is never the leave', () => {
  const LEAVE: GhLeave = {
    project: '00000000-0000-4000-8000-000000000001',
    account: 'github-4242' as GhLeave['account'],
    repo: 'acme/app',
    seenBy: 'everybody',
    row: 'label',
  };
  const write = async (w: World, ferret: string, ask: string, leave = LEAVE) =>
    await w.state.write(
      GhAsksState,
      {
        format: 2,
        asks: [{ act: 'a'.repeat(64), identity: 'b'.repeat(64), ask, at: w.clock.nowMs(), used: false, leave }],
      },
      hashOf(ferret),
    );

  test('a file written by hand for a question nobody asked, or one that is not answered', async () => {
    const w = everyday();
    await write(w, 'willow', 'A999');
    await asksAnew(w, PIN);
    await write(w, 'willow', w.last()?.id as string);
    await asksAnew(w);
  });

  test("another ferret's yes, another row's yes and an Allow once open nothing", async () => {
    const { w, ask } = await allowed();
    await write(w, 'birch', ask);
    await asksAnew(w, PIN, 'birch');
    const { w: other, ask: work } = await allowed(COMMENT);
    await write(other, 'willow', work);
    await asksAnew(other, PIN);
    const { w: once, ask: used } = await allowed(PIN, ALLOW);
    await write(once, 'willow', used);
    await asksAnew(once);
  });

  test('a file the release before wrote (tests/fixtures/upgrade/gh-asks.v1.json) opens whole, and no leave stands in it', async () => {
    const w = everyday();
    const old = readFileSync(new URL('../fixtures/upgrade/gh-asks.v1.json', import.meta.url), 'utf8');
    w.disk.plant(GhAsksState, old, hashOf('willow'));
    expect(await book(w)).toEqual((JSON.parse(old) as { asks: never[] }).asks);
    await asksAnew(w, PIN);
    expect((await book(w)).map(each => [each.ask, each.leave?.row])).toEqual([
      ['A7', undefined],
      [w.last()?.id as string, 'label'],
    ]);
  });

  test('a file that cannot be read is no leave', async () => {
    const { w } = await allowed();
    await w.state.remove(GhAsksState, hashOf('willow'));
    await asksAnew(w);
  });
});

test('a ferret that did not wait is told how long, once, and the security log has one line', async () => {
  const w = everyday();
  await w.gh(PIN);
  await w.press(w.last()?.id as string, HOUR);
  await w.settle();
  expect(w.told).toEqual([
    {
      ferret: 'willow',
      text: expect.stringMatching(/^The person allowed it until .+“Labels, pin and lock” in acme\/app/u),
    },
  ]);
  expect(await w.gh(PIN)).toEqual(SENT);
  expect(w.log).toMatchObject([
    { actor: { kind: 'device', deviceId: 'phone' }, detail: { ferret: 'willow', choice: 'For 1 hour' } },
  ]);
});
