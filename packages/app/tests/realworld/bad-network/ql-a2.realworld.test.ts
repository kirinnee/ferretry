/**
 * QUICK-LOOK A (throwaway, never merged): the Warden settings of version 4 in a throwaway home, and how many presses it takes.
 * Made-up logins alpha, beta, gamma (Claude Code) and delta (Codex). Reads and prints; nothing is repaired.
 */
import { test } from 'bun:test';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { startWorld } from './world.ts';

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

      const phone = await (async () => {
        const target = await world.pairTarget();
        const { context, page } = await world.phone();
        const seen = async (): Promise<string> =>
          (await page.evaluate(() => (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().slice(0, 300)).catch(() => 'unreadable')) + ' | at ' + page.url().split('#')[0];
        try {
          await page.goto(target.url);
          await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
          say('pair: opened, page says: ' + (await seen()));
          await page.getByRole('button', { name: 'Connect' }).click({ timeout: 20000 });
          const offer = page.locator('[data-first-passkey-offer]');
          await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60000 });
          if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10000 });
          await page.locator('[data-paired-toast]').waitFor({ timeout: 60000 }).catch(async () => say('pair: no toast, page says: ' + (await seen())));
          say('pair: done, page says: ' + (await seen()));
          return { context, page };
        } catch (error) {
          say('PAIR FAILED: ' + String(error).split('\n')[0].replace(/#v1;[^\s]*/g, '#x').slice(0, 200) + ' | page says: ' + (await seen()));
          return undefined;
        }
      })();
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

      const clickConfirm = async (name: string, file: string): Promise<void> => {
        if (phone === undefined) return;
        await phone.page.setViewportSize({ width: 390, height: 844 });
        await phone.page.goto(`${world.siteOrigin}/d/${id}/settings/kernel/files`).catch(() => undefined);
        await sleep(3500);
        const b = phone.page.locator(`[data-config-confirm="${file}"]`);
        say(`in-app press on ${file}: button present=${(await b.count()) > 0}`);
        await b.first().click({ timeout: 8000 }).catch(error => say(`   click failed: ${String(error).slice(0, 120)}`));
        await sleep(4000);
        await phone.page.screenshot({ path: join(OUT, `${name}-390.jpg`), type: 'jpeg', quality: 78 }).catch(() => undefined);
        say(`   page after the press says: ${await text()}`);
        await pendingLine('   daemon after the in-app press');
      };

      await step('1 HELD: everything written by hand (warden.yaml + 4 marks)', async () => {
        put('warden.yaml', WARDEN_V4);
        for (const [lid, harness] of LOGINS) put(`logins/${lid}.yaml`, `harness: ${harness}\nstore: host\nallowAutoMove: true\n`);
        await settle();
        await pendingLine('waiting');
        await shot('a-warden-held', 'settings/warden');
        await shot('a-files-held', 'settings/kernel/files');
        await shot('a-agenda-held', 'agenda');
        await clickConfirm('a-after-click', 'warden.yaml');
      });

      await step('2 clean up the held state (discard each)', async () => {
        for (const p of (await status()).pending) {
          const r = await json('POST', '/v1/config/discard', { path: p.path, etag: p.etag });
          say(`discard ${p.path} -> ${r.status}`);
        }
        // a hand-written file that was never in effect: put the logins back unmarked and remove warden.yaml's file text if it came back
        for (const [lid, harness] of LOGINS) put(`logins/${lid}.yaml`, `harness: ${harness}\nstore: host\n`);
        await settle();
        await pendingLine('after discards');
        await wardenLine('warden');
        await marksLine('marks');
        try {
          say(`warden.yaml on disk: ${JSON.stringify(readFileSync(cfg('warden.yaml'), 'utf8').slice(0, 60))}`);
        } catch {
          say('warden.yaml is not on disk');
        }
      });

      await step('3 THE PERSON SAVES (owner at the machine): the Warden form PATCH with every value', async () => {
        const patch = {
          autoMove: { targets: ['alpha', 'beta', 'gamma'] },
          layers: { llm: true },
          caps: { investigationUsdPerDay: 5 },
          investigation: { effort: 'medium' },
          accounts: [{ agent: 'beta' }, { agent: 'alpha' }, { agent: 'gamma', model: 'claude-sonnet-5-5' }],
          failover: { policy: 'round_robin' },
        };
        const r = await json('PATCH', '/v1/warden/config', patch);
        say(`PATCH /v1/warden/config -> ${r.status}; held=${JSON.stringify(r.body?.held ?? null)}`);
        await settle();
        await pendingLine('waiting after the save');
        await wardenLine('IN EFFECT after one save');
      });

      await step('4 THE PERSON MARKS THE LOGINS (owner at the machine): one reviewed change per login', async () => {
        let calls = 0;
        for (const [lid] of LOGINS) {
          const staged = await json('POST', '/v1/logins/changes', { kind: 'login.auto-move', id: lid, allowed: true });
          calls += 1;
          const cid = staged.body?.id ?? staged.body?.changeId;
          say(`stage ${lid} -> ${staged.status} keys=${typeof staged.body === 'object' ? Object.keys(staged.body ?? {}).join(',') : staged.body}`);
          if (cid !== undefined) {
            const applied = await json('POST', `/v1/logins/changes/${encodeURIComponent(cid)}/apply`, {});
            calls += 1;
            say(`   apply -> ${applied.status} ${JSON.stringify(applied.body).slice(0, 160)}`);
          }
        }
        say(`calls = ${calls}`);
        await settle();
        await pendingLine('waiting after the marks');
        await marksLine('marks IN EFFECT');
        await shot('c-warden-after', 'settings/warden');
      });

      await step('5 TAKE IT BACK', async () => {
        const file = readFileSync(cfg('warden.yaml'), 'utf8');
        say(`warden.yaml now on disk:\n${file}`);
        // T1: hand edit that only flips llm off (everything else as in effect)
        put('warden.yaml', file.replace(/llm: true/, 'llm: false'));
        await settle();
        await pendingLine('T1 hand edit llm:false only');
        await wardenLine('T1 in effect');
        // T2: person's save turning it back on and off again
        const on = await json('PATCH', '/v1/warden/config', { layers: { llm: true } });
        say(`T2 PATCH llm:true -> ${on.status}`);
        const off = await json('PATCH', '/v1/warden/config', { layers: { llm: false } });
        say(`T2 PATCH llm:false -> ${off.status}`);
        await settle();
        await wardenLine('T2 in effect');
        // T3: delete the file by hand
        rmSync(cfg('warden.yaml'));
        await settle();
        await pendingLine('T3 file deleted by hand');
        await wardenLine('T3 in effect');
        // T4: the marks off, by the reviewed change
        for (const [lid] of LOGINS) {
          const staged = await json('POST', '/v1/logins/changes', { kind: 'login.auto-move', id: lid, allowed: false });
          const cid = staged.body?.id ?? staged.body?.changeId;
          if (cid !== undefined) await json('POST', `/v1/logins/changes/${encodeURIComponent(cid)}/apply`, {});
        }
        await settle();
        await marksLine('T4 marks');
        await pendingLine('T4 waiting');
      });

      await step('6 a named login that does not exist (person saves, then the daemon says)', async () => {
        const r = await json('PATCH', '/v1/warden/config', {
          layers: { llm: true },
          autoMove: { targets: ['alpha', 'nope'] },
          accounts: [{ agent: 'nope' }, { agent: 'alpha' }],
        });
        say(`PATCH with nope -> ${r.status} held=${JSON.stringify(r.body?.held ?? null)}`);
        await settle();
        await wardenLine('with nope');
        const fy = new URL('../../../../cli/bin/fy.ts', import.meta.url).pathname;
        const proc = Bun.spawn(['bun', fy, 'config', 'check'], { env: { ...process.env, FY_HOME: home }, stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' });
        const [o, e] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
        await proc.exited;
        say(`fy config check:\n${`${o}${e}`.trim().slice(0, 1500)}`);
      });
    } finally {
      await world.stop();
    }
  },
  600_000,
);
