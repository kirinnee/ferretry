/**
 * The host's decisions about whether to run an app at all: turned off, a network ask, bytes that do not match, a load
 * that fails. Each shows the text result and never an iframe.
 */
import { afterEach, describe, test } from 'bun:test';
import { createHash } from 'node:crypto';
import type { ReactElement } from 'react';
import type { ReactTestRenderer } from 'react-test-renderer';
import should from 'should';
import { ensureDom, render as mountTree, run, runAsync } from '@ferretry/app/testing';

ensureDom();
import { McpAppGrants } from '../../../../app/render/mcp-app-bridge.ts';
import { McpAppHost, verifiedHtml } from '../../../../app/render/mcp-app-host.tsx';
import type { McpAppPorts } from '../../../../app/render/mcp-app-ports.ts';
import { type AppRef, networkDomainsWanted } from '../../../../app/render/mcp-app-wire.ts';

const HTML = '<!doctype html><p>chart</p>';
const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const REF: AppRef = {
  bytes: HTML.length,
  resourceUri: 'ui://c/v',
  server: 'chart',
  sha256: sha(HTML),
  tool: 'show',
};

const mounted: ReactTestRenderer[] = [];
afterEach(() => {
  while (mounted.length > 0) {
    try {
      run(() => mounted.pop()?.unmount());
    } catch {
      // Already unmounted.
    }
  }
});

const ports = (served: () => Promise<string>, fetched: { n: number }): McpAppPorts => ({
  call: async () => ({}),
  draft: () => undefined,
  fetchHtml: async () => {
    fetched.n += 1;
    return await served();
  },
  openLink: () => undefined,
});

const host = (props: Partial<React.ComponentProps<typeof McpAppHost>> & { ports: McpAppPorts }): ReactElement => (
  <McpAppHost
    app={REF}
    ferretId="f1"
    grants={new McpAppGrants()}
    resultText="three bars"
    scheme="dark"
    toolInput={{}}
    {...props}
  />
);

const mountHost = async (el: ReactElement): Promise<ReactTestRenderer> => {
  const tree = mountTree(el, {
    createNodeMock: () => ({ addEventListener() {}, removeEventListener() {}, set src(_v: string) {} }),
  });
  mounted.push(tree);
  await runAsync(async () => {
    await new Promise(resolve => setTimeout(resolve, 30));
  });
  return tree;
};

const hasFrame = (tree: ReactTestRenderer): boolean => tree.root.findAllByType('iframe').length > 0;
const noteOf = (tree: ReactTestRenderer): string =>
  String(tree.root.findByProps({ 'data-mcp-app-note': '' }).children.join(''));

describe('networkDomainsWanted', () => {
  test('should list every declared domain once, and nothing when none are declared', () => {
    should(networkDomainsWanted(REF)).eql([]);
    should(networkDomainsWanted({ ...REF, csp: { connectDomains: [], resourceDomains: [] } })).eql([]);
    should(
      networkDomainsWanted({
        ...REF,
        csp: { connectDomains: ['https://a.test', 'https://b.test'], resourceDomains: ['https://a.test'] },
      }),
    ).eql(['https://a.test', 'https://b.test']);
  });
});

describe('verifiedHtml', () => {
  test('should return the page only when it hashes to the reference and fits the cap', async () => {
    should(await verifiedHtml(REF, HTML)).equal(HTML);
    should(await verifiedHtml({ ...REF, sha256: REF.sha256.toUpperCase() }, HTML)).equal(HTML);
    should(await verifiedHtml(REF, `${HTML} `)).be.null();
    const huge = 'x'.repeat(2 * 1024 * 1024 + 1);
    should(await verifiedHtml({ ...REF, sha256: sha(huge) }, huge)).be.null();
  });
});

describe('McpAppHost', () => {
  test('should run a verified app in a frame', async () => {
    const fetched = { n: 0 };
    const tree = await mountHost(host({ ports: ports(async () => HTML, fetched) }));
    should(hasFrame(tree)).be.true();
    should(fetched.n).equal(1);
  });

  test('should write out unsafe characters in the app name on the marker and the frame title', async () => {
    const tree = await mountHost(host({ appName: 'Chart\u202egnp\u00ad', ports: ports(async () => HTML, { n: 0 }) }));
    should(String(tree.root.findByProps({ className: 'fy-mcp-app__marker' }).children.join(''))).equal(
      'Interactive app from Chart\\u202egnp\\u00ad',
    );
    should(tree.root.findByType('iframe').props.title).equal('Interactive app from Chart\\u202egnp\\u00ad');
  });

  test('should not fetch or render an app that declares network domains, and name them', async () => {
    const fetched = { n: 0 };
    const tree = await mountHost(
      host({
        app: { ...REF, csp: { connectDomains: ['https://api.example.com'] } },
        ports: ports(async () => HTML, fetched),
      }),
    );
    should(hasFrame(tree)).be.false();
    should(fetched.n).equal(0);
    should(noteOf(tree)).match(/api\.example\.com/);
    should(noteOf(tree)).match(/not supported yet/);
    should(String(tree.root.findByProps({ 'data-mcp-app-text': '' }).children.join(''))).equal('three bars');
  });

  test('should show text only when apps are turned off, without fetching', async () => {
    const fetched = { n: 0 };
    const tree = await mountHost(host({ enabled: false, ports: ports(async () => HTML, fetched) }));
    should(hasFrame(tree)).be.false();
    should(fetched.n).equal(0);
  });

  test('should refuse bytes that do not hash to the reference', async () => {
    const tree = await mountHost(host({ ports: ports(async () => `${HTML}<script>steal()</script>`, { n: 0 }) }));
    should(hasFrame(tree)).be.false();
    should(noteOf(tree)).match(/did not match/);
  });

  test('should show a sentence when the app cannot be loaded', async () => {
    const tree = await mountHost(
      host({
        ports: ports(
          async () => {
            throw new Error('403');
          },
          { n: 0 },
        ),
      }),
    );
    should(hasFrame(tree)).be.false();
    should(noteOf(tree)).match(/could not be loaded/);
  });

  test('should end only that run’s grants when the ferret stops, and every run of the ferret when no run id is given', async () => {
    const grants = new McpAppGrants();
    const scope = { ferretId: 'f1', serverDigest: 'd'.repeat(64) };
    grants.allow({ ...scope, runId: 'run-1' }, 't');
    grants.allow({ ...scope, runId: 'run-2' }, 't');
    await mountHost(
      host({ enabled: false, ferretActive: false, grants, ports: ports(async () => HTML, { n: 0 }), runId: 'run-1' }),
    );
    should(grants.has({ ...scope, runId: 'run-1' }, 't')).be.false();
    should(grants.has({ ...scope, runId: 'run-2' }, 't')).be.true();
    await mountHost(host({ enabled: false, ferretActive: false, grants, ports: ports(async () => HTML, { n: 0 }) }));
    should(grants.has({ ...scope, runId: 'run-2' }, 't')).be.false();
  });

  test('should show no result text while the call is still running', async () => {
    const tree = await mountHost(host({ enabled: false, ports: ports(async () => HTML, { n: 0 }), resultText: null }));
    should(tree.root.findAllByProps({ 'data-mcp-app-text': '' }).length).equal(0);
  });
});

test('a changed screen keeps the tool answer and offers the daemon review remedy', async () => {
  const error = Object.assign(new Error('This screen changed since you approved it.'), { code: 'mcp_screen_refused' });
  const tree = await mountHost(
    host({
      reviewHref: '/d/fixture/settings/mcp',
      ports: ports(
        async () => {
          throw error;
        },
        { n: 0 },
      ),
    }),
  );
  should(tree.root.findAllByType('iframe')).have.length(0);
  should(tree.root.findByProps({ 'data-mcp-app-note': '' }).children.join('')).equal(
    'This screen changed since you approved it.',
  );
  should(tree.root.findByProps({ 'data-mcp-screen-review-link': '' }).props.href).equal('/d/fixture/settings/mcp');
  should(JSON.stringify(tree.toJSON())).containEql('three bars');
});
