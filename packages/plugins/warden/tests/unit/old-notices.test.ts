import { describe, it } from 'bun:test';
import should from 'should';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { closeOldNotices, type OldNoticePorts, type OldNoticeRule } from '../../daemon/lib/old-notices.ts';
import { hooksTrustAsk, hooksTrustRef } from '../../daemon/lib/hooks-trust.ts';
import { type OldNoticeFacts, oldNoticeRules } from '../../daemon/lib/old-notice-rules.ts';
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
  // The old build raised these ten days before the clean-up's clock (2026-12-23): the stub stamps from 2026-12-08.
  store.clock = 5 * 24 * 60 * 60;
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  // Over: an older build's per-ferret notice of a ferret that waited for a login, under its plain key.
  await agenda.notice('s1', {
    sourceRef: 'warden-auto-move',
    subject: 's1 could not be moved: its login hit its limit',
    ...words,
  });
  // Over: the same, an episode's notice, whose key had a `|` and so was hashed (only its old title says what it was).
  await agenda.notice('s2', {
    sourceRef: 'warden-auto-move:exhausted|2026-12-13',
    subject: 'Moving s2 failed: no other login can take it',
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

/** What the clean-up reads besides the notices: both ferrets are on the one list and nothing waits, unless a test says otherwise. */
const factsOf = (facts: Partial<OldNoticeFacts> = {}): OldNoticeFacts => ({
  listedForMove: async () => new Set(['s1', 's2', 's3']),
  waitsForLogin: async () => false,
  breakerUntilMs: async () => null,
  stillHangs: async () => true,
  ferretRuns: async () => undefined,
  ...facts,
});

const portsOf = (
  agenda: AsksWardenAgenda,
  options: { readonly live?: ReadonlySet<string> | undefined; readonly rules?: readonly OldNoticeRule[] } = {},
): OldNoticePorts => ({
  open: async () => await agenda.openOldNotices(),
  liveFerrets: async () => ('live' in options ? options.live : new Set(['s1', 's2', 's3'])),
  close: async ids => await agenda.closeOldNotices(ids),
  nowMs: () => Date.parse('2026-12-23T18:00:00.000Z'),
  rules: options.rules ?? oldNoticeRules(factsOf()),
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
    should(closed).equal(0);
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
    const closed = await closeOldNotices(portsOf(agenda, { rules: [...rules, ...oldNoticeRules(factsOf())] }));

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
        rules: oldNoticeRules(factsOf()),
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

describe('an older build’s question about Ferretry’s own Codex hooks', () => {
  it('should close: it would ask for a yes to somebody else’s hooks in Ferretry’s name; this build’s own notice stays', async () => {
    // Arrange
    const { asks, store } = wardenAsks();
    // Words an older build raised, which the stub refuses from this one.
    store.anyWords = true;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const episodes = agenda.machineNotices(new Listed());
    for (const [login, title] of [
      ['a', "Trust Ferretry's hooks in Codex? (login a)"],
      ['b', 'Codex asks you one question before it starts'],
      ['c', undefined],
    ] as const) {
      const ask = hooksTrustAsk(login);
      await episodes.raiseOnce(
        hooksTrustRef(login),
        title === undefined ? ask : { ...ask, title, subject: title },
        '2026-12-23',
      );
    }
    should(await openTitles(asks)).have.length(3);

    // Act
    const closed = await closeOldNotices(portsOf(agenda, { rules: oldNoticeRules(factsOf()) }));

    // Assert
    should(closed).equal(2);
    should(await openTitles(asks)).eql([hooksTrustAsk('c').title]);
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
      rules: oldNoticeRules(factsOf({ breakerUntilMs: facts.until, ferretRuns: facts.runs })),
    });

  it('should close the pause once its stored time has passed (or none is stored), and the stopped notice once the ferret runs again', async () => {
    const { asks, agenda } = await raiseBoth();
    should(await pass(agenda, { until: async () => NOW + 60_000, runs: async () => false })).equal(0);
    should(await openTitles(asks)).have.length(2);
    should(await pass(agenda, { until: async () => NOW - 1, runs: async () => true })).equal(2);
    should(await openTitles(asks)).have.length(0);
  });

  it('should keep the machine-wide pause although the ferret that tripped it is gone, and close the stopped notice of a gone ferret', async () => {
    const { asks, agenda } = await raiseBoth();
    const closed = await closeOldNotices({
      ...portsOf(agenda),
      liveFerrets: async () => new Set(['s9']),
      nowMs: () => NOW,
      rules: oldNoticeRules(factsOf({ breakerUntilMs: async () => NOW + 60_000, ferretRuns: async () => false })),
    });
    should(closed).equal(1);
    should(await openTitles(asks)).eql(['Auto-revive is paused']);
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

describe('an old move notice ends only on a fact that was read', () => {
  const MOVE_NOTICES = [
    's1 could not be moved: its login hit its limit',
    'Moving s2 failed: no other login can take it',
  ];
  const run = async (facts: Partial<OldNoticeFacts>) => {
    const { asks, agenda } = await oldMachine();
    const closed = await closeOldNotices(portsOf(agenda, { rules: oldNoticeRules(factsOf(facts)) }));
    return { closed, titles: await openTitles(asks) };
  };

  it('should keep the notice of a ferret that still waits and is not on the one list yet', async () => {
    // Act: only the notice about the gone ferret closes
    const { closed, titles } = await run({
      listedForMove: async () => new Set(['s3']),
      waitsForLogin: async () => true,
    });

    // Assert
    should(closed).equal(1);
    for (const title of MOVE_NOTICES) should(titles).containEql(title);
    should(titles).have.length(6);
  });

  it('should close it once the ferret is on the one list', async () => {
    const { closed, titles } = await run({
      listedForMove: async () => new Set(['s1', 's2']),
      waitsForLogin: async () => true,
    });
    should(closed).equal(3);
    for (const title of MOVE_NOTICES) should(titles).not.containEql(title);
  });

  it('should close it when the ferret works again (or is stopped), listed or not', async () => {
    const { closed, titles } = await run({ listedForMove: async () => new Set(), waitsForLogin: async () => false });
    should(closed).equal(3);
    for (const title of MOVE_NOTICES) should(titles).not.containEql(title);
  });

  it('should keep every old move notice when the list, the ferret or its limit cannot be read', async () => {
    const unread = async (): Promise<never> => {
      throw new Error('unreadable');
    };
    for (const facts of [
      { listedForMove: async () => undefined, waitsForLogin: async () => undefined },
      { listedForMove: unread, waitsForLogin: unread },
      { listedForMove: async () => new Set<string>(), waitsForLogin: async () => undefined },
    ] as Partial<OldNoticeFacts>[]) {
      // Act
      const { closed, titles } = await run(facts);

      // Assert: only the notice about the gone ferret closes, count before = 7, after = 6
      should(closed).equal(1);
      for (const title of MOVE_NOTICES) should(titles).containEql(title);
    }
  });
});

describe('the notice of a ferret that died ends when it runs again', () => {
  const ferret = 'mxko2u9z-c3d4b16d';
  const seed = async () => {
    const { asks, store } = wardenAsks();
    store.clock = 5 * 24 * 60 * 60;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.notice(ferret, { sourceRef: 'warden-lead-report.died.abc123', subject: 'Sub 2-2', ...words });
    return { asks, agenda };
  };
  const pass = async (agenda: AsksWardenAgenda, facts: Partial<OldNoticeFacts>) =>
    await closeOldNotices({
      ...portsOf(agenda, { live: new Set([ferret]) }),
      rules: oldNoticeRules(factsOf(facts)),
    });

  it('should keep the notice while the ferret is stopped or cannot be read, and close it once the ferret runs', async () => {
    const { asks, agenda } = await seed();
    should(await pass(agenda, { ferretRuns: async () => false })).equal(0);
    should(await pass(agenda, { ferretRuns: async () => undefined })).equal(0);
    should(await openTitles(asks)).containEql('Sub 2-2');
    should(await pass(agenda, { ferretRuns: async () => true })).equal(1);
    should(await openTitles(asks)).not.containEql('Sub 2-2');
  });

  it('should keep the notice of a ferret that hangs until it was read that it works again', async () => {
    const { asks } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    await agenda.notice(ferret, { sourceRef: 'warden-lead-report.unanswered.abc123', subject: 'Sub 2-2', ...words });
    const unread = async () => Promise.reject(new Error('no memory'));
    should(await pass(agenda, { ferretRuns: async () => true })).equal(0);
    should(await pass(agenda, { stillHangs: unread })).equal(0);
    should(await pass(agenda, { stillHangs: async (_, key) => key.includes('.unanswered.abc123') === false })).equal(1);
    should(await openTitles(asks)).eql([]);
  });

  it('should close all of them in one pass, not a few at a time', async () => {
    const { asks, store } = wardenAsks();
    store.clock = 5 * 24 * 60 * 60;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const ids = Array.from({ length: 17 }, (_, at) => `mxko${String(at).padStart(4, '0')}-c3d4b16d`);
    for (const id of ids)
      await agenda.notice(id, {
        sourceRef: 'warden-lead-report.died.abc123',
        subject: `Sub ${ids.indexOf(id)}`,
        ...words,
      });
    const closed = await closeOldNotices({
      ...portsOf(agenda, { live: new Set(ids) }),
      rules: oldNoticeRules(factsOf({ ferretRuns: async () => true })),
    });
    should(closed).equal(17);
    should(await openTitles(asks)).eql([]);
  });
});

describe('the one notice does not come back for a matter the owner closed', () => {
  const ref = 'warden:auto-move-failed';
  const request = (title: string) => ({
    title,
    subject: title,
    why: 'Nothing to do.',
    howToResolve: 'Nothing to answer.',
    context: '',
  });
  const setup = async () => {
    const { asks, store } = wardenAsks();
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    const listed = new Listed();
    const port = agenda.machineNotices(listed);
    const open = async () => (await findAll(asks, { state: ['open'] })).filter(row => row.title.startsWith('Willow'));
    const dismiss = async () => {
      const [row] = await open();
      await store.view('agenda').close(row!.id as never, { reason: 'dismissed' }, { requestId: 'owner', by: 'host' });
    };
    return { port, open, dismiss, listed };
  };

  it('should stay dismissed when a bare id of an older build is listed again with its episode, and come back for a NEW episode', async () => {
    // Arrange: an older build listed the bare id; the owner dismissed the notice
    const { port, open, dismiss } = await setup();
    await port.raiseOrUpdate(ref, request('Willow is waiting for a login'), ['s3']);
    await dismiss();
    should(await open()).have.length(0);

    // Act + Assert: the same ferret, now with an episode, is not news
    await port.raiseOrUpdate(ref, request('Willow is waiting for a login'), ['s3#e1']);
    should(await open()).have.length(0);

    // A second, new episode of that ferret IS news
    await port.raiseOrUpdate(ref, request('Willow is waiting for a login'), ['s3#e2']);
    should(await open()).have.length(1);
  });

  it('should treat an episode member turning into the bare id of the same ferret as nothing new', async () => {
    const { port, open, dismiss } = await setup();
    await port.raiseOrUpdate(ref, request('Willow is waiting for a login'), ['s3#e1']);
    await dismiss();
    await port.raiseOrUpdate(ref, request('Willow is waiting for a login'), ['s3']);
    should(await open()).have.length(0);
  });
});

describe('an old move card ends only when THIS ferret is shown, and the stopped notice only when it runs', () => {
  const real = ['mxko2u9z-c3d4b16d', 'nbyp3v0a-d4e5c27e'] as const;
  const list = (title: string) => ({
    title,
    subject: title,
    why: 'Nothing to do.',
    howToResolve: 'Nothing to answer.',
    context: '',
    notice: true as const,
  });
  const seed = async () => {
    const { asks, store } = wardenAsks();
    store.clock = 5 * 24 * 60 * 60;
    const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
    // The old build's words (an id in the title) are a record: the stub refuses them, so they are seeded as old words.
    store.anyWords = true;
    for (const id of real)
      await agenda.notice(id, {
        sourceRef: 'warden-auto-move',
        subject: `${id} could not be moved: its login hit its limit`,
        ...words,
      });
    store.anyWords = false;
    // The one list notice stands open.
    await agenda
      .machineNotices(new Listed())
      .raiseOrUpdate('warden:auto-move-failed', list('Willow is waiting for a login'), [real[0]]);
    return { asks, agenda };
  };
  const pass = async (agenda: AsksWardenAgenda, facts: Partial<OldNoticeFacts>) =>
    await closeOldNotices({
      ...portsOf(agenda),
      liveFerrets: async () => new Set(real),
      rules: oldNoticeRules(factsOf({ waitsForLogin: async () => true, ...facts })),
    });

  it('should close the card of the ferret the list SHOWED and keep the card of one that is new in the members only', async () => {
    const { asks, agenda } = await seed();
    // A is in the receipt; B was written to the members store but the re-word was refused, so it is not in the receipt.
    const closed = await pass(agenda, { listedForMove: async () => new Set([real[0]]) });
    should(closed).equal(1);
    const titles = await openTitles(asks);
    should(titles.some(title => title.startsWith(real[1]))).equal(true);
    should(titles.some(title => title.startsWith(real[0]))).equal(false);
  });

  it('should keep a stopped ferret’s own notice through every pass until the ferret runs again', async () => {
    const { asks, agenda } = await seed();
    await agenda.notice(real[1], {
      sourceRef: 'warden-stopped.cannot_move.abc',
      subject: 'Nora is stopped and needs you',
      ...words,
    });
    const stopped = { ferretRuns: async () => false, listedForMove: async () => new Set<string>() };
    // The old move cards stay too (not listed, still waiting): two passes close nothing.
    should(await pass(agenda, stopped)).equal(0);
    should(await pass(agenda, stopped)).equal(0);
    should(await openTitles(asks)).containEql('Nora is stopped and needs you');
    // The ferret runs again: its own notice is over (its old move card is over too: it no longer waits).
    should(
      await pass(agenda, {
        ferretRuns: async () => true,
        listedForMove: async () => new Set<string>(),
        waitsForLogin: async () => false,
      }),
    ).equal(3);
    should(await openTitles(asks)).not.containEql('Nora is stopped and needs you');
  });

  it('should keep the stopped notice when the ferret cannot be read', async () => {
    const { asks, agenda } = await seed();
    await agenda.notice(real[1], {
      sourceRef: 'warden-stopped.cannot_move.abc',
      subject: 'Nora is stopped and needs you',
      ...words,
    });
    await pass(agenda, {
      ferretRuns: async () => undefined,
      listedForMove: async () => undefined,
      waitsForLogin: async () => undefined,
    });
    should(await openTitles(asks)).containEql('Nora is stopped and needs you');
  });
});
