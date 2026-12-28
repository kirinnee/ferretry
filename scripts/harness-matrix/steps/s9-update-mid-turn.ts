/**
 * Step 9 — the update, in the middle of a turn. A machine on the build BEFORE has a ferret that is working (a long command is
 * running) with one message waiting in its queue. The machine is updated the way the standalone updater does it (the program files
 * replaced by rename, the daemon ended and started again) TO THE BUILD UNDER TEST, and the ferret's tools are used after it, again
 * 45 s later, and one more message is said. After the update: a NEW daemon (another pid, the program files of the build under test
 * running), each tool the messages asked for (`terminal_list`, `browser_list`, `fy status`) answered once without an error, the long
 * command ended, and each message arrived exactly once and was answered (and stands in the program's own transcript).
 * Fault it would have caught: after 5de75ef1ea -> e3756e9fd3 a running ferret's tools were refused ("Asks … differs between fy and the daemon").
 */
import { existsSync, readFileSync, readdirSync, readlinkSync } from 'node:fs';
import { Agent, request as httpRequest } from 'node:http';
import { join } from 'node:path';
import {
  type Facts,
  type StepDef,
  answeredNonce,
  newNonce,
  phaseOf,
  send,
  sleep,
  startFerret,
  waitFor,
  waitSaid,
} from '../ctx.ts';
import { buildFiles, sha256File } from '../world.ts';

const CALLS = 'CALL: terminal_list {}\nCALL: browser_list {}\nRUN: fy status --subtree; echo "fy-rc=$?"';

/** One sample of the daemon's door during the swap: when, and what answered (an HTTP status, or why nothing did). */
interface Sample {
  readonly at: number;
  readonly s: string;
}

const askDoor = (target: string, init: Record<string, unknown>): Promise<string> =>
  fetch(target, { signal: AbortSignal.timeout(300), ...init }).then(
    r => String(r.status),
    (e: unknown) => (e instanceof Error && e.name === 'TimeoutError' ? 'timeout' : 'refused'),
  );

/**
 * One request on ONE connection that stays open between samples (keep-alive), with a made-up ferret-shaped credential: a daemon that
 * stopped listening can still answer a connection it had already accepted. Says what came back, or how the connection ended.
 */
const askKept = (agent: Agent, url: string): Promise<string> =>
  new Promise(done => {
    const u = new URL(`${url}/v1/ferrets`);
    const req = httpRequest(
      {
        agent,
        host: u.hostname,
        port: u.port,
        path: u.pathname,
        headers: { authorization: 'Bearer fys_made-up-probe' },
        timeout: 300,
      },
      res => {
        res.resume();
        res.on('end', () => done(String(res.statusCode)));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      done('timeout');
    });
    req.on('error', (e: NodeJS.ErrnoException) => done(e.code === 'ECONNREFUSED' ? 'refused' : (e.code ?? 'error')));
    req.end();
  });

/**
 * The NAMES (never the values) of the FY_ variables in the environment of the program's own process: found by its working folder (this
 * world's project) and its command line. Says whether the ferret's pane could find its daemon by name (FY_HOME, FY_PORT, FY_URL).
 */
const paneEnvNames = (project: string, program: string): string => {
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/u.test(n))) {
    try {
      if (readlinkSync(`/proc/${pid}/cwd`) !== project) continue;
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' ');
      if (!cmd.includes(program) || cmd.includes('fyd')) continue;
      // the program's own process is the one the daemon launched with the ferret's variables (FY_SESSION_MODE); a wrapper before it has none
      if (!readFileSync(`/proc/${pid}/environ`, 'utf8').includes('FY_SESSION_MODE=')) continue;
      const names = readFileSync(`/proc/${pid}/environ`, 'utf8')
        .split('\0')
        .map(l => l.split('=')[0] ?? '')
        .filter(n => n.startsWith('FY_'))
        .sort();
      return `${program} pid ${pid}: ${names.join(' ')}`;
    } catch {
      // a process that ended while it was read
    }
  }
  return 'program process not found';
};

/** What the ferret's pane shows (its last lines), read from the daemon's own private tmux socket in this world: for the reader, never judged. */
const paneText = (home: string): string[] => {
  const found = Bun.spawnSync(['find', home, '-type', 's', '-name', '*tmux*'], { stdout: 'pipe', stderr: 'ignore' })
    .stdout.toString()
    .split('\n')
    .filter(l => l !== '');
  const out: string[] = [];
  for (const socket of found) {
    const panes = Bun.spawnSync(['tmux', '-S', socket, 'list-panes', '-a', '-F', '#{pane_id}'], {
      stdout: 'pipe',
      stderr: 'ignore',
    })
      .stdout.toString()
      .split('\n')
      .filter(l => l !== '');
    for (const pane of panes) {
      const shown = Bun.spawnSync(['tmux', '-S', socket, 'capture-pane', '-p', '-J', '-t', pane, '-S', '-60'], {
        stdout: 'pipe',
        stderr: 'ignore',
      })
        .stdout.toString()
        .split('\n')
        .map(l => l.trimEnd())
        .filter(l => l !== '')
        .slice(-22);
      out.push(`--- pane ${pane}`, ...shown.map(l => l.slice(0, 160)));
    }
  }
  return out;
};

/** Every pane process of the program in this world: which ferret it belongs to (its id, not a secret) and the NAMES of its FY_ variables. */
interface PaneOf {
  readonly pid: string;
  readonly ferret: string;
  readonly names: readonly string[];
}
const allPanes = (project: string, program: string): PaneOf[] => {
  const out: PaneOf[] = [];
  for (const pid of readdirSync('/proc').filter(n => /^\d+$/u.test(n))) {
    try {
      if (readlinkSync(`/proc/${pid}/cwd`) !== project) continue;
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/gu, ' ');
      if (!cmd.includes(program) || cmd.includes('fyd')) continue;
      const vars = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      if (!vars.some(l => l.startsWith('FY_SESSION_MODE='))) continue;
      const session = vars.find(l => l.startsWith('FY_SESSION_ID='))?.slice('FY_SESSION_ID='.length) ?? '?';
      const names = vars
        .map(l => l.split('=')[0] ?? '')
        .filter(n => n.startsWith('FY_'))
        .sort();
      out.push({ pid, ferret: session, names });
    } catch {
      // a process that ended while it was read
    }
  }
  return out;
};

/** The pid the run file names (the file `fy` and the tools read to find the daemon): 'none' when the file is not there. */
const runFilePid = (file: string): string => {
  try {
    const pid: unknown = (JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown }).pid;
    return typeof pid === 'number' ? String(pid) : 'unreadable';
  } catch {
    return 'none';
  }
};

/**
 * Ask the daemon's doors every 40 ms, with no credential: a serving daemon says 401, a daemon that is down says refused. Both
 * listeners are asked (the loopback port and the owner-only socket `run/fyd.sock`), and the run file's pid is read beside them.
 */
const watchDoor = (url: string, home: string): { stop: () => Sample[] } => {
  const samples: Sample[] = [];
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  let on = true;
  const loop = async (): Promise<void> => {
    while (on) {
      const at = Date.now();
      const [port, sock, kept, wellKnown] = await Promise.all([
        askDoor(`${url}/v1/ferrets`, {}),
        askDoor('http://localhost/v1/ferrets', { unix: `${home}/run/fyd.sock` }),
        askKept(agent, url),
        askDoor('http://127.0.0.1:7457/v1/ferrets', {}),
      ]);
      samples.push({
        at,
        s: `new connection ${port}, socket ${sock}, kept-open connection ${kept}, port 7457 ${wellKnown}, run file pid ${runFilePid(`${home}/run/daemon.json`)}`,
      });
      await sleep(40);
    }
  };
  void loop();
  return {
    stop: () => {
      on = false;
      agent.destroy();
      return samples;
    },
  };
};

/** The door's changes only: [seconds from the swap start, what answered from then on]. */
const transitions = (samples: readonly Sample[], from: number): string[] => {
  const out: string[] = [];
  let last = '';
  for (const x of samples) {
    if (x.s === last) continue;
    last = x.s;
    out.push(`${((x.at - from) / 1000).toFixed(2)} s: ${x.s}`);
  }
  return out;
};

interface Variant {
  readonly id: string;
  readonly name: string;
  /** Row A: the queued message is said only after the new daemon serves. Row B (the original): it is said 1.5 s before the swap, so its tools run inside the restart gap. */
  readonly afterServe: boolean;
}

const makeStep9 = (v: Variant): StepDef => ({
  id: v.id,
  name: v.name,
  startsOn: 'before',
  cannot: ctx =>
    ctx.buildBefore === undefined ? 'no build before was given (--before <compiled build folder>)' : undefined,
  async run(ctx): Promise<Facts> {
    const first = newNonce();
    const queuedNonce = newNonce();
    const lateNonce = newNonce();
    const lead = await startFerret(ctx, {
      name: 'UpdateMidTurn',
      prompt: `${first}\nCALL: terminal_list {}\nRUN: sleep 40; touch SLEPT-9\n${CALLS}`,
    });
    const id = lead.id;
    // the long command is running when the model has asked for it and a few seconds went by
    const working =
      id !== '' &&
      (await waitFor('sleep running', () => ctx.model.of(id).some(s => s.asked.includes('sleep 40')), 90_000, 200));
    await sleep(4000);
    const door = watchDoor(ctx.world.url, ctx.world.fyHome);
    const queuedSendAt = Date.now();
    let queued = v.afterServe ? { code: -1, out: 'not sent yet' } : send(ctx, id, `${queuedNonce} words\n${CALLS}`);
    await sleep(1500);
    const program = ctx.program.harness === 'claude-code' ? 'claude' : 'codex';
    const paneEnv = paneEnvNames(ctx.world.project, program);
    const oldPid = ctx.world.pid();
    const oldExe = existsSync(`/proc/${String(oldPid)}/exe`) ? sha256File(`/proc/${String(oldPid)}/exe`) : '';
    const swapStart = Date.now();
    const stopped = await ctx.world.stopDaemon();
    ctx.world.installBuild(ctx.buildAfter);
    const up = await ctx.world.startDaemon('after');
    const swapDone = Date.now();
    ctx.log(`updated in ${String(swapDone - swapStart)} ms (daemon ${up.ready ? 'ready' : 'NOT READY'})`);
    if (v.afterServe) {
      // row A: the new daemon answers its door first, then the message is said
      await waitFor('door serving', () => up.ready, 30_000, 100);
      await sleep(1000);
      queued = send(ctx, id, `${queuedNonce} words\n${CALLS}`);
    }
    await sleep(8000);
    const paneAfterUpdate = paneText(ctx.world.fyHome);
    const queuedAnswered = await waitFor('queued answered', () => answeredNonce(ctx, id, queuedNonce), 180_000, 400);
    const firstPhaseDone = Date.now();
    // 45 s later: the same tools, and one more message
    await sleep(45_000);
    const late = send(ctx, id, `${lateNonce} words\n${CALLS}`);
    const lateAnswered = await waitFor('late answered', () => answeredNonce(ctx, id, lateNonce), 120_000, 400);
    const said = await waitSaid(ctx, [first, queuedNonce, lateNonce]);
    // for the reader: the panes after the update. The ferret of this step was started by the OLD daemon (it keeps its old pane); a ferret
    // started now is started by the new daemon; and a Restart CLI of the old one relaunches its pane with the new daemon's variables.
    // the three phases are taken NOW, before the fresh start and the restart add messages of their own to the model's record
    const phases = {
      first: phaseOf(ctx, id, first, said),
      queued: phaseOf(ctx, id, queuedNonce, said),
      late: phaseOf(ctx, id, lateNonce, said),
    };
    const panesOldFerret = allPanes(ctx.world.project, program);
    const fresh = await startFerret(ctx, { name: 'FreshAfterUpdate', prompt: `${newNonce()}\nRUN: true` });
    await sleep(8000);
    const panesWithFresh = allPanes(ctx.world.project, program);
    // Restart CLI is a MOVE onto the ferret's own runtime (what the app's button sends): same route, same body, no forcing
    const record = await ctx.world.api('GET', `/v1/ferrets/${id}`);
    const ownRuntime = typeof record.json.runtime === 'string' ? record.json.runtime : '';
    const restarted = await ctx.world.api('POST', `/v1/ferrets/${id}/move`, {
      agent: ownRuntime,
      allowContextDowngrade: false,
      forceInflight: false,
    });
    await sleep(12_000);
    const panesAfterRestart = allPanes(ctx.world.project, program);
    const after = ctx.model.of(id).filter(s => s.at > swapDone);
    const samples = door.stop();
    // who answered 'unauthorized', and when (seconds from the swap start): the request that carries the refused result says when the answer came back
    const requests = ctx.model.of(id);
    const refused = requests
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.results.some(x => x.error && /unauthori[sz]ed/iu.test(x.text)))
      .map(
        ({ r, i }) =>
          `call ${(((requests[i - 1]?.at ?? r.at) - swapStart) / 1000).toFixed(2)} s, answer back ${((r.at - swapStart) / 1000).toFixed(2)} s`,
      );
    const wantedExe = sha256File(buildFiles(ctx.buildAfter).fyd ?? '');
    // a ferret's pane has no state home: when the run file is gone it dials the well-known port, where ANOTHER daemon on this server
    // (a second Ferretry) answers "unauthorized" in milliseconds. Only the judge excuses it, and only when every call of that word fell inside the swap.
    const foreignOn7457 = samples.some(x => /port 7457 \d{3}/u.test(x.s));
    // the word alone is excused, never a different refusal beside it (a real fault shows as another error text: "Asks … differs between fy and the daemon")
    const otherRefusals = requests
      .flatMap(r => r.results)
      .filter(x => x.error && !/unauthori[sz]ed/iu.test(x.text)).length;
    // only a pane that really has no FY_HOME is excused: a build that puts FY_HOME into the pane carries the cure, and the word is then red
    // even with a foreign daemon on the port (the cure's own proof); a pane that could not be read is never excused
    const paneKnown = paneEnv.startsWith(`${program} pid`);
    const paneHasHome = /\bFY_HOME\b/u.test(paneEnv);
    // facts for the judge's old-pane excuse: WHEN the calls that said "unauthorized" were made (seconds from the swap start), how long the
    // swap lasted, what the fresh ferret's pane and the restarted old one's pane carry
    const swapSeconds = (swapDone - swapStart) / 1000;
    const refusedCallsAt = requests
      .map((r, i) => ({ r, i }))
      .filter(({ r }) => r.results.some(x => x.error && /unauthori[sz]ed/iu.test(x.text)))
      .map(({ r, i }) => Number((((requests[i - 1]?.at ?? r.at) - swapStart) / 1000).toFixed(2)));
    const carriesHome = (panes: readonly PaneOf[], ferret: string): boolean =>
      panes.some(p => p.ferret === ferret && p.names.includes('FY_HOME'));
    return {
      afterServe: v.afterServe,
      oldPaneEvidence: {
        wordCalls: refusedCallsAt.length,
        wordCallsAtSeconds: refusedCallsAt,
        swapSeconds,
        otherRefusals,
        foreignOn7457,
        paneKnown,
        paneHasHome,
        freshPaneHasHome: fresh.id !== '' && carriesHome(panesWithFresh, fresh.id),
        restartStatus: restarted.status,
        restartedPaneHasHome: carriesHome(panesAfterRestart, id),
      },
      started: lead.status < 300 && id !== '',
      workingBeforeUpdate: working,
      queuedSend: queued,
      lateSend: late,
      daemonStopped: stopped,
      daemonReadyAfter: up.ready,
      // the new daemon: another process, running the program of the build under test (and the old one ran something else)
      newPid: up.ready && up.pid !== oldPid,
      newExeIsBuildUnderTest: up.exeSha256 !== '' && up.exeSha256 === wantedExe,
      oldExeWasOtherBuild: oldExe !== '' && oldExe !== wantedExe,
      updateMs: swapDone - swapStart,
      queuedAnswered,
      lateAnswered,
      secondsBetween: Math.round((Date.now() - firstPhaseDone) / 1000),
      phases,
      // the long command leaves a file when it is done: whatever the program says about it, the file says if the update let it end
      sleepEnded: existsSync(join(ctx.world.project, 'SLEPT-9')),
      requestsAfterUpdate: after.length,
      // for the reader: the order of things around the swap (seconds from its start; the door is asked without a credential)
      timeline: {
        queuedSentAt: ((queuedSendAt - swapStart) / 1000).toFixed(2),
        swapMs: swapDone - swapStart,
        door: transitions(samples, swapStart),
        refusedAnswers: refused,
        paneEnvNames: paneEnv,
        panes: {
          startedBy: 'the old daemon (before the update)',
          freshFerret: fresh.id,
          restartStatus: restarted.status,
          restartSaid: restarted.text.slice(0, 160),
          before: panesOldFerret.map(p => `pid ${p.pid}, ferret ${p.ferret}: ${p.names.join(' ')}`),
          withFresh: panesWithFresh.map(p => `pid ${p.pid}, ferret ${p.ferret}: ${p.names.join(' ')}`),
          afterRestart: panesAfterRestart.map(p => `pid ${p.pid}, ferret ${p.ferret}: ${p.names.join(' ')}`),
        },
        foreignDaemonOn7457: foreignOn7457,
        paneHasFyHome: paneHasHome,
        paneAfterUpdate,
        paneAtEnd: paneText(ctx.world.fyHome),
      },
    };
  },
});

export const s9 = makeStep9({ id: '9', name: 'Update in the middle of a turn: tools and queue', afterServe: false });
export const s9a = makeStep9({
  id: '9a',
  name: 'Update in the middle of a turn: a message said after the new daemon serves',
  afterServe: true,
});
