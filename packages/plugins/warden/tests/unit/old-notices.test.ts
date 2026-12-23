import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { closeOldNotices, type OldNoticePorts, type OldNoticeRule } from '../../daemon/lib/old-notices.ts';
import { oldNoticeRules } from '../../daemon/lib/old-notice-rules.ts';
import { proposalWords } from '../../daemon/lib/move-proposal.ts';
import type { ListedNoticesStore } from '../../daemon/lib/machine-notices.ts';
import { wardenAsks } from '../support/asks.ts';

class Listed implements ListedNoticesStore {
  readonly held = new Map<string, ReadonlySet<string>>();
  async read(ref: string): Promise<ReadonlySet<string>> {
    return this.held.get(ref) ?? new Set();
  }
  async write(ref: string, members: readonly string[]): Promise<void> {
    this.held.set(ref, new Set(members));
  }
  async forget(ref: string): Promise<void> {
    this.held.delete(ref);
  }
}

const words = { why: 'Nothing to do.', howToResolve: 'Nothing to answer.', context: '' };

/** A machine the old build left behind: a mix of notices that are over, and notices that are not. */
async function oldMachine() {
  const { asks, store } = wardenAsks();
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  // Over: an older build's per-ferret notice of a ferret that waited for a login, under its plain key.
  await agenda.notice('s1', { sourceRef: 'warden-auto-move', subject: 'S1 could not be moved: waits', ...words });
  // Over: the same, an episode's notice, whose key had a `|` and so was hashed (only its old title says what it was).
  await agenda.notice('s2', {
    sourceRef: 'warden-auto-move:exhausted|2026-12-13',
    subject: 'S2 could not be moved: waits',
    ...words,
  });
  // Over: a notice about a ferret that is gone.
  await agenda.notice('gone1', { sourceRef: 'warden:stuck', subject: 'Gone one is stuck', ...words });
  // Not over: a notice about a ferret that is live.
  await agenda.notice('s3', { sourceRef: 'warden:stuck', subject: 'S3 is stuck', ...words });
  // Not over: an ask that needs the owner, about a ferret that is gone (a task, and an approval to move it).
  await asks.raise(
    {
      kind: 'task',
      title: 'Free some disk',
      why: 'The disk is nearly full.',
      howToResolve: 'Delete something.',
      raisedBy: 'daemon',
      urgency: 2,
      about: { kind: 'ferret', ref: 'gone1' },
    },
    { requestId: 'ask-needs-the-owner', raiseKey: 'f.gone1.warden-needs' as never },
  );
  await agenda.proposeMove(
    { sessionId: 'gone1', from: 'claude-a', to: 'claude-b', trigger: 'rate_limited', episode: 'e1' },
    proposalWords(
      { sessionId: 'gone1', from: 'claude-a', to: 'claude-b', trigger: 'rate_limited', episode: 'e1' },
      'Gone one',
      'claude-a hit its usage limit',
    ),
  );
  // Not over: the one machine notice of ferrets that wait for a login.
  await agenda
    .machineNotices(new Listed())
    .raiseOrUpdate(
      'warden:auto-move-failed',
      { title: 'S3 is waiting for its login', subject: 'S3 is waiting for its login', ...words },
      ['s3'],
    );
  return { asks, store, agenda };
}

const openTitles = async (asks: AsksApiV2): Promise<readonly string[]> =>
  (await findAll(asks, { state: ['open'] })).map(row => row.title).sort((a, b) => a.localeCompare(b));

const portsOf = (
  agenda: AsksWardenAgenda,
  options: { readonly live?: ReadonlySet<string> | undefined; readonly rules?: readonly OldNoticeRule[] } = {},
): OldNoticePorts => ({
  open: async () => await agenda.openOldNotices(),
  liveFerrets: async () => ('live' in options ? options.live : new Set(['s1', 's2', 's3'])),
  close: async ids => await agenda.closeOldNotices(ids),
  nowMs: () => Date.parse('2026-12-23T18:00:00.000Z'),
  rules: options.rules ?? [],
});

describe('old notices close themselves', () => {
  it('should close what is over, count the rest, and leave an ask that needs the owner', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();
    const before = await openTitles(asks);
    should(before).have.length(7);

    // Act
    const closed = await closeOldNotices(portsOf(agenda));

    // Assert: the two auto-move notices and the one about a gone ferret are closed, four stay.
    should(closed).equal(3);
    const after = await openTitles(asks);
    should(after).have.length(4);
    should(after).containEql('Free some disk');
    should(after).containEql('S3 is stuck');
    should(after).containEql('S3 is waiting for its login');
    should(after.some(title => title.startsWith('Move Gone one'))).equal(true);
  });

  it('should keep the closed ones findable, closed by the Warden’s own reason', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();

    // Act
    await closeOldNotices(portsOf(agenda));

    // Assert
    const closedRows = await findAll(asks, { state: ['answered', 'dismissed', 'archived'] });
    should(closedRows).have.length(3);
    for (const row of closedRows) should((await asks.show(row.id))?.closeReason).equal('source-gone');
  });

  it('should do nothing the second time, and after a restart', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();
    await closeOldNotices(portsOf(agenda));
    const once = await openTitles(asks);

    // Act: a new Warden over the same Asks
    const restarted = new AsksWardenAgenda(asks, new NoticeEntries());
    const again = await closeOldNotices(portsOf(restarted));

    // Assert
    should(again).equal(0);
    should(await openTitles(asks)).eql(once);
  });

  it('should keep a notice about a ferret when the live ferrets cannot be read, and still close the replaced ones', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();

    // Act
    const closed = await closeOldNotices(portsOf(agenda, { live: undefined }));

    // Assert: only the two old auto-move notices; "Gone one is stuck" stays because nobody could say it is gone.
    should(closed).equal(2);
    should(await openTitles(asks)).containEql('Gone one is stuck');
  });

  it('should close nothing when the open notices cannot be read', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();
    const closes: string[][] = [];
    const ports: OldNoticePorts = {
      ...portsOf(agenda),
      open: async () => {
        throw new Error('Asks could not be read');
      },
      close: async ids => void closes.push([...ids]),
    };

    // Act
    const outcome = await closeOldNotices(ports).then(
      () => 'closed',
      error => (error as Error).message,
    );

    // Assert
    should(outcome).equal('Asks could not be read');
    should(closes).eql([]);
    should(await openTitles(asks)).have.length(7);
  });

  it('should close a notice a rule proves over, and keep one whose fact cannot be read', async () => {
    // Arrange
    const { asks, agenda } = await oldMachine();
    const rules: OldNoticeRule[] = [
      { matches: notice => notice.title === 'S3 is stuck', isOver: async () => undefined },
      {
        matches: notice => notice.title === 'S3 is waiting for its login',
        isOver: async () => {
          throw new Error('unreadable');
        },
      },
    ];

    // Act
    const closed = await closeOldNotices(portsOf(agenda, { rules }));

    // Assert: the unreadable and the unknown both stay
    should(closed).equal(3);
    should(await openTitles(asks)).have.length(4);
  });
});

describe('old piles by day close themselves', () => {
  const line = (day: string) => ({
    title: `Warden’s day: ${day}`,
    subject: `Warden’s day: ${day}`,
    why: 'Nothing to do.',
    howToResolve: 'Nothing to answer.',
  });

  it('should keep only the newest daily line, and the newest review-screen notice of each login', async () => {
    // Arrange
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const episodes = agenda.machineNotices(new Listed());
    for (const day of ['2026-12-21', '2026-12-22', '2026-12-23'])
      await agenda.raiseOnce(`warden:daily-line:${day}`, line(day));
    for (const [login, day] of [
      ['work', '2026-12-21'],
      ['work', '2026-12-23'],
      ['home', '2026-12-22'],
    ] as const)
      await episodes.raiseOnce(
        `warden:hooks-trust:${login}`,
        { ...line(day), title: `Codex asks you one question (${login})` },
        day,
      );
    should(await openTitles(asks)).have.length(6);

    // Act
    const closed = await closeOldNotices(
      portsOf(agenda, {
        rules: oldNoticeRules({ breakerUntilMs: async () => null, ferretRuns: async () => undefined }),
      }),
    );

    // Assert: two older daily lines and one older notice for `work` are over; the newest of each stays
    should(closed).equal(3);
    const after = await openTitles(asks);
    should(after).have.length(3);
    should(after).containEql('Warden’s day: 2026-12-23');
    should(after).containEql('Codex asks you one question (home)');
    should(after).containEql('Codex asks you one question (work)');
  });
});

describe('auto-revive notices end by a fact that was read', () => {
  const NOW = Date.parse('2026-12-23T18:00:00.000Z');
  const raiseBoth = async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.notice('s1', {
      sourceRef: 'warden-revive-breaker',
      subject: 'Auto-revive is paused',
      why: 'Nothing to do.',
      howToResolve: 'Nothing to answer.',
      context: '',
    });
    await agenda.notice('s2', {
      sourceRef: 'warden-revive-cap',
      subject: 'S2 was left stopped',
      why: 'Resume it yourself.',
      howToResolve: 'Nothing to answer.',
      context: '',
    });
    return { asks, agenda };
  };
  const pass = async (
    agenda: AsksWardenAgenda,
    facts: { readonly until: () => Promise<number | null>; readonly runs: () => Promise<boolean | undefined> },
  ) =>
    await closeOldNotices({
      ...portsOf(agenda),
      nowMs: () => NOW,
      rules: oldNoticeRules({ breakerUntilMs: facts.until, ferretRuns: facts.runs }),
    });

  it('should close the pause once its stored time has passed (or none is stored), and the stopped notice once the ferret runs again', async () => {
    const { asks, agenda } = await raiseBoth();
    should(await pass(agenda, { until: async () => NOW + 60_000, runs: async () => false })).equal(0);
    should(await openTitles(asks)).have.length(2);
    should(await pass(agenda, { until: async () => NOW - 1, runs: async () => true })).equal(2);
    should(await openTitles(asks)).have.length(0);
  });

  it('should keep both when the stored time or the ferret cannot be read', async () => {
    const { asks, agenda } = await raiseBoth();
    const closed = await pass(agenda, {
      until: async () => {
        throw new Error('the Warden’s memory is unreadable');
      },
      runs: async () => undefined,
    });
    should(closed).equal(0);
    should(await openTitles(asks)).have.length(2);
  });
});
