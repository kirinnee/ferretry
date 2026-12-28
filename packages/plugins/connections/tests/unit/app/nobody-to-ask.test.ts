/**
 * A WebRTC offer with nobody to ask through: a page opened with no remembered plugin list has no client of Connections yet,
 * and Connections may be paused or off on that machine. The relay carries either way, and Auto asks when it can. Through
 * the shell's connector, sealed sessions, the router, the real registry and the real `WebRtcDialer`, which keeps the request
 * of its first attempt.
 */
import { expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { LOOK_AGAIN_MS, NOBODY_YET_MS } from '../../../app/carriers/ascent.ts';
import { IntroducerRegistry } from '../../../app/lib/introducers.ts';
import { offeringDialer } from '../../support/offering-dialer.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const RELAY = 'wss://relay.example';
const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20));

/** A page under Auto, on a machine only the relay reaches. */
async function page() {
  const introducers = new IntroducerRegistry();
  const webrtc = offeringDialer();
  let now = 0;
  const r = await rig(
    { [new URL(RELAY).host]: { kind: 'carries', carrier: 'relay' } },
    [{ kind: 'relay', url: RELAY }],
    'auto',
    null,
    undefined,
    () => ({ introduce: id => introducers.request(id), webrtc: webrtc.dialer, now: () => now }),
  );
  /** Connections' client, whose every call ends with `error`; what was asked through it is kept. */
  const attach = (error: DaemonCallError) => {
    const asked: string[] = [];
    const call = async (route: string) => {
      asked.push(route);
      throw error;
    };
    introducers.attach(r.fx.daemonId, { call } as unknown as PluginClient);
    return asked;
  };
  /** One more session of the page. */
  const session = async () => {
    const transport = await r.connect();
    const status = (await transport?.request({ method: 'GET', path: '/v1/projects' }))?.status;
    await settle();
    return status;
  };
  const passes = async (ms: number) => {
    now += ms;
    r.timers.fireExactly(ms);
    await settle();
  };
  return { r, attach, session, passes, tried: webrtc.tried };
}

test('nobody can be asked yet: the browser gathers nothing, and the machine is asked a second after somebody can', async () => {
  const p = await page();
  for (let i = 0; i < 3; i += 1) expect(await p.session()).toBe(200);
  await p.passes(NOBODY_YET_MS);
  expect(p.tried()).toBe(0);

  const asked = p.attach(new DaemonCallError(409, 'webrtc_no_path', 'no path'));
  await p.passes(NOBODY_YET_MS);
  expect(asked).toEqual(['POST /v1/webrtc/offer']);
  // Asked and refused: it is not asked again with every session.
  for (let i = 0; i < 3; i += 1) expect(await p.session()).toBe(200);
  expect(asked).toHaveLength(1);
  expect(new Set(carriedOver(p.r.fx))).toEqual(new Set(['/v1/projects relay']));
  p.r.fx.layer.close();
});

test('Connections is paused: the page stays on the relay, says so, and asks the client that took its place', async () => {
  const p = await page();
  p.attach(new DaemonCallError(0, 'plugin_paused', 'Connections is paused on this machine.'));
  for (let i = 0; i < 3; i += 1) expect(await p.session()).toBe(200);
  expect(p.tried()).toBe(1);
  const choice = p.r.router.choice(p.r.fx.daemonId);
  expect(choice?.ok === true && choice.fallbackReason).toBeTruthy();

  const asked = p.attach(new DaemonCallError(409, 'webrtc_no_path', 'no path'));
  await p.passes(LOOK_AGAIN_MS[0]);
  expect(asked).toEqual(['POST /v1/webrtc/offer']);
  p.r.fx.layer.close();
});
