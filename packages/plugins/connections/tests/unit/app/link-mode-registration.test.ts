/**
 * WHEN THE LINK MODE IS PUBLISHED: at the document's registration of its connect parts (`connectFor`), withdrawn when
 * they are torn down (`releaseConnect`), and never by a bare `buildConnect` (a test or a scratch build).
 */
import { afterEach, expect, test } from 'bun:test';
import type { ConnectPorts } from '@ferretry/app';
import { type LinkMode, type LinkModePort, linkModePort, publishLinkMode } from '../../../contract/index.ts';
import { buildConnect, connectFor, releaseConnect } from '../../../app/index.ts';

/** The clock every registration reads; `slowLink` moves it through 45 s of slow round trips. */
const clock = { at: 0 };
const slowLink = (connect: { readonly linkMode: { rtt(ms: number): void } }) => {
  for (const end = clock.at + 45_000; clock.at <= end; clock.at += 5_000) connect.linkMode.rtt(1_500);
};

const portsOf = () =>
  ({
    openSocket: () => {
      throw new Error('nothing dials here');
    },
    after: () => undefined,
    now: () => clock.at,
    daemons: { registerCache: () => () => undefined, get: () => undefined, setCarriers: () => undefined },
  }) as unknown as ConnectPorts;

const registered: ConnectPorts[] = [];
const register = (ports: ConnectPorts) => {
  registered.push(ports);
  return connectFor(ports);
};
afterEach(() => {
  while (registered.length > 0) releaseConnect(registered.pop() as ConnectPorts);
});

test('registering the connect parts publishes the store: a reader that subscribed first hears its change', () => {
  const heard: LinkMode[] = [];
  const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
  const connect = register(portsOf());
  expect(linkModePort().linkMode()).toBe('normal');
  slowLink(connect);
  expect(linkModePort().linkMode()).toBe('saver');
  expect(heard).toEqual(['saver']);
  stop();
});

test('tearing the connect parts down puts readers back to normal', () => {
  const ports = portsOf();
  const connect = register(ports);
  slowLink(connect);
  const heard: LinkMode[] = [];
  const stop = linkModePort().subscribe(() => heard.push(linkModePort().linkMode()));
  releaseConnect(ports);
  expect(linkModePort().linkMode()).toBe('normal');
  expect(heard).toEqual(['normal']);
  stop();
});

test("a bare buildConnect (a scratch build) does not replace the document's published port", () => {
  const sentinel: LinkModePort = { linkMode: () => 'saver', subscribe: () => () => undefined };
  const withdraw = publishLinkMode(sentinel);
  try {
    buildConnect(portsOf());
    expect(linkModePort().linkMode()).toBe('saver');
  } finally {
    withdraw();
  }
});

test('registering twice with the same ports is one registration', () => {
  const ports = portsOf();
  expect(register(ports)).toBe(connectFor(ports));
});
