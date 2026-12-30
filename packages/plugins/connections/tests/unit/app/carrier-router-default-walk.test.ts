/**
 * THE UNCHOSEN DEFAULT RACES TUNNEL AND RELAY, THEN THE PAIRED ADDRESS (`docs/relay-protocol.md` §15; the race itself is
 * `carrier-router-race.test.ts`).
 *
 * Nobody chose a preference: the tunnel is tried first when the machine published one, the relay carries when there is
 * none or the tunnel did not answer (and the router says why), and a chosen "Relay only" is exactly as strict as before.
 * Through the real kernel session layer, scripted network.
 */
import { describe, expect, test } from 'bun:test';
import type { CarrierPreference } from '../../../app/lib/carrier-preference.ts';
import { RELAY_FALLBACK_LINE } from '../../../app/carriers/router.ts';
import type { ScriptedHost } from '../../support/browser-network.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const DIRECT = 'https://laptop.example.test';
const RELAY = 'wss://relay.example';
const TUNNEL_URL = 'https://abc.tunnel.example';
const DIRECT_HOST = new URL(DIRECT).host;
const RELAY_HOST = new URL(RELAY).host;
const TUNNEL_HOST = new URL(TUNNEL_URL).host;
const PUBLISHED_TUNNEL = { kind: 'tunnel', url: TUNNEL_URL } as const;
const PUBLISHED_RELAY = { kind: 'relay', url: RELAY } as const;

const hosts = (tunnel: ScriptedHost): Record<string, ScriptedHost> => ({
  [DIRECT_HOST]: { kind: 'carries', carrier: 'direct' },
  [RELAY_HOST]: { kind: 'carries', carrier: 'relay' },
  [TUNNEL_HOST]: tunnel,
});

/** One request on a device whose preference is `preference`, chosen or not. */
async function walk(
  published: readonly unknown[],
  tunnel: ScriptedHost,
  preference: CarrierPreference,
  chosen: boolean,
) {
  const asked: string[] = [];
  const r = await rig(hosts(tunnel), published, preference, null, undefined, {
    chosen: () => chosen,
    introduce: () => async path => {
      asked.push(path);
      return new Response('{}', { status: 503 });
    },
  });
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  const answer = await transport.request({ method: 'GET', path: '/v1/carriers' }).then(
    value => ({ ok: true as const, status: value.status }),
    (error: unknown) => ({ ok: false as const, reason: error instanceof Error ? error.message : String(error) }),
  );
  return { r, asked, answer, dialled: r.network.dialled.map(url => new URL(url).host) };
}

describe('the unchosen default walks the tunnel first when the machine published one', () => {
  test('no tunnel published: the relay carries, and no tunnel is dialled or asked for', async () => {
    const t = await walk([PUBLISHED_RELAY], { kind: 'carries', carrier: 'tunnel' }, 'relay', false);
    expect(t.answer).toMatchObject({ ok: true });
    expect(t.dialled).toEqual([RELAY_HOST]);
    expect(t.asked).toEqual([]);
    expect(carriedOver(t.r.fx)).toEqual(['/v1/carriers relay']);
    expect(t.r.router.choice(t.r.fx.daemonId)).toMatchObject({ ok: true, method: { kind: 'relay' } });
    t.r.fx.layer.close();
  });

  test('a tunnel published: the tunnel carries first, the relay is never dialled, and nothing says a carrier failed', async () => {
    const t = await walk([PUBLISHED_RELAY, PUBLISHED_TUNNEL], { kind: 'carries', carrier: 'tunnel' }, 'relay', false);
    expect(t.answer).toMatchObject({ ok: true });
    expect(t.dialled).toEqual([TUNNEL_HOST]);
    expect(carriedOver(t.r.fx)).toEqual(['/v1/carriers tunnel']);
    const choice = t.r.router.choice(t.r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'tunnel' }, passedOver: [] });
    expect(t.r.router.relayFallback(t.r.fx.daemonId)).toBeUndefined();
    t.r.fx.layer.close();
  });

  test('a tunnel that does not answer: the relay carries, and the choice says the tunnel was passed over, and why', async () => {
    const t = await walk([PUBLISHED_RELAY, PUBLISHED_TUNNEL], { kind: 'dead' }, 'relay', false);
    expect(t.answer).toMatchObject({ ok: true });
    // The third dial is the page's first look for a better way, made once the relay carries (nothing chosen moves once, like Auto).
    expect(t.dialled).toEqual([TUNNEL_HOST, RELAY_HOST, TUNNEL_HOST]);
    expect(carriedOver(t.r.fx)).toEqual(['/v1/carriers relay']);
    const choice = t.r.router.choice(t.r.fx.daemonId);
    expect(choice).toMatchObject({ ok: true, method: { kind: 'relay' } });
    expect(choice?.ok === true ? choice.passedOver.map(skip => skip.method.kind) : []).toEqual(['tunnel']);
    expect(choice?.reason).toContain('Connected over');
    expect(choice?.reason).toContain('Cloudflare tunnel was not reachable');
    // The relay carried, so the paired address stood in for nothing.
    expect(t.r.router.relayFallback(t.r.fx.daemonId)).toBeUndefined();
    t.r.fx.layer.close();
  });

  test('tunnel and relay both fail: the paired direct address carries last, saying so', async () => {
    const all = hosts({ kind: 'dead' });
    all[RELAY_HOST] = { kind: 'dead' };
    const r = await rig(all, [PUBLISHED_RELAY, PUBLISHED_TUNNEL], 'relay', null, undefined, { chosen: () => false });
    const transport = await r.connect();
    if (transport === undefined) throw new Error('no transport');
    await transport.request({ method: 'GET', path: '/v1/carriers' });
    expect(r.network.dialled.map(url => new URL(url).host)).toEqual([TUNNEL_HOST, RELAY_HOST, DIRECT_HOST]);
    expect(r.router.relayFallback(r.fx.daemonId)).toBe(RELAY_FALLBACK_LINE);
    r.fx.layer.close();
  });
});

describe('a CHOSEN preference is untouched by the new default', () => {
  test('"Relay only" never dials a published tunnel', async () => {
    const t = await walk([PUBLISHED_RELAY, PUBLISHED_TUNNEL], { kind: 'carries', carrier: 'tunnel' }, 'relay', true);
    expect(t.answer).toMatchObject({ ok: true });
    expect(t.dialled).toEqual([RELAY_HOST]);
    expect(carriedOver(t.r.fx)).toEqual(['/v1/carriers relay']);
    t.r.fx.layer.close();
  });
});
