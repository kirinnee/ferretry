/**
 * "Direct only" (`docs/relay-protocol.md` §15): the machine's own address and nothing else, through the shell's connector and the
 * router; and the sentence said where the browser would block that address.
 */
import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CarrierPreferenceSelector } from '../../../app/features/carrier/carrier-preference-selector.tsx';
import { directAddresses } from '../../../app/carriers/router.ts';
import {
  DIRECT_BLOCKED,
  DIRECT_LOOPBACK,
  type DirectNote,
  directNote,
  opensFromHere,
} from '../../../app/lib/direct-address.ts';
import { carriedOver, rig } from '../../support/router-rig.ts';

const DIRECT_HOST = 'laptop.example.test';
const RELAY = 'wss://relay.example';
const RELAY_HOST = new URL(RELAY).host;
const OTHER = 'https://desk.example.test';

const page = async (direct: 'carries' | 'dead', carriers: readonly unknown[] = [{ kind: 'relay', url: RELAY }]) => {
  const r = await rig(
    {
      [DIRECT_HOST]: direct === 'carries' ? { kind: 'carries', carrier: 'direct' } : { kind: 'dead' },
      [new URL(OTHER).host]: { kind: 'carries', carrier: 'direct' },
      [RELAY_HOST]: { kind: 'carries', carrier: 'relay' },
    },
    carriers,
    'direct',
  );
  const transport = await r.connect();
  if (transport === undefined) throw new Error('no transport');
  const ask = () =>
    transport.request({ method: 'GET', path: '/v1/projects' }).then(
      answer => String(answer.status),
      (error: Error) => error.message,
    );
  return { r, ask, hosts: () => r.network.dialled.map(url => new URL(url).host) };
};

describe('a page set to "Direct only"', () => {
  test('is carried by the address in its pairing where the machine published none', async () => {
    const p = await page('carries');
    expect(await p.ask()).toBe('200');
    expect(carriedOver(p.r.fx)).toEqual(['/v1/projects direct']);
    expect(p.hosts()).toEqual([DIRECT_HOST]);
    p.r.fx.layer.close();
  });

  test('goes to the address the machine published, not to an older one', async () => {
    const p = await page('dead', [
      { kind: 'direct', url: OTHER },
      { kind: 'relay', url: RELAY },
    ]);
    expect(await p.ask()).toBe('200');
    expect(new Set(p.hosts())).toEqual(new Set([new URL(OTHER).host]));
    p.r.fx.layer.close();
  });

  test('never takes the relay, however dead the address is', async () => {
    const p = await page('dead');
    expect(await p.ask()).not.toBe('200');
    expect(p.hosts()).not.toContain(RELAY_HOST);
    const choice = p.r.router.choice(p.r.fx.daemonId);
    expect(choice?.passedOver.map(skip => skip.method.kind)).toEqual(['direct']);
    p.r.fx.layer.close();
  });
});

describe('the option "Direct only"', () => {
  const drawn = (value: 'default' | 'direct', note: DirectNote | undefined) =>
    renderToStaticMarkup(
      createElement(CarrierPreferenceSelector, {
        legend: 'Connection preference',
        value,
        onChange: () => undefined,
        availability: { webrtc: true, directNote: note },
      }),
    );
  const option = (html: string) => html.split('<label').find(each => each.includes('option="direct"')) ?? '';

  test('can be chosen, and says in plain words where it works', () => {
    const html = option(drawn('default', undefined));
    expect(html).toContain('Direct only');
    // One line on the card; the reason (same network, or a VPN) stands behind "More".
    expect(html).toContain('This machine’s own address.');
    expect(html).not.toContain('Works on the same network or over a VPN.');
    expect(html).not.toContain('disabled');
  });

  test('is greyed with the reason where the browser blocks the address, and can still be left by who is on it', () => {
    const blocked = { note: DIRECT_BLOCKED, blocked: true };
    const greyed = option(drawn('default', blocked));
    expect(greyed).toContain('disabled');
    expect(greyed).toContain(DIRECT_BLOCKED);
    const ticked = option(drawn('direct', blocked));
    expect(ticked).not.toContain('disabled');
    expect(ticked).toContain(DIRECT_BLOCKED);
  });

  test('says that a local address works only on that computer, and can still be chosen', () => {
    const html = option(drawn('default', { note: DIRECT_LOOPBACK, blocked: false }));
    expect(html).toContain(DIRECT_LOOPBACK);
    expect(html).not.toContain('disabled');
  });
});

describe('what the browser lets a page open', () => {
  test('a page on https opens https and its own computer, never a plain address elsewhere', () => {
    expect(opensFromHere('https://desk.example.test', true)).toBe(true);
    for (const own of ['http://localhost:7431', 'http://127.0.0.1:7431', 'http://[::1]:7431'])
      expect(opensFromHere(own, true)).toBe(true);
    expect(opensFromHere('http://desk.example.test:7431', true)).toBe(false);
    expect(opensFromHere('not an address', true)).toBe(false);
    expect(opensFromHere('http://desk.example.test:7431', false)).toBe(true);
  });

  test('the option says why it cannot be chosen only when no address can be opened', () => {
    const plain = 'http://desk.example.test:7431';
    const hosted = { secure: true, hostname: 'app.example.test' };
    expect(directNote([plain], hosted)).toEqual({ note: DIRECT_BLOCKED, blocked: true });
    expect(directNote([plain, 'https://desk.example.test'], hosted)).toBeUndefined();
    expect(directNote([plain], { secure: false, hostname: 'desk.example.test' })).toBeUndefined();
  });

  test('a machine that only gave its local address says so, but for a page that came from such an address itself', () => {
    const own = 'http://127.0.0.1:7431';
    const hosted = { secure: true, hostname: 'app.example.test' };
    expect(directNote([own], hosted)).toEqual({ note: DIRECT_LOOPBACK, blocked: false });
    // One the browser blocks beside it is no other way.
    expect(directNote([own, 'http://desk.example.test:7431'], hosted)).toEqual({
      note: DIRECT_LOOPBACK,
      blocked: false,
    });
    expect(directNote([own, 'https://desk.example.test'], hosted)).toBeUndefined();
    // An address nobody can read is not called a local one.
    expect(directNote(['not an address'], { secure: false, hostname: 'desk.example.test' })).toBeUndefined();
    for (const hostname of ['127.0.0.1', 'localhost'])
      expect(directNote([own], { secure: false, hostname })).toBeUndefined();
  });

  test('a page on https says it instead of dialling', async () => {
    const was = Object.getOwnPropertyDescriptor(globalThis, 'location');
    Object.defineProperty(globalThis, 'location', {
      value: { protocol: 'https:' },
      configurable: true,
      writable: true,
    });
    try {
      const r = await rig({}, [{ kind: 'direct', url: 'http://desk.example.test:7431' }], 'direct');
      const transport = await r.connect();
      const said = await transport
        ?.request({ method: 'GET', path: '/v1/projects' })
        .catch((error: Error) => error.message);
      expect(String(said)).toContain('Direct only — This page is on https');
      expect(r.network.dialled).toEqual([]);
      r.fx.layer.close();
    } finally {
      if (was === undefined) Reflect.deleteProperty(globalThis, 'location');
      else Object.defineProperty(globalThis, 'location', was);
    }
  });

  test('a machine that published no direct address has the one it was paired with', async () => {
    const r = await rig({}, []);
    expect(directAddresses(r.daemon)).toEqual([r.daemon.address]);
    r.fx.layer.close();
  });
});
