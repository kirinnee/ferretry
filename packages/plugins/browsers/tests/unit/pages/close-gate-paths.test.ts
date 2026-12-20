import { describe, it } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import should from 'should';

/**
 * WHO MAY END A BROWSER, read from the sources. A new path that closes one must ask the close gate (`daemon/pages/close-gate.ts`),
 * and must be added here AND to the path table in `close-gate.test.ts`, where it meets every protection.
 *
 * The worker folder is the other side of the driver: it carries a close out and never decides one.
 */
const DAEMON = join(import.meta.dir, '../../../daemon');
const GATE = 'pages/close-gate.ts';

async function sources(): Promise<ReadonlyMap<string, string>> {
  const files = (await readdir(DAEMON, { recursive: true })).filter(
    file => file.endsWith('.ts') && !file.startsWith('worker/'),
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
async function uses(pattern: RegExp): Promise<string[]> {
  return [...(await sources())]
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
