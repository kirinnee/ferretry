/**
 * A COMPUTER restart brings a loop's members back through the money door at the busiest moment of the machine. A refusal that PASSES
 * (the door could not answer yet, or only other ferrets' reserves fill the limit) is asked again every 15 s for up to 5 minutes; a FINAL
 * refusal (the run ended or was stopped, a limit reached) is skipped at once, so a member of a run stopped for money while Ferretry was away never
 * comes back. Only `refusal.passes === true` (read in modules/auto-resume.ts) is a passing refusal: never the kind.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  MONEY_RESUME_RETRY_MS,
  MONEY_RESUME_TRIES,
  MoneyWaits,
} from '../../../../../daemon/lib/session/auto-resume/policy.ts';
import { AutoResumeService } from '../../../../../daemon/lib/session/auto-resume/service.ts';
import type {
  AutoResumeOutcome,
  AutoResumePorts,
  AutoResumeSubject,
} from '../../../../../daemon/lib/session/auto-resume/types.ts';

const NOW = '2026-10-21T12:00:00.000Z';
const SETTINGS = { concurrency: 2, staggerMs: 0, maxAgeMs: 24 * 3_600_000 };

/** The money door answers `answers[n]` to the n-th resume of a ferret: an Error, a MoneyWaits (passing) or undefined (yes). */
const world = (answers: Record<string, readonly (Error | undefined)[]>) => {
  let ledger = Object.keys(answers).map(id => ({ id, status: 'running', at: NOW }));
  const subjects = new Map<string, AutoResumeSubject>(
    Object.keys(answers).map(id => [id, { status: 'failed', mode: 'auto' as const }]),
  );
  const asked: string[] = [];
  const launched: string[] = [];
  const journal: { id: string; outcome: AutoResumeOutcome }[] = [];
  const sleeps: number[] = [];
  const ports: AutoResumePorts = {
    ledger: {
      read: async () => [...ledger],
      write: async next => {
        ledger = [...next];
      },
    },
    roster: { subject: async id => subjects.get(id) },
    availability: { unavailable: async () => undefined },
    resumer: {
      resume: async id => {
        asked.push(id);
        const answer = answers[id]?.[Math.min(asked.filter(each => each === id).length, answers[id]?.length ?? 1) - 1];
        if (answer !== undefined) throw answer;
        launched.push(id);
      },
    },
    journal: { record: async (id, outcome) => void journal.push({ id, outcome }) },
    summary: { write: async () => undefined },
    setting: { enabled: async () => true },
    clock: { now: () => NOW, nowMs: () => Date.parse(NOW) },
    sleep: async ms => void sleeps.push(ms),
  };
  return { service: new AutoResumeService(ports, SETTINGS), asked, launched, journal, sleeps };
};

const waits = (): MoneyWaits => new MoneyWaits('Loops could not check this run’s money. Try again.');

describe('a member refused by the money door at boot', () => {
  it('is asked again every 15 s while the refusal passes, and the SAME ferret comes back with one launch', async () => {
    const w = world({ a: [waits(), waits(), undefined] });
    const summary = await w.service.run();
    should(w.asked).deepEqual(['a', 'a', 'a']);
    should(w.launched).deepEqual(['a']);
    should(w.sleeps).deepEqual([MONEY_RESUME_RETRY_MS, MONEY_RESUME_RETRY_MS]);
    should(summary?.resumed).equal(1);
  });

  it('is skipped at once when the refusal is final (the run was stopped for money while Ferretry was away)', async () => {
    const w = world({ a: [new Error('This run was stopped for money.')] });
    const summary = await w.service.run();
    should(w.asked).deepEqual(['a']);
    should(w.launched).deepEqual([]);
    should(w.sleeps).deepEqual([]);
    should(summary?.skipped.map(each => each.sessionId)).deepEqual(['a']);
  });

  it('stops asking at the first final refusal, even after passing ones', async () => {
    const w = world({ a: [waits(), new Error('This run ended.')] });
    await w.service.run();
    should(w.asked).deepEqual(['a', 'a']);
    should(w.launched).deepEqual([]);
  });

  it('is given up after five minutes of passing refusals, with the reason', async () => {
    const w = world({ a: [waits()] });
    const summary = await w.service.run();
    should(w.asked.length).equal(MONEY_RESUME_TRIES + 1);
    should(MONEY_RESUME_RETRY_MS * MONEY_RESUME_TRIES).equal(5 * 60_000);
    should(w.launched).deepEqual([]);
    should(JSON.stringify(summary)).containEql('Loops could not check');
  });

  it('does not hold the others: one ferret waiting, the next resumes', async () => {
    const w = world({ a: [waits(), undefined], b: [undefined] });
    await w.service.run();
    should(w.launched.sort()).deepEqual(['a', 'b']);
  });
});
