/**
 * A WebRTC offer with nobody to ask through: a page opened with no remembered plugin list has no client of Connections yet,
 * and Connections may be paused or off on that machine. The machine was never asked, so it did not fail to answer. Through
 * the shell's connector, sealed sessions, the router, the real registry and the real `WebRtcDialer`, which keeps the request
 * of its first attempt.
 */
import { describe, expect, test } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { IntroducerRegistry } from '../../../app/lib/introducers.ts';
import { offeringDialer } from '../../support/offering-dialer.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const RELAY = 'wss://relay.example';
const TUNNEL = 'https://abc.tunnel.example';
const TUNNEL_HOST = new URL(TUNNEL).host;

/** A page under Auto, on a machine whose relay carries, with a dead tunnel published too or none. */
async function page(tunnel: boolean) {
  const introducers = new IntroducerRegistry();
  const webrtc = offeringDialer();
  let races = 0;
  const r = await rig(
    { [new URL(RELAY).host]: { kind: 'carries', carrier: 'relay' }, [TUNNEL_HOST]: { kind: 'dead' } },
    [{ kind: 'relay', url: RELAY }, ...(tunnel ? [{ kind: 'tunnel', url: TUNNEL }] : [])],
    'auto',
    null,
    network => url => {
      if (new URL(url).host === TUNNEL_HOST) races += 1;
      return network.openSocket(url);
    },
    () => ({ introduce: id => introducers.request(id), webrtc: webrtc.dialer }),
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
    return (await transport?.request({ method: 'GET', path: '/v1/projects' }))?.status;
  };
  return { r, attach, session, tried: webrtc.tried, races: () => races };
}

const noPath = () => new DaemonCallError(409, 'webrtc_no_path', 'no path');
const paused = () => new DaemonCallError(0, 'plugin_paused', 'Connections is paused on this machine.');

describe('a WebRTC offer with nobody to ask through', () => {
  for (const tunnel of [false, true]) {
    const published = tunnel ? 'a dead tunnel published' : 'no tunnel';

    test(`${published}: the relay is the page's choice until somebody can ask, then WebRTC is offered`, async () => {
      const p = await page(tunnel);
      expect(await p.session()).toBe(200);
      const [tried, races] = [p.tried(), p.races()];
      expect(tried).toBe(1);
      for (let i = 0; i < 2; i += 1) expect(await p.session()).toBe(200);
      expect([p.tried(), p.races()]).toEqual([tried, races]);

      const asked = p.attach(noPath());
      expect(await p.session()).toBe(200);
      expect(asked).toEqual(['POST /v1/webrtc/offer']);

      // Asked and refused: the relay is the choice again.
      for (let i = 0; i < 2; i += 1) expect(await p.session()).toBe(200);
      expect(asked).toHaveLength(1);
      expect(p.tried()).toBe(2);
      expect(new Set(carriedOver(p.r.fx))).toEqual(new Set(['/v1/projects relay']));
      p.r.fx.layer.close();
    });

    test(`${published}: a paused client asks nobody, and is not tried again until another takes its place`, async () => {
      const p = await page(tunnel);
      p.attach(paused());
      expect(await p.session()).toBe(200);
      const races = p.races();
      for (let i = 0; i < 3; i += 1) expect(await p.session()).toBe(200);
      expect([p.tried(), p.races()]).toEqual([1, races]);

      const asked = p.attach(noPath());
      expect(await p.session()).toBe(200);
      expect(asked).toEqual(['POST /v1/webrtc/offer']);
      p.r.fx.layer.close();
    });
  }
});
