import { describe, it } from 'bun:test';
import type { AutoResumeSummary } from '../../../../../daemon/lib/protocol/auto-resume.ts';
import should from 'should';
import {
  AnswerLost,
  LOST_ANSWER_RETRY_MS,
  NoLongerOwed,
} from '../../../../../daemon/lib/session/auto-resume/policy.ts';
import { SAY_NOTHING } from '../../../../../contract/index.ts';
import { AutoResumeService } from '../../../../../daemon/lib/session/auto-resume/service.ts';
import {
  type AutoResumeCandidate,
  type AutoResumeOutcome,
  type AutoResumePorts,
  type AutoResumeSubject,
  defaultAutoResumeSettings,
} from '../../../../../daemon/lib/session/auto-resume/types.ts';

const NOW = '2026-10-21T12:00:00.000Z';
const SETTINGS = { concurrency: 2, staggerMs: 4_000, maxAgeMs: 24 * 3_600_000 };

function candidate(id: string, status = 'running', at = NOW): AutoResumeCandidate {
  return { id, status, at };
}

class Harness {
  ledger: AutoResumeCandidate[] = [];
  ledgerWrites = 0;
  subjects = new Map<string, AutoResumeSubject>();
  unavailable = new Map<string, string>();
  refused = new Map<string, string>();
  /** The refusals that are the resume's own "no longer owed" (the `expect` said no), not a gate or a failed launch. */
  notOwed = new Set<string>();
  resumed: { id: string; message: string | undefined }[] = [];
  journal: { id: string; outcome: AutoResumeOutcome }[] = [];
  summaries: AutoResumeSummary[] = [];
  sleeps: number[] = [];
  enabled = true;
  summaryFails = false;
  journalFails = false;
  ledgerWriteFails = false;
  availabilityThrows = false;

  ports(): AutoResumePorts {
    return {
      ledger: {
        read: async () => [...this.ledger],
        write: async next => {
          this.ledgerWrites += 1;
          if (this.ledgerWriteFails) throw new Error('disk full');
          this.ledger = [...next];
        },
      },
      roster: {
        subject: async id => {
          if (id === 'unreadable') throw new Error('unreadable');
          return this.subjects.get(id);
        },
      },
      availability: {
        unavailable: async id => {
          if (this.availabilityThrows) throw new Error('inventory unreadable');
          return this.unavailable.get(id);
        },
      },
      resumer: {
        resume: async (id, message) => {
          const refusal = this.refused.get(id);
          if (refusal !== undefined) throw this.notOwed.has(id) ? new NoLongerOwed(refusal) : new Error(refusal);
          this.resumed.push({ id, message });
        },
      },
      journal: {
        record: async (id, outcome) => {
          if (this.journalFails) throw new Error('journal closed');
          this.journal.push({ id, outcome });
        },
      },
      summary: {
        write: async summary => {
          if (this.summaryFails) throw new Error('read-only');
          this.summaries.push(summary);
        },
      },
      setting: { enabled: async () => this.enabled },
      clock: { now: () => NOW, nowMs: () => Date.parse(NOW) },
      sleep: async milliseconds => {
        this.sleeps.push(milliseconds);
      },
    };
  }

  service(settings = SETTINGS): AutoResumeService {
    return new AutoResumeService(this.ports(), settings);
  }

  fail(id: string, mode: 'auto' | 'interactive' = 'auto'): void {
    this.subjects.set(id, { status: 'failed', mode });
  }
}

describe('auto-resume service', () => {
  it('should ship a default of two at a time, a few seconds apart', () => {
    should(defaultAutoResumeSettings.concurrency).equal(2);
    should(defaultAutoResumeSettings.staggerMs).be.within(2_000, 10_000);
  });

  it('should record found sessions once each, replacing an older entry for the same session', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('a', 'waiting'), candidate('b')];

    // Act
    await h.service().record([candidate('a', 'thinking'), candidate('c')]);

    // Assert
    should(h.ledger.map(entry => `${entry.id}:${entry.status}`)).deepEqual(['b:running', 'a:thinking', 'c:running']);
  });

  it('should write nothing when nothing was found', async () => {
    const h = new Harness();
    await h.service().record([]);
    should(h.ledgerWrites).equal(0);
  });

  it('should do nothing when nothing is owed', async () => {
    const h = new Harness();
    should(await h.service().run()).equal(undefined);
    should(h.ledgerWrites).equal(0);
  });

  it('should leave sessions down and clear the ledger when the setting is off', async () => {
    // Arrange
    const h = new Harness();
    h.enabled = false;
    h.ledger = [candidate('a')];
    h.fail('a');

    // Act
    const actual = await h.service().run();

    // Assert
    should(actual).equal(undefined);
    should(h.ledger).deepEqual([]);
    should(h.resumed).deepEqual([]);
    should(h.summaries).deepEqual([]);
  });

  it('BG-044 should resume nothing, and say so by failing, when the setting is off and the ledger cannot be cleared', async () => {
    // Arrange: off, and the disk refuses the clear.
    const h = new Harness();
    h.enabled = false;
    h.ledger = [candidate('a')];
    h.fail('a');
    h.ledgerWriteFails = true;

    // Act
    const failure = await h
      .service()
      .run()
      .then(
        () => undefined,
        (error: unknown) => error as Error,
      );

    // Assert: the pass fails loudly (the job reports it) and spends nothing; the entry is still owed.
    should(failure?.message).equal('disk full');
    should(h.resumed).deepEqual([]);
    should(h.ledger.map(entry => entry.id)).deepEqual(['a']);
  });

  it('D-89 should fail the pass, spending nothing and keeping the ledger, when the setting cannot be read and nobody stopped the job', async () => {
    // Arrange: the switch question throws; the job was not told to stop.
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    const ports = h.ports();
    ports.setting.enabled = async () => {
      throw new Error('switch unreadable');
    };

    // Act
    const failure = await new AutoResumeService(ports, SETTINGS).run(new AbortController().signal).then(
      () => undefined,
      (error: unknown) => error as Error,
    );

    // Assert: a failed question is not a stop and not a "no": the pass fails loudly and the entry stays owed.
    should(failure?.message).equal('switch unreadable');
    should(h.resumed).deepEqual([]);
    should(h.ledger.map(entry => entry.id)).deepEqual(['a']);
  });

  it('BG-044 should not resume an entry an uncleared ledger kept past a day, when the setting is turned on later', async () => {
    // Arrange: the leftover is 25 h old by the time a later boot finds the switch on (the declared window is 24 h).
    const h = new Harness();
    h.ledger = [candidate('old', 'running', '2026-10-20T11:00:00.000Z'), candidate('new', 'running', NOW)];
    h.fail('old');
    h.fail('new');

    // Act
    await h.service().run();

    // Assert
    should(h.resumed.map(entry => entry.id)).deepEqual(['new']);
  });

  it('should resume a failed session with a notice that fits its mode and turn', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('idle-auto', 'awaiting_user'), candidate('idle-chat', 'awaiting_user')];
    h.fail('idle-auto', 'auto');
    h.fail('idle-chat', 'interactive');

    // Act
    const actual = await h.service({ ...SETTINGS, concurrency: 1 }).run();

    // Assert
    should(actual).deepEqual({ at: NOW, resumed: 2, skipped: [] });
    should(h.resumed.find(entry => entry.id === 'idle-auto')?.message).equal(SAY_NOTHING);
    should(h.resumed.find(entry => entry.id === 'idle-chat')?.message).equal(undefined);
    should(h.journal.map(entry => entry.outcome)).deepEqual([
      { kind: 'resumed', notified: false },
      { kind: 'resumed', notified: false },
    ]);
    should(h.ledger).deepEqual([]);
    should(h.summaries).deepEqual([actual as AutoResumeSummary]);
  });

  it('should bring 23 auto ferrets that sat at their prompt back, and type nothing into any of them', async () => {
    // Arrange: the restart that cost 23 paid turns for nothing
    const h = new Harness();
    const ids = Array.from({ length: 23 }, (_, index) => `rest-${index}`);
    h.ledger = ids.map(id => candidate(id, 'awaiting_user'));
    for (const id of ids) h.fail(id, 'auto');

    // Act
    const actual = await h.service({ ...SETTINGS, concurrency: 2 }).run();

    // Assert: all 23 are back, none was typed to, none counts as told
    should(actual).deepEqual({ at: NOW, resumed: 23, skipped: [] });
    should(h.resumed.map(entry => entry.id).sort()).deepEqual([...ids].sort());
    should(h.resumed.every(entry => entry.message === SAY_NOTHING)).equal(true);
    should(h.journal.every(entry => entry.outcome.kind === 'resumed' && entry.outcome.notified === false)).equal(true);
  });

  it('should still tell the one that was cut in the middle of its turn, once, and bring the finished one back silently', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('cut', 'tool_running'), candidate('rest', 'awaiting_user')];
    h.fail('cut', 'auto');
    h.fail('rest', 'auto');

    // Act
    await h.service({ ...SETTINGS, concurrency: 1 }).run();

    // Assert
    should(h.resumed.find(entry => entry.id === 'cut')?.message).startWith(
      'Ferretry resumed you after the machine restarted mid-turn',
    );
    should(h.resumed.find(entry => entry.id === 'rest')?.message).equal(SAY_NOTHING);
    should(h.journal.map(entry => entry.outcome)).deepEqual([
      { kind: 'resumed', notified: true },
      { kind: 'resumed', notified: false },
    ]);
  });

  it('should leave an owner-stopped, finished, revived or deleted session alone', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('stopped'), candidate('done'), candidate('back'), candidate('gone'), candidate('unreadable')];
    h.subjects.set('stopped', { status: 'stopped', mode: 'auto' });
    h.subjects.set('done', { status: 'completed', mode: 'auto' });
    h.subjects.set('back', { status: 'running', mode: 'auto' });

    // Act
    const actual = await h.service().run();

    // Assert
    should(actual).equal(undefined);
    should(h.resumed).deepEqual([]);
    should(h.journal).deepEqual([]);
    should(h.ledger).deepEqual([]);
  });

  it('should skip a session whose runtime or login cannot serve, and say why', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('ok'), candidate('nologin')];
    h.fail('ok');
    h.fail('nologin');
    h.unavailable.set('nologin', 'the claude-work login has expired');

    // Act
    const actual = await h.service({ ...SETTINGS, concurrency: 1 }).run();

    // Assert
    should(actual).deepEqual({
      at: NOW,
      resumed: 1,
      skipped: [{ sessionId: 'nologin', reason: 'the claude-work login has expired' }],
    });
    should(h.resumed.map(entry => entry.id)).deepEqual(['ok']);
    should(h.journal.at(-1)).deepEqual({
      id: 'nologin',
      outcome: { kind: 'skipped', reason: 'the claude-work login has expired' },
    });
  });

  it('should skip with the reason when availability cannot be read at all', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    h.availabilityThrows = true;

    const actual = await h.service().run();

    should(actual?.skipped).deepEqual([{ sessionId: 'a', reason: 'inventory unreadable' }]);
  });

  it('should skip with the revive refusal when the revive itself fails', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    h.refused.set('a', 'the previous terminal shutdown was not confirmed');

    const actual = await h.service().run();

    should(actual).deepEqual({
      at: NOW,
      resumed: 0,
      skipped: [{ sessionId: 'a', reason: 'the previous terminal shutdown was not confirmed' }],
    });
  });

  for (const up of ['starting', 'working', 'idle'])
    it(`W3-2 should stand down, saying nothing, when the revive is refused because another path left the session ${up}`, async () => {
      // Arrange: the Warden (or a message, or a person) resumed it between the pass's check and its own resume.
      const h = new Harness();
      h.ledger = [candidate('a')];
      h.fail('a');
      h.refused.set('a', 'it is no longer owed this resume');
      h.notOwed.add('a');
      const ports = h.ports();
      const resume = ports.resumer.resume;
      ports.resumer.resume = async (id, message) => {
        h.subjects.set(id, { status: up, mode: 'auto' });
        await resume(id, message);
      };

      // Act
      const actual = await new AutoResumeService(ports, SETTINGS).run();

      // Assert: no skipped line, no summary, nothing left owed.
      should(actual).equal(undefined);
      should(h.journal).deepEqual([]);
      should(h.summaries).deepEqual([]);
      should(h.ledger).deepEqual([]);
    });

  it('W3-2 should still say why when the "no longer owed" revive left the session stopped (the owner stopped it)', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    h.refused.set('a', 'it is no longer owed this resume');
    h.notOwed.add('a');
    const ports = h.ports();
    const resume = ports.resumer.resume;
    ports.resumer.resume = async (id, message) => {
      h.subjects.set(id, { status: 'stopped', mode: 'auto' });
      await resume(id, message);
    };

    const actual = await new AutoResumeService(ports, SETTINGS).run();

    should(actual?.skipped).deepEqual([{ sessionId: 'a', reason: 'it is no longer owed this resume' }]);
  });

  for (const left of ['starting', 'working', 'stopped'])
    it(`W3-3 should say why when the revive FAILED (not a "no longer owed" refusal) and left the record ${left}: a failed launch whose pane would not stop leaves it starting`, async () => {
      const h = new Harness();
      h.ledger = [candidate('a')];
      h.fail('a');
      h.refused.set('a', 'the failed launch still has a process that could not be stopped');
      const ports = h.ports();
      const resume = ports.resumer.resume;
      ports.resumer.resume = async (id, message) => {
        h.subjects.set(id, { status: left, mode: 'auto' });
        await resume(id, message);
      };

      const actual = await new AutoResumeService(ports, SETTINGS).run();

      should(actual?.skipped).deepEqual([
        { sessionId: 'a', reason: 'the failed launch still has a process that could not be stopped' },
      ]);
      should(h.journal.map(entry => entry.outcome.kind)).deepEqual(['skipped']);
      should(h.summaries).have.length(1);
    });

  it('should skip with the text of a non-error refusal', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    const ports = h.ports();
    const service = new AutoResumeService(
      {
        ...ports,
        resumer: {
          resume: async () => {
            throw 'plain refusal';
          },
        },
      },
      SETTINGS,
    );

    const actual = await service.run();

    should(actual?.skipped).deepEqual([{ sessionId: 'a', reason: 'plain refusal' }]);
  });

  it('should revive two at a time, a few seconds apart', async () => {
    // Arrange
    const h = new Harness();
    const ids = ['a', 'b', 'c', 'd', 'e'];
    h.ledger = ids.map(id => candidate(id));
    for (const id of ids) h.fail(id);

    // Act
    const actual = await h.service().run();

    // Assert
    should(actual?.resumed).equal(5);
    // The second worker starts one stagger after the first; each waits a stagger between its own.
    should(h.sleeps.filter(ms => ms === 4_000).length).equal(1 + 3);
    should(h.resumed.map(entry => entry.id).sort()).deepEqual(ids);
  });

  it('should never start more workers than there are sessions', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');

    await h.service().run();

    should(h.sleeps).deepEqual([]);
  });

  it('should not retry stale entries and should forget them', async () => {
    const h = new Harness();
    h.ledger = [candidate('ancient', 'running', '2026-10-01T00:00:00.000Z'), candidate('fresh')];
    h.fail('ancient');
    h.fail('fresh');

    const actual = await h.service().run();

    should(actual?.resumed).equal(1);
    should(h.resumed.map(entry => entry.id)).deepEqual(['fresh']);
    should(h.ledger).deepEqual([]);
  });

  it('should keep what is still owed in the ledger so a second outage mid-pass loses nothing', async () => {
    // Arrange
    const h = new Harness();
    h.ledger = [candidate('a'), candidate('b'), candidate('c')];
    for (const id of ['a', 'b', 'c']) h.fail(id);
    const ports = h.ports();
    let calls = 0;
    const dying = new AutoResumeService(
      {
        ...ports,
        resumer: {
          resume: async (id, message) => {
            calls += 1;
            if (calls === 2) throw new Error('host went down again');
            await ports.resumer.resume(id, message);
          },
        },
        sleep: async () => {
          if (calls >= 2) throw new Error('process killed');
        },
      },
      { ...SETTINGS, concurrency: 1 },
    );

    // Act
    await dying.run().catch(() => undefined);

    // Assert: the entry that was in flight and the one after it are still owed
    should(h.ledger.map(entry => entry.id)).not.containEql('a');
    should(h.ledger.length).be.aboveOrEqual(1);
  });

  it('should still answer when the summary, journal or ledger cannot be written', async () => {
    const h = new Harness();
    h.ledger = [candidate('a')];
    h.fail('a');
    h.summaryFails = true;
    h.journalFails = true;
    h.ledgerWriteFails = true;

    const actual = await h.service().run();

    should(actual?.resumed).equal(1);
  });
});

describe('a ferret whose runtime answer was lost', () => {
  /** Two workers, and a wait that lasts until the test ends it. */
  const world = (lostFor: (id: string, ask: number) => boolean) => {
    const h = new Harness();
    const asked: string[] = [];
    const waits: { readonly ms: number; readonly over: () => void; readonly fail: () => void }[] = [];
    const ports: AutoResumePorts = {
      ...h.ports(),
      availability: {
        unavailable: async id => {
          asked.push(id);
          if (lostFor(id, asked.filter(seen => seen === id).length)) throw new AnswerLost('no answer');
          return undefined;
        },
      },
      sleep: (ms, signal) =>
        LOST_ANSWER_RETRY_MS.includes(ms)
          ? new Promise((over, fail) => {
              waits.push({ ms, over, fail: () => fail(new Error('stopped')) });
              signal?.addEventListener('abort', () => over(), { once: true });
            })
          : Promise.resolve(),
    };
    const owe = (...ids: string[]): void => {
      h.ledger = ids.map(id => candidate(id));
      for (const id of ids) h.fail(id);
    };
    /** Runs until `done` holds: the pass is promise chains only, so a turn of the loop runs whatever is ready. */
    const until = async (done: () => boolean): Promise<void> => {
      for (let turn = 0; turn < 1_000 && !done(); turn += 1) await new Promise(resolve => setImmediate(resolve));
      should(done()).equal(true);
    };
    return { h, asked, waits, owe, until, service: new AutoResumeService(ports, { ...SETTINGS, staggerMs: 0 }) };
  };

  it('should wait outside the worker slots: both slots lost, and the ferrets behind them still start', async () => {
    const w = world((id, ask) => id.startsWith('lost') && ask === 1);
    w.owe('lost-1', 'lost-2', 'b', 'c');

    const pass = w.service.run();
    await w.until(() => w.h.resumed.length === 2);

    // Nobody has ended a wait yet: a wait inside a slot would have left b and c down.
    should(w.h.resumed.map(one => one.id).sort()).deepEqual(['b', 'c']);
    should(w.waits.map(wait => wait.ms)).deepEqual([LOST_ANSWER_RETRY_MS[0], LOST_ANSWER_RETRY_MS[0]]);
    for (const wait of w.waits) wait.over();
    await pass;
    should(w.h.resumed.map(one => one.id).sort()).deepEqual(['b', 'c', 'lost-1', 'lost-2']);
  });

  it('should ask three times in all, then skip it with the reason', async () => {
    const w = world(() => true);
    w.owe('a');
    const pass = w.service.run();
    for (let ask = 1; ask <= LOST_ANSWER_RETRY_MS.length; ask += 1) {
      await w.until(() => w.waits.length === ask);
      w.waits[ask - 1]?.over();
    }
    const summary = await pass;
    should(w.asked).deepEqual(['a', 'a', 'a']);
    should(w.waits.map(wait => wait.ms)).deepEqual([...LOST_ANSWER_RETRY_MS]);
    should(w.h.resumed).deepEqual([]);
    should(JSON.stringify(summary)).containEql('no answer');
  });

  it('should end the pass on a stop while one waits, resuming it no more', async () => {
    const w = world(() => true);
    w.owe('a');
    const stop = new AbortController();
    const pass = w.service.run(stop.signal);
    await w.until(() => w.waits.length === 1);
    stop.abort();
    await pass;
    should(w.asked).deepEqual(['a']);
    should(w.h.resumed).deepEqual([]);
  });
});
