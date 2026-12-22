import { afterEach, describe, expect, test } from 'bun:test';
import { installMemoryNet } from '../support/memory-net.ts';
import type { Socket } from 'node:net';
import { dial, headEnd, openThrough, type Upstream } from '../../../daemon/lib/upstream.ts';
import { Loopback } from '../support/loopback.ts';

installMemoryNet();

const net = new Loopback();
afterEach(() => net.closeAll());

const MS = 2_000;
const http = (port: number, credentials?: Upstream['credentials']): Upstream => ({
  scheme: 'http',
  host: '127.0.0.1',
  port,
  ...(credentials === undefined ? {} : { credentials }),
});
const socks = (port: number, credentials?: Upstream['credentials']): Upstream => ({
  scheme: 'socks5',
  host: '127.0.0.1',
  port,
  ...(credentials === undefined ? {} : { credentials }),
});
const TARGET = { host: 'origin.example', port: 443 };
const SIGN_IN = { username: 'user1', password: 'pass1' };
const bytes = (...values: number[]): Buffer => Buffer.from(values);
const sock5Reply = (code: number, atyp: number, tail: Buffer): Buffer => Buffer.concat([bytes(5, code, 0, atyp), tail]);
const closeSocket = (opened: { ok: boolean; socket?: Socket }): void => {
  opened.socket?.destroy();
};

describe('headEnd', () => {
  test('is the offset just past the blank line, or undefined while the head is still arriving', () => {
    expect(headEnd(Buffer.from('HTTP/1.1 200 OK\r\n'))).toBeUndefined();
    expect(headEnd(Buffer.from('HTTP/1.1 200 OK\r\n\r\nbody'))).toBe(19);
  });
});

describe('dial', () => {
  test('connects, and a later error on the tunnel ends the socket instead of reaching the daemon unhandled', async () => {
    const port = await net.serve(() => undefined);
    const socket = await dial('127.0.0.1', port, MS);
    socket.emit('error', new Error('reset'));
    expect(socket.destroyed).toBe(true);
  });

  test('rejects when nothing listens', async () => {
    await expect(dial('127.0.0.1', await net.deadPort(), MS)).rejects.toBeDefined();
  });
});

describe('openThrough: HTTP CONNECT', () => {
  test('signs in with Basic, asks for the authority, and hands back what the proxy sent past its head', async () => {
    const proxy = await net.scripted(['HTTP/1.1 200 Connection established\r\n\r\nEARLY']);
    const opened = await openThrough(http(proxy.port, SIGN_IN), TARGET, MS);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.rest.toString()).toBe('EARLY');
    closeSocket(opened);
    const sent = proxy.received[0]?.toString('latin1') ?? '';
    expect(sent).toStartWith('CONNECT origin.example:443 HTTP/1.1\r\nHost: origin.example:443\r\n');
    expect(sent).toContain(`Proxy-Authorization: Basic ${Buffer.from('user1:pass1').toString('base64')}\r\n`);
  });

  test('a proxy without a sign-in is asked without Proxy-Authorization', async () => {
    const proxy = await net.scripted(['HTTP/1.0 200 OK\r\n\r\n']);
    const opened = await openThrough(http(proxy.port), TARGET, MS);
    expect(opened.ok).toBe(true);
    closeSocket(opened);
    expect(proxy.received[0]?.toString('latin1')).not.toContain('Proxy-Authorization');
  });

  test('an IPv6 target is written in brackets', async () => {
    const proxy = await net.scripted(['HTTP/1.1 200 OK\r\n\r\n']);
    const opened = await openThrough(http(proxy.port), { host: '2001:db8::1', port: 8443 }, MS);
    closeSocket(opened);
    expect(proxy.received[0]?.toString('latin1')).toStartWith('CONNECT [2001:db8::1]:8443 HTTP/1.1\r\n');
  });

  test('407 means the proxy refused OUR sign-in: it is unusable, not a block on this target', async () => {
    const proxy = await net.scripted(['HTTP/1.1 407 Proxy Authentication Required\r\n\r\n']);
    const opened = await openThrough(http(proxy.port, SIGN_IN), TARGET, MS);
    expect(opened).toEqual({
      ok: false,
      why: `the proxy at http://127.0.0.1:${proxy.port} refused the sign-in`,
      refusedTarget: false,
    });
  });

  test('any other code is the proxy answering about THIS target', async () => {
    const proxy = await net.scripted(['HTTP/1.1 403 Forbidden\r\n\r\n']);
    const opened = await openThrough(http(proxy.port), TARGET, MS);
    expect(opened).toEqual({
      ok: false,
      why: `the proxy at http://127.0.0.1:${proxy.port} answered 403`,
      refusedTarget: true,
    });
  });

  test('something that is not HTTP is a proxy that is down', async () => {
    const proxy = await net.scripted(['SSH-2.0-nope\r\n\r\n']);
    const opened = await openThrough(http(proxy.port), TARGET, MS);
    expect(opened).toMatchObject({ ok: false, refusedTarget: false });
    expect((opened as { why: string }).why).toContain('answered something that is not HTTP');
  });

  test('a proxy that hangs up, or is not there, is "could not be reached" and never a credential', async () => {
    const hangsUp = await net.scripted(['end']);
    const first = await openThrough(http(hangsUp.port, SIGN_IN), TARGET, MS);
    expect(first).toEqual({
      ok: false,
      why: `the proxy at http://127.0.0.1:${hangsUp.port} could not be reached`,
      refusedTarget: false,
    });
    const dead = await net.deadPort();
    const second = await openThrough(http(dead, SIGN_IN), TARGET, MS);
    expect(second).toMatchObject({ ok: false, refusedTarget: false });
    expect(JSON.stringify([first, second])).not.toContain('pass1');
  });
});

describe('openThrough: SOCKS5', () => {
  const OK_REPLY = sock5Reply(0, 1, Buffer.alloc(6));

  test('no sign-in: offers "no authentication", asks for the host by name, hands back the rest', async () => {
    const proxy = await net.scripted([bytes(5, 0), Buffer.concat([OK_REPLY, Buffer.from('EARLY')])]);
    const opened = await openThrough(socks(proxy.port), TARGET, MS);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    expect(opened.rest.toString()).toBe('EARLY');
    closeSocket(opened);
    expect([...(proxy.received[0] as Buffer)]).toEqual([5, 1, 0]);
    expect([...(proxy.received[1] as Buffer)]).toEqual([
      5,
      1,
      0,
      3,
      TARGET.host.length,
      ...Buffer.from(TARGET.host),
      0x01,
      0xbb,
    ]);
  });

  test('user name and password (RFC 1929) when the proxy asks for them', async () => {
    const proxy = await net.scripted([bytes(5, 2), bytes(1, 0), OK_REPLY]);
    const opened = await openThrough(socks(proxy.port, SIGN_IN), TARGET, MS);
    expect(opened.ok).toBe(true);
    closeSocket(opened);
    expect([...(proxy.received[0] as Buffer)]).toEqual([5, 2, 0, 2]);
    expect([...(proxy.received[1] as Buffer)]).toEqual([1, 5, ...Buffer.from('user1'), 5, ...Buffer.from('pass1')]);
  });

  test('a reply carrying an IPv6 (22 bytes) or a domain-name address is read to its end', async () => {
    const v6 = await net.scripted([bytes(5, 0), Buffer.concat([sock5Reply(0, 4, Buffer.alloc(18)), Buffer.from('X')])]);
    const first = await openThrough(socks(v6.port), TARGET, MS);
    expect(first.ok && first.rest.toString()).toBe('X');
    closeSocket(first);
    const name = Buffer.from('bound.example');
    const domain = await net.scripted([
      bytes(5, 0),
      Buffer.concat([sock5Reply(0, 3, Buffer.concat([bytes(name.length), name, bytes(0, 80)])), Buffer.from('Y')]),
    ]);
    const second = await openThrough(socks(domain.port), TARGET, MS);
    expect(second.ok && second.rest.toString()).toBe('Y');
    closeSocket(second);
  });

  test('a proxy that picks a way of signing in we did not offer, or is not SOCKS5, is down', async () => {
    for (const picked of [bytes(5, 0xff), bytes(4, 0)]) {
      const proxy = await net.scripted([picked]);
      const opened = await openThrough(socks(proxy.port), TARGET, MS);
      expect(opened).toMatchObject({ ok: false, refusedTarget: false });
      expect((opened as { why: string }).why).toContain('accepts no way of signing in we offer');
    }
  });

  test('a proxy that wants a sign-in we cannot give (none, empty or longer than 255) is down, nothing is sent', async () => {
    for (const credentials of [
      undefined,
      { username: '', password: 'p' },
      { username: 'u', password: 'p'.repeat(256) },
    ]) {
      const proxy = await net.scripted([bytes(5, 2)]);
      const opened = await openThrough(socks(proxy.port, credentials), TARGET, MS);
      expect(opened).toMatchObject({ ok: false, refusedTarget: false });
      expect((opened as { why: string }).why).toContain('cannot take that sign-in');
      expect(proxy.received).toHaveLength(1);
    }
  });

  test('a refused sign-in is the proxy refusing us, not a block on the target', async () => {
    const proxy = await net.scripted([bytes(5, 2), bytes(1, 1)]);
    const opened = await openThrough(socks(proxy.port, SIGN_IN), TARGET, MS);
    expect(opened).toMatchObject({ ok: false, refusedTarget: false });
    expect((opened as { why: string }).why).toContain('refused the sign-in');
  });

  test('bytes the proxy sent before we asked anything, after the method or the sign-in, are out of turn', async () => {
    const early = await net.scripted([Buffer.concat([bytes(5, 0), Buffer.from('?')])]);
    const first = await openThrough(socks(early.port), TARGET, MS);
    expect((first as { why: string }).why).toContain('answered out of turn');
    const late = await net.scripted([bytes(5, 2), Buffer.concat([bytes(1, 0), Buffer.from('?')])]);
    const second = await openThrough(socks(late.port, SIGN_IN), TARGET, MS);
    expect(second).toMatchObject({ ok: false, refusedTarget: false });
    expect((second as { why: string }).why).toContain('answered out of turn');
  });

  test('a host name longer than 255 bytes is something the proxy cannot be asked: refused for this target', async () => {
    const proxy = await net.scripted([bytes(5, 0)]);
    const opened = await openThrough(socks(proxy.port), { host: 'h'.repeat(256), port: 443 }, MS);
    expect(opened).toMatchObject({ ok: false, refusedTarget: true });
    expect((opened as { why: string }).why).toContain('cannot be asked for that host');
  });

  test('a failure code on the connect is the proxy answering about this target', async () => {
    const proxy = await net.scripted([bytes(5, 0), sock5Reply(5, 1, Buffer.alloc(6))]);
    const opened = await openThrough(socks(proxy.port), TARGET, MS);
    expect(opened).toMatchObject({ ok: false, refusedTarget: true });
    expect((opened as { why: string }).why).toContain('could not open the connection (code 5)');
  });
});
