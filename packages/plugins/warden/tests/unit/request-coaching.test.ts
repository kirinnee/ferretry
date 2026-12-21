import { describe, it } from 'bun:test';
import should from 'should';
import {
  COACH_SETTLE_MS,
  coachCandidate,
  coachMessage,
  endsOnQuestion,
  isNewsOnlyRequest,
  isNewsTitle,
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
  /** A whole ask as the coach reads it: no tab, a reason that is boilerplate, unless the case says otherwise. */
  const ask = (type: string, title: string, over: Record<string, unknown> = {}) => ({
    type,
    title,
    why: 'For the record.',
    tabCount: 0,
    ...over,
  });

  it('should qualify six real news asks: a closed title over a closed reason, no tab, no option, nothing else', () => {
    const news: readonly [string, string, string][] = [
      ['yesno', 'Build passed', 'For the record.'],
      ['reply', 'PR #123 merged', 'No action needed.'],
      ['review', 'Tests passed', 'All 214 tests passed on CI.'],
      ['reply', 'The PR has been merged', 'The change was merged into main.'],
      ['yesno', 'Deployment completed', 'FYI'],
      ['reply', 'All checks are green', 'Nothing is needed.'],
      ['yesno', 'Done', 'It finished without errors.'],
      ['reply', 'Migration is done', 'The build passed and every job is green.'],
    ];
    for (const [type, title, why] of news)
      should([title, isNewsOnlyRequest(ask(type, title, { why }))]).eql([title, true]);
  });

  it('should leave thirty real asks untouched, however news-like the title, reason or tab is', () => {
    const real: readonly [string, Record<string, unknown>][] = [
      // The reviewers' reproducers, round by round.
      ['Build passed', { why: 'Restart Postgres.' }],
      ['Build passed', { tabCount: 1 }],
      ['Build passed', { why: 'Deploy this build to production before noon.' }],
      ['Build passed', { why: 'Will you deploy it?' }],
      ['Please review the merged PR', { why: 'Read the diff and send me feedback.' }],
      ['PR 9 merged', { summary: 'Read the diff and send me feedback.' }],
      // A request for action in the reason, in any phrasing: the reason must first be a closed news sentence.
      ['Deploy finished', { why: 'Run the migration on staging before I continue.' }],
      ['Tests passed', { why: 'Fix the lint errors in the report and send me the result.' }],
      ['PR 9 merged', { why: 'Update the changelog and tag the release.' }],
      ['Release done', { why: 'Confirm the version number is right.' }],
      ['Build passed', { why: 'You must approve the rollout.' }],
      ['Migration done', { why: 'Can you check the row counts?' }],
      ['Build passed', { why: 'The build passed. Restart Postgres.' }],
      ['Build passed', { why: 'The build passed, so deploy it.' }],
      ['Build passed', { why: 'All tests passed but the deploy needs your call.' }],
      ['Build passed', { why: 'It passed. Which region should get it?' }],
      ['Build passed', { why: 'Tests passed, tell me what to do next.' }],
      ['Build passed', { why: 'The tests passed, let me know.' }],
      // The reason is missing, empty, too long, or only partly a report.
      ['Build passed', { why: undefined }],
      ['Build passed', { why: '   ' }],
      ['Build passed', { why: `All tests passed ${'and '.repeat(40)}done.` }],
      ['Build passed', { why: 'Restarted the database after the build passed.' }],
      ['Build passed', { why: 'Postgres needs a restart.' }],
      ['Build passed', { why: 'Passed.' }],
      // Anything else an ask carries beyond a title and a reason is a real ask.
      ['Build passed', { recommendation: 'Nothing.' }],
      ['Build passed', { howToResolve: 'Nothing.' }],
      ['Build passed', { context: 'Nothing.' }],
      ['Build passed', { options: [{ label: 'yes' }] }],
      ['Build passed', { fields: [{ id: 'x' }] }],
      ['Build passed', { tabCount: undefined }],
      ['Build passed', { summary: 'Which login should carry on?' }],
      ['Build passed', { summary: 'Deploy it.' }],
      // A title that is not one of the closed news forms.
      ['Need your approval: PR merged', {}],
      ['PR merged, ship it?', {}],
      ['Merged; should I release?', {}],
      ['Release v5', {}],
      ['Restart Postgres', {}],
      ['Build passed?', {}],
      ['Build passed, restart Postgres', {}],
      ['Which region? Build passed', {}],
    ];
    should(real.length).be.aboveOrEqual(25);
    for (const [title, over] of real)
      should([title, JSON.stringify(over), isNewsOnlyRequest(ask('reply', title, over))]).eql([
        title,
        JSON.stringify(over),
        false,
      ]);
  });

  it('should be false for a kind that carries options, input or a permission, and for a notice', () => {
    for (const type of ['choice', 'form', 'input', 'permission', 'notice', 'task'])
      should(isNewsOnlyRequest(ask(type, 'PR merged'))).be.false();
    for (const type of ['yesno', 'review', 'reply']) should(isNewsOnlyRequest(ask(type, 'PR 9 merged'))).be.true();
  });

  it('should take no options or fields, and accept empty ones, a blank summary and a closed one', () => {
    should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { options: [], fields: [], summary: '  ' }))).be.true();
    should(isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { summary: 'For the record.' }))).be.true();
    should(
      isNewsOnlyRequest(ask('yesno', 'PR 9 merged', { recommendation: ' ', howToResolve: '', context: ' ' })),
    ).be.true();
  });

  it('should read the news titles as exactly three closed forms', () => {
    for (const title of [
      'Build passed',
      'build PASSED.',
      'PR #4112 was merged',
      'PR 9 has been merged!',
      'The PR is merged',
      'Tests have been completed',
      'Deployment deployed',
      'All tests passed',
      'All checks are green.',
      'All done',
      'Merged',
    ])
      should([title, isNewsTitle(title)]).eql([title, true]);
    for (const title of [
      'Patch shipped',
      'Build passed and I need you',
      'Please merge',
      'Build',
      'The build passed',
      'Done?',
      'All tests passed, deploy',
    ])
      should([title, isNewsTitle(title)]).eql([title, false]);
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
