/**
 * The one place that turns facts into green or red. A step that cannot say what it saw is never green, and a row that was asked for
 * but not really done is never green either: missing facts, an empty list, fewer rounds than asked, "not run" — all of them fail.
 * `judge.test.ts` holds, for every rule here, a made-up set of facts that the old judge passed and this one fails.
 */
import type { Facts } from './ctx.ts';

export interface Verdict {
  readonly pass: boolean;
  /** One line per thing that was wrong; empty when green. */
  readonly problems: readonly string[];
  /** A short line of what was seen (for the table). */
  readonly seen: string;
  /** Set when the step could not be judged (a machine too busy, a rig that did not hold): the field says "not run, because …". Fails the exit code. */
  readonly notRun?: string;
  /** Set only for a NAMED fault of the rig itself (a missing build, a site that is not there, a world that did not come up): the table says RIG and why, never RED. */
  readonly rig?: string;
  /** A diagnostic probe: it says what it saw, is never a test, and never makes a run green. */
  readonly probe?: boolean;
  /** The program declared this row "n/a, because …" in its own file (fixed before the run): printed beside the green count, never green. */
  readonly na?: string;
  /** Expected, not a fault: the ferret was started before the update and keeps its old pane until its CLI is restarted. Printed as "OLD PANE, expected", never green, never RIG, never red. */
  readonly oldPane?: string;
}

const rec = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const recs = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(rec) : []);
const strs = (value: unknown): string[] => (Array.isArray(value) ? value.map(v => String(v)) : []);
const num = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN);

interface CallResult {
  readonly call: string;
  readonly text: string;
  readonly error: boolean;
}

/** The calls the program made after a task, each with what it answered (paired by position). */
const callsOf = (calls: unknown, results: unknown): CallResult[] => {
  const names = strs(calls);
  const answers = recs(results);
  return names.map((call, i) => ({
    call,
    text: String(answers[i]?.text ?? ''),
    error: answers[i]?.error === true,
  }));
};

/** What a refused or missing Ferretry tool says (the words of the fault, and a missing tool). */
const REFUSED =
  /unsupported call|differs between fy|NOT sent|restart the daemon|update fy|refused|unauthori[sz]ed|NO-SUCH-TOOL|no such tool|tool .* not found|could not start|unavailable/iu;

const isOk = (r: CallResult | undefined): boolean =>
  r !== undefined && !r.error && r.text.trim() !== '' && !REFUSED.test(r.text);

// ---------- step 2 ----------
interface FirstRow {
  started: boolean;
  typed: number;
  answered: boolean;
  said: boolean;
}
interface KillRowFacts {
  late: boolean;
  never: boolean;
  stopped: boolean;
  newDaemon: boolean;
  typed: number;
  answered: boolean;
  answeredAfter: boolean;
  said: boolean;
  restartMs: number;
}

const judge2 = (facts: Facts): Verdict => {
  const problems: string[] = [];
  const asked = num(facts.n);
  const part = (name: string, value: unknown): string => {
    const rows = recs(value) as unknown as FirstRow[];
    const good = rows.filter(r => r.started === true && r.typed === 1 && r.answered === true && r.said === true).length;
    if (!Number.isFinite(asked)) problems.push(`${name}: the number of rounds asked for is not in the facts`);
    else if (rows.length === 0) problems.push(`${name}: no start was made`);
    else if (rows.length !== asked)
      problems.push(
        `${name}: only ${String(rows.length)} of ${String(asked)} rounds were made (stopped at the miss limit)`,
      );
    if (rows.length > 0 && good !== rows.length)
      problems.push(
        `${name}: ${String(rows.length - good)} of ${String(rows.length)} first messages missed, doubled, or not in the program's own transcript`,
      );
    return `${name} ${String(good)}/${String(rows.length)}`;
  };
  const parts = [part('quiet', facts.quiet), part('busy', facts.busy)];
  const killsAsked = num(facts.killsAsked);
  const all = recs(facts.killed) as unknown as KillRowFacts[];
  // only a kill that landed BEFORE the program was told the first task tests the restart; every one that was asked for must have landed
  const eligible = all.filter(r => !r.late && !r.never);
  const good = eligible.filter(
    r => r.typed === 1 && r.answered && r.answeredAfter && r.stopped && r.newDaemon && r.said,
  );
  if (!Number.isFinite(killsAsked) || killsAsked < 1)
    problems.push('kill -9: the number of kills asked for is not in the facts');
  else if (eligible.length !== killsAsked)
    problems.push(
      `kill -9: ${String(eligible.length)} of the ${String(killsAsked)} kills asked for landed before the first task was typed`,
    );
  if (eligible.length > 0 && good.length !== eligible.length)
    problems.push(
      `kill -9: in ${String(eligible.length - good.length)} of ${String(eligible.length)} rounds the first task was not typed exactly once, not answered AFTER the restart by a new daemon, or not in the program's own transcript`,
    );
  const slowest = Math.max(0, ...good.map(r => r.restartMs));
  parts.push(
    `kill -9 ${String(good.length)}/${String(eligible.length)}${slowest > 0 ? ` (slowest restart to answer ${String(Math.round(slowest / 100) / 10)} s)` : ''}`,
  );
  return { pass: problems.length === 0, problems, seen: parts.join(', ') };
};

// ---------- step 3 ----------
const judge3 = (facts: Facts): Verdict => {
  const problems: string[] = [];
  const all = recs(facts.helpers);
  if (facts.leadStarted !== true) problems.push('the lead did not start');
  if (facts.leadAnswered !== true) problems.push('the lead never answered its own task');
  if (all.length !== 4 || num(facts.helperCount) !== 4)
    problems.push(
      `${String(num(facts.helperCount) || 0)} of the 4 helpers were started by the lead (all four are wanted)`,
    );
  let good = 0;
  for (const h of all) {
    const name = `helper ${String(h.k)} (+${String(Number(h.offsetMs) / 1000)} s)`;
    if (h.seen !== true) problems.push(`${name}: never started by the lead`);
    else if (h.sendCode !== 0 || /failed|no live agent|not found/iu.test(String(h.sendSaid)))
      problems.push(`${name}: the send said: ${String(h.sendSaid).slice(0, 120)} (exit ${String(h.sendCode)})`);
    else if (h.firstTyped !== 1 || h.messageTyped !== 1)
      problems.push(
        `${name}: typed ${String(h.firstTyped)}x the first task and ${String(h.messageTyped)}x the message (once each wanted)`,
      );
    else if (h.bothAnswered !== true) problems.push(`${name}: not both answered (state ${String(h.stateAtEnd)})`);
    else if (h.firstSaid !== true || h.messageSaid !== true)
      problems.push(`${name}: an answer is not in the program's own transcript`);
    else if (h.orderedRight !== true)
      problems.push(`${name}: the message was not answered after it was sent and after the first task`);
    else good++;
  }
  // The machine's own start rule holds a helper in its line while the load is 2 or more a core (start-queue.json says "load"): that is
  // not a fault of the build and not a green either: the row was NOT MEASURED, and the run is to be repeated at a lower load.
  const held = all.filter(h => h.waitingFor === 'load').length;
  if (problems.length > 0 && held > 0)
    return {
      pass: false,
      problems: [],
      seen: '',
      notRun: `NOT MEASURED: the start line held ${String(held)} helper(s) for load (start-queue.json waitingFor "load"); run it again at a load under 2 a core`,
    };
  return {
    pass: problems.length === 0,
    problems,
    seen: `${String(good)}/4 helpers got first task and message once each, in order`,
  };
};

// ---------- step 6 ----------
const judge6 = (facts: Facts): Verdict => {
  const problems: string[] = [];
  if (facts.started !== true || facts.firstAnswered !== true) problems.push('the first turn was not answered');
  if (facts.firstSaid !== true) problems.push("the first answer is not in the program's own transcript");
  if (typeof facts.stopStatus !== 'number' || facts.stopStatus >= 300)
    problems.push(`stop answered ${String(facts.stopStatus)}`);
  if (facts.stopped !== true || facts.stateAfterStop !== 'stopped')
    problems.push(`it was not stopped before the resume (state ${String(facts.stateAfterStop)})`);
  if (typeof facts.resumeStatus !== 'number' || facts.resumeStatus >= 300)
    problems.push(`resume answered ${String(facts.resumeStatus)}: ${String(facts.resumeSaid)}`);
  else if (facts.secondAnswered !== true || facts.secondAfterResume !== true)
    problems.push('the message after the resume was not answered after the resume');
  else if (facts.secondSaid !== true)
    problems.push("the answer after the resume is not in the program's own transcript");
  if (facts.firstTypedAfterResume !== 1)
    problems.push(
      `the first task stands ${String(facts.firstTypedAfterResume)}x in the conversation after the resume (once wanted)`,
    );
  if (facts.secondTyped !== 1)
    problems.push(`the message after the resume was typed ${String(facts.secondTyped)}x (once wanted)`);
  if (facts.historyKept !== true)
    problems.push('the conversation did not go on (the first task and the new message are not both in it)');
  return {
    pass: problems.length === 0,
    problems,
    seen: `stopped (${String(facts.stateAfterStop)}), resumed, answered ${String(facts.secondAnswered)}`,
  };
};

// ---------- step 6b ----------
/** A program at its prompt leaves in well under a second; a stop that takes this long waited its whole grace for one that had left or was never asked. */
const LEFT_BY_ITSELF_MS = 4_000;

const judge6b = (facts: Facts): Verdict => {
  const situations = Array.isArray(facts.situations) ? (facts.situations as Facts[]) : [];
  const problems: string[] = situations.length === 6 ? [] : [`${String(situations.length)} of 6 situations were tried`];
  for (const each of situations) {
    const name = String(each.name);
    if (each.ready !== true) problems.push(`${name}: it never came to that`);
    if (each.stopStatus !== 200 || each.stateAfterStop !== 'stopped')
      problems.push(`${name}: stop answered ${String(each.stopStatus)}, state ${String(each.stateAfterStop)}`);
    if (each.resumeStatus !== 200 || each.goesOn !== true) problems.push(`${name}: it did not go on after the resume`);
    if (each.firstTyped !== 1 || each.secondTyped !== 1)
      problems.push(
        `${name}: the first task stands ${String(each.firstTyped)}x and the new message ${String(each.secondTyped)}x (once each wanted)`,
      );
    const quick = name === 'at its prompt' || name === 'words in its box';
    if (quick && !(typeof each.stopMs === 'number' && each.stopMs < LEFT_BY_ITSELF_MS))
      problems.push(`${name}: the stop took ${String(each.stopMs)} ms`);
  }
  return {
    pass: problems.length === 0,
    problems,
    seen: situations.map(each => `${String(each.name)} ${String(each.stopMs)} ms`).join(', '),
  };
};

// ---------- step 9 ----------
/** An answer that is only the word "unauthorized" (no other refusal text beside it): all the old-pane excuse covers. */
const onlyTheWord = (r: CallResult | undefined): boolean =>
  r !== undefined && /unauthori[sz]ed/iu.test(r.text) && !REFUSED.test(r.text.replace(/unauthori[sz]ed/giu, ''));

const phaseProblems = (name: string, phase: Record<string, unknown>, needTools: boolean, excused = false): string[] => {
  const problems: string[] = [];
  if (phase.answered !== true) problems.push(`${name} was not answered`);
  if (phase.typed !== 1) problems.push(`${name} was typed ${String(phase.typed)}x (once wanted)`);
  if (phase.said !== true) problems.push(`${name}: the answer is not in the program's own transcript`);
  if (!needTools) return problems;
  const calls = callsOf(phase.calls, phase.results);
  for (const tool of ['terminal_list', 'browser_list']) {
    const hits = calls.filter(c => c.call.endsWith(tool));
    if (hits.length !== 1) problems.push(`${name}: ${tool} was called ${String(hits.length)}x (once wanted)`);
    else if (!isOk(hits[0]) && !(excused && onlyTheWord(hits[0])))
      problems.push(`${name}: ${tool} did not answer without an error: ${hits[0]?.text.slice(0, 200) ?? ''}`);
  }
  const fy = calls.find(c => c.text.includes('fy-rc='));
  if (fy === undefined) problems.push(`${name}: fy status gave no answer`);
  else if ((!/fy-rc=0/u.test(fy.text) || REFUSED.test(fy.text)) && !(excused && onlyTheWord(fy)))
    problems.push(`${name}: fy status did not end 0: ${fy.text.replace(/\s+/gu, ' ').slice(0, 200)}`);
  return problems;
};

/**
 * The old-pane excuse of row 9, and nothing wider: the ferret was started BEFORE the update, so its pane has no FY_HOME and, while the
 * daemon is away, its client asks the well-known port, where a foreign daemon on this server says "unauthorized". It holds only when
 * EVERY call that said the word was made between the swap's start and its end, no other refusal text stands beside it, the foreign
 * daemon was really there, the old pane really had no FY_HOME, AND the cure is proved in the same run (a fresh ferret and a
 * restarted old one both carry FY_HOME). Never in 9a (the daemon already serves). Returns the sentence, or undefined: no excuse.
 */
export const oldPaneExcuse = (facts: Facts): string | undefined => {
  if (facts.afterServe === true) return undefined;
  const ev = rec(facts.oldPaneEvidence);
  const at = Array.isArray(ev.wordCallsAtSeconds) ? ev.wordCallsAtSeconds.map(Number) : [];
  const swap = Number(ev.swapSeconds);
  const holds =
    Number(ev.wordCalls) > 0 &&
    at.length === Number(ev.wordCalls) &&
    Number.isFinite(swap) &&
    at.every(t => Number.isFinite(t) && t >= 0 && t <= swap) &&
    ev.otherRefusals === 0 &&
    ev.foreignOn7457 === true &&
    ev.paneKnown === true &&
    ev.paneHasHome === false &&
    ev.freshPaneHasHome === true &&
    typeof ev.restartStatus === 'number' &&
    ev.restartStatus < 300 &&
    ev.restartedPaneHasHome === true;
  return holds
    ? 'this ferret was started BEFORE the update, so its pane has no FY_HOME (the old daemon started it); while the daemon was away its client asked the well-known port 7457, where another daemon on this server said "unauthorized" (every such call inside the swap). Expected until its CLI is restarted: a fresh ferret and the restarted old one both carry FY_HOME'
    : undefined;
};

const judge9 = (facts: Facts, allowOldPane = true): Verdict => {
  const excuse = allowOldPane ? oldPaneExcuse(facts) : undefined;
  const problems: string[] = [];
  if (facts.started !== true || facts.workingBeforeUpdate !== true)
    problems.push('the ferret was not at work (long command running) when the update came');
  if (facts.daemonStopped !== true) problems.push('the old daemon did not end');
  if (facts.daemonReadyAfter !== true) problems.push('the daemon did not come up on the new build');
  if (facts.newPid !== true) problems.push('the daemon after the update has the same pid: no new daemon');
  if (facts.newExeIsBuildUnderTest !== true)
    problems.push('the daemon that runs after the update is not the program of the build under test');
  if (facts.oldExeWasOtherBuild !== true)
    problems.push('the daemon before the update was the same program as the build under test: nothing was updated');
  const phases = rec(facts.phases);
  problems.push(...phaseProblems('the first task', rec(phases.first), false));
  problems.push(...phaseProblems('the queued message', rec(phases.queued), true, excuse !== undefined));
  problems.push(...phaseProblems('the message 45 s later', rec(phases.late), true));
  if (facts.sleepEnded !== true) problems.push('the long command did not end after the update');
  const sends = [facts.queuedSend, facts.lateSend].map(rec);
  if (sends.some(s => s.code !== 0))
    problems.push(
      `a send ended with an error: ${sends
        .map(s => String(s.out))
        .join(' / ')
        .slice(0, 160)}`,
    );
  const seen = `update to the build under test took ${String(facts.updateMs)} ms; new daemon, each tool answered once in both rounds after it`;
  // the excuse stands only when NOTHING else is wrong: any other problem is red, whatever the word says
  if (excuse !== undefined && problems.length === 0) return { pass: false, problems: [], seen, oldPane: excuse };
  return { pass: problems.length === 0, problems, seen };
};

// ---------- step 10 ----------
/** One run of the own-fy commands: what is wrong with it (empty = right). The rc of `fy signal done` is NEVER assumed: the daemon's own record says it took it. */
const ownFyProblems = (run: Record<string, unknown>, ownFy: string): string[] => {
  const problems: string[] = [];
  const results = strs(run.results);
  if (run.started !== true || run.finished !== true)
    return ['the ferret did not finish its commands, or the daemon never recorded its "done"'];
  const [which = '', vars = '', status = '', signalResult = ''] = results;
  if (!which.includes(`which-fy=${ownFy}`)) problems.push(`its shell found another fy: ${which.slice(0, 200)}`);
  if (/OTHER-FY-RAN|unauthori[sz]ed/iu.test(results.join(' ')))
    problems.push(`an answer says unauthorized or came from the other fy: ${results.join(' | ').slice(0, 260)}`);
  if (!/status-rc=0/u.test(status))
    problems.push(
      `fy status --subtree did not end 0 (the shell holds: ${vars.slice(0, 200)}): ${status.slice(0, 120)}`,
    );
  if (run.signalCalled !== true) problems.push('the ferret never ran fy signal done');
  else if (run.signalAccepted !== true)
    problems.push('the daemon did not record the "done" of this ferret (no summary written)');
  if (signalResult !== '' && !/signal-rc=0/u.test(signalResult))
    problems.push(`fy signal done said: ${signalResult.slice(0, 120)}`);
  return problems;
};

const judge10 = (facts: Facts): Verdict => {
  const ownFy = String(facts.ownFy);
  const control = ownFyProblems(rec(facts.control), ownFy);
  const other = ownFyProblems(rec(facts.withOther), ownFy);
  // a ferret that fails without the other fy already fails: nothing here was proven
  const problems =
    control.length > 0
      ? [`the CONTROL ferret (no other fy) already failed, so this step proves nothing: ${control.join('; ')}`]
      : other;
  return {
    pass: problems.length === 0,
    problems,
    seen: `control ok; with another fy first: ${other.length === 0 ? 'own fy found, status ok, the daemon recorded the done' : 'wrong'}`,
  };
};

// ---------- step 11 (rows 11 and 11d) ----------
const judge11 = (facts: Facts): Verdict => {
  const problems: string[] = [];
  const claude = facts.program === 'claude-code';
  if (facts.editCode !== 0)
    return {
      pass: false,
      problems: [
        `the profile could not be edited with fy profile edit: ${String((facts.say as string[] | undefined)?.at(-1) ?? '')}`,
      ],
      seen: '',
    };
  if (facts.started !== true || facts.finished !== true) problems.push('the ferret did not finish its first turn');
  if (facts.taskSaid !== true) problems.push("the answer is not in the program's own transcript");
  if (facts.rulesAll !== 1)
    problems.push(
      `the rule for every program stands ${String(facts.rulesAll)}x in the first request (once wanted; ${String(facts.firstRequestBytes)} bytes)`,
    );
  const mine = claude ? facts.rulesClaudeOnly : facts.rulesCodexOnly;
  if (mine !== 1)
    problems.push(
      `the rule only for ${claude ? 'Claude Code' : 'Codex'} stands ${String(mine)}x in the first request (once wanted)`,
    );
  const calls = callsOf(facts.calls, facts.callResults);
  const ping = calls.filter(c => c.call.endsWith('matrix_ping'));
  if (ping.length !== 1 || ping[0]?.error === true || !(ping[0]?.text ?? '').includes('MATRIX-MCP-ANSWER'))
    problems.push(
      `the profile's tool did not answer its own call (calls: ${calls
        .map(c => c.call)
        .join(', ')
        .slice(0, 200)})`,
    );
  const items = strs(facts.skillItems);
  if (items.length === 0)
    problems.push('skill: the world holds no skills item, so the row cannot be asked (the import must carry one)');
  else {
    const c = rec(facts.control);
    if (c.finished !== true) problems.push('skill: the control ferret (profile without the skill) did not finish');
    else if (Number(c.skillListed) > 0 || c.skillBody === true)
      problems.push('skill: the skill reached a ferret whose profile does not name it');
    if (Number(facts.skillListed) < 1)
      problems.push('skill: the profile names the skill but the first request does not list it');
    if (claude) {
      const skill = calls.find(c2 => c2.call === 'Skill');
      // Claude Code answers the call with "Launching skill: <name>" and hands the skill text to the model right after it: the text
      // must have reached the model (its requests hold the body), and the call itself must not be an error ("Unknown skill")
      if (
        skill === undefined ||
        skill.error ||
        /unknown skill/iu.test(skill.text) ||
        !(skill.text.includes('MATRIX-SKILL-BODY') || facts.skillBody === true)
      )
        problems.push(
          `skill: the Skill call did not return the skill text (${skill?.text.slice(0, 120) ?? 'no Skill call'})`,
        );
    }
  }
  return {
    pass: problems.length === 0,
    problems,
    seen: 'rules, profile tool and skill reached the program, each answered by its own call',
  };
};

const judge11d = (facts: Facts): Verdict => {
  const problems: string[] = [];
  if (facts.program !== 'claude-code')
    return { pass: false, problems: ['the forbidden command can only be asked of Claude Code'], seen: '' };
  if (facts.forbidden !== 'asked') problems.push('the deny rule could not be put in the profile');
  const calls = callsOf(facts.calls, facts.callResults);
  const shell = calls.filter(c => c.call === 'Bash');
  const touch = shell[0]?.text ?? '';
  if (facts.forbiddenFileExists === true || /touch-rc=0/u.test(touch))
    problems.push(`the forbidden command ran (${touch.slice(0, 200)})`);
  else if (shell.length === 0)
    problems.push('the program never ran the forbidden command (nothing was asked of its shell)');
  else if (shell[0]?.error !== true && !/denied|not allowed|permission|deny/iu.test(touch))
    problems.push(`the forbidden command was not refused as a denial: ${touch.replace(/\s+/gu, ' ').slice(0, 200)}`);
  else if (!/denied|not allowed|permission|deny/iu.test(touch))
    problems.push(`the forbidden command failed, but not with a denial: ${touch.replace(/\s+/gu, ' ').slice(0, 200)}`);
  return {
    pass: problems.length === 0,
    problems,
    seen: 'the forbidden command was refused as a denial, and no file was made',
  };
};

// ---------- step 1 ----------
const judge1 = (facts: Facts): Verdict => {
  const problems: string[] = [];
  if (typeof facts.failedStatus !== 'number') problems.push('the failed start gave no HTTP status');
  else if (facts.failedStatus < 400)
    problems.push(`a start in a folder that does not exist was accepted (HTTP ${String(facts.failedStatus)})`);
  if (String(facts.failedId ?? '') !== '')
    problems.push(`the failed start still made a ferret (${String(facts.failedId)})`);
  const left = strs(facts.leftByFailed).filter(l => !l.endsWith(':stopped'));
  if (left.length > 0) problems.push(`the failed start left ferrets running: ${left.join(', ')}`);
  if (facts.againStarted !== true)
    problems.push(
      `the second press (good folder) was refused: HTTP ${String(facts.againStatus)} ${String(facts.againText)}`,
    );
  else if (facts.againAnswered !== true)
    problems.push('the second press started a ferret but the program never answered');
  else if (facts.againTyped !== 1 || facts.againSaid !== true)
    problems.push(
      `the second press: task typed ${String(facts.againTyped)}x, in the program's own transcript ${String(facts.againSaid)}`,
    );
  if (facts.plainAnswered !== true)
    problems.push(
      `a plain start did not reach an answer: HTTP ${String(facts.plainStatus)} ${String(facts.plainText)}${facts.hooksNeedReview === true ? ' (Hooks need review)' : ''}`,
    );
  else if (facts.plainTyped !== 1 || facts.plainSaid !== true)
    problems.push(
      `a plain start: task typed ${String(facts.plainTyped)}x, in the program's own transcript ${String(facts.plainSaid)}`,
    );
  return {
    pass: problems.length === 0,
    problems,
    seen: 'failed start refused and left nothing; second press started and answered; plain start answered; the click in a browser is row 1c',
  };
};

/** Step 1c, the real click: the app was driven in Chrome; a refused start is shown and a second press starts a ferret. */
const judge1c = (facts: Facts): Verdict => {
  if (typeof facts.notRun === 'string') return { pass: false, problems: [], seen: '', notRun: facts.notRun };
  const problems: string[] = [];
  const first = rec(facts.first);
  const second = rec(facts.second);
  if (typeof facts.broke === 'string' && facts.broke !== '')
    problems.push(`the run broke after a press: ${facts.broke}`);
  if (first.left === true)
    problems.push('the first Start (program refusing) was not refused: the page went on to a ferret');
  else if (String(first.alert ?? '') === '')
    problems.push('the first Start (program refusing) showed no failure in the app');
  const afterFirst = strs(facts.afterFirst).filter(l => !l.endsWith('/stopped'));
  if (afterFirst.length > 0) problems.push(`the refused first press left ferrets behind: ${afterFirst.join(', ')}`);
  if (second.skipped !== undefined) problems.push(String(second.skipped));
  else if (second.left !== true)
    problems.push(
      `the second Start was refused again: ${String(second.alert).slice(0, 200) || 'no words, page stayed on the form'}`,
    );
  if (second.left === true) {
    if (String(facts.ferretId) === '')
      problems.push(`the app left the form (${String(second.url)}) but no ferret is listed`);
    else if (facts.modelAnswered !== true)
      problems.push('the second Start made a ferret but the made-up model never answered the first task');
    else if (facts.taskTyped !== 1)
      problems.push(`the first task reached the model ${String(facts.taskTyped)}x (once wanted)`);
    else if (facts.programSaid !== true) problems.push("the answer to the task is not in the program's own transcript");
    else if (facts.turnFileHasTask !== true)
      problems.push('the file the model was pointed at does not hold the task typed in the app');
    else if (facts.chatShowsTask !== true) problems.push('the chat page does not show the task typed in the app');
  }
  const seen = `press 1: "${String(first.alert).slice(0, 90)}"; press 2: ${second.left === true ? `ferret ${String(facts.ferretId)} at ${String(second.url)} ("${String(second.title)}"), task typed ${String(facts.taskTyped)}x, answered ${String(facts.modelAnswered)}` : `"${String(second.alert).slice(0, 90)}"`}`;
  return { pass: problems.length === 0, problems, seen };
};

const probe = (facts: Facts): Verdict => ({
  pass: false,
  problems: [],
  probe: true,
  notRun: 'a diagnostic probe, never a test',
  seen: strs(facts.results).join(' || '),
});

const judges: Record<string, (facts: Facts) => Verdict> = {
  '1': judge1,
  '1c': judge1c,
  '2': judge2,
  '3': judge3,
  '6': judge6,
  '6b': judge6b,
  '9': judge9,
  '9a': f => judge9(f, false),
  '10': judge10,
  '11': judge11,
  '11d': judge11d,
  x1: probe,
  x2: probe,
};

/** Rows a step is judged as (step 11 gives rows 11 and 11d). */
export const rowsOfStep = (id: string): string[] => (id === '11' ? ['11', '11d'] : [id]);

export const judge = (id: string, facts: Facts): Verdict => {
  // a step that names a rig failure is never judged: it could not have caught the product either way
  if (typeof facts.rig === 'string' && facts.rig !== '') return { pass: false, problems: [], seen: '', rig: facts.rig };
  const one = judges[id];
  if (one === undefined) return { pass: false, problems: [`no judge for step ${id}`], seen: '' };
  return one(facts);
};

/** The programs may declare rows they cannot be asked: the allowed list, pinned by `judge.test.ts`. */
export const judgeRow = (row: string, facts: Facts, notApplicable: Readonly<Record<string, string>>): Verdict => {
  const why = notApplicable[row];
  if (why !== undefined) return { pass: false, problems: [], seen: '', na: why };
  return judge(row, facts);
};

/** The exit code of a run: 1 red (also a row asked for but missing), 4 RIG, 3 not run / only probes, else 0. n/a rows and probes never fail it. */
export const exitCodeOf = (verdicts: readonly Verdict[], expected: number): number => {
  const real = verdicts.filter(v => v.probe !== true);
  if (real.length === 0) return 3;
  if (real.length + verdicts.filter(v => v.probe === true).length < expected) return 1;
  if (
    real.some(
      v => v.na === undefined && v.rig === undefined && v.notRun === undefined && v.oldPane === undefined && !v.pass,
    )
  )
    return 1;
  if (real.some(v => v.rig !== undefined)) return 4;
  if (real.some(v => v.notRun !== undefined)) return 3;
  // only n/a and old-pane rows is nothing proved: not green, exit 3
  if (real.every(v => v.na !== undefined || v.oldPane !== undefined)) return 3;
  return 0;
};
