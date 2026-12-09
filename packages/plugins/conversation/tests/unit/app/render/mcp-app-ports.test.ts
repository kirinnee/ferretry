import { afterEach, describe, test } from 'bun:test';
import should from 'should';
import { ensureDom } from '@ferretry/app/testing';

ensureDom();
import { daemonMcpAppPorts, openInNewTab } from '../../../../app/render/mcp-app-ports.ts';

const APP = { bytes: 1, resourceUri: 'ui://c/v', server: 'chart', sha256: 'a'.repeat(64), tool: 'show' };

describe('daemonMcpAppPorts', () => {
  test('should fetch the page and relay a call by route key, naming only the ferret and the hash', async () => {
    const asked: { key: string; init?: unknown }[] = [];
    const ports = daemonMcpAppPorts(
      {
        call: async (key, init) => {
          asked.push({ init, key });
          return key === 'GET' ? { html: '<p>x</p>' } : { result: { content: [] } };
        },
      },
      { call: 'CALL', get: 'GET' },
      'f1',
      { draft: () => undefined, openLink: () => undefined },
    );

    should(await ports.fetchHtml(APP)).equal('<p>x</p>');
    should(await ports.call(APP, { method: 'resources/read', params: { uri: 'ui://c/v' } })).eql({ content: [] });
    should(asked[0]).eql({ init: { params: { ferretId: 'f1', sha256: APP.sha256 } }, key: 'GET' });
    const { headers, ...rest } = (asked[1] as { init: { headers: Record<string, string> } }).init;
    should(rest).eql({
      body: { method: 'resources/read', params: { uri: 'ui://c/v' } },
      params: { ferretId: 'f1', sha256: APP.sha256 },
    });
    should(Object.keys(headers)).eql(['x-fy-request-id']);
  });

  test('should send one fresh x-fy-request-id per call, and none on the read of the page', async () => {
    const seen: { key: string; headers?: Record<string, string> }[] = [];
    const ids = ['id-1', 'id-2'];
    const ports = daemonMcpAppPorts(
      {
        call: async (key, init) => {
          seen.push({ key, ...(init?.headers === undefined ? {} : { headers: { ...init.headers } }) });
          return key === 'GET' ? { html: '<p>x</p>' } : { result: {} };
        },
      },
      { call: 'CALL', get: 'GET' },
      'f1',
      { draft: () => undefined, openLink: () => undefined },
      () => ids.shift() as string,
    );
    await ports.fetchHtml(APP);
    await ports.call(APP, { method: 'tools/call', params: { name: 'plot' } });
    await ports.call(APP, { method: 'tools/call', params: { name: 'plot' } });
    should(seen).eql([
      { key: 'GET' },
      { headers: { 'x-fy-request-id': 'id-1' }, key: 'CALL' },
      { headers: { 'x-fy-request-id': 'id-2' }, key: 'CALL' },
    ]);
  });

  test('should mint a uuid by default', async () => {
    const seen: string[] = [];
    const ports = daemonMcpAppPorts(
      {
        call: async (_key, init) => {
          seen.push(init?.headers?.['x-fy-request-id'] ?? '');
          return { result: {} };
        },
      },
      { call: 'C', get: 'G' },
      'f1',
      { draft: () => undefined, openLink: () => undefined },
    );
    await ports.call(APP, { method: 'tools/call', params: { name: 'plot' } });
    should(seen[0]).match(/^[0-9a-f-]{36}$/u);
  });

  test('should refuse an answer that is not the harness’s own shape', async () => {
    const ports = daemonMcpAppPorts({ call: async () => ({ html: 7 }) }, { call: 'C', get: 'G' }, 'f1', {
      draft: () => undefined,
      openLink: () => undefined,
    });
    let refused = false;
    await ports.fetchHtml(APP).catch(() => {
      refused = true;
    });
    should(refused).be.true();
  });
});

describe('openInNewTab', () => {
  const original = window.open;
  afterEach(() => {
    window.open = original;
  });

  test('should open the address with no opener and no referrer', () => {
    const opened: unknown[][] = [];
    window.open = ((...args: unknown[]) => {
      opened.push(args);
      return null;
    }) as typeof window.open;

    openInNewTab('https://example.com/a');

    should(opened).eql([['https://example.com/a', '_blank', 'noopener,noreferrer']]);
  });
});
