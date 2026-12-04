/**
 * THE WORLD THE PHONE LIVES IN: the real signed app (`site.ts`) and a real sandbox daemon, each behind its OWN shaped
 * loopback port, so the page load and the daemon link are shaped (and counted) apart. One Chromium, phone-sized, at a time.
 *
 * Sandbox rules: the daemon is `scripts/test/two-release/daemon.ts` (its own temp home, `fetch` refused, no relay), bound to
 * 127.0.0.1 on an ephemeral port; the site and both shapers listen on 127.0.0.1 ephemeral ports; the relay directory is OFF in
 * the build. Nothing here reaches outside this machine.
 */
import { rm } from 'node:fs/promises';
import type { Browser, BrowserContext, Page } from 'playwright-core';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import {
  CLEAN,
  type LinkProfile,
  type Shaper,
  seededRandom,
  startShaper,
} from '../../../../../scripts/test/shaper/index.ts';
import { sharedChromium } from '../../support/browser/index.ts';
import { type BuiltSite, buildSite, serveSite } from './site.ts';
import {
  ANSWER_FERRET,
  LEAD_FERRET,
  appliedAnswers,
  dismissQuestion,
  plantFerrets,
  raiseLeadBoard,
  raiseQuestion,
} from './seed.ts';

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
  readonly daemon: StartedDaemon;
  readonly built: BuiltSite;
  readonly siteShaper: Shaper;
  readonly daemonShaper: Shaper;
  readonly siteOrigin: string;
  readonly daemonOrigin: string;
  readonly daemonId: string;
  readonly boardItems: number;
  setProfile(profile: LinkProfile): void;
  /** Stops both shaped links (the whole signal gone). */
  blackout(): void;
  /** Stops only the daemon's replies: a request still arrives, its answer is lost. */
  blackoutReplies(): void;
  /** Resets every open connection on both links, as a carrier does when the signal returns, and carries again. */
  endBlackout(): void;
  /** A small question for the answer runs; returns its agenda id. */
  raiseQuestion(subject: string): Promise<string>;
  /** How many times the daemon applied the owner's answer to this item. */
  appliedAnswers(id: string): Promise<number>;
  dismissQuestion(id: string): Promise<void>;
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
  adminCall(method: string, path: string, body?: unknown): Promise<{ status: number; text: string }>;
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

export const startWorld = async (options: { readonly seed: number }): Promise<World> => {
  const built = await buildSite();
  // Whatever startup has made so far is released, newest first, if a later step of startup fails.
  const release: (() => unknown)[] = [() => rm(built.work, { recursive: true, force: true })];
  try {
    const site = serveSite(built.files);
    release.push(() => site.stop());
    const generated = (await import('../../../src/generated/surfaces.ts')) as unknown as {
      generated: { appVersion: string };
    };
    const registry = await realDaemonRegistry();
    const daemon = await startDaemon({ name: 'A', daemon: registry } as never, {
      version: generated.generated.appVersion,
      workOn: true,
      seed: plantFerrets,
    });
    release.push(() => daemon.stop());
    const token = await daemon.adminToken();
    const adminCall = async (method: string, path: string, body?: unknown, ferret?: string) => {
      const response = await fetch(`${daemon.url}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-ferretry-client': 'cli',
          ...(ferret === undefined ? {} : { 'x-ferretry-session-id': ferret }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, text: await response.text() };
    };
    // A CI run has no hands for a passkey: the owner at the machine turns the unlock off (what `fy daemon security set unlockOnOpen false` does).
    const unlock = await adminCall('PATCH', '/v1/security', { unlockOnOpen: false });
    if (unlock.status !== 200) throw new Error(`turning the unlock off answered ${unlock.status}`);
    const boardItems = await raiseLeadBoard((method, path, body) => adminCall(method, path, body, LEAD_FERRET));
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
    const browser: Browser = await sharedChromium();
    const contexts: BrowserContext[] = [];
    return {
      daemon,
      built,
      siteShaper,
      daemonShaper,
      siteOrigin,
      daemonOrigin,
      daemonId: identity.daemonId,
      boardItems,
      setProfile: profile => {
        siteShaper.setProfile(profile);
        daemonShaper.setProfile(profile);
      },
      blackout: () => {
        siteShaper.blackout();
        daemonShaper.blackout();
      },
      blackoutReplies: () => daemonShaper.blackout('down'),
      raiseQuestion: subject => raiseQuestion((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), subject),
      appliedAnswers: id => appliedAnswers((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), id),
      dismissQuestion: id => dismissQuestion((m, p, b) => adminCall(m, p, b, ANSWER_FERRET), id),
      endBlackout: () => {
        siteShaper.endBlackout();
        daemonShaper.endBlackout();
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
      resetCounters: () => {
        siteShaper.resetCounters();
        daemonShaper.resetCounters();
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
      stop: async () => {
        for (const context of contexts) await context.close().catch(() => undefined);
        siteShaper.stop();
        daemonShaper.stop();
        await site.stop();
        await daemon.stop();
        await rm(built.work, { recursive: true, force: true });
      },
    };
  } catch (error) {
    for (const undo of release.reverse()) await Promise.resolve(undo()).catch(() => undefined);
    throw error;
  }
};
