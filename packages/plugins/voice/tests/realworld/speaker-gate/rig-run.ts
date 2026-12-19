/**
 * THE RIG TIER: a scripted call played through the operating system's sound loop into a REAL Chrome (AEC and the product's own
 * microphone constraints on), whose shipped voice page talks to the real `VoiceStream` (speech engine, speaker embedder) through
 * `rig-bridge.ts`. The whole scenario track is one clip played into the private speaker: each voice in it was put through its own room
 * already, and Chrome hears it through the loop (its echo cancellation, gain control and noise suppression all act on it). The
 * track's place in the stream is read back from the audio (`align.ts`), so the ground truth lines up with the machine's turn units.
 */
import { chromium } from 'playwright-core';
import type { SpeakerAnswer, SpeakerEmbedder } from '../../../contract/speaker.ts';
import type { Loop, Tools } from '../aec-rig/audio-loop.ts';
import { type Engines, buildScene, epoch } from '../voice-rig/world.ts';
import { alignSpan, alignUnits, unitLoudness } from './align.ts';
import { type AnswerPolicy, type CallResult, UNIT_MS } from './call-run.ts';
import { type GateBridge, startGateBridge } from './rig-bridge.ts';
import type { Scenario } from './scenario.ts';

export interface RigWorld {
  readonly bridge: GateBridge;
  readonly loop: Loop;
  readonly tools: Tools;
  stop(): void;
}

/** Builds the page once and starts the bridge; the caller owns the loop (it starts and stops it). */
export async function startRigWorld(
  work: string,
  engines: Pick<Engines, 'speech' | 'reply'>,
  embedder: SpeakerEmbedder | undefined,
  loop: Loop,
  tools: Tools,
): Promise<RigWorld> {
  const scene = await buildScene(work, import.meta.dir);
  const bridge = startGateBridge(engines, scene, embedder);
  return { bridge, loop, tools, stop: () => bridge.stop() };
}

export interface RigCallOptions {
  readonly world: RigWorld;
  readonly scenario: Scenario;
  readonly lock: 'on' | 'off' | undefined;
  readonly answer?: AnswerPolicy;
  readonly label: string;
  /** Seconds after the track ends before the page is read. */
  readonly tailS?: number;
  readonly log?: (line: string) => void;
}

export async function runRigCall(options: RigCallOptions): Promise<CallResult> {
  const { bridge, loop, tools } = options.world;
  const log = options.log ?? (() => undefined);
  const timers: ReturnType<typeof setTimeout>[] = [];
  bridge.begin(`gate-${options.label}`.slice(0, 60), options.lock, ask => {
    const decision = options.answer?.({ id: ask.id, atS: (bridge.state().units * UNIT_MS) / 1000 });
    if (decision === undefined) return;
    timers.push(
      setTimeout(() => {
        bridge.answer(ask.id, decision.answer as SpeakerAnswer);
        log(`${options.label}: answered ask ${String(ask.id)} with ${decision.answer}`);
      }, decision.afterS * 1000),
    );
  });
  (globalThis as unknown as { __rigConfig: string }).__rigConfig = JSON.stringify({
    ws: `ws://127.0.0.1:${String(bridge.port)}/stream`,
    transcript: `http://127.0.0.1:${String(bridge.port)}/transcript`,
  });
  const play = await loop.person(options.scenario.track);
  const browser = await chromium.launch({
    executablePath: tools.chrome,
    headless: false,
    env: loop.env,
    ignoreDefaultArgs: ['--mute-audio'],
    args: [
      '--no-sandbox',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
      '--window-size=600,900',
    ],
  });
  try {
    const tab = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage();
    await tab.goto(`http://127.0.0.1:${String(bridge.port)}/`);
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    await tab.locator('[data-voice-mode-controls]').waitFor({ state: 'visible', timeout: 180_000 });
    await Bun.sleep(1_000);
    const spawned = play().spawnedAt;
    await Bun.sleep(options.scenario.durationS * 1000 + (options.tailS ?? 6) * 1000);
    const page = (await tab.evaluate(
      () => (globalThis as unknown as { __rig: { uplink: { at: number; rms: number }[] } }).__rig.uplink,
    )) as {
      at: number;
      rms: number;
    }[];
    await tab
      .locator('[data-voice-mode-start]')
      .click({ timeout: 5_000 })
      .catch(() => undefined);
    const state = bridge.state();
    // Where the track sits in the stream: the first units the page sent are silence (the mic was open before the clip started).
    const trackLoud = unitLoudness(options.scenario.track);
    const shift = alignUnits(
      trackLoud,
      page.map(unit => unit.rms),
      200,
    );
    const uplinkLoud = page.map(unit => unit.rms);
    const nearUnits = Math.round(1500 / UNIT_MS);
    const shifted: Scenario = {
      ...options.scenario,
      // Each utterance is aligned on its own around the global shift: the end of its speech is what a latency is measured from.
      segments: options.scenario.segments.map(segment => {
        const from = Math.max(0, Math.floor((segment.startS * 1000) / UNIT_MS) - 12);
        const to = Math.ceil((segment.endS * 1000) / UNIT_MS) + 12;
        const own = alignSpan(trackLoud, uplinkLoud, from, to, Math.max(0, shift - nearUnits), shift + nearUnits);
        return {
          ...segment,
          startS: segment.startS + (own * UNIT_MS) / 1000,
          endS: segment.endS + (own * UNIT_MS) / 1000,
        };
      }),
    };
    log(
      `${options.label}: the track sits ${String(shift)} units (${(shift * UNIT_MS).toFixed(0)} ms) into the stream; paplay spawned ${(spawned - epoch()).toFixed(0)} ms ago`,
    );
    return {
      label: options.label,
      scenario: shifted,
      startAt: spawned,
      turns: state.tracker.result(),
      sent: state.sent,
      lockTimeline: state.tracker.lockTimeline,
      asks: state.tracker.asks,
      unitWall: unit => page[unit]?.at ?? spawned + unit * UNIT_MS,
      errors: state.tracker.errors,
      snapshots: state.tracker.snapshots,
      recent: state.tracker.recent,
      judged: {},
      uplinkRms: uplinkLoud,
      uplinkPcm: state.uplinkPcm(),
    };
  } finally {
    for (const timer of timers) clearTimeout(timer);
    await browser.close();
  }
}
