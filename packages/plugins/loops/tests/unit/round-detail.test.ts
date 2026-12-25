import { describe, expect, test } from 'bun:test';
import { DEFAULT_ROUNDS, type Ruling } from '../../contract/index.ts';
import { needsLedger } from '../../daemon/lib/rounds/assess.ts';
import { CHOICE_WORDS, OFFERED_CHOICES } from '../../daemon/lib/rounds/breaker.ts';
import { projectRoundDetail } from '../../daemon/lib/rounds/detail.ts';
import {
  currentReviewers,
  currentVerdicts,
  readRoundChecks,
  readRoundLedger,
} from '../../daemon/lib/rounds/snapshot.ts';
import {
  STALLED_TRIP,
  TRIP,
  CHECKPOINT,
  ROLE,
  ROUND,
  RUN,
  VERDICT,
  WATCH,
  detailFacts,
  finding,
  judgement,
  ledger,
} from '../support/detail-facts.ts';
import { HEAD_A, HEAD_B, facts } from '../support/rounds-facts.ts';
import { Fakes } from '../support/rounds-rig.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { memoryDb } from '../support/memory-db.ts';

describe('E17 review probes: the authoritative round detail', () => {
  test('later visit on a previously seen SHA: only an older READY is NOT READY', () => {
    const verdicts = [
      { ...VERDICT, visit: 1 },
      { ...VERDICT, sha: HEAD_B },
    ];
    const view = projectRoundDetail(detailFacts({ verdicts }));
    expect(view.verdicts).toEqual([]);
    expect(view.judge?.outcome).toBe('waiting');
    expect(currentVerdicts({ ...ROUND, checkpoint: null }, [VERDICT])).toEqual([]);
    expect(currentVerdicts(ROUND, [VERDICT])).toEqual([VERDICT]);
  });

  test('a valid ruling weighing all proof and an addressed finding are NOT in Needs', () => {
    const need = finding();
    const addressed = finding({ id: 'fnd-2', issue: 'iss-2' });
    const ruling: Ruling = {
      finding: need,
      round: 2,
      ruledBy: 'lead',
      reason: 'does not block',
      evidenceSeen: need.evidence,
    };
    const held = needsLedger({
      rules: DEFAULT_ROUNDS,
      rounds: [{ n: 2, missed: false, findings: [need, addressed] }],
      rulings: [ruling],
      closed: new Set([addressed.id]),
      rankedParams: undefined,
    });
    const view = projectRoundDetail(detailFacts({ ledger: { ...held, missed: 0, rulings: 1 } }));
    expect(view.needs).toEqual([]);
    expect(view.rulings).toBe(1);
  });

  test('a blocking finding on the SECOND page stays in Needs; BOTH findings and rulings are read to the end', async () => {
    const db = memoryDb();
    const rounds = new RoundStore(new LoopsStore(db), db);
    await rounds.openRound('open', { task: 'F12', n: 1, startedAt: 1 });
    await rounds.updateRound('update', 'F12', 1, { state: 'reviewing', headSha: HEAD_A });
    // Byte-bounded answer pages, not a synthetic count: the first page contains only notes.
    for (let i = 0; i < 24; i++) {
      const note = finding({
        id: `fnd-${i + 1}`,
        issue: `i-${i}`,
        severity: i === 23 ? 'high' : 'low',
        outsideDiff: i !== 23,
        text: 'note',
        evidence: [{ kind: 'test', detail: 'x'.repeat(100_000) }],
      });
      db.exec(
        "INSERT INTO findings (task, round, issue, reviewer, sha, json, lens, write_id) VALUES (?, ?, ?, ?, ?, ?, 'rules', 'seed')",
        ['F12', 1, note.issue, note.reviewer, ROUND.headSha, JSON.stringify(note)],
      );
    }
    const blocked = finding({ id: 'fnd-25', issue: 'iss-last' });
    db.exec(
      "INSERT INTO findings (task, round, issue, reviewer, sha, json, lens, write_id) VALUES (?, ?, ?, ?, ?, ?, 'rules', 'seed')",
      ['F12', 1, blocked.issue, blocked.reviewer, ROUND.headSha, JSON.stringify(blocked)],
    );
    for (let i = 0; i < 24; i++)
      db.exec(
        'INSERT INTO rulings (task, issue, round, ruled_by, reason, finding_id, evidence_seen) VALUES (?, ?, 1, ?, ?, ?, ?)',
        [
          'F12',
          `i-${i}`,
          'lead',
          'does not block',
          `fnd-${i + 1}`,
          JSON.stringify([{ kind: 'test', detail: 'x'.repeat(100_000) }]),
        ],
      );
    const first = await rounds.findingsPage('F12', 1, 0);
    const ruled = await rounds.rulingsPage('F12', 0);
    expect(first.next).not.toBeNull();
    expect(ruled.next).not.toBeNull();
    expect(first.rows.every(row => row.severity === 'low')).toBe(true);
    const loaded = await readRoundLedger(rounds, { task: 'F12', generation: 1 }, facts(), DEFAULT_ROUNDS);
    expect(loaded.open.map(row => row.id)).toEqual(['fnd-25']);
    expect(loaded.rulings).toBe(24);
  });

  test('a tripped run shows its three offered breaker choices and the judge outcome', () => {
    const view = projectRoundDetail(
      detailFacts({
        run: { ...RUN, state: 'tripped', reason: 'The same needs stayed open.' },
        decision: STALLED_TRIP,
        askId: '^A12',
      }),
    );
    expect(view.judge?.outcome).toBe('stop');
    expect(view.breaker?.choices).toEqual(OFFERED_CHOICES.map(choice => ({ choice, ...CHOICE_WORDS[choice] })));
    expect(view.breaker?.choices.map(each => each.choice)).toEqual(['more-rounds', 'change-spec', 'drop']);
    expect(view.breaker?.hold).toBeNull();
    expect(view.breaker?.askId).toBe('^A12');
    expect(view.breaker?.askKey).toBe('loops.held:F12:g1:2');
    expect(
      projectRoundDetail(
        detailFacts({ run: { ...RUN, state: 'tripped', reason: null }, judgement: 'no checkpoint', round: undefined }),
      ).breaker?.askKey,
    ).toBeUndefined();
  });

  test('a refused or not-yet-applied trip offers no command claiming the task is held', () => {
    for (const built of [null, JSON.stringify({ moved: false, reason: 'F12 is at built' })]) {
      const view = projectRoundDetail(
        detailFacts({
          run: { ...RUN, state: 'tripped', reason: 'same needs' },
          decision: { ...STALLED_TRIP, built },
        }),
      );
      expect(view.breaker).toBeNull();
    }
  });

  test('no trip carries the old lift-the-hold sentence: the owner’s item has the buttons now', () => {
    const stalled = projectRoundDetail(
      detailFacts({ run: { ...RUN, state: 'tripped', reason: 'same needs' }, decision: STALLED_TRIP, askId: '^A12' }),
    );
    expect(stalled.breaker?.hold).toBeNull();
    const failed = projectRoundDetail(
      detailFacts({ run: { ...RUN, state: 'tripped', reason: 'deadline' }, decision: TRIP, askId: '^A12' }),
    );
    expect(failed.breaker).toBeNull();
  });

  test('nothing, watch-only, notes, verify, missed rounds and an unreadable judgement stay explicit', async () => {
    const empty = projectRoundDetail(
      detailFacts({
        run: undefined,
        round: undefined,
        judgement: null,
        ledger: { ...ledger(), rounds: [] },
        watch: WATCH,
      }),
    );
    expect(empty).toMatchObject({ run: null, round: null, judge: null, watch: WATCH, verdicts: [] });
    const note = finding({ severity: 'low', evidence: [] });
    const verify = finding({ id: 'v', issue: 'iv', evidence: [{ kind: 'code-reading', detail: 'read the path' }] });
    const loaded = ledger([note, verify]);
    expect(
      projectRoundDetail(
        detailFacts({ ledger: loaded, judgement: 'the head moved', queue: { toStart: [verify], pending: [] } }),
      ),
    ).toMatchObject({
      judge: { outcome: 'waiting' },
      notes: [note],
      verify: [verify],
    });
    const store = {
      roundsOf: async () => [{ ...ROUND, headSha: null, missed: true }],
      findings: async () => [],
      rulings: async () => [],
      closedNeeds: async () => new Set<string>(),
    };
    expect((await readRoundLedger(store, RUN, undefined, DEFAULT_ROUNDS)).missed).toBe(1);
    await readRoundLedger(store, RUN, facts({ performance: { params: ['latency'], mode: 'felt' } }), DEFAULT_ROUNDS);
    await readRoundLedger(store, RUN, facts({ performance: { params: [''], mode: 'felt' } }), DEFAULT_ROUNDS);
  });

  test('latest reviewer seats and CI reads use the shared runner helpers', async () => {
    expect(
      currentReviewers([
        ROLE,
        { ...ROLE, ferret: 'replacement' },
        { ...ROLE, slot: undefined, ferret: 'no-slot' },
        { ...ROLE, role: 'builder' },
      ]),
    ).toEqual(['replacement', 'no-slot']);
    const fakes = new Fakes();
    const spec = judgement().spec;
    expect((await readRoundChecks(fakes.ci, RUN, spec, HEAD_A, { ...CHECKPOINT, commands: [] })).kind).toBe('ready');
    await readRoundChecks(fakes.ci, { ...RUN, config: { ...RUN.config, repo: undefined } }, spec, HEAD_A, {
      ...CHECKPOINT,
      commands: [],
    });
    await readRoundChecks(fakes.ci, { ...RUN, config: { ...RUN.config, branch: undefined } }, spec, HEAD_A, {
      ...CHECKPOINT,
      commands: [],
    });
  });
});

describe('a run the Board completed from outside', () => {
  test('the card says it completed outside the rounds, and shows no judge outcome at all (nothing was judged)', () => {
    const view = projectRoundDetail(
      detailFacts({ run: { ...RUN, state: 'completed', reason: 'F12 was moved to built outside the rounds' } }),
    );

    expect(view.run).toEqual({ state: 'completed', reason: 'F12 was moved to built outside the rounds' });
    expect(view.judge).toBeNull();
  });
});
