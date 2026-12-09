/**
 * `daemon/worker/adapters/page-lifecycle.ts` sits in an `adapters/` directory, so the integration ledger judges it. It
 * touches no process, file or network: it is logic over page, dialog and timer ports, which the unit suite drives
 * with stand-ins. This file runs that same suite in the integration tier, so the ledger sees the behaviour proved
 * rather than a second copy of it that could drift.
 */
import { describe, expect, it } from 'bun:test';
import {
  type LoggedRequestPort,
  NetworkLog,
  type WaitablePage,
  waitForCondition,
} from '../../../daemon/worker/adapters/page-lifecycle.ts';
import '../../unit/worker/page-lifecycle.test.ts';

const request = (address: string): LoggedRequestPort => ({
  method: () => 'GET',
  url: () => address,
  resourceType: () => 'fetch',
  sizes: async () => ({ responseBodySize: 1 }),
});

describe('what the network log keeps of a failed request', () => {
  it('should withhold a failure text too long to capture safely, and keep a short one after masking', async () => {
    const log = new NetworkLog(
      () => 0,
      text => text.replaceAll('s3cret', '***'),
    );
    const long = request('https://app.test/long');
    const short = request('https://app.test/short');
    log.started(long);
    log.started(short);

    log.failed(long, `net::ERR_${'X'.repeat(200)} s3cret`);
    log.failed(short, 'net::ERR_s3cret_REFUSED');

    const reported = await Promise.all([log.get('r1'), log.get('r2')]);
    expect(reported[0]).toContain('failure text withheld: exceeds the safe capture limit');
    expect(reported[0]).not.toContain('s3cret');
    expect(reported[1]).toContain('net::ERR_***_REFUSED');
  });
});

describe('waiting on something the daemon would have to mask', () => {
  it('should refuse to wait for a url or text that carries a secret, without ever touching the page', async () => {
    const untouched = new Proxy({} as WaitablePage, {
      get: () => {
        throw new Error('the page must not be touched');
      },
    });
    const mask = (text: string): string => text.replaceAll('s3cret', '***');

    for (const condition of [
      { kind: 'url', url: '/reset?token=s3cret' },
      { kind: 'text', text: 'hello s3cret' },
      { kind: 'textGone', text: 's3cret' },
    ] as const) {
      expect(await waitForCondition(untouched, condition, 100, async () => undefined, mask)).toBe(false);
    }
  });
});
