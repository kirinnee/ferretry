import { describe, it } from 'bun:test';
import should from 'should';
import {
  COACH_SETTLE_MS,
  coachCandidate,
  coachMessage,
  endsOnQuestion,
  isNewsOnlyRequest,
  judgedTurn,
  newsCoachMessage,
  type WardenSessionView,
} from '../../daemon/lib/index.ts';
import { session } from './sweep-harness.ts';

/** Request coaching (Warden › People, case 14): who may be told to raise a Request, and what counts as ending on a question. */

const ENDED = '2026-12-19T20:00:00.000Z';
const NOW = Date.parse(ENDED) + 60_000;

const idle = (over: Partial<WardenSessionView['state']> = {}, id = 'ryu'): WardenSessionView =>
  session({ id, state: { turnState: 'your-turn', turnStateAt: ENDED, ...over } });
const fleetOf = (...sessions: readonly WardenSessionView[]) => new Map(sessions.map(each => [each.config.id, each]));
const verdictOf = (subject: WardenSessionView, memory = {}, nowMs = NOW) =>
  coachCandidate(subject, fleetOf(subject), memory, nowMs);

describe('endsOnQuestion', () => {
  it('should be true when the last line is a question of a few words', () => {
    should(endsOnQuestion('Done with the build.\n\nShall I merge it or wait for review?')).be.true();
  });

  it('should read through closing quotes, emphasis and trailing blank lines', () => {
    should(endsOnQuestion('**Which login should I use for this?**\n\n')).be.true();
    should(endsOnQuestion('Do you want "option a or b?"')).be.true();
  });

  it('should be false when a statement follows the question', () => {
    should(endsOnQuestion('Shall I merge it?\nI will wait.')).be.false();
  });

  it('should be false for a short question, a plain statement, or nothing at all', () => {
    should(endsOnQuestion('Ok?')).be.false();
    should(endsOnQuestion('All done.')).be.false();
    should(endsOnQuestion('  \n ')).be.false();
    should(endsOnQuestion('')).be.false();
  });

  it('should be false for a question mark inside an open code fence', () => {
    should(endsOnQuestion('Run this:\n```\nwhy is this a question really?')).be.false();
  });
});

describe('coachCandidate', () => {
  it('should name a live autonomous ferret at its prompt whose lead is the owner, by the instant its turn ended', () => {
    should(verdictOf(idle())).eql({ kind: 'candidate', turnKey: ENDED, look: 'missing' });
  });

  it('should leave an interactive ferret alone: the owner is in it', () => {
    should(
      verdictOf(session({ id: 'ryu', mode: 'interactive', state: { turnState: 'your-turn', turnStateAt: ENDED } })),
    ).eql({
      kind: 'skip',
      why: 'not_autonomous',
    });
  });

  it('should leave a warden alone, by label and by lineage', () => {
    const labelled = session({ id: 'w', label: 'fleet-warden', state: { turnState: 'your-turn', turnStateAt: ENDED } });
    should(verdictOf(labelled)).eql({ kind: 'skip', why: 'warden_own' });
    const lineage = { ...idle(), config: { ...idle().config, wardenLineage: true } };
    should(verdictOf(lineage)).eql({ kind: 'skip', why: 'warden_own' });
  });

  it('should leave a stopped ferret and one in any state but running alone', () => {
    should(verdictOf(idle(), {}, NOW)).have.property('kind', 'candidate');
    should(
      verdictOf(session({ id: 'a', status: 'stopped', state: { turnState: 'your-turn', turnStateAt: ENDED } })),
    ).eql({
      kind: 'skip',
      why: 'not_running',
    });
    should(
      verdictOf(session({ id: 'a', status: 'rate_limited', state: { turnState: 'your-turn', turnStateAt: ENDED } })),
    ).eql({ kind: 'skip', why: 'not_running' });
  });

  it('should look at a ferret that reads as awaiting its own question: the ask may be the wrong kind', () => {
    should(
      verdictOf(
        session({ id: 'a', status: 'awaiting_question', state: { turnState: 'needs-input', turnStateAt: ENDED } }),
      ),
    ).have.property('kind', 'candidate');
    should(
      verdictOf(
        session({ id: 'a', status: 'awaiting_question', state: { turnState: 'your-turn', turnStateAt: ENDED } }),
      ),
    ).eql({ kind: 'skip', why: 'not_at_prompt' });
  });

  it('should name which look a candidate is for, and never judge an ask by the turn memory', () => {
    const asking = session({
      id: 'ryu',
      status: 'awaiting_question',
      state: { turnState: 'needs-input', turnStateAt: ENDED },
    });
    should(verdictOf(asking)).eql({ kind: 'candidate', turnKey: ENDED, look: 'ask-news' });
    // A turn already judged for a missing ask does not hide a news ask behind an older real one.
    should(verdictOf(asking, { ryu: [ENDED, 'checked'] })).eql({ kind: 'candidate', turnKey: ENDED, look: 'ask-news' });
    should(verdictOf(idle())).have.property('look', 'missing');
  });

  it('should leave a ferret that is working or has a question open alone', () => {
    should(verdictOf(idle({ turnState: 'working' }))).eql({ kind: 'skip', why: 'not_at_prompt' });
    should(verdictOf(idle({ turnState: 'needs-input' }))).eql({ kind: 'skip', why: 'not_at_prompt' });
  });

  it('should leave a ferret that declared a wait or long work alone', () => {
    should(verdictOf(idle({ waiting: { condition: 'CI' } }))).eql({ kind: 'skip', why: 'declared_wait' });
    should(verdictOf(idle({ working: { until: ENDED } }))).eql({ kind: 'skip', why: 'declared_work' });
  });

  it('should leave a ferret that has a lead alone: its question is the lead’s to hear', () => {
    const child = { ...idle({}, 'child'), config: { ...idle({}, 'child').config, parent: 'boss' } };
    should(coachCandidate(child, fleetOf(child, session({ id: 'boss' })), {}, NOW)).eql({
      kind: 'skip',
      why: 'has_lead',
    });
    // A parent that is gone from the records is still a ferret that was started by another.
    should(coachCandidate(child, fleetOf(child), {}, NOW)).eql({ kind: 'skip', why: 'has_lead' });
  });

  it('should judge no turn that has no readable end instant', () => {
    should(verdictOf(idle({ turnStateAt: undefined }))).eql({ kind: 'skip', why: 'turn_unknown' });
    should(verdictOf(idle({ turnStateAt: 'not a date' }))).eql({ kind: 'skip', why: 'turn_unknown' });
  });

  it('should wait for a turn that ended a moment ago, then judge it', () => {
    should(verdictOf(idle(), {}, Date.parse(ENDED) + COACH_SETTLE_MS - 1)).eql({ kind: 'skip', why: 'settling' });
    should(verdictOf(idle(), {}, Date.parse(ENDED) + COACH_SETTLE_MS)).have.property('kind', 'candidate');
  });

  it('should judge each turn once, and judge the next one', () => {
    should(verdictOf(idle(), { ryu: [ENDED, 'coached'] })).eql({ kind: 'skip', why: 'already_judged' });
    should(verdictOf(idle(), { ryu: ['2026-12-19T19:00:00.000Z', 'coached'] })).have.property('kind', 'candidate');
  });
});

describe('judgedTurn', () => {
  it('should read a remembered turn, and nothing from a damaged entry', () => {
    should(judgedTurn({ ryu: [ENDED, 'checked'] }, 'ryu')).eql({ turnKey: ENDED, outcome: 'checked' });
    should(judgedTurn({}, 'ryu')).be.undefined();
    should(judgedTurn({ ryu: [ENDED] }, 'ryu')).be.undefined();
    should(judgedTurn({ ryu: [ENDED, 'nonsense'] }, 'ryu')).be.undefined();
    should(judgedTurn({ ryu: [] }, 'ryu')).be.undefined();
  });
});

describe('coachMessage', () => {
  it('should tell the ferret what to do, name the Inbox for news, and promise the owner nothing', () => {
    const message = coachMessage();
    should(message).containEql('fy agenda add');
    should(message).containEql('one line, the choice, your pick');
    should(message).containEql('fy notify');
    should(message).not.containEql('the owner has been told');
  });
});

describe('isNewsOnlyRequest', () => {
  const ask = (type: string, title: string, over: Record<string, unknown> = {}) => ({ type, title, ...over });

  it('should be true for a yes/no-style ask that only reports something done', () => {
    should(isNewsOnlyRequest(ask('yesno', 'PR 123 merged'))).be.true();
    should(
      isNewsOnlyRequest(ask('reply', 'Build finished, all green', { summary: 'Nothing else changed.' })),
    ).be.true();
    should(isNewsOnlyRequest(ask('review', 'FYI: migration completed', { why: 'The job ended at noon.' }))).be.true();
  });

  it('should be false for a question, a choice word, or a title that is not news', () => {
    should(isNewsOnlyRequest(ask('yesno', 'PR merged, ship it?'))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'Merged; should I release?'))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'Release v5', { summary: 'merged and done' }))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'Need your approval: PR merged'))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'PR merged', { summary: 'Which login should carry on?' }))).be.false();
  });

  it('should be false when a request word or a question sits in ANY text of the ask, not only the title and summary', () => {
    // The reviewer's case: a "merged" title over a summary that asks for work.
    should(
      isNewsOnlyRequest(
        ask('review', 'Please review the merged PR', { summary: 'Read the diff and send me feedback.' }),
      ),
    ).be.false();
    should(
      isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { summary: 'Read the diff and send me feedback.' })),
    ).be.false();
    for (const text of [
      'Please look at it.',
      'Send me your feedback.',
      'Is that fine?',
      'I need your input.',
      'Let me know.',
      'Sign off when ready.',
    ])
      for (const field of ['why', 'recommendation', 'howToResolve', 'context'])
        should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { [field]: text }))).be.false();
  });

  it('should be false for an ask with options or fields, and true when they are empty', () => {
    should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { options: [{ label: 'a' }, { label: 'b' }] }))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { fields: [{ id: 'x' }] }))).be.false();
    should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { options: [], fields: [] }))).be.true();
  });

  it('should be false for a kind that carries options, input or a permission, and for a notice', () => {
    for (const type of ['choice', 'form', 'input', 'permission', 'notice', 'task'])
      should(isNewsOnlyRequest(ask(type, 'PR merged'))).be.false();
  });

  it('should be false for a request for action wearing a news title, in any text or any tab', () => {
    // Round 2: "Build passed" over "Deploy this build to production before noon." is an ask for ACTION.
    should(
      isNewsOnlyRequest(ask('reply', 'Build passed', { why: 'Deploy this build to production before noon.' })),
    ).be.false();
    should(
      isNewsOnlyRequest(ask('reply', 'Build passed', { tabs: ['Which region should receive the rollout?'] })),
    ).be.false();
    should(isNewsOnlyRequest(ask('reply', 'Build passed', { tabs: ['For the record.', 'Ship it by 5pm'] }))).be.false();
    should(isNewsOnlyRequest(ask('reply', 'Build passed', { tabs: ['Nothing else changed.'] }))).be.true();
    should(isNewsOnlyRequest(ask('reply', 'Build passed', { tabs: [] }))).be.true();
  });

  it('should leave ten more real asks untouched, however news-like their titles', () => {
    const real: readonly [string, string][] = [
      ['Deploy finished', 'Run the migration on staging before I continue.'],
      ['Tests passed', 'Fix the lint errors in the report and send me the result.'],
      ['PR 9 merged', 'Update the changelog and tag the release.'],
      ['Release shipped', 'Confirm the version number is right.'],
      ['Build green', 'You must approve the rollout.'],
      ['Migration done', 'Can you check the row counts?'],
      ['Review completed', 'Could you merge it when you are back.'],
      ['Deploy passed', 'Merge this before Friday.'],
      ['Job finished', 'What should the next job be.'],
      ['Report done', 'We need a call on the budget by tomorrow.'],
    ];
    for (const [title, why] of real) should(isNewsOnlyRequest(ask('reply', title, { why }))).be.false();
    for (const [title, why] of real) should(isNewsOnlyRequest(ask('review', title, { tabs: [why] }))).be.false();
  });

  it('should name the ask, say where news goes, how to close it, and that it is only if the ask wants nothing', () => {
    const word = newsCoachMessage({ id: 'A12', ref: '^A12' });
    should(word).containEql('fy notify').and.containEql('fy agenda dismiss A12').and.containEql('^A12');
    should(word).containEql('asks the owner for NOTHING (no decision, no action, no answer, no review)');
    should(word).containEql('If ^A12 asks for anything, ignore this message and keep the ask');
    should(word).not.containEql('<id>');
    should(word).not.containEql('dismiss the ask');
  });
});
