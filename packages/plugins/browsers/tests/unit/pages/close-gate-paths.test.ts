import { describe, it } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';

/**
 * WHO MAY END A BROWSER, read from the sources. A new path that closes one must ask the close gate (`daemon/pages/close-gate.ts`),
 * and must be added here AND to the path table in `close-gate.test.ts`, where it meets every protection.
 *
 * The worker folder is the other side of the driver: it carries a close out and never decides one. So everything in it that ends a
 * Chrome is listed too, with whose decision it is: a worker's death must never be one.
 */
const DAEMON = join(import.meta.dir, '../../../daemon');
const GATE = 'pages/close-gate.ts';
type Side = 'daemon' | 'worker';

async function sources(side: Side = 'daemon'): Promise<ReadonlyMap<string, string>> {
  const files = (await readdir(DAEMON, { recursive: true })).filter(
    file => file.endsWith('.ts') && file.startsWith('worker/') === (side === 'worker'),
  );
  const read = await Promise.all(
    files.map(async file => {
      const text = await Bun.file(join(DAEMON, file)).text();
      // Comments name these calls too; only code makes them.
      return [file, text.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '')] as const;
    }),
  );
  return new Map(read);
}

/** Every line of code that matches, as `file: line`, in order. */
async function uses(pattern: RegExp, side: Side = 'daemon'): Promise<string[]> {
  return [...(await sources(side))]
    .flatMap(([file, text]) =>
      text
        .split('\n')
        .filter(line => pattern.test(line))
        .map(line => `${file}: ${line.trim()}`),
    )
    .sort();
}

describe('every path that ends a browser goes through the close gate', () => {
  it('only the gate closes a driver, or marks a browser closed', async () => {
    const closes = (await uses(/\b(?:driver|automation|BrowserAutomation)\)?\??\.close\b/u)).map(
      use => use.split(':')[0],
    );
    should(closes).deepEqual([GATE, GATE]);
    should((await uses(/\brun\.closed\s*=[^=]/u)).map(use => use.split(':')[0])).deepEqual([GATE]);
    // The type says it too: what the service holds has no `close` to call, and `closed` is not its to write.
    const state = (await sources()).get('pages/runtime-state.ts') ?? '';
    should(state).match(/readonly driver: Omit<BrowserAutomation, 'close'>;/u);
    should(state).match(/readonly closed: boolean;/u);
  });

  it('knows every caller of the gate', async () => {
    should(await uses(/\bgate\.(?:reclaim|order|discard)\(/u)).deepEqual([
      'pages/service.ts: await this.gate.order(this.starting, sentence);',
      "pages/service.ts: await this.gate.reclaim(run, 'ended', {",
      "pages/service.ts: const outcome = await this.gate.reclaim(run, 'idle', { held: this.askHeld(), still });",
      'pages/service.ts: if (driver !== undefined) await this.gate.discard(driver);',
      "pages/service.ts: if (run !== undefined) await this.gate.reclaim(run, 'empty');",
      "pages/service.ts: if (this.run !== undefined) await this.gate.reclaim(this.run, options.person === true && used ? 'stop' : 'empty');",
      "pages/worker-loss.ts: await this.ports.gate.reclaim(run, 'lost', { held: this.ports.held() });",
    ]);
  });

  it('ends no browser for a worker’s death: the driver reports it, and the gate is asked', async () => {
    // Chrome is signalled in one function per side, and reached from these lines alone.
    should(await uses(/\b(?:reapChrome|reaped|signalChrome)\(/u, 'worker')).deepEqual([
      'worker/host.ts: async function reaped(child: HostChild, ports: HostPorts): Promise<boolean> {',
      'worker/host.ts: if (chrome === undefined || (await reaped(chrome, ports))) await leased.release();',
      "worker/launcher.ts: (await reapChrome(this.ports.clock, chrome, 'SIGKILL', this.modes.shutdownTimeoutMs))",
      'worker/launcher.ts: async function reapChrome(',
      "worker/launcher.ts: function signalChrome(chrome: ChromeChild, signal: 'SIGTERM' | 'SIGKILL'): void {",
      "worker/launcher.ts: signalChrome(chrome, 'SIGKILL');",
      'worker/launcher.ts: signalChrome(chrome, first);',
      "worker/launcher.ts: this.chrome === undefined || (await reapChrome(this.clock, this.chrome, 'SIGTERM', this.shutdownTimeoutMs));",
    ]);
    // The driver tears down for its owner's close and for Chrome's own end, and for nothing else.
    const launcher = (await sources('worker')).get('worker/launcher.ts') ?? '';
    should(launcher.match(/await this\.stop\(\);/gu)).have.length(2);
    should(launcher).match(/chrome === undefined \? worker\.unexpectedExit : chrome\.exited\.then/u);
    should(launcher).match(/async close\(\): Promise<void> \{\s+await this\.stop\(\);/u);
    should(launcher).match(/worker\.unexpectedExit\.then\(\(\) => this\.workerLost\(worker\)\);/u);
    // On a worker machine only the daemon's end and Chrome's own free the profile.
    const host = (await sources('worker')).get('worker/host.ts') ?? '';
    should(host).match(/Promise\.race\(\[workers\.ended, chrome\.exited\]\)/u);
    should(host.match(/this\.settle\(/gu)).have.length(3);
    should(host).match(/if \(this\.ending\) return this\.settle\(code \?\? 1\);/u);
    // The service hears the loss, and takes a browser for gone only when its Chrome is.
    should(await uses(/\bonWorkerLost\?\.\(/u)).deepEqual(['pages/service.ts: driver.onWorkerLost?.(() => {']);
    should(await uses(/\bthis\.loss\.lost\(/u)).have.length(2);
    should(await uses(/\bbrowserDied\(run, /u)).deepEqual([
      'pages/service.ts: browserDied(run, dead => this.toldAll(dead));',
    ]);
    should(await uses(/\bthis\.ended\(run\)/u)).deepEqual([
      'pages/service.ts: void driver.unexpectedExit.then(() => this.ended(run));',
    ]);
  });

  it('knows every place the last page can go, and each asks the gate after it', async () => {
    should(await uses(/\bdriver\.closePage\(/u)).deepEqual([
      'pages/service.ts: const result = await run.driver.closePage(pageId);',
    ]);
    // A failed open (two entries), a page the daemon closed, and one Chrome closed on its own.
    should(await uses(/\breclaimIfEmpty\((?!run: )/u)).deepEqual([
      'pages/service.ts: await this.reclaimIfEmpty(run);',
      'pages/service.ts: await this.reclaimIfEmpty(this.run);',
      'pages/service.ts: await this.reclaimIfEmpty(this.run);',
      'pages/service.ts: if (reconciled) await this.reclaimIfEmpty(run);',
    ]);
  });

  it('knows everyone who may order a whole browser closed: a person, a moved identity, the daemon’s stop', async () => {
    should(await uses(/\.(?:closeAll|closeIdentity)\(/u)).deepEqual([
      'index.ts: await pages.closeAll().catch(() => undefined);',
      'index.ts: close: async (identity, sentence) => await pages.closeIdentity(identity, sentence),',
      'index.ts: closeAgentBrowsers: async identity => await pages.closeIdentity(identity),',
      'index.ts: stop: async identity => await pages.closeIdentity(identity),',
      'pages/identities.ts: await Promise.all([...this.services.values()].map(async service => await service.closeAll()));',
      'pages/identities.ts: await this.services.get(identity)?.closeAll(sentence);',
    ]);
  });

  it('sets the person mark from a proved person alone, never from who a page says opened it', async () => {
    should(await uses(/\bpersonActed = /u)).deepEqual([
      'pages/close-gate.ts: run.personActed = true;',
      'pages/service.ts: if (run !== undefined && !run.closed) run.personActed = true;',
    ]);
    should(await uses(/\bperson: true\b/u)).deepEqual([
      "pages/routes.ts: ...(caller === undefined ? { person: true } : { openedBy: { by: 'agent' as const, sessionId: caller } }),",
      "tools/service.ts: ...(caller.kind === 'person' ? { person: true } : {}),",
    ]);
  });
});
