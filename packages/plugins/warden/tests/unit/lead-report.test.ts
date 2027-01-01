import { describe, it } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import should from 'should';
import {
  buildLeadReport,
  causeDetail,
  LEAD_COMMAND_VERBS,
  leadMessage,
  leadOwnerNotice,
  leadReportKey,
  pacificOf,
  type LeadCause,
  type LeftWhy,
} from '../../daemon/lib/index.ts';

const WREN = { id: 'wren-1', name: 'wren' };
const RESET = Date.parse('2026-12-18T20:15:00.000Z'); // 12:15 PM PST

const died = (why: LeftWhy): LeadCause => ({
  kind: 'died',
  dying: 'died because the agent crashed (exit 2)',
  diedAt: '2026-12-18T10:00:00.000Z',
  outcome: { status: 'left', why },
});

describe('what a lead is told about a ferret that died', () => {
  it('should say nobody asked for a death its cause record holds no stop for, and say it once, with the time', () => {
    // Arrange
    const cause: LeadCause = {
      kind: 'died',
      dying: 'died because its terminal disappeared',
      diedAt: '2026-12-18T10:00:00.000Z',
      unrecorded: true,
      outcome: { status: 'revived' },
    };

    // Act
    const message = leadMessage(buildLeadReport(WREN, cause));

    // Assert
    should(message).containEql(
      'died because its terminal disappeared at Dec 18, 2:00 AM PST. No stop was recorded for it, so nobody asked for this and the Warden treats it as a crash.',
    );
    should(message.split('No stop was recorded')).have.length(2);
  });

  it('should not say it of an ordinary death', () => {
    should(leadMessage(buildLeadReport(WREN, died({ code: 'stopped' })))).not.containEql('No stop was recorded');
  });

  it('should say it was revived, and why, with options that all have a command', () => {
    // Arrange
    const cause: LeadCause = {
      kind: 'died',
      dying: 'died because it was killed by a signal (SIGKILL)',
      diedAt: '2026-12-18T10:00:00.000Z',
      outcome: { status: 'revived' },
    };

    // Act
    const report = buildLeadReport(WREN, cause);
    const message = leadMessage(report);

    // Assert
    should(report.kind).equal('died');
    should(message).containEql('wren (wren-1)');
    should(message).containEql('died because it was killed by a signal (SIGKILL) at Dec 18, 2:00 AM PST');
    should(message).containEql('started it again');
    should(message).containEql('`fy stop wren-1`');
    should(message).containEql('Respect any owner decision');
  });

  const CASES: readonly (readonly [string, LeftWhy, string])[] = [
    ['stopped', { code: 'stopped' }, 'stopped on purpose'],
    ['hourly_cap', { code: 'hourly_cap', times: 3, cap: 3 }, 'started again 3 times in the last hour'],
    [
      'hourly_cap after a restart',
      { code: 'hourly_cap', times: 6, cap: 6, restart: true },
      'The computer restarted, and the Warden had already started it again after a restart 6 times in the last hour',
    ],
    ['breaker_open', { code: 'breaker_open', until: '2026-12-18T21:00:00.000Z' }, 'paused'],
    ['cooldown', { code: 'cooldown' }, 'waits before it starts the same ferret twice'],
    ['too_old', { code: 'too_old' }, 'too long ago'],
    ['parent_stopped', { code: 'parent_stopped' }, 'above it was stopped'],
    ['crash_repeat', { code: 'crash_repeat' }, 'crashed by itself'],
    ['lease_held', { code: 'lease_held' }, 'Another writer holds its conversation'],
    ['switched_off', { code: 'switched_off' }, 'Auto-resume after restart is switched off'],
    ['revive_off', { code: 'revive_off' }, 'revive.enabled'],
    ['resume_not_allowed', { code: 'resume_not_allowed' }, 'mayActAlone.resume'],
    ['refused', { code: 'refused', reason: 'its folder is gone' }, 'refused: its folder is gone'],
  ];

  for (const [name, why, sentence] of CASES) {
    it(`should say why it was not revived (${name}) in the real sentence, with 2 to 4 options`, () => {
      // Act
      const report = buildLeadReport(WREN, died(why));
      const message = leadMessage(report);

      // Assert
      should(report.why).containEql(sentence);
      should(message).containEql('did not start it again');
      should(report.options.length).be.within(2, 4);
      should(message).containEql('`fy resume wren-1`');
      should(message).containEql('fy ferret move wren-1 -a <runtime>');
    });
  }

  it('should give the pause end in Pacific time only when the breaker has one', () => {
    // Act
    const withEnd = buildLeadReport(WREN, died({ code: 'breaker_open', until: '2026-12-18T21:00:00.000Z' }));
    const without = buildLeadReport(WREN, {
      kind: 'died',
      dying: 'died because the agent crashed (exit 2)',
      outcome: { status: 'left', why: { code: 'breaker_open' } },
    });

    // Assert
    should(withEnd.why).containEql('until Dec 18, 1:00 PM PST');
    should(leadMessage(withEnd)).containEql('after Dec 18, 1:00 PM PST');
    should(without.why).not.containEql('until');
    should(leadMessage(without)).not.containEql('PST');
  });

  it('should offer a fresh conversation, and the wait, when another writer holds the conversation', () => {
    // Act
    const message = leadMessage(buildLeadReport(WREN, died({ code: 'lease_held' })));

    // Assert
    should(message).containEql('`fy ferret move wren-1 -a <runtime> --conversation fresh`');
    should(message).containEql('until that writer is done');
  });

  it('should say a stopped ferret was stopped, never that it crashed', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'died',
      dying: 'was stopped and is not running',
      outcome: { status: 'left', why: { code: 'stopped' } },
    });

    // Assert
    should(report.happened).containEql('wren was stopped and is not running.');
    should(report.happened).not.containEql(' at ');
  });
});

describe('what a lead is told about a move that was refused', () => {
  const base = {
    kind: 'move_rejected',
    from: 'claude-a',
    to: 'claude-b',
    because: 'claude-a hit its usage limit',
  } as const;

  it('should say the owner said No, and exclude the rejected move', () => {
    // Act
    const report = buildLeadReport(WREN, { ...base, why: { code: 'owner_declined' } });
    const message = leadMessage(report);

    // Assert
    should(report.happened).containEql('not moved from claude-a to claude-b');
    should(report.happened).containEql('although claude-a hit its usage limit');
    should(report.why).containEql('owner said No');
    should(message).not.containEql('`fy ferret move wren-1 -a claude-b`');
    should(message).containEql('`fy stop wren-1`');
    should(message).not.containEql('Wait for the owner');
  });

  it('should say the target is not marked, and that the owner was asked instead', () => {
    // Act
    const report = buildLeadReport(WREN, { ...base, why: { code: 'not_allowed' } });

    // Assert
    should(report.why).containEql('"Allow automatic moves"');
    should(leadMessage(report)).containEql('Wait for the owner');
  });

  it('should say what is true when both switches are on: the hour still runs, or the two go to different addresses', () => {
    const why = (asked: 'hour' | 'address') =>
      buildLeadReport(WREN, { ...base, why: { code: 'not_allowed', asked } }).why;
    should(why('hour')).containEql('have not begun yet');
    should(why('hour')).containEql('without an answer it decides by itself then');
    should(why('address')).containEql('go to different addresses');
    for (const words of [why('hour'), why('address')]) should(words).not.containEql('do not both have');
  });

  it('should say the target has no fresh reading, with the reading in the owner’s words', () => {
    // Act
    const report = buildLeadReport(WREN, {
      ...base,
      why: { code: 'no_fresh_reading', reading: 'no fresh reading: unknown (last read 4 min ago)' },
    });

    // Assert
    should(report.why).containEql('claude-b has no fresh reading: unknown (last read 4 min ago)');
    should(report.why).containEql('not known to have room');
  });

  it('should say the hourly cap was reached', () => {
    // Act
    const report = buildLeadReport(WREN, { ...base, why: { code: 'cap', moves: 2, max: 2 } });

    // Assert
    should(report.why).containEql('already moved 2 times in the last hour, the most the Warden settings allow');
  });

  it('should say the move was refused before any login was chosen, and offer to pick one', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'move_rejected',
      from: 'claude-a',
      because: 'claude-a hit its usage limit',
      why: { code: 'cap', moves: 1, max: 1 },
    });

    // Assert
    should(report.happened).equal('wren was not moved off claude-a, although claude-a hit its usage limit.');
    should(report.why).containEql('already moved once in the last hour');
    should(leadMessage(report)).containEql('`fy recommend`, then `fy ferret move wren-1 -a <runtime>`');
  });

  it('should name the background jobs that stand in the way', () => {
    // Act
    const jobs = buildLeadReport(WREN, { ...base, why: { code: 'jobs', jobs: 'pid 41 (bun)' } });
    const survivors = buildLeadReport(WREN, { ...base, why: { code: 'survivors', jobs: 'pid 41 (bun)' } });

    const approved = buildLeadReport(WREN, { ...base, why: { code: 'jobs', jobs: 'pid 41 (bun)', approved: true } });

    // Assert
    should(jobs.why).containEql(
      'still running (pid 41 (bun)). The Warden could not stop them or may not, so it left it where it is',
    );
    should(jobs.why).containEql('will check again');
    should(jobs.why).not.containEql('approv');
    should(approved.why).containEql('the owner must approve again once they have ended');
    should(survivors.why).containEql('still running after the Warden stopped them: pid 41 (bun)');
  });

  it('should say in one line that a ferret moved and what was stopped for it, and ask nothing', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'moved',
      from: 'claude-a',
      to: 'claude-b',
      because: 'claude-a hit its usage limit',
      jobs: 'pid 41 (bun)',
    });

    // Assert
    should(report.happened).equal(
      'wren was moved from claude-a to claude-b. Its background jobs were stopped for that: pid 41 (bun).',
    );
    should(report.why).containEql('claude-a hit its usage limit, and the jobs did not end by themselves in time');
    should(report.options.map(option => option.commands)).eql([[]]);
  });

  it('should carry the sentence of an approved move that was refused', () => {
    // Act
    const report = buildLeadReport(WREN, {
      ...base,
      why: { code: 'refused', reason: 'claude-b cannot take it now', approved: true },
    });

    // Assert
    should(report.why).containEql('Approving it did not move it: claude-b cannot take it now');
  });

  it('should not say "approving" for a scheduled move the gate refused', () => {
    // Act
    const report = buildLeadReport(WREN, { ...base, why: { code: 'refused', reason: 'claude-b cannot take it now' } });

    // Assert
    should(report.why).equal('The Warden did not move it: claude-b cannot take it now.');
  });

  it('should identify a proposal-raise refusal without implying approval was given', () => {
    const report = buildLeadReport(WREN, { ...base, why: { code: 'proposal_refused', reason: 'Asks is unavailable' } });
    should(report.why).containEql('could not ask the owner');
    should(report.why).not.containEql('Approving');
    should(leadMessage(report)).containEql('Asks is unavailable');
  });

  it('should offer the reset time in Pacific, and say the Warden resumes it, only when a reading has one', () => {
    // Act
    const resumes = leadMessage(
      buildLeadReport(WREN, { ...base, why: { code: 'not_allowed' }, resetAt: RESET, resumesItself: true }),
    );
    const byHand = leadMessage(buildLeadReport(WREN, { ...base, why: { code: 'not_allowed' }, resetAt: RESET }));
    const unknown = leadMessage(buildLeadReport(WREN, { ...base, why: { code: 'not_allowed' } }));

    // Assert
    should(resumes).containEql(`until ${pacificOf(RESET)}`);
    should(resumes).containEql('Dec 18, 12:15 PM PST');
    should(resumes).containEql('the Warden resumes it by itself');
    should(byHand).containEql('`fy resume wren-1`');
    should(unknown).not.containEql('PST');
    should(unknown).not.containEql('limit resets');
  });
});

describe('what a lead is told about a ferret that cannot be moved', () => {
  it('should say no login could take it, with every login tried and its own reset time', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a hit its usage limit',
      why: { code: 'no_login', tried: 'Tried: claude-b (no quota left), codex-a (another provider).' },
      resetAt: RESET,
      resumesItself: true,
    });
    const message = leadMessage(report);

    // Assert
    should(report.happened).containEql('cannot be moved off claude-a');
    should(report.why).containEql(
      'no login could take it. Tried: claude-b (no quota left), codex-a (another provider).',
    );
    should(message).containEql('`fy recommend`');
    should(message).containEql('fy ferret move wren-1 -a <runtime>');
    should(message).containEql('until Dec 18, 12:15 PM PST');
  });

  it('should offer no time when no reading gave one', () => {
    // Act
    const message = leadMessage(
      buildLeadReport(WREN, {
        kind: 'cannot_move',
        from: 'claude-a',
        because: 'claude-a hit its usage limit',
        why: { code: 'no_login', tried: 'Tried: claude-b (no quota left).' },
      }),
    );

    // Assert
    should(message).not.containEql('PST');
    should(message).not.containEql('PDT');
    should(message).containEql('`fy stop wren-1`');
  });

  it('should say the login ended and where to sign it in again', () => {
    // Act
    const named = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a ended and needs signing in again',
      why: { code: 'parked', words: 'no login could take it. Tried: none.', login: 'login-a', resumesItself: true },
    });
    const unnamed = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a ended and needs signing in again',
      why: { code: 'parked', words: 'no login could take it.' },
    });

    // Assert
    // A lead is a ferret and may not sign a login in, and asks the owner nothing (Logins raises that item itself): it is told so, with no command
    // to run and no "just wait" behind it.
    should(leadMessage(named)).containEql('Do not ask them yourself');
    should(leadMessage(named)).not.containEql('Ask the owner');
    should(leadMessage(named)).not.containEql('just wait');
    should(leadMessage(named)).not.containEql('fy login signin');
    // The same options go to the OWNER when no lead can take the report: Sam is the one to sign it in, and gets the command.
    const owner = leadOwnerNotice(named).why;
    should(owner).containEql('Sign login-a in again');
    should(owner).containEql('`fy login signin login-a`');
    should(owner).not.containEql('Ask the owner');
    should(owner).not.containEql('Do not ask them yourself');
    should(leadMessage(named)).containEql('resumes it by itself');
    should(leadMessage(unnamed)).containEql('`fy login ls`');
    should(leadMessage(unnamed)).not.containEql('resumes it by itself');
  });

  it('should carry the sentence Ferrets refused a resume with, and offer to resume by hand', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'the claude-a limit reset',
      why: { code: 'resume_refused', reason: 'resume refused: its folder is gone' },
    });

    // Assert
    should(report.happened).containEql('did not start again');
    should(report.why).containEql('resume refused: its folder is gone');
    should(leadMessage(report)).containEql('`fy resume wren-1`');
  });

  it('should carry the sentence a move was refused with, and offer to try it again', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a hit its usage limit',
      why: { code: 'move_refused', to: 'claude-b', reason: 'a job is still running' },
    });

    // Assert
    should(report.happened).containEql('could not be moved from claude-a to claude-b');
    should(report.why).containEql('a job is still running');
    should(leadMessage(report)).containEql('`fy ferret move wren-1 -a claude-b`');
  });

  it.each(['ended', 'unfed'] as const)(
    'should tell a lead whose ferret LANDED on a login (%s) where it stands, and offer neither the move to that login nor the reset of the login it left',
    landed => {
      const report = buildLeadReport(WREN, {
        kind: 'cannot_move',
        from: 'claude-a',
        because: 'claude-a hit its usage limit',
        resetAt: Date.parse('2026-11-01T18:00:00.000Z'),
        why: { code: 'move_refused', to: 'claude-b', reason: 'the new turn could not be typed', landed },
      });

      should(report.happened).not.containEql('could not be moved');
      should(report.happened).containEql(
        landed === 'ended' ? 'ended at its start' : 'was moved to claude-b and was not handed its turn',
      );
      const message = leadMessage(report);
      should(message).not.containEql('-a claude-b');
      should(message).not.containEql('Try the move again');
      should(message).not.containEql('limit resets');
    },
  );

  it('should not send the lead back to the login that does not start: no "stop and resume it" for an ended start, the reason kept for a turn not handed over', () => {
    const reason =
      'the ferret was relaunched, but its new turn could not be typed into its pane; stop and resume it to hand it a turn again';
    const letter = (landed: 'ended' | 'unfed') =>
      leadMessage(
        buildLeadReport(WREN, {
          kind: 'cannot_move',
          from: 'claude-a',
          because: 'claude-a hit its usage limit',
          why: { code: 'move_refused', to: 'claude-b', reason, landed },
        }),
      );

    should(letter('ended')).containEql('ended at its start');
    should(letter('ended')).not.containEql('resume');
    should(letter('unfed')).containEql('stop and resume it');
    // A real command the lead can run, never "(no command: just wait)".
    should(letter('unfed')).containEql('fy send');
    should(letter('unfed')).not.containEql('fy resume');
  });

  it('should offer no move and no retry for a move refused for good, and keep the reason whole and a new conversation as the way out', () => {
    const sentence =
      "this conversation ran a subagent whose separate transcript cannot be copied to the other Claude account, so Claude Code would stop at its 'belongs to another account' screen; start a new conversation on this login instead";
    const report = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a hit its usage limit',
      why: { code: 'move_refused', to: 'claude-b', reason: sentence, never: true },
    });

    should(report.why).containEql(sentence);
    should(report.options.some(option => option.label.includes('Start a new conversation on another login'))).equal(
      true,
    );
    const message = leadMessage(report);
    should(message).not.containEql('fy ferret move');
    should(message).not.containEql('Try the move again');
  });

  it('should carry the sentence of an unexpected failure', () => {
    // Act
    const report = buildLeadReport(WREN, {
      kind: 'cannot_move',
      from: 'claude-a',
      because: 'claude-a hit its usage limit',
      why: { code: 'unexpected', reason: 'the ledger could not be written' },
    });

    // Assert
    should(report.why).containEql('the ledger could not be written');
    should(report.options.length).be.within(2, 4);
  });
});

/** What a lead can do about one that hangs and was not stopped: end it, or leave it and say so to it. */
const TOUCHED_NOT = ['fy stop wren-1', 'fy send wren-1 "take your time"'];

describe('what a lead is told about a ferret that did not answer', () => {
  it('should say the Warden stopped it, why, and offer to start it again', () => {
    const report = buildLeadReport(WREN, { kind: 'unanswered', stopped: true });
    should(report.happened).equal('wren does not answer, so the Warden stopped it.');
    should(report.why).containEql('five minutes after the Warden pressed Escape');
    should(report.options.flatMap(option => option.commands)).containEql('fy resume wren-1');
    should(leadMessage(report)).containEql('Warden notice about your ferret wren (wren-1)');
  });

  it('should say the Warden did not stop it when mayActAlone.kill is off, and offer the stop', () => {
    const report = buildLeadReport(WREN, { kind: 'unanswered', stopped: false });
    should(report.happened).containEql('The Warden did not stop it.');
    should(report.why).containEql('mayActAlone.kill');
    should(report.options.flatMap(option => option.commands)).eql(TOUCHED_NOT);
  });
});

describe('what a lead is told about a prompt the Warden cannot answer', () => {
  it('should say what stands and offer the terminal or a stop, with no pane text', () => {
    const report = buildLeadReport(WREN, { kind: 'prompt_stuck', why: { code: 'standing' } });
    should(report.happened).equal('wren has sat on a permission prompt for a while, and the Warden cannot answer it.');
    should(report.why).containEql('Nothing was put on the list');
    should(report.options.flatMap(option => option.commands)).eql(['fy stop wren-1']);
  });
});

describe('what a lead is told when Escape could not be confirmed', () => {
  it('should say the Warden could not interrupt it and did not stop it', () => {
    const report = buildLeadReport(WREN, { kind: 'unanswered', stopped: false, unconfirmed: true });
    should(report.happened).equal(
      'wren does not answer, and the Warden could not press Escape for it. The Warden did not stop it.',
    );
    should(report.why).containEql('Escape could not be confirmed pressed');
    should(report.options.flatMap(option => option.commands)).eql(TOUCHED_NOT);
  });
});

describe('what a lead is told when the words after Escape never arrived', () => {
  it('should say it was interrupted, was never told to resume, and was not stopped', () => {
    const report = buildLeadReport(WREN, { kind: 'unanswered', stopped: false, wordsUndelivered: true });
    should(report.happened).containEql('words to resume never reached it');
    should(report.happened).containEql('The Warden did not stop it.');
    should(report.why).containEql('could not be confirmed delivered');
    should(report.options.flatMap(option => option.commands)).eql(TOUCHED_NOT);
  });
});

describe('what a lead is told when the stop check could not end a survivor', () => {
  it('should say a held screen was left alone and offer the stop for later', () => {
    const report = buildLeadReport(WREN, {
      kind: 'stop_unfinished',
      why: { code: 'held', reason: 'it has an input open for the owner' },
    });
    should(report.happened).equal('wren was stopped but is still running. The Warden did not stop it again.');
    should(report.why).containEql('it has an input open for the owner');
    should(report.options.flatMap(option => option.commands)).eql(['fy stop wren-1']);
  });

  it('should say the second stop did not take, why, and that there is no third try', () => {
    const report = buildLeadReport(WREN, {
      kind: 'stop_unfinished',
      why: { code: 'failed', reason: 'the harness is unavailable' },
    });
    should(report.happened).containEql("the Warden's second stop did not end it");
    should(report.why).containEql('the harness is unavailable');
    should(report.why).containEql('no third time');
    should(report.options.flatMap(option => option.commands)).eql(['fy stop wren-1']);
  });

  it('should say a ferret marked stopped was still running, and offer the stop while it still is', () => {
    const report = buildLeadReport(WREN, {
      kind: 'stop_unfinished',
      why: { code: 'survived', reason: 'its pane is still open', ended: false },
    });
    should(report.happened).equal('wren was marked stopped, but it was still running: its pane is still open.');
    should(report.why).containEql('never signals a process itself');
    should(report.options.flatMap(option => option.commands)).eql(['fy stop wren-1']);
  });

  it('should offer nothing when the survivor has ended since', () => {
    const report = buildLeadReport(WREN, {
      kind: 'stop_unfinished',
      why: { code: 'survived', reason: 'its pane is still open', ended: true },
    });
    should(report.why).containEql('has ended since');
    should(report.options).eql([]);
  });
});

describe('the done check tells the lead', () => {
  it('should claim the stop only when the Warden knows it made it', () => {
    const fact = 'its PR #12 is merged';
    should(buildLeadReport(WREN, { kind: 'finished', fact }).happened).equal(
      'wren looked done (its PR #12 is merged) and is stopped; its work is saved.',
    );
    const unproven = buildLeadReport(WREN, { kind: 'finished', fact, unproven: true });
    should(unproven.happened).containEql('has ended');
    should(unproven.happened).containEql('cannot tell whether it did');
    should(unproven.happened).not.containEql('is stopped');
  });
});

describe('what the owner reads when there is no lead', () => {
  it('should say investigations need approval even when both logins are allowed', () => {
    const report = buildLeadReport(WREN, {
      kind: 'move_rejected',
      from: 'a',
      to: 'b',
      because: 'investigation',
      why: { code: 'investigation' },
    });
    should(report.why).containEql('Investigation moves always need');
    should(leadMessage(report)).containEql('Wait for the owner');
    should(leadMessage(report)).not.containEql('do not both have');
  });
  it('should respect an owner rejection and never suggest that rejected move', () => {
    const report = buildLeadReport(WREN, {
      kind: 'move_rejected',
      from: 'a',
      to: 'b',
      because: 'a is full',
      why: { code: 'owner_declined' },
    });
    should(leadMessage(report)).not.containEql('fy ferret move wren-1 -a b');
    should(leadMessage(report)).not.containEql('The Warden did not raise this with the owner');
    should(leadMessage(report)).containEql('different login');
  });
  it('should fit one subject line and a reason that lists the options', () => {
    // Act
    const notice = leadOwnerNotice(buildLeadReport(WREN, died({ code: 'hourly_cap', times: 3, cap: 3 })));

    // Assert
    should(notice.subject).containEql('Wren');
    should(notice.subject).not.containEql('\n');
    should(notice.subject.length).be.belowOrEqual(50);
    should(notice.why).containEql('`fy resume wren-1`');
    should(notice.why).containEql('Nothing to answer');
  });
});

describe('the key one message is told under', () => {
  it('should be the ferret, the kind and the cause, so the same cause is the same key', () => {
    should(leadReportKey('wren-1', 'died', 'wren-1@2026-12-18T10:00:00.000Z')).equal(
      'wren-1:died:wren-1@2026-12-18T10:00:00.000Z',
    );
    should(leadReportKey('wren-1', 'died', 'a')).not.equal(leadReportKey('wren-1', 'died', 'b'));
    should(leadReportKey('wren-1', 'died', 'a')).not.equal(leadReportKey('wren-1', 'cannot_move', 'a'));
  });
});

describe('the commands a lead is offered', () => {
  // Every verb offered is read back from where the CLI declares it: a verb that does not exist there fails here.
  const packages = join(import.meta.dir, '../../../..');
  const declared = (...folders: readonly string[]): string => {
    const files = folders.flatMap(folder => {
      const path = join(packages, folder);
      return path.endsWith('.ts')
        ? [path]
        : readdirSync(path)
            .filter(name => name.endsWith('.ts'))
            .map(name => join(path, name));
    });
    return files.map(file => readFileSync(file, 'utf8')).join('\n');
  };
  const source = declared(
    'core/ferrets/manifest/actions',
    'plugins/logins/manifest/actions',
    'plugins/conversation/manifest/actions',
    'plugins/packs/manifest.ts',
  );

  for (const verb of LEAD_COMMAND_VERBS) {
    it(`should only offer \`fy ${verb}\` while the CLI declares it`, () => {
      should(source).containEql(`verb('${verb}`);
    });
  }

  // The same verbs, in the OTHER words the Warden and the usage reader give: the notice Sam reads, the words to a lead, the prompt of the AI
  // that investigates, and the remedy of a login that needs signing in. A verb that does not exist in 5.0 told a reader to run nothing.
  const otherWords = [
    'plugins/warden/daemon/lib/auto-move-failures.ts',
    'plugins/warden/daemon/lib/report-overdue.ts',
    'plugins/warden/daemon/lib/prompt.ts',
    'plugins/warden/daemon/lib/focus-task.ts',
    'plugins/usage/daemon/lib/usage/quota.ts',
  ]
    .map(path => readFileSync(join(packages, path), 'utf8'))
    .join('\n');

  it('should name no verb that is gone in the other words it gives', () => {
    for (const gone of [
      'fy move',
      '} move ',
      'credential signin',
      'stop cascade',
      '} snapshot',
      '} events ',
      'task move ',
    ])
      should(otherWords).not.containEql(gone);
  });

  it('should name the verbs that exist, and the CLI declares each of them', () => {
    for (const named of ['ferret move', 'login signin', '} logs ', '} status ', 'task stage'])
      should(otherWords).containEql(named);
    should(otherWords).containEql('stop ${id} -r');
    for (const verb of ['ferret move <id>', 'stop [ferret]', 'login signin'])
      should(source).containEql(`verb('${verb}`);
    // `logs` and `status` are the investigator's first steps; `task stage` is the lane move of a lead that was started again.
    const others = declared(
      'plugins/conversation/manifest/actions',
      'core/ferrets/manifest/actions',
      'plugins/board/manifest.ts',
    );
    for (const verb of ['logs', 'status [id]', 'task stage']) should(others).containEql(`verb('${verb}`);
  });

  // EVERY command any Warden text names must be a verb the CLI declares (the first one or two words after `fy` / `${cli}`). Read from the
  // sources, so a new text cannot name a command that does not exist. It cannot see WHETHER THE READER MAY RUN IT (a ferret may not sign a login in).
  it('should name only verbs that a manifest declares, in every text of the Warden', () => {
    const declaredVerbs = new Set<string>();
    const manifestFiles: string[] = [];
    for (const group of ['core', 'plugins'])
      for (const pack of readdirSync(join(packages, group))) {
        // Only a pack's own `manifest.ts` and the files under its `manifest/` folder: never a walk of the whole pack (its node_modules links back into
        // the workspace, and a recursive read of that is endless).
        const root = join(packages, group, pack);
        const folder = join(root, 'manifest');
        const files = [
          ...(existsSync(join(root, 'manifest.ts')) ? [join(root, 'manifest.ts')] : []),
          ...(existsSync(folder)
            ? readdirSync(folder, { recursive: true, encoding: 'utf8' })
                .filter(name => name.endsWith('.ts'))
                .map(name => join(folder, name))
            : []),
        ];
        manifestFiles.push(...files);
        for (const file of files)
          for (const [, verbText] of readFileSync(file, 'utf8').matchAll(/verb\('([^']+)'/gu)) {
            // The words before the first argument (`signal <kind>` is `signal`; `ferret move <id>` is `ferret move`), and their first two.
            const argAt = (verbText ?? '').split(' ').findIndex(word => word.startsWith('<') || word.startsWith('['));
            const words = (verbText ?? '').split(' ').slice(0, argAt < 0 ? undefined : argAt);
            declaredVerbs.add(words.join(' '));
            declaredVerbs.add(words.slice(0, 2).join(' '));
          }
      }
    // A walk that goes round (a link back into the workspace) or reads a pack whole would show here as a list that is far too long or holds
    // node_modules: the row goes red on that, rather than running without end.
    should(manifestFiles.some(file => file.includes('node_modules'))).equal(false);
    should(manifestFiles.length).be.within(1, 400);
    const lib = join(packages, 'plugins/warden/daemon/lib');
    const unknown: string[] = [];
    for (const name of readdirSync(lib).filter(file => file.endsWith('.ts'))) {
      const text = readFileSync(join(lib, name), 'utf8');
      for (const [, first, second] of text.matchAll(/`(?:fy|\$\{cli\}) ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?/gu)) {
        const two = second === undefined ? undefined : `${first} ${second}`;
        const ok = (two !== undefined && declaredVerbs.has(two)) || (first !== undefined && declaredVerbs.has(first));
        if (!ok) unknown.push(`${name}: fy ${two ?? first}`);
      }
    }
    should(unknown).eql([]);
  });

  it('should only offer flags that the move verb declares', () => {
    should(source).containEql("flag: '-a, --agent <agent>'");
    should(source).containEql("flag: '--conversation <choice>'");
  });
});

describe('what a lead is told about a start that is slow', () => {
  it('should say how long, that nothing was stopped or restarted, and offer the lead a wait or a stop', () => {
    // Arrange
    const cause: LeadCause = { kind: 'slow_start', startingMin: 7, asOf: '2026-12-22T23:42:00.000Z' };

    // Act
    const report = buildLeadReport(WREN, cause);
    const message = leadMessage(report);

    // Assert
    should(report.kind).equal('slow_start');
    should(report.happened).equal('wren had been starting for 7 min and was not ready as of Dec 22, 3:42 PM PST.');
    should(report.options.flatMap(option => option.commands)).eql(['fy stop wren-1']);
    should(message).containEql('stopped and restarted nothing');
    should(message).containEql('It may be ready by now: look at its state first');
    should(message).containEql('Leave it if it is ready now');
  });

  it('should tell one slow start from another by how long it has run', () => {
    // Arrange
    const at = '2026-12-22T23:42:00.000Z';

    // Act / Assert
    should(causeDetail({ kind: 'slow_start', startingMin: 7, asOf: at })).equal(7);
    should(causeDetail({ kind: 'slow_start', startingMin: 9, asOf: at })).equal(9);
  });
});

describe('the owner’s first line of a death and of a silent ferret', () => {
  const LONG = { id: 'long-1', name: 'a-ferret-with-a-very-long-callsign-of-more-than-fifty-characters' };
  const words = (name: typeof WREN, cause: LeadCause) => {
    const notice = leadOwnerNotice(buildLeadReport(name, cause));
    checkNoticeWords({ title: notice.subject, why: notice.why });
    return notice;
  };

  it('should open with "It runs again. Nothing to do." when the Warden started it again, and keep the cause below', () => {
    const notice = words(LONG, {
      kind: 'died',
      dying: 'died because its terminal disappeared',
      diedAt: '2026-12-18T10:00:00.000Z',
      unrecorded: true,
      outcome: { status: 'revived' },
    });
    should(notice.why.split('\n')[0]).equal('It runs again. Nothing to do.');
    should(notice.why).containEql('died because its terminal disappeared at Dec 18, 2:00 AM PST');
    should(notice.why).containEql('nobody asked for this');
  });

  it('should open with "It is stopped if you still need it" when it was not started again, with the command below', () => {
    const notice = words(WREN, died({ code: 'cooldown' }));
    should(notice.why.split('\n')[0]).equal('It is stopped. Start it again if you still need it.');
    should(notice.why).containEql('`fy resume wren-1`');
  });

  it('should keep the full text for the lead of an ended ferret', () => {
    const message = leadMessage(buildLeadReport(WREN, died({ code: 'hourly_cap', times: 3, cap: 3 })));
    should(message).not.containEql('It is stopped. Start it again if you still need it.');
    should(message).containEql('The Warden did not start it again.');
  });

  it('should say a silent ferret "does not answer", in plain words, with a worst-case name', () => {
    const notice = words(LONG, { kind: 'unanswered', stopped: true });
    should(notice.subject).match(/ does not answer$/u);
    should(notice.why.split('\n')[0]).containEql('does not answer, so the Warden stopped it.');
    should(notice.why).not.match(/nudge|interrupt/iu);
  });

  it('should say a refused restart in plain words and keep the reason below', () => {
    const notice = words(WREN, {
      kind: 'unanswered',
      stopped: false,
      restart: 'refused',
      restartWhy: 'the budget is spent',
    });
    should(notice.why.split('\n')[0]).equal('The Warden did not restart wren: it was not safe to do so.');
    should(notice.why).containEql('the budget is spent');
  });
});

describe('the first line of a death by what is known', () => {
  const base = {
    kind: 'died' as const,
    dying: 'died because the agent crashed (exit 2)',
    diedAt: '2026-12-18T10:00:00.000Z',
  };
  const line = (cause: LeadCause): string => {
    const notice = leadOwnerNotice(buildLeadReport(WREN, cause));
    checkNoticeWords({ title: notice.subject, why: notice.why });
    return notice.why.split('\n')[0] ?? '';
  };

  it('should not say it runs when it is not known whether the start happened, to the owner or the lead', () => {
    const cause: LeadCause = { ...base, outcome: { status: 'revived' }, doubt: 'start_unknown' };
    const report = buildLeadReport(WREN, cause);
    should(line(cause)).equal('It may still be stopped. Have a look at it.');
    should(report.happened).containEql('The Warden tried to start it again; whether it runs is not known.');
    should(report.happened).not.containEql('has started it again');
    should(report.options.flatMap(option => option.commands)).containEql('fy resume wren-1');
  });

  it('should say it runs but was not told, to the owner and the lead', () => {
    const cause: LeadCause = { ...base, outcome: { status: 'revived' }, doubt: 'not_told' };
    should(line(cause)).equal('It runs again, but the Warden could not tell it why. Send it a message if needed.');
    should(buildLeadReport(WREN, cause).happened).containEql('could not confirm that it told it why');
  });

  it('should keep the saved outcome of a doubtful revive exactly as it was', () => {
    should(causeDetail({ ...base, outcome: { status: 'revived' }, doubt: 'not_told' })).eql({ status: 'revived' });
  });

  const left = (why: LeftWhy, doubt?: 'start_unknown'): LeadCause => ({
    ...base,
    outcome: { status: 'left', why },
    ...(doubt === undefined ? {} : { doubt }),
  });
  it('should say per reason why a ferret was left stopped, and only what is known', () => {
    should(line(left({ code: 'stopped' }))).equal('It was stopped on purpose. Nothing to do.');
    should(line(left({ code: 'lease_held' }))).equal('It is stopped. Start it again when the other writer is done.');
    should(line(left({ code: 'breaker_open', until: '2026-12-18T21:00:00.000Z' }))).equal(
      'It is stopped. Start it again after Dec 18, 1:00 PM PST if it is still stopped.',
    );
    should(line(left({ code: 'breaker_open' }))).equal(
      'It is stopped. Restarts are paused because ferrets kept dying.',
    );
    should(line(left({ code: 'refused', reason: 'its folder is gone' }, 'start_unknown'))).equal(
      'It may still be stopped. Have a look at it.',
    );
    const unknown = buildLeadReport(WREN, left({ code: 'refused', reason: 'Warden could not tell' }, 'start_unknown'));
    should(unknown.happened).containEql('does not know whether it started it again');
    should(unknown.happened).not.containEql('did not start it again');
    should(unknown.options.map(option => option.label)).eql([
      'Look at it, and leave it if it runs',
      'Start it again yourself if it does not run',
    ]);
    should(unknown.options.flatMap(option => option.commands)).eql(['fy resume wren-1']);
    for (const why of [
      { code: 'cooldown' },
      { code: 'too_old' },
      { code: 'parent_stopped' },
      { code: 'crash_repeat' },
      { code: 'switched_off' },
      { code: 'revive_off' },
      { code: 'resume_not_allowed' },
      { code: 'refused', reason: 'its folder is gone' },
    ] as const)
      should(line(left(why))).equal('It is stopped. Start it again if you still need it.');
  });
});

describe('the first line of a death that hit the hourly cap', () => {
  it('should say it is stopped for now, because the Warden may start it later', () => {
    const notice = leadOwnerNotice(
      buildLeadReport(WREN, {
        kind: 'died',
        dying: 'died because the agent crashed (exit 2)',
        outcome: { status: 'left', why: { code: 'hourly_cap', times: 3, cap: 3 } },
      }),
    );
    checkNoticeWords({ title: notice.subject, why: notice.why });
    should(notice.why.split('\n')[0]).equal('It is stopped for now. Start it again if it is still stopped in an hour.');
  });
});
