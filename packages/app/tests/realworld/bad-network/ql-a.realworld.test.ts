/**
 * QUICK-LOOK A (throwaway, never merged): the Warden settings of version 4 in a throwaway home, and how many presses it takes.
 * Made-up logins alpha, beta, gamma (Claude Code) and delta (Codex). Reads and prints; nothing is repaired.
 */
import { test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { startWorld } from './world.ts';
import { pairPhone } from './phone.ts';

const OUT = process.env.QL_OUT ?? '/home/kirin/runs/ql-a';
mkdirSync(OUT, { recursive: true });
const say = (line: string): void => {
  console.log(line);
  appendFileSync(join(OUT, 'log.txt'), `${line}\n`);
};
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));

const WARDEN_V4 = `autoMove:
  targets: [alpha, beta, gamma]
layers:
  llm: true
caps:
  investigationUsdPerDay: 5
investigation:
  effort: medium
accounts:
  - agent: beta
  - agent: alpha
  - agent: gamma
    model: claude-sonnet-5-5
failover:
  policy: round_robin
`;

const LOGINS: readonly [string, string][] = [
  ['alpha', 'claude-code'],
  ['beta', 'claude-code'],
  ['gamma', 'claude-code'],
  ['delta', 'codex'],
];

test(
  'quick look A',
  async () => {
    const world = await startWorld({ seed: 1, board: false });
    const home = world.daemon.home;
    const cfg = (p: string): string => join(home, 'config', p);
    const put = (p: string, text: string): void => {
      mkdirSync(join(cfg(p), '..'), { recursive: true });
      writeFileSync(cfg(p), text);
    };
    const step = async (name: string, fn: () => Promise<void>): Promise<void> => {
      say(`\n=== ${name}`);
      try {
        await fn();
      } catch (error) {
        say(`STEP FAILED: ${String(error instanceof Error ? error.stack : error).slice(0, 600)}`);
      }
    };
    const json = async (method: string, path: string, body?: unknown): Promise<any> => {
      const r = await world.adminCall(method, path, body);
      try {
        return { status: r.status, body: JSON.parse(r.text) };
      } catch {
        return { status: r.status, body: r.text.slice(0, 300) };
      }
    };
    const status = async (): Promise<{ pending: { path: string; etag: string; changes: string[]; keys?: string[] }[]; issues: any[] }> =>
      (await json('GET', '/v1/config/status')).body;
    const pendingLine = async (label: string): Promise<void> => {
      const s = await status();
      say(`${label}: waiting=${s.pending.length} [${s.pending.map(p => p.path).join(', ')}] issues=${s.issues.length}`);
      for (const p of s.pending) for (const c of p.changes) say(`   ${p.path}: ${c}`);
      for (const i of s.issues) say(`   ISSUE ${JSON.stringify(i).slice(0, 240)}`);
    };
    const wardenLine = async (label: string): Promise<void> => {
      const w = (await json('GET', '/v1/warden/config')).body;
      const c = w.config;
      say(
        `${label}: jev=${c.layers.jev} llm=${c.layers.llm} investigation$/day=${c.caps.investigationUsdPerDay} effort=${c.investigation.effort} ` +
          `targets=${JSON.stringify(c.autoMove.targets)} accounts=${JSON.stringify(c.accounts)} policy=${c.failover.policy} stop=${c.mayActAlone.stop}`,
      );
      for (const x of w.warnings ?? []) say(`   WARNING ${x}`);
      if (w.login) say(`   login: ${JSON.stringify(w.login)}`);
    };
    const marksLine = async (label: string): Promise<void> => {
      const r = await json('GET', '/v1/logins');
      const rows: any[] = Array.isArray(r.body) ? r.body : (r.body.logins ?? r.body.credentials ?? []);
      say(`${label}: ${rows.map(x => `${x.id}=${JSON.stringify(x.allowAutoMove)}`).join(' ')} (status ${r.status}, rows ${rows.length})`);
    };
    const settle = (): Promise<void> => sleep(2500);

    try {
      await step('0 seed: logins, profile, runtimes (no marks, no warden.yaml)', async () => {
        put('profiles/plain.yaml', 'contents: []\n');
        for (const [id, harness] of LOGINS) {
          put(`logins/${id}.yaml`, `harness: ${harness}\nstore: host\n`);
          put(`runtimes/${id}.yaml`, `login: ${id}\nprofile: plain\n`);
        }
        await settle();
        await pendingLine('after seeding');
        // anything held about the logins themselves is the owner's own seeding: confirm it at the machine
        for (const p of (await status()).pending) {
          const r = await json('POST', '/v1/config/confirm', { path: p.path, etag: p.etag });
          say(`seed confirm ${p.path} -> ${r.status}`);
        }
        await settle();
        await pendingLine('after seed confirm');
        await marksLine('marks');
        await wardenLine('warden baseline');
      });

      const phone = await pairPhone(world).catch(error => {
        say(`PAIR FAILED ${String(error).slice(0, 200)}`);
        return undefined;
      });
      const id = encodeURIComponent(world.daemonId);
      const text = async (): Promise<string> =>
        phone === undefined
          ? ''
          : await phone.page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 1800));
      const shot = async (name: string, path: string): Promise<void> => {
        if (phone === undefined) return;
        for (const w of [390, 1280]) {
          await phone.page.setViewportSize({ width: w, height: w === 390 ? 844 : 900 });
          await phone.page.goto(`${world.siteOrigin}/d/${id}/${path}`).catch(() => undefined);
          await sleep(3500);
          await phone.page.screenshot({ path: join(OUT, `${name}-${w}.jpg`), type: 'jpeg', quality: 78 }).catch(() => undefined);
          if (w === 390) say(`page ${name} @390 says: ${await text()}`);
          const n = await phone.page.locator('[data-config-confirm]').count().catch(() => -1);
          const names = await phone.page
            .locator('[data-config-confirm]')
            .evaluateAll(els => els.map(e => e.getAttribute('data-config-confirm')))
            .catch(() => []);
          say(`   ${name} @${w}: Confirm buttons on page = ${n} ${JSON.stringify(names)}`);
        }
      };

      await step('1 warden.yaml (rows 1-5 at $5, no Jev, no Stop) written by hand', async () => {
        put('warden.yaml', WARDEN_V4);
        await settle();
        await pendingLine('after writing warden.yaml');
        await wardenLine('IN EFFECT now (must still be the old values)');
        await shot('a-warden-held', 'settings/warden');
        await shot('a-files-held', 'settings/kernel/files');
        await shot('a-agenda-held', 'agenda');
      });

      await step('2 the four login marks written by hand (allowAutoMove: true)', async () => {
        for (const [lid, harness] of LOGINS) put(`logins/${lid}.yaml`, `harness: ${harness}\nstore: host\nallowAutoMove: true\n`);
        await settle();
        await pendingLine('after the marks');
        await marksLine('marks IN EFFECT (must be off)');
        await shot('b-files-all-held', 'settings/kernel/files');
        await shot('b-agenda-all-held', 'agenda');
      });

      await step('3 what the CLI says (the real fy, FY_HOME = this home)', async () => {
        const fy = new URL('../../../../cli/bin/fy.ts', import.meta.url).pathname;
        const run = async (...args: string[]): Promise<string> => {
          const proc = Bun.spawn(['bun', fy, ...args], {
            env: { ...process.env, FY_HOME: home },
            stdout: 'pipe',
            stderr: 'pipe',
            stdin: 'ignore',
          });
          const [o, e] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
          await proc.exited;
          return `${o}${e}`.trim();
        };
        say(`fy config check:\n${(await run('config', 'check')).slice(0, 3000)}`);
        say(`fy config confirm warden.yaml (no terminal):\n${(await run('config', 'confirm', 'warden.yaml')).slice(0, 2500)}`);
      });

      let presses = 0;
      const confirmOne = async (p: string): Promise<void> => {
        const held = (await status()).pending.find(x => x.path === p);
        if (held === undefined) return say(`   ${p}: nothing waits`);
        presses += 1;
        const r = await json('POST', '/v1/config/confirm', { path: p, etag: held.etag });
        say(`   press ${presses}: confirm ${p} -> ${r.status}`);
      };

      await step('4 the press on warden.yaml alone', async () => {
        await confirmOne('warden.yaml');
        await settle();
        await wardenLine('IN EFFECT after press 1');
        await marksLine('marks after press 1');
        await pendingLine('still waiting');
      });

      await step('5 one confirm per login file', async () => {
        for (const [lid] of LOGINS) await confirmOne(`logins/${lid}.yaml`);
        await settle();
        await marksLine('marks after all presses');
        await pendingLine('still waiting');
        say(`PRESSES TOTAL = ${presses} (1 warden.yaml + ${LOGINS.length} logins)`);
        await shot('c-warden-after', 'settings/warden');
      });

      await step('6 a named login that does not exist', async () => {
        put(
          'warden.yaml',
          WARDEN_V4.replace('[alpha, beta, gamma]', '[alpha, nope, gamma]').replace('- agent: alpha', '- agent: nope'),
        );
        await settle();
        await pendingLine('after naming nope');
        await wardenLine('in effect (before any press)');
        await confirmOne('warden.yaml');
        await settle();
        await wardenLine('in effect after confirming the nope file');
        await pendingLine('status');
      });

      await step('7 taking it back', async () => {
        // (a) tighter by hand: llm off, back to defaults of the keys: applies at once for anyone
        put('warden.yaml', WARDEN_V4.replace('llm: true', 'llm: false'));
        await settle();
        await pendingLine('after hand edit llm:false');
        await wardenLine('after hand edit llm:false');
        // (b) delete the file
        rmSync(cfg('warden.yaml'));
        await settle();
        await pendingLine('after deleting warden.yaml');
        await wardenLine('after deleting warden.yaml');
        // (c) marks off by hand
        for (const [lid, harness] of LOGINS) put(`logins/${lid}.yaml`, `harness: ${harness}\nstore: host\n`);
        await settle();
        await pendingLine('after marks removed by hand');
        await marksLine('marks');
        // (d) a held edit discarded
        put('warden.yaml', WARDEN_V4);
        await settle();
        const held = (await status()).pending.find(x => x.path === 'warden.yaml');
        if (held !== undefined) {
          const r = await json('POST', '/v1/config/discard', { path: 'warden.yaml', etag: held.etag });
          say(`discard of the waiting warden.yaml -> ${r.status}`);
        }
        await settle();
        await pendingLine('after discard');
        await wardenLine('after discard');
        say(`file on disk after discard: ${JSON.stringify(readFileSync(cfg('warden.yaml'), 'utf8').slice(0, 80))}`);
      });
    } finally {
      await world.stop();
    }
  },
  600_000,
);
