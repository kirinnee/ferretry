/** The one place that turns facts into green or red. A step that cannot say what it saw is never green. */
import type { Facts } from './ctx.ts';

export interface Verdict {
  readonly pass: boolean;
  /** One line per thing that was wrong; empty when green. */
  readonly problems: readonly string[];
  /** A short line of what was seen (for the table). */
  readonly seen: string;
  /** Set when the step could not be judged (a machine too busy, a rig that did not hold): the field says "not run, because …". */
  readonly notRun?: string;
  /** Set when the RIG failed, not the product (a world that did not come up, a page that did not load before the press): the table says RIG and why, never RED. */
  readonly rig?: string;
}

type Row = { started: boolean; typedOnce: number; answered: boolean };
const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

const judges: Record<string, (facts: Facts) => Verdict> = {
  '2': facts => {
    const problems: string[] = [];
    const part = (name: string, rows: Row[]): string => {
      const good = rows.filter(r => r.started && r.typedOnce === 1 && r.answered).length;
      if (rows.length === 0) problems.push(`${name}: no start was made`);
      else if (good !== rows.length)
        problems.push(
          `${name}: ${String(rows.length - good)} of ${String(rows.length)} first messages missed or doubled${rows.length < Number(facts.n) ? ` (stopped at the miss limit after ${String(rows.length)} of ${String(facts.n)} rounds)` : ''}`,
        );
      return `${name} ${String(good)}/${String(rows.length)}`;
    };
    const parts = [part('quiet', rowsOf(facts.quiet)), part('busy', rowsOf(facts.busy))];
    // the kill -9 rounds: only those where the program had NOT been told yet test the restart
    const kills = (
      Array.isArray(facts.killed) ? (facts.killed as { late: boolean; typedOnce: number; answered: boolean }[]) : []
    ).filter(r => !r.late);
    const killGood = kills.filter(r => r.typedOnce === 1 && r.answered).length;
    if (kills.length < 3)
      problems.push(
        `kill -9: only ${String(kills.length)} rounds tested the restart (3 wanted; the others were too late)`,
      );
    else if (killGood !== kills.length)
      problems.push(
        `kill -9: the first task was typed once and answered in ${String(killGood)} of ${String(kills.length)} rounds`,
      );
    const slowest = Math.max(
      0,
      ...kills.filter(r => r.typedOnce === 1 && r.answered).map(r => (r as { restartMs?: number }).restartMs ?? 0),
    );
    parts.push(
      `kill -9 ${String(killGood)}/${String(kills.length)}${slowest > 0 ? ` (slowest restart to answer ${String(Math.round(slowest / 100) / 10)} s)` : ''}`,
    );
    const seen = parts.join(', ');
    return { pass: problems.length === 0, problems, seen };
  },
};

const rec = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const recs = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.map(rec) : []);

judges['3'] = facts => {
  const problems: string[] = [];
  const all = recs(facts.helpers);
  if (facts.leadStarted !== true) problems.push('the lead did not start');
  // a helper the machine kept in its start line (busy machine) never ran: held up, not lost, and not judged here
  const held = all.filter(h => h.seen === true && h.modelRequests === 0 && h.stateAtEnd === 'starting');
  const helpers = all.filter(h => !held.includes(h));
  let good = 0;
  for (const h of helpers) {
    const name = `helper ${String(h.k)} (+${String(Number(h.offsetMs) / 1000)} s)`;
    if (h.seen !== true) problems.push(`${name}: never started by the lead`);
    else if (h.sendCode !== 0 || /failed|no live agent|not found/iu.test(String(h.sendSaid)))
      problems.push(`${name}: the send said: ${String(h.sendSaid).slice(0, 120)} (exit ${String(h.sendCode)})`);
    else if (h.firstTyped !== 1 || h.messageTyped !== 1)
      problems.push(
        `${name}: typed ${String(h.firstTyped)}x the first task and ${String(h.messageTyped)}x the message (once each wanted)`,
      );
    else if (h.bothAnswered !== true) problems.push(`${name}: not both answered (state ${String(h.stateAtEnd)})`);
    else good++;
  }
  const seen = `${String(good)}/${String(helpers.length)} helpers got first task and message once each${held.length > 0 ? `, ${String(held.length)} held in the start line by the busy machine` : ''}`;
  if (helpers.filter(h => h.seen === true).length < 2 && problems.length === 0)
    return {
      pass: false,
      problems,
      seen,
      notRun: `fewer than two helpers ran (${String(held.length)} of ${String(all.length)} were held in the machine's start line while it was busy)`,
    };
  return { pass: problems.length === 0, problems, seen };
};

judges['6'] = facts => {
  const problems: string[] = [];
  if (facts.started !== true || facts.firstAnswered !== true) problems.push('the first turn was not answered');
  if (typeof facts.stopStatus === 'number' && facts.stopStatus >= 300)
    problems.push(`stop answered ${String(facts.stopStatus)}`);
  if (facts.stopped !== true) problems.push('it did not stop');
  if (typeof facts.resumeStatus === 'number' && facts.resumeStatus >= 300)
    problems.push(`resume answered ${String(facts.resumeStatus)}: ${String(facts.resumeSaid)}`);
  else if (facts.secondAnswered !== true) problems.push('the message after the resume was not answered');
  if (facts.firstTypedAfterResume !== 1)
    problems.push(
      `the first task stands ${String(facts.firstTypedAfterResume)}x in the conversation after the resume (once wanted)`,
    );
  if (facts.secondTyped !== 1)
    problems.push(`the message after the resume was typed ${String(facts.secondTyped)}x (once wanted)`);
  if (facts.historyKept !== true) problems.push('the conversation did not go on (no earlier words)');
  return {
    pass: problems.length === 0,
    problems,
    seen: `stopped (${String(facts.stateAfterStop)}), resumed, answered ${String(facts.secondAnswered)}`,
  };
};

/** One run of the three own-fy commands: what is wrong with it (empty = right). */
const ownFyProblems = (run: Record<string, unknown>, ownFy: string): string[] => {
  const problems: string[] = [];
  const results = Array.isArray(run.results) ? (run.results as string[]) : [];
  if (run.started !== true || run.finished !== true) return ['the ferret did not finish its commands'];
  const [which = '', vars = '', status = '', signalResult = ''] = results;
  // a program that ends with the ferret never reports the result of "done": then the call and the ferret's end are the proof
  const signal =
    signalResult !== ''
      ? signalResult
      : run.signalCalled === true && run.stateAfter !== 'running'
        ? 'signal-rc=0 (said, ferret ended)'
        : '';
  if (!which.includes(`which-fy=${ownFy}`)) problems.push(`its shell found another fy: ${which.slice(0, 200)}`);
  if (/OTHER-FY-RAN|unauthori[sz]ed/iu.test(results.join(' ')))
    problems.push(`an answer says unauthorized or came from the other fy: ${results.join(' | ').slice(0, 260)}`);
  if (!/signal-rc=0/u.test(signal) || !/status-rc=0/u.test(status))
    problems.push(
      `fy status --subtree / fy signal done did not end 0 (the shell holds: ${vars.slice(0, 200)}): ${status.slice(0, 120)} / ${signal.slice(0, 120)}`,
    );
  return problems;
};

judges['10'] = facts => {
  const ownFy = String(facts.ownFy);
  const control = ownFyProblems(rec(facts.control), ownFy);
  const other = ownFyProblems(rec(facts.withOther), ownFy);
  // a rig that fails without the other fy proves nothing about the other fy
  const problems =
    control.length > 0
      ? [`the CONTROL ferret (no other fy) already failed, so this step proves nothing: ${control.join('; ')}`]
      : other;
  return {
    pass: problems.length === 0,
    problems,
    seen: `control ok; with another fy first: ${other.length === 0 ? 'own fy found, status and done ok' : 'wrong'}`,
  };
};

/** What a refused or missing Ferretry tool says (the words of the fault, and a missing tool). */
const REFUSED =
  /unsupported call|differs between fy|NOT sent|restart the daemon|update fy|refused|unauthori[sz]ed|NO-SUCH-TOOL|no such tool|tool .* not found|could not start|unavailable/iu;

judges['9'] = facts => {
  const problems: string[] = [];
  if (facts.started !== true || facts.workingBeforeUpdate !== true)
    problems.push('the ferret was not at work (long command running) when the update came');
  if (facts.daemonReadyAfter !== true) problems.push('the daemon did not come up on the new build');
  const results = (Array.isArray(facts.resultsAfterUpdate) ? (facts.resultsAfterUpdate as string[]) : []).filter(
    t => t !== '',
  );
  if (results.length < 4)
    problems.push(`only ${String(results.length)} tool answers after the update (at least 4 wanted)`);
  const refused = results.filter(t => REFUSED.test(t));
  if (refused.length > 0)
    problems.push(
      `${String(refused.length)} of ${String(results.length)} tool answers after the update were refused or missing: ${refused[0]?.slice(0, 200) ?? ''}`,
    );
  if (Array.isArray(facts.toolsOfferedAfterUpdate) && facts.toolsOfferedAfterUpdate.includes(false))
    problems.push('the program offered no terminal tool in a request after the update');
  if (facts.sleepEnded !== true) problems.push('the long command did not end after the update');
  if (facts.firstTyped !== 1 || facts.queuedTyped !== 1 || facts.lateTyped !== 1)
    problems.push(
      `first task / queued / late message typed ${String(facts.firstTyped)}x / ${String(facts.queuedTyped)}x / ${String(facts.lateTyped)}x (once each wanted)`,
    );
  if (facts.queuedAnswered !== true)
    problems.push('the message waiting in the queue was not answered after the update');
  if (facts.lateAnswered !== true) problems.push('the message 45 s after the update was not answered');
  const sends = [facts.queuedSend, facts.lateSend].map(rec);
  if (sends.some(s => s.code !== 0))
    problems.push(
      `a send ended with an error: ${sends
        .map(s => String(s.out))
        .join(' / ')
        .slice(0, 160)}`,
    );
  return {
    pass: problems.length === 0,
    problems,
    seen: `update took ${String(facts.updateMs)} ms; ${String(results.length)} tool answers after it, ${String(refused.length)} refused`,
  };
};

export const judge = (id: string, facts: Facts): Verdict => {
  // a step that names a rig failure is never judged: it could not have caught the product either way
  if (typeof facts.rig === 'string' && facts.rig !== '') return { pass: false, problems: [], seen: '', rig: facts.rig };
  const one = judges[id];
  if (one === undefined) return { pass: false, problems: [`no judge for step ${id}`], seen: '' };
  return one(facts);
};

// a probe is never judged: it only says what it saw
judges.x1 = facts => ({
  pass: true,
  problems: [],
  seen: (Array.isArray(facts.results) ? (facts.results as string[]) : []).join(' || '),
});
judges.x2 = facts => ({
  pass: true,
  problems: [],
  seen: (Array.isArray(facts.results) ? (facts.results as string[]) : []).join('\n'),
});

judges['11'] = facts => {
  const problems: string[] = [];
  const notes: string[] = [];
  const results = Array.isArray(facts.results) ? (facts.results as string[]) : [];
  const claude = facts.program === 'claude-code';
  if (facts.editCode !== 0)
    return {
      pass: false,
      problems,
      seen: '',
      notRun: `the profile could not be edited with fy profile edit: ${String((facts.say as string[] | undefined)?.at(-1) ?? '')}`,
    };
  if (facts.started !== true || facts.finished !== true) problems.push('the ferret did not finish its first turn');
  if (facts.rulesAll !== 1)
    problems.push(
      `the rule for every program stands ${String(facts.rulesAll)}x in the first request (once wanted; ${String(facts.firstRequestBytes)} bytes)`,
    );
  const mine = claude ? facts.rulesClaudeOnly : facts.rulesCodexOnly;
  if (mine !== 1)
    problems.push(
      `the rule only for ${claude ? 'Claude Code' : 'Codex'} stands ${String(mine)}x in the first request (once wanted)`,
    );
  if (!results.some(r => r.includes('MATRIX-MCP-ANSWER')))
    problems.push(`the profile's tool did not answer (answers: ${results.join(' | ').slice(0, 240)})`);
  if (claude) {
    const touch = results.find(r => r.includes('touch-rc=')) ?? '';
    if (facts.forbiddenFileExists === true || /touch-rc=0/u.test(touch))
      problems.push(`the forbidden command ran (${touch.slice(0, 200)})`);
    else if (facts.forbidden !== 'asked') problems.push('the deny rule could not be put in the profile');
  } else notes.push('forbidden command: not run, Codex has no profile item that forbids a command');
  const items = Array.isArray(facts.skillItems) ? (facts.skillItems as string[]) : [];
  if (items.length === 0) notes.push('skill: not run, the import carried no skills item');
  else {
    const c = rec(facts.control);
    if (c.finished !== true) problems.push('skill: the control ferret (profile without the skill) did not finish');
    else if (Number(c.skillListed) > 0 || c.skillBody === true)
      problems.push('skill: the skill reached a ferret whose profile does not name it');
    if (Number(facts.skillListed) < 1)
      problems.push('skill: the profile names the skill but the first request does not list it');
    if (claude && facts.skillBody !== true) problems.push('skill: the Skill call did not return the skill text');
  }
  return {
    pass: problems.length === 0,
    problems,
    seen: `rules, tool, skill${claude ? ', forbidden command' : ''} ok${notes.length > 0 ? `; ${notes.join('; ')}` : ''}`,
  };
};

judges['1'] = facts => {
  const problems: string[] = [];
  if (typeof facts.failedStatus === 'number' && facts.failedStatus < 400)
    problems.push(`a start in a folder that does not exist was accepted (HTTP ${String(facts.failedStatus)})`);
  if (facts.againStarted !== true)
    problems.push(
      `the second press (good folder) was refused: HTTP ${String(facts.againStatus)} ${String(facts.againText)}`,
    );
  else if (facts.againAnswered !== true)
    problems.push(
      `the second press started a ferret but the program never answered (state ${String(facts.againState)})`,
    );
  if (facts.plainAnswered !== true)
    problems.push(
      `a plain start did not reach an answer: HTTP ${String(facts.plainStatus)} ${String(facts.plainText)}${facts.hooksNeedReview === true ? ' (Hooks need review)' : ''}`,
    );
  return {
    pass: problems.length === 0,
    problems,
    seen: 'failed start refused; second press started and answered; plain start answered; the click in a browser: not run, because the browser part is not written yet',
  };
};

/** Step 1c, the real click: the app was driven in Chrome; a refused start is shown and a second press starts a ferret. */
judges['1c'] = facts => {
  if (typeof facts.notRun === 'string') return { pass: false, problems: [], seen: '', notRun: facts.notRun };
  const problems: string[] = [];
  const first = rec(facts.first);
  const second = rec(facts.second);
  if (first.left === true)
    problems.push('the first Start (program refusing) was not refused: the page went on to a ferret');
  else if (String(first.alert) === '') problems.push('the first Start (program refusing) showed no failure in the app');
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
    else if (facts.turnFileHasTask !== true)
      problems.push('the file the model was pointed at does not hold the task typed in the app');
  }
  const seen = `press 1: "${String(first.alert).slice(0, 90)}"; press 2: ${second.left === true ? `ferret ${String(facts.ferretId)} at ${String(second.url)} ("${String(second.title)}"), task typed ${String(facts.taskTyped)}x, answered ${String(facts.modelAnswered)}` : `"${String(second.alert).slice(0, 90)}"`}`;
  return { pass: problems.length === 0, problems, seen };
};
