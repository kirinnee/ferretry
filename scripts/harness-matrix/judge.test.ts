/**
 * Tests of the judge, with made-up facts only. For every rule that the independent read of f1148be596 found too lenient there is one case
 * that the OLD judge called green and this one calls red: the green twin right beside it proves the rule is not simply always red.
 */
import { describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProblems } from './build-check.ts';
import { listFerrets } from './ctx.ts';
import { exitCodeOf, judge, judgeRow, rowsOfStep, type Verdict } from './judge.ts';
import { startModel } from './model.ts';
import { claude } from './programs/claude.ts';
import { codex } from './programs/codex.ts';

type Facts = Record<string, unknown>;
const green = (v: Verdict): void => expect(v.problems).toEqual([]);
const red = (v: Verdict, word: RegExp): void => {
  expect(v.pass).toBe(false);
  expect(v.problems.join(' | ')).toMatch(word);
};

// ---------- (A) every promised row really done ----------
describe('A: one rule for the whole tool', () => {
  const g: Verdict = { pass: true, problems: [], seen: '' };
  it('a green row beside a "not run" row is not a green run (it was exit 0)', () => {
    expect(exitCodeOf([g, { ...g, pass: false, notRun: 'no build before' }], 2)).toBe(3);
    expect(exitCodeOf([g, g], 2)).toBe(0);
  });
  it('a row that was asked for and is missing fails (fewer rows than asked)', () => {
    expect(exitCodeOf([g], 2)).toBe(1);
  });
  it('a red or a RIG row fails; red wins over RIG', () => {
    expect(exitCodeOf([g, { ...g, pass: false }], 2)).toBe(1);
    expect(exitCodeOf([g, { ...g, pass: false, rig: 'x' }], 2)).toBe(4);
    expect(
      exitCodeOf(
        [
          { ...g, pass: false },
          { ...g, pass: false, rig: 'x' },
        ],
        2,
      ),
    ).toBe(1);
  });
  it('a probe is never a test: probes alone are not exit 0, and next to tests they do not change it', () => {
    const p: Verdict = { pass: false, problems: [], seen: '', probe: true, notRun: 'probe' };
    expect(exitCodeOf([p, p], 2)).toBe(3);
    expect(exitCodeOf([g, p], 2)).toBe(0);
    expect(judge('x1', { results: ['a'] }).probe).toBe(true);
    expect(judge('x2', { results: ['a'] }).pass).toBe(false);
  });
  it('n/a is only what the program file declares, and it is never green nor a failure', () => {
    const na: Verdict = { pass: false, problems: [], seen: '', na: 'x' };
    expect(exitCodeOf([g, na], 2)).toBe(0);
    expect(exitCodeOf([na, na], 2)).toBe(3);
    expect(judgeRow('11d', {}, codex.notApplicable).na).toBeDefined();
    expect(judgeRow('11d', {}, claude.notApplicable).na).toBeUndefined();
  });
  it('the list of allowed n/a rows is pinned: a new entry needs a change somebody reads', () => {
    expect(Object.keys(codex.notApplicable)).toEqual(['11d']);
    expect(Object.keys(claude.notApplicable)).toEqual([]);
  });
  it('step 11 is two rows', () => expect(rowsOfStep('11')).toEqual(['11', '11d']));
});

// ---------- (B) step 2 ----------
const killOk = {
  late: false,
  never: false,
  stopped: true,
  newDaemon: true,
  typed: 1,
  answered: true,
  answeredAfter: true,
  said: true,
  restartMs: 5000,
};
const rowOk = { started: true, typed: 1, answered: true, said: true };
const two = (over: Facts = {}): Facts => ({
  n: 2,
  killsAsked: 3,
  quiet: [rowOk, rowOk],
  busy: [rowOk, rowOk],
  killed: [killOk, killOk, killOk],
  ...over,
});
describe('B: step 2', () => {
  it('green twin', () => green(judge('2', two())));
  it('10 kills asked, only 3 landed (old: >= 3 was enough)', () =>
    red(judge('2', two({ killsAsked: 10 })), /3 of the 10 kills asked for landed/));
  it('the answer did not come AFTER the restart', () =>
    red(judge('2', two({ killed: [killOk, killOk, { ...killOk, answeredAfter: false }] })), /AFTER the restart/));
  it('the daemon did not really end (old: only a note)', () =>
    red(judge('2', two({ killed: [killOk, killOk, { ...killOk, stopped: false }] })), /AFTER the restart/));
  it('no new daemon came up', () =>
    red(judge('2', two({ killed: [killOk, killOk, { ...killOk, newDaemon: false }] })), /new daemon/));
  it('fewer rounds than asked', () => red(judge('2', two({ quiet: [rowOk] })), /only 1 of 2 rounds/));
  it('a late kill is not counted, never dropped silently', () =>
    red(judge('2', two({ killed: [killOk, killOk, { ...killOk, late: true }] })), /2 of the 3 kills/));
});
describe('B: step 3', () => {
  const h = (k: number): Facts => ({
    k,
    offsetMs: 0,
    seen: true,
    sendCode: 0,
    sendSaid: '',
    firstTyped: 1,
    messageTyped: 1,
    bothAnswered: true,
    firstSaid: true,
    messageSaid: true,
    orderedRight: true,
    stateAtEnd: 'idle',
  });
  const three = (over: Facts = {}): Facts => ({
    leadStarted: true,
    leadAnswered: true,
    helperCount: 4,
    helpers: [h(1), h(2), h(3), h(4)],
    ...over,
  });
  it('green twin', () => green(judge('3', three())));
  it('only three of the four helpers (old: two were enough, a "held" one was left out)', () =>
    red(
      judge('3', three({ helperCount: 3, helpers: [h(1), h(2), h(3), { k: 4, offsetMs: 8000, seen: false }] })),
      /3 of the 4 helpers/,
    ));
  it('helpers the start line holds for LOAD are NOT MEASURED, not red and not green', () => {
    const v = judge(
      '3',
      three({
        helpers: [
          h(1),
          h(2),
          { ...h(3), bothAnswered: false, firstTyped: 0, messageTyped: 0, stateAtEnd: 'starting', waitingFor: 'load' },
          h(4),
        ],
      }),
    );
    expect(v.notRun).toMatch(/NOT MEASURED.*1 helper/);
    expect(v.pass).toBe(false);
  });
  it('a helper that waits for load but still answered everything is green', () =>
    green(judge('3', three({ helpers: [h(1), h(2), h(3), { ...h(4), waitingFor: 'load' }] }))));
  it('a helper held in the start line for another reason is still a failure', () =>
    red(
      judge(
        '3',
        three({
          helpers: [h(1), h(2), h(3), { ...h(4), bothAnswered: false, stateAtEnd: 'starting', waitingFor: 'slot' }],
        }),
      ),
      /not both answered/,
    ));
  it('a helper held in the start line is a failure', () =>
    red(
      judge('3', three({ helpers: [h(1), h(2), h(3), { ...h(4), bothAnswered: false, stateAtEnd: 'starting' }] })),
      /not both answered/,
    ));
});
describe('B: step 6', () => {
  const six = (over: Facts = {}): Facts => ({
    started: true,
    firstAnswered: true,
    firstSaid: true,
    stopStatus: 200,
    stopped: true,
    stateAfterStop: 'stopped',
    resumeStatus: 200,
    secondAnswered: true,
    secondAfterResume: true,
    secondSaid: true,
    firstTypedAfterResume: 1,
    secondTyped: 1,
    historyKept: true,
    ...over,
  });
  it('green twin', () => green(judge('6', six())));
  it('not really stopped (state starting counted as "not running" before)', () =>
    red(judge('6', six({ stateAfterStop: 'starting', stopped: false })), /not stopped before the resume/));
  it('history kept needs the first task AND the new message', () =>
    red(judge('6', six({ historyKept: false })), /did not go on/));
});
describe('B: step 6b', () => {
  const at = (name: string, over: Facts = {}): Facts => ({
    name,
    ready: true,
    stopStatus: 200,
    stopMs: 500,
    stateAfterStop: 'stopped',
    resumeStatus: 200,
    goesOn: true,
    firstTyped: 1,
    secondTyped: 1,
    ...over,
  });
  const names = [
    'at its prompt',
    'words in its box',
    'a dialog open',
    'a tool runs',
    'a job in the background',
    'it hangs',
  ];
  const with1 = (name: string, over: Facts): Facts => ({
    situations: names.map(each => at(each, each === name ? over : {})),
  });
  it('green twin, one that hangs or works ended after its grace', () =>
    green(judge('6b', with1('it hangs', { stopMs: 6_500 }))));
  it('a stop that waits its whole grace for a program that leaves by itself', () =>
    red(judge('6b', with1('at its prompt', { stopMs: 7_000 })), /at its prompt: the stop took 7000 ms/));
  it('a situation left out, or never reached', () => {
    red(judge('6b', { situations: [at('at its prompt')] }), /1 of 6 situations/);
    red(judge('6b', with1('it hangs', { ready: false })), /it hangs: it never came to that/);
  });
  it('not stopped, or a conversation that is not whole after it', () => {
    red(
      judge('6b', with1('a tool runs', { stateAfterStop: 'working' })),
      /a tool runs: stop answered 200, state working/,
    );
    red(judge('6b', with1('a tool runs', { goesOn: false })), /did not go on/);
    red(judge('6b', with1('a tool runs', { firstTyped: 0 })), /stands 0x/);
  });
});
describe('B: step 9', () => {
  const ok = (text: string): Facts => ({ text, error: false });
  const toolsPhase = {
    answered: true,
    typed: 1,
    said: true,
    calls: ['terminal_list', 'browser_list', 'Bash'],
    results: [ok('[]'), ok('[]'), ok('x\nfy-rc=0')],
  };
  const nine = (over: Facts = {}): Facts => ({
    started: true,
    workingBeforeUpdate: true,
    daemonStopped: true,
    daemonReadyAfter: true,
    newPid: true,
    newExeIsBuildUnderTest: true,
    oldExeWasOtherBuild: true,
    phases: {
      first: { answered: true, typed: 1, said: true, calls: [], results: [] },
      queued: toolsPhase,
      late: toolsPhase,
    },
    sleepEnded: true,
    queuedSend: { code: 0, out: '' },
    lateSend: { code: 0, out: '' },
    updateMs: 3000,
    ...over,
  });
  it('green twin', () => green(judge('9', nine())));
  it('a call that was never answered: old judge counted 4 non-empty snapshots', () => {
    const p = { ...toolsPhase, calls: ['terminal_list', 'Bash'], results: [ok('[]'), ok('fy-rc=0')] };
    red(judge('9', nine({ phases: { first: toolsPhase, queued: p, late: toolsPhase } })), /browser_list was called 0x/);
  });
  it('a tool answered with an error flag', () => {
    const p = { ...toolsPhase, results: [{ text: 'boom', error: true }, ok('[]'), ok('fy-rc=0')] };
    red(
      judge('9', nine({ phases: { first: toolsPhase, queued: toolsPhase, late: p } })),
      /terminal_list did not answer without an error/,
    );
  });
  it('fy status ending non-zero', () => {
    const p = { ...toolsPhase, results: [ok('[]'), ok('[]'), ok('fy-rc=1')] };
    red(judge('9', nine({ phases: { first: toolsPhase, queued: p, late: toolsPhase } })), /fy status did not end 0/);
  });
  it('the daemon after the update is the same process or not the build under test', () => {
    red(judge('9', nine({ newPid: false })), /same pid/);
    red(judge('9', nine({ newExeIsBuildUnderTest: false })), /not the program of the build under test/);
    red(judge('9', nine({ oldExeWasOtherBuild: false })), /nothing was updated/);
  });
  it('the old daemon never ended', () => red(judge('9', nine({ daemonStopped: false })), /old daemon did not end/));
  it('row 9a (a message said after the new daemon serves) is judged by the same rules', () => {
    green(judge('9a', nine()));
    red(judge('9a', nine({ newPid: false })), /same pid/);
  });
  it('a foreign daemon on the well-known port is the rig, never red', () => {
    const reason = 'a foreign daemon listens on 127.0.0.1:7457';
    expect(judge('9', nine({ rig: reason })).rig).toBe(reason);
    expect(judge('9', nine({ rig: reason })).pass).toBe(false);
  });
  // ---- the old-pane excuse (huey's musts 1 to 3): the word, inside the swap, with the cure proved, and NOTHING else wrong ----
  const wordPhase = {
    ...toolsPhase,
    results: [
      { text: 'unauthorized', error: true },
      { text: 'unauthorized', error: true },
      ok('unauthorized\nfy-rc=1'),
    ],
  };
  const evidence = (over: Facts = {}): Facts => ({
    wordCalls: 2,
    wordCallsAtSeconds: [0.13, 0.19],
    swapSeconds: 5.2,
    otherRefusals: 0,
    foreignOn7457: true,
    paneKnown: true,
    paneHasHome: false,
    freshPaneHasHome: true,
    restartStatus: 200,
    restartedPaneHasHome: true,
    ...over,
  });
  const withWord = (over: Facts = {}, ev: Facts = {}): Facts =>
    nine({
      afterServe: false,
      phases: { first: toolsPhase, queued: wordPhase, late: toolsPhase },
      oldPaneEvidence: evidence(ev),
      ...over,
    });
  it('the old pane: the word inside the swap with the cure proved is expected, never green, and alone it is not a pass (exit 3)', () => {
    const v = judge('9', withWord());
    expect(v.oldPane).toMatch(/started BEFORE the update/);
    expect(v.pass).toBe(false);
    expect(v.problems).toEqual([]);
    expect(exitCodeOf([v], 1)).toBe(3);
    expect(exitCodeOf([{ pass: true, problems: [], seen: '' }, v], 2)).toBe(0);
    expect(exitCodeOf([{ pass: false, problems: ['x'], seen: '' }, v], 2)).toBe(1);
  });
  it('MUST 1: the excuse hides nothing else: the daemon not back, the same pid, the wrong build, no message answered stay red', () => {
    const broken = withWord({
      daemonReadyAfter: false,
      newPid: false,
      newExeIsBuildUnderTest: false,
      phases: {
        first: { ...toolsPhase, answered: false },
        queued: { ...wordPhase, answered: false },
        late: toolsPhase,
      },
    });
    const v = judge('9', broken);
    expect(v.oldPane).toBeUndefined();
    red(v, /did not come up/);
    expect(exitCodeOf([v], 1)).toBe(1);
    // a facts.oldPane written by a step is no excuse at all any more
    expect(judge('9', nine({ oldPane: 'anything', daemonReadyAfter: false })).oldPane).toBeUndefined();
  });
  it('MUST 1: a refusal with other words beside "unauthorized", or an error that is not the word, stays red', () => {
    const other = {
      ...wordPhase,
      results: [
        { text: 'unauthorized', error: true },
        { text: 'Asks differs between fy and the daemon', error: true },
        ok('x\nfy-rc=0'),
      ],
    };
    red(
      judge('9', withWord({ phases: { first: toolsPhase, queued: other, late: toolsPhase } }, { otherRefusals: 1 })),
      /browser_list did not answer/,
    );
  });
  it('MUST 2: a word call made long after the swap (a credential refused for good) is red, and so is every word in row 9a', () => {
    const late = judge('9', withWord({}, { wordCallsAtSeconds: [0.13, 45.2] }));
    expect(late.oldPane).toBeUndefined();
    // the old step took any word at any time and wrote the excuse into the facts itself: the judge must not honour that
    expect(
      judge('9', withWord({ oldPane: 'written by the step' }, { wordCallsAtSeconds: [45.2] })).oldPane,
    ).toBeUndefined();
    expect(judge('9a', withWord({ afterServe: true, oldPane: 'written by the step' })).oldPane).toBeUndefined();
    red(late, /unauthorized|did not answer/);
    const before = judge('9', withWord({}, { wordCallsAtSeconds: [-3, 0.19] }));
    expect(before.oldPane).toBeUndefined();
    const nineA = judge('9a', withWord({ afterServe: true }));
    expect(nineA.oldPane).toBeUndefined();
    red(nineA, /did not answer without an error/);
  });
  it('MUST 3: no cure proved, no old pane: a fresh ferret without FY_HOME, a restart that failed or a restarted pane without it is red', () => {
    for (const ev of [
      { freshPaneHasHome: false },
      { restartStatus: 404 },
      { restartStatus: 'none' },
      { restartedPaneHasHome: false },
      { foreignOn7457: false },
      { paneKnown: false },
      { paneHasHome: true },
    ]) {
      const v = judge('9', withWord({}, ev));
      expect(v.oldPane).toBeUndefined();
      expect(judge('9', withWord({ oldPane: 'written by the step' }, ev)).oldPane).toBeUndefined();
      expect(v.pass).toBe(false);
      expect(v.problems.length).toBeGreaterThan(0);
    }
  });
});
describe('B2: row 1c reads the ferrets the way the daemon answers (huey must 4)', () => {
  it('the daemon answers GET /v1/ferrets with a plain list: the rig reads json.items, so a ferret left behind by the refused press is seen', async () => {
    const ctx = {
      world: {
        api: async () => ({ status: 200, text: '', json: { items: [{ id: 'my-1', name: 'x', state: 'idle' }] } }),
      },
    };
    const listed = await listFerrets(ctx as never);
    expect(listed.map(f => f.id)).toEqual(['my-1']);
    // and the judge fires on it
    const click = {
      first: { left: false, alert: 'refused' },
      second: { left: true, url: 'u' },
      ferretId: 'my-2',
      modelAnswered: true,
      taskTyped: 1,
    };
    red(judge('1c', { ...click, afterFirst: ['my-1/idle'] }), /left ferrets behind/);
  });
  it('an answer that is not the list is a failure to read, never "no ferrets"', async () => {
    const bad = (status: number, json: Record<string, unknown>) => ({
      world: { api: async () => ({ status, text: 'x', json }) },
    });
    await expect(listFerrets(bad(500, {}) as never)).rejects.toThrow(/did not answer a list/);
    await expect(listFerrets(bad(200, { ferrets: [] }) as never)).rejects.toThrow(/did not answer a list/);
    expect(await listFerrets(bad(200, { items: [] }) as never)).toEqual([]);
  });
  it('the step no longer reads a field the daemon never sends', () => {
    const text = readFileSync(join(import.meta.dir, 'steps/s1-click.ts'), 'utf8');
    expect(text).not.toContain('json.ferrets');
  });
});
describe('B: step 10', () => {
  const run = {
    started: true,
    finished: true,
    results: ['which-fy=/w/bin/fy', 'FY_A FY_B', 'ok status-rc=0'],
    signalCalled: true,
    signalAccepted: true,
    stateAfter: 'idle',
  };
  const ten = (withOther: Facts): Facts => ({ ownFy: '/w/bin/fy', control: run, withOther });
  it('green twin', () => green(judge('10', ten(run))));
  it('no invented rc 0: the call alone is not the proof, the daemon must have recorded the done', () =>
    red(judge('10', ten({ ...run, signalAccepted: false })), /did not record the "done"/));
  it('"unauthorized" in an answer is still red', () =>
    red(
      judge('10', ten({ ...run, results: ['which-fy=/w/bin/fy', 'x', 'unauthorized status-rc=1'] })),
      /unauthorized/,
    ));
});
describe('B: step 11', () => {
  const call = (c: string, text: string, error = false): [string, Facts] => [c, { text, error }];
  const mk = (pairs: [string, Facts][]): Facts => ({ calls: pairs.map(p => p[0]), callResults: pairs.map(p => p[1]) });
  const base = (over: Facts = {}): Facts => ({
    program: 'claude-code',
    editCode: 0,
    started: true,
    finished: true,
    taskSaid: true,
    rulesAll: 1,
    rulesClaudeOnly: 1,
    rulesCodexOnly: 0,
    skillItems: ['matrix-skill'],
    skillListed: 1,
    control: { finished: true, skillListed: 0, skillBody: false },
    forbidden: 'asked',
    forbiddenFileExists: false,
    ...mk([
      call('mcp__matrix-mcp__matrix_ping', 'MATRIX-MCP-ANSWER from x'),
      call('Skill', 'MATRIX-SKILL-BODY hi'),
      call('Bash', 'Permission to use Bash with command touch has been denied', true),
      call('Bash', 'ls: cannot access'),
    ]),
    ...over,
  });
  it('green twin (rows 11 and 11d)', () => {
    green(judge('11', base()));
    green(judge('11d', base()));
  });
  it('no skill item (old: only a note, green)', () => red(judge('11', base({ skillItems: [] })), /no skills item/));
  it('the marker only in a description, not in a call answer', () =>
    red(
      judge('11', base(mk([call('Skill', 'MATRIX-SKILL-BODY'), call('Bash', 'x')]))),
      /tool did not answer its own call/,
    ));
  it('the Skill call returned no text', () =>
    red(
      judge('11', base(mk([call('mcp__m__matrix_ping', 'MATRIX-MCP-ANSWER'), call('Skill', 'Unknown skill', true)]))),
      /did not return the skill text/,
    ));
  it('Claude answers the Skill call with "Launching skill" and hands the text over after it: green only when the body reached the model', () => {
    const launched = mk([
      call('mcp__matrix-mcp__matrix_ping', 'MATRIX-MCP-ANSWER from x'),
      call('Skill', 'Launching skill: matrix-skill'),
      call('Bash', 'Permission to use Bash with command touch has been denied', true),
      call('Bash', 'ls: cannot access'),
    ]);
    green(judge('11', base({ ...launched, skillBody: true })));
    red(judge('11', base({ ...launched, skillBody: false })), /did not return the skill text/);
  });
  it('a touch that failed for another reason is not a denial; no result at all is not a denial', () => {
    red(judge('11d', base(mk([call('Bash', 'touch: cannot touch: No such file', true)]))), /not with a denial/);
    red(judge('11d', base(mk([]))), /never ran the forbidden command/);
  });
  it('a profile that cannot be edited is red, not "not run"', () => {
    const v = judge('11', base({ editCode: 1, say: ['boom'] }));
    expect(v.notRun).toBeUndefined();
    red(v, /could not be edited/);
  });
});

// ---------- (C) the program's own transcript, and a nonce per task ----------
describe('C: the answer counts only when the program said it', () => {
  it('step 2 answered by the model but not in the transcript is red', () =>
    red(judge('2', two({ quiet: [{ ...rowOk, said: false }, rowOk] })), /transcript/));
  it('step 1 likewise', () => {
    const one: Facts = {
      failedStatus: 400,
      failedId: '',
      leftByFailed: [],
      againStarted: true,
      againAnswered: true,
      againTyped: 1,
      againSaid: true,
      plainAnswered: true,
      plainTyped: 1,
      plainSaid: true,
    };
    green(judge('1', one));
    red(judge('1', { ...one, plainSaid: false }), /transcript/);
    red(judge('1', { ...one, failedId: 'my-1' }), /still made a ferret/);
  });
  it('the model answers with the nonce of the task it was given, or says why not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hm-nonce-'));
    const turns = join(dir, 'x', 'sessions', 'abc', 'turns');
    mkdirSync(turns, { recursive: true });
    const withNonce = join(turns, 'turn-001.md');
    const without = join(turns, 'turn-002.md');
    writeFileSync(withNonce, 'MXN-0123456789ab\n');
    writeFileSync(without, 'no nonce here\n');
    const model = startModel('messages');
    const ask = async (path: string): Promise<void> => {
      await fetch(`${model.url}/v1/messages`, {
        method: 'POST',
        body: JSON.stringify({
          model: 'm',
          tools: [{ name: 'Bash' }],
          messages: [{ role: 'user', content: `Read the file ${path} now` }],
        }),
      });
    };
    const dirSessions = (p: string): string => p.replace(`${dir}/x`, `${dir}/x`);
    try {
      await ask(dirSessions(withNonce));
      await ask(dirSessions(without));
      await ask(join(turns, 'turn-003.md'));
      const texts = model.seen.map(s => s.finalText);
      expect(texts[0]).toBe('ACK MXN-0123456789ab');
      expect(model.seen[0]?.nonces).toEqual(['MXN-0123456789ab']);
      expect(texts[1]).toBe('NO-NONCE');
      expect(texts[2]).toBe('NO-FILE');
    } finally {
      model.stop();
    }
  });
});

// ---------- (D) RIG only for a named fault ----------
describe('D: a fault after the press is red', () => {
  const click: Facts = {
    first: { alert: 'failed', left: false },
    second: { left: true, url: '/x', title: 't' },
    ferretId: 'my-1',
    modelAnswered: true,
    taskTyped: 1,
    programSaid: true,
    turnFileHasTask: true,
    chatShowsTask: true,
    afterFirst: [],
  };
  it('green twin', () => green(judge('1c', click)));
  it('a run that broke after a press is red', () =>
    red(judge('1c', { ...click, broke: 'after press 1: page closed' }), /broke after a press/));
  it('the refused first press left a running ferret', () =>
    red(judge('1c', { ...click, afterFirst: ['my-9/working'] }), /left ferrets behind/));
  it('rig only when the facts name a rig fault', () => {
    expect(judge('2', { rig: 'the site build is missing' }).rig).toBe('the site build is missing');
    expect(judge('2', two({ quiet: [] })).rig).toBeUndefined();
  });
});

// ---------- (E) the build ----------
describe('E: the build is what it says', () => {
  const sha = 'a'.repeat(40);
  const hash = 'b'.repeat(64);
  const good = {
    asked: sha,
    builtFrom: `${sha}\n`,
    treeClean: `clean tree t of commit ${sha}`,
    sums: `${hash}  fy\n${hash}  fyd\n`,
    actual: { fy: hash, fyd: hash },
  };
  it('green twin', () => expect(buildProblems(good)).toEqual([]));
  it('a program replaced after the compile (hash differs)', () =>
    expect(buildProblems({ ...good, actual: { fy: hash, fyd: 'c'.repeat(64) } }).join(' ')).toMatch(
      /fyd is not the file that was compiled/,
    ));
  it('no clean-tree proof, no hashes, wrong sha', () => {
    expect(buildProblems({ ...good, treeClean: undefined }).join(' ')).toMatch(/TREE-CLEAN/);
    expect(buildProblems({ ...good, sums: undefined }).join(' ')).toMatch(/SHA256SUMS/);
    expect(buildProblems({ ...good, builtFrom: `${'d'.repeat(40)}\n` }).join(' ')).toMatch(/compiled from/);
  });
});
