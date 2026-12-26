/**
 * ONE random walk over the install model (`install-watch.ts`) against a fake daemon: fixed seeds, no real time, every event the page can
 * meet (a second device, lost and late reads, a restart, jumps of minutes, going on and back). After EVERY step the rules are checked.
 */
import { describe, expect, it } from 'bun:test';
import {
  blind,
  cards,
  initial,
  type Item,
  nextAction,
  noteOf,
  type Out,
  type Progress,
  running,
  step,
  type Stage,
  type Watch,
} from '../../../app/features/import-kit/install-watch.ts';

const SLOW = 180_000;
const TOOLS = ['claude-code', 'codex', 'chrome'] as const;
const RUNNING: readonly Stage[] = ['waiting', 'installing', 'checking'];

const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

interface Run {
  readonly id: number;
  readonly startedAt: number;
  readonly tools: readonly string[];
  readonly late: boolean;
  items: Item[];
  next: number;
  stageEnds: number;
  readonly will: Record<string, boolean>;
}

/** The daemon: ONE lock, one progress, installs that walk waiting -> installing -> checking -> done or failed. */
class Daemon {
  run: Run | undefined;
  items: Item[] = [];
  installed = new Set<string>();
  runs = 0;
  constructor(private readonly random: () => number) {}
  start(tools: readonly string[], now: number): boolean {
    if (this.run !== undefined) return false;
    this.runs += 1;
    const late = this.random() < 0.4;
    const will = Object.fromEntries(tools.map(tool => [tool, this.random() < 0.7]));
    const items = tools.map((tool): Item => ({ harness: tool, how: `Install ${tool}.`, stage: 'waiting' }));
    this.items = late ? items.slice(0, 1) : items;
    this.run = { id: this.runs, startedAt: now, tools, late, items, next: 0, stageEnds: now + 1000, will };
    this.items = this.visible(this.run);
    return true;
  }
  private visible(run: Run): Item[] {
    // A late run lists a tool only once it starts: between one tool done and the next starting the daemon runs and lists nothing running.
    return run.late
      ? run.items.filter((one, index) => index < run.next || (index === run.next && one.stage !== 'waiting'))
      : run.items;
  }
  advance(to: number): { ended?: { id: number; failed: string[]; words: Record<string, string> } } {
    let ended: { id: number; failed: string[]; words: Record<string, string> } | undefined;
    for (let guard = 0; this.run !== undefined && this.run.stageEnds <= to && guard < 50; guard += 1) {
      const run = this.run;
      const current = run.items[run.next];
      if (current === undefined) break;
      const at = run.stageEnds;
      if (current.stage === 'waiting') {
        run.items[run.next] = { ...current, stage: 'installing' };
        run.stageEnds = at + 60_000;
      } else if (current.stage === 'installing') {
        run.items[run.next] = { ...current, stage: 'checking' };
        run.stageEnds = at + 2_000;
      } else {
        const ok = run.will[current.harness] === true;
        run.items[run.next] = ok
          ? { ...current, stage: 'done' }
          : { ...current, stage: 'failed', sentence: `${current.harness} failed in run ${run.id}` };
        if (ok) this.installed.add(current.harness);
        run.next += 1;
        run.stageEnds = at + 500;
        if (run.next >= run.items.length) {
          const bad = run.items.filter(one => one.stage === 'failed');
          ended = {
            id: run.id,
            failed: bad.map(one => one.harness),
            words: Object.fromEntries(bad.map(one => [one.harness, one.sentence ?? ''])),
          };
          this.items = run.items.slice();
          this.run = undefined;
          break;
        }
      }
      this.items = this.visible(run).slice();
    }
    return ended === undefined ? {} : { ended };
  }
  restart(): void {
    this.run = undefined;
    this.items = [];
  }
  progress(): Progress {
    return { running: this.run !== undefined, items: this.items.map(one => ({ ...one })) };
  }
  runningTools(): Set<string> {
    return new Set(
      this.items.filter(one => RUNNING.includes(one.stage) && this.run !== undefined).map(one => one.harness),
    );
  }
}

interface Pending {
  readonly id: number;
  readonly progress: Progress;
  readonly runAtSend: number | undefined;
}

function walk(seed: number): void {
  const random = rng(seed);
  const daemon = new Daemon(random);
  let now = 1_000_000;
  let state: Watch = initial(now);
  const ticked = new Set<string>();
  const queue: Pending[] = [];
  let own: { runId: number; tools: string[] } | undefined;
  let ownAnswer: { kind: 'done' } | { kind: 'failed'; words: Record<string, string> } | { kind: 'error' } | undefined;
  const period = new Set<string>(); // found tools already ticked in their current running period
  let lastAcceptedRunning: ReadonlySet<string> = new Set();
  let lastRunRead: number | undefined;
  /** The id of the read sent right after the own answer: the page does not press Next while it is out. */
  let afterAnswer: number | undefined;
  const log: string[] = [];
  // What the walk knows by itself, never from the model: the newest words per tool, when the daemon's picture last changed as READ, when a read last arrived.
  const words: Record<string, string> = {};
  let streak = { sig: '', at: now };
  let lastReadAt = now;
  const sigOf = (progress: Progress, ownTools: ReadonlySet<string>): string =>
    JSON.stringify([
      progress.running,
      ...progress.items
        .filter(one => RUNNING.includes(one.stage) && progress.running && !ownTools.has(one.harness))
        .map(one => `${one.harness}:${one.stage}`)
        .sort(),
    ]);

  const apply = (event: Parameters<typeof step>[1]): Out => {
    const before = state;
    const out = step(state, event);
    // RULE late: a read numbered at or below the last start/end of an own request changes nothing.
    if (event.type === 'read' && event.id <= before.dropUpTo) expect(out.state, log.join(' ')).toBe(before);
    state = out.state;
    if (event.type === 'started') for (const key of event.keys) delete words[key];
    if (event.type === 'answered' && event.answer.kind === 'failed') Object.assign(words, event.answer.words);
    if (event.type === 'read' && event.id > before.dropUpTo) {
      lastReadAt = event.now;
      for (const one of event.progress.items)
        if (event.progress.running && RUNNING.includes(one.stage)) delete words[one.harness];
      const sig = sigOf(event.progress, new Set(own?.tools ?? []));
      if (sig !== streak.sig) streak = { sig, at: event.now };
    }
    for (const key of out.tick) {
      // RULE tick once: a tool is ticked once per running period; a person's untick is not overruled by the next read.
      expect(period.has(key), `ticked ${key} twice in one run: ${log.join(' ')}`).toBe(false);
      period.add(key);
      ticked.add(key);
    }
    if (event.type === 'read' && event.id > before.dropUpTo) {
      const listedNow = event.progress.items.filter(one => RUNNING.includes(one.stage)).map(one => one.harness);
      // Between the two halves (a run, nothing listed running) what was found stays as it was.
      if (!(event.progress.running && listedNow.length === 0))
        lastAcceptedRunning = new Set(event.progress.running ? listedNow : []);
      for (const key of [...period]) if (!lastAcceptedRunning.has(key)) period.delete(key);
    }
    return out;
  };
  const check = (): void => {
    const where = `seed ${seed}: ${log.join(' ')}`;
    // RULE words fit: found tools are what the last accepted read said runs; a note stands only on such a card.
    for (const key of state.found) expect(lastAcceptedRunning.has(key) || state.progress === null, where).toBe(true);
    for (const key of TOOLS) {
      const note = noteOf(state, key, key, SLOW);
      if (note !== undefined) {
        expect(state.found.has(key), where).toBe(true);
        expect(
          state.progress?.items.some(one => one.harness === key && RUNNING.includes(one.stage)),
          where,
        ).toBe(true);
      }
    }
    // A failure's card exists for every tool that has words.
    for (const key of Object.keys(state.failed))
      expect(
        cards(state).some(one => one.harness === key),
        where,
      ).toBe(true);
    // Own is only ever a request this page has in flight.
    if (own === undefined) expect(state.own.size, where).toBe(0);
    // RULE blind: running (or a run said to run) and no read taken in for the limit.
    const knownRunning =
      state.own.size > 0 || state.found.size > 0 || (own === undefined && state.progress?.running === true);
    expect(blind(state, SLOW), `blind ${where}`).toBe(knownRunning && now - lastReadAt >= SLOW);

    // RULE fresh read: one more read of the fake daemon, in order, is compared with what the daemon says (the walk's own arithmetic).
    const fresh = daemon.progress();
    const ownTools = new Set(own?.tools ?? []);
    const probe = step(state, { type: 'read', id: state.sent + 1_000_000, now, progress: fresh }).state;
    const listed = new Set(
      fresh.running ? fresh.items.filter(one => RUNNING.includes(one.stage)).map(one => one.harness) : [],
    );
    const between = fresh.running && listed.size === 0;
    const expectedFound = between ? [...state.found] : [...listed].filter(key => !ownTools.has(key));
    expect([...probe.found].sort(), `found ${where}`).toEqual(expectedFound.sort());
    // The cards: what the daemon lists (a waiting or running one only while it runs), the newest words on a failed one, and a card for words it no longer lists.
    const wordsNow = Object.fromEntries(Object.entries(words).filter(([key]) => !listed.has(key)));
    const shown = cards(probe);
    for (const item of fresh.items) {
      if (RUNNING.includes(item.stage) && !fresh.running) {
        expect(
          shown.some(one => one.harness === item.harness),
          `ghost card ${item.harness} ${where}`,
        ).toBe(false);
        continue;
      }
      const card = shown.find(one => one.harness === item.harness);
      expect(card?.stage, `card ${item.harness} ${where}`).toBe(item.stage);
      if (item.stage === 'failed')
        expect(card?.sentence, `words ${item.harness} ${where}`).toBe(wordsNow[item.harness] ?? item.sentence);
    }
    for (const [key, sentence] of Object.entries(wordsNow))
      if (!fresh.items.some(one => one.harness === key))
        expect(shown.find(one => one.harness === key)?.sentence, `kept words ${key} ${where}`).toBe(sentence);
    // What Next does, from the daemon and the walk's own clock: wait for a foreign install until the same step has lasted the limit.
    const foreignRuns = expectedFound.length > 0 || (own === undefined && fresh.running);
    const sig = sigOf(fresh, ownTools);
    const since = sig === streak.sig ? streak.at : now;
    const expectedAction =
      own !== undefined ? 'wait' : !foreignRuns ? 'install' : now - since >= SLOW ? 'go-on' : 'wait';
    expect(nextAction(probe, SLOW), `Next ${where}`).toBe(expectedAction);
  };

  const sendRead = (): Pending => {
    apply({ type: 'sent' });
    const pending = { id: state.sent, progress: daemon.progress(), runAtSend: daemon.run?.id };
    queue.push(pending);
    return pending;
  };
  const deliver = (index: number, lost: boolean): void => {
    const [pending] = queue.splice(index, 1);
    if (pending === undefined) return;
    if (pending.id === afterAnswer) afterAnswer = undefined;
    const accepted = !lost && pending.id > state.dropUpTo;
    apply(
      lost ? { type: 'lost', id: pending.id, now } : { type: 'read', id: pending.id, now, progress: pending.progress },
    );
    // The run this page last READ as running: it must never start an install over it.
    if (accepted) lastRunRead = pending.runAtSend;
  };
  const here = (): ReadonlySet<string> => new Set(daemon.installed);
  const press = (): void => {
    // The page holds Next until the read that follows its own answer is back.
    if (afterAnswer !== undefined) return;
    const action = nextAction(state, SLOW);
    if (action === 'wait') return;
    if (action === 'go-on') {
      const found = new Set(state.found);
      apply({ type: 'went-on', ticked: [...ticked], here: here() });
      // RULE named at the end: what was ticked and is neither here nor running (found or own) is remembered, and nothing else.
      expect([...state.deferred].sort(), `seed ${seed} went on: ${log.join(' ')}`).toEqual(
        [...ticked]
          .filter(key => !daemon.installed.has(key) && !found.has(key) && !(own?.tools ?? []).includes(key))
          .sort(),
      );
      log.push('went-on');
      return;
    }
    // RULE no install while one runs: the page never starts one while its own state says one runs.
    expect(state.own.size + state.found.size, `seed ${seed} started while one runs`).toBe(0);
    const targets = [...ticked].filter(key => !daemon.installed.has(key));
    if (targets.length === 0) return;
    // And never while the daemon runs one that the page has already read as running.
    if (daemon.run !== undefined)
      expect(lastRunRead, `seed ${seed} knew of run ${daemon.run.id} and started`).not.toBe(daemon.run.id);
    apply({ type: 'started', keys: targets, now });
    log.push(`start(${targets})`);
    if (daemon.start(targets, now)) {
      own = { runId: daemon.runs, tools: targets };
      ownAnswer = undefined;
    } else {
      apply({ type: 'answered', answer: { kind: 'busy' }, now });
      sendRead();
    }
  };
  const settleOwn = (ended?: { id: number; failed: string[]; words: Record<string, string> }): void => {
    if (own === undefined) return;
    if (ended !== undefined && ended.id === own.runId)
      ownAnswer = ended.failed.length === 0 ? { kind: 'done' } : { kind: 'failed', words: ended.words };
  };
  const deliverOwnAnswer = (): void => {
    if (own === undefined || ownAnswer === undefined) return;
    apply({ type: 'answered', answer: ownAnswer, now });
    // What a read said while the page's own request was out was taken as that request's own; the page asks again now.
    lastRunRead = undefined;
    own = undefined;
    ownAnswer = undefined;
    afterAnswer = sendRead().id;
  };

  for (let index = 0; index < 70; index += 1) {
    const roll = random();
    if (roll < 0.14) {
      const jump = random() < 0.2 ? 200_000 + Math.floor(random() * 300_000) : Math.floor(random() * 90_000);
      now += jump;
      settleOwn(daemon.advance(now).ended);
      apply({ type: 'time', now });
      log.push(`t+${jump}`);
    } else if (roll < 0.32) {
      sendRead();
      log.push('read');
    } else if (roll < 0.5 && queue.length > 0) {
      const at = Math.floor(random() * queue.length);
      deliver(at, random() < 0.2);
      log.push('deliver');
    } else if (roll < 0.6) {
      press();
    } else if (roll < 0.68) {
      // Another device often tries again what has just failed here.
      const failedHere = Object.keys(words);
      const tool =
        failedHere.length > 0 && random() < 0.6
          ? (failedHere[Math.floor(random() * failedHere.length)] as string)
          : (TOOLS[Math.floor(random() * TOOLS.length)] as string);
      if (daemon.run === undefined && random() < 0.7) {
        daemon.start([tool, ...(random() < 0.4 ? [TOOLS[(TOOLS.indexOf(tool as never) + 1) % 3] as string] : [])], now);
        log.push(`other(${tool})`);
      }
    } else if (roll < 0.72) {
      if (own !== undefined) ownAnswer = { kind: 'error' };
      daemon.restart();
      log.push('restart');
    } else if (roll < 0.82) {
      const tool = TOOLS[Math.floor(random() * TOOLS.length)] as string;
      // The page locks a tool's box while it runs; otherwise a person ticks and unticks freely.
      if (!running(state).has(tool)) {
        if (ticked.has(tool)) ticked.delete(tool);
        else ticked.add(tool);
        log.push(`tick(${tool})`);
      }
    } else if (roll < 0.86) {
      // Going back and forward: the page is drawn again from nothing, and only the next read says what runs. (Frame-locked while own.)
      if (own === undefined) {
        state = initial(now, state.seen);
        lastReadAt = now;
        streak = { sig: '', at: now };
        // A page drawn again has no memory of an old failure.
        for (const key of Object.keys(words)) delete words[key];
        afterAnswer = undefined;
        queue.length = 0;
        lastAcceptedRunning = new Set();
        log.push('remount');
        sendRead();
        deliver(queue.length - 1, false);
        // RULE went-on/back: after the first read the found set is exactly what the daemon says runs.
        expect(new Set(state.found), `seed ${seed} remount ${log.join(' ')}`).toEqual(daemon.runningTools());
      }
    } else {
      deliverOwnAnswer();
    }
    check();
  }

  // SETTLE: everything delivered, the daemon left alone for long enough, one fresh read.
  now += 3_000_000;
  settleOwn(daemon.advance(now).ended);
  for (let guard = 0; guard < 5 && daemon.run !== undefined; guard += 1) {
    now += 3_000_000;
    settleOwn(daemon.advance(now).ended);
  }
  if (own !== undefined && ownAnswer === undefined) ownAnswer = { kind: 'error' };
  deliverOwnAnswer();
  queue.length = 0;
  apply({ type: 'time', now });
  sendRead();
  deliver(0, false);
  const where = `seed ${seed}: ${log.join(' ')}`;
  // RULE never off for good: nothing runs, so Next is the page's own.
  expect(running(state).size, where).toBe(0);
  expect(nextAction(state, SLOW), where).toBe('install');
  // RULE every ticked tool ends here, running, failed with words, or named on the closing page.
  const targets = [...ticked].filter(key => !daemon.installed.has(key));
  if (targets.length > 0) {
    apply({ type: 'started', keys: targets, now });
    expect(daemon.start(targets, now), where).toBe(true);
    now += 3_000_000;
    const ended = daemon.advance(now).ended;
    apply({
      type: 'answered',
      answer:
        ended === undefined || ended.failed.length === 0 ? { kind: 'done' } : { kind: 'failed', words: ended.words },
      now,
    });
    sendRead();
    deliver(0, false);
  }
  for (const key of ticked) {
    const ok =
      daemon.installed.has(key) ||
      running(state).has(key) ||
      state.failed[key] !== undefined ||
      state.deferred.has(key);
    expect(ok, `${key} is neither here, running, failed with words nor named: ${where}`).toBe(true);
  }
}

describe('the install model under a random walk (fixed seeds, no real time)', () => {
  it('holds every rule after every step, over 300 walks', () => {
    for (let seed = 1; seed <= 300; seed += 1) walk(seed);
  });
});
