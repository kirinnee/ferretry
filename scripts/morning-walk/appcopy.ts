/**
 * THE COPY FROM THE APP (Settings › Export & copy › "Copy settings from another machine"), on three real daemons:
 * OLD (made-up setup), NEWA (set up, one made-up login; copy with REPLACE) and NEWB (same; copy ALONGSIDE), one Chrome per new
 * machine at 390 wide, each paired with OLD too. Every value is made up. Claude is a STAND-IN (not used here at all).
 *   bun scripts/morning-walk/appcopy.ts --build normal --out <dir>
 */
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, chmodSync } from 'node:fs';
import { type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const out = arg('--out') ?? join(process.env.HOME ?? '/tmp', 'appcopy-out');
const only = arg('--only')?.split(',');
const wanted = (id: string): boolean => only === undefined || only.includes(id);
const bareOnly = argv.includes('--bare-only');
mkdirSync(out, { recursive: true });
const TXT = join(out, 'screens');
mkdirSync(TXT, { recursive: true });

// made-up values (never real): every one is searched for in the export and in the new homes
const INVENTED_NEW: string[] = [];
const INVENTED = {
  apiKey: 'sk-made-up-OLDKEY-7f3a91c2',
  mcpToken: 'mcp-made-up-TOKEN-5b2e08d4',
  vaultSecret: 'vault-made-up-SECRET-c41d7e90',
  oauthAccess: 'fake-oauth-ACCESS-31a9b7e5',
  oauthRefresh: 'fake-oauth-REFRESH-90c4d2f8',
  codexAccount: 'made-up-account-ZED-6d1f33a7',
  codexApiKey: 'sk-made-up-CODEXKEY-2e8b64a1',
};
const PLAIN_TEXT = 'ORANGE-KETTLE always answer in short sentences';

const bodyText = async (p: Phone): Promise<string> => flat(await p.page.locator('body').innerText().catch(() => ''));
const base = (rig: Rig, m: Machine): string => `${rig.app}/d/${encodeURIComponent(m.daemonId)}`;
const go = async (rig: Rig, m: Machine, p: Phone, path: string, wait = 4000): Promise<void> => {
  await p.page.goto(`${base(rig, m)}${path}`, { waitUntil: 'domcontentloaded' });
  await sleep(wait);
  await p.page.keyboard.press('Escape').catch(() => undefined);
};
const press = async (p: Phone, name: RegExp | string, opts?: { last?: boolean; timeout?: number }): Promise<boolean> => {
  const re = typeof name === 'string' ? new RegExp(name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'iu') : name;
  for (const role of ['button', 'link', 'switch', 'radio', 'tab', 'checkbox', 'menuitem'] as const) {
    const loc = p.page.getByRole(role, { name: re });
    const n = await loc.count().catch(() => 0);
    if (n > 0) {
      const one = opts?.last ? loc.last() : loc.first();
      if (await one.isVisible().catch(() => false)) {
        await one.click({ timeout: opts?.timeout ?? 6000 }).catch(() => undefined);
        return true;
      }
    }
  }
  return false;
};
/** A card of choices (the source cards) is not a radio by role: press by its visible text. */
const pressText = async (p: Phone, text: string): Promise<boolean> => {
  const loc = p.page.getByText(text, { exact: false });
  const n = await loc.count().catch(() => 0);
  for (let i = 0; i < n; i += 1) {
    const one = loc.nth(i);
    if (await one.isVisible().catch(() => false)) {
      await one.click({ timeout: 6000 }).catch(() => undefined);
      return true;
    }
  }
  return false;
};
/** Choose one radio of a group by its words and CHECK it took (a click that lands on nothing must not count). */
const chooseRadio = async (p: Phone, name: RegExp): Promise<string> => {
  const radio = p.page.getByRole('radio', { name });
  if ((await radio.count().catch(() => 0)) === 0) return 'no such radio';
  const one = radio.first();
  for (const how of ['click', 'force', 'label'] as const) {
    if (how === 'click') await one.click({ timeout: 4000 }).catch(() => undefined);
    else if (how === 'force') await one.click({ timeout: 4000, force: true }).catch(() => undefined);
    else await p.page.getByText(name).first().click({ timeout: 4000 }).catch(() => undefined);
    await sleep(600);
    if (await one.isChecked().catch(() => false)) return `selected (by ${how})`;
  }
  return 'NOT selected after 3 tries';
};
const unlockIfAsked = async (p: Phone): Promise<boolean> => {
  const pk = p.page.getByRole('button', { name: /Use passkey|Confirm with passkey|Unlock/u }).first();
  if (await pk.isVisible().catch(() => false)) {
    await pk.click({ timeout: 5000 }).catch(() => undefined);
    await sleep(4000);
    return true;
  }
  return false;
};
const buttonsOf = async (p: Phone): Promise<string[]> =>
  await p.page
    .evaluate(() =>
      [...document.querySelectorAll('button,[role=button],[role=radio],[role=tab],[role=switch],a[href]')]
        .filter(e => {
          const r = (e as HTMLElement).getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        })
        .map(e => {
          const el = e as HTMLElement;
          const t = (el.innerText || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 70);
          const dis = (el as HTMLButtonElement).disabled === true ? ' [disabled]' : '';
          return t === '' ? '' : `${t}${dis}`;
        })
        .filter(Boolean),
    )
    .catch(() => [] as string[]);

let pic = 0;
/** One picture (full page, so a long review is whole) and the page's words in a text file with the same number. */
const snap = async (rig: Rig, p: Phone, label: string): Promise<{ file: string; words: string }> => {
  pic += 1;
  const stem = `${String(pic).padStart(3, '0')}-${label}`;
  const file = join(rig.pictures, `${stem}.jpg`);
  // the app scrolls inside one container, so a full-page picture is only the first screen: take the first screen, then one more
  // per step of the scrolling container (a, b, c ...), top to bottom (at most 9)
  await p.page.evaluate(() => {
    for (const e of document.querySelectorAll('*')) if ((e as HTMLElement).scrollTop > 0) (e as HTMLElement).scrollTop = 0;
  }).catch(() => undefined);
  await p.page.screenshot({ path: file, type: 'jpeg', quality: 70 }).catch(e => rig.log(`snap ${label}: ${String(e).slice(0, 100)}`));
  for (let i = 1; i <= 9; i += 1) {
    const moved = await p.page
      .evaluate(() => {
        let best: HTMLElement | undefined;
        for (const e of document.querySelectorAll('*')) {
          const el = e as HTMLElement;
          const style = getComputedStyle(el);
          if (el.scrollHeight > el.clientHeight + 20 && /auto|scroll/u.test(style.overflowY) && (best === undefined || el.clientHeight > best.clientHeight)) best = el;
        }
        if (best === undefined) return false;
        const before = best.scrollTop;
        best.scrollTop = before + Math.max(200, best.clientHeight - 90);
        return best.scrollTop > before;
      })
      .catch(() => false);
    if (!moved) break;
    await sleep(350);
    await p.page.screenshot({ path: file.replace(/\.jpg$/u, `-${'abcdefghi'[i - 1]}.jpg`), type: 'jpeg', quality: 70 }).catch(() => undefined);
  }
  await p.page.evaluate(() => {
    for (const e of document.querySelectorAll('*')) if ((e as HTMLElement).scrollTop > 0) (e as HTMLElement).scrollTop = 0;
  }).catch(() => undefined);
  const words = await p.page.locator('body').innerText().catch(() => '');
  writeFileSync(join(TXT, `${stem}.txt`), `URL ${p.page.url().replace(/code=[^&#]*/u, 'code=…')}\n\n${words}\n\nCONTROLS:\n${(await buttonsOf(p)).join('\n')}\n`);
  rig.log(`SNAP ${stem} controls: ${(await buttonsOf(p)).slice(0, 40).join(' | ')}`);
  return { file, words: flat(words) };
};

const sha = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 10);
/** Every file under a home's config/ (relative path → short hash of the bytes). */
const treeOf = (m: Machine, sub = 'config'): Map<string, string> => {
  const result = new Map<string, string>();
  const walk = (dir: string, rel: string): void => {
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const full = join(dir, name);
      const r = rel === '' ? name : `${rel}/${name}`;
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, r);
      else result.set(r, sha(readFileSync(full, 'utf8')));
    }
  };
  walk(join(m.home, sub), '');
  return result;
};
const interesting = (path: string): boolean => !/(^|\/)\.schema\/|\.lock$|\.fy-|^history\/|^\.|\.bak$/u.test(path);
const contentOf = (m: Machine, rel: string, sub = 'config'): string => {
  try {
    return readFileSync(join(m.home, sub, rel), 'utf8');
  } catch {
    return '';
  }
};

const put = async (rig: Rig, m: Machine, path: string, text: string): Promise<string> => {
  const read = await rig.api(m, 'GET', `/v1/config/file?path=${encodeURIComponent(path)}`);
  let etag = 'absent';
  try {
    etag = (JSON.parse(read.text) as { etag?: string }).etag ?? 'absent';
  } catch {
    /* none */
  }
  const wrote = await rig.api(m, 'PUT', '/v1/config/file', { path, text, etag });
  return `${path}: ${wrote.status} ${flat(wrote.text).slice(0, 160)}`;
};
const confirmAll = async (rig: Rig, m: Machine): Promise<string[]> => {
  const lines: string[] = [];
  for (let round = 0; round < 3; round += 1) {
    const status = await rig.api(m, 'GET', '/v1/config/status');
    let pending: { path: string; etag: string }[] = [];
    try {
      pending = (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
    } catch {
      /* none */
    }
    if (pending.length === 0) break;
    for (const held of pending) {
      const c = await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
      lines.push(`confirm ${held.path}: ${c.status}`);
    }
    await sleep(1500);
  }
  return lines;
};
const heldOf = async (rig: Rig, m: Machine): Promise<string[]> => {
  const status = await rig.api(m, 'GET', '/v1/config/status');
  try {
    return ((JSON.parse(status.text) as { pending?: { path: string }[] }).pending ?? []).map(p => p.path);
  } catch {
    return [`unreadable: ${status.status}`];
  }
};

await runWalk({ out, machines: ['Oldbox', 'Newbox', 'Newbox2', 'Newbox3', 'Newbox4'], build: 'normal' }, async rig => {
  const old = await rig.startMachine('Oldbox');
  rig.log('NOTE no Claude model is used here: nothing starts a ferret');

  // ── A0: make OLD look like a real setup (everything made up) ──
  await rig.step('A0', 'OLD home: seed 2 Claude logins, 1 Codex login, skills, MCP, hook, settings, instructions, sets, profiles, runtimes, secret, warden/limits/voice/lessons', async api => {
    const user = join(old.parent, 'user-home');
    const cl = join(user, '.claude');
    mkdirSync(join(cl, 'skills/tidy-notes/scripts'), { recursive: true });
    mkdirSync(join(cl, 'skills/plain-skill'), { recursive: true });
    mkdirSync(join(cl, 'hooks'), { recursive: true });
    writeFileSync(join(cl, 'skills/tidy-notes/SKILL.md'), '---\nname: tidy-notes\ndescription: Tidies notes\n---\nRun scripts/tidy.sh then summarise. ORANGE-SKILL-TEXT\n');
    writeFileSync(join(cl, 'skills/tidy-notes/scripts/tidy.sh'), '#!/bin/sh\necho tidy-made-up\n', { mode: 0o755 });
    writeFileSync(join(cl, 'skills/plain-skill/SKILL.md'), '---\nname: plain-skill\ndescription: A plain one\n---\nPlain text. PLAIN-SKILL-TEXT\n');
    writeFileSync(join(cl, 'CLAUDE.md'), `${PLAIN_TEXT}\n`);
    writeFileSync(join(cl, 'hooks/stop.sh'), '#!/bin/sh\necho stop-hook-made-up\n', { mode: 0o755 });
    writeFileSync(
      join(cl, 'settings.json'),
      JSON.stringify({
        outputStyle: 'Explanatory',
        hooks: { Stop: [{ hooks: [{ type: 'command', command: join(cl, 'hooks/stop.sh') }] }] },
      }),
    );
    writeFileSync(
      join(user, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          charts: { type: 'http', url: 'https://mcp.example.test/charts', headers: { Authorization: 'Bearer ${secret:OLD_MCP_TOKEN}' } },
        },
      }),
    );
    // the signed-in login: an invented credential file
    writeFileSync(
      join(cl, '.credentials.json'),
      JSON.stringify({ claudeAiOauth: { accessToken: INVENTED.oauthAccess, refreshToken: INVENTED.oauthRefresh, expiresAt: Date.now() + 3_600_000, scopes: ['user:inference'] } }),
      { mode: 0o600 },
    );
    // Codex: a stand-in `codex` first on the PATH (the rig's shim folder) and an invented sign-in
    const shim = join(rig.work, 'shim');
    writeFileSync(join(shim, 'codex'), '#!/bin/sh\n[ "$1" = --version ] && { echo "codex-cli 0.170.0"; exit 0; }\necho "home=$CODEX_HOME"\n', { mode: 0o755 });
    mkdirSync(join(user, '.codex'), { recursive: true });
    writeFileSync(join(user, '.codex/auth.json'), JSON.stringify({ tokens: { account_id: INVENTED.codexAccount } }), { mode: 0o600 });
    writeFileSync(join(user, '.codex/AGENTS.md'), 'CODEX-INSTRUCTIONS-MADE-UP be careful\n');
    writeFileSync(join(user, '.codex/config.toml'), 'model_reasoning_effort = "high"\n');
    for (const [k, v] of Object.entries({ OLD_API_KEY: INVENTED.apiKey, OLD_MCP_TOKEN: INVENTED.mcpToken, OLD_VAULT_SECRET: INVENTED.vaultSecret, OLD_CODEX_KEY: INVENTED.codexApiKey })) {
      const r = await rig.api(old, 'POST', '/v1/secrets', { name: k, value: v });
      api.seen(`secret ${k} stored: ${r.status}`);
    }
    // import the host's own setup (claude-code + codex): logins, runtimes, instructions, skills, mcp, settings, hooks
    const apply = async (change: unknown, label: string): Promise<void> => {
      const staged = await rig.api(old, 'POST', '/v1/runtimes/proposals', { change });
      let id = '';
      try {
        id = (JSON.parse(staged.text) as { id: string }).id;
      } catch {
        /* none */
      }
      if (id === '') return api.notSeen(`${label}: staging answered ${staged.status} ${flat(staged.text).slice(0, 300)}`);
      const done = await rig.api(old, 'POST', `/v1/runtimes/proposals/${id}/apply`, {});
      api.seen(`${label}: ${done.status} ${flat(done.text).slice(0, 300)}`);
    };
    await apply({ kind: 'setup.import', include: ['claude-code', 'codex'] }, 'setup.import claude-code+codex');
    // a second Claude login that is an API key kept as ${secret:NAME} (the rig already holds one named walk)
    const add = await rig.api(old, 'POST', '/v1/logins/changes', { kind: 'login.add', id: 'claude-keyed', harness: 'claude-code', store: 'environment', env: { ANTHROPIC_AUTH_TOKEN: '${secret:OLD_API_KEY}', ANTHROPIC_API_KEY: '' } });
    try {
      const id = (JSON.parse(add.text) as { id: string }).id;
      const done = await rig.api(old, 'POST', `/v1/logins/changes/${id}/apply`, {});
      api.seen(`login claude-keyed: ${add.status}/${done.status}`);
    } catch {
      api.notSeen(`login claude-keyed: ${add.status} ${flat(add.text).slice(0, 200)}`);
    }
    // a Codex login (API key kept as ${secret:NAME}) and a runtime on Ferretry's own Codex profile
    const addCodex = await rig.api(old, 'POST', '/v1/logins/changes', { kind: 'login.add', id: 'codex-keyed', harness: 'codex', store: 'environment', env: { OPENAI_API_KEY: '${secret:OLD_CODEX_KEY}' } });
    try {
      const id = (JSON.parse(addCodex.text) as { id: string }).id;
      const done = await rig.api(old, 'POST', `/v1/logins/changes/${id}/apply`, {});
      api.seen(`login codex-keyed: ${addCodex.status}/${done.status} ${flat(done.text).slice(0, 160)}`);
    } catch {
      api.notSeen(`login codex-keyed: ${addCodex.status} ${flat(addCodex.text).slice(0, 300)}`);
    }
    // one hook with a script (Claude Code)
    api.seen(await put(rig, old, 'claude-code/hooks/stop-hook.yaml', `hooks:\n  Stop:\n    - hooks:\n        - type: command\n          command: ${join(cl, 'hooks/stop.sh')}\n`));
    // model sets, profiles, runtimes by file
    for (const [p, t] of Object.entries({
      'model-sets/fast.yaml': 'models:\n  - claude-haiku-5-5\ndefault: claude-haiku-5-5\n',
      'model-sets/heavy.yaml': 'models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5\n',
      'profiles/quick.yaml': 'contents:\n  - modelSets/fast\n',
      'profiles/deep.yaml': 'contents:\n  - modelSets/heavy\n',
    }))
      api.seen(await put(rig, old, p, t));
    await sleep(2000);
    const logins = (await rig.fy(old, ['logins'])).out;
    api.seen(`fy logins on OLD: ${flat(logins).slice(0, 500)}`);
    const rt = (await rig.fy(old, ['runtimes'])).out;
    api.seen(`fy runtimes on OLD: ${flat(rt).slice(0, 500)}`);
    // two runtimes of its own: one for each of the two profiles, on the keyed login (and the signed-in one if it exists)
    const loginIds = [...flat(logins).matchAll(/\b(claude-[a-z0-9-]+|codex-[a-z0-9-]+|walk)\b/gu)].map(x => x[1] ?? '');
    api.seen(`login ids seen: ${[...new Set(loginIds)].join(', ')}`);
    api.seen(await put(rig, old, 'runtimes/old-quick.yaml', 'login: claude-keyed\nprofile: quick\n'));
    api.seen(await put(rig, old, 'runtimes/old-deep.yaml', 'login: walk\nprofile: deep\n'));
    api.seen(await put(rig, old, 'runtimes/old-codex.yaml', 'login: codex-keyed\nprofile: ferretry-codex\n'));
    // machine-wide files
    api.seen(await put(rig, old, 'warden.yaml', 'enabled: true\nlayers: { jev: true, llm: false }\nguard: { threshold: 0.7 }\nmayActAlone: { stop: false }\nblessMinutes: 15\n'));
    api.seen(await put(rig, old, 'voice.yaml', 'defaultEngine: browser\n'));
    const lessons = await rig.api(old, 'GET', '/v1/config/file?path=lessons.yaml');
    api.seen(`lessons.yaml as read: ${flat(lessons.text).slice(0, 300)}`);
    api.seen(await put(rig, old, 'lessons.yaml', 'passiveDefault: false\n'));
    const lim = await rig.fy(old, ['machine', 'set', 'agent-control', 'terminals', 'off']);
    api.seen(`agent-control terminals off: ${lim.code} ${flat(lim.out + lim.err).slice(0, 200)}`);
    const ar = await rig.fy(old, ['machine', 'set', 'auto-resume', 'on', '--yes']);
    api.seen(`auto-resume on: ${ar.code} ${flat(ar.out + ar.err).slice(0, 200)}`);
    const def = await rig.fy(old, ['machine', 'set', 'default-runtime', 'old-deep', '--yes']);
    api.seen(`default-runtime old-deep: ${def.code} ${flat(def.out + def.err).slice(0, 200)}`);
    api.seen(`host.yaml now: ${flat(contentOf(old, 'host.yaml'))}`);
    await sleep(1500);
    api.seen(`held on OLD: ${(await heldOf(rig, old)).join(', ') || 'none'}`);
    for (const line of await confirmAll(rig, old)) api.seen(line);
    api.seen(`held on OLD after confirm: ${(await heldOf(rig, old)).join(', ') || 'none'}`);
    const tree = [...treeOf(old)].filter(([p]) => interesting(p)).map(([p]) => p).sort();
    api.seen(`OLD config files (${tree.length}): ${tree.join(' ')}`);
    const state = [...treeOf(old, 'state')].map(([p]) => p).filter(p => /skills|hooks|installed/u.test(p)).sort();
    api.seen(`OLD state files (skills, hooks): ${state.join(' ')}`);
    writeFileSync(join(out, 'old-config-tree.txt'), tree.map(p => `${p} ${treeOf(old).get(p)}`).join('\n'));
  });

  // ── A1: the export holds no invented value ──
  await rig.step('A1', 'OLD export (the data the app reads) holds none of the invented values', async api => {
    const exported = await rig.api(old, 'GET', '/v1/runtimes/export');
    writeFileSync(join(out, 'old-export.json'), exported.text);
    api.seen(`export: status ${exported.status}, ${exported.text.length} bytes`);
    for (const [k, v] of Object.entries(INVENTED)) api.check(!exported.text.includes(v), `export holds NO ${k} (searched ${v.length} chars)`);
    api.check(exported.text.includes('ORANGE-KETTLE'), 'positive control: the export DOES hold the instructions text ORANGE-KETTLE');
    const keys = (() => {
      try {
        return Object.keys(JSON.parse(exported.text) as object);
      } catch {
        return [];
      }
    })();
    api.seen(`export top-level keys: ${keys.join(', ')}`);
    try {
      const b = JSON.parse(exported.text) as { notCopied?: { path: string; reason: string }[] };
      for (const n of b.notCopied ?? []) api.seen(`export says NOT copied: ${n.path}: ${n.reason}`);
    } catch {
      /* none */
    }
  });

  // ── the two new machines ──
  const runCopy = async (newbox: Machine, mode: 'Replace' | 'Add alongside' | 'Update', tag: string, api: StepApi, chooseDefault: boolean, existing?: Phone, reverse = false): Promise<Phone> => {
    const before = treeOf(newbox);
    writeFileSync(join(out, `${tag}-before.txt`), [...before].map(([p, h]) => `${p} ${h}`).sort().join('\n'));
    const ph = existing ?? (reverse ? await rig.openApp(old, 'phone') : await rig.openApp(newbox, 'phone'));
    if (existing === undefined) await rig.pairInto(ph, reverse ? newbox : old);
    api.seen(`[${tag}] phone paired with ${newbox.name} and ${old.name}`);
    await go(rig, newbox, ph, '/settings');
    await snap(rig, ph, `${tag}-settings-index`);
    const hrefs = await ph.page
      .evaluate(() => [...document.querySelectorAll('a')].map(a => `${(a.textContent ?? '').replace(/\s+/g, ' ').trim()} -> ${a.getAttribute('href')}`))
      .catch(() => [] as string[]);
    api.seen(`[${tag}] settings links: ${hrefs.filter(h => /runtimes|copy|export|secret/iu.test(h)).join(' ; ').slice(0, 900)}`);
    // the Export & copy tab
    await go(rig, newbox, ph, '/settings/runtimes/transfer');
    let words = await bodyText(ph);
    if (!/Copy settings from another machine/iu.test(words)) {
      api.seen(`[${tag}] /settings/runtimes/transfer did not show the copy page; words: ${words.slice(0, 200)}`);
      await go(rig, newbox, ph, '/settings/runtimes');
      await press(ph, /Export & copy/u);
      await sleep(2500);
      words = await bodyText(ph);
    }
    await snap(rig, ph, `${tag}-export-and-copy`);
    api.check(/Copy settings from another machine/iu.test(words), `[${tag}] the Export & copy tab shows "Copy settings from another machine"`);
    // pick the source and review
    const picked = await pressText(ph, old.name);
    api.seen(`[${tag}] pressed source card ${old.name}: ${picked}`);
    await snap(rig, ph, `${tag}-source-picked`);
    await press(ph, /Review the copy/u);
    await sleep(6000);
    await unlockIfAsked(ph);
    const review = await snap(rig, ph, `${tag}-review`);
    api.seen(`[${tag}] REVIEW words: ${review.words.slice(0, 3500)}`);
    // choose the mode
    const m1 = mode === 'Update' ? 'left as the screen offers it' : await chooseRadio(ph, mode === 'Replace' ? /Start over|^Replace/iu : /^Add alongside/iu);
    api.seen(`[${tag}] mode ${mode}: ${m1}`);
    await sleep(800);
    if (chooseDefault) {
      const d = await chooseRadio(ph, /old-deep/u);
      api.seen(`[${tag}] default runtime 'old-deep': ${d}`);
      await snap(rig, ph, `${tag}-default-runtime`);
    }
    await snap(rig, ph, `${tag}-review-mode-${mode.replace(/\W/gu, '')}`);
    // preview
    await press(ph, /Preview the copy/u);
    await sleep(5000);
    await unlockIfAsked(ph);
    const preview = await snap(rig, ph, `${tag}-preview`);
    api.seen(`[${tag}] PREVIEW words: ${preview.words.slice(0, 3500)}`);
    // the confirm button reads "Copy from <source>"
    const confirmed = await press(ph, new RegExp(`Copy from ${old.name}`, 'iu'), { last: true });
    api.seen(`[${tag}] pressed 'Copy from ${old.name}': ${confirmed}`);
    await sleep(6000);
    if (await unlockIfAsked(ph)) api.seen(`[${tag}] a passkey unlock was asked at the confirm`);
    const after = await snap(rig, ph, `${tag}-after-confirm`);
    api.seen(`[${tag}] AFTER-CONFIRM words: ${after.words.slice(0, 2500)}`);
    // second step (settings) when offered
    if (/Write the settings/u.test(after.words) || (await buttonsOf(ph)).some(b => /Write the settings/u.test(b))) {
      const w = await press(ph, /Write the settings/u);
      api.seen(`[${tag}] second step 'Write the settings' pressed: ${w}`);
      await sleep(6000);
      await unlockIfAsked(ph);
      const done2 = await snap(rig, ph, `${tag}-settings-step-done`);
      api.seen(`[${tag}] SETTINGS-STEP words: ${done2.words.slice(0, 2500)}`);
    }
    await sleep(2500);
    const done = await snap(rig, ph, `${tag}-done`);
    api.seen(`[${tag}] DONE words: ${done.words.slice(0, 3000)}`);
    return ph;
  };

  const NEWCRED = 'fake-NEW-ACCESS-b7740e1d';
  const ownSignIn = async (m: Machine, tag: string): Promise<string> => {
    const u = join(m.parent, 'user-home/.claude');
    mkdirSync(u, { recursive: true });
    writeFileSync(join(u, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: NEWCRED + tag, refreshToken: NEWCRED + 'R' + tag, expiresAt: Date.now() + 3_600_000, scopes: ['user:inference'] } }), { mode: 0o600 });
    const staged = await rig.api(m, 'POST', '/v1/runtimes/proposals', { change: { kind: 'setup.import', include: ['claude-code'] } });
    try {
      const id = (JSON.parse(staged.text) as { id: string }).id;
      const done = await rig.api(m, 'POST', `/v1/runtimes/proposals/${id}/apply`, {});
      return `${m.name} own sign-in import: ${done.status} ${flat(done.text).slice(0, 200)}`;
    } catch {
      return `${m.name} own sign-in import: staging ${staged.status} ${flat(staged.text).slice(0, 200)}`;
    }
  };
  let phoneA: Phone | undefined;
  let phoneB: Phone | undefined;
  const newA = bareOnly ? (undefined as never as Machine) : await rig.startMachine('Newbox');
  const newB = bareOnly ? (undefined as never as Machine) : await rig.startMachine('Newbox2');
  const newC = bareOnly ? (undefined as never as Machine) : await rig.startMachine('Newbox3');
  if (!bareOnly) await rig.step('A1b', 'NEW A and NEW B: each signed in to its own Claude (as fy setup leaves it)', async api => {
    api.seen(await ownSignIn(newA, 'A'));
    api.seen(await ownSignIn(newB, 'B'));
    api.seen(await ownSignIn(newC, 'C'));
    for (const m of [newA, newB, newC]) api.seen(`${m.name} runtimes: ${flat((await rig.fy(m, ['runtimes'])).out).slice(0, 500)}`);
    INVENTED_NEW.push(NEWCRED + 'A', NEWCRED + 'B');
  });

  if (wanted('A2'))
    await rig.step('A2', 'NEW A: copy from OLD in the app with REPLACE (also the default runtime choice)', async api => {
      const before = { rt: flat((await rig.fy(newA, ['runtimes'])).out), lg: flat((await rig.fy(newA, ['logins'])).out) };
      api.seen(`NEW A before: runtimes ${before.rt.slice(0, 300)} | logins ${before.lg.slice(0, 300)}`);
      phoneA = await runCopy(newA, 'Replace', 'repl', api, true);
      const after = { rt: flat((await rig.fy(newA, ['runtimes'])).out), lg: flat((await rig.fy(newA, ['logins'])).out) };
      api.seen(`NEW A after: runtimes ${after.rt.slice(0, 500)} | logins ${after.lg.slice(0, 500)}`);
      api.seen(`NEW A held after copy: ${(await heldOf(rig, newA)).join(', ') || 'none'}`);
    });

  if (wanted('A3'))
    await rig.step('A3', 'NEW B: copy from OLD in the app with what the screen offers first (Update), nothing chosen', async api => {
      const before = { rt: flat((await rig.fy(newB, ['runtimes'])).out), lg: flat((await rig.fy(newB, ['logins'])).out) };
      api.seen(`NEW B before: runtimes ${before.rt.slice(0, 300)} | logins ${before.lg.slice(0, 300)}`);
      phoneB = await runCopy(newB, 'Update', 'dflt', api, false);
      const after = { rt: flat((await rig.fy(newB, ['runtimes'])).out), lg: flat((await rig.fy(newB, ['logins'])).out) };
      api.seen(`NEW B after: runtimes ${after.rt.slice(0, 600)} | logins ${after.lg.slice(0, 600)}`);
      api.seen(`NEW B held after copy: ${(await heldOf(rig, newB)).join(', ') || 'none'}`);
    });

  if (wanted('A3c'))
    await rig.step('A3c', 'NEW C: copy from OLD in the app ALONGSIDE (names that clash get -2?)', async api => {
      const before = flat((await rig.fy(newC, ['runtimes'])).out);
      api.seen(`NEW C before: runtimes ${before.slice(0, 300)}`);
      await runCopy(newC, 'Add alongside', 'alng', api, false);
      api.seen(`NEW C after: runtimes ${flat((await rig.fy(newC, ['runtimes'])).out).slice(0, 900)}`);
      api.seen(`NEW C held after copy: ${(await heldOf(rig, newC)).join(', ') || 'none'}`);
    });

  // ── the file-by-file table ──
  if (wanted('A4'))
    await rig.step('A4', 'file by file: OLD against NEW A (replace) and NEW B (alongside)', async api => {
      const o = treeOf(old);
      const rows: string[] = [];
      for (const [label, m, tag] of [['REPLACE', newA, 'repl'], ['UPDATE-DEFAULT', newB, 'dflt'], ['ALONGSIDE', newC, 'alng']] as const) {
        const n = treeOf(m);
        const before = new Map<string, string>();
        try {
          for (const line of readFileSync(join(out, `${tag}-before.txt`), 'utf8').split('\n')) {
            const [p, h] = line.split(' ');
            if (p !== undefined && h !== undefined) before.set(p, h);
          }
        } catch {
          /* none */
        }
        for (const [p, h] of [...o].filter(([x]) => interesting(x)).sort(([a], [b]) => a.localeCompare(b))) {
          const there = n.get(p);
          const was = before.get(p);
          const word = there === undefined ? 'NOT THERE' : there === h ? 'same bytes' : was === there ? 'kept its own (unchanged)' : 'there, different';
          rows.push(`${label}\t${p}\t${word}`);
        }
        const added = [...n].filter(([p]) => interesting(p) && !o.has(p) && !before.has(p)).map(([p]) => p).sort();
        rows.push(`${label}\t(files only on NEW, new from the copy)\t${added.join(' ')}`);
        const changedOwn = [...before].filter(([p, h]) => n.get(p) !== h && interesting(p)).map(([p, h]) => `${p}${n.has(p) ? '' : ' (gone)'}`).sort();
        rows.push(`${label}\t(NEW's own files that changed or went)\t${changedOwn.join(' ')}`);
      }
      writeFileSync(join(out, 'file-table.tsv'), rows.join('\n'));
      api.seen(`new-machine own sign-in credential strings must not be on OLD: ${INVENTED_NEW.every(v => ![...treeOf(old)].some(([p]) => contentOf(old, p).includes(v)))}`);
      for (const r of rows) api.seen(r.replace(/\t/gu, ' | '));
      // invented values must not be on NEW
      for (const [label, m] of [['A', newA], ['B', newB], ['C', newC]] as const) {
        const all = [...treeOf(m)].map(([p]) => p);
        let hits = 0;
        for (const p of all) {
          const text = contentOf(m, p);
          for (const v of Object.values(INVENTED)) if (text.includes(v)) hits += 1;
        }
        api.check(hits === 0, `NEW ${label}: no invented value in any file of config/ (${all.length} files read)`);
      }
      // what the settings docs did
      for (const f of ['warden.yaml', 'voice.yaml', 'lessons.yaml', 'limits.yaml', 'host.yaml', 'runtimes.yaml']) {
        api.seen(`${f}: OLD ${flat(contentOf(old, f)).slice(0, 160) || '(none)'} | NEW A ${flat(contentOf(newA, f)).slice(0, 160) || '(none)'} | NEW B ${flat(contentOf(newB, f)).slice(0, 160) || '(none)'}`);
      }
      api.seen(`state skills/hooks NEW A: ${[...treeOf(newA, 'state')].map(([p]) => p).filter(p => /skills|hooks|installed/u.test(p)).sort().join(' ')}`);
      api.seen(`state skills/hooks NEW B: ${[...treeOf(newB, 'state')].map(([p]) => p).filter(p => /skills|hooks|installed/u.test(p)).sort().join(' ')}`);
      const mA = (await rig.fy(newA, ['machine'])).out;
      api.seen(`fy machine NEW A: ${flat(mA).slice(0, 800)}`);
      const mO = (await rig.fy(old, ['machine'])).out;
      api.seen(`fy machine OLD: ${flat(mO).slice(0, 800)}`);
    });

  // ── the same copy a second time on NEW B (update) ──
  if (wanted('A5') && phoneB !== undefined)
    await rig.step('A5', 'NEW B: the same copy a second time in the app', async api => {
      const ph = phoneB as Phone;
      const before = treeOf(newB);
      await go(rig, newB, ph, '/settings/runtimes/transfer');
      await pressText(ph, old.name);
      await press(ph, /Review the copy/u);
      await sleep(6000);
      const second = await snap(rig, ph, 'alng2-review');
      api.seen(`[alng2] REVIEW words: ${second.words.slice(0, 3000)}`);
      const mid = treeOf(newB);
      api.check([...mid].every(([p, h]) => before.get(p) === h) && mid.size === before.size, `a second REVIEW (nothing pressed) changes nothing on NEW B (${before.size} files before, ${mid.size} after)`);
      // the picker: use NEW's own claude-you (and walk) for what OLD's claude-you and walk stand for, then copy
      const pickLine: string[] = [];
      for (const [id, want] of [['claude-you', 'claude-you'], ['walk', 'walk']] as const) {
        const sel = ph.page.getByLabel(`Use for ${id}`).first();
        if ((await sel.count().catch(() => 0)) === 0) { pickLine.push(`${id}: no picker`); continue; }
        const opts = await sel.evaluate((e: HTMLSelectElement) => [...(e.options ?? [])].map(o => o.value + '=' + o.text)).catch(() => [] as string[]);
        pickLine.push(`${id}: options ${opts.join(' ; ')}`);
        await sel.selectOption(want).catch(async () => { await sel.click({ timeout: 3000 }).catch(() => undefined); await pressText(ph, `the login ${want}`); });
      }
      api.seen(`[dflt2] login pickers: ${pickLine.join(' | ')}`);
      await snap(rig, ph, 'dflt2-picked');
      await press(ph, /Preview the copy/u);
      await sleep(5000);
      const pv = await snap(rig, ph, 'dflt2-preview');
      api.seen(`[dflt2] PREVIEW words: ${pv.words.slice(-1600)}`);
      await press(ph, new RegExp(`Copy from ${old.name}`, 'iu'), { last: true });
      await sleep(6000);
      await unlockIfAsked(ph);
      await sleep(2000);
      const dn = await snap(rig, ph, 'dflt2-done');
      api.seen(`[dflt2] DONE words: ${dn.words.slice(-1800)}`);
      api.seen(`[dflt2] NEW B runtimes after the picks: ${flat((await rig.fy(newB, ['runtimes'])).out).slice(0, 1200)}`);
      const after = treeOf(newB);
      api.seen(`NEW B files: ${before.size} before the second review, ${after.size} after the copy with the picks`);
      api.seen(`NEW B files that changed or came since the second review: ${[...after].filter(([p, h]) => before.get(p) !== h).map(([p]) => p).join(' ') || 'none'}`);
    });

  // ── dorathy's order: a NEVER-set-up machine; Setup with "Bring your setup over?" = Later; then Copy; then count the logins ──
  if (wanted('B1')) {
    const newD = await rig.startMachine('Newbox4', { bare: true });
    let bareFlow: Phone | undefined;
    const loginFiles = (m: Machine): string[] => [...treeOf(m)].map(([p]) => p).filter(p => /^logins\/[^/]+\.yaml$/u.test(p)).sort();
    await rig.step('B1', 'BARE NEW: first run Setup, "Bring your setup over?" = Later, nothing imported, nothing signed in', async api => {
      api.seen(`bare machine: logins ${loginFiles(newD).join(' ') || 'none'}; runtimes: ${flat((await rig.fy(newD, ['runtimes'])).out).slice(0, 200) || 'none'}; fy machine: ${flat((await rig.fy(newD, ['machine'])).out).slice(0, 220)}`);
      const ph = await rig.openApp(old, 'phone');
      bareFlow = ph;
      await rig.pairInto(ph, newD);
      await sleep(5000);
      await snap(rig, ph, 'bare-first-open');
      api.seen(`[bare] first open URL: ${ph.page.url().replace(/^.*\/d\/[^/]+/u, '')}; words: ${(await bodyText(ph)).slice(0, 700)}`);
      api.seen('[bare] phone paired with Oldbox and Newbox4');
      let passedSignIn = 'not reached';
      const tried = new Set<string>();
      for (let i = 0; i < 18; i += 1) {
        const words = await bodyText(ph);
        const sn = await snap(rig, ph, `bare-setup-${String(i).padStart(2, '0')}`);
        const btns = await buttonsOf(ph);
        api.seen(`[bare] page ${i} url ${ph.page.url().replace(/^.*\/d\/[^/]+/u, '')}: headings/words: ${sn.words.slice(0, 600)}`);
        api.seen(`[bare] page ${i} buttons: ${btns.join(' | ').slice(0, 700)}`);
        if (/Bring your setup over/iu.test(words)) api.seen(`[bare] 'Bring your setup over?' page words: ${sn.words.slice(0, 1800)}`);
        const live = btns.filter(b => !/\[disabled\]/u.test(b));
        const skip = live.find(b => /^(Later|Skip|Not now|Skip for now|Do this later|Continue without|I'll do this later|Set up later|Maybe later)/iu.test(b));
        const fwd = live.find(b => /^(Next|Continue|Done|Finish|Get started)/iu.test(b) && !/Next steps|sign/iu.test(b));
        const express = live.find(b => (argv.includes('--advanced') ? /^Advanced/iu : /^Express/iu).test(b));
        const laterBtn = live.find(b => /^(Later|Not now)/iu.test(b));
        const isSignIn = /sign.?in/iu.test(words) && !/Bring your setup over|Express or Advanced|Get this machine ready/iu.test(words);
        const choice = /Express or Advanced/iu.test(words) ? express : /Bring your setup over/iu.test(words) ? laterBtn ?? skip : isSignIn ? skip ?? fwd : fwd ?? skip;
        if (isSignIn) api.seen(`[bare] page ${i} is a sign-in page; skip button: ${skip ?? 'none'}; forward button: ${fwd ?? 'none'}; disabled ones: ${btns.filter(b => /\[disabled\]/u.test(b)).join(' | ') || 'none'}`);
        if (choice === undefined && /How much may ferrets do alone/iu.test(words) && !tried.has('limits')) {
          tried.add('limits');
          api.seen(`[bare] page ${i}: Next is off until a choice is made; choosing 'Keep ferrets within limits' (the careful one)`);
          await pressText(ph, 'Keep ferrets within limits');
          await sleep(1500);
          continue;
        }
        if (choice === undefined) {
          api.notSeen(`[bare] page ${i}: no button that moves on (buttons: ${btns.join(' | ').slice(0, 500)})`);
          break;
        }
        api.seen(`[bare] page ${i}: pressing '${choice}'`);
        if (isSignIn) passedSignIn = `on page ${i} the button '${choice}' moved past the sign-in page`;
        await press(ph, new RegExp('^' + choice.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ \[disabled\]$/u, ''), 'iu'));
        await sleep(4500);
        await unlockIfAsked(ph);
        if (/\/settings|\/home|\/chat|\/agents|\/new/u.test(ph.page.url()) && !/setup|welcome|onboard/iu.test(ph.page.url())) {
          api.seen(`[bare] left setup, now at ${ph.page.url().replace(/^.*\/d\/[^/]+/u, '')}`);
          break;
        }
      }
      api.seen(`[bare] getting past sign-in: ${passedSignIn}`);
      api.seen(`[bare] after Setup: logins ${loginFiles(newD).join(' ') || 'none'}; runtimes ${flat((await rig.fy(newD, ['runtimes'])).out).slice(0, 300) || 'none'}; fy machine ${flat((await rig.fy(newD, ['machine'])).out).slice(0, 200)}`);
    });
    await rig.step('B2', 'BARE NEW: Copy from another machine (nothing chosen), then count the logins', async api => {
      const before = loginFiles(newD);
      await runCopy(newD, 'Update', 'bare', api, false, bareFlow, true);
      const after = loginFiles(newD);
      api.seen(`[bare] logins before the copy: ${before.join(' ') || 'none'}; after: ${after.join(' ')}`);
      api.check(!after.some(p => /-2\.yaml$/u.test(p)), `no login with -2 in its name after the copy (${after.length} login files)`);
      api.seen(`[bare] runtimes after: ${flat((await rig.fy(newD, ['runtimes'])).out).slice(0, 1000)}`);
      api.seen(`[bare] fy machine after: ${flat((await rig.fy(newD, ['machine'])).out).slice(0, 300)}`);
      api.seen(`[bare] held after: ${(await heldOf(rig, newD)).join(', ') || 'none'}`);
    });
  }

  // ── Secrets › Copy to another machine ──
  if (wanted('A6'))
    await rig.step('A6', 'Settings › Secrets › "Copy to another machine…" on OLD', async api => {
      const ph = phoneA ?? (await rig.openApp(old, 'phone'));
      if (phoneA !== undefined) await go(rig, old, ph, '/settings/vault/secrets');
      else await go(rig, old, ph, '/settings/vault/secrets');
      let words = await bodyText(ph);
      api.seen(`[secrets] page words: ${words.slice(0, 500)}`);
      if (!/Copy to another machine/u.test(words)) {
        const hrefs = await ph.page.evaluate(() => [...document.querySelectorAll('a')].map(a => `${(a.textContent ?? '').replace(/\s+/g, ' ').trim()} -> ${a.getAttribute('href')}`)).catch(() => [] as string[]);
        api.seen(`[secrets] links: ${hrefs.filter(h => /secret|vault/iu.test(h)).join(' ; ').slice(0, 700)}`);
        await go(rig, old, ph, '/settings');
        await press(ph, /Secrets/u);
        await sleep(2500);
        words = await bodyText(ph);
      }
      await snap(rig, ph, 'secrets-page');
      const opened = await press(ph, /Copy to another machine/u);
      api.check(opened, "the 'Copy to another machine…' button is there and pressed");
      await sleep(4000);
      await unlockIfAsked(ph);
      const panel = await snap(rig, ph, 'secrets-copy-panel');
      api.seen(`[secrets] COPY PANEL words: ${panel.words.slice(0, 2500)}`);
      api.check(panel.words.includes(newA.name) || panel.words.includes(newB.name), 'the panel names the other machines this phone is paired with');
      // one made-up secret, whole: pick the machine, tick it, press the forward buttons the panel offers (a virtual passkey answers)
      const target = phoneA !== undefined ? 'Newbox' : '';
      if (target !== '') {
        const pick = await pressText(ph, target);
        api.seen(`[secrets] machine ${target} pressed: ${pick}`);
        await sleep(3000);
        await unlockIfAsked(ph);
        const picked = await snap(rig, ph, 'secrets-copy-picked');
        api.seen(`[secrets] AFTER PICK words: ${picked.words.slice(-1800)}`);
        const box = ph.page.getByRole('checkbox', { name: /OLD_VAULT_SECRET/u });
        const ticked = (await box.count().catch(() => 0)) > 0 && (await box.first().check({ timeout: 5000 }).then(() => true, () => false));
        api.seen(`[secrets] OLD_VAULT_SECRET ticked: ${ticked}`);
        await snap(rig, ph, 'secrets-copy-ticked');
        for (let i = 0; i < 5; i += 1) {
          const names = await buttonsOf(ph);
          const next = names.find(b => /^(1\. Send|2\. Save|Send|Copy (it|the|these|\d)|Continue|Next|Confirm|Use passkey|Allow|Copy now|Review)/iu.test(b) && !/\[disabled\]/u.test(b) && !/^Copy to another machine/u.test(b));
          api.seen(`[secrets] step ${i}: buttons: ${names.slice(-14).join(' | ')}; pressing: ${next ?? 'none'}`);
          if (next === undefined) break;
          await press(ph, new RegExp('^' + next.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&').replace(/ \[disabled\]$/u, ''), 'iu'), { last: true });
          await sleep(4000);
          await unlockIfAsked(ph);
          const sn = await snap(rig, ph, `secrets-copy-step${i}`);
          api.seen(`[secrets] step ${i} words: ${sn.words.slice(-1200)}`);
        }
        const hashOf = async (m: Machine): Promise<string> => {
          const r = await rig.fy(m, ['secret', 'use', '--with', 'OLD_VAULT_SECRET', '--', 'sh', '-c', 'printf %s "$OLD_VAULT_SECRET" | sha256sum']);
          return `${r.code}: ${flat(r.out + r.err).slice(0, 90)}`;
        };
        api.seen(`[secrets] sha256 of OLD_VAULT_SECRET as a command sees it: Oldbox ${await hashOf(old)} | Newbox ${await hashOf(newA)}`);
        const onNew = await rig.api(newA, 'GET', '/v1/secrets');
        api.seen(`[secrets] names on Newbox after: ${flat(onNew.text).slice(0, 400)}`);
      }
      api.seen(`[secrets] names Oldbox: ${panel.words.includes(old.name)}; Newbox: ${panel.words.includes('Newbox')}; Newbox2: ${panel.words.includes('Newbox2')}`);
    });
});
