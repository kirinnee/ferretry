/**
 * THE WORLD THE PHONE LIVES IN: the real signed app (`site.ts`) and a real sandbox daemon, each behind its OWN shaped
 * loopback port, so the page load and the daemon link are shaped (and counted) apart. One Chromium, phone-sized, at a time.
 *
 * Sandbox rules: the daemon is `scripts/test/two-release/daemon.ts` (its own temp home, `fetch` refused, no relay), bound to
 * 127.0.0.1 on an ephemeral port; the site and both shapers listen on 127.0.0.1 ephemeral ports; the relay directory is OFF in
 * the build. Nothing here reaches outside this machine.
 */
import { constants } from 'node:fs';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { providedFor } from '../../../../core/kernel/manifest/implement.ts';
import { type RouteEntry, type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import {
  CLEAN,
  type LinkProfile,
  type Shaper,
  seededRandom,
  startShaper,
} from '../../../../../scripts/test/shaper/index.ts';
import { sharedChromium } from '../../support/browser/index.ts';
import { type LocalRelay, startLocalRelay } from '../../../../../scripts/test/local-relay/index.ts';
import { type BuiltSite, buildSite, serveSite } from './site.ts';
import { startCompiledDaemon } from './compiled-daemon.ts';
import {
  ANSWER_FERRET,
  LEAD_FERRET,
  appliedAnswers,
  dismissQuestion,
  plantCrowd,
  plantFerrets,
  raiseLeadBoard,
  raiseQuestion,
} from './seed.ts';
import { type FakeHarness, TALK_FERRET, TalkTranscript, confirmTalkLogin, fakeHarness, plantTalk } from './talk.ts';

/** What a pair link carries, parsed from the daemon's mint answer (the code is never printed, logged or kept). */
interface PairFragment {
  readonly code: string;
  readonly fingerprint: string;
}

/** One shaper's bytes: what was OFFERED to the link (`up`, `down`) and what was WRITTEN to the far side (`*Written`). */
interface ShaperBytes {
  readonly up: number;
  readonly down: number;
  readonly upWritten: number;
  readonly downWritten: number;
}

export interface World {
  readonly daemon: Pick<StartedDaemon, 'home' | 'url' | 'adminToken' | 'stop' | 'routeMeter'>;
  readonly built: BuiltSite;
  readonly siteShaper: Shaper;
  readonly daemonShaper: Shaper;
  readonly siteOrigin: string;
  readonly daemonOrigin: string;
  /** The loopback rendezvous the daemon dials and the app is built to discover (only when asked for). */
  readonly relay: LocalRelay | undefined;
  /** The shaped link in front of the rendezvous (`shapeRelay`): the app's leg and the daemon's both cross it. */
  readonly relayShaper: Shaper | undefined;
  readonly daemonId: string;
  readonly boardItems: number;
  /** The talking ferret (started only when the world was asked for it): its id and the transcript the rig writes its replies to. */
  readonly talk: { readonly ferret: string; readonly transcript: TalkTranscript } | undefined;
  /** The other running ferrets (`writers`). */
  readonly writers: readonly { readonly ferret: string; readonly transcript: TalkTranscript }[];
  setProfile(profile: LinkProfile): void;
  /** Stops both shaped links (the whole signal gone). */
  blackout(): void;
  /** Stops only the daemon's replies: a request still arrives, its answer is lost. */
  blackoutReplies(): void;
  /** Resets every open connection on both links, as a carrier does when the signal returns, and carries again. */
  endBlackout(): void;
  /**
   * Raises one ask the way a PLUGIN does (the in-process daemon's own asks port, built for `plugin` as its needer): a plugin's
   * raise key and `raisedBy` cannot be spoken over HTTP by a ferret. Test support only; absent on a compiled daemon.
   */
  raiseAs?(plugin: string, input: RaiseAsInput, requestId: string, raiseKey: string): Promise<string>;
  /** A small question for the answer runs; returns its agenda id. */
  raiseQuestion(subject: string): Promise<string>;
  /** How many times the daemon applied the owner's answer to this item. */
  appliedAnswers(id: string): Promise<number>;
  dismissQuestion(id: string): Promise<void>;
  /** Every request a session carried to the daemon since the last `resetCounters`, as the daemon's own meter saw it (N-7). */
  routeEntries(): readonly RouteEntry[];
  /** Holds every answer the daemon gives a device back for so long: a computer too busy to answer. */
  holdAnswers(ms: number): void;
  /** Bytes both shapers saw since the last reset, by upstream. */
  counters(): {
    readonly site: ShaperBytes;
    readonly daemon: ShaperBytes;
  };
  resetCounters(): void;
  /**
   * Mints a pairing code in-process: the pair page's address WITHOUT the code (`url`) and the fragment that carries it
   * (`fragment`). Never log either; open `url` and set the fragment in the page.
   */
  pairTarget(): Promise<{ readonly url: string; readonly fragment: string; readonly code: string }>;
  /** A fresh phone-shaped context. */
  phone(): Promise<{ readonly context: BrowserContext; readonly page: Page }>;
  /** A fresh ordinary window: a mouse and no touch. */
  desk(): Promise<{ readonly context: BrowserContext; readonly page: Page }>;
  /** `ferret`: said by that ferret at the machine, not by the owner. */
  adminCall(method: string, path: string, body?: unknown, ferret?: string): Promise<{ status: number; text: string }>;
  stop(): Promise<void>;
}

/** Phone emulation: 390x844, touch, mobile viewport. */
const PHONE = {
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  userAgent:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36',
} as const;

/** What `raiseAs` needs to raise one ask. */
interface RaiseAsInput {
  readonly kind: 'permission' | 'task' | 'choice';
  readonly title: string;
  readonly why: string;
  readonly tabs?: readonly { readonly name: string; readonly body: string }[];
  readonly options?: readonly { readonly label: string; readonly description?: string }[];
  readonly howToResolve?: string;
  /** Left out: this machine. */
  readonly about?: { readonly kind: 'ferret'; readonly ref: string };
}

export const startWorld = async (options: {
  readonly seed: number;
  readonly talk?: boolean;
  /** Runs the real Tail host beside the daemon: a chat's rows are read through it. */
  readonly tailHost?: true;
  /** With `talk`: so many more running ferrets, whose replies the caller writes through `writers`. */
  readonly writers?: number;
  /** So many more stopped ferrets on the machine. */
  readonly crowd?: number;
  /** `false` skips the lead-sized board: a measurement that never reads it need not pay for raising it. */
  readonly board?: boolean;
  readonly voiceModels?: string;
  /** Starts a rendezvous on loopback: the daemon dials it and the app discovers it, so a session can cross a relay. */
  readonly relay?: boolean;
  /** With `relay`: the rendezvous is reached over a shaped link, so a profile and a cut hold for it too. */
  readonly shapeRelay?: boolean;
  /** A compiled `fyd` to run as a process instead of the in-process daemon (the speech host needs one). */
  readonly daemonBinary?: string;
}): Promise<World> => {
  const relay = options.relay === true ? startLocalRelay() : undefined;
  const built = await buildSite(relay?.origin);
  // Whatever startup has made so far is released, newest first, if a later step of startup fails.
  const release: (() => unknown)[] = [() => rm(built.work, { recursive: true, force: true }), () => relay?.stop()];
  const harness: FakeHarness | undefined = options.talk === true ? await fakeHarness() : undefined;
  if (harness !== undefined) release.push(() => harness.remove());
  try {
    const relayShaper =
      relay === undefined || options.shapeRelay !== true
        ? undefined
        : startShaper({
            label: 'relay',
            upstream: { hostname: '127.0.0.1', port: Number(new URL(relay.origin).port) },
            profile: CLEAN,
            random: seededRandom(options.seed + 2),
          });
    if (relayShaper !== undefined) {
      release.push(() => relayShaper.stop());
      relay?.advertise(`ws://127.0.0.1:${relayShaper.port}`);
    }
    // The daemon tells the app the address it dials itself, and the app dials that one: an address of its own would go round the shaper.
    const relayAddress = relayShaper === undefined ? relay?.url : `ws://127.0.0.1:${relayShaper.port}`;
    const site = serveSite(built.files);
    release.push(() => site.stop());
    const writerIds = Array.from({ length: options.writers ?? 0 }, (_, at) => `mwbn${String(9000 + at)}-5e55c4ee`);
    const seedHome = async (home: string): Promise<void> => {
      if (relay !== undefined) {
        await mkdir(join(home, 'config'), { recursive: true });
        await writeFile(
          join(home, 'config', 'connections.yaml'),
          `relay:\n  - url: ${relayAddress}\n    enabled: true\n    reconnectSeconds: 2\n`,
        );
      }
      await plantFerrets(home);
      if (options.crowd !== undefined) await plantCrowd(home, options.crowd);
      if (harness !== undefined) await plantTalk(home, writerIds);
      // Speech already installed elsewhere: its model files are COPIED (the source is only read) into this home.
      if (options.voiceModels !== undefined)
        await cp(options.voiceModels, join(home, 'state', 'voice', 'models'), {
          recursive: true,
          mode: constants.COPYFILE_FICLONE,
        });
    };
    const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as {
      generated: { appVersion: string };
    };
    const registry = await realDaemonRegistry();
    const boot = (): ReturnType<typeof startDaemon> =>
      startDaemon({ name: 'A', daemon: registry } as never, {
        version: generated.generated.appVersion,
        workOn: true,
        meterRoutes: true,
        ...(options.tailHost === undefined ? {} : { tailHost: options.tailHost }),
        seed: seedHome,
      });
    // The talking ferret's pane runs a stand-in `claude`: the daemon is built (and later asked to start the ferret) with ONLY
    // the fake harness folder on its PATH, which its own test-mode guard requires.
    const daemon =
      options.daemonBinary !== undefined
        ? await startCompiledDaemon({
            binary: options.daemonBinary,
            seed: seedHome,
            path: harness?.dir ?? process.env.PATH ?? '/usr/bin:/bin',
          })
        : harness === undefined
          ? await boot()
          : await harness.withPath(boot);
    release.push(() => daemon.stop());
    if (harness !== undefined) release.push(() => endPrivateTmux(harness.tmux, daemon.home));
    const token = await daemon.adminToken();
    const adminCall = async (method: string, path: string, body?: unknown, ferret?: string) => {
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-ferretry-client': 'cli',
          ...(ferret === undefined ? {} : { 'x-ferretry-session-id': ferret }),
          // Every mutating route is exactly-once (CORE-6b): one id per logical call.
          ...(method === 'GET' ? {} : { 'x-fy-request-id': crypto.randomUUID() }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, text: await response.text() };
    };
    // A CI run has no hands for a passkey: the owner at the machine turns the unlock off (what `fy daemon security set unlockOnOpen false` does).
    const unlock = await adminCall('PATCH', '/v1/security', { unlockOnOpen: false });
    if (unlock.status !== 200) throw new Error(`turning the unlock off answered ${unlock.status}`);
    if (relay !== undefined) {
      // The seeded file points the daemon at a different rendezvous, which widens how it is reached: the owner confirms it.
      const file = JSON.parse((await adminCall('GET', '/v1/config/file?path=connections.yaml')).text) as {
        etag: string;
        state: string;
      };
      if (file.state === 'pending') {
        const confirmed = await adminCall('POST', '/v1/config/confirm', { path: 'connections.yaml', etag: file.etag });
        if (confirmed.status !== 200) throw new Error(`confirming the relay answered ${confirmed.status}`);
      }
      for (let wait = 0; wait < 100 && relay.open().daemon === 0; wait += 1)
        await new Promise(done => setTimeout(done, 200));
      if (relay.open().daemon === 0) throw new Error('the daemon never dialled the local relay');
    }
    const boardItems =
      options.board === false
        ? 0
        : await raiseLeadBoard((method, path, body) => adminCall(method, path, body, LEAD_FERRET));
    const daemonAddress = new URL(daemon.url);
    const siteShaper = startShaper({
      label: 'site',
      upstream: { hostname: '127.0.0.1', port: site.port },
      profile: CLEAN,
      random: seededRandom(options.seed),
    });
    release.push(() => siteShaper.stop());
    const daemonShaper = startShaper({
      label: 'daemon',
      upstream: { hostname: '127.0.0.1', port: Number(daemonAddress.port) },
      profile: CLEAN,
      random: seededRandom(options.seed + 1),
    });
    release.push(() => daemonShaper.stop());
    const siteOrigin = `http://127.0.0.1:${siteShaper.port}`;
    const daemonOrigin = `http://127.0.0.1:${daemonShaper.port}`;
    const identity = JSON.parse((await adminCall('GET', '/v1/pair/identity')).text) as { daemonId: string };
    const talk =
      harness === undefined ? undefined : await startTalkingFerret(harness, adminCall, new TalkTranscript(daemon.home));
    const writers: { readonly ferret: string; readonly transcript: TalkTranscript }[] = [];
    if (harness !== undefined)
      for (const id of writerIds)
        writers.push(await startTalkingFerret(harness, adminCall, new TalkTranscript(daemon.home, id), id));
    const browser: Browser = await sharedChromium();
    const contexts: BrowserContext[] = [];
    return {
      daemon,
      built,
      siteShaper,
      daemonShaper,
      siteOrigin,
      daemonOrigin,
      relay,
      relayShaper,
      daemonId: identity.daemonId,
      boardItems,
      talk,
      writers,
      setProfile: profile => {
        siteShaper.setProfile(profile);
        daemonShaper.setProfile(profile);
        // An answer crosses the relay's link twice, once on the daemon's leg and once on the app's: each takes half the round trip.
        relayShaper?.setProfile({ ...profile, rttMs: profile.rttMs / 2 });
      },
      blackout: () => {
        siteShaper.blackout();
        daemonShaper.blackout();
        relayShaper?.blackout();
      },
      blackoutReplies: () => daemonShaper.blackout('down'),
      ...('host' in daemon
        ? {
            raiseAs: async (plugin: string, input: RaiseAsInput, requestId: string, raiseKey: string) => {
              const record = daemon.host.plugins.get('asks');
              const provided = (record?.half?.provides as Record<string, unknown> | undefined)?.asksV2;
              if (provided === undefined) throw new Error('the asks plugin is not running');
              const needer = { id: plugin, permissions: {}, ownedSecretReferences: () => new Set<string>() };
              const port = providedFor(provided, needer as never) as {
                raise(input: unknown, meta: unknown): Promise<unknown>;
              };
              const ref = await port.raise(
                { about: { kind: 'machine' }, ...input, raisedBy: 'daemon' },
                { requestId, raiseKey },
              );
              return typeof ref === 'string' ? ref : JSON.stringify(ref);
            },
          }
        : {}),
      raiseQuestion: subject => raiseQuestion((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), subject),
      appliedAnswers: id => appliedAnswers((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), id),
      dismissQuestion: id => dismissQuestion((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), id),
      endBlackout: () => {
        siteShaper.endBlackout();
        daemonShaper.endBlackout();
        relayShaper?.endBlackout();
      },
      counters: () => {
        const s = siteShaper.counters();
        const d = daemonShaper.counters();
        const bytes = (c: typeof s): ShaperBytes => ({
          up: c.up,
          down: c.down,
          upWritten: c.upWritten,
          downWritten: c.downWritten,
        });
        return { site: bytes(s), daemon: bytes(d) };
      },
      routeEntries: () => daemon.routeMeter?.entries() ?? [],
      holdAnswers: ms => daemon.routeMeter?.hold(ms),
      resetCounters: () => {
        siteShaper.resetCounters();
        daemonShaper.resetCounters();
        daemon.routeMeter?.reset();
      },
      adminCall,
      pairTarget: async () => {
        const minted = await adminCall('POST', '/v1/pair/code', {});
        if (minted.status !== 200 && minted.status !== 201)
          throw new Error(`minting a pairing code answered ${minted.status}`);
        const body = JSON.parse(minted.text) as { code: string; pairUrl?: string; refusal?: string };
        if (body.pairUrl === undefined) throw new Error(`the daemon minted no link (${body.refusal ?? 'no reason'})`);
        const fragment = new URL(body.pairUrl).hash.slice(1);
        const fields = new Map(
          fragment
            .split(';')
            .slice(1)
            .map(part => [part.slice(0, part.indexOf('=')), part.slice(part.indexOf('=') + 1)]),
        );
        const pair: PairFragment = { code: body.code, fingerprint: fields.get('fp') ?? '' };
        return {
          url: `${siteOrigin}/pair`,
          fragment: `v1;url=${encodeURIComponent(daemonOrigin)};code=${pair.code};fp=${pair.fingerprint}`,
          code: pair.code,
        };
      },
      phone: async () => {
        const context = await browser.newContext({ ...PHONE, serviceWorkers: 'allow' });
        contexts.push(context);
        return { context, page: await context.newPage() };
      },
      desk: async () => {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'allow' });
        contexts.push(context);
        return { context, page: await context.newPage() };
      },
      stop: async () => {
        for (const context of contexts) await context.close().catch(() => undefined);
        siteShaper.stop();
        daemonShaper.stop();
        relayShaper?.stop();
        relay?.stop();
        await site.stop();
        if (harness !== undefined) await endPrivateTmux(harness.tmux, daemon.home);
        await daemon.stop();
        await harness?.remove();
        await rm(built.work, { recursive: true, force: true });
      },
    };
  } catch (error) {
    for (const undo of release.reverse()) await Promise.resolve(undo()).catch(() => undefined);
    throw error;
  }
};

/** The talking ferret is a ferret the daemon STARTS (its own resume route), into a conversation of its own, then proved a transcript. */
const startTalkingFerret = async (
  harness: FakeHarness,
  admin: (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>,
  transcript: TalkTranscript,
  ferret: string = TALK_FERRET,
): Promise<{ readonly ferret: string; readonly transcript: TalkTranscript }> => {
  if (ferret === TALK_FERRET) await confirmTalkLogin(admin);
  const resumed = await harness.withPath(async () => {
    const answer = await admin('POST', `/v1/ferrets/${ferret}/resume`, {});
    // The daemon looks the harness up on the PATH while it starts the ferret: stay on the fake PATH until it is up.
    for (let wait = 0; wait < 100 && answer.status === 200; wait += 1) {
      const state = (JSON.parse((await admin('GET', `/v1/ferrets/${ferret}`)).text) as { state?: string }).state;
      if (state === 'working' || state === 'idle') break;
      await new Promise(done => setTimeout(done, 200));
    }
    return answer;
  });
  if (resumed.status !== 200)
    throw new Error(`starting the talking ferret answered ${resumed.status}: ${resumed.text.slice(0, 200)}`);
  // The harness stand-in has made the conversation record by now; the first records give the daemon a transcript to prove.
  for (let wait = 0; wait < 50; wait += 1) {
    try {
      transcript.file();
      break;
    } catch {
      await new Promise(done => setTimeout(done, 200));
    }
  }
  transcript.append(['Ready.']);
  return { ferret, transcript };
};

/**
 * Ends the daemon's PRIVATE tmux server by its own socket (under the sandbox home), then proves none is left for that socket.
 * Only that socket is ever named, and no process is ended by a pattern: the owner's tmux is never reached here.
 */
const endPrivateTmux = async (tmux: string, home: string): Promise<void> => {
  const socket = `${home}/state/terminals/tmux.sock`;
  Bun.spawnSync([tmux, '-S', socket, 'kill-server'], { stdout: 'ignore', stderr: 'ignore' });
  let left: string[] = [];
  for (let wait = 0; wait < 30; wait += 1) {
    left = Bun.spawnSync(['ps', '-eo', 'pid,args'])
      .stdout.toString()
      .split('\n')
      .filter(line => line.includes(`-S ${socket}`));
    if (left.length === 0) return;
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`a tmux server for ${socket} is still running: ${left.join(' | ').slice(0, 200)}`);
};
