import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import should from 'should';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { WatchedDialog } from '../../daemon/lib/dialog-watch.ts';
import {
  apartFromHooksReview,
  type HooksScreen,
  HooksTrust,
  hooksTrustAsk,
  hooksTrustRef,
} from '../../daemon/lib/hooks-trust.ts';
import type { MachineEpisodePort, MachineRaise, NoticeStanding } from '../../daemon/lib/machine-notices.ts';

// 2026-12-21 12:00 in Pacific (20:00 UTC); a Pacific day later is +24 h, and 23:30 Pacific is a few hours on.
const DAY = Date.parse('2026-12-21T20:00:00.000Z');
const HOUR = 3_600_000;

/** The agenda as Asks keeps it: a notice per (ref, episode), made once and never reopened, whoever asks. */
function world() {
  const raised: { ref: string; episode: string; request: MachineRaise }[] = [];
  const asks = new Map<string, { open: boolean; closedAtMs?: number | undefined }>();
  const journal: string[] = [];
  const fail = { raise: false, standing: false };
  const clock = { now: DAY };
  const state = { armed: true };
  const hold: { standing?: Promise<void> } = {};
  const notices: MachineEpisodePort = {
    raiseOnce: async (ref, request, episode) => {
      if (fail.raise) throw new Error('the agenda refused');
      const key = `${ref}:${episode}`;
      if (asks.has(key)) return;
      asks.set(key, { open: true });
      raised.push({ ref, episode, request });
    },
    standing: async (ref): Promise<NoticeStanding> => {
      if (fail.standing) throw new Error('unreadable');
      const rows = [...asks].filter(([key]) => key.startsWith(`${ref}:`)).map(([, row]) => row);
      const answer: NoticeStanding =
        rows.length === 0
          ? { raised: false, open: false }
          : rows.some(row => row.open)
            ? { raised: true, open: true }
            : rows.some(row => row.closedAtMs === undefined)
              ? { raised: true, open: false }
              : { raised: true, open: false, closedAtMs: Math.max(...rows.map(row => row.closedAtMs ?? 0)) };
      await hold.standing;
      return answer;
    },
  };
  const trust = new HooksTrust({
    notices,
    journal: type => void journal.push(type),
    armed: () => state.armed,
    nowMs: () => clock.now,
  });
  /** The owner dismisses everything open under `ref`, at `at` (default: now); `at: null` is a close with no readable time. */
  const dismiss = (ref: string, at: number | null = clock.now): void => {
    for (const [key, row] of asks)
      if (key.startsWith(`${ref}:`) && row.open) asks.set(key, { open: false, closedAtMs: at ?? undefined });
  };
  return { trust, raised, journal, fail, state, clock, asks, dismiss, hold, notices };
}

const screen = (ferret: string, login: string | undefined, autonomous = true): HooksScreen => ({
  ferret,
  login,
  autonomous,
});
const WORK = 'warden:hooks-trust:work';

describe('the notice about hooks in Codex that are not Ferretry’s', () => {
  it('should raise ONE notice for the login and let the autonomous ferret’s screen be declined once it stands', async () => {
    const w = world();
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    const [ask] = w.raised;
    should(ask?.ref).equal(WORK);
    should(ask?.episode).equal('2026-12-21');
    should(ask?.request.howToResolve).match(/press 1, "Review hooks"/u);
    should(ask?.request.notice).be.true();
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should say the yes counts for that one Codex session, and that the notice stays until it is dismissed', () => {
    const ask = hooksTrustAsk('me@x');
    // The screen can only be about somebody else's hooks: the notice must never ask for a yes in Ferretry's name.
    should(ask.title).equal("Codex found commands that are not Ferretry's");
    should(ask.context).match(/Ferretry's own hooks are not in this question/u);
    should(ask.context).match(/Ferretry never answers that screen with a yes for you/u);
    should(ask.context).match(/that one Codex session only/u);
    should(ask.context).match(/Look at the hooks Codex shows before you trust them/u);
    should(ask.context).match(/stays until you dismiss it/u);
    should(ask.context).not.match(/closes by itself/u);
    should(ask.howToResolve).match(/read each one\. Trust only a hook you know/u);
    should(ask.howToResolve).not.match(/press 2/u);
    // A start WITH a task gives up on that screen after half a minute.
    should(ask.howToResolve).match(/drive yourself, without a task/u);
    should(`${ask.why} ${ask.context}`).not.match(/cannot hear|are lost/u);
    checkNoticeWords({
      title: ask.title ?? '',
      why: ask.why,
      context: [ask.subject, ask.context].join('\n\n'),
      howToResolve: ask.howToResolve,
    });
    const worst = hooksTrustAsk('a-very-long-login-name-that-keeps-going@example.test-and-more-and-more');
    checkNoticeWords({
      title: worst.title ?? '',
      why: worst.why,
      context: [worst.subject, worst.context].join('\n\n'),
      howToResolve: worst.howToResolve,
    });
    // The whole login is the first line of the details, however long it is.
    const login = 'a-very-long-login-name-that-keeps-going@example.test-and-more-and-more';
    should(worst.context?.split('\n')[0]).equal(`Login: \`${login}\``);
    should(hooksTrustRef('a b/c')).equal('warden:hooks-trust:a_b_c');
  });

  it('should raise once while the notice stands, however many days the screen is seen, and never close it', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work'), screen('f2', 'work')]);
    await w.trust.look([screen('f2', 'work')]);
    w.clock.now += 2 * HOUR;
    await w.trust.look([screen('f2', 'work')]);
    w.clock.now += 24 * HOUR;
    should(await w.trust.look([screen('f2', 'work')])).eql(['f2']);
    should(w.raised).have.length(1);
  });

  it('should NOT close the notice when no ferret shows the screen any more, and ask again only on a LATER day after a dismissal', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    await w.trust.look([]);
    w.dismiss(WORK);
    // The owner dismissed it; the screen is seen again the same day: nothing, and the screen is still declined.
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    // The next Pacific day it is raised again.
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised.map(row => row.episode)).eql(['2026-12-21', '2026-12-22']);
  });

  it('should count the day in Pacific time, never UTC', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK);
    w.clock.now = Date.parse('2026-12-22T07:00:00.000Z');
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
    w.dismiss(WORK, Date.parse('2026-12-21T20:00:00.000Z'));
    w.clock.now = Date.parse('2026-12-22T09:00:00.000Z');
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should keep one notice per login', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    await w.trust.look([screen('f2', 'home')]);
    should(w.raised.map(row => row.ref)).eql([WORK, 'warden:hooks-trust:home']);
  });

  it('should NOT let a screen be declined when the notice could not be raised, and try again at the next look', async () => {
    const w = world();
    w.fail.raise = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.journal).eql(['warden.hooks_trust_ask_failed']);
    w.fail.raise = false;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
  });

  it('should still decline when a LATER day’s raise fails, the login having been asked before', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK);
    w.clock.now += 24 * HOUR;
    w.fail.raise = true;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    w.fail.raise = false;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should write nothing once disarming has started', async () => {
    const w = world();
    w.state.armed = false;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.raised).eql([]);
  });

  it('should write nothing when the disarm lands DURING the standing read: the check is the last thing before the write', async () => {
    const w = world();
    let release: () => void = () => undefined;
    w.hold.standing = new Promise<void>(resolve => {
      release = resolve;
    });
    const look = w.trust.look([screen('f1', 'work')]);
    await new Promise(resolve => setTimeout(resolve, 0));
    w.state.armed = false;
    release();
    should(await look).eql([]);
    should(w.raised).eql([]);
    should(w.journal).eql([]);
  });

  it('should leave a ferret a person drives on its screen, and raise for its login all the same', async () => {
    const w = world();
    should(await w.trust.look([screen('mine', 'work', false)])).eql([]);
    should(w.raised).have.length(1);
  });

  it('should ask nothing, and decline nothing, for a ferret whose login is unknown', async () => {
    const w = world();
    should(await w.trust.look([screen('a', undefined), screen('b', '')])).eql([]);
    should(w.raised).eql([]);
  });

  it('should look one at a time, in the order asked', async () => {
    const w = world();
    await Promise.all([w.trust.look([screen('f1', 'work')]), w.trust.look([screen('f1', 'work')])]);
    should(w.journal).eql(['warden.hooks_trust_asked']);
  });

  it('should write a notice in ONE place only: a single raiseOnce call, behind the armed check', () => {
    const source = readFileSync(new URL('../../daemon/lib/hooks-trust.ts', import.meta.url), 'utf8');
    should(source.match(/\.raiseOnce\(/gu)).have.length(1);
    should(source.match(/\.raiseOrUpdate\(/gu) ?? []).have.length(0);
  });
});

describe('the dialog look and the review screen', () => {
  const dialog = (sessionId: string, kind: string): WatchedDialog => ({
    sessionId,
    name: sessionId,
    dialog: { id: `${sessionId}-${kind}`, kind },
  });

  it('should leave Codex’s review screen to the hooks trust feature alone', () => {
    const inventory = { dialogs: [dialog('a', 'hooks-review'), dialog('b', 'update')], unreadable: ['c'] };
    should(apartFromHooksReview(inventory)).eql({ dialogs: [dialog('b', 'update')], unreadable: ['c'] });
  });
});

describe('a dismissal is final for its day, whoever reads and whenever', () => {
  it('should NOT reopen on the day it was dismissed, though it was raised on an earlier day, and reopen the day after', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    // Next Pacific day: dismissed before the first look of that day.
    w.clock.now += 24 * HOUR;
    w.dismiss(WORK, w.clock.now - HOUR);
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
    w.clock.now += 2 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised.map(row => row.episode)).eql(['2026-12-21', '2026-12-23']);
  });

  it('should reopen the day after a dismissal made on the very day it was raised', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK, w.clock.now + HOUR);
    w.clock.now += 24 * HOUR;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(2);
  });

  it('should count the dismissal in Pacific time, never UTC', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    // 05:00 UTC next day is still the SAME Pacific evening of the 21st.
    w.clock.now = Date.parse('2026-12-22T05:00:00.000Z');
    w.dismiss(WORK, Date.parse('2026-12-22T04:00:00.000Z'));
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
  });

  it('should fail CLOSED: a dismissal whose time cannot be read counts as dismissed today, so nothing reopens', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK, null);
    w.clock.now += 24 * HOUR;
    should(await w.trust.look([screen('f1', 'work')])).eql(['f1']);
    should(w.raised).have.length(1);
  });

  it('should raise nothing, decline nothing and say so when the standing cannot be read', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK);
    w.clock.now += 24 * HOUR;
    w.fail.standing = true;
    should(await w.trust.look([screen('f1', 'work')])).eql([]);
    should(w.raised).have.length(1);
    should(w.journal).eql(['warden.hooks_trust_asked', 'warden.hooks_trust_standing_unreadable']);
  });

  it('should not reopen a notice the owner dismisses after the standing read returned it open, in the same look', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.clock.now += 24 * HOUR;
    let release: () => void = () => undefined;
    w.hold.standing = new Promise<void>(resolve => {
      release = resolve;
    });
    const look = w.trust.look([screen('f1', 'work')]);
    await new Promise(resolve => setTimeout(resolve, 0));
    // The read already said "open"; the dismissal lands before the look goes on.
    w.dismiss(WORK, w.clock.now);
    release();
    should(await look).eql(['f1']);
    should(w.raised).have.length(1);
    w.hold.standing = undefined;
    await w.trust.look([screen('f1', 'work')]);
    should(w.raised).have.length(1);
  });

  it('should never raise one day’s notice twice: the agenda answers the second raise with the ask it holds', async () => {
    const w = world();
    await w.trust.look([screen('f1', 'work')]);
    w.dismiss(WORK);
    await w.trust.look([screen('f1', 'work')]);
    await w.notices.raiseOnce(WORK, hooksTrustAsk('work'), '2026-12-21');
    should(w.raised).have.length(1);
    should(w.asks.get(`${WORK}:2026-12-21`)?.open).be.false();
  });
});
