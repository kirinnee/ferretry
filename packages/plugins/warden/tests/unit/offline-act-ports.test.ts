import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'bun:test';
import should from 'should';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { WARDEN_SWEEP_ORIGIN } from '../../daemon/lib/index.ts';
import { gated, OfflineRefusedError } from '../../daemon/lib/offline-guard.ts';
import { wardenAsks } from '../support/asks.ts';

/**
 * THE TABLE: every outward act port the Warden has, called while the internet is known to be down, refuses and touches nothing.
 * A new act port that does not go through `gated` has no row here and fails the source check below it.
 */

const down = { offlineNow: async () => true, offlineKnown: () => true };
const up = { offlineNow: async () => false, offlineKnown: () => false };

function world(gate: typeof down | undefined) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), state: 'working' });
  const conversation = fakeConversation();
  const sent: string[] = [];
  const send = conversation.send.bind(conversation);
  (conversation as { send: typeof conversation.send }).send = async (...args) => {
    sent.push('send');
    return await send(...args);
  };
  const touched: string[] = [];
  const stop = ferrets.stop.bind(ferrets);
  ferrets.stop = (async (...args: Parameters<typeof stop>) => {
    touched.push('stop');
    return await stop(...args);
  }) as typeof ferrets.stop;
  const resume = ferrets.resume.bind(ferrets);
  ferrets.resume = (async (...args: Parameters<typeof resume>) => {
    touched.push('resume');
    return await resume(...args);
  }) as typeof ferrets.resume;
  const { asks } = wardenAsks();
  const acted: string[] = [];
  const made = createWardenRemedies({
    launchKey: async id => await ferrets.handle(id as never),
    nowMs: () => Date.parse('2026-12-20T01:00:00Z'),
    ferrets,
    asks,
    conversation,
    acted: (ferret, action, outcome) => acted.push(`${ferret} ${action} ${outcome}`),
    ...(gate === undefined ? {} : { gate: () => gate }),
  });
  return { ...made, ferrets, sent, touched, acted };
}

describe('every outward act port refuses while the internet is down, and does nothing', () => {
  const rows: readonly [string, (w: ReturnType<typeof world>) => Promise<unknown>][] = [
    ['remedies.nudge', async w => await w.remedies.nudge('f1', 'hello')],
    ['remedies.nudgeReceipt', async w => await w.remedies.nudgeReceipt?.('f1', 'hello')],
    ['remedies.resume', async w => await w.remedies.resume('f1', undefined, WARDEN_SWEEP_ORIGIN)],
    ['remedies.restart', async w => await w.remedies.restart('f1', undefined, WARDEN_SWEEP_ORIGIN)],
    ['remedies.stop', async w => await w.remedies.stop('f1', 'because')],
    ['remedies.interrupt', async w => await w.remedies.interrupt('f1', { launch: 'x', confirm: async () => true })],
    ['remedies.closeLeftoverBrowsers', async w => await w.remedies.closeLeftoverBrowsers('f1')],
    ['stopIf', async w => await w.stopIf('f1', 'x', 'because', async () => true)],
  ];
  for (const [name, call] of rows)
    it(`should refuse ${name}`, async () => {
      const w = world(down);
      let refused = false;
      try {
        await call(w);
      } catch (error) {
        refused = error instanceof OfflineRefusedError || refused;
      }
      // closeLeftoverBrowsers and interrupt answer "nothing to do" without a Browsers/harness port: they reach no ferret either way.
      if (name !== 'remedies.closeLeftoverBrowsers' && name !== 'remedies.interrupt') should(refused).be.true();
      should(w.touched).eql([]);
      should(w.sent).eql([]);
      should(w.acted.filter(line => line.endsWith('failed'))).eql([]);
    });

  it('should answer the automatic resume and the ladder’s start as refused, not failed or unknown', async () => {
    const w = world(down);
    const resumed = await w.resume('f1', undefined, WARDEN_SWEEP_ORIGIN);
    should(resumed).containEql({ ok: false, offline: true });
    const started = await w.startStopped('f1', undefined, WARDEN_SWEEP_ORIGIN);
    should(started.kind).equal('refused');
    should(w.touched).eql([]);
    should(w.sent).eql([]);
  });

  it('should act as before when the gate says the network is up, or there is none', async () => {
    for (const gate of [up, undefined]) {
      const w = world(gate);
      await w.remedies.stop('f1', 'because');
      should(w.touched).eql(['stop']);
    }
  });

  it('should read the verdict once more, synchronously, AFTER the answer: a verdict that turned on the way refuses', async () => {
    let known = false;
    const ran: string[] = [];
    const run = async (): Promise<void> => {
      ran.push('ran');
    };
    const turning = {
      offlineNow: async () => {
        known = true;
        return false;
      },
      offlineKnown: () => known,
    };
    await should(gated(turning, run)).rejectedWith(OfflineRefusedError);
    should(ran).eql([]);
    await gated(undefined, run);
    await gated({ offlineNow: async () => Promise.reject(new Error('unreadable')), offlineKnown: () => false }, run);
    should(ran).eql(['ran', 'ran']);
  });
});

describe('no outward call is made outside the gate', () => {
  const root = join(import.meta.dir, '../../daemon');
  /** A call that reaches a ferret, and the text that must stand in the few lines before it. */
  const sources: readonly [string, RegExp][] = [
    ['remedies.ts', /\b(ferrets\.(stop|resume)|conversation\.send|form\.keyOnly|browsers\.closeLeftoverBrowsers)\(/u],
    ['features/050-moves.feature.ts', /\bmove\(sessionId as FerretId/u],
    ['features/040-investigators.feature.ts', /\bstarted\.spawn\(/u],
  ];
  for (const [file, pattern] of sources)
    it(`should have every outward call of ${file} inside gated(...) / outward(...)`, () => {
      const lines = readFileSync(join(root, file), 'utf8').split('\n');
      const hits = lines.map((line, index) => [line, index] as const).filter(([line]) => pattern.test(line));
      should(hits.length).be.greaterThan(0);
      for (const [line, index] of hits) {
        const before = lines.slice(Math.max(0, index - 4), index + 1).join('\n');
        should(/\b(outward|gated)\(/u.test(before)).be.true(`${file}:${index + 1} ${line.trim()}`);
      }
    });

  /** Every caller of a gated port must read a refusal as "nothing happened": it names OfflineRefusedError within the call's try. */
  const callers: readonly [string, RegExp][] = [
    ['lib/sweep.ts', /remedies\.(nudge|closeLeftoverBrowsers)\(/u],
    ['lib/stuck-ladder-sweep.ts', /remedies\.nudge\(/u],
    ['lib/lead-teller.ts', /ports\.nudge\(/u],
  ];
  for (const [file, pattern] of callers)
    it(`should have every gated-port caller of ${file} treat OfflineRefusedError as nothing-happened`, () => {
      const lines = readFileSync(join(root, file), 'utf8').split('\n');
      const hits = lines.map((line, index) => [line, index] as const).filter(([line]) => pattern.test(line));
      should(hits.length).be.greaterThan(0);
      for (const [line, index] of hits) {
        const window = lines.slice(index, index + (/closeLeftoverBrowsers/u.test(line) ? 60 : 14)).join('\n');
        // The one send that the sweep's own act path (carryOut) handles in its outer catch is the verdict nudge.
        if (/act\.action === 'nudge'/u.test(line)) continue;
        should(/OfflineRefusedError/u.test(window)).be.true(`${file}:${index + 1} ${line.trim()}`);
      }
    });

  it('should hold the revive start while the internet is known to be down (030 wires it into startsHeld)', () => {
    const source = readFileSync(join(root, 'features/030-revive.feature.ts'), 'utf8');
    should(source).match(/startsHeld:[^\n]*offlineKnown\(\)/u);
  });
});
