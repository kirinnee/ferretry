import { expect, test } from 'bun:test';
import { HttpWireMeter } from '../../../host/public-web/lib/wire-meter.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const response = (headers = '', body = '', status = '200 OK') => `HTTP/1.1 ${status}\r\n${headers}\r\n${body}`;

test('one meter charges headers, transfer framing, trailers and redirect bodies before parsing any byte', () => {
  let total = 0;
  const read = (value: string) =>
    new HttpWireMeter(1024, n => {
      total += n;
      if (total > 120) throw new Error('plain limit');
    }).read(bytes(value));
  read(response('Content-Length: 1\r\n', 'a'));
  const redirect = response('Location: /next\r\n', 'x'.repeat(100), '302 Found');
  expect(() => read(redirect)).toThrow(/plain limit/);
  expect(total).toBe(bytes(response('Content-Length: 1\r\n', 'a') + redirect).length);
});

test('observes fixed length, until-close, empty and chunked bodies across every single-byte boundary', () => {
  for (const text of [
    response('Content-Length: 2\r\n', 'ok'),
    response('', 'ok'),
    response('Content-Length: 0\r\n'),
    response('', '', '204 No Content'),
    response('', '', '304 Not Modified'),
    response('Transfer-Encoding: chunked\r\n', '1;name=value\r\na\r\n1\r\nb\r\n0\r\n\r\n'),
  ]) {
    const meter = new HttpWireMeter(1024, () => undefined);
    for (const byte of bytes(text)) meter.read(new Uint8Array([byte]));
    expect(meter.headerBytes).toBe(text.indexOf('\r\n\r\n') + 4);
  }
});

test.each([
  response('', '', '100 Continue'),
  response('', '', '101 Switching Protocols'),
  'HTTP/2.0 200 OK\r\n\r\n',
  response('Trailer: X-Data\r\n'),
  response('Content-Length: 1\r\nContent-Length: 1\r\n', 'a'),
  response('Transfer-Encoding: chunked\r\nContent-Length: 1\r\n', 'a'),
  response('Transfer-Encoding: gzip\r\n'),
  response('Content-Length: -1\r\n'),
  response('Content-Length: 9007199254740992\r\n'),
  response(' folded: value\r\n'),
  response('no-colon\r\n'),
  response('Transfer-Encoding: chunked\r\n', '1\r\na\r\n0\r\nX-Trailer: value\r\n\r\n'),
  response('Transfer-Encoding: chunked\r\n', `1;${'x'.repeat(130)}\r\na\r\n0\r\n\r\n`),
  response('Transfer-Encoding: chunked\r\n', 'no-hex\r\n'),
  response('Transfer-Encoding: chunked\r\n', '1\r\naXX'),
  response('Content-Length: 0\r\n', 'extra'),
])('refuses ambiguous or unbounded HTTP framing', text => {
  expect(() => new HttpWireMeter(1024, () => undefined).read(bytes(text))).toThrow();
});

test('header parser is bounded before storage even if no terminator arrives', () => {
  expect(() => new HttpWireMeter(20, () => undefined).read(bytes('x'.repeat(21)))).toThrow(/header budget/);
});
