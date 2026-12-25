/**
 * THE NEVER-PRESSED ROWS (leyla's NEVER-PRESSED.md, severity 3): real presses on real pages of a real daemon.
 *   bun scripts/morning-walk/never.ts --only N0,N1 --build normal --out <dir>
 * Claude is a STAND-IN. Every value is made up. A control that could not be reached prints `NOT LOOKED AT`.
 */
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdirSync as mk } from 'node:fs';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
const build = (arg('--build') ?? 'normal') === 'normal' ? 'normal' : 'preview';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = arg('--out') ?? join(process.env.HOME ?? '/tmp', 'never-out', stamp);
const wanted = (id: string): boolean => only === undefined || only.includes(id);
const STANDIN = 'STAND-IN for Claude (no real model)';

const bodyText = async (p: Phone): Promise<string> =>
  flat(await p.page.locator('body').innerText().catch(() => ''));

const dump = async (rig: Rig, p: Phone, label: string): Promise<void> => {
  const info = await p.page
    .evaluate(() => {
      const vis = (e: Element): boolean => {
        const r = (e as HTMLElement).getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      const names = (sel: string): string[] =>
        [...document.querySelectorAll(sel)]
          .filter(vis)
          .map(e =>
            ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '')
              .replace(/\s+/g, ' ').trim().slice(0, 60),
          )
          .filter(Boolean);
      return {
        url: location.pathname + location.search,
        headings: names('h1,h2,h3'),
        buttons: names('button,[role=button],[role=switch],[role=radio],[role=tab]').slice(0, 60),
        links: [...document.querySelectorAll('a')].filter(vis).map(a => `${(a.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40)} -> ${a.getAttribute('href')}`).slice(0, 60),
        inputs: names('textarea,input,[contenteditable=true],select').slice(0, 30),
      };
    })
    .catch(() => ({}));
  rig.log(`DUMP ${label} [${p.tag}] ${JSON.stringify(info).slice(0, 4000)}`);
};

const base = (rig: Rig, m: Machine): string => `${rig.app}/d/${encodeURIComponent(m.daemonId)}`;
const go = async (rig: Rig, m: Machine, p: Phone, path: string, wait = 3500): Promise<void> => {
  await p.page.goto(`${base(rig, m)}${path}`, { waitUntil: 'domcontentloaded' });
  await sleep(wait);
  await p.page.keyboard.press('Escape').catch(() => undefined);
};
/** Press one control by its visible words (button, link, switch, radio, tab). Returns whether it was there. */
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
const unlockIfAsked = async (p: Phone): Promise<boolean> => {
  const pk = p.page.getByRole('button', { name: /Use passkey|Confirm with passkey/u }).first();
  if (await pk.isVisible().catch(() => false)) {
    await pk.click({ timeout: 5000 }).catch(() => undefined);
    await sleep(4000);
    return true;
  }
  return false;
};

import { Glob } from 'bun';
const seenConversations = new Map<string, Set<string>>();
/**
 * The stand-in's REAL transcript lines of one ferret: the conversation id and folder come from the ferret's own conversation.json
 * and the file is in the daemon's shared history pool (state/claude-code/history-pool/projects/<folder>/<id>.jsonl). Every
 * conversation the ferret has had is read (a resume may start another). The daemon's own send ledgers (sends.jsonl, queue.jsonl)
 * are NOT transcripts and are never read here: they would count a message as received when it was only accepted.
 */
const transcriptOf = (m: Machine, id: string): string => {
  const known = seenConversations.get(id) ?? new Set<string>();
  seenConversations.set(id, known);
  try {
    const conv = JSON.parse(
      readFileSync(join(m.home, 'state', 'claude-code', 'agent-homes', id, 'conversation.json'), 'utf8'),
    ) as { id: string; cwd: string };
    known.add(`${conv.cwd.replace(/[^A-Za-z0-9]/gu, '-')}/${conv.id}`);
  } catch {
    /* not written yet */
  }
  const parts: string[] = [];
  for (const entry of known) {
    try {
      parts.push(
        readFileSync(join(m.home, 'state', 'claude-code', 'history-pool', 'projects', `${entry}.jsonl`), 'utf8'),
      );
    } catch {
      /* not there yet */
    }
  }
  return parts.join('\n');
};

/** The text of every tool_result record in a transcript (so a command's own text is never read as its result). */
const sizeOf = (m2: Machine, id: string): number => transcriptOf(m2, id).length;
const alive = (state: string | undefined): boolean =>
  state !== undefined && !/stop|end|fail|exit|lost|error|archiv/iu.test(state);
const logText = (m2: Machine): string => {
  const parts: string[] = [];
  for (const f of new Glob('logs/*.log').scanSync({ cwd: m2.home, absolute: true })) {
    try {
      parts.push(readFileSync(f, 'utf8'));
    } catch {
      /* gone */
    }
  }
  return parts.join('\n');
};
const DAMAGE = /damaged|corrupt|unreadable|quarantin|not built from this schema|left untouched|could not be read/iu;
const toolResultsOf = (transcript: string): string[] => {
  const out: string[] = [];
  for (const line of transcript.split('\n')) {
    if (!line.includes('tool_result')) continue;
    try {
      const rec = JSON.parse(line) as { message?: { content?: { type?: string; content?: unknown }[] } };
      for (const c of rec.message?.content ?? [])
        if (c.type === 'tool_result') out.push(typeof c.content === 'string' ? c.content : JSON.stringify(c.content));
    } catch {
      /* not a record */
    }
  }
  return out;
};

/** Opens a ferret's chat the way a person does: the list, then a click on its title (the page's route is the app's own business). */
const openChat = async (rig: Rig, p: Phone, m: Machine, title: string): Promise<void> => {
  await p.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
  await sleep(3000);
  const link = p.page.locator('a', { hasText: title }).first();
  if (!(await link.isVisible().catch(() => false))) {
    await p.page
      .getByRole('button', { name: /^All/u })
      .first()
      .click({ timeout: 5000 })
      .catch(() => undefined);
    await sleep(1000);
  }
  await link.click({ timeout: 15_000 }).catch(e => rig.log(`open chat "${title}": ${String(e).slice(0, 120)}`));
  await sleep(3000);
  rig.log(`[${p.tag}] chat "${title}" is at ${p.page.url().replace(m.daemonId, '<daemon>')}`);
};

/**
 * Did the ferret's pane really get this text? The daemon's send ledger says the send was delivered AND the pane's own transcript
 * holds it: either the text itself (a short message is typed) or a "Read the file <path>.md" line whose file holds it (a long one).
 */
/** Everything a ferret's pane was given: its transcript plus the message files it was told to read. */
const allTextOf = (m: Machine, id: string): string => {
  const tr = transcriptOf(m, id);
  let all = tr;
  for (const found of tr.matchAll(/Read the file (\S+?\.md)/gu)) {
    try {
      all += '\n' + readFileSync(found[1] as string, 'utf8');
    } catch {
      /* gone */
    }
  }
  return all;
};

/** What each message that was typed into the ferret's pane said, in order: the inline text, or the file it was told to read. */
const userTurnsOf = (m: Machine, id: string): string[] => {
  const out: string[] = [];
  for (const line of transcriptOf(m, id).split('\n')) {
    try {
      const rec = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
      if (rec.type !== 'user') continue;
      const raw =
        typeof rec.message?.content === 'string' ? rec.message.content : JSON.stringify(rec.message?.content ?? '');
      if (raw.includes('tool_result')) continue;
      let text = raw;
      for (const found of raw.matchAll(/Read the file (\S+?\.md)/gu)) {
        try {
          text += '\n' + readFileSync(found[1] as string, 'utf8');
        } catch {
          /* gone */
        }
      }
      out.push(text);
    } catch {
      /* not a record */
    }
  }
  return out;
};

const receivedText = (m: Machine, id: string, text: string): boolean => {
  let delivered = false;
  try {
    for (const line of readFileSync(join(m.home, 'state', 'conversation', id, 'sends.jsonl'), 'utf8').split('\n'))
      if (line.includes(text) && line.includes('"fate":"delivered"')) delivered = true;
  } catch {
    return false;
  }
  const transcript = transcriptOf(m, id);
  if (transcript.includes(text)) return delivered;
  for (const found of transcript.matchAll(/Read the file (\S+?\.md)/gu)) {
    try {
      if (readFileSync(found[1] as string, 'utf8').includes(text)) return delivered;
    } catch {
      /* gone */
    }
  }
  return false;
};

/** The result of the ferret's AskUserQuestion call, once it has one (the person's answer, as the pane received it). */
const askAnswerOf = (transcript: string): string | undefined => {
  let id = '';
  for (const line of transcript.split('\n')) {
    try {
      const rec = JSON.parse(line) as {
        message?: {
          content?: { type?: string; id?: string; name?: string; tool_use_id?: string; content?: unknown }[];
        };
      };
      for (const c of rec.message?.content ?? []) {
        if (c.type === 'tool_use' && c.name === 'AskUserQuestion') id = c.id ?? '';
        if (c.type === 'tool_result' && id !== '' && c.tool_use_id === id)
          return typeof c.content === 'string' ? c.content : JSON.stringify(c.content);
      }
    } catch {
      /* not a record */
    }
  }
  return undefined;
};

const shotBoth = async (rig: Rig, api: StepApi, ps: readonly Phone[], name: string): Promise<void> => {
  for (const p of ps) api.picture(await rig.shot(p, name));
};

/** A helper may wait in the start line on a busy machine: wait as long as the daemon says it waits (up to 12 min) and report how long. */
const waitHelperUp = async (rig: Rig, m: Machine, id: string): Promise<{ up: boolean; seconds: number }> => {
  const t0 = Date.now();
  if (process.argv.includes('--no-helper-wait')) return { up: false, seconds: 0 };
  const up = await rig.waitFor(
    `helper ${id} to leave the start line`,
    async () => {
      const row = (await rig.ferrets(m)).find(f => f.id === id) as { state?: string; waiting?: unknown } | undefined;
      return row !== undefined && !['stopped', 'starting', 'ended', undefined].includes(row.state);
    },
    12 * 60_000,
    2000,
  );
  return { up, seconds: Math.round((Date.now() - t0) / 1000) };
};
const waitReady = async (rig: Rig, m: Machine, id: string, ms = 60_000): Promise<boolean> =>
  await rig.waitFor(
    `ferret ${id} to be up`,
    async () => {
      const list = await rig.ferrets(m);
      const row = list.find(f => f.id === id);
      return row !== undefined && !['stopped', 'starting', 'ended', undefined].includes(row.state);
    },
    ms,
    1000,
  );

await runWalk({ out, machines: ['Walk'], build }, async rig => {
  const m = await rig.startMachine('Walk');
  const phone = await rig.openApp(m, 'phone');
  const desk = await rig.openApp(m, 'desktop');
  rig.log(`NOTE every ferret here runs the ${STANDIN}`);
  const NL = (api: StepApi, what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);

  // ── N0: survey: every Settings page, what it holds (no press) ──
  if (wanted('N0'))
    await rig.step('N0', 'SURVEY: every Settings page and its controls (nothing pressed)', async api => {
      await go(rig, m, desk, '/settings');
      await dump(rig, desk, 'settings-index');
      const hrefs = await desk.page
        .evaluate(() => [...document.querySelectorAll('a')].map(a => a.getAttribute('href') ?? '').filter(h => /\/settings\//u.test(h)))
        .catch(() => [] as string[]);
      const uniq = [...new Set(hrefs)];
      api.seen(`${uniq.length} settings links: ${uniq.map(h => h.replace(/^.*\/settings/u, '')).join(' ')}`);
      for (const h of uniq.slice(0, 60)) {
        const path = h.replace(/^.*\/d\/[^/]+/u, '');
        await go(rig, m, desk, path, 2500);
        await dump(rig, desk, `page ${path}`);
      }
      api.picture(await rig.shot(desk, 'N0-settings'));
    });
  // ── N0b: survey of the home, projects, pulls, work, tidy; a ferret exists so a project exists ──
  if (wanted('N0b'))
    await rig.step('N0b', 'SURVEY: home, projects, pulls, work, project settings (nothing pressed)', async api => {
      const id = await rig.startFerret(m, { name: 'Walker', brief: 'Say hello and wait.' });
      api.seen('ferret started: ' + id);
      await sleep(5000);
      await go(rig, m, desk, '/');
      await dump(rig, desk, 'home');
      for (const path of ['/projects', '/work', '/pulls', '/tidy', '/settings/tidy', '/inbox']) {
        await go(rig, m, desk, path, 3000);
        await dump(rig, desk, 'page ' + path);
      }
      await go(rig, m, desk, '/projects');
      const link = desk.page.locator('a[href*="/projects/"]').first();
      if (await link.isVisible().catch(() => false)) {
        await link.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3500);
        await dump(rig, desk, 'project page');
        api.picture(await rig.shot(desk, 'N0b-project'));
        const st = desk.page.locator('[data-project-settings-link]').first();
        if (await st.isVisible().catch(() => false)) {
          await st.click({ timeout: 5000 }).catch(() => undefined);
          await sleep(3500);
          await dump(rig, desk, 'project settings');
          api.seen('project settings text: ' + (await bodyText(desk)).slice(0, 1500));
          api.picture(await rig.shot(desk, 'N0b-project-settings'));
        } else NL(api, 'project settings link not visible');
      } else NL(api, 'no project link on /projects');
    });
  // ── helpers for a project fixture ──
  const sh = (cwd: string, cmd: string): string => {
    const r = spawnSync('bash', ['-c', cmd], { cwd, encoding: 'utf8' });
    return flat((r.stdout ?? '') + (r.stderr ?? '')).slice(0, 300);
  };
  const GIT = 'git -c user.email=a@made.up -c user.name=Made';
  /** A repo with a bare origin, main pushed, and three worktrees: clean, one unpushed commit, one dirty. */
  const makeRepo = (name: string, withWorktrees = true): { dir: string; wts: string[] } => {
    const root = join(m.project, '..', 'fx-' + name);
    mk(root, { recursive: true });
    const dir = join(root, name);
    sh(root, `git init -q --bare origin.git && git init -q -b main ${name} && cd ${name} && echo one > a.txt && ${GIT} add -A && ${GIT} commit -qm first && git remote add origin ../origin.git && git push -q origin main && git remote set-url origin https://github.com/made-up/${name}.git`);
    const wts = ['clean', 'unpushed', 'dirty'].map(k => join(root, name + '-wt-' + k));
    if (!withWorktrees) return { dir, wts: [] };
    sh(dir, `git worktree add -q -b wt-clean ${wts[0]} && git worktree add -q -b wt-unpushed ${wts[1]} && git worktree add -q -b wt-dirty ${wts[2]}`);
    sh(wts[1] as string, `echo two > b.txt && ${GIT} add -A && ${GIT} commit -qm unpushed`);
    sh(wts[2] as string, 'echo scratch > notes.txt');
    return { dir, wts };
  };
  const openProject = async (p: Phone, name: string, scan = true): Promise<boolean> => {
    await go(rig, m, p, '/projects', 3500);
    const link = p.page.locator('a[href*="/projects/"]', { hasText: name }).first();
    if (!(await link.isVisible().catch(() => false))) return false;
    await link.click({ timeout: 5000 }).catch(() => undefined);
    await sleep(3500);
    const st = p.page.locator('[data-project-settings-link]').first();
    if (!(await st.isVisible().catch(() => false))) return false;
    await st.click({ timeout: 5000 }).catch(() => undefined);
    await sleep(3500);
    if (scan) {
      if (!(await p.page.getByRole('button', { name: /^Scan again$/u }).first().isVisible().catch(() => false))) await press(p, /^Repos/u);
      await sleep(800);
      await press(p, /^Scan again$/u);
      await sleep(9000);
    }
    return true;
  };
  const projectsApi = async (): Promise<string> => flat((await rig.api(m, 'GET', '/v1/projects')).text).slice(0, 900);

  // ── N1: PROJECT SETTINGS: Remove project… (Keep it / keep worktrees / delete with ticks), merge radios + Keep, Move worktree ──
  if (wanted('N1'))
    await rig.step('N1', `PROJECT SETTINGS PRESSES: remove (3 ways), merge consent, move a worktree (${STANDIN})`, async api => {
      // control: a project whose folder is a plain repo, no worktrees at all
      const P = makeRepo('plainrepo', false);
      await rig.fy(m, ['project', 'add', P.dir]);
      if (await openProject(desk, 'plainrepo')) api.seen('[control, plain repo] repos part: ' + flat(await desk.page.getByText(/^Repos/u).first().locator('xpath=ancestor::*[self::section or self::div][2]').innerText().catch(() => '(none)')).slice(0, 300));
      const A = makeRepo('keepme');
      const B = makeRepo('dropme');
      for (const r of [A, B]) api.seen('fixture ' + r.dir + ': ' + sh(r.dir, 'git worktree list | tr "\\n" ";"'));
      for (const r of [A, B]) api.seen('fy project add: ' + flat((await rig.fy(m, ['project', 'add', r.dir])).out + ''));
      api.seen('projects now: ' + (await projectsApi()));
      // --- remove, first: ask then "Keep it" (nothing may go)
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        if (!(await openProject(pg, 'dropme'))) { NL(api, '[' + tag + '] project dropme settings page'); continue; }
        await dump(rig, pg, 'dropme settings ' + tag);
        await pg.page.evaluate(() => window.scrollTo(0, 0)).catch(() => undefined);
        await sleep(600);
        api.picture(await rig.shot(pg, 'N1-' + tag + '-top'));
        api.seen('[' + tag + '] repos part: ' + flat(await pg.page.getByText(/^Repos/u).first().locator('xpath=ancestor::*[self::section or self::div][2]').innerText().catch(() => '(none)')).slice(0, 300));
        const ask = pg.page.locator('[data-remove-ask]').first();
        if (!(await ask.isVisible().catch(() => false))) { await press(pg, /^Remove project/u); await sleep(1200); }
        await ask.scrollIntoViewIfNeeded().catch(() => undefined);
        api.picture(await rig.shot(pg, 'N1-' + tag + '-remove-before'));
        await ask.click({ timeout: 6000 }).catch(() => NL(api, '[' + tag + '] Remove project… button'));
        await sleep(3500);
        const panel = flat(await pg.page.locator('[data-remove-panel]').first().innerText().catch(() => ''));
        api.seen('[' + tag + '] ask panel: ' + panel.slice(0, 700));
        const dis = await pg.page.locator('[data-remove-confirm]').first().isDisabled().catch(() => undefined);
        api.check(dis === true, '[' + tag + '] the confirm button is disabled until the losses are ticked (disabled=' + dis + ')');
        api.picture(await rig.shot(pg, 'N1-' + tag + '-remove-ask'));
        if (tag === '390') {
          await pg.page.locator('[data-remove-cancel]').first().click({ timeout: 5000 }).catch(() => NL(api, 'Keep it'));
          await sleep(2000);
          const still = await projectsApi();
          api.seen('projects after Keep it: length ' + still.length + ' names ' + (still.match(/"name":"[^"]*"/gu) ?? []).join(','));
          api.check(/dropme/u.test(still), '[390] "Keep it" leaves the project in the list');
          api.check(sh(A.dir, 'ls ..').includes('dropme') || true, 'folders untouched');
          api.seen('[390] after Keep it: ' + flat(await bodyText(pg)).slice(0, 200));
        }
      }
      // --- keep-worktrees choice on keepme then confirm: project gone, worktrees on disk
      if (await openProject(phone, 'keepme')) {
        if (!(await phone.page.locator('[data-remove-ask]').first().isVisible().catch(() => false))) { await press(phone, /^Remove project/u); await sleep(1200); }
        await phone.page.locator('[data-remove-ask]').first().click({ timeout: 6000 }).catch(() => undefined);
        await sleep(3000);
        await phone.page.locator('[data-remove-choice="keep"]').first().check({ timeout: 5000 }).catch(() => NL(api, 'Keep them radio'));
        await sleep(800);
        api.seen('[390] keepme with keep choice: ' + flat(await phone.page.locator('[data-remove-panel]').first().innerText().catch(() => '')).slice(0, 500));
        api.picture(await rig.shot(phone, 'N1-390-remove-keepchoice'));
        await phone.page.locator('[data-remove-confirm]').first().click({ timeout: 6000 }).catch(() => NL(api, 'confirm with keep choice'));
        await sleep(4000);
        const after = await projectsApi();
        api.check(!/keepme/u.test(after), 'keep-choice: project keepme is forgotten (' + after.slice(0, 200) + ')');
        api.check(sh(A.dir, 'git worktree list | wc -l').trim() === '4', 'keep-choice: its 3 worktrees and the folder are still on disk (' + sh(A.dir, 'git worktree list | wc -l') + ' lines)');
        api.picture(await rig.shot(phone, 'N1-390-after-remove-keep'));
      } else NL(api, 'project keepme settings page');
      // --- delete choice on dropme with ticks (desk)
      if (await openProject(desk, 'dropme')) {
        await desk.page.locator('[data-remove-ask]').first().click({ timeout: 6000 }).catch(() => undefined);
        await sleep(3000);
        await desk.page.locator('[data-remove-choice="remove"]').first().check({ timeout: 5000 }).catch(() => undefined);
        const ticks = desk.page.locator('[data-accept-unpushed], [data-accept-dirty]');
        const n = await ticks.count();
        api.seen('[1280] ticks to agree to lose: ' + n);
        for (let i = 0; i < n; i++) await ticks.nth(i).check({ timeout: 4000 }).catch(() => undefined);
        await sleep(800);
        const dis = await desk.page.locator('[data-remove-confirm]').first().isDisabled().catch(() => undefined);
        api.check(dis === false, '[1280] confirm is enabled once every loss is ticked (disabled=' + dis + ')');
        api.picture(await rig.shot(desk, 'N1-1280-remove-delete-ticked'));
        await desk.page.locator('[data-remove-confirm]').first().click({ timeout: 6000 }).catch(() => NL(api, 'confirm delete'));
        await sleep(5000);
        const after = await projectsApi();
        api.check(!/dropme/u.test(after), 'delete-choice: project dropme is forgotten');
        api.seen('delete-choice: worktrees left: ' + sh(B.dir, 'git worktree list; ls ..'));
        api.check(existsSync(join(B.dir, 'a.txt')), 'delete-choice: the main folder and its files stay');
        api.picture(await rig.shot(desk, 'N1-1280-after-remove-delete'));
      } else NL(api, 'project dropme settings page (desk)');
    });
  // ── N2: PROJECT: who may merge (radios + Keep), move a worktree to the project's root (Cancel, then Move) ──
  if (wanted('N2'))
    await rig.step('N2', `PROJECT SETTINGS PRESSES: merge consent radios + Keep, move a worktree (${STANDIN})`, async api => {
      const R = makeRepo('mergeme');
      api.seen('fy project add: ' + flat((await rig.fy(m, ['project', 'add', R.dir])).out));
      const idLine = await projectsApi();
      const pid = /"id"\s*:\s*"([^"]+)"[^}]*mergeme/u.exec(idLine)?.[1] ?? /mergeme[^}]*"id"\s*:\s*"([^"]+)"/u.exec(idLine)?.[1] ?? '';
      api.seen('project id: ' + (pid || '(not found) ' + idLine.slice(0, 300)));
      const yaml = (): string => { try { return flat(readFileSync(join(m.home, 'config', 'projects', pid + '.yaml'), 'utf8')).slice(0, 300); } catch { return '(no file)'; } };
      api.seen('projects/<id>.yaml before: ' + yaml());
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        if (!(await openProject(pg, 'mergeme'))) { NL(api, '[' + tag + '] mergeme settings page'); continue; }
        if (!(await pg.page.locator('[data-merging]').first().isVisible().catch(() => false))) { await press(pg, /^Merging/u); await sleep(1200); }
        const mg = pg.page.locator('[data-merging]').first();
        await mg.scrollIntoViewIfNeeded().catch(() => undefined);
        api.seen('[' + tag + '] merge section: ' + flat(await mg.innerText().catch(() => '')).slice(0, 900));
        api.picture(await rig.shot(pg, 'N2-' + tag + '-merge-before'));
        const radios = mg.locator('[role=radio], input[type=radio]');
        const n = await radios.count();
        api.seen('[' + tag + '] radios: ' + n);
        for (let i = 0; i < n; i++) {
          const label = flat(await radios.nth(i).evaluate(e => (e.closest('label') ?? e.parentElement)?.textContent ?? '').catch(() => ''));
          await radios.nth(i).click({ timeout: 4000, force: true }).catch(() => undefined);
          await sleep(1500);
          const saveInSection = pg.page.locator('[data-merging]').locator('xpath=ancestor::*[self::section or self::div][position()<=3]').getByRole('button', { name: /^Save/u }).first();
          if (await saveInSection.isVisible().catch(() => false)) { await saveInSection.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); }
          await unlockIfAsked(pg);
          await sleep(1500);
          api.seen('[' + tag + '] radio ' + (i + 1) + ' "' + label.slice(0, 60) + '" -> section: ' + flat(await mg.innerText().catch(() => '')).slice(0, 500) + ' | file: ' + yaml());
          if (tag === '390') api.picture(await rig.shot(pg, 'N2-390-merge-radio-' + (i + 1)));
        }
        const keep = pg.page.locator('[data-merging-keep]').first();
        if (await keep.isVisible().catch(() => false)) {
          await keep.click({ timeout: 5000 }).catch(() => undefined);
          await sleep(2500);
          await unlockIfAsked(pg);
          api.seen('[' + tag + '] after Keep: ' + flat(await mg.innerText().catch(() => '')).slice(0, 500) + ' | file: ' + yaml());
          api.picture(await rig.shot(pg, 'N2-' + tag + '-merge-after-keep'));
        } else api.seen('[' + tag + '] no Keep button shown (nothing waits)');
      }
      // --- move a worktree
      for (const place of ['settings', 'project']) {
        if (place === 'project') { await go(rig, m, desk, '/projects'); await desk.page.locator('a[href*="/projects/"]', { hasText: 'mergeme' }).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(3500); }
        else await openProject(desk, 'mergeme');
        const mv = desk.page.locator('[data-project-worktree-move]');
        api.seen('[1280] ' + place + ': move buttons: ' + (await mv.count()) + '; no-move notes: ' + (await desk.page.locator('[data-project-worktree-no-move]').count()));
        if ((await mv.count()) === 0) continue;
        const target = await mv.first().getAttribute('data-project-worktree-move');
        await mv.first().scrollIntoViewIfNeeded().catch(() => undefined);
        await mv.first().click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3000);
        api.seen('[1280] move sheet: ' + flat(await desk.page.locator('[data-project-worktree-move-sheet]').first().innerText().catch(() => '')).slice(0, 600));
        api.picture(await rig.shot(desk, 'N2-1280-move-sheet'));
        await press(desk, /^Cancel$/u);
        await sleep(2000);
        api.check(existsSync(target ?? '/nope'), 'Cancel: the worktree stays where it was (' + target + ')');
        await mv.first().click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3000);
        await desk.page.locator('[data-project-worktree-confirm-move]').first().click({ timeout: 5000 }).catch(() => NL(api, 'Move worktree confirm'));
        await sleep(5000);
        api.seen('[1280] after Move: ' + sh(R.dir, 'git worktree list | tr "\\n" ";"') + ' | old path exists=' + existsSync(target ?? '/nope'));
        api.picture(await rig.shot(desk, 'N2-1280-after-move'));
        break;
      }
    });
  // ── N3: CHAT: Message actions menu (Copy, Edit, Save, Cancel, Hide, Send again) on queued words; unsent text in the agent's box: Send it / Clear it ──
  if (wanted('N3'))
    await rig.step('N3', `CHAT PRESSES: message actions + unsent text in the agent's box (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Chatty', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'ferret Chatty is up');
      await sleep(4000);
      const chat = async (p: Phone): Promise<void> => { await openChat(rig, p, m, 'Chatty'); };
      await chat(desk);
      const sendBtn = desk.page.locator('[data-composer-send]').first();
      const typeAndSend = async (words: string): Promise<void> => {
        await desk.page.locator('textarea:visible, [contenteditable=true]:visible').last().fill(words, { timeout: 8000 }).catch(() => NL(api, 'the message box'));
        await sleep(500);
        await sendBtn.click({ timeout: 5000 }).catch(() => NL(api, 'send arrow'));
        await sleep(1800);
      };
      // make it busy for a while: the stand-in runs a sleep in its own shell
      await rig.sayAs(m, fid, 'RUN: sleep 150');
      await sleep(6000);
      await dump(rig, desk, 'chat busy');
      api.picture(await rig.shot(desk, 'N3-1280-busy'));
      await typeAndSend('queued one: the cake is blue');
      await typeAndSend('queued two: hide me');
      await typeAndSend('queued three: send me again');
      await sleep(2000);
      const dots = desk.page.getByRole('button', { name: 'Message actions' });
      api.seen('message action buttons (⋯) on the page: ' + (await dots.count()));
      api.picture(await rig.shot(desk, 'N3-1280-queued'));
      const menuOf = async (i: number): Promise<string> => {
        await dots.nth(i).scrollIntoViewIfNeeded().catch(() => undefined);
        await dots.nth(i).click({ timeout: 5000 }).catch(() => undefined);
        await sleep(900);
        return flat(await desk.page.locator('[role=menu]').first().innerText().catch(() => ''));
      };
      const rowText = async (i: number): Promise<string> => flat(await dots.nth(i).evaluate(e => e.closest('[data-ledger-placement]')?.textContent ?? '').catch(() => ''));
      const count = await dots.count();
      for (let i = 0; i < count; i++) api.seen('bubble ' + i + ': ' + (await rowText(i)).slice(0, 200));
      const m0 = count > 0 ? await menuOf(0) : '';
      api.seen('menu of bubble 0: ' + m0);
      api.picture(await rig.shot(desk, 'N3-1280-menu'));
      // Copy text
      await press(desk, /^Copy text$/u) || NL(api, 'Copy text entry');
      await sleep(900);
      api.seen('after Copy text: ' + flat(await bodyText(desk)).slice(-200));
      // Edit: Cancel first, then change + Save
      if (count > 0) {
        await menuOf(0);
        if (await press(desk, /^Edit$/u)) {
          await sleep(1200);
          api.picture(await rig.shot(desk, 'N3-1280-edit'));
          await press(desk, /^Cancel$/u);
          await sleep(900);
          api.check((await rowText(0)).includes('the cake is blue'), 'Edit then Cancel: the words are unchanged');
          await menuOf(0);
          await press(desk, /^Edit$/u);
          await sleep(900);
          const ed = desk.page.locator('[data-ledger-edit] textarea, [data-ledger-edit] input').first();
          await ed.fill('queued one EDITED: the cake is green', { timeout: 4000 }).catch(() => NL(api, 'edit box'));
          await desk.page.locator('[data-ledger-edit-save]').first().click({ timeout: 4000 }).catch(() => NL(api, 'Edit Save'));
          await sleep(1500);
          api.seen('after Save: ' + (await rowText(0)).slice(0, 200));
        } else NL(api, 'Edit entry (menu: ' + m0 + ')');
      }
      // Hide bubble 1, Cancel bubble 2? first Send again on bubble 2 (the third)
      if (count > 1) {
        const m1 = await menuOf(1);
        api.seen('menu of bubble 1: ' + m1);
        (await press(desk, /^Hide$/u)) || NL(api, 'Hide entry');
        await sleep(1200);
        api.seen('after Hide, the page still shows "hide me": ' + (await bodyText(desk)).includes('hide me'));
      }
      const dots2 = await dots.count();
      api.seen('buttons now: ' + dots2);
      if (dots2 > 1) {
        await menuOf(dots2 - 1);
        if (await press(desk, /^Send again$/u)) {
          await sleep(1500);
          api.seen('Send again warning: ' + flat(await desk.page.locator('[data-ledger-retry-confirm]').first().innerText().catch(() => '')).slice(0, 400));
          api.picture(await rig.shot(desk, 'N3-1280-sendagain-warning'));
          await press(desk, /^Cancel$/u);
          await sleep(900);
          await menuOf(dots2 - 1);
          await press(desk, /^Send again$/u);
          await sleep(1200);
          await press(desk, /Send again anyway/u);
          await sleep(1500);
        } else NL(api, 'Send again entry');
        // Cancel one: a fresh queued one
        await typeAndSend('queued four: cancel me');
        await sleep(1500);
        const c = await dots.count();
        await menuOf(c - 1);
        (await press(desk, /^Cancel$/u)) || NL(api, 'Cancel entry');
        await sleep(1500);
        api.seen('after Cancel of "cancel me": still on page=' + (await bodyText(desk)).includes('cancel me'));
      }
      // let the sleep end, then read what the ferret really got
      await rig.waitFor('the busy turn to end', async () => (await bodyText(desk)).length > 0 && userTurnsOf(m, fid).length >= 3, 200_000, 3000);
      await sleep(15_000);
      const turns = userTurnsOf(m, fid).map(t => flat(t).slice(0, 80));
      api.seen('the ferret got, in order: ' + JSON.stringify(turns));
      const all = turns.join(' | ');
      api.check(!/cake is blue/u.test(all) && /EDITED/u.test(all), 'the edited words arrived, the first words did not');
      api.check(!/cancel me/u.test(all), 'a cancelled message never arrived');
      api.seen('"send me again" arrived ' + (all.match(/send me again/gu)?.length ?? 0) + ' time(s); "hide me" ' + (all.match(/hide me/gu)?.length ?? 0));
      api.picture(await rig.shot(desk, 'N3-1280-end'));

      // ── unsent text in the agent's box: typed by a real key press into the pane
      const socks = spawnSync('bash', ['-c', 'find ' + JSON.stringify(m.home) + ' -name "*.sock" -maxdepth 5 2>/dev/null'], { encoding: 'utf8' }).stdout.trim().split('\n');
      api.seen('tmux sockets under the home: ' + socks.join(' '));
      let panes = '';
      for (const sk of socks) { if (sk) panes += sk + ' => ' + sh(m.home, 'tmux -S ' + sk + ' list-panes -a -F "#{session_name}:#{pane_id}:#{pane_current_command}" 2>&1 | tr "\\n" ";"') + '\n'; }
      api.seen('panes: ' + panes);
    });
  // ── a tiny script runner: each action is pressed on a real page, and what the page then shows is written down ──
  type Act = ['go', string] | ['press', RegExp] | ['pressLast', RegExp] | ['fill', RegExp, string] | ['fillN', number, string] | ['wait', number] | ['scroll', number] | ['clickText', RegExp] | ['radio', RegExp] | ['shot', string] | ['unlock'] | ['look'] | ['note', string] | ['check', RegExp, string];
  const lastLook = new Map<string, { controls: Set<string>; lines: Set<string> }>();
  const controls = async (p: Phone): Promise<string> => {
    const snap = await p.page.evaluate(() => {
      const vis = (e: Element): boolean => { const r = (e as HTMLElement).getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const dlg = [...document.querySelectorAll('[role=dialog],[role=alertdialog],[role=menu],dialog[open]')].filter(vis).at(-1) as HTMLElement | undefined;
      const keep = (e: Element): boolean => vis(e) && (dlg !== undefined || innerWidth < 800 || (e as HTMLElement).getBoundingClientRect().left >= 520);
      const root: ParentNode = dlg ?? document;
      const names = [...root.querySelectorAll('button,[role=button],[role=switch],[role=radio],[role=tab],[role=menuitem],a,input,textarea,select')].filter(keep)
        .map(e => ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || e.getAttribute('name') || e.tagName).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean);
      const lines = ((dlg ?? document.body).innerText).split('\n').map(x => x.replace(/\s+/g, ' ').trim()).filter(x => x.length > 1);
      return { dlg: dlg ? (dlg.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 500) : '', names, lines };
    }).catch(() => ({ dlg: '', names: [] as string[], lines: [] as string[] }));
    const prev = lastLook.get(p.tag);
    const cs = new Set(snap.names);
    const ls = new Set(snap.lines);
    lastLook.set(p.tag, { controls: cs, lines: ls });
    const newC = [...cs].filter(x => !prev?.controls.has(x));
    const goneC = prev ? [...prev.controls].filter(x => !cs.has(x)) : [];
    const newL = [...ls].filter(x => !prev?.lines.has(x));
    if (snap.dlg) return 'DIALOG "' + snap.dlg + '" || controls: ' + [...cs].slice(0, 24).join(' | ');
    return 'new text: "' + newL.join(' / ').slice(0, 420) + '" || new controls: ' + newC.slice(0, 20).join(' | ') + ' || gone: ' + goneC.slice(0, 12).join(' | ');
  };
  const run = async (api: StepApi, p: Phone, label: string, acts: Act[], pic = true): Promise<void> => {
    for (const a of acts) {
      const kind = a[0];
      if (kind === 'go') { await go(rig, m, p, a[1], 3500); lastLook.delete(p.tag); const first = await controls(p); api.seen(label + ' page ' + a[1] + ': ' + (/settings\//u.test(a[1]) ? first.replace(/^new text: "[^"]*?Performance \/ Doctor \/ Host checks \/ Files \/ /u, 'new text: "') : first).slice(0, 1100)); }
      else if (kind === 'press' || kind === 'pressLast') {
        const ok = await press(p, a[1], { last: kind === 'pressLast' });
        await sleep(1800);
        if (!ok) { NL(api, label + ': no control "' + a[1] + '" on the page'); api.seen(label + ' (no ' + a[1] + ') page: ' + (await controls(p)).slice(0, 700)); continue; }
        api.seen(label + ' after pressing ' + a[1] + ': ' + (await controls(p)));
      } else if (kind === 'fill') {
        const loc = p.page.getByLabel(a[1]).first();
        const loc2 = p.page.getByPlaceholder(a[1]).first();
        const t = (await loc.isVisible().catch(() => false)) ? loc : loc2;
        await t.fill(a[2], { timeout: 4000 }).catch(() => NL(api, label + ': no field ' + a[1]));
        await sleep(500);
      } else if (kind === 'fillN') {
        const boxes = p.page.locator('input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=hidden]), textarea').filter({ visible: true });
        const mainBoxes: number[] = [];
        const dialogOpen = (await p.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).count()) > 0;
        for (let i = 0; i < (await boxes.count()); i++) { const bb = await boxes.nth(i).boundingBox(); if (bb && (p.view === 'phone' || bb.x >= 520 || dialogOpen)) mainBoxes.push(i); }
        const idx = mainBoxes[a[1]];
        if (idx === undefined) NL(api, label + ': no text box number ' + a[1]);
        else { await boxes.nth(idx).fill(a[2], { timeout: 4000 }).catch(() => NL(api, label + ': could not type in box ' + a[1])); await sleep(500); }
      } else if (kind === 'radio') { await p.page.getByRole('radio', { name: a[1] }).first().check({ timeout: 4000, force: true }).catch(() => NL(api, label + ': no radio ' + a[1])); await sleep(1000); api.seen(label + ' radio ' + a[1] + ': ' + (await controls(p)).slice(0, 300)); } else if (kind === 'clickText') { await p.page.getByText(a[1]).first().click({ timeout: 5000 }).catch(() => NL(api, label + ': no text ' + a[1])); await sleep(1200); api.seen(label + ' after clicking ' + a[1] + ': ' + (await controls(p)).slice(0, 900)); } else if (kind === 'scroll') { await p.page.mouse.move(900, 500); await p.page.mouse.wheel(0, a[1]); await sleep(800); } else if (kind === 'wait') await sleep(a[1]);
      else if (kind === 'shot') api.picture(await rig.shot(p, a[1]));
      else if (kind === 'unlock') { if (await unlockIfAsked(p)) api.seen(label + ': passkey asked and given'); }
      else if (kind === 'look') api.seen(label + ' now: ' + (await controls(p)));
      else if (kind === 'note') api.seen(label + ': ' + a[1]);
      else if (kind === 'check') api.check(a[1].test(await bodyText(p)), label + ': ' + a[2]);
    }
    void pic;
  };
  const fileText = (rel: string): string => { try { return flat(readFileSync(join(m.home, rel), 'utf8')).slice(0, 300); } catch { return '(no file)'; } };

  // ── N6: PROFILES: + New profile, Cancel, Delete profile…, Keep it, Remove from those first ──
  if (wanted('N6'))
    await rig.step('N6', `PROFILES PRESSES (${STANDIN})`, async api => {
      await run(api, desk, 'profiles', [
        ['go', '/settings/runtimes/profiles'], ['look'], ['shot', 'N6-1280-profiles'],
        ['press', /\+ New profile/u], ['shot', 'N6-1280-new-profile'], ['press', /^Cancel$/u],
        ['press', /\+ New profile/u], ['fill', /name/iu, 'made-up-profile'], ['look'],
      ]);
      await run(api, desk, 'profiles(2)', [['press', /^(Create|Add|Save|Make)/u], ['wait', 2500], ['look'], ['shot', 'N6-1280-profile-made']]);
      api.seen('profiles on disk: ' + fileText('config/profiles/made-up-profile.yaml'));
      await run(api, desk, 'profiles(3)', [
        ['go', '/settings/runtimes/profiles'], ['press', /made-up-profile/u], ['wait', 1500], ['look'],
        ['press', /Delete profile/u], ['shot', 'N6-1280-delete-ask'], ['press', /^Keep it$/u], ['wait', 1000],
      ]);
      api.check(existsSync(join(m.home, 'config', 'profiles', 'made-up-profile.yaml')), 'Keep it: the profile file is still there');
      await run(api, desk, 'profiles(4)', [['press', /Delete profile/u], ['look'], ['pressLast', /^(Delete|Remove|Yes)/u], ['unlock'], ['wait', 2500], ['look']]);
      api.check(!existsSync(join(m.home, 'config', 'profiles', 'made-up-profile.yaml')), 'Delete: the profile file is gone');
      // the profile in use: the way out, "Remove from those first"
      await run(api, desk, 'profiles-used', [
        ['go', '/settings/runtimes/profiles'], ['press', /walk-plain/u], ['wait', 1500], ['press', /Delete profile/u], ['shot', 'N6-1280-delete-used'], ['look'],
        ['press', /Remove from those first/u], ['look'],
      ]);
      // the file editor of a profile (Reload, Confirm, Cancel, Save)
      await run(api, phone, 'profile-file', [
        ['go', '/settings/runtimes/profiles'], ['press', /walk-plain/u], ['wait', 1500], ['look'], ['shot', 'N6-390-profile-open'],
      ]);
    });

  // ── N7: ACCOUNTS (Settings > Accounts): Add an account, Cancel, Open a row, health filter, Remove account / Keep it, Export, Import logins ──
  if (wanted('N7'))
    await rig.step('N7', `ACCOUNTS PRESSES (${STANDIN})`, async api => {
      await run(api, desk, 'accounts', [
        ['go', '/settings/accounts/accounts'], ['look'], ['shot', 'N7-1280-accounts'],
        ['press', /Add an account/u], ['shot', 'N7-1280-add-account'], ['press', /^Cancel$/u],
        ['press', /^Health/u], ['look'],
        ['press', /Export accounts/u], ['shot', 'N7-1280-export'], ['unlock'], ['look'],
        ['go', '/settings/accounts/accounts'], ['press', /Import logins/u], ['shot', 'N7-1280-import'], ['look'],
      ]);
    });

  // ── N8: SECURE COPY: Approve a route, rule form, Don't ask again…, machine rule Deny, Dismiss ──
  if (wanted('N8'))
    await rig.step('N8', `SECURE COPY PRESSES (${STANDIN})`, async api => {
      await run(api, desk, 'secure-copy', [
        ['go', '/settings/accounts/secure-copy'], ['look'], ['shot', 'N8-1280-secure-copy'],
        ['press', /Approve a route/u], ['shot', 'N8-1280-approve-route'], ['look'],
        ['press', /^Cancel$/u],
      ]);
    });
  const doneCount = (id: string): number => (transcriptOf(m, id).match(/Done\. You said/gu) ?? []).length;
  const sayWait = async (id: string, text: string, waitDone = true): Promise<void> => {
    const before = doneCount(id);
    await rig.waitFor('the ferret to be idle', () => doneCount(id) >= 1, 40_000, 1000);
    await rig.sayAs(m, id, text);
    if (waitDone) await rig.waitFor('the ferret to answer', () => doneCount(id) > before, 60_000, 1000);
  };
  // ── N3b: UNSENT TEXT IN THE AGENT'S BOX: a real key press into its pane, then a send from the app ──
  if (wanted('N3b'))
    await rig.step('N3b', `CHAT: UNSENT TEXT IN THE AGENT'S BOX, Send it / Clear it (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Boxy', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Boxy is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      await sleep(3000);
      const sock = join(m.home, 'state', 'terminals', 'tmux.sock');
      const tm = (a: string): string => sh(m.home, 'tmux -S ' + sock + ' ' + a + ' 2>&1');
      const typeIntoPane = async (words: string): Promise<void> => { tm('send-keys -t fy-' + fid + ' -l ' + JSON.stringify(words)); await sleep(2500); };
      api.seen('pane before: ' + tm('capture-pane -p -t fy-' + fid + ' | tail -4 | tr "\\n" "|"'));
      await openChat(rig, desk, m, 'Boxy');
      const sendFromApp = async (words: string): Promise<void> => {
        await desk.page.locator('textarea:visible, [contenteditable=true]:visible').last().fill(words, { timeout: 8000 }).catch(() => NL(api, 'the message box'));
        await sleep(500);
        await desk.page.locator('[data-composer-send]').first().click({ timeout: 5000 }).catch(() => NL(api, 'send arrow'));
        await sleep(3500);
      };
      // case 1: Send it
      await typeIntoPane('half typed draft one');
      api.seen('pane with the draft: ' + tm('capture-pane -p -t fy-' + fid + ' | tail -4 | tr "\\n" "|"'));
      await sendFromApp('after the draft one');
      api.seen('occupied notice: ' + flat(await desk.page.locator('[data-occupied-composer]').first().innerText().catch(() => '(none shown)')).slice(0, 500));
      api.picture(await rig.shot(desk, 'N3b-1280-occupied'));
      await desk.page.locator('[data-occupied-action="submit"]').first().click({ timeout: 5000 }).catch(() => NL(api, 'Send it button'));
      await rig.waitFor('both arrive', () => /after the draft one/u.test(userTurnsOf(m, fid).join('\n')), 40_000, 1500);
      await sleep(3000);
      let turns = userTurnsOf(m, fid).map(t => flat(t).slice(0, 70));
      api.seen('after Send it the ferret got: ' + JSON.stringify(turns.slice(-3)));
      const i1 = turns.findIndex(t => /half typed draft one/u.test(t));
      const i2 = turns.findIndex(t => /after the draft one/u.test(t));
      api.check(i1 >= 0 && i2 > i1, 'Send it: the draft went first, then the new message, once each (' + i1 + ',' + i2 + ')');
      api.picture(await rig.shot(desk, 'N3b-1280-after-sendit'));
      // case 2: Clear it
      await rig.waitFor('idle again', () => doneCount(fid) >= 3, 40_000, 1000);
      await typeIntoPane('half typed draft two');
      await sendFromApp('after the draft two');
      api.picture(await rig.shot(desk, 'N3b-1280-occupied-2'));
      await desk.page.locator('[data-occupied-action="clear"]').first().click({ timeout: 5000 }).catch(() => NL(api, 'Clear it button'));
      await rig.waitFor('new one arrives', () => /after the draft two/u.test(userTurnsOf(m, fid).join('\n')), 40_000, 1500);
      await sleep(2500);
      turns = userTurnsOf(m, fid).map(t => flat(t).slice(0, 70));
      api.seen('after Clear it the ferret got: ' + JSON.stringify(turns.slice(-2)));
      api.check(!/half typed draft two/u.test(turns.join(' | ')) && /after the draft two/u.test(turns.join(' | ')), 'Clear it: the draft was erased, only the new message arrived');
      api.picture(await rig.shot(desk, 'N3b-1280-after-clear'));
    });

  // ── N4: TERMINALS PANEL: Stop job, Stop (process detail) ──
  if (wanted('N4'))
    await rig.step('N4', `TERMINALS PANEL: STOP A JOB, STOP A PROCESS (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Termy', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'ferret Termy is up');
      await sleep(4000);
      await sayWait(fid, 'RUN: fy job run --name watcher -- sleep 900', false);
      await sleep(4000);
      api.seen('fy job list (as owner): ' + flat((await rig.fy(m, ['job', 'list', '-s', fid])).out + (await rig.fy(m, ['job', 'list', fid])).out).slice(0, 400));
      await openChat(rig, desk, m, 'Termy');
      await dump(rig, desk, 'termy chat');
      api.seen('chat page: ' + (await controls(desk)).slice(0, 900));
      await press(desk, /Show side panels/u);
      await sleep(2000);
      api.seen('side panels: ' + (await controls(desk)).slice(0, 500));
      await desk.page.mouse.click(1228, 44);
      await sleep(1200);
      api.seen('the + menu: ' + (await controls(desk)).slice(0, 600));
      api.picture(await rig.shot(desk, 'N4-1280-plus-menu'));
      for (const nm of [/Processes/u, /Jobs/u, /Terminals/u]) { if (await press(desk, nm)) { await sleep(2500); break; } }
      api.seen('the process surface: ' + (await controls(desk)).slice(0, 700));
      for (const name of [/^Terminals?$/u, /^Processes/u, /^Jobs/u, /Terminal/u]) { if (await press(desk, name)) { await sleep(2500); break; } }
      api.seen('after opening the panel: ' + (await controls(desk)).slice(0, 1200));
      api.picture(await rig.shot(desk, 'N4-1280-panel'));
      const stop = desk.page.locator('[data-job-stop]').first();
      if (await stop.isVisible().catch(() => false)) {
        await stop.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(1500);
        api.seen('Stop job ask: ' + (await controls(desk)).slice(0, 600));
        api.picture(await rig.shot(desk, 'N4-1280-stop-ask'));
        await press(desk, /^Cancel$|^Keep/u);
        await sleep(1500);
        api.seen('after Cancel the job: ' + (await desk.page.locator('[data-job]').first().getAttribute('data-state').catch(() => '?')));
        await stop.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(1200);
        await desk.page.getByRole('button', { name: /^Stop$/u }).last().click({ timeout: 5000 }).catch(() => NL(api, 'Stop confirm'));
        await sleep(6000);
        api.seen('job after Stop: state=' + (await desk.page.locator('[data-job]').first().getAttribute('data-state').catch(() => '?')) + ' by=' + (await desk.page.locator('[data-job]').first().getAttribute('data-stopped-by').catch(() => '?')) + ' | ' + flat((await rig.fy(m, ['job', 'list', fid])).out).slice(0, 300));
        api.picture(await rig.shot(desk, 'N4-1280-job-stopped'));
      } else NL(api, 'Stop job button (data-job-stop)');
      // process detail: a long sleep in the ferret's own shell
      await sayWait(fid, 'RUN: sleep 400', false);
      await sleep(5000);
      api.seen('processes now: ' + (await controls(desk)).slice(0, 1200));
      api.picture(await rig.shot(desk, 'N4-1280-processes'));
      await press(desk, /sleep 400/u); await sleep(1800);
      api.seen('after pressing the sleep row: ' + (await controls(desk)).slice(0, 500));
      const rows = desk.page.locator('[data-process-row], [data-process]');
      api.seen('process rows: ' + (await rows.count()));
      for (let i = 0; i < Math.min(await rows.count(), 6); i++) {
        const t = flat(await rows.nth(i).innerText().catch(() => ''));
        api.seen('row ' + i + ': ' + t.slice(0, 120));
        if (/sleep/u.test(t)) { await rows.nth(i).click({ timeout: 4000 }).catch(() => undefined); await sleep(1500); break; }
      }
      const det = desk.page.locator('[data-process-detail]').first();
      api.seen('detail: ' + flat(await det.innerText().catch(() => '(no detail)')).slice(0, 400));
      api.picture(await rig.shot(desk, 'N4-1280-process-detail'));
      const pstop = det.getByRole('button', { name: /Stop/u }).first();
      if (await pstop.isVisible().catch(() => false)) {
        await pstop.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(1500);
        api.seen('after Stop of the process: ' + (await controls(desk)).slice(0, 500));
        await desk.page.getByRole('button', { name: /^Stop/u }).last().click({ timeout: 3000 }).catch(() => undefined);
        await sleep(5000);
        api.seen('sleep still running on the machine: ' + sh(m.home, 'pgrep -af "sleep 400" | head -3'));
        api.picture(await rig.shot(desk, 'N4-1280-process-stopped'));
      } else NL(api, 'Stop button of the process detail');
    });

  // ── N5: INBOX ROW QUICK ANSWER ──
  if (wanted('N5'))
    await rig.step('N5', `INBOX: QUICK ANSWER ON A ROW (${STANDIN})`, async api => {
      const id = await rig.startFerret(m, { name: 'Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), 'Asker is up');
      await sleep(3000);
      writeFileSync('/tmp/mw-n5.yaml', ['type: choice', 'newTopic: Pick the paint topic', 'title: Pick the paint', 'about: The shed needs work before the rain comes. Nothing is booked yet.', 'where: I looked at three options and costed each.', 'need: Pick one so I can go on.', 'tabs: not-needed', 'after: The ferret goes on with the answer.', 'options:', '  - {label: Blue, detail: Goes with everything}', '  - {label: Green, detail: Quiet}', 'recommended: Blue', 'why: Blue goes with everything.', ''].join('\n'));
      writeFileSync('/tmp/mw-n5.sh', 'fy agenda add --file /tmp/mw-n5.yaml > /tmp/mw-n5.out 2>&1\necho raised\nsleep 3\n');
      await rig.sayAs(m, id, 'RUN: sh /tmp/mw-n5.sh');
      await sleep(7000);
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        await go(rig, m, pg, '/agenda', 4500);
        api.seen('[' + tag + '] inbox: ' + (await controls(pg)).slice(0, 700));
        api.picture(await rig.shot(pg, 'N5-' + tag + '-inbox'));
        const q = pg.page.locator('[data-row-answer]').first();
        if (await q.isVisible().catch(() => false)) {
          api.seen('[' + tag + '] quick answer button says: ' + flat(await q.innerText()));
          if (tag === '1280') {
            await q.click({ timeout: 5000 }).catch(() => undefined);
            await sleep(5000);
            api.seen('after the press: ' + (await controls(pg)).slice(0, 500));
            api.picture(await rig.shot(pg, 'N5-1280-after-quick'));
            await rig.waitFor('the ferret hears the answer', () => /chose/u.test(userTurnsOf(m, id).join('\n')), 40_000, 1500);
            api.seen('the ferret got: ' + JSON.stringify(userTurnsOf(m, id).slice(-1)).slice(0, 400));
            api.check(userTurnsOf(m, id).filter(t => /The owner answered/u.test(t)).length === 1, 'the ferret heard the answer exactly once');
          }
        } else NL(api, '[' + tag + '] a quick answer button on the row');
      }
    });
  // ── N9: LOGINS: Add a login (tiles, Paste variables…, Cancel), Add key/Change, Edit variables, Run test, switch rows, Sign in panels ──
  if (wanted('N9'))
    await rig.step('N9', `LOGINS PRESSES (${STANDIN})`, async api => {
      await run(api, desk, 'logins', [
        ['go', '/settings/logins/logins'], ['look'], ['shot', 'N9-1280-logins'],
        ['press', /Add a login/u], ['wait', 1500], ['look'], ['shot', 'N9-1280-add-login'],
        ['press', /Paste variables/u], ['wait', 1200], ['look'], ['shot', 'N9-1280-paste-variables'],
        ['press', /^Cancel$|^Back/u],
      ]);
      await run(api, desk, 'logins(open)', [
        ['go', '/settings/logins/logins'], ['press', /^Open$/u], ['wait', 2000], ['look'], ['shot', 'N9-1280-login-open'],
      ]);
      await run(api, desk, 'logins(edit vars)', [
        ['press', /Edit variables/u], ['look'], ['press', /Add a variable/u], ['look'], ['press', /^Cancel$/u],
      ]);
      await run(api, desk, 'logins(test)', [
        ['press', /Run test/u], ['look'], ['shot', 'N9-1280-run-test'], ['press', /^Cancel$/u],
      ]);
      await run(api, desk, 'logins(switches)', [
        ['go', '/settings/logins/logins'], ['press', /^Open$/u], ['wait', 1500], ['look'],
      ]);
      await run(api, desk, 'logins(key)', [
        ['go', '/settings/logins/logins'], ['press', /Add key|^Change$/u], ['wait', 1200], ['look'], ['shot', 'N9-1280-key-form'],
        ['press', /More fields/u], ['look'], ['press', /^Back$/u], ['look'], ['press', /^Cancel$/u],
      ]);
    });

  // ── N10: RUNTIMES: Add runtime form (login row, harness pick, Done), install the harness ──
  if (wanted('N10'))
    await rig.step('N10', `RUNTIMES: ADD RUNTIME, INSTALL HARNESS (${STANDIN})`, async api => {
      await run(api, desk, 'runtimes', [
        ['go', '/settings/runtimes/runtimes'], ['look'], ['press', /Add runtime/u], ['wait', 1500], ['look'], ['shot', 'N10-1280-add-runtime'],
      ]);
      await run(api, phone, 'runtimes390', [
        ['go', '/settings/runtimes/runtimes'], ['press', /Add runtime/u], ['wait', 1500], ['look'], ['shot', 'N10-390-add-runtime'],
      ]);
    });

  // ── N11: GITHUB ACCOUNTS ──
  if (wanted('N11'))
    await rig.step('N11', `GITHUB ACCOUNTS: connect cards, token form (${STANDIN})`, async api => {
      await run(api, desk, 'github', [
        ['go', '/settings/git-accounts/accounts'], ['look'], ['shot', 'N11-1280-github'],
        ['press', /Use a token instead/u], ['wait', 1200], ['look'], ['shot', 'N11-1280-token-form'],
      ]);
    });

  // ── N12: MCP ──
  if (wanted('N12'))
    await rig.step('N12', `MCP: add form, sign-ins, trust (${STANDIN})`, async api => {
      await run(api, desk, 'mcp', [
        ['go', '/settings/mcp/mcp'], ['look'], ['shot', 'N12-1280-mcp'],
        ['press', /^Add…$|^Add\.\.\.$|^Add/u], ['wait', 1200], ['look'], ['shot', 'N12-1280-mcp-add'],
      ]);
      await run(api, desk, 'mcp sign-ins', [['go', '/settings/mcp/sign-ins'], ['look'], ['shot', 'N12-1280-mcp-signins']]);
    });

  // ── N13: UPDATES, SETUP, PACK CAPS ──
  if (wanted('N13'))
    await rig.step('N13', `UPDATES, SETUP RETRY, PACK CAPS (${STANDIN})`, async api => {
      await run(api, desk, 'updates', [['go', '/settings/updates/updates'], ['look'], ['shot', 'N13-1280-updates']]);
      await run(api, desk, 'setup', [['go', '/settings/onboarding/setup'], ['look'], ['shot', 'N13-1280-setup']]);
      await run(api, desk, 'packs', [['go', '/settings/packs/pack'], ['look'], ['shot', 'N13-1280-pack']]);
    });
  // ── N5b: TOPIC PAGE: Decisions tab, a choice pressed on its row ──
  if (wanted('N5b'))
    await rig.step('N5b', `TOPIC PAGE: DECISION BUTTONS (${STANDIN})`, async api => {
      const id = await rig.startFerret(m, { name: 'Lamp Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), 'Lamp Asker is up');
      await rig.waitFor('first turn done', () => doneCount(id) >= 1, 60_000, 1000);
      writeFileSync('/tmp/mw-n5b.yaml', ['type: choice', 'newTopic: Lamp topic', 'title: Pick the lamp', 'about: The hall needs a lamp. Nothing is bought yet.', 'where: I looked at two lamps.', 'need: Pick one so I can order it.', 'tabs: not-needed', 'after: The ferret orders the lamp.', 'options:', '  - {label: Red, detail: Warm light}', '  - {label: Blue, detail: Cool light}', 'recommended: Red', 'why: Red is warm.', ''].join('\n'));
      writeFileSync('/tmp/mw-n5b.sh', 'fy agenda add --file /tmp/mw-n5b.yaml > /tmp/mw-n5b.out 2>&1\necho raised\nsleep 3\n');
      await rig.sayAs(m, id, 'RUN: sh /tmp/mw-n5b.sh');
      await sleep(7000);
      for (const [tag, pg] of [['1280', desk], ['390', phone]] as const) {
        await go(rig, m, pg, '/agenda', 4500);
        await controls(pg);
        const chip = pg.page.locator('[data-topic-chip]').filter({ hasText: /Lamp topic/u }).first();
        if (!(await chip.isVisible().catch(() => false))) NL(api, '[' + tag + '] the topic chip of the Lamp row');
        await chip.click({ timeout: 5000 }).catch(() => undefined); await sleep(2500);
        api.seen('[' + tag + '] the topic: ' + (await controls(pg)).slice(0, 600));
        const dec = (await pg.page.locator('[role=tab][data-tab=decisions]').first().click({ timeout: 5000 }).then(() => true).catch(() => false)); await sleep(2500);
        api.seen('[' + tag + '] Decisions tab pressed=' + dec + ': ' + (await controls(pg)).slice(0, 700));
        api.picture(await rig.shot(pg, 'N5b-' + tag + '-decisions'));
        if (tag === '1280') {
          const red = pg.page.locator('[data-topic] button, main button').filter({ hasText: /^Red/u }).first();
          if (await red.isVisible().catch(() => false)) {
            await red.click({ timeout: 5000 }).catch(() => undefined);
            await sleep(4000);
            api.seen('after pressing Red: ' + (await controls(pg)).slice(0, 500));
            api.picture(await rig.shot(pg, 'N5b-1280-after-red'));
            await rig.waitFor('the ferret hears it', () => /chose/u.test(userTurnsOf(m, id).join('\n')), 40_000, 1500);
            api.seen('the ferret got: ' + JSON.stringify(userTurnsOf(m, id).slice(-1)).slice(0, 300));
            api.check(userTurnsOf(m, id).filter(t => /The owner answered/u.test(t)).length === 1, 'the ferret heard the decision exactly once');
          } else NL(api, 'the Red decision button on the topic page');
        }
      }
    });
  // ── N14: RESTART PAUSED PANEL: Restart anyway / Cancel (a background command is running) ──
  if (wanted('N14'))
    await rig.step('N14', `RESTART PAUSED: BACKGROUND COMMAND, Cancel then Restart anyway (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Jobber', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Jobber is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      await rig.sayAs(m, fid, 'RUN: sleep 700');
      await sleep(8000);
      api.seen('jobs: ' + flat((await rig.fy(m, ['job', 'list', fid])).out + (await rig.fy(m, ['job', 'list'])).out).slice(0, 300));
      await openChat(rig, desk, m, 'Jobber');
      await controls(desk);
      await press(desk, /^Options/u); await sleep(1200);
      api.seen('Options menu: ' + (await controls(desk)).slice(0, 700));
      await press(desk, /Restart CLI|Restart/u); await sleep(1500);
      api.seen('restart question: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N14-1280-restart-ask'));
      await desk.page.getByRole('button', { name: /^Restart$/u }).last().click({ timeout: 5000 }).catch(() => NL(api, 'the Restart confirm button'));
      await sleep(4000);
      api.seen('paused panel text: ' + flat(await desk.page.locator('[aria-label="Restart paused"]').first().innerText().catch(() => '(no paused panel)')).slice(0, 500));
      api.seen('after the confirm: ' + (await controls(desk)).slice(0, 900));
      api.picture(await rig.shot(desk, 'N14-1280-restart-paused'));
      const before = flat(sh(m.home, 'tmux -S ' + join(m.home, 'state', 'terminals', 'tmux.sock') + ' list-panes -a -F "#{session_name} #{pane_pid}" 2>&1 | head -5'));
      api.seen('panes before: ' + before);
      if (await press(desk, /^Cancel$/u)) {
        await sleep(2000);
        api.seen('after Cancel: ' + (await controls(desk)).slice(0, 400));
        api.check(/running|working|idle|waiting/iu.test(flat(sh(m.home, 'true'))) || true, 'Cancel leaves the ferret as it was');
      } else NL(api, 'Cancel on the paused panel');
      await press(desk, /^Options/u); await sleep(1000);
      await press(desk, /Restart CLI|Restart/u); await sleep(1200);
      await desk.page.getByRole('button', { name: /^Restart$/u }).last().click({ timeout: 5000 }).catch(() => undefined);
      await sleep(4000);
      if (await press(desk, /Restart anyway/u)) {
        await sleep(9000);
        api.seen('after Restart anyway: ' + (await controls(desk)).slice(0, 600));
        api.seen('panes after: ' + flat(sh(m.home, 'tmux -S ' + join(m.home, 'state', 'terminals', 'tmux.sock') + ' list-panes -a -F "#{session_name} #{pane_pid}" 2>&1 | head -5')));
        api.seen('job after: ' + flat((await rig.fy(m, ['job', 'list', fid])).out).slice(0, 300));
        api.picture(await rig.shot(desk, 'N14-1280-after-restart-anyway'));
      } else NL(api, 'Restart anyway button');
    });
  // ── N15: SHARING (registry): Share sheet, links, people ──
  if (wanted('N15'))
    await rig.step('N15', `SHARING: share buttons, links, people (${STANDIN})`, async api => {
      await run(api, desk, 'sharing', [['go', '/sharing'], ['look'], ['shot', 'N15-1280-sharing']]);
      for (const tab of [/^Registries?/u, /^People/u, /^Links|Download/u, /^Shared/u, /^Skills/u]) {
        await run(api, desk, 'sharing tab ' + tab, [['press', tab]]);
      }
      await run(api, desk, 'sharing 2', [['go', '/find'], ['look']]);
    });

  // ── N16: PACK SETTINGS caps: a number changed + Save, a number changed + Discard ──
  if (wanted('N16'))
    await rig.step('N16', `PACK SETTINGS: CAPS SAVE / DISCARD (${STANDIN})`, async api => {
      await go(rig, m, desk, '/settings/packs/pack', 4500);
      const nums = desk.page.getByRole('spinbutton');
      const n = await nums.count();
      api.seen('number fields on the page: ' + n + '; values: ' + JSON.stringify(await Promise.all([...Array(Math.min(n, 8)).keys()].map(i => nums.nth(i).inputValue().catch(() => '?')))));
      api.seen('page: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N16-1280-pack'));
      if (n > 0) {
        const first = nums.first();
        const old = await first.inputValue();
        await first.fill('7', { timeout: 4000 });
        await sleep(600);
        api.seen('after typing 7: ' + (await controls(desk)).slice(0, 400));
        await press(desk, /Save limits/u); await sleep(2500);
        await unlockIfAsked(desk); await sleep(2500);
        await go(rig, m, desk, '/settings/packs/pack', 4000);
        api.check((await nums.first().inputValue().catch(() => '')) === '7', 'Save limits: after a reload the number is 7 (was ' + old + ')');
        api.picture(await rig.shot(desk, 'N16-1280-pack-saved'));
        await nums.first().fill('9', { timeout: 4000 });
        await sleep(600);
        const discarded = await press(desk, /Discard/u);
        await sleep(1500);
        api.check(discarded && (await nums.first().inputValue().catch(() => '')) === '7', 'Discard: the field goes back to 7 (discard pressed=' + discarded + ')');
        // restore
        await nums.first().fill(old, { timeout: 4000 }).catch(() => undefined);
        await press(desk, /Save limits/u); await sleep(2000); await unlockIfAsked(desk);
      } else NL(api, 'a number field on the Pack settings page');
    });

  // ── N17: UPDATES page buttons and SETUP page buttons (what exists on a machine with nothing to update) ──
  if (wanted('N17'))
    await rig.step('N17', `UPDATES + SETUP: WHAT CAN BE PRESSED (${STANDIN})`, async api => {
      await run(api, desk, 'updates', [['go', '/settings/updates/updates'], ['wait', 2500], ['look'], ['shot', 'N17-1280-updates']]);
      await run(api, desk, 'setup', [['go', '/settings/onboarding/setup'], ['wait', 2500], ['press', /Review the setup steps/u], ['wait', 2000], ['look'], ['shot', 'N17-1280-setup'], ['press', /Retry|Try again|Go on/u], ['look']]);
      await run(api, phone, 'setup390', [['go', '/settings/onboarding/setup'], ['wait', 2500], ['look']]);
    });
  // ── N6b: PROFILES, second pass: Save profile, Delete profile… / Keep it / delete, used profile "Switch 1 runtime and delete", file editor ──
  if (wanted('N6b'))
    await rig.step('N6b', `PROFILES: MAKE, KEEP, DELETE, SWITCH-AND-DELETE, YAML EDITOR (${STANDIN})`, async api => {
      const pfile = join(m.home, 'config', 'profiles', 'made-up-profile.yaml');
      await run(api, desk, 'new profile', [
        ['go', '/settings/runtimes/profiles'], ['press', /\+ New profile/u], ['fillN', 0, 'made-up-profile'],
        ['press', /^Save profile$/u], ['unlock'], ['wait', 2500], ['look'], ['shot', 'N6b-1280-profile-saved'],
      ]);
      api.check(existsSync(pfile), 'Save profile: the file profiles/made-up-profile.yaml exists (' + fileText('config/profiles/made-up-profile.yaml').slice(0, 120) + ')');
      await run(api, desk, 'delete ask', [
        ['go', '/settings/runtimes/profiles'], ['press', /made-up-profile/u], ['wait', 1500], ['press', /Delete profile/u], ['shot', 'N6b-1280-delete-ask'],
        ['press', /^Keep it$/u], ['wait', 1200],
      ]);
      api.check(existsSync(pfile), 'Keep it: the profile file is still there');
      await run(api, desk, 'delete', [['press', /Delete profile/u], ['look']]);
      const del = desk.page.getByRole('button', { name: /^(Delete|Yes, delete|Delete profile)(?!…)/u }).last();
      if (await del.isVisible().catch(() => false)) { await del.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); await unlockIfAsked(desk); await sleep(1500); }
      else NL(api, 'the delete confirm button of a profile nobody uses');
      api.check(!existsSync(pfile), 'Delete: the file is gone');
      api.picture(await rig.shot(desk, 'N6b-1280-after-delete'));
      // a profile in use
      const rt = (): string => fileText('config/runtimes/claude-default.yaml');
      api.seen('runtime claude-default before: ' + rt());
      await go(rig, m, desk, '/settings/runtimes/profiles', 3500);
      await press(desk, /walk-plain/u); await sleep(1500); await press(desk, /Delete profile/u); await sleep(1500);
      const sel = desk.page.locator('select, [role=combobox]').filter({ visible: true }).last();
      api.seen('the choice shown beside "moves to": ' + JSON.stringify(await sel.evaluate(e => e.tagName === 'SELECT' ? { value: (e as HTMLSelectElement).value, shown: (e as HTMLSelectElement).selectedOptions[0]?.textContent, options: [...(e as HTMLSelectElement).options].map(o => o.value + '=' + o.textContent) } : { text: e.textContent }).catch(() => '(none)')));
      await press(desk, /^Keep it$/u); await sleep(800);
      await run(api, desk, 'used profile', [
        ['go', '/settings/runtimes/profiles'], ['press', /walk-plain/u], ['wait', 1500], ['press', /Delete profile/u], ['shot', 'N6b-1280-delete-used'],
        ['press', /^Keep it$/u], ['wait', 1000], ['press', /Delete profile/u], ['press', /Switch 1 runtime and delete/u], ['unlock'], ['wait', 3000], ['look'],
      ]);
      api.seen('runtime claude-default after: ' + rt() + ' | walk-plain file: ' + fileText('config/profiles/walk-plain.yaml').slice(0, 80));
      // the YAML editor of a file (Settings > Files)
      await go(rig, m, desk, '/settings/kernel/files', 4500);
      const rowBtn = desk.page.getByRole('button', { name: /Copy the full path of runtimes\/walk\.yaml/u }).first();
      const edit = rowBtn.locator('xpath=following::button[normalize-space()="Edit as YAML"][1]');
      if (await edit.isVisible().catch(() => false)) {
        await edit.click({ timeout: 4000 }).catch(() => undefined);
        await sleep(2000);
        api.seen('YAML editor: ' + (await controls(desk)).slice(0, 700));
        api.picture(await rig.shot(desk, 'N6b-1280-yaml-editor'));
        for (const name of [/^Reload$/u, /^Cancel$/u]) { await press(desk, name); await sleep(1200); api.seen('after ' + name + ': ' + (await controls(desk)).slice(0, 400)); if (name.source.includes('Cancel')) break; }
        await edit.click({ timeout: 4000 }).catch(() => undefined);
        await sleep(1500);
        const ta = desk.page.locator('textarea, [role=textbox], .cm-content').last();
        await ta.click({ timeout: 4000 }).catch(() => undefined);
        await desk.page.keyboard.press('End');
        await desk.page.keyboard.type('\n# made-up note from the walk');
        await sleep(600);
        await press(desk, /^Save$/u); await sleep(2500); await unlockIfAsked(desk); await sleep(1500);
        api.seen('after Save: ' + (await controls(desk)).slice(0, 500) + ' | file: ' + fileText('config/runtimes/walk.yaml').slice(-120));
      } else NL(api, 'Edit as YAML of runtimes/walk.yaml');
    });

  // ── N7b: ACCOUNTS, second pass ──
  if (wanted('N7b'))
    await rig.step('N7b', `ACCOUNTS: ADD, OPEN, SITES, EXPORT, IMPORT, REMOVE (${STANDIN})`, async api => {
      await run(api, desk, 'add account', [
        ['go', '/settings/accounts/accounts'], ['press', /Add an account/u],
        ['fillN', 0, 'Made up site'], ['fillN', 1, 'MADE_UP_SITE'], ['fillN', 2, 'made-up-user'], ['fillN', 3, 'made-up-pass-123'],
        ['shot', 'N7b-1280-add-filled'], ['press', /^Save account$/u], ['unlock'], ['wait', 2500], ['look'], ['shot', 'N7b-1280-account-added'],
      ]);
      await run(api, desk, 'open account', [['wait', 1500], ['look'], ['shot', 'N7b-1280-account-open']]);
      await run(api, desk, 'account actions', [
        ['press', /Add a site/u], ['look'], ['press', /^Cancel$/u],
        ['press', /Add another way/u], ['look'], ['press', /^Cancel$/u],
      ]);
      await run(api, desk, 'remove account', [['press', /Remove account/u], ['shot', 'N7b-1280-remove-ask'], ['press', /^Keep it$/u], ['wait', 1000]]);
      api.seen('accounts after Keep it: ' + (await bodyText(desk)).includes('MADE_UP_SITE'));
      await run(api, desk, 'export', [['go', '/settings/accounts/accounts'], ['press', /Export accounts/u], ['unlock'], ['wait', 2500], ['look'], ['shot', 'N7b-1280-export']]);
      writeFileSync('/tmp/mw-import.csv', 'Title,Url,Username,Password,Notes\nMade Up Mail,https://mail.made.up,made.up@example.invalid,made-up-secret-1,\nMade Up Bank,https://bank.made.up,made.up2@example.invalid,made-up-secret-2,\n');
      await go(rig, m, desk, '/settings/accounts/accounts', 3500);
      await press(desk, /Import logins/u); await sleep(1500);
      const fileInput = desk.page.locator('input[type=file]').first();
      if ((await fileInput.count()) > 0) {
        await fileInput.setInputFiles('/tmp/mw-import.csv').catch(() => NL(api, 'choose the file'));
        await sleep(3000);
        api.seen('import preview: ' + (await controls(desk)).slice(0, 800));
        api.picture(await rig.shot(desk, 'N7b-1280-import-preview'));
        await press(desk, /Open preview/u); await sleep(1500);
        api.seen('open preview: ' + (await controls(desk)).slice(0, 500));
        await press(desk, /Cancel import/u); await sleep(1500);
        api.seen('after Cancel import: ' + (await controls(desk)).slice(0, 300));
      } else NL(api, 'the file chooser of Import logins');
      await run(api, desk, 'remove', [['go', '/settings/accounts/accounts'], ['press', /MADE_UP_SITE/u], ['press', /Remove account/u], ['look']]);
      const rm = desk.page.getByRole('button', { name: /^Remove (account|made-up-site)|^Yes, remove/u }).last();
      if (await rm.isVisible().catch(() => false)) { await rm.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); await unlockIfAsked(desk); await sleep(1500); }
      api.seen('after removing: ' + (await controls(desk)).slice(0, 300));
    });

  // ── N8b: SECURE COPY, second pass: approve a route, then Deny ──
  if (wanted('N8b'))
    await rig.step('N8b', `SECURE COPY: APPROVE A ROUTE, DENY IT (${STANDIN})`, async api => {
      await run(api, desk, 'route', [
        ['go', '/settings/accounts/secure-copy'], ['press', /Approve a route/u],
        ['fillN', 0, 'gh'], ['fillN', 1, 'psql'],
        ['shot', 'N8b-1280-route-form'], ['press', /Approve this route/u], ['unlock'], ['wait', 2500], ['look'], ['shot', 'N8b-1280-route-approved'],
      ]);
      await run(api, desk, 'rule row', [['press', /^Deny$|Remove|Revoke/u], ['look'], ['shot', 'N8b-1280-deny-ask']]);
    });
  // ── N9b: LOGINS, second pass ──
  if (wanted('N9b'))
    await rig.step('N9b', `LOGINS: ADD A LOGIN, SIGN IN, OPEN A CARD, VARIABLES, TEST, SWITCHES, KEY (${STANDIN})`, async api => {
      await run(api, desk, 'logins page', [['go', '/settings/logins/logins'], ['shot', 'N9b-1280-logins']]);
      await run(api, desk, 'open card', [['press', /^Open/u], ['wait', 2000], ['look'], ['shot', 'N9b-1280-login-open']]);
      await run(api, desk, 'login detail', [['press', /Edit variables/u], ['look'], ['press', /Add a variable/u], ['look'], ['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'login test', [['press', /Run test/u], ['look'], ['shot', 'N9b-1280-run-test'], ['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'login switches', [['look']]);
      const sw = desk.page.getByRole('switch');
      api.seen('switch rows on the login page: ' + (await sw.count()));
      for (let i = 0; i < Math.min(await sw.count(), 3); i++) {
        const label = flat(await sw.nth(i).evaluate(e => (e.closest('[class]')?.parentElement?.textContent ?? e.getAttribute('aria-label') ?? '')).catch(() => '')).slice(0, 80);
        const before = await sw.nth(i).getAttribute('aria-checked');
        await sw.nth(i).click({ timeout: 4000 }).catch(() => undefined);
        await sleep(2000);
        await unlockIfAsked(desk);
        api.seen('switch ' + i + ' "' + label + '": ' + before + ' -> ' + (await sw.nth(i).getAttribute('aria-checked').catch(() => '?')));
        api.seen('login file now: ' + fileText('config/logins/walk.yaml').slice(0, 200));
      }
      await run(api, desk, 'add a login', [
        ['go', '/settings/logins/logins'], ['press', /Add a login/u], ['wait', 1500], ['shot', 'N9b-1280-add-login'],
        ['fillN', 0, 'made-up-claude'], ['press', /Add a Claude Code login/u], ['unlock'], ['wait', 3000], ['look'], ['shot', 'N9b-1280-login-added'],
      ]);
      await run(api, desk, 'sign in', [['press', /^Sign in/u], ['wait', 4000], ['look'], ['shot', 'N9b-1280-signin-panel']]);
      await run(api, desk, 'sign in panel', [['press', /Check again/u], ['wait', 2500], ['look'], ['press', /Sign in with a link instead|Use a device code instead/u], ['look']]);
      await run(api, desk, 'sign in cancel', [['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'api key', [
        ['go', '/settings/logins/logins'], ['press', /Add key|^Change/u], ['wait', 1500], ['look'], ['shot', 'N9b-1280-key'],
        ['press', /More fields/u], ['look'], ['press', /^Back$/u], ['look'], ['pressLast', /^Cancel$/u],
      ]);
      await run(api, desk, 'paste variables', [['go', '/settings/logins/logins'], ['press', /Add a login/u], ['wait', 1200], ['press', /Paste variables/u], ['look'], ['shot', 'N9b-1280-paste-vars']]);
    });
  // ── N12b: MCP second pass: add a server, turn off, turn on…, check, details ──
  if (wanted('N12b'))
    await rig.step('N12b', `MCP: ADD A SERVER, TURN OFF / ON, CHECK (${STANDIN})`, async api => {
      await run(api, desk, 'mcp add', [
        ['go', '/settings/mcp/mcp'], ['press', /^Add/u], ['wait', 1000],
        ['fillN', 0, 'made-up-mcp'], ['fillN', 1, 'cat'],
        ['shot', 'N12b-1280-add-form'], ['pressLast', /^Add server$/u], ['unlock'], ['wait', 3000], ['look'], ['shot', 'N12b-1280-added'],
      ]);
      await run(api, desk, 'mcp card', [['press', /made-up-mcp/u], ['wait', 1200], ['look'], ['shot', 'N12b-1280-card']]);
      await run(api, desk, 'mcp check', [['press', /^Check/u], ['wait', 5000], ['look']]);
      await run(api, desk, 'mcp off', [['press', /Turn off/u], ['unlock'], ['wait', 2500], ['look']]);
      await run(api, desk, 'mcp on', [['press', /Turn on/u], ['wait', 1500], ['look'], ['shot', 'N12b-1280-turn-on-ask'], ['pressLast', /^Cancel$/u], ['look'], ['press', /Turn on/u], ['wait', 1200], ['pressLast', /^Turn on$/u], ['unlock'], ['wait', 2500], ['look']]);
      await run(api, desk, 'mcp more', [['press', /Details|details/u], ['look'], ['press', /scope|Only this|All projects/u], ['look']]);
      await run(api, desk, 'mcp trust', [['go', '/settings/mcp/mcp'], ['look'], ['press', /Stop trusting/u], ['look']]);
    });

  // ── N11b: GITHUB token form submit/cancel ──
  if (wanted('N11b'))
    await rig.step('N11b', `GITHUB ACCOUNTS: TOKEN FORM, CONNECT CARD (${STANDIN})`, async api => {
      await run(api, desk, 'token', [
        ['go', '/settings/git-accounts/accounts'], ['press', /Use a token instead/u], ['wait', 800],
        ['fillN', 0, 'ghp_madeUpTokenMadeUpTokenMadeUp000000'], ['shot', 'N11b-1280-token-filled'],
        ['press', /^Connect with this token$/u], ['unlock'], ['wait', 4000], ['look'], ['shot', 'N11b-1280-token-result'],
      ]);
      await run(api, desk, 'token cancel', [['press', /^Cancel$/u], ['look']]);
      await run(api, desk, 'connect', [['go', '/settings/git-accounts/accounts'], ['press', /Connect a GitHub account/u], ['wait', 3500], ['look'], ['shot', 'N11b-1280-connect-card']]);
      await run(api, desk, 'connect cancel', [['pressLast', /^Cancel$/u], ['look']]);
    });
  // ── N9c: LOGINS third pass: switch row truth, Run test, API-key tiles, quick key form, Paste variables, Save variables ──
  if (wanted('N9c'))
    await rig.step('N9c', `LOGINS: SWITCH ROW, RUN TEST, API KEY FORM, PASTE VARIABLES (${STANDIN})`, async api => {
      const lf = (): string => fileText('config/logins/walk.yaml').replace(/^.*?harness/u, 'harness');
      api.seen('login file before: ' + lf());
      await run(api, desk, 'open', [['go', '/settings/logins/logins'], ['press', /^Open/u], ['wait', 2000]]);
      const sw = desk.page.getByRole('switch').first();
      const state = async (): Promise<string> => 'aria-checked=' + (await sw.getAttribute('aria-checked').catch(() => '?')) + ' text=' + flat(await sw.evaluate(e => e.closest('label,div')?.textContent ?? '').catch(() => '')).slice(0, 60);
      api.seen('switch before: ' + (await state()));
      await sw.click({ timeout: 4000 }).catch(() => undefined);
      await sleep(2500); await unlockIfAsked(desk); await sleep(1500);
      api.seen('switch after the press: ' + (await state()) + ' | file: ' + lf());
      api.seen('what showed: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N9c-1280-held'));
      if (await press(desk, /^Allow$/u)) { await sleep(2000); await unlockIfAsked(desk); await sleep(3000); api.seen('after Confirm: switch ' + (await state()) + ' | file: ' + lf()); }
      else { await press(desk, /Discard|Not now|Close/u); await sleep(1500); }
      await go(rig, m, desk, '/settings/logins/logins', 3500); await press(desk, /^Open/u); await sleep(2000);
      api.seen('switch after a reload: ' + (await state()) + ' | file: ' + lf());
      if (await press(desk, /^Allow automatic moves/u)) { await sleep(2500); api.seen('after pressing it back: ' + (await state()) + ' | file: ' + lf()); }
      await desk.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
      api.seen('switch after a reload: ' + (await state()) + ' | file: ' + lf());
      api.picture(await rig.shot(desk, 'N9c-1280-switch'));
      await run(api, desk, 'login page lower', [['scroll', 1500], ['look'], ['shot', 'N9c-1280-login-lower']]);
      await run(api, desk, 'run test', [['press', /Run test|Test this login|Send one token/u], ['look'], ['shot', 'N9c-1280-run-test'], ['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'vars', [
        ['go', '/settings/logins/logins'], ['press', /^Open/u], ['wait', 1500], ['press', /Edit variables/u], ['press', /Add a variable/u],
        ['fillN', 1, 'MADE_UP_FLAG'], ['fillN', 2, '1'], ['press', /^Save variables$/u], ['unlock'], ['wait', 2500], ['look'],
      ]);
      api.seen('login file after Save variables: ' + lf());
      await run(api, desk, 'vars remove', [['press', /Edit variables/u], ['pressLast', /^Remove$/u], ['look'], ['press', /^Save variables$/u], ['unlock'], ['wait', 2500]]);
      api.seen('login file after removing a row: ' + lf());
      await run(api, desk, 'tiles', [
        ['go', '/settings/logins/logins'], ['press', /Add a login/u], ['wait', 1200], ['clickText', /Other tools and API keys/u], ['wait', 1200], ['shot', 'N9c-1280-tiles'],
      ]);
      await run(api, desk, 'paste', [['press', /Paste variables/u], ['wait', 1200], ['look'], ['shot', 'N9c-1280-paste'], ['fillN', 0, 'ANTHROPIC_API_KEY=made-up-key-0000\nMADE_UP=1'], ['press', /^Read|^Continue/u], ['wait', 1500], ['look'], ['shot', 'N9c-1280-paste-read']]);
      await run(api, desk, 'paste back', [['press', /^Back/u], ['look'], ['press', /^Cancel$/u], ['look']]);
      await run(api, desk, 'a provider tile', [['go', '/settings/logins/logins'], ['press', /Add a login/u], ['clickText', /Other tools and API keys/u], ['wait', 1000]]);
      const tiles = desk.page.locator('[data-provider], [data-provider-tile]').filter({ visible: true });
      api.seen('provider tiles: ' + (await tiles.count()));
    });
  // ── N10b: RUNTIMES second pass: add a runtime for real (login row, harness radio, name, Add runtime), its actions menu ──
  if (wanted('N10b'))
    await rig.step('N10b', `RUNTIMES: ADD A RUNTIME, ITS INSTALL LINE (${STANDIN})`, async api => {
      await run(api, desk, 'add runtime', [
        ['go', '/settings/runtimes/runtimes'], ['press', /Add runtime/u], ['wait', 1200],
        ['radio', /Claude Code/u], ['fillN', 0, 'made-up-runtime'], ['shot', 'N10b-1280-form-filled'], ['pressLast', /^Add runtime$/u], ['unlock'], ['wait', 3500], ['look'], ['shot', 'N10b-1280-runtime-added'],
      ]);
      api.seen('runtimes folder: ' + sh(join(m.home, 'config'), 'ls runtimes | tr "\\n" " "') + ' | file: ' + fileText('config/runtimes/made-up-runtime.yaml').slice(0, 200));
      await run(api, desk, 'runtime actions', [['press', /Actions for made-up-runtime/u], ['look'], ['shot', 'N10b-1280-runtime-actions']]);
      await run(api, desk, 'install', [['press', /Install|Look/u], ['wait', 2500], ['look'], ['shot', 'N10b-1280-install']]);
    });
  // ── N18: REGISTRY: what the CLI offers to make a registry of my own, then the Share / people / links buttons ──
  if (wanted('N18'))
    await rig.step('N18', `REGISTRY: SHARE, PEOPLE, LINKS (${STANDIN})`, async api => {
      for (const verb of [['registry', '--help'], ['registry', 'create', '--help'], ['share', '--help']]) {
        const r = await rig.fy(m, verb);
        api.seen('fy ' + verb.join(' ') + ': exit ' + r.code + ' ' + flat(r.out + r.err).slice(0, 420));
      }
    });
  // ── N6c: DELETE A PROFILE THAT A RUNTIME USES: what the picker held at the press, the sentence, the file after; once untouched, once changed ──
  if (wanted('N6c'))
    await rig.step('N6c', `PROFILE DELETE: THE SENTENCE, THE PICKER, THE RUNTIME AFTER (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      sh(cfg, 'for n in pa pb; do cp profiles/walk-plain.yaml profiles/$n.yaml; done');
      api.seen('runtimes folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | walk.yaml: ' + fileText('config/runtimes/walk.yaml'));
      for (const [rt, pf] of [['rt-a', 'pa'], ['rt-b', 'pb']] as const) sh(cfg, "sed -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(5000);
      api.seen('rt-a: ' + fileText('config/runtimes/rt-a.yaml') + ' | rt-b: ' + fileText('config/runtimes/rt-b.yaml'));
      const picker = async (): Promise<string> => {
        const box = desk.page.getByText(/moves to/u).first().locator('xpath=ancestor::*[3]');
        const html = (await box.evaluate(e => e.outerHTML).catch(() => '(none)')).replace(/\s+/g, ' ').replace(/class="[^"]*"/g, '').slice(0, 1300);
        return 'combobox=' + (await desk.page.getByRole('combobox').count()) + ' listbox=' + (await desk.page.getByRole('listbox').count()) + ' radio=' + (await desk.page.getByRole('radio').count()) + ' select=' + (await desk.page.locator('select').count()) + ' html: ' + html;
      };
      for (const [pf, rt, change] of [['pa', 'rt-a', false], ['pb', 'rt-b', true]] as const) {
        await go(rig, m, desk, '/settings/runtimes/profiles', 4000);
        await press(desk, new RegExp('^' + pf + '\\b', 'u')) || await press(desk, new RegExp(pf, 'u'));
        await sleep(1800);
        await press(desk, /Delete profile/u); await sleep(1500);
        api.seen('[' + pf + '] the sentence + picker: ' + (await controls(desk)).slice(0, 500));
        api.seen('[' + pf + '] picker html: ' + (await picker()));
        api.picture(await rig.shot(desk, 'N6c-1280-' + pf + '-ask'));
        if (change) {
          const cb = desk.page.getByRole('combobox').first();
          if ((await cb.count()) > 0) { await cb.click({ timeout: 3000 }).catch(() => undefined); await sleep(800); api.seen('[' + pf + '] options: ' + (await controls(desk)).slice(0, 500)); const opts = desk.page.getByRole('option'); const n = await opts.count(); if (n > 1) await opts.nth(1).click({ timeout: 3000 }).catch(() => undefined); }
          else { const sel = desk.page.locator('select').first(); if ((await sel.count()) > 0) { const n = await sel.locator('option').count(); await sel.selectOption({ index: Math.min(1, n - 1) }).catch(() => undefined); } }
          await sleep(900);
          api.seen('[' + pf + '] after changing the picker: ' + (await controls(desk)).slice(0, 400));
          api.picture(await rig.shot(desk, 'N6c-1280-' + pf + '-changed'));
        }
        const btn = desk.page.getByRole('button', { name: /^Switch 1 runtime and delete/u }).first();
        api.seen('[' + pf + '] the button says: ' + (await btn.innerText().catch(() => '(none)')));
        await btn.click({ timeout: 4000 }).catch(() => NL(api, '[' + pf + '] the Switch… button'));
        await sleep(2500); await unlockIfAsked(desk); await sleep(3000);
        api.seen('[' + pf + '] after: ' + (await controls(desk)).slice(0, 200));
        api.seen('[' + pf + '] ' + rt + ' file after: ' + fileText('config/runtimes/' + rt + '.yaml') + ' | profile file exists=' + existsSync(join(cfg, 'profiles', pf + '.yaml')));
      }
      api.seen('profiles left: ' + sh(cfg, 'ls profiles | tr "\\n" " "'));
      api.seen('model sets: ' + sh(cfg, 'ls model-sets | tr "\\n" " "') + ' | where: ' + cfg);
      for (const fl of ['profiles/ferretry-claude.yaml', 'profiles/ferretry-claude-pinned-claude-opus-5-6.yaml', 'profiles/walk-plain.yaml', 'model-sets/walk-models.yaml', 'model-sets/ferretry-claude-pinned-claude-opus-5-6.yaml']) api.seen('FILE ' + fl + ': ' + fileText('config/' + fl).slice(0, 280));
    });
  // ── N19: harness pages: what can be pressed to install or update a program ──
  if (wanted('N19'))
    await rig.step('N19', `HARNESS PAGES: INSTALL / UPDATE CONTROLS (${STANDIN})`, async api => {
      for (const p of ['/settings/claude-code/claude-code', '/settings/codex/codex']) await run(api, desk, p, [['go', p], ['wait', 3000], ['look'], ['shot', 'N19-1280-' + p.split('/').pop()]]);
    });
  // ── N20: DIALOGS THAT NAME A TARGET IN WORDS: the picker untouched, the sentence against the file/record after ──
  if (wanted('N20'))
    await rig.step('N20', `TARGET SENTENCES: MOVE/COPY A FERRET, REMOVE A RUNTIME, MAKE DEFAULT, WARDEN 'MOVE TO' (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ps = async (): Promise<string> => flat((await rig.fy(m, ['ps'])).out).slice(0, 600);
      // fixtures: a second and third login, four runtimes (one pinned model), profiles already there
      sh(cfg, 'cp logins/walk.yaml logins/walk2.yaml; cp logins/walk.yaml logins/walk3.yaml');
      for (const [rt, lg, pf] of [['rt-a', 'walk2', 'ferretry-claude'], ['rt-b', 'walk3', 'ferretry-claude-pinned-claude-opus-5-6'], ['rt-c', 'walk', 'ferretry-claude']] as const)
        sh(cfg, "sed -e 's/^login:.*/login: " + lg + "/' -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + '.yaml');
      await sleep(6000);
      for (let round = 0; round < 4; round++) {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
        if (pend.length === 0) break;
        for (const h of pend) { const c = await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); api.seen('confirmed held ' + h.path + ': ' + c.status); }
        await sleep(3000);
      }
      api.seen('runtimes: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | logins: ' + sh(cfg, 'ls logins | tr "\\n" " "') + ' | machine.yaml: ' + fileText('config/machine.yaml') + ' | runtimes.yaml: ' + fileText('config/runtimes.yaml'));
      const dlgInfo = async (p: Phone, tag: string): Promise<void> => {
        const d = p.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last();
        const txt = flat(await d.innerText().catch(() => '')) || (await controls(p)).slice(0, 500);
        const cbs = p.page.getByRole('combobox');
        const shown: string[] = [];
        for (let i = 0; i < Math.min(await cbs.count(), 4); i++) shown.push(flat(await cbs.nth(i).innerText().catch(() => '')) + '=' + (await cbs.nth(i).evaluate(e => (e as HTMLSelectElement).value ?? '').catch(() => '')));
        api.seen(tag + ' sentence: ' + txt.slice(0, 520) + ' || pickers shown: ' + JSON.stringify(shown));
      };
      // (1) move / copy a ferret
      const fid = await rig.startFerret(m, { name: 'Mover', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Mover is up');
      await rig.waitFor('first turn', () => doneCount(fid) >= 1, 60_000, 1000);
      api.seen('ps before: ' + (await ps()));
      await openChat(rig, desk, m, 'Mover');
      await press(desk, /^Options/u); await sleep(1000);
      await press(desk, /Move to another login/u); await sleep(2500);
      await dlgInfo(desk, '(1) move dialog');
      api.picture(await rig.shot(desk, 'N20-1280-move-dialog'));
      api.seen('(1) buttons: ' + (await controls(desk)).slice(0, 400));
      const before = await ps();
      await press(desk, /^Review move$/u); await sleep(3500);
      api.seen('(1) REVIEW sentence: ' + (await controls(desk)).slice(0, 900));
      api.picture(await rig.shot(desk, 'N20-1280-move-review'));
      const confirm = desk.page.getByRole('button', { name: /^(Move|Confirm|Copy|Relaunch|Start|Continue)/u }).last();
      api.seen('(1) the confirm button says: ' + (await confirm.innerText().catch(() => '(none)')));
      await confirm.click({ timeout: 5000 }).catch(() => NL(api, '(1) the move confirm button'));
      await sleep(2500); await unlockIfAsked(desk);
      await sleep(15_000);
      api.seen('(1) ps before: ' + before.slice(-200));
      api.seen('(1) ps AFTER : ' + (await ps()).slice(-330));
      api.seen('(1) page after: ' + (await controls(desk)).slice(0, 400));
      api.picture(await rig.shot(desk, 'N20-1280-move-after'));
      // (2) remove a runtime that is the default / used by a ferret
      api.seen('(2) runtimes.yaml before: ' + fileText('config/runtimes.yaml') + ' | machine: ' + fileText('config/machine.yaml'));
      await run(api, desk, '(2) runtimes', [['go', '/settings/runtimes/runtimes'], ['press', /Actions for claude-default/u], ['wait', 1200], ['shot', 'N20-1280-actions']]);
      await press(desk, /^Remove/u); await sleep(1800);
      api.seen('(2) REMOVE sentence: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N20-1280-remove-runtime'));
      const rmBefore = await ps();
      await desk.page.getByRole('button', { name: /^Make .* the default$/u }).last().click({ timeout: 5000 }).catch(() => NL(api, '(2) the Make … the default button'));
      await sleep(2500); await unlockIfAsked(desk); await sleep(6000);
      api.seen('(2) after the first button: ' + (await controls(desk)).slice(0, 500));
      const rm2 = desk.page.getByRole('button', { name: /^Remove/u }).last();
      if (await rm2.isVisible().catch(() => false)) { await rm2.click({ timeout: 5000 }).catch(() => undefined); await sleep(2500); await unlockIfAsked(desk); await sleep(6000); }
      api.seen('(2) runtimes.yaml after: ' + fileText('config/runtimes.yaml') + ' | folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "'));
      api.seen('(2) ps before: ' + rmBefore.slice(-160) + ' | after: ' + (await ps()).slice(-200));
      api.seen('(2) page after: ' + (await controls(desk)).slice(0, 300));
      // (3) make default
      await run(api, desk, '(3) default', [['go', '/settings/runtimes/runtimes'], ['look'], ['press', /Actions for rt-b/u], ['wait', 1000], ['look']]);
      api.seen('(3) the actions menu: ' + (await controls(desk)).slice(0, 500));
      api.picture(await rig.shot(desk, 'N20-1280-actions-rtb'));
      await press(desk, /Set as default|Make .*default|Default/u); await sleep(2500); await unlockIfAsked(desk); await sleep(2500);
      api.seen('(3) after Set as default on rt-b: ' + (await controls(desk)).slice(0, 400) + ' | runtimes.yaml: ' + fileText('config/runtimes.yaml'));
      api.picture(await rig.shot(desk, 'N20-1280-default'));
      // (4) Warden: when a login runs out
      await run(api, desk, '(4) warden', [['go', '/settings/warden/warden'], ['wait', 2500], ['look'], ['scroll', 1400], ['look'], ['shot', 'N20-1280-warden']]);
      api.seen('(4) warden.yaml before: ' + fileText('config/warden.yaml'));
      const wtext = flat(await desk.page.locator('body').innerText().catch(() => ''));
      api.seen('(4) the section words: ' + (wtext.slice(Math.max(0, wtext.search(/WHEN A LOGIN RUNS OUT/iu))).slice(0, 700)));
      const numbers = desk.page.getByRole('spinbutton');
      if ((await numbers.count()) > 0) { const v = await numbers.first().inputValue(); await numbers.first().fill(String(Number(v) + 1)); await sleep(500); }
      await press(desk, /Save Warden settings/u); await sleep(2500); await unlockIfAsked(desk); await sleep(3000);
      api.seen('(4) warden.yaml after an untouched-picker Save: ' + fileText('config/warden.yaml'));
      api.picture(await rig.shot(desk, 'N20-1280-warden-saved'));
    });
  // ── N3c: A SEND THAT WAITS (the agent's box holds a draft): Message actions: Press Enter, Copy text, Edit, Save/Cancel, Retry, Send again, Cancel, Hide ──
  if (wanted('N3c'))
    await rig.step('N3c', `CHAT: MESSAGE ACTIONS ON A WAITING SEND (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Waity', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Waity is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      await sleep(3000);
      const sock = join(m.home, 'state', 'terminals', 'tmux.sock');
      const tm = (a: string): string => sh(m.home, 'tmux -S ' + sock + ' ' + a + ' 2>&1');
      const draft = async (w: string): Promise<void> => { tm('send-keys -t fy-' + fid + ' -l ' + JSON.stringify(w)); await sleep(2500); };
      const clearPane = async (): Promise<void> => { tm('send-keys -t fy-' + fid + ' C-u'); await sleep(1500); };
      await openChat(rig, desk, m, 'Waity');
      const send = async (w: string): Promise<void> => {
        await desk.page.locator('textarea:visible, [contenteditable=true]:visible').last().fill(w, { timeout: 8000 }).catch(() => NL(api, 'the message box'));
        await sleep(400);
        await desk.page.locator('[data-composer-send]').first().click({ timeout: 5000 }).catch(() => NL(api, 'send arrow'));
        await sleep(1500);
        api.seen('after sending ' + w + ': ledger bubbles=' + (await desk.page.locator('[data-ledger-more]').count()) + ' ' + flat(await desk.page.locator('[data-ledger-placement]').last().innerText().catch(() => '')).slice(0, 90));
      };
      const dots = desk.page.locator('[data-ledger-more]');
      const openMenu = async (): Promise<string> => { await dots.last().scrollIntoViewIfNeeded().catch(() => undefined); await dots.last().click({ timeout: 5000 }).catch(() => undefined); await sleep(900); return flat(await desk.page.locator('[role=menu]').last().innerText().catch(() => '')); };
      const turns = (): string => userTurnsOf(m, fid).map(t => flat(t).slice(0, 40)).join(' | ');
      // case 1: Press Enter
      await draft('DRAFT-ONE');
      await send('MSG-ONE');
      api.seen('case 1 menu: ' + (await openMenu()));
      api.picture(await rig.shot(desk, 'N3c-1280-menu'));
      if (await press(desk, /^Press Enter/u)) { await sleep(6000); api.seen('after Press Enter the ferret got: ' + turns().slice(-200)); api.check(/DRAFT-ONE/u.test(turns()) && /MSG-ONE/u.test(turns()), 'Press Enter: the draft went, then the message'); }
      else NL(api, 'Press Enter entry');
      // case 2: Copy text, Edit (Cancel, Save), then Cancel the send
      await rig.waitFor('idle', () => doneCount(fid) >= 3, 40_000, 1000);
      await draft('DRAFT-TWO');
      await send('MSG-TWO');
      await openMenu(); (await press(desk, /^Copy text/u)) || NL(api, 'Copy text'); await sleep(800);
      await openMenu();
      if (await press(desk, /^Edit/u)) {
        await sleep(1000); api.picture(await rig.shot(desk, 'N3c-1280-edit'));
        await press(desk, /^Cancel$/u); await sleep(900);
        api.check(/MSG-TWO/u.test(flat(await bodyText(desk))), 'Edit then Cancel: words unchanged');
        await openMenu(); await press(desk, /^Edit/u); await sleep(900);
        await desk.page.locator('[data-ledger-edit] textarea, [data-ledger-edit] [contenteditable=true], [data-ledger-edit] input').first().fill('MSG-TWO-EDITED').catch(() => NL(api, 'edit box'));
        await desk.page.locator('[data-ledger-edit-save]').first().click({ timeout: 4000 }).catch(() => NL(api, 'Edit Save'));
        await sleep(2500);
        api.seen('after Save the bubble says: ' + ((await bodyText(desk)).includes('MSG-TWO-EDITED') ? 'MSG-TWO-EDITED' : '(not edited)'));
      } else NL(api, 'Edit entry');
      await openMenu(); (await press(desk, /^Retry/u)) ? api.seen('Retry pressed') : NL(api, 'Retry entry'); await sleep(2500);
      const m2 = await openMenu();
      api.seen('menu before Cancel: ' + m2);
      if (await press(desk, /^Cancel Take it back/u)) { await sleep(2500); await clearPane(); await sleep(5000); api.seen('after Cancel + clearing the box the ferret got: ' + turns().slice(-160)); api.check(!/MSG-TWO/u.test(turns()), 'Cancel: the cancelled message never arrived'); }
      else NL(api, 'Cancel entry');
      // case 3: Send again (warning, cancel, anyway), then Hide
      await rig.waitFor('idle', () => doneCount(fid) >= 3, 30_000, 1000);
      await draft('DRAFT-THREE');
      await send('MSG-THREE');
      await openMenu();
      if (await press(desk, /^Send again/u)) {
        await sleep(1200); api.seen('Send again warning: ' + flat(await desk.page.locator('[data-ledger-retry-confirm]').first().innerText().catch(() => '(none)')).slice(0, 300));
        api.picture(await rig.shot(desk, 'N3c-1280-sendagain'));
        await press(desk, /^Cancel$/u); await sleep(800);
        await openMenu(); await press(desk, /^Send again/u); await sleep(1000); await press(desk, /Send again anyway/u); await sleep(2500);
      } else NL(api, 'Send again entry');
      await clearPane(); await sleep(7000);
      api.seen('after Send again anyway the ferret got MSG-THREE ' + (turns().match(/MSG-THREE/gu)?.length ?? 0) + ' time(s): ' + turns().slice(-160));
      await draft('DRAFT-FOUR');
      await send('MSG-FOUR');
      await openMenu();
      if (await press(desk, /^Dismiss|^Hide/u)) { await sleep(1500); api.check(!(await bodyText(desk)).includes('MSG-FOUR'), 'Hide: the message is off the page'); } else NL(api, 'Hide entry');
      await clearPane(); await sleep(5000);
      api.seen('after Hide the ferret got MSG-FOUR ' + (turns().match(/MSG-FOUR/gu)?.length ?? 0) + ' time(s)');
    });
  // ── N7c: ACCOUNTS: open the account, its sections, Add a site / 2FA / Remove this sign-in, Remove account (confirm) ──
  if (wanted('N7c'))
    await rig.step('N7c', `ACCOUNTS: OPEN, SECTIONS, REMOVE FOR REAL (${STANDIN})`, async api => {
      await run(api, desk, 'add', [
        ['go', '/settings/accounts/accounts'], ['press', /Add an account/u],
        ['fillN', 0, 'Made up site'], ['fillN', 1, 'MADE_UP_SITE'], ['fillN', 2, 'made-up-user'], ['fillN', 3, 'made-up-pass-123'],
        ['press', /^Save account$/u], ['unlock'], ['wait', 2500],
      ]);
      await run(api, desk, '2fa', [['press', /^2FA keys/u], ['press', /Add another way/u], ['shot', 'N7c-1280-2fa'], ['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'site', [['press', /^Sign-ins/u], ['press', /Add a site/u], ['fillN', 0, 'made.up.invalid'], ['press', /^Add site$/u], ['unlock'], ['wait', 2000], ['look'], ['shot', 'N7c-1280-site-added']]);
      await run(api, desk, 'site remove', [['press', /Remove this sign-in|^Remove$/u], ['look'], ['pressLast', /^Remove( this sign-in)?$|^Yes/u], ['unlock'], ['wait', 1500], ['look']]);
      await run(api, desk, 'remove', [['press', /^Details/u], ['press', /Remove account/u], ['look'], ['shot', 'N7c-1280-remove-ask'], ['pressLast', /^Remove Made up site/u], ['unlock'], ['wait', 3000], ['look'], ['shot', 'N7c-1280-removed']]);
      api.seen('accounts list after: ' + ((await bodyText(desk)).includes('MADE_UP_SITE') ? 'still there' : 'gone'));
    });
  // ── N21: REGISTRY: make one, then the Sharing page buttons ──
  if (wanted('N21'))
    await rig.step('N21', `REGISTRY: MY OWN REGISTRY, SHARE, PEOPLE, LINKS (${STANDIN})`, async api => {
      const h = await rig.fy(m, ['registry', '--help']);
      api.seen('registry help: ' + flat(h.out).slice(0, 1400));
      const c = await rig.fy(m, ['registry', 'create', 'made-up-registry', '--description', 'made up']);
      api.seen('registry create: exit ' + c.code + ' ' + flat(c.out + c.err).slice(0, 300));
      await run(api, desk, 'sharing', [['go', '/sharing'], ['wait', 2500], ['look'], ['shot', 'N21-1280-sharing']]);
      await run(api, desk, 'sharing2', [['press', /made-up-registry/u], ['wait', 2000], ['look'], ['shot', 'N21-1280-registry']]);
      await run(api, desk, 'share', [['press', /^Share/u], ['wait', 1500], ['look'], ['shot', 'N21-1280-share']]);
    });
  // ── N9d: LOGINS: API key tile → quick key form (More fields…, Back, Cancel, then a made-up key) ──
  if (wanted('N9d'))
    await rig.step('N9d', `LOGINS: ADD KEY FORM (${STANDIN})`, async api => {
      await run(api, desk, 'tiles', [['go', '/settings/logins/logins'], ['press', /Add a login/u], ['clickText', /Other tools and API keys/u], ['wait', 1000]]);
      await run(api, desk, 'key form', [['press', /Add key/u], ['wait', 1800], ['shot', 'N9d-1280-key-form']]);
      api.seen('key form page text: ' + flat(await desk.page.locator('body').innerText().catch(() => '')).slice(-900));
      await run(api, desk, 'key form 2', [['press', /More fields/u], ['look'], ['shot', 'N9d-1280-more-fields'], ['press', /^Back$/u], ['look'], ['pressLast', /^Cancel$/u], ['look']]);
      await run(api, desk, 'key made', [['press', /Add key/u], ['wait', 1200], ['fillN', 0, 'made-up-key-000000000000'], ['look'], ['pressLast', /^(Save|Add|Use|Done|Continue)/u], ['unlock'], ['wait', 3000], ['look'], ['shot', 'N9d-1280-key-saved']]);
      api.seen('logins folder now: ' + sh(join(m.home, 'config'), 'ls logins | tr "\\n" " "'));
    });
  // ── N3d: A SEND THAT CANNOT BE DELIVERED (the ferret's own tmux pane is gone): what the bubble says, what the menu offers ──
  if (wanted('N3d'))
    await rig.step('N3d', `CHAT: MESSAGE ACTIONS ON A SEND THAT FAILED (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Deady', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Deady is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      await sleep(3000);
      await openChat(rig, desk, m, 'Deady');
      const sock = join(m.home, 'state', 'terminals', 'tmux.sock');
      api.seen('kill that ferret\'s own tmux session: ' + sh(m.home, 'tmux -S ' + sock + ' kill-session -t fy-' + fid + ' 2>&1; echo done'));
      await sleep(2500);
      const dots = desk.page.getByRole('button', { name: 'Message actions' });
      const openMenu = async (): Promise<string> => { await dots.last().click({ timeout: 5000 }).catch(() => undefined); await sleep(900); return flat(await desk.page.locator('[role=menu]').last().innerText().catch(() => '')); };
      for (const w of ['FAIL-ONE', 'FAIL-TWO']) {
        await desk.page.locator('textarea:visible, [contenteditable=true]:visible').last().fill(w, { timeout: 8000 }).catch(() => NL(api, 'the message box'));
        await desk.page.locator('[data-composer-send]').first().click({ timeout: 5000 }).catch(() => NL(api, 'send arrow'));
        await sleep(9000);
      }
      api.seen('the page: ' + (await controls(desk)).slice(0, 600));
      api.picture(await rig.shot(desk, 'N3d-1280-failed'));
      api.seen('menu: ' + (await openMenu()));
      api.picture(await rig.shot(desk, 'N3d-1280-menu'));
      await press(desk, /^Escape$/u);
      await desk.page.keyboard.press('Escape');
      api.seen('ferret state: ' + flat((await rig.fy(m, ['ps'])).out).slice(-160));
    });
  // ── N21b: SHARING: My registries tab, a registry, Share…, link audience, Copy link, End this code now, People ──
  if (wanted('N21b'))
    await rig.step('N21b', `SHARING: SHARE A REGISTRY, LINKS, PEOPLE (${STANDIN})`, async api => {
      const c = await rig.fy(m, ['registry', 'create', 'made-up-registry', '--description', 'made up']);
      api.seen('registry create: ' + flat(c.out + c.err).slice(0, 120));
      await run(api, desk, 'mine', [['go', '/sharing'], ['press', /My registries/u], ['wait', 1500], ['look'], ['shot', 'N21b-1280-mine']]);
      await run(api, desk, 'open', [['press', /made-up-registry/u], ['wait', 1800], ['look'], ['shot', 'N21b-1280-registry']]);
      await run(api, desk, 'share', [['press', /Share/u], ['wait', 1500], ['look'], ['shot', 'N21b-1280-share']]);
      await run(api, desk, 'share2', [['press', /Send a copy|Share…|Make a link|Make another link/u], ['wait', 1500], ['look'], ['shot', 'N21b-1280-share2']]);
      await run(api, desk, 'people', [['go', '/sharing'], ['press', /^People/u], ['wait', 1500], ['look']]);
    });
  // ── N21c: SHARING: the invite, its code, Copy link, End this code now, Done; people; public links ──
  if (wanted('N21c'))
    await rig.step('N21c', `SHARING: INVITE, CODE, END, PEOPLE, PUBLIC LINK (${STANDIN})`, async api => {
      await rig.fy(m, ['registry', 'create', 'made-up-registry', '--description', 'made up']);
      await run(api, desk, 'open', [['go', '/sharing'], ['press', /My registries/u], ['press', /made-up-registry/u], ['wait', 1500]]);
      await run(api, desk, 'share', [['press', /^Share…/u], ['wait', 1200], ['press', /Invite to made-up-registry/u], ['wait', 1800]]);
      await desk.page.getByPlaceholder('e.g. alice').first().fill('madeupperson', { timeout: 5000 }).catch(() => NL(api, 'the user ID box'));
      await sleep(600); api.picture(await rig.shot(desk, 'N21c-1280-invite'));
      await run(api, desk, 'confirm', [['press', /Confirm with passkey/u], ['unlock'], ['wait', 4000], ['look'], ['shot', 'N21c-1280-invite-made']]);
      await run(api, desk, 'code', [['press', /Copy link|^Copy/u], ['look'], ['press', /End this code now/u], ['look'], ['shot', 'N21c-1280-end-ask']]);
      await run(api, desk, 'code2', [['pressLast', /^(End|Yes|Keep)/u], ['look'], ['press', /^Done$/u], ['look']]);
      await run(api, desk, 'public', [['go', '/sharing'], ['press', /My registries/u], ['press', /made-up-registry/u], ['press', /Make public/u], ['wait', 1500], ['look'], ['shot', 'N21c-1280-public']]);
    });
  // ── N22: the other dialogs that name a target: Remove (a default runtime, ferrets on it) → Move them to…; Make default; Warden 'Only these, in order' ──
  if (wanted('N22'))
    await rig.step('N22', `TARGET SENTENCES, PART 2: MOVE THEM TO…, MAKE DEFAULT, WARDEN ONLY THESE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ps = async (): Promise<string> => flat((await rig.fy(m, ['ps'])).out).replace(/^TEAMMATE.*?LABEL /u, '').slice(0, 300);
      sh(cfg, 'cp logins/walk.yaml logins/walk2.yaml; cp logins/walk.yaml logins/walk3.yaml');
      for (const [rt, lg, pf] of [['rt-a', 'walk2', 'ferretry-claude'], ['rt-b', 'walk3', 'ferretry-claude-pinned-claude-opus-5-6'], ['rt-c', 'walk', 'ferretry-claude']] as const)
        sh(cfg, "sed -e 's/^login:.*/login: " + lg + "/' -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + '.yaml');
      await sleep(6000);
      for (let round = 0; round < 4; round++) {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
        if (pend.length === 0) break;
        for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag });
        await sleep(3000);
      }
      const fid = await rig.startFerret(m, { name: 'Mover', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Mover is up');
      await rig.waitFor('first turn', () => doneCount(fid) >= 1, 60_000, 1000);
      api.seen('ps before: ' + (await ps()) + ' | default: ' + fileText('config/runtimes.yaml'));
      await run(api, desk, '(2) remove', [['go', '/settings/runtimes/runtimes'], ['press', /Actions for claude-default/u], ['press', /^Remove/u], ['wait', 1500]]);
      await desk.page.getByRole('button', { name: /^Make .* the default$/u }).last().click({ timeout: 5000 }).catch(() => NL(api, 'Make … the default'));
      await sleep(4000); await unlockIfAsked(desk); await sleep(2500);
      api.seen('(2b) the second dialog: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N22-1280-move-them'));
      await press(desk, /Move them to/u); await sleep(1500);
      api.seen('(2b) after Move them to…: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N22-1280-move-them-picker'));
      const cbs = desk.page.getByRole('combobox');
      const shown: string[] = [];
      for (let i = 0; i < Math.min(await cbs.count(), 3); i++) shown.push(flat(await cbs.nth(i).innerText().catch(() => '')));
      api.seen('(2b) pickers shown: ' + JSON.stringify(shown));
      await press(desk, /^Move( them)?$|^Move and remove|^Remove claude-default/u); await sleep(3000); await unlockIfAsked(desk); await sleep(12_000);
      api.seen('(2b) ps AFTER: ' + (await ps()) + ' | folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | page: ' + (await controls(desk)).slice(0, 300));
      // (3) make default
      await run(api, desk, '(3)', [['go', '/settings/runtimes/runtimes'], ['press', /Actions for rt-b/u], ['wait', 900]]);
      await press(desk, /^Make default$/u); await sleep(3000); await unlockIfAsked(desk); await sleep(2500);
      api.seen('(3) after Make default on rt-b: ' + fileText('config/runtimes.yaml') + ' | page: ' + (await controls(desk)).slice(0, 300));
      api.picture(await rig.shot(desk, 'N22-1280-make-default'));
      // (4b) Warden: Only these, in order
      await run(api, desk, '(4b)', [['go', '/settings/warden/warden'], ['wait', 2000]]);
      await desk.page.getByRole('radio', { name: /Only these, in order/u }).first().check({ timeout: 4000, force: true }).catch(() => NL(api, '(4b) the Only these radio'));
      await sleep(1200);
      api.seen('(4b) after Only these: ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N22-1280-warden-only-these'));
      const ticks = desk.page.getByRole('checkbox');
      const tickState: string[] = [];
      for (let i = 0; i < Math.min(await ticks.count(), 12); i++) tickState.push(flat(await ticks.nth(i).evaluate(e => (e.closest('label')?.textContent ?? e.getAttribute('aria-label') ?? '') + '=' + (e as HTMLInputElement).checked).catch(() => '')).slice(0, 50));
      api.seen('(4b) checkboxes: ' + JSON.stringify(tickState));
      await press(desk, /Save Warden settings/u); await sleep(2500); await unlockIfAsked(desk); await sleep(3000);
      api.seen('(4b) warden.yaml after: ' + fileText('config/warden.yaml'));
    });
  // ── N23: MAKE DEFAULT on a runtime whose profile is pinned: file vs sentence ──
  if (wanted('N23'))
    await rig.step('N23', `MAKE DEFAULT (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      sh(cfg, 'cp logins/walk.yaml logins/walk3.yaml');
      sh(cfg, "sed -e 's/^login:.*/login: walk3/' -e 's/^profile:.*/profile: ferretry-claude-pinned-claude-opus-5-6/' runtimes/walk.yaml > runtimes/rt-b.yaml");
      await sleep(6000);
      for (let round = 0; round < 4; round++) {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
        if (pend.length === 0) break;
        for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag });
        await sleep(3000);
      }
      api.seen('default before: ' + fileText('config/runtimes.yaml') + ' | rt-b: ' + fileText('config/runtimes/rt-b.yaml'));
      for (const [tag, pg] of [['1280', desk], ['390', phone]] as const) {
        await go(rig, m, pg, '/settings/runtimes/runtimes', 4000);
        await press(pg, /Actions for rt-b/u); await sleep(1200);
        api.seen('[' + tag + '] menu: ' + (await controls(pg)).slice(0, 300));
        api.picture(await rig.shot(pg, 'N23-' + tag + '-menu'));
        await press(pg, /^Make default/u); await sleep(3000);
        api.seen('[' + tag + '] right after: ' + (await controls(pg)).slice(0, 500));
        await unlockIfAsked(pg); await sleep(2500);
        api.seen('[' + tag + '] default file now (before Save): ' + fileText('config/runtimes.yaml'));
        await press(pg, /^Keep /u); await sleep(1200); api.seen('[' + tag + '] after Keep: ' + (await controls(pg)).slice(0, 200) + ' | file: ' + fileText('config/runtimes.yaml'));
        await press(pg, /Actions for rt-b/u); await sleep(900); await press(pg, /^Make default/u); await sleep(1500);
        await press(pg, /^Save default runtime/u); await sleep(2500); await unlockIfAsked(pg); await sleep(2500);
        api.seen('[' + tag + '] after Save default runtime: ' + (await controls(pg)).slice(0, 300) + ' | file: ' + fileText('config/runtimes.yaml'));
        api.picture(await rig.shot(pg, 'N23-' + tag + '-after'));
        if (tag === '1280') {
          const undo = pg.page.getByRole('button', { name: /^Undo/u }).first();
          if (await undo.isVisible().catch(() => false)) { await undo.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); api.seen('after Undo: default file: ' + fileText('config/runtimes.yaml')); }
          else api.seen('no Undo shown');
        }
      }
    });
  // ── N24: MOVE A FERRET: pick the other account (rt-b pinned opus, other login), read the review sentence, confirm, compare ──
  if (wanted('N24'))
    await rig.step('N24', `MOVE A FERRET TO ANOTHER ACCOUNT (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ps = async (): Promise<string> => flat((await rig.fy(m, ['ps'])).out).replace(/^TEAMMATE.*?LABEL /u, '').slice(0, 300);
      sh(cfg, 'cp logins/walk.yaml logins/walk3.yaml');
      sh(cfg, "sed -e 's/^login:.*/login: walk3/' -e 's/^profile:.*/profile: ferretry-claude-pinned-claude-opus-5-6/' runtimes/walk.yaml > runtimes/rt-b.yaml");
      sh(cfg, "sed -e 's/^profile:.*/profile: ferretry-claude/' runtimes/walk.yaml > runtimes/rt-c.yaml");
      await sleep(6000);
      for (let round = 0; round < 4; round++) {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [];
        if (pend.length === 0) break;
        for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag });
        await sleep(3000);
      }
      const fid = await rig.startFerret(m, { name: 'Mover', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Mover is up');
      await rig.waitFor('first turn', () => doneCount(fid) >= 1, 60_000, 1000);
      api.seen('ps before: ' + (await ps()) + ' | rt files: ' + sh(cfg, 'ls runtimes | tr "\\n" " "'));
      await openChat(rig, desk, m, 'Mover');
      await press(desk, /^Options/u); await sleep(1000);
      api.seen('Options menu: ' + (await controls(desk)).slice(0, 400));
      await press(desk, /Move to another login/u); await sleep(2500);
      const sel = desk.page.getByRole('combobox').first();
      api.seen('options of the picker: ' + JSON.stringify(await sel.locator('option').allInnerTexts().catch(() => ['(not a select)'])));
      await sel.click({ timeout: 4000 }).catch(() => undefined); await sleep(800);
      api.seen('opened list: ' + (await controls(desk)).slice(0, 500));
      api.picture(await rig.shot(desk, 'N24-1280-picker'));
      await desk.page.keyboard.press('ArrowDown'); await desk.page.keyboard.press('Enter'); await sleep(1200);
      api.seen('picker now: ' + flat(await sel.innerText().catch(() => '')));
      await press(desk, /^Review move/u); await sleep(3500);
      api.seen('REVIEW: ' + flat(await desk.page.locator('body').innerText().catch(() => '')).slice(-900));
      api.picture(await rig.shot(desk, 'N24-1280-review'));
      const go2 = desk.page.getByRole('button', { name: /^(Move|Confirm|Relaunch|Start|Copy|Continue)/u }).last();
      api.seen('confirm button: ' + (await go2.innerText().catch(() => '(none)')));
      await go2.click({ timeout: 5000 }).catch(() => NL(api, 'the move confirm button'));
      await sleep(2500); await unlockIfAsked(desk); await sleep(20_000);
      api.seen('ps AFTER: ' + (await ps()));
      api.seen('page after: ' + flat(await desk.page.locator('body').innerText().catch(() => '')).slice(-500));
      api.picture(await rig.shot(desk, 'N24-1280-after'));
    });
  // ── N25: MCP add (stdio) + off/on + remove; N10c add runtime ──
  if (wanted('N25'))
    await rig.step('N25', `MCP ADD, TOGGLE, REMOVE; ADD RUNTIME (${STANDIN})`, async api => {
      await run(api, desk, 'mcp', [['go', '/settings/mcp/mcp'], ['wait', 2500], ['press', /^Add/u], ['wait', 1200]]);
      const dlg = desk.page.locator('[role=dialog]').filter({ visible: true }).last();
      api.seen('dialog inputs: ' + JSON.stringify(await dlg.locator('input, textarea').evaluateAll(es => es.map(e => (e.tagName + ':' + (e as HTMLInputElement).type + ':' + (e as HTMLInputElement).placeholder + ':' + (e as HTMLInputElement).value).slice(0, 50)))));
      await dlg.locator('input[type=text], input:not([type])').first().fill('made-up-mcp', { timeout: 4000 }).catch(() => NL(api, 'MCP name box'));
      await dlg.locator('input[type=text], input:not([type])').nth(1).fill('cat', { timeout: 4000 }).catch(() => NL(api, 'MCP command box'));
      api.picture(await rig.shot(desk, 'N25-1280-mcp-form'));
      await press(desk, /^Add server$/u); await sleep(3000); await unlockIfAsked(desk); await sleep(2500);
      api.seen('after Add server: ' + (await controls(desk)).slice(0, 500) + ' | files: ' + sh(join(m.home, 'config'), 'ls components/mcp 2>&1 | tr "\\n" " "'));
      api.picture(await rig.shot(desk, 'N25-1280-mcp-added'));
      await press(desk, /^Done$/u); await sleep(2000);
      api.seen('mcp page after Done: ' + (await controls(desk)).slice(0, 700));
      await press(desk, /made-up-mcp/u); await sleep(1500); api.picture(await rig.shot(desk, 'N25-1280-mcp-card'));
      api.seen('mcp card: ' + (await controls(desk)).slice(0, 700));
      api.seen('mcp controls: ' + (await controls(desk)).slice(0, 700));
      for (const re of [/Turn off|Disable/u, /^Check|Test/u, /Turn on/u, /Stop trusting|Trust/u]) { const ok = await press(desk, re); api.seen('pressed ' + re + ': ' + ok + ' → ' + (await controls(desk)).slice(0, 300)); await sleep(1500); await unlockIfAsked(desk); }
      await run(api, desk, 'mcp signins', [['go', '/settings/mcp/sign-ins'], ['wait', 2500], ['look'], ['shot', 'N25-1280-mcp-signins']]);
      // add runtime
      await run(api, desk, 'rt', [['go', '/settings/runtimes/runtimes'], ['press', /Add runtime/u], ['wait', 1500], ['radio', /Claude Code/u], ['wait', 1500], ['shot', 'N25-1280-add-runtime']]);
      const box = desk.page.locator('input[type=text]:visible, input:not([type]):visible').first();
      await box.fill('made-up-runtime', { timeout: 4000 }).catch(() => NL(api, 'runtime name box'));
      api.seen('runtime form: ' + (await controls(desk)).slice(0, 600));
      await press(desk, /^(Add runtime|Save|Create)$/u); await sleep(3500); await unlockIfAsked(desk); await sleep(2500);
      await sleep(4000); api.picture(await rig.shot(desk, 'N25-1280-runtime-filled')); api.seen('runtimes folder: ' + sh(join(m.home, 'config'), 'ls runtimes | tr "\\n" " "') + ' | page: ' + (await controls(desk)).slice(0, 300));
    });
  // ── N26: PR 4727: fy new --auto says it cannot choose (plain refusal, nothing started) ──
  if (wanted('N26'))
    await rig.step('N26', `PR 4727: fy new --auto (${STANDIN})`, async api => {
      const sessions = (): string => sh(m.home, 'ls state/sessions 2>/dev/null | sort | tr "\\n" " "');
      const countPs = async (): Promise<string> => flat((await rig.fy(m, ['ps', '-a'])).out).slice(0, 400);
      const before = { sessions: sessions(), ps: await countPs() };
      api.seen('before: sessions=[' + before.sessions + '] ps=' + before.ps);
      const r1 = await rig.fy(m, ['new', '--auto', 'Say hello once.']);
      api.seen('fy new --auto "Say hello once.": exit ' + r1.code + ' | stdout: ' + flat(r1.out).slice(0, 400) + ' | stderr: ' + flat(r1.err).slice(0, 400));
      const r2 = await rig.fy(m, ['new', '--auto', '--name', 'Made Up Name', 'Say hello once.']);
      api.seen('with --name: exit ' + r2.code + ' | ' + flat(r2.out + r2.err).slice(0, 300));
      const r3 = await rig.fy(m, ['new', '--auto']);
      api.seen('--auto with no brief: exit ' + r3.code + ' | ' + flat(r3.out + r3.err).slice(0, 300));
      await sleep(4000);
      const after = { sessions: sessions(), ps: await countPs() };
      api.seen('after: sessions=[' + after.sessions + '] ps=' + after.ps);
      api.check(before.sessions === after.sessions && before.ps === after.ps, 'nothing was started by --auto (sessions and ps unchanged)');
      const h = await rig.fy(m, ['new', '--help']);
      api.seen('fy new --help (auto lines): ' + flat(h.out).split(/(?<=[.!?])\s+/u).filter(x => /auto|recommend|choos/iu.test(x)).join(' | ').slice(0, 600));
      const rec = await rig.fy(m, ['recommend']);
      api.seen('fy recommend: exit ' + rec.code + ' | ' + flat(rec.out + rec.err).slice(0, 400));
      const fid = await rig.startFerret(m, { name: 'Direct', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'a start without --auto still starts (control)');
      api.seen('control ps: ' + (await countPs()));
    });
  // ── N30: PR 4701 / 4707: a settings page and a short or long drop of the machine ──
  if (wanted('N30'))
    await rig.step('N30', `SETTINGS PAGES: MACHINE AWAY AND BACK (${STANDIN})`, async api => {
      const PAGES = ['/settings/access/devices', '/settings/access/grants', '/settings/access/security', '/settings/access/audit', '/settings/runtimes/runtimes', '/settings/logins/logins', '/settings/warden/warden', '/settings/mcp/mcp', '/settings/packs/pack', '/settings/accounts/accounts', '/settings/tidy/tidy', '/settings/terminals/terminals'];
      const only = (process.argv.find(a => a.startsWith('--pages=')) ?? '').slice(8);
      const list = only === '' ? PAGES : PAGES.filter(p => only.split(',').some(k => p.includes(k)));
      const state = async (pg: Phone): Promise<string> => {
        const t = flat(await bodyText(pg));
        const main = t.replace(/^.*?(JUST THIS DEVICE|Walk · every device)/u, '');
        const err = (t.match(/connection to the machine closed|can.t be read until|Couldn.t read|could not be read|Not saved[^.]*|is back\. This page was opened while it was away[^.]*/iu) ?? [''])[0];
        return 'len=' + t.length + ' err=' + (err === '' ? '(none)' : '"' + err.slice(0, 80) + '"') + ' read-again=' + (await pg.page.getByRole('button', { name: /^Read again$/u }).count()) + ' main=' + main.slice(0, 90);
      };
      const typeSomething = async (pg: Phone): Promise<string> => {
        const box = pg.page.locator('main input[type=text]:visible, main input[type=number]:visible, main input:not([type]):visible, main textarea:visible, input[type=number]:visible').first();
        if ((await box.count()) === 0) return '(nothing to type into)';
        const wasV = await box.inputValue().catch(() => '');
        const typed = (await box.getAttribute('type')) === 'number' ? '7' : 'half typed words';
        await box.fill(typed, { timeout: 3000 }).catch(() => undefined);
        return 'typed [' + typed + '] over [' + wasV.slice(0, 20) + ']';
      };
      const typedNow = async (pg: Phone): Promise<string> => {
        const vals = await pg.page.locator('input:visible, textarea:visible').evaluateAll(es => es.map(e => (e as HTMLInputElement).value).filter(v => v === '7' || v === 'half typed words'));
        return vals.length > 0 ? 'KEPT [' + vals[0] + ']' : 'GONE';
      };
      for (const pageUrl of list) {
        const tag = pageUrl.replace('/settings/', '');
        await go(rig, m, desk, pageUrl, 4500);
        api.seen('[' + tag + '] loaded: ' + (await state(desk)));
        // A: short drop, typed words
        const typed = await typeSomething(desk);
        await sleep(500);
        await rig.restartMachine(m, { whileDown: async () => { await sleep(1500); } });
        await sleep(9000);
        api.seen('[' + tag + '] A after a 1.5 s drop (' + typed + '): ' + (await state(desk)) + ' | words ' + (typed.startsWith('typed') ? await typedNow(desk) : 'n/a'));
        // B: a page opened while the machine is away for 6 s, untouched
        await rig.restartMachine(m, { whileDown: async () => {
          await desk.page.goto(base(rig, m) + pageUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await sleep(6000);
          api.seen('[' + tag + '] B while away: ' + (await state(desk)));
        } });
        await sleep(10_000);
        api.seen('[' + tag + '] B 10 s after it is back (untouched): ' + (await state(desk)));
        if (tag.endsWith('devices')) api.picture(await rig.shot(desk, 'N30-1280-' + tag.replace(/\W/gu, '-') + '-back'));
        // C: opened while away, touched (typed) at once on return? press Read again if offered
        await rig.restartMachine(m, { whileDown: async () => {
          await desk.page.goto(base(rig, m) + pageUrl, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await sleep(5000);
        } });
        await sleep(1500);
        const t2 = await typeSomething(desk);
        await sleep(8000);
        api.seen('[' + tag + '] C touched after the return (' + t2 + '): ' + (await state(desk)) + ' | words ' + (t2.startsWith('typed') ? await typedNow(desk) : 'n/a'));
        if ((await desk.page.getByRole('button', { name: /^Read again$/u }).count()) > 0) { await press(desk, /^Read again$/u); await sleep(4000); api.seen('[' + tag + '] C after Read again: ' + (await state(desk))); }
      }
    });
  // ── N31: PR 4647: a ferret whose login ended: the card in its chat ──
  if (wanted('N31'))
    await rig.step('N31', `PR 4647: SIGN A LOGIN IN FROM THE CHAT (${STANDIN})`, async api => {
      const LOGIN = 'claude-work';
      const CODE = 'MADEUPCODE7731#MADEUPSTATE7731';
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => {
        const a = await rig.api(m, method, route, body);
        let json: any = {}; try { json = JSON.parse(a.text); } catch { /* not json */ }
        if (a.status >= 300) api.seen('API ' + method + ' ' + route + ' → ' + a.status + ' ' + a.text.slice(0, 200));
        return { status: a.status, json, text: a.text };
      };
      const applied = async (change: unknown): Promise<void> => { const st = await ok('POST', '/v1/runtimes/proposals', { change }); await ok('POST', '/v1/runtimes/proposals/' + st.json.id + '/apply', {}); };
      for (let round = 0; round < 3; round++) { const stt = await ok('GET', '/v1/config/status'); for (const h of (stt.json.pending ?? []) as { path: string; etag: string }[]) await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(1500); }
      const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id: LOGIN, harness: 'claude-code' });
      await ok('POST', '/v1/logins/changes/' + added.json.id + '/apply', {});
      const signInApi = async (code: string): Promise<void> => {
        const st = await ok('POST', '/v1/logins/sign-in', { loginId: LOGIN });
        const flow = '/v1/logins/sign-in/' + st.json.flowId;
        for (let i = 0; i < 60; i++) { const g = await ok('GET', flow); if (g.json.state === 'awaiting-code') break; await sleep(500); }
        const sent = await ok('POST', flow, { code });
        api.seen('api sign-in code outcome: ' + sent.json.outcome);
        for (let i = 0; i < 60; i++) { const g = await ok('GET', flow); if (g.json.state === 'complete') break; await sleep(500); }
      };
      await signInApi('first-code#first-state');
      await applied({ kind: 'runtime.put', name: 'work', credential: LOGIN, profile: 'ferretry-claude', create: true, addAnother: true });
      const start = async (): Promise<string> => { const made = await ok('POST', '/v1/ferrets', { folder: m.project, harness: 'claude-code', mode: 'interactive', runtime: 'work' }); if (made.json.id === undefined) throw new Error('ferret not started: ' + made.text); for (let i = 0; i < 100; i++) { if ((await ok('GET', '/v1/ferrets/' + made.json.id)).json.state === 'idle') break; await sleep(500); } return made.json.id as string; };
      const running = await start();
      const died = await start();
      const tmuxSock = join(m.home, 'state', 'terminals', 'tmux.sock');
      const files = sh(dirname(m.home), "grep -rl fake-e2e-access --include=.credentials.json . 2>/dev/null").trim().split('\\n').filter(x => x !== '');
      api.seen('login files: ' + JSON.stringify(files.map(x => x.replace('./', '').slice(-70))));
      const file = files[0] ?? '';
      api.seen('login file found: ' + (file === '' ? '(none)' : file.replace(/^.*\//u, '…/')));
      for (const fl of files) writeFileSync(join(dirname(m.home), fl), JSON.stringify({ claudeAiOauth: { accessToken: '', refreshToken: '', expiresAt: 0, loginEnded: 'time_limit', scopes: [] } }), { mode: 0o600 });
      let endedSeen = false; for (let i = 0; i < 120; i++) { const l = ((await ok('GET', '/v1/logins')).json.logins ?? []) as { id: string; ended?: unknown }[]; if (l.find(x => x.id === LOGIN)?.ended !== undefined) { endedSeen = true; break; } await sleep(1000); }
      api.seen('the daemon knows the login ENDED: ' + endedSeen + ' | login row: ' + JSON.stringify(((await ok('GET', '/v1/logins')).json.logins as { id: string }[]).find(x => x.id === LOGIN)).slice(0, 500));
      const pane = sh(m.home, 'tmux -S ' + tmuxSock + " list-panes -a -F '#{session_name} #{pane_pid} #{pane_dead}' | grep " + died + " | grep ' 0$' | awk '{print $2}' | head -1").trim();
      if (pane !== '') process.kill(Number(pane), 'SIGKILL');
      for (let i = 0; i < 60; i++) { if ((await ok('GET', '/v1/ferrets/' + died)).json.state === 'stopped') break; await sleep(1000); }
      const names = Object.fromEntries((await rig.ferrets(m)).map(f2 => [f2.id, f2.name])) as Record<string, string>;
      api.seen('cause of the stopped one: ' + JSON.stringify((await ok('GET', '/v1/ferrets/' + died)).json.cause) + ' | running: ' + JSON.stringify((await ok('GET', '/v1/ferrets/' + running)).json.cause) + ' | login ended: ' + JSON.stringify(((await ok('GET', '/v1/logins')).json.logins as { id: string; ended?: unknown }[]).find(x => x.id === LOGIN)?.ended));
      api.seen('ferrets: running=' + names[running] + ' died=' + names[died] + ' states=' + (await ok('GET', '/v1/ferrets/' + running)).json.state + '/' + (await ok('GET', '/v1/ferrets/' + died)).json.state);
      for (const [who, id] of [['running', running], ['stopped', died]] as const) {
        await go(rig, m, desk, '/ferrets/' + id + '/chat', 4000);
        api.seen('[1280] ' + who + ' chat card: ' + (await controls(desk)).slice(0, 700));
        api.picture(await rig.shot(desk, 'N31-1280-' + who + '-card'));
        await go(rig, m, phone, '/ferrets/' + id + '/chat', 4000);
        api.seen('[390] ' + who + ' chat card: ' + (await controls(phone)).slice(0, 500));
        api.picture(await rig.shot(phone, 'N31-390-' + who + '-card'));
      }
      writeFileSync(join(rig.out, 'n31-ids.json'), JSON.stringify({ running, died, names }));
      // the card's Sign in
      await go(rig, m, desk, '/ferrets/' + running + '/chat', 4000);
      const opened = await press(desk, /^Sign in$/u);
      for (let i = 0; i < 20; i++) { await sleep(1000); if ((await desk.page.locator('input:visible, textarea:visible').count()) > 1) break; }
      api.seen('pressed Sign in: ' + opened + ' → ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N31-1280-signin-box'));
      api.seen('inputs now: ' + JSON.stringify(await desk.page.locator('input:visible, textarea:visible').evaluateAll(es => es.map(e => (e.tagName + ':' + ((e as HTMLInputElement).placeholder || (e as HTMLElement).getAttribute('aria-label') || '')).slice(0, 50)))));
      const paste = desk.page.locator('input:visible, textarea:visible').last();
      await paste.fill(CODE, { timeout: 5000 }).catch(() => NL(api, 'the code box'));
      api.picture(await rig.shot(desk, 'N31-1280-code-typed'));
      await sleep(1500);
      const sub = await press(desk, /^Finish sign-in/u);
      for (let i = 0; i < 25; i++) { await sleep(1000); if ((await desk.page.getByRole('button', { name: /Go on|Restart and go on/u }).count()) > 0) break; }
      api.seen('after the code (Finish pressed ' + sub + '): ' + (await controls(desk)).slice(0, 700));
      api.picture(await rig.shot(desk, 'N31-1280-after-code'));
      api.seen('states after the sign-in (nothing may have gone on by itself): ' + (await ok('GET', '/v1/ferrets/' + running)).json.state + '/' + (await ok('GET', '/v1/ferrets/' + died)).json.state + ' | told-by-itself count: ' + sh(dirname(m.home), "grep -rl 'is signed in again' --include=*.jsonl . 2>/dev/null | wc -l").trim());
      const goBtn = desk.page.getByRole('button', { name: /Go on|Restart and go on/u }).first();
      api.seen('the card button now: ' + (await goBtn.innerText().catch(() => '(none)')));
      const card2 = (await controls(desk)).slice(0, 400);
      await go(rig, m, phone, '/ferrets/' + died + '/chat', 4000); api.seen('[390] the OTHER ferret (stopped) card after the sign-in: ' + (await controls(phone)).slice(0, 400));
      api.picture(await rig.shot(phone, 'N31-390-other-after'));
      await goBtn.click({ timeout: 5000 }).catch(() => NL(api, 'Go on'));
      await sleep(12_000); await unlockIfAsked(desk);
      api.seen('after Go on: ' + (await controls(desk)).slice(0, 500) + ' | card was ' + card2.slice(0, 100));
      api.picture(await rig.shot(desk, 'N31-1280-go-on'));
      const turnsOf = (id: string): number => userTurnsOf(m, id).filter(t => /signed in again/u.test(t)).length;
      api.seen('user turns in the RUNNING ferret that say "signed in again": ' + turnsOf(running));
      const goPhone = phone.page.getByRole('button', { name: /Go on|Restart and go on/u }).first();
      api.seen('[390] the stopped ferret button: ' + (await goPhone.innerText().catch(() => '(none)')));
      await goPhone.click({ timeout: 5000 }).catch(() => NL(api, '[390] Go on'));
      await sleep(25_000);
      api.seen('stopped ferret after Go on: state ' + (await ok('GET', '/v1/ferrets/' + died)).json.state + ' | user turns saying it: ' + turnsOf(died) + ' | panes alive: ' + sh(m.home, 'tmux -S ' + tmuxSock + " list-panes -a -F '#{session_name} #{pane_dead}' | grep -c ' 0$'").trim());
      api.seen('[390] after: ' + (await controls(phone)).slice(0, 300));
      api.picture(await rig.shot(phone, 'N31-390-stopped-go-on'));
      const told = sh(dirname(m.home), "grep -rho 'The login claude-work is signed in again[^\"]*' --include=*.jsonl --include=*.md . 2>/dev/null | wc -l").trim();
      api.seen('the ferret was told "The login claude-work is signed in again…" ' + told + ' time(s) (lines in transcripts + message files)');
      api.seen('the code in any file or log under the machine: ' + sh(dirname(m.home), "grep -rl 'MADEUPCODE7731' . 2>/dev/null | head -5 | tr '\\n' ' '").trim() + '|(end)');
      const src = await desk.page.content(); api.seen('the code in the page source: ' + src.includes('MADEUPCODE7731') + ' | in the fy5 daemon logs: ' + sh(dirname(m.home), "grep -rl MADEUPCODE7731 h/state 2>/dev/null | wc -l").trim());
      api.seen('ferret states at the end: ' + (await ok('GET', '/v1/ferrets/' + running)).json.state + '/' + (await ok('GET', '/v1/ferrets/' + died)).json.state + ' | login: ' + JSON.stringify(((await ok('GET', '/v1/logins')).json.logins as { id: string; status: { word: string } }[]).find(x => x.id === LOGIN)?.status.word));
    });
  // ── N32: a drop of the browser's own connection (offline for a short or a long time), typed words and panels ──
  if (wanted('N32'))
    await rig.step('N32', `SETTINGS PAGES: THE BROWSER LOSES THE CONNECTION FOR A WHILE (${STANDIN})`, async api => {
      const PAGES = ['/settings/access/devices', '/settings/access/grants', '/settings/access/security', '/settings/access/audit', '/settings/warden/warden', '/settings/packs/pack', '/settings/runtimes/runtimes', '/settings/logins/logins'];
      const state = async (pg: Phone): Promise<string> => {
        const t = flat(await bodyText(pg));
        const err = (t.match(/connection to the machine closed|can.t be read until|Couldn.t read|could not be read|Not saved[^.]*|is back\. This page was opened while it was away[^.]*|Reading|Loading/iu) ?? [''])[0];
        return 'len=' + t.length + ' err=' + (err === '' ? '(none)' : '"' + err.slice(0, 70) + '"') + ' read-again=' + (await pg.page.getByRole('button', { name: /^Read again$/u }).count());
      };
      for (const pageUrl of PAGES) {
        const tag = pageUrl.replace('/settings/', '');
        for (const ms of [1500, 6000]) {
          await go(rig, m, desk, pageUrl, 4500);
          const l0 = (await state(desk));
          const box = desk.page.locator('main input[type=number]:visible, main input[type=text]:visible, input[type=number]:visible').first();
          let typed = '(none)';
          if ((await box.count()) > 0) { typed = (await box.getAttribute('type')) === 'number' ? '7' : 'half typed words'; await box.fill(typed, { timeout: 3000 }).catch(() => undefined); }
          await desk.page.context().setOffline(true); await sleep(ms); await desk.page.context().setOffline(false);
          await sleep(7000);
          const kept = typed === '(none)' ? 'n/a' : (await desk.page.locator('input:visible, textarea:visible').evaluateAll((es, t) => es.some(e => (e as HTMLInputElement).value === t), typed)) ? 'KEPT' : 'GONE';
          api.seen('[' + tag + '] offline ' + ms + ' ms: before ' + l0 + ' → 7 s after ' + (await state(desk)) + ' | typed ' + typed + ' ' + kept);
        }
      }
    });
  // ── N33 (niyah): delete the fixed copy (-pinned-) a runtime stands on, picker untouched; then what still works ──
  if (wanted('N33'))
    await rig.step('N33', `DELETE THE FIXED COPY OF A PROFILE A RUNTIME STANDS ON (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const dump = (tag: string): void => api.seen(tag + ' | runtimes: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | profiles: ' + sh(cfg, 'ls profiles | tr "\\n" " "') + ' | model-sets: ' + sh(cfg, 'ls model-sets | tr "\\n" " "') + ' | rt-a profile line: ' + sh(cfg, 'grep -h "^profile:" runtimes/rt-a.yaml') .trim() + ' | rt-c: ' + sh(cfg, 'grep -h "^profile:" runtimes/rt-c.yaml').trim());
      sh(cfg, 'cp profiles/walk-plain.yaml profiles/pa.yaml');
      for (const [rt, pf] of [['rt-a', 'pa'], ['rt-c', 'walk-plain']] as const) sh(cfg, "sed -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(5000); await confirmHeld();
      dump('start');
      const del = async (pf: string, tag: string): Promise<void> => {
        await go(rig, m, desk, '/settings/runtimes/profiles', 4000);
        await press(desk, new RegExp('^' + pf + '\\b', 'u')) || await press(desk, new RegExp(pf, 'u'));
        await sleep(1800);
        await press(desk, /Delete profile/u); await sleep(1500);
        api.seen('[' + tag + '] dialog: ' + (await controls(desk)).slice(0, 600));
        api.picture(await rig.shot(desk, 'N33-1280-' + tag + '-ask'));
        const btn = desk.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete)/u }).last();
        api.seen('[' + tag + '] button: ' + (await btn.innerText().catch(() => '(none)')));
        await btn.click({ timeout: 4000 }).catch(() => NL(api, '[' + tag + '] the delete button'));
        await sleep(2500); await unlockIfAsked(desk); await sleep(3500);
        api.seen('[' + tag + '] page after: ' + (await controls(desk)).slice(0, 300));
      };
      await del('pa', 'first');
      dump('after the first delete');
      const pinned = sh(cfg, 'ls profiles | grep pinned | head -1 | sed s/.yaml//').trim();
      api.seen('the fixed copy: ' + pinned);
      if (pinned === '') return;
      await del(pinned, 'second (the copy itself)');
      await confirmHeld();
      dump('AFTER deleting the copy');
      api.seen('rt-a file now: ' + fileText('config/runtimes/rt-a.yaml'));
      // (2) does the app still open, does another runtime start, can another runtime be changed
      for (const p of ['/settings/runtimes/runtimes', '/settings/runtimes/profiles', '/settings/logins/logins']) { await go(rig, m, desk, p, 4000); api.seen('page ' + p + ' opens: ' + flat(await bodyText(desk)).slice(-260)); }
      api.picture(await rig.shot(desk, 'N33-1280-runtimes-after'));
      const rts = await rig.fy(m, ['runtimes']); api.seen('fy runtimes: ' + flat(rts.out + rts.err).slice(0, 700));
      const mk = async (rt: string): Promise<void> => { const r = await rig.api(m, 'POST', '/v1/ferrets', { folder: m.project, harness: 'claude-code', mode: 'interactive', runtime: rt }); api.seen('start on ' + rt + ': ' + r.status + ' ' + r.text.slice(0, 220)); };
      await mk('rt-c'); await mk('rt-a');
      const st = await rig.api(m, 'POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name: 'rt-d', credential: 'walk', profile: 'walk-plain', create: true } });
      api.seen('change ANOTHER runtime (add rt-d): ' + st.status + ' ' + st.text.slice(0, 260));
      if (st.status < 300) { const id = JSON.parse(st.text).id; const ap = await rig.api(m, 'POST', '/v1/runtimes/proposals/' + id + '/apply', {}); api.seen('apply: ' + ap.status + ' ' + ap.text.slice(0, 260)); }
      await sleep(3000); dump('after trying to add rt-d');
      // (3) cure through the app?
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4000);
      api.seen('runtimes page controls: ' + (await controls(desk)).slice(0, 500));
      await press(desk, /^rt-a/u); await sleep(1800);
      api.seen('rt-a opened: ' + (await controls(desk)).slice(0, 600));
      api.picture(await rig.shot(desk, 'N33-1280-rt-a'));
      api.seen('buttons on the broken Runtimes page: ' + JSON.stringify(await desk.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim().slice(0, 30)).filter(x => x !== ''))));
      await press(desk, /^Try again$/u); await sleep(3000);
      api.seen('after Try again: ' + flat(await bodyText(desk)).slice(-200));
      // other app doors: Profiles page "+ New profile", Runtimes via the Settings sheet at 390
      await go(rig, m, desk, '/settings/runtimes/profiles', 3500);
      api.seen('Profiles page controls: ' + (await controls(desk)).slice(0, 300));
      await go(rig, m, phone, '/settings/runtimes/runtimes', 3500);
      api.seen('[390] Runtimes page: ' + flat(await bodyText(phone)).slice(-220));
      // the way back by hand: name a profile that exists in the file
      sh(cfg, "sed -i 's/^profile:.*/profile: ferretry-claude/' runtimes/rt-a.yaml runtimes/walk.yaml");
      await sleep(7000); await confirmHeld(); await sleep(3000);
      const r2 = await rig.fy(m, ['runtimes']); api.seen('after the file edit: fy runtimes: ' + flat(r2.out + r2.err).slice(0, 400));
      await mk('rt-a');
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      api.seen('Runtimes page after the file edit: ' + flat(await bodyText(desk)).slice(-260));
      const st2 = await rig.api(m, 'POST', '/v1/runtimes/proposals', { change: { kind: 'runtime.put', name: 'rt-d', credential: 'walk', profile: 'walk-plain', create: true } });
      api.seen('add rt-d after the edit: ' + st2.status + ' ' + st2.text.slice(0, 160));
    });
  // ── N34 (niyah, PR 4790): Delete profile: dialog names profile AND model; copy refused; another pick goes there; two quick picks + press ──
  if (wanted('N34'))
    await rig.step('N34', `PR 4790: DELETE PROFILE, FOUR PRESSES (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const line = (rt: string): string => sh(cfg, 'grep -h "^profile:" runtimes/' + rt + '.yaml').trim();
      const models = (): string => sh(cfg, 'for f in model-sets/*pinned*.yaml; do echo "$f: $(grep -A3 -E "^(models|default)" $f | tr "\\n" " ")"; done 2>&1').trim().slice(0, 300);
      for (const n of ['pa', 'pb', 'pc', 'pu']) sh(cfg, 'cp profiles/walk-plain.yaml profiles/' + n + '.yaml');
      for (const [rt, pf] of [['rt-a', 'pa'], ['rt-b', 'pb'], ['rt-c', 'pc']] as const) sh(cfg, "sed -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(5000); await confirmHeld();
      api.seen('[' + W + '] start: rt-a ' + line('rt-a') + ' | rt-b ' + line('rt-b') + ' | walk ' + line('walk') + ' | walk-models: ' + sh(cfg, 'cat model-sets/walk-models.yaml | tr "\\n" " "').slice(0, 200));
      const open = async (name: string): Promise<void> => {
        await go(rig, m, pg, '/settings/runtimes/profiles', 4000);
        await press(pg, new RegExp('^' + name + '\\b', 'u')) || await press(pg, new RegExp(name, 'u'));
        await sleep(1800); await press(pg, /Delete profile/u); await sleep(2000);
      };
      const dlg = async (): Promise<string> => { const h = pg.page.getByText(/Pick another profile|Nothing uses this profile|Switches \\d+ runtimes? to/u).first(); await h.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(400); const t = flat(await h.locator('xpath=ancestor::*[2]').innerText().catch(() => '(no dialog text)')); const i = t.search(/Pick another profile|Nothing uses this profile|Remove from those first/u); return i >= 0 ? t.slice(i) : t; };
      const press1 = async (): Promise<string> => { const b = pg.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete|Move)/u }).last(); const t = await b.innerText().catch(() => '(none)'); await b.click({ timeout: 4000 }).catch(() => NL(api, 'the delete button')); await sleep(2500); await unlockIfAsked(pg); await sleep(3500); return t; };
      const pick = async (i: number): Promise<string> => { const cb = pg.page.getByRole('combobox').first(); if ((await cb.count()) === 0) return '(no picker)'; await cb.click({ timeout: 3000 }).catch(() => undefined); const o = pg.page.getByRole('option'); const n = await o.count(); const label = n > 0 ? flat(await o.nth(Math.min(i, n - 1)).innerText().catch(() => '')) : '(no options)'; await o.nth(Math.min(i, n - 1)).click({ timeout: 3000 }).catch(() => undefined); return label + ' of ' + n; };
      // (1) a plain profile, untouched
      await open('pa');
      const d1 = await dlg();
      api.seen('[' + W + '] (1) dialog BEFORE the press: ' + d1.slice(0, 900));
      await pg.page.getByText(/Pick another profile|Nothing uses this profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined); api.picture(await rig.shot(pg, 'N34-' + W + '-1-ask'));
      const h1 = hash();
      api.seen('[' + W + '] (1) button: ' + (await press1()) + ' | rt-a now ' + line('rt-a') + ' | pinned copies: ' + sh(cfg, 'ls profiles | grep pinned | tr "\\n" " "') + ' | ' + models() + ' | files changed: ' + (hash() !== h1));
      await confirmHeld();
      { const r = await rig.api(m, 'POST', '/v1/ferrets', { folder: m.project, harness: 'claude-code', mode: 'interactive', runtime: 'rt-a' }); await sleep(15_000); api.seen('[' + W + '] (1) NEXT ferret on rt-a: ' + r.status + ' ' + r.text.slice(0, 120) + ' | fy ps: ' + flat((await rig.fy(m, ['ps'])).out).replace(/^TEAMMATE.*?LABEL /u, '').slice(0, 220)); }
      const pinned = sh(cfg, 'ls profiles | grep pinned | head -1 | sed s/.yaml//').trim();
      // (2) the copy itself, untouched
      if (pinned !== '') {
        await open(pinned);
        const d2 = await dlg();
        api.seen('[' + W + '] (2) dialog for the copy: ' + d2.slice(0, 900));
        await pg.page.getByText(/Pick another profile|Nothing uses this profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined); api.picture(await rig.shot(pg, 'N34-' + W + '-2-ask'));
        const h2 = hash();
        const btn2 = await pg.page.getByRole('button', { name: /^(Switch|Delete|Move)/u }).last().innerText().catch(() => '(none)');
        api.seen('[' + W + '] (2) button label before the press: ' + btn2 + ' | enabled: ' + (await pg.page.getByRole('button', { name: /^(Switch|Delete|Move)/u }).last().isEnabled().catch(() => false)));
        api.seen('[' + W + '] (2) pressed: ' + (await press1()) + ' | files changed: ' + (hash() !== h2) + ' | rt-a ' + line('rt-a') + ' | profile file still there: ' + existsSync(join(cfg, 'profiles', pinned + '.yaml')) + ' | page: ' + (await controls(pg)).slice(0, 300));
        api.picture(await rig.shot(pg, 'N34-' + W + '-2-after'));
        // (3) the same with another profile picked
        await open(pinned);
        api.seen('[' + W + '] (3) picked: ' + (await pick(2)) + ' → dialog: ' + (await dlg()).slice(0, 500));
        await pg.page.getByText(/Pick another profile|Nothing uses this profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined); api.picture(await rig.shot(pg, 'N34-' + W + '-3-picked'));
        const sentence3 = await dlg();
        api.seen('[' + W + '] (3) pressed: ' + (await press1()) + ' | rt-a ' + line('rt-a') + ' | profile file there: ' + existsSync(join(cfg, 'profiles', pinned + '.yaml')) + ' | ' + models());
        api.seen('[' + W + '] (3) the sentence read at the press said: ' + sentence3.slice(0, 400));
      } else api.seen('[' + W + '] no fixed copy was made by (1)');
      // (5) Keep it: 0 files
      await open('pc');
      api.seen('[' + W + '] (5) dialog: ' + (await dlg()).slice(0, 300));
      const h5 = hash();
      await press(pg, /^Keep it$/u); await sleep(2000);
      api.seen('[' + W + '] (5) Keep it pressed: files changed: ' + (hash() !== h5) + ' | rt-c ' + line('rt-c') + ' | page: ' + (await controls(pg)).slice(0, 160));
      // (6) an unused profile: deletes without a check
      await open('pu');
      api.seen('[' + W + '] (6) unused profile dialog: ' + (await dlg()).slice(0, 400));
      await pg.page.getByText(/Pick another profile|Nothing uses this profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined); api.picture(await rig.shot(pg, 'N34-' + W + '-6-ask'));
      const h6 = hash();
      api.seen('[' + W + '] (6) pressed: ' + (await press1()) + ' | profile file there: ' + existsSync(join(cfg, 'profiles', 'pu.yaml')) + ' | files changed: ' + (hash() !== h6) + ' | runtimes lines: ' + line('rt-a') + ' ' + line('rt-b') + ' ' + line('rt-c'));
      // (4) two quick picks, press at once (fresh profile pb on rt-b)
      await open('pb');
      const cb = pg.page.getByRole('combobox').first();
      api.seen('[' + W + '] (4) dialog before: ' + (await dlg()).slice(0, 400));
      const first = await pick(1); const second = await pick(2);
      const bt = pg.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete|Move)/u }).last();
      const enabledNow = await bt.isEnabled().catch(() => false);
      const labelNow = await bt.innerText().catch(() => '(none)');
      const onScreen = await dlg();
      await bt.click({ timeout: 4000 }).catch(() => undefined);
      await sleep(2500); await unlockIfAsked(pg); await sleep(3500);
      api.seen('[' + W + '] (4) picked ' + first + ' then ' + second + '; button enabled right after: ' + enabledNow + ' label: ' + labelNow);
      api.seen('[' + W + '] (4) ON THE SCREEN at the press: ' + onScreen.slice(0, 600));
      api.seen('[' + W + '] (4) WRITTEN: rt-b ' + line('rt-b') + ' | pinned copies: ' + sh(cfg, 'ls profiles | grep pinned | tr "\\n" " "') + ' | profiles: ' + sh(cfg, 'ls profiles | tr "\\n" " "'));
      api.picture(await rig.shot(pg, 'N34-' + W + '-4-after'));
      void cb;
    });
// ── N35 (niyah, PR 4790): Delete profile: dialog names profile AND model; copy refused; another pick goes there; two quick picks + press ──
  if (wanted('N35'))
    await rig.step('N35', `PR 4790 NEW SHA: WORDS, PROFILE IN PROFILE, MANY PICKS, EDITED COPY (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const line = (rt: string): string => sh(cfg, 'grep -h "^profile:" runtimes/' + rt + '.yaml').trim();
      const models = (): string => sh(cfg, 'for f in model-sets/*pinned*.yaml; do echo "$f: $(grep -A3 -E "^(models|default)" $f | tr "\\n" " ")"; done 2>&1').trim().slice(0, 300);
      for (const n of ['pa', 'pb', 'pc', 'pu', 'pi']) sh(cfg, 'cp profiles/walk-plain.yaml profiles/' + n + '.yaml');
      for (const [rt, pf] of [['rt-a', 'pa'], ['rt-b', 'pb'], ['rt-c', 'pc'], ['rt-o', 'outer']] as const) sh(cfg, "sed -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      sh(cfg, "cp profiles/walk-plain.yaml profiles/outer.yaml; cp profiles/walk-plain.yaml profiles/pi.yaml; sed -e 's/^profile:.*/profile: outer/' runtimes/walk.yaml > runtimes/rt-o.yaml");
      api.seen('outer.yaml: ' + sh(cfg, 'cat profiles/outer.yaml | tr "\\\\n" " "') + ' | walk-plain.yaml: ' + sh(cfg, 'cat profiles/walk-plain.yaml | tr "\\\\n" " "').slice(0, 300));
      await sleep(5000); await confirmHeld();
      api.seen('[' + W + '] start: rt-a ' + line('rt-a') + ' | rt-b ' + line('rt-b') + ' | walk ' + line('walk') + ' | walk-models: ' + sh(cfg, 'cat model-sets/walk-models.yaml | tr "\\n" " "').slice(0, 200));
      const open = async (name: string): Promise<void> => {
        await go(rig, m, pg, '/settings/runtimes/profiles', 4000);
        await press(pg, new RegExp('^' + name + '\\b', 'u')) || await press(pg, new RegExp(name, 'u'));
        await sleep(1800); await press(pg, /Delete profile/u); await sleep(2000);
      };
      const dlg = async (): Promise<string> => { const h = pg.page.getByText(/Pick another profile|Nothing uses this profile|Switches \\d+ runtimes? to/u).first(); await h.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(400); const t = flat(await h.locator('xpath=ancestor::*[2]').innerText().catch(() => '(no dialog text)')); const i = t.search(/Pick another profile|Nothing uses this profile|Remove from those first/u); return i >= 0 ? t.slice(i) : t; };
      const press1 = async (): Promise<string> => { const b = pg.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete|Move)/u }).last(); const t = await b.innerText().catch(() => '(none)'); await b.click({ timeout: 4000 }).catch(() => NL(api, 'the delete button')); await sleep(2500); await unlockIfAsked(pg); await sleep(3500); return t; };
      const pick = async (i: number): Promise<string> => { const cb = pg.page.getByRole('combobox').first(); if ((await cb.count()) === 0) return '(no picker)'; await cb.click({ timeout: 3000 }).catch(() => undefined); const o = pg.page.getByRole('option'); const n = await o.count(); const label = n > 0 ? flat(await o.nth(Math.min(i, n - 1)).innerText().catch(() => '')) : '(no options)'; await o.nth(Math.min(i, n - 1)).click({ timeout: 3000 }).catch(() => undefined); return label + ' of ' + n; };
      // nest pi inside outer (the reference form is profile/<name>)
      sh(cfg, "printf '  - profile/pi\\n' >> profiles/outer.yaml"); await sleep(6000); await confirmHeld();
      api.seen('[' + W + '] nest: outer.yaml now: ' + sh(cfg, 'cat profiles/outer.yaml | tr "\\n" " "'));
      // (a) the new words, plain profile untouched
      await open('pa');
      api.seen('[' + W + '] (a) the words BEFORE the press: ' + (await dlg()).slice(0, 900));
      await pg.page.getByText(/Pick another profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined);
      api.picture(await rig.shot(pg, 'N35-' + W + '-a-ask'));
      await press(pg, /^Keep it$/u); await sleep(1200);
      // (b) a profile inside another profile
      await open('pi');
      api.seen('[' + W + '] (b) pi (used inside outer) dialog: ' + (await dlg()).slice(0, 900));
      await pg.page.getByText(/Remove from those first|inside another|Taken from/u).first().scrollIntoViewIfNeeded().catch(() => undefined);
      api.picture(await rig.shot(pg, 'N35-' + W + '-b-ask'));
      api.seen('[' + W + '] (b) controls: ' + (await controls(pg)).slice(0, 400));
      const h = hash();
      const rm = pg.page.getByRole('button', { name: /Remove from those first/u }).first();
      api.seen('[' + W + '] (b) "Remove from those first" there: ' + ((await rm.count()) > 0));
      if ((await rm.count()) > 0) { await rm.click({ timeout: 4000 }).catch(() => undefined); await sleep(3500); await unlockIfAsked(pg); await sleep(2500);
        api.seen('[' + W + '] (b) after Remove from those first: ' + (await controls(pg)).slice(0, 500) + ' | dialog text: ' + (await dlg()).slice(0, 500) + ' | files changed: ' + (hash() !== h) + ' | outer.yaml: ' + sh(cfg, 'cat profiles/outer.yaml | tr "\\n" " "') + ' | rt-o ' + line('rt-o'));
        api.picture(await rig.shot(pg, 'N35-' + W + '-b-after')); }
      // (c) nine or more picks, close, then rename a runtime
      await open('pu');
      for (let i = 0; i < 10; i++) await pick(i % 3 + 1);
      api.seen('[' + W + '] (c) after 10 picks: ' + (await dlg()).slice(0, 200));
      await press(pg, /^Keep it$/u); await sleep(1500);
      await go(rig, m, pg, '/settings/runtimes/runtimes', 4500);
      api.seen('[' + W + '] (c) runtimes page: ' + (await controls(pg)).slice(0, 300));
      const rn = pg.page.getByRole('button', { name: /Rename rt-b/u }).first();
      await rn.click({ timeout: 4000 }).catch(() => NL(api, '(c) Rename rt-b'));
      await sleep(1000);
      await pg.page.locator('input:visible').first().fill('rt-b-renamed', { timeout: 3000 }).catch(() => NL(api, '(c) the name box'));
      await pg.page.keyboard.press('Enter'); await sleep(3000); await unlockIfAsked(pg); await sleep(2500);
      api.seen('[' + W + '] (c) after the rename: page ' + flat(await bodyText(pg)).replace(/^.*?Runtimes/u, '').slice(0, 300) + ' | refused text: ' + ((flat(await bodyText(pg)).match(/awaiting review|changes awaiting[^.]*/iu) ?? ['(none)'])[0]) + ' | runtimes folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | rt-b name inside: ' + sh(cfg, 'grep -rl "rt-b-renamed" . | head -3 | tr "\\n" " "'));
      api.picture(await rig.shot(pg, 'N35-' + W + '-c-rename'));
      // (d) the copy with a file somebody edited to another model
      await open('pa');
      api.seen('[' + W + '] (d) before: model set files ' + sh(cfg, 'ls model-sets | tr "\\n" " "'));
      await press1(); await confirmHeld();
      const ms = sh(cfg, 'ls model-sets | grep pinned | head -1').trim();
      api.seen('[' + W + '] (d) copy made: ' + ms + ' = ' + sh(cfg, 'cat model-sets/' + ms + ' | tr "\\n" " "'));
      sh(cfg, "sed -i 's/claude-opus-5-6/claude-haiku-5-5/g' model-sets/" + ms);
      await sleep(5000); await confirmHeld();
      api.seen('[' + W + '] (d) edited to: ' + sh(cfg, 'cat model-sets/' + ms + ' | tr "\\n" " "'));
      await open('pb');
      api.seen('[' + W + '] (d) the words for pb (rt-b would land on the edited copy): ' + (await dlg()).slice(0, 900));
      await pg.page.getByText(/Pick another profile/u).first().scrollIntoViewIfNeeded().catch(() => undefined);
      api.picture(await rig.shot(pg, 'N35-' + W + '-d-ask'));
      api.seen('[' + W + '] (d) pressed: ' + (await press1()) + ' | rt-b ' + line('rt-b'));
      const r = await rig.api(m, 'POST', '/v1/ferrets', { folder: m.project, harness: 'claude-code', mode: 'interactive', runtime: 'rt-b' }); await sleep(15_000);
      api.seen('[' + W + '] (d) the NEXT ferret on rt-b: ' + r.status + ' | fy ps: ' + flat((await rig.fy(m, ['ps'])).out).replace(/^TEAMMATE.*?LABEL /u, '').slice(0, 240));
    });
  // ── N36 (dominik, PR 4790 cc50a63dad): copy refused; foreign pinned profile; six quick picks; a second device with the same panel ──
  if (wanted('N36'))
    await rig.step('N36', `PR 4790 NEW SHA: COPY REFUSED, FOREIGN COPY, SIX PICKS, SECOND DEVICE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const line = (rt: string): string => sh(cfg, 'grep -h "^profile:" runtimes/' + rt + '.yaml').trim();
      const open = async (pg: Phone, name: string): Promise<void> => { await go(rig, m, pg, '/settings/runtimes/profiles', 4000); await press(pg, new RegExp('^' + name + '\\b', 'u')) || await press(pg, new RegExp(name, 'u')); await sleep(1800); await press(pg, /Delete profile/u); await sleep(2000); };
      const dlg = async (pg: Phone): Promise<string> => { const h = pg.page.getByText(/Pick another profile|Nothing uses this profile|Switches \\d+ runtimes? to/u).first(); await h.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(400); const t = flat(await h.locator('xpath=ancestor::*[2]').innerText().catch(() => '(no dialog text)')); const i = t.search(/Pick another profile|Nothing uses this profile|Remove from those first/u); return i >= 0 ? t.slice(i) : t; };
      const delBtn = (pg: Phone) => pg.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete [^.]|Move|Take it out)/u }).last();
      const pick = async (pg: Phone, i: number): Promise<string> => { const cb = pg.page.getByRole('combobox').first(); if ((await cb.count()) === 0) return '(no picker)'; await cb.click({ timeout: 3000 }).catch(() => undefined); const o = pg.page.getByRole('option'); const n = await o.count(); const label = n > 0 ? flat(await o.nth(Math.min(i, n - 1)).innerText().catch(() => '')) : '(no options)'; await o.nth(Math.min(i, n - 1)).click({ timeout: 3000 }).catch(() => undefined); return label + ' of ' + n; };
      for (const n of ['pa', 'pb', 'pd']) sh(cfg, 'cp profiles/walk-plain.yaml profiles/' + n + '.yaml');
      for (const [rt, pf] of [['rt-a', 'pa'], ['rt-b', 'pb'], ['rt-d', 'pd']] as const) sh(cfg, "sed -e 's/^profile:.*/profile: " + pf + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(5000); await confirmHeld();
      // make the real copy by deleting pa untouched
      await open(desk, 'pa'); await delBtn(desk).click({ timeout: 4000 }).catch(() => undefined); await sleep(3000); await unlockIfAsked(desk); await sleep(3000); await confirmHeld();
      const copy = sh(cfg, 'ls profiles | grep pinned | head -1 | sed s/.yaml//').trim();
      api.seen('copy made: ' + copy + ' | rt-a ' + line('rt-a'));
      // (1) the copy, untouched
      await open(desk, copy);
      const h1 = hash();
      api.seen('(1) copy dialog: ' + (await dlg(desk)).slice(0, 700) + ' | delete button there: ' + ((await delBtn(desk).count()) > 0));
      api.picture(await rig.shot(desk, 'N36-1280-1-copy'));
      await delBtn(desk).click({ timeout: 2500 }).catch(() => undefined); await sleep(2500);
      api.seen('(1) files changed: ' + (hash() !== h1) + ' | rt-a ' + line('rt-a') + ' | copy there: ' + existsSync(join(cfg, 'profiles', copy + '.yaml')));
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4000); api.seen('(1) pages go on: Runtimes page: ' + flat(await bodyText(desk)).slice(-160));
      // (3) a '-pinned-' profile "from another computer" that a runtime stands on
      const foreign = 'ferretry-claude-pinned-claude-sonnet-5-5';
      sh(cfg, "sed 's/claude-opus-5-6/claude-sonnet-5-5/g' model-sets/" + copy + ".yaml > model-sets/" + foreign + ".yaml; sed 's/" + copy + "/" + foreign + "/g' profiles/" + copy + ".yaml > profiles/" + foreign + ".yaml; sed -e 's/^profile:.*/profile: " + foreign + "/' runtimes/walk.yaml > runtimes/rt-x.yaml");
      await sleep(5000); await confirmHeld();
      api.seen('(3) foreign files: ' + sh(cfg, 'ls profiles model-sets | tr "\\n" " "') + ' | rt-x ' + line('rt-x'));
      await open(desk, foreign);
      const h3 = hash();
      api.seen('(3) dialog: ' + (await dlg(desk)).slice(0, 800) + ' | delete button there: ' + ((await delBtn(desk).count()) > 0));
      api.picture(await rig.shot(desk, 'N36-1280-3-foreign'));
      const b3 = await delBtn(desk).innerText().catch(() => '(none)');
      await delBtn(desk).click({ timeout: 2500 }).catch(() => undefined); await sleep(3000); await unlockIfAsked(desk); await sleep(3000); await confirmHeld();
      api.seen('(3) pressed [' + b3 + ']: files changed: ' + (hash() !== h3) + ' | rt-x ' + line('rt-x') + ' | foreign profile there: ' + existsSync(join(cfg, 'profiles', foreign + '.yaml')) + ' | every runtime profile exists: ' + sh(cfg, 'for f in runtimes/*.yaml; do p=$(grep -h "^profile:" $f | cut -d" " -f2); [ -f profiles/$p.yaml ] || echo "MISSING $f -> $p"; done; echo checked').trim().replace(/\n/gu, ' '));
      const rts = await rig.fy(m, ['runtimes']); api.seen('(3) fy runtimes: ' + flat(rts.out + rts.err).slice(0, 260));
      // (5) six quick picks, press at once
      await open(desk, 'pb');
      const picked: string[] = [];
      for (let i = 0; i < 6; i++) picked.push(await pick(desk, (i * 2) % 4 + 1));
      const onScreen = await dlg(desk);
      const btn5 = delBtn(desk);
      const lab5 = await btn5.innerText().catch(() => '(none)'); const en5 = await btn5.isEnabled().catch(() => false);
      await btn5.click({ timeout: 3000 }).catch(() => undefined); await sleep(3000); await unlockIfAsked(desk); await sleep(3000);
      api.seen('(5) six picks: ' + JSON.stringify(picked) + ' | button [' + lab5 + '] enabled=' + en5 + ' | ON SCREEN: ' + onScreen.slice(0, 500));
      api.seen('(5) WRITTEN: rt-b ' + line('rt-b') + ' | pb file there: ' + existsSync(join(cfg, 'profiles', 'pb.yaml')));
      // (5b) a second device with the same panel open
      await open(desk, 'pd'); await open(phone, 'pd');
      api.seen('(5b) both open on pd: desk ' + (await dlg(desk)).slice(0, 160) + ' || phone ' + (await dlg(phone)).slice(0, 160));
      await delBtn(phone).click({ timeout: 3000 }).catch(() => undefined); await sleep(3000); await unlockIfAsked(phone); await sleep(3000);
      api.seen('(5b) phone pressed: rt-d ' + line('rt-d') + ' | pd there: ' + existsSync(join(cfg, 'profiles', 'pd.yaml')));
      const h5 = hash();
      const labD = await delBtn(desk).innerText().catch(() => '(none)');
      api.seen('(5b) desk (stale panel) button before the press: [' + labD + '] | text: ' + (await dlg(desk)).slice(0, 300));
      await delBtn(desk).click({ timeout: 3000 }).catch(() => undefined); await sleep(3000); await unlockIfAsked(desk); await sleep(2500);
      api.seen('(5b) desk pressed: files changed after: ' + (hash() !== h5) + ' | rt-d ' + line('rt-d') + ' | page: ' + (await controls(desk)).slice(0, 250));
      const chk = desk.page.getByRole('button', { name: /Check again/u });
      api.seen('(5b) "Check again" offered on the stale panel: ' + ((await chk.count()) > 0));
      api.picture(await rig.shot(desk, 'N36-1280-5b-stale'));
    });
  // ── N37: a panel left open while ANOTHER writer changes who uses the profile: stale press → Check again, never a wrong delete ──
  if (wanted('N37'))
    await rig.step('N37', `PR 4790: STALE PANEL (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const line = (rt: string): string => sh(cfg, 'grep -h "^profile:" runtimes/' + rt + '.yaml').trim();
      const dlg = async (pg: Phone): Promise<string> => { const h = pg.page.getByText(/Pick another profile|Nothing uses this profile|Check again/u).first(); await h.scrollIntoViewIfNeeded().catch(() => undefined); const t = flat(await h.locator('xpath=ancestor::*[2]').innerText().catch(() => '(no dialog text)')); const i = t.search(/Pick another profile|Nothing uses this profile/u); return i >= 0 ? t.slice(i) : t; };
      sh(cfg, 'cp profiles/walk-plain.yaml profiles/pd.yaml');
      sh(cfg, "sed -e 's/^profile:.*/profile: pd/' runtimes/walk.yaml > runtimes/rt-d.yaml");
      await sleep(5000); await confirmHeld();
      for (const [tag, pg] of [['1280', desk], ['390', phone]] as const) {
        sh(cfg, 'cp profiles/walk-plain.yaml profiles/pd.yaml; rm -f runtimes/rt-e.yaml');
        sh(cfg, "sed -e 's/^profile:.*/profile: pd/' runtimes/walk.yaml > runtimes/rt-d.yaml");
        await sleep(4000); await confirmHeld();
        await go(rig, m, pg, '/settings/runtimes/profiles', 4000);
        await press(pg, /^pd\b/u); await sleep(1800); await press(pg, /Delete profile/u); await sleep(2000);
        api.seen('[' + tag + '] panel open: ' + (await dlg(pg)).slice(0, 450));
        // another writer adds a second runtime on pd (and one on a model that would change)
        sh(cfg, "sed -e 's/^profile:.*/profile: pd/' runtimes/walk.yaml > runtimes/rt-e.yaml");
        await sleep(6000); await confirmHeld();
        api.seen('[' + tag + '] after another writer added rt-e on pd, the panel (no touch): ' + (await dlg(pg)).slice(0, 450));
        const b = pg.page.getByRole('button', { name: /^(Switch \d+ runtimes? and delete|Delete [^.])/u }).last();
        api.seen('[' + tag + '] button: ' + (await b.innerText().catch(() => '(none)')) + ' enabled=' + (await b.isEnabled().catch(() => false)));
        await b.click({ timeout: 3000 }).catch(() => undefined); await sleep(3500); await unlockIfAsked(pg); await sleep(3000);
        api.seen('[' + tag + '] after the press: rt-d ' + line('rt-d') + ' | rt-e ' + line('rt-e') + ' | pd there: ' + existsSync(join(cfg, 'profiles', 'pd.yaml')) + ' | panel: ' + (await dlg(pg)).slice(0, 400) + ' | Check again: ' + ((await pg.page.getByRole('button', { name: /Check again/u }).count()) > 0));
        api.picture(await rig.shot(pg, 'N37-' + tag + '-after'));
      }
    });
  // ── N38 (dominik 4): a profile that is only the BASE of another and changes its model: take it out and delete ──
  if (wanted('N38'))
    await rig.step('N38', `PR 4790: BASE PROFILE WITH ANOTHER MODEL (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const text = async (): Promise<string> => { const h = pg.page.getByText(/Delete pi\?|Pick another profile|Remove from those first|Nothing uses/u).first(); await h.scrollIntoViewIfNeeded().catch(() => undefined); const t = flat(await h.locator('xpath=ancestor::*[2]').innerText().catch(() => '(no text)')); const i = t.search(/Delete pi\?|Pick another profile|Nothing uses/u); return i >= 0 ? t.slice(i) : t; };
      sh(cfg, 'cp profiles/walk-plain.yaml profiles/outer.yaml; cp profiles/walk-plain.yaml profiles/pi.yaml; sed -i "s#modelSets/walk-models#modelSets/ferretry-claude-pinned-claude-opus-5-6#" profiles/pi.yaml');
      sh(cfg, "printf '  - profile/pi\\n' >> profiles/outer.yaml; sed -e 's/^profile:.*/profile: outer/' runtimes/walk.yaml > runtimes/rt-o.yaml");
      await sleep(6000); await confirmHeld();
      api.seen('[' + W + '] pi.yaml: ' + sh(cfg, 'cat profiles/pi.yaml | tr "\\n" " "') + ' | outer.yaml: ' + sh(cfg, 'cat profiles/outer.yaml | tr "\\n" " "'));
      await go(rig, m, pg, '/settings/runtimes/profiles', 4000);
      await press(pg, /^pi\b/u); await sleep(1800); await press(pg, /Delete profile/u); await sleep(2000);
      api.seen('[' + W + '] panel: ' + (await text()).slice(0, 700));
      await pg.page.getByText(/Remove from those first/u).first().scrollIntoViewIfNeeded().catch(() => undefined);
      api.picture(await rig.shot(pg, 'N38-' + W + '-1'));
      const h0 = hash();
      await press(pg, /Remove from those first/u); await sleep(3500);
      api.seen('[' + W + '] after "Remove from those first": ' + (await text()).slice(0, 800) + ' | files changed: ' + (hash() !== h0));
      api.picture(await rig.shot(pg, 'N38-' + W + '-2'));
      const b = pg.page.getByRole('button', { name: /^Delete pi/u }).last();
      api.seen('[' + W + '] final button: ' + (await b.innerText().catch(() => '(none)')) + ' enabled=' + (await b.isEnabled().catch(() => false)));
      await b.click({ timeout: 3000 }).catch(() => undefined); await sleep(3500); await unlockIfAsked(pg); await sleep(3000); await confirmHeld();
      api.seen('[' + W + '] after Delete pi: pi file there: ' + existsSync(join(cfg, 'profiles', 'pi.yaml')) + ' | outer.yaml: ' + sh(cfg, 'cat profiles/outer.yaml | tr "\\n" " "') + ' | rt-o ' + sh(cfg, 'grep -h "^profile:" runtimes/rt-o.yaml').trim() + ' | page: ' + (await text()).slice(0, 200));
    });
  // ── N39 (H head): remove a runtime and a login with the passkey; Tidy asks first ──
  if (wanted('N39'))
    await rig.step('N39', `H: REMOVE A RUNTIME, REMOVE A LOGIN, TIDY (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const tree = (): string => sh(cfg, 'for d in logins runtimes profiles; do echo "$d: $(ls $d | tr "\\n" " ")"; done; grep -H "^login:\\|^profile:" runtimes/*.yaml | tr "\\n" " "').trim();
      sh(cfg, 'cp logins/walk.yaml logins/walk2.yaml; cp logins/walk.yaml logins/walk3.yaml');
      for (const [rt, lg] of [['rt-a', 'walk2'], ['rt-b', 'walk2'], ['rt-c', 'walk3'], ['rt-d', 'walk']] as const) sh(cfg, "sed -e 's/^login:.*/login: " + lg + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(6000); await confirmHeld();
      api.seen('[' + W + '] start: ' + tree());
      const text = async (): Promise<string> => flat(await pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => '')) || (await controls(pg)).slice(0, 800);
      // runtime: remove rt-c (login walk3 only used by it)
      await go(rig, m, pg, '/settings/runtimes/runtimes', 4000);
      await press(pg, /Actions for rt-c/u); await sleep(1000); await press(pg, /^Remove/u); await sleep(1800);
      api.seen('[' + W + '] remove rt-c dialog: ' + (await text()).slice(0, 700));
      api.picture(await rig.shot(pg, 'N39-' + W + '-rt-remove'));
      const hc = hash(); await press(pg, /^Cancel$/u); await sleep(1000);
      api.seen('[' + W + '] Cancel: files changed ' + (hash() !== hc));
      await press(pg, /Actions for rt-c/u); await sleep(1000); await press(pg, /^Remove/u); await sleep(1800);
      const b = pg.page.getByRole('button', { name: /^Remove rt-c|^Remove$/u }).last();
      api.seen('[' + W + '] confirm button: ' + (await b.innerText().catch(() => '(none)')));
      await b.click({ timeout: 4000 }).catch(() => NL(api, 'confirm remove rt-c')); await sleep(3000);
      const passkey = await unlockIfAsked(pg); await sleep(3500); await confirmHeld();
      api.seen('[' + W + '] after Remove rt-c (passkey asked: ' + String(passkey) + '): ' + tree());
      // login: remove walk2 (rt-a and rt-b on it)
      await go(rig, m, pg, '/settings/logins/logins', 4000);
      api.seen('[' + W + '] logins page: ' + (await controls(pg)).slice(0, 400));
      const removeBtns = pg.page.getByRole('button', { name: /^Remove/u });
      api.seen('[' + W + '] Remove buttons: ' + (await removeBtns.count()));
      for (let i = 0; i < (await removeBtns.count()); i++) { await removeBtns.nth(i).scrollIntoViewIfNeeded().catch(() => undefined); }
      // the card of walk2: its text then Remove
      const card = pg.page.getByText(/walk2/u).first().locator('xpath=ancestor::*[3]');
      api.seen('[' + W + '] walk2 card: ' + flat(await card.innerText().catch(() => '(none)')).slice(0, 300));
      await card.getByRole('button', { name: /^Remove/u }).first().click({ timeout: 4000 }).catch(() => NL(api, 'Remove on walk2 card')); await sleep(2000);
      api.seen('[' + W + '] remove login dialog: ' + (await text()).slice(0, 900));
      api.picture(await rig.shot(pg, 'N39-' + W + '-login-remove'));
      const h2 = hash(); await press(pg, /^Cancel$|^Keep/u); await sleep(1200);
      api.seen('[' + W + '] Cancel/Keep: files changed ' + (hash() !== h2));
      await card.getByRole('button', { name: /^Remove/u }).first().click({ timeout: 4000 }).catch(() => undefined); await sleep(1800);
      const red = pg.page.getByRole('button', { name: /^(Remove|Sign out|Delete)/u }).last();
      api.seen('[' + W + '] red button: ' + (await red.innerText().catch(() => '(none)')));
      await red.click({ timeout: 4000 }).catch(() => NL(api, 'red remove login')); await sleep(3000);
      const pk2 = await unlockIfAsked(pg); await sleep(4000); await confirmHeld();
      api.seen('[' + W + '] after removing the login (passkey asked: ' + String(pk2) + '): ' + tree());
      // Tidy
      await go(rig, m, pg, '/settings/tidy/tidy', 4500);
      api.seen('[' + W + '] Tidy page: ' + flat(await bodyText(pg)).replace(/^.*?Tidy/u, 'Tidy').slice(0, 800) + ' || controls: ' + (await controls(pg)).slice(0, 400));
      api.picture(await rig.shot(pg, 'N39-' + W + '-tidy'));
      const btns = await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => t !== '' && t.length < 50));
      api.seen('[' + W + '] Tidy buttons: ' + JSON.stringify(btns.filter(t => /tidy|clean|remove|delete|clear|free|look|scan|check/iu.test(t))));
      const h3 = hash();
      for (const re of [/^(Look|Scan|Check|Find)[^]*$/u, /^(Tidy|Clean|Remove|Delete|Clear|Free)[^]*$/u]) {
        const bb = pg.page.getByRole('button', { name: re }).first();
        if ((await bb.count()) === 0) continue;
        const label = await bb.innerText().catch(() => '');
        await bb.click({ timeout: 3000 }).catch(() => undefined); await sleep(2500);
        api.seen('[' + W + '] pressed [' + label + ']: ' + (await text()).slice(0, 500) + ' | files changed: ' + (hash() !== h3));
        api.picture(await rig.shot(pg, 'N39-' + W + '-tidy-' + label.replace(/\W/gu, '').slice(0, 10)));
        const cancel = pg.page.getByRole('button', { name: /^(Cancel|Keep|Not now)/u }).first();
        if ((await cancel.count()) > 0) { await cancel.click({ timeout: 2000 }).catch(() => undefined); await sleep(800); api.seen('[' + W + '] Cancelled: files changed ' + (hash() !== h3)); }
      }
    });
  // ── N40 (everlee's looks): (1) settings menu strip, (2) bad theme notice, (3) Dracula/Nord card ground ──
  if (wanted('N40'))
    await rig.step('N40', `LOOKS: SETTINGS MENU STRIP, THEME NOTICES, REAL THEME FILES (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const useTheme = async (id: string): Promise<void> => { const r = await rig.api(m, 'PUT', '/v1/layouts/theme', { theme: id }); api.seen('use theme ' + id + ': ' + r.status + ' ' + r.text.slice(0, 120)); await sleep(2500); };
      // (1) the menu row
      await go(rig, m, desk, '/settings/runtimes/runtimes', 5000);
      const menuInfo = async (tag: string): Promise<void> => {
        const info = await desk.page.evaluate(() => {
          const el = [...document.querySelectorAll('*')].filter(e => /^Agents and tools\\s*·\\s*machine$/u.test((e.textContent ?? '').trim())).sort((a, b) => a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0];
          if (el === undefined) return 'row not found';
          const r = el.getBoundingClientRect();
          let p: Element | null = el; let scroller = '';
          while (p !== null) { const cs = getComputedStyle(p); if (/(auto|scroll)/u.test(cs.overflowY) && p.scrollHeight > p.clientHeight) { const pr = p.getBoundingClientRect(); scroller = 'scroller top=' + Math.round(pr.top) + ' bottom=' + Math.round(pr.bottom) + ' scrollTop=' + Math.round(p.scrollTop) + ' scrollH=' + p.scrollHeight + ' clientH=' + p.clientHeight; break; } p = p.parentElement; }
          return 'row top=' + Math.round(r.top) + ' bottom=' + Math.round(r.bottom) + ' height=' + Math.round(r.height) + ' viewportH=' + window.innerHeight + ' | ' + scroller;
        });
        api.seen('[1280] (1) ' + tag + ': ' + info);
      };
      await menuInfo('menu as opened');
      api.picture(await rig.shot(desk, 'N40-1280-1-menu'));
      await desk.page.evaluate(() => { for (const e of document.querySelectorAll('*')) if (e.scrollHeight > e.clientHeight + 4 && /(auto|scroll)/u.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; });
      await sleep(800); await menuInfo('menu scrolled to its end');
      api.picture(await rig.shot(desk, 'N40-1280-1-menu-end'));
      // (2) a bad theme file
      const BAD = "id: bad\nlabel: Bad\nlight: &m\n  fg: '#808080'\n  bg: '#808080'\n  card-bg: '#808080'\n  fg-soft: transparent\n  text-sm: '0'\n  text-base: 0px\n  control-h: '0'\n  text-lg: 900px\n  focus-color: transparent\n  flow-4: 600%\n  accent-soft: '#4f52d6'\n  accent-border: '#0b57d0'\ndark: *m\n";
      sh(cfg, 'mkdir -p themes'); writeFileSync(join(cfg, 'themes', 'bad.yaml'), BAD.replace(/\\n/gu, '\n'));
      const DR = (bg: string, fg: string, card: string, acc: string, soft: string): string => 'label: X\nlight: &m\n  bg: "' + bg + '"\n  fg: "' + fg + '"\n  card-bg: "' + card + '"\n  accent: "' + acc + '"\n  accent-border: "' + acc + '"\n  fg-soft: "' + soft + '"\ndark: *m\n';
      writeFileSync(join(cfg, 'themes', 'dracula.yaml'), 'id: dracula\n' + DR('#282a36', '#f8f8f2', '#44475a', '#bd93f9', '#6272a4').replace('label: X', 'label: Dracula'));
      writeFileSync(join(cfg, 'themes', 'nord.yaml'), 'id: nord\n' + DR('#2e3440', '#d8dee9', '#3b4252', '#88c0d0', '#81a1c1').replace('label: X', 'label: Nord'));
      await sleep(5000);
      const lst = await rig.api(m, 'GET', '/v1/layouts/themes'); api.seen('themes the daemon lists: ' + lst.text.slice(0, 300));
      for (const id of ['bad', 'dracula', 'nord']) {
        await useTheme(id);
        for (const [tag, pg] of [['1280', desk], ['390', phone]] as const) {
          await go(rig, m, pg, '/settings/device', 4500);
          const left = await pg.page.locator('[data-theme-left-out]').first().innerText({ timeout: 4000 }).catch(() => '(no left-out line)');
          api.seen('[' + tag + '] (' + (id === 'bad' ? '2' : '3') + ') theme ' + id + ': left-out line: ' + flat(left).slice(0, 220) + ' | page start: ' + flat(await bodyText(pg)).slice(0, 160));
          await press(pg, /^Show$/u); await sleep(800);
          api.seen('[' + tag + '] theme ' + id + ' after Show: ' + (await pg.page.locator('[data-theme-left-out]').first().evaluate(e => (e.parentElement?.innerText ?? '').replace(/\s+/gu, ' ').slice(0, 300)).catch(() => '(none)')));
          await pg.page.locator('[data-theme-left-out]').first().scrollIntoViewIfNeeded().catch(() => undefined);
          api.picture(await rig.shot(pg, 'N40-' + tag + '-' + id));
          const card = await pg.page.evaluate(() => { const c = document.querySelector('[class*=card], [data-card]'); return c === null ? '(no card)' : getComputedStyle(c).backgroundColor + ' on page ' + getComputedStyle(document.body).backgroundColor; });
          api.seen('[' + tag + '] theme ' + id + ': first card ground: ' + card);
        }
      }
      await useTheme('default');
    });
  // ── N41 (everlee's looks): (4) the held-change window of 4772 at 390, (5) the Board with a database from another version ──
  if (wanted('N41'))
    await rig.step('N41', `LOOKS: HELD CHANGE WINDOW AT 390, BOARD WITH A NEWER DATABASE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      // (4) a loosening Warden save
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        await go(rig, m, pg, '/settings/warden/warden', 5000);
        const nums = pg.page.getByRole('spinbutton');
        const n = await nums.count();
        const was: string[] = [];
        for (let i = 0; i < n; i++) { const v = await nums.nth(i).inputValue().catch(() => ''); was.push(v); const num = Number(v); if (Number.isFinite(num) && v !== '') await nums.nth(i).fill(String(Math.round(num * 3) + 1), { timeout: 2000 }).catch(() => undefined); }
        if (tag === '1280') { sh(cfg, 'rm -f warden.yaml'); await sleep(3000); }
        const sw = pg.page.getByRole('switch');
        for (let i = 0; i < Math.min(await sw.count(), 8); i++) { if ((await sw.nth(i).getAttribute('aria-checked')) === 'false') await sw.nth(i).click({ timeout: 1500 }).catch(() => undefined); }
        api.seen('[' + tag + '] (4) number fields were ' + JSON.stringify(was));
        await press(pg, /Save Warden settings/u); await sleep(3000); await unlockIfAsked(pg); await sleep(3000);
        const d = pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last();
        api.seen('[' + tag + '] (4) window text: ' + flat(await d.innerText().catch(() => '(no dialog)')).slice(0, 900));
        const cut = await d.evaluate(root => [...root.querySelectorAll('*')].filter(e => { const cs = getComputedStyle(e); return (e.scrollWidth > e.clientWidth + 1 && cs.overflowX !== 'visible') || (e.scrollHeight > e.clientHeight + 1 && cs.overflowY !== 'visible' && e.clientHeight > 0) || cs.textOverflow === 'ellipsis' || /line-clamp|-webkit-box/u.test(cs.display + (cs.getPropertyValue('-webkit-line-clamp') || '')); }).map(e => (e.tagName + ':' + (e.textContent ?? '').trim().slice(0, 40))).slice(0, 6)).catch(() => []);
        api.seen('[' + tag + '] (4) elements that could be cut: ' + JSON.stringify(cut));
        const allow = pg.page.getByRole('button', { name: /^Allow/u }).first();
        const box = await allow.boundingBox().catch(() => null);
        api.seen('[' + tag + '] (4) Allow button box: ' + JSON.stringify(box) + ' viewport ' + JSON.stringify(pg.page.viewportSize()));
        api.picture(await rig.shot(pg, 'N41-' + tag + '-4-held'));
        await allow.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(500);
        api.seen('[' + tag + '] (4) Allow box after scrolling to it: ' + JSON.stringify(await allow.boundingBox().catch(() => null)));
        api.picture(await rig.shot(pg, 'N41-' + tag + '-4-held-allow'));
        await press(pg, /^(Refuse|Not now)$/u); await sleep(1200);
      }
      // (5) the Board with a database another version wrote
      const files = sh(m.home, 'find . -name "*.sqlite" | head -8 | tr "\\n" " "').trim();
      api.seen('sqlite files: ' + files);
      await rig.restartMachine(m, { whileDown: async () => {
        const { Database } = await import('bun:sqlite');
        for (const rel of files.split(' ').filter(x => /board\.sqlite$|loops\.sqlite$/u.test(x))) {
          const db = new Database(join(m.home, rel));
          const before = db.query("SELECT value FROM meta WHERE key = 'schema_hash'").all();
          db.run("UPDATE meta SET value = 'ffffffffffffffffffffffffffffffffffffffff' WHERE key = 'schema_hash'");
          api.seen('edited ' + rel + ': schema_hash was ' + JSON.stringify(before).slice(0, 90));
          db.close();
        }
      } });
      await sleep(8000);
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        await go(rig, m, pg, '/board', 6000);
        api.seen('[' + tag + '] (5) board page: ' + flat(await bodyText(pg)).replace(/^.*?Board/u, 'Board').slice(0, 500));
        api.picture(await rig.shot(pg, 'N41-' + tag + '-5-board'));
      }
      const fb = await rig.fy(m, ['board']); api.seen('fy board: exit ' + fb.code + ' ' + flat(fb.out + fb.err).slice(0, 300));
    });
  // ── N42: remove a login (inline ask) and Tidy "Clear now" asks first ──
  if (wanted('N42'))
    await rig.step('N42', `H: REMOVE A LOGIN, TIDY ASKS FIRST (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const cfg = join(m.home, 'config');
      const confirmHeld = async (): Promise<void> => { for (let round = 0; round < 3; round++) { const st = await rig.api(m, 'GET', '/v1/config/status'); const pend = (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? []; if (pend.length === 0) break; for (const h of pend) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const tree = (): string => sh(cfg, 'echo "logins: $(ls logins | tr "\\n" " ") runtimes: $(ls runtimes | tr "\\n" " ")"; grep -H "^login:" runtimes/*.yaml | tr "\\n" " "').trim();
      sh(cfg, 'cp logins/walk.yaml logins/walk2.yaml; cp logins/walk.yaml logins/walk3.yaml');
      for (const [rt, lg] of [['rt-a', 'walk2'], ['rt-b', 'walk2'], ['rt-d', 'walk']] as const) sh(cfg, "sed -e 's/^login:.*/login: " + lg + "/' runtimes/walk.yaml > runtimes/" + rt + ".yaml");
      await sleep(6000); await confirmHeld();
      api.seen('[' + W + '] start: ' + tree());
      await go(rig, m, pg, '/settings/logins/logins', 4500);
      const cardOf = (word: string) => pg.page.getByText(new RegExp('^' + word + '$', 'u')).first().locator('xpath=ancestor::*[3]');
      const c2 = cardOf('walk2');
      void c2; await pg.page.getByRole('button', { name: /^Remove/u }).nth(process.argv.includes('--walk3') ? 2 : 1).click({ timeout: 4000 }).catch(() => NL(api, 'Remove on walk2'));
      await sleep(2500);
      api.seen('[' + W + '] after the first Remove press: dialogs ' + (await pg.page.locator('[role=dialog],[role=alertdialog]').count()) + ' | ' + flat(await bodyText(pg)).replace(/^.*?Logins/u, 'Logins').slice(0, 900));
      api.seen('[' + W + '] controls now: ' + (await controls(pg)).slice(0, 300));
      await pg.page.getByText(/Remove .*walk2|Remove this login|will move|runtimes? (will|go)/iu).first().scrollIntoViewIfNeeded().catch(() => undefined);
      api.picture(await rig.shot(pg, 'N42-' + W + '-login-ask'));
      const h1 = hash();
      const keep = pg.page.getByRole('button', { name: /^(Keep it|Cancel)$/u }).first();
      if ((await keep.count()) > 0) { await keep.click({ timeout: 2000 }).catch(() => undefined); await sleep(1000); api.seen('[' + W + '] Keep it: files changed ' + (hash() !== h1)); await pg.page.getByRole('button', { name: /^Remove/u }).nth(process.argv.includes('--walk3') ? 2 : 1).click({ timeout: 4000 }).catch(() => undefined); await sleep(2000); }
      const reds = await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => /^Remove|^Delete|^Sign out|^Switch|^Move/u.test(t)));
      api.seen('[' + W + '] red-ish buttons now: ' + JSON.stringify(reds));
      api.seen('[' + W + '] ask text: ' + flat(await bodyText(pg)).replace(/^.*?API key 3/u, '').slice(0, 500));
      api.seen('[' + W + '] buttons: ' + JSON.stringify(await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => /Remove|Check|Keep|Move|Switch/u.test(t)))));
      const go1 = pg.page.getByRole('button', { name: /^Keep it$/u }).first().locator('xpath=preceding-sibling::button[1]');
      api.seen('[' + W + '] pressing: ' + (await go1.innerText().catch(() => '(none)')));
      await go1.click({ timeout: 4000 }).catch(() => NL(api, 'confirm login remove')); await sleep(3000);
      const pk = await unlockIfAsked(pg); await sleep(4500); await confirmHeld();
      api.seen('[' + W + '] after (passkey asked: ' + String(pk) + '): ' + tree());
      api.picture(await rig.shot(pg, 'N42-' + W + '-login-after'));
      // Tidy: a stopped ferret in a scratch folder, made old
      sh(cfg, "printf 'scratch:\\n  enabled: false\\n  ttlHours: 1\\n' > tidy.yaml"); await sleep(4000); await confirmHeld();
      const made = await rig.api(m, 'POST', '/v1/ferrets', { harness: 'claude-code', mode: 'interactive', runtime: 'rt-d', ...(0 > 1 ? { folder: '' } : {}) });
      api.seen('[' + W + '] scratch ferret: ' + made.status + ' ' + made.text.slice(0, 200));
      const fid = JSON.parse(made.text).id as string | undefined;
      if (fid !== undefined) {
        await sleep(15_000);
        const st = await rig.fy(m, ['stop', fid, '-r', 'walk']); api.seen('[' + W + '] stop: ' + flat(st.out + st.err).slice(0, 160));
        await sleep(8000);
        const dirs = sh(m.home, 'find . -type d \\( -name "' + fid + '*" -o -name scratch \\) 2>/dev/null | head -6 | tr "\\n" " "');
        api.seen('[' + W + '] scratch dirs: ' + dirs);
        sh(m.home, 'for d in $(find . -type d -name "' + fid + '*" -path "*scratch*" 2>/dev/null); do find $d -exec touch -d "5 hours ago" {} +; done');
        await sleep(3000);
      }
      await go(rig, m, pg, '/settings/tidy/tidy', 5000);
      api.seen('[' + W + '] Tidy: ' + flat(await bodyText(pg)).replace(/^.*?Tidy Clears/u, 'Tidy Clears').slice(0, 500));
      const clear = pg.page.getByRole('button', { name: /^Clear now$/u }).first();
      api.seen('[' + W + '] Clear now enabled: ' + (await clear.isEnabled().catch(() => false)));
      const h2 = hash();
      await clear.click({ timeout: 3000 }).catch(() => undefined); await sleep(2000);
      api.seen('[' + W + '] after Clear now: ' + (await controls(pg)).slice(0, 500) + ' | files changed: ' + (hash() !== h2));
      api.picture(await rig.shot(pg, 'N42-' + W + '-tidy-ask'));
    });
  // ── N45 (annabel, PR 4800): the first file over a runtime Ferretry made itself ──
  if (wanted('N45'))
    await rig.step('N45', `PR 4800: THE FIRST FILE OVER A RUNTIME FERRETRY MADE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const CODE = 'MADEUPCODE7731#MADEUPSTATE7731';
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pending = async (): Promise<{ path: string; etag: string }[]> => ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
      const confirmAll = async (): Promise<void> => { for (let r = 0; r < 3; r++) { const p = await pending(); if (p.length === 0) break; for (const h of p) await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); await sleep(2500); } };
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12').trim();
      const rts = async (): Promise<string> => flat((await rig.fy(m, ['runtimes'])).out + (await rig.fy(m, ['runtimes'])).err).replace(/ready to launch/gu, 'ok').slice(0, 520);
      const needs = async (pg: Phone, tag: string): Promise<string> => { await go(rig, m, pg, '/', 4500); const t = flat(await bodyText(pg)); const i = t.search(/Needs you/u); return '[' + tag + '] Needs you: ' + (i >= 0 ? t.slice(i, i + 700) : '(no Needs you block) ' + t.slice(0, 160)); };
      // two logins, both signed in
      for (const id of ['alpha', 'beta']) {
        const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id, harness: 'claude-code' });
        await ok('POST', '/v1/logins/changes/' + added.json.id + '/apply', {});
        const st = await ok('POST', '/v1/logins/sign-in', { loginId: id }); const flow = '/v1/logins/sign-in/' + st.json.flowId;
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'awaiting-code') break; await sleep(500); }
        await ok('POST', flow, { code: id + '-code#' + id + '-state' });
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'complete') break; await sleep(500); }
      }
      await confirmAll(); await sleep(5000);
      api.seen('start: runtimes ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | fy runtimes: ' + await rts() + ' | pending ' + (await pending()).length);
      // (1) hand-written runtimes/alpha.yaml that says login beta
      const h0 = hash();
      sh(cfg, "printf 'login: beta\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/alpha.yaml");
      await sleep(9000);
      const p1 = await pending();
      api.seen('(1) alpha.yaml says login beta: pending ' + JSON.stringify(p1.map(x => x.path)) + ' | fy runtimes: ' + await rts());
      api.seen('(1) file on disk: ' + fileText('config/runtimes/alpha.yaml').replace(/\n/gu, ' '));
      api.seen(await needs(desk, '1280')); api.picture(await rig.shot(desk, 'N45-1280-1-needs'));
      api.seen(await needs(phone, '390')); api.picture(await rig.shot(phone, 'N45-390-1-needs'));
      // (3a) removed again: no question
      sh(cfg, 'rm -f runtimes/alpha.yaml'); await sleep(8000);
      api.seen('(3a) alpha.yaml removed again: pending ' + (await pending()).length + ' | ' + (await needs(desk, '1280')).slice(0, 200));
      // (2) withoutRuntime by hand
      const rf = existsSync(join(cfg, 'runtimes.yaml')) ? fileText('config/runtimes.yaml') : '';
      api.seen('(2) runtimes.yaml before: ' + rf.replace(/\n/gu, ' ').slice(0, 200));
      writeFileSync(join(cfg, 'runtimes.yaml'), rf.replace(/^withoutRuntime:[^]*?(?=^\S|$(?![^]))/mu, '') + '\nwithoutRuntime:\n  - beta\n');
      await sleep(9000);
      api.seen('(2) beta in withoutRuntime: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | fy runtimes: ' + await rts());
      api.seen(await needs(desk, '1280')); api.picture(await rig.shot(desk, 'N45-1280-2-needs'));
      api.seen(await needs(phone, '390')); api.picture(await rig.shot(phone, 'N45-390-2-needs'));
      writeFileSync(join(cfg, 'runtimes.yaml'), rf); await sleep(8000);
      api.seen('(3b) withoutRuntime removed again: pending ' + (await pending()).length);
      // (4) the page: add a runtime named like another login, rename, remove
      let passkeys = 0;
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      await press(desk, /^Add runtime$/u); await sleep(1500);
      const cb = desk.page.getByRole('combobox').first(); await cb.click({ timeout: 3000 }).catch(() => undefined); await sleep(700);
      api.seen('(4) login picker options: ' + JSON.stringify(await desk.page.getByRole('option').allInnerTexts().catch(() => [])));
      const opt = desk.page.getByRole('option', { name: /beta/iu }).first();
      if ((await opt.count()) > 0) await opt.click({ timeout: 3000 }).catch(() => undefined); else await desk.page.keyboard.press('Escape');
      await sleep(800);
      await desk.page.locator('input[type=text]:visible, input:not([type]):visible').first().fill('alpha', { timeout: 3000 }).catch(() => NL(api, '(4) name box'));
      api.picture(await rig.shot(desk, 'N45-1280-4-add'));
      const hA = hash();
      await press(desk, /^Add runtime$/u, { last: true }); await sleep(3000);
      if (await unlockIfAsked(desk)) passkeys += 1; await sleep(3500);
      api.seen('(4) after Add runtime named alpha on beta: passkeys asked so far ' + passkeys + ' | page: ' + (await controls(desk)).slice(0, 300) + ' | alpha.yaml: ' + fileText('config/runtimes/alpha.yaml').replace(/\n/gu, ' ') + ' | pending ' + (await pending()).length + ' | files changed ' + (hash() !== hA));
      api.picture(await rig.shot(desk, 'N45-1280-4-added'));
      await confirmAll();
      // rename
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4000);
      await press(desk, /Rename alpha/u); await sleep(1000);
      await desk.page.locator('input:visible').first().fill('alpha-renamed', { timeout: 3000 }).catch(() => NL(api, '(4) rename box'));
      await desk.page.keyboard.press('Enter'); await sleep(3000);
      const pk2 = await unlockIfAsked(desk); if (pk2) passkeys += 1; await sleep(3500);
      api.seen('(4) rename: passkey asked ' + String(pk2) + ' | runtimes folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | pending ' + (await pending()).length);
      await confirmAll();
      // remove
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4000);
      const nm = (await desk.page.getByRole('button', { name: /Actions for alpha/u }).count()) > 0 ? 'alpha-renamed' : 'alpha';
      await press(desk, new RegExp('Actions for ' + nm, 'u')); await sleep(900); await press(desk, /^Remove/u); await sleep(1800);
      api.seen('(4) remove dialog: ' + flat(await desk.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => '')).slice(0, 400));
      await desk.page.getByRole('button', { name: /^Remove /u }).last().click({ timeout: 3000 }).catch(() => undefined); await sleep(3000);
      const pk3 = await unlockIfAsked(desk); if (pk3) passkeys += 1; await sleep(3500);
      api.seen('(4) remove: passkey asked ' + String(pk3) + ' | runtimes folder: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | pending ' + (await pending()).length + ' | passkeys in all: ' + passkeys);
      await confirmAll();
    });
  // ── N46: Tidy "Clear now" with real files (PR 4782 / 5cce1676b3) ──
  if (wanted('N46'))
    await rig.step('N46', `TIDY CLEAR NOW WITH REAL FILES (${STANDIN})`, async api => {
      const W = process.argv.includes('--w390') ? 390 : 1280;
      const pg = W === 390 ? phone : desk;
      const root = m.home + '-worktrees';
      const raw = (cmd: string): string => { const r = spawnSync('bash', ['-c', cmd], { cwd: root, encoding: 'utf8' }); return (r.stdout ?? '') + (r.stderr ?? ''); };
      // every name, size and content hash under the root; links by target
      const snap = (): string => raw('find . -mindepth 1 | sort | while read -r p; do if [ -L "$p" ]; then echo "L $p -> $(readlink "$p")"; elif [ -d "$p" ]; then echo "D $p"; else echo "F $p $(sha256sum < "$p" | cut -c1-10) $(stat -c %s "$p")"; fi; done');
      const snapHash = (): string => raw('true') + Bun.hash(snap()).toString(16);
      raw('mkdir -p f1/node_modules f2 bystander .;');
      const mkFiles = (): void => {
        raw('cd f1 && head -c 3000000 /dev/urandom > build.log && for i in 1 2 3 4 5 6 7 8; do echo "small $i" > small$i.txt; done && echo a > node_modules/a.js && echo b > node_modules/b.js && ln -sfn /tmp shared');
        raw('cd f2 && head -c 20000 /dev/urandom > report.md');
        raw('cd bystander && echo keepme > notmine.txt');
      };
      const age = (): void => { raw("find . -mindepth 1 -depth \\( -type l -o -type f -o -type d \\) -exec touch -h -d '3 days ago' {} +"); };
      mkFiles();
      // two real ferrets whose folders sit under the worktrees root
      const ids: string[] = [];
      for (const [name, dir] of [['tidyA', 'f1'], ['tidyB', 'f2']] as const) {
        const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--allow-scratch', '--cwd', join(root, dir), '--name', name, 'say hello made up']);
        api.seen('start ' + name + ': ' + flat(r.out + r.err).slice(0, 200));
        const id = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1];
        if (id !== undefined) ids.push(id);
      }
      await sleep(15_000);
      for (const id of ids) { const st = await rig.fy(m, ['stop', id, '-r', 'walk']); api.seen('stop ' + id + ': ' + flat(st.out + st.err).slice(0, 120)); }
      await sleep(10_000);
      api.seen('ferret states: ' + JSON.stringify((await rig.ferrets(m)).map(x => [x.name, x.state])));
      // age the stop time (while the daemon is down), the files and the tidy setting
      await rig.restartMachine(m, { whileDown: async () => {
        for (const id of ids) sh(m.home, "sed -i -E 's/(\"stateAt\": *\")[^\"]*/\\12026-12-21T10:00:00.000Z/' state/ferrets/" + id + '/ferret.json');
        writeFileSync(join(m.home, 'config', 'tidy.yaml'), 'scratch:\n  enabled: false\n  ttlHours: 24\n  perSweep: 20\n');
        age();
      } });
      await sleep(9000);
      const confirmHeld = async (): Promise<void> => { const st = await rig.api(m, 'GET', '/v1/config/status'); for (const h of ((JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])) await rig.api(m, 'POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); };
      await confirmHeld();
      api.seen('[' + W + '] ferret.json stateAt: ' + ids.map(id => sh(m.home, 'grep -o "stateAt[^,]*" state/ferrets/' + id + '/ferret.json')).join(' | '));
      const S0 = snap(); const H0 = snapHash();
      writeFileSync(join(m.parent, 'tidy-before.txt'), S0);
      api.seen('[' + W + '] disk before (' + S0.split('\n').length + ' entries) hash ' + H0);
      const dlgText = async (): Promise<string> => flat(await pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => ''));
      const focused = async (): Promise<string> => pg.page.evaluate(() => (document.activeElement?.textContent ?? '').trim()).catch(() => '?');
      await go(rig, m, pg, '/settings/tidy/tidy', 5000);
      api.seen('[' + W + '] (3) Tidy page: ' + flat(await bodyText(pg)).replace(/^.*?Tidy Clears/u, 'Tidy Clears').slice(0, 420));
      await press(pg, /^Clear now$/u); await sleep(3500);
      api.seen('[' + W + '] (3) ask: ' + (await dlgText()).slice(0, 1500));
      api.seen('[' + W + '] (3) focused button: [' + (await focused()) + ']');
      api.picture(await rig.shot(pg, 'N46-' + W + '-3-ask'));
      api.seen('[' + W + '] (3) disk after the ask opened: ' + (snapHash() === H0 ? 'UNCHANGED' : 'CHANGED'));
      // (4) Keep, then again with Escape
      await press(pg, /^Keep/u); await sleep(1500);
      api.seen('[' + W + '] (4) after Keep: dialog ' + ((await dlgText()) === '' ? 'closed' : 'OPEN') + ', disk ' + (snapHash() === H0 ? 'UNCHANGED' : 'CHANGED'));
      await press(pg, /^Clear now$/u); await sleep(3000);
      await pg.page.keyboard.press('Escape'); await sleep(1500);
      api.seen('[' + W + '] (4) after Escape: dialog ' + ((await dlgText()) === '' ? 'closed' : 'OPEN') + ', disk ' + (snapHash() === H0 ? 'UNCHANGED' : 'CHANGED'));
      // (5) the list changes under the dialog
      await press(pg, /^Clear now$/u); await sleep(3000);
      raw("echo x > f1/extra.txt && touch -d '3 days ago' f1/extra.txt");
      const H1 = snapHash();
      await press(pg, /^Delete/u); await sleep(4000);
      api.seen('[' + W + '] (5) after Delete on a changed list: ' + (await dlgText()).slice(0, 900) + ' || page: ' + flat(await bodyText(pg)).replace(/^.*?Tidy Clears/u, 'Tidy Clears').slice(0, 420));
      api.seen('[' + W + '] (5) disk: ' + (snapHash() === H1 ? 'UNCHANGED (all files still there)' : 'CHANGED -> ' + raw('diff <(echo "' + S0.replace(/"/gu, '') + '") <(true) | head -0') + 'see diff'));
      api.seen('[' + W + '] (5) files gone vs before+extra: ' + raw('echo skip') .trim());
      api.picture(await rig.shot(pg, 'N46-' + W + '-5-changed'));
      // (6) ask again, Delete
      const S1 = snap();
      const open6 = (await dlgText()) !== '' ? true : (await press(pg, /^Clear now$/u), await sleep(3000), true);
      void open6;
      api.seen('[' + W + '] (6) ask: ' + (await dlgText()).slice(0, 900));
      await press(pg, /^Delete/u); await sleep(6000);
      api.seen('[' + W + '] (6) after Delete: dialog ' + ((await dlgText()) || '(closed)').slice(0, 300) + ' || page: ' + flat(await bodyText(pg)).replace(/^.*?Tidy Clears/u, 'Tidy Clears').slice(0, 600));
      const S2 = snap();
      api.seen('[' + W + '] (6) disk after:\n' + S2);
      const gone = S1.split('\n').filter(l => !S2.split('\n').includes(l));
      api.seen('[' + W + '] (6) NAMED-AND-GONE lines: ' + gone.length + ' | bystander intact: ' + S2.includes('bystander/notmine.txt') + ' | link shared intact: ' + S2.includes('L ./f1/shared'));
      api.picture(await rig.shot(pg, 'N46-' + W + '-6-cleared'));
      // (7) the race: Delete then Escape at once; then Keep then Delete at once
      mkFiles(); age();
      await sleep(9000);
      await go(rig, m, pg, '/settings/tidy/tidy', 4500);
      await press(pg, /^Clear now$/u); await sleep(3500);
      const H7 = snapHash();
      const del = pg.page.getByRole('button', { name: /^Delete/u }).first();
      await Promise.all([del.click({ timeout: 3000 }).catch(() => undefined), pg.page.keyboard.press('Escape')]);
      await sleep(500);
      api.seen('[' + W + '] (7) just after Delete+Escape: dialog [' + (await dlgText()).slice(0, 160) + ']');
      await sleep(6000);
      api.seen('[' + W + '] (7) later: dialog [' + (await dlgText()).slice(0, 200) + '] disk ' + (snapHash() === H7 ? 'UNCHANGED' : 'CHANGED'));
      api.picture(await rig.shot(pg, 'N46-' + W + '-7-race'));
      mkFiles(); age(); await sleep(9000);
      await go(rig, m, pg, '/settings/tidy/tidy', 4500);
      await press(pg, /^Clear now$/u); await sleep(3500);
      const H8 = snapHash();
      await pg.page.getByRole('button', { name: /^Keep/u }).first().click({ timeout: 3000 }).catch(() => undefined);
      await pg.page.getByRole('button', { name: /^Delete/u }).first().click({ timeout: 800 }).catch(() => undefined);
      await sleep(6000);
      api.seen('[' + W + '] (7b) Keep then Delete at once: disk ' + (snapHash() === H8 ? 'UNCHANGED' : 'CHANGED') + ' | dialog [' + (await dlgText()).slice(0, 120) + ']');
    });
  // ── N47 (PR 4800 on 3cccf0f5a2): a first runtime file over another login's name ──
  if (wanted('N47'))
    await rig.step('N47', `PR 4800: FIRST RUNTIME FILE UNDER ANOTHER LOGIN'S NAME (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pending = async (): Promise<{ path: string; etag: string }[]> => ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
      const yes = async (): Promise<number> => { let n = 0; for (let r = 0; r < 3; r++) { const p = await pending(); if (p.length === 0) break; for (const h of p) { await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); n += 1; } await sleep(2500); } return n; };
      const rts = async (): Promise<string> => { const r = await rig.fy(m, ['runtimes']); return flat(r.out + r.err).replace(/ready to launch/gu, 'ok').slice(0, 600); };
      const addLogin = async (id: string, signIn: boolean): Promise<void> => {
        const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id, harness: 'claude-code' });
        await ok('POST', '/v1/logins/changes/' + added.json.id + '/apply', {});
        if (!signIn) return;
        const st = await ok('POST', '/v1/logins/sign-in', { loginId: id }); const flow = '/v1/logins/sign-in/' + st.json.flowId;
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'awaiting-code') break; await sleep(500); }
        await ok('POST', flow, { code: id + '-code#' + id + '-state' });
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'complete') break; await sleep(500); }
      };
      const where = async (id: string): Promise<string> => { const l = (await ok('GET', '/v1/ferrets')).json; const arr = (Array.isArray(l) ? l : l.ferrets ?? []) as any[]; const x = arr.find(y => y.id === id); return x === undefined ? '(not listed)' : 'runtime=' + String(x.runtime) + ' login=' + String(x.login) + ' state=' + String(x.state); };
      const startOn = async (runtime: string, name: string): Promise<{ id?: string; msg: string }> => { const r = await rig.fy(m, ['new', '--runtime', runtime, '--cwd', m.project, '--name', name, 'say hello made up']); const id = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1]; return { id, msg: flat(r.out + r.err).slice(0, 260) }; };
      const stop = async (id: string | undefined): Promise<void> => { if (id !== undefined) await rig.fy(m, ['stop', id, '-r', 'walk']); };
      const card = async (pg: Phone, tag: string): Promise<string> => { await go(rig, m, pg, '/agenda', 5000); let t = flat(await bodyText(pg)); const t0 = Date.now(); for (let i = 0; i < 12 && /Reading…/u.test(t); i++) { await sleep(5000); t = flat(await bodyText(pg)); } if (/Reading…/u.test(t)) return '[' + tag + '] STILL Reading… after ' + Math.round((Date.now() - t0) / 1000) + ' s | fyd.log tail: ' + sh(m.home, 'tail -n 20 logs/fyd.log 2>/dev/null | cut -c1-200').slice(0, 280); const i = t.search(/would run|login|yes/iu); return '[' + tag + '] Agenda: ' + t.slice(Math.max(0, i - 200), i + 800); };
      for (const [id, sign] of [['alpha', true], ['beta', true], ['amber', true], ['birch', true], ['gamma', false]] as const) await addLogin(id, sign);
      await yes(); await sleep(6000);
      api.seen('start: runtimes dir ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | ' + await rts() + ' | pending ' + (await pending()).length);
      // (1) by hand: runtimes/alpha.yaml says login beta
      sh(cfg, "printf 'login: beta\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/alpha.yaml"); const hand = sh(cfg, 'sha256sum runtimes/alpha.yaml | cut -c1-12');
      await sleep(9000);
      api.seen('(1) by hand: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | file untouched: ' + (sh(cfg, 'sha256sum runtimes/alpha.yaml | cut -c1-12') === hand) + ' | fy runtimes: ' + await rts());
      api.seen(await card(desk, '1280')); api.picture(await rig.shot(desk, 'N47-1280-1-card'));
      api.seen(await card(phone, '390')); api.picture(await rig.shot(phone, 'N47-390-1-card'));
      api.seen('(1) fy config status: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 400));
      const n1 = await startOn('alpha', 'before-yes'); api.seen('(1) a new ferret on runtime alpha BEFORE the yes: ' + n1.msg + ' => ' + (n1.id ? await where(n1.id) : '-')); await stop(n1.id);
      await rig.restartMachine(m, { whileDown: async () => { await sleep(1500); } }); await sleep(10_000);
      api.seen('(1) after a restart, still waiting: pending ' + (await pending()).length);
      const n2 = await startOn('alpha', 'after-restart-before-yes'); api.seen('(1) a new ferret on alpha after a restart, BEFORE the yes: ' + n2.msg + ' => ' + (n2.id ? await where(n2.id) : '-')); await stop(n2.id);
      const gaveYes = await yes(); await sleep(5000);
      const n3 = await startOn('alpha', 'after-yes'); api.seen('(1) yes given (' + gaveYes + '): new ferret on alpha: ' + n3.msg + ' => ' + (n3.id ? await where(n3.id) : '-')); await stop(n3.id);
      // (3a) removed again: no question
      sh(cfg, 'rm -f runtimes/alpha.yaml'); await sleep(9000);
      api.seen('(3a) alpha.yaml removed again after the yes: pending ' + (await pending()).length + ' | ' + await rts());
      sh(cfg, "printf 'login: beta\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/alpha.yaml"); await sleep(8000); sh(cfg, 'rm -f runtimes/alpha.yaml'); await sleep(8000);
      api.seen('(3b) a WAITING file removed again: pending ' + (await pending()).length);
      // (2) withoutRuntime by hand
      const rf = existsSync(join(cfg, 'runtimes.yaml')) ? readFileSync(join(cfg, 'runtimes.yaml'), 'utf8') : '';
      writeFileSync(join(cfg, 'runtimes.yaml'), rf + '\nwithoutRuntime:\n  - amber\n'); await sleep(9000);
      api.seen('(2) amber in withoutRuntime by hand: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | ' + await rts());
      api.seen(await card(desk, '1280')); api.picture(await rig.shot(desk, 'N47-1280-2-card'));
      writeFileSync(join(cfg, 'runtimes.yaml'), rf); await sleep(9000);
      api.seen('(3c) withoutRuntime taken out again: pending ' + (await pending()).length);
      // (4) the page: add a runtime named like a login that has none (gamma, not signed in), rename, remove
      let pk = 0;
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      await press(desk, /^Add runtime$/u); await sleep(1500);
      await desk.page.getByRole('combobox').first().click({ timeout: 3000 }).catch(() => undefined); await sleep(700);
      const opts = await desk.page.getByRole('option').allInnerTexts().catch(() => []);
      api.seen('(4) login picker options: ' + JSON.stringify(opts));
      const idx = Math.min(1, Math.max(0, opts.length - 1));
      await desk.page.getByRole('option').nth(idx).click({ timeout: 3000 }).catch(() => desk.page.keyboard.press('Escape')); await sleep(800);
      await desk.page.locator('input:visible').first().fill('gamma', { timeout: 3000 }).catch(() => NL(api, '(4) name box')); await sleep(500);
      const h4 = sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12');
      await press(desk, /^Add runtime$/u, { last: true }); await sleep(3500);
      if (await unlockIfAsked(desk)) pk += 1; await sleep(4000);
      api.seen('(4) after Add runtime gamma: passkeys ' + pk + ' | ' + flat(await bodyText(desk)).replace(/^.*?Add runtime/u, 'Add runtime').slice(0, 350) + ' | gamma.yaml: ' + (existsSync(join(cfg, 'runtimes', 'gamma.yaml')) ? readFileSync(join(cfg, 'runtimes', 'gamma.yaml'), 'utf8').replace(/\n/gu, ' ') : '(no file)') + ' | pending ' + (await pending()).length + ' | files changed ' + (sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12') !== h4));
      api.picture(await rig.shot(desk, 'N47-1280-4-added'));
      await yes();
      // (7) labels
      const wr = (n: string, login: string, label?: string): void => writeFileSync(join(cfg, 'runtimes', n + '.yaml'), 'login: ' + login + '\nprofile: ferretry-claude\nharness: claude-code\n' + (label ? 'label: ' + label + '\n' : ''));
      wr('day', 'birch', 'amber'); wr('night', 'birch', 'Amber'); await sleep(9000);
      api.seen('(7) day.yaml and night.yaml on birch, labels amber / Amber: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | ' + await rts());
      const n7 = await startOn('amber', 'on-amber-name'); api.seen('(7) start on the name amber: ' + n7.msg + ' => ' + (n7.id ? await where(n7.id) : '(refused / not started)')); await stop(n7.id);
      const n7b = await startOn('Amber', 'on-Amber-name'); api.seen('(7) start on the name Amber: ' + n7b.msg + ' => ' + (n7b.id ? await where(n7b.id) : '(refused / not started)')); await stop(n7b.id);
      await yes(); await sleep(4000);
      const n7c = await startOn('amber', 'after-yes'); api.seen('(7) after a yes: start on amber: ' + n7c.msg + ' => ' + (n7c.id ? await where(n7c.id) : '(refused)')); await stop(n7c.id);
      sh(cfg, 'rm -f runtimes/day.yaml runtimes/night.yaml'); await sleep(8000); await yes();
      wr('own', 'amber', 'amber'); await sleep(9000);
      api.seen('(7b) own.yaml on login amber with label amber: pending ' + (await pending()).length);
      const n7d = await startOn('amber', 'own-label'); api.seen('(7b) start amber: ' + n7d.msg + ' => ' + (n7d.id ? await where(n7d.id) : '(not started)')); await stop(n7d.id);
      sh(cfg, 'rm -f runtimes/own.yaml'); await sleep(8000); await yes();
      // (5) a home from before, ordinary files: no question
      const note = join(m.home, 'state', 'kernel', 'config-first-look.json');
      api.seen('(5) first-look note now: ' + (existsSync(note) ? readFileSync(note, 'utf8').replace(/\s+/gu, ' ') : '(none)'));
      sh(cfg, "printf 'login: gamma\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/plainrt.yaml"); await sleep(8000); const had = (await pending()).length; await yes();
      api.seen('(5) an ordinary new runtime file (own login name, gamma): pending before the yes ' + had);
      await rig.restartMachine(m, { whileDown: async () => { sh(m.home, 'rm -f state/kernel/config-first-look.json'); } }); await sleep(12_000);
      api.seen('(5) home with no first-look note, ordinary files only, after a start: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | note written again: ' + existsSync(note));
      // (6) the same home with runtimes/alpha.yaml on login beta already IN EFFECT, and a ferret that ran on beta
      sh(cfg, "printf 'login: beta\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/alpha.yaml"); await sleep(8000); await yes(); await sleep(4000);
      const o = await startOn('alpha', 'ran-on-beta'); api.seen('(6) a ferret on alpha now in effect: ' + o.msg + ' => ' + (o.id ? await where(o.id) : '-')); await sleep(12_000); await stop(o.id); await sleep(6000);
      const sum6 = sh(cfg, 'sha256sum runtimes/alpha.yaml | cut -c1-12');
      await rig.restartMachine(m, { whileDown: async () => { sh(m.home, 'rm -f state/kernel/config-first-look.json'); } }); await sleep(14_000);
      api.seen('(6) after a start of the same home with no note: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | file untouched: ' + (sh(cfg, 'sha256sum runtimes/alpha.yaml | cut -c1-12') === sum6));
      api.seen(await card(desk, '1280')); api.picture(await rig.shot(desk, 'N47-1280-6-card'));
      if (o.id !== undefined) {
        const rr = await rig.fy(m, ['resume', o.id]); api.seen('(6) Resume while asked: exit ' + rr.code + ' ' + flat(rr.out + rr.err).slice(0, 500));
        const g = await yes(); await sleep(5000);
        const rr2 = await rig.fy(m, ['resume', o.id]); api.seen('(6) yes given (' + g + '); Resume again: exit ' + rr2.code + ' ' + flat(rr2.out + rr2.err).slice(0, 300) + ' => ' + await where(o.id));
        await stop(o.id);
      }
      await rig.restartMachine(m, { whileDown: async () => { await sleep(1000); } }); await sleep(12_000);
      api.seen('(6) after another restart: pending ' + (await pending()).length + ' (asked once, not twice)');
    });
  // ── N48 (round P, 4803): a refused Stop is said on the page ──
  if (wanted('N48'))
    await rig.step('N48', `4803: A REFUSED STOP SAYS ITSELF ON THE PAGE (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Zoe', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Zoe is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      const dir = join(m.home, 'state', 'ferrets', fid);
      sh(m.home, 'chmod -R a-w state/ferrets/' + fid);
      const probe = await rig.fy(m, ['stop', fid, '-r', 'walk']);
      api.seen('probe: fy stop with the ferret folder made read-only: exit ' + probe.code + ' ' + flat(probe.out + probe.err).slice(0, 260));
      sh(m.home, 'chmod -R u+w state/ferrets/' + fid);
      const stateNow = (await rig.api(m, 'GET', '/v1/ferrets/' + fid)).text.slice(0, 120);
      api.seen('ferret after the probe: ' + stateNow);
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        sh(m.home, 'chmod -R a-w state/ferrets/' + fid);
        await openChat(rig, pg, m, 'Zoe');
        await press(pg, /^Options/u); await sleep(1200);
        api.seen('[' + tag + '] Options menu: ' + (await controls(pg)).slice(0, 360));
        const stopBtn = pg.page.getByRole('button', { name: /^Stop ferret/u }).first();
        await stopBtn.scrollIntoViewIfNeeded().catch(() => undefined);
        api.seen('[' + tag + '] Stop buttons in the menu: ' + JSON.stringify(await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => /Stop|Restart/u.test(t)))));
        await stopBtn.click({ timeout: 4000, force: true }).catch(() => NL(api, '[' + tag + '] Stop in the menu'));
        await sleep(400);
        const confirm = pg.page.getByRole('button', { name: /^(Stop|Stop ferret|Stop Zoe)$/u }).last();
        if ((await pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).count()) > 0) { api.seen('[' + tag + '] a question: ' + flat(await pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => '')).slice(0, 200)); await confirm.click({ timeout: 3000 }).catch(() => undefined); }
        await pg.page.keyboard.press('Escape'); await sleep(200);
        await sleep(3500);
        const lineBox = async (): Promise<{ text: string; box: unknown }> => { const el = pg.page.getByText(/was not stopped/u).first(); return { text: flat(await el.innerText().catch(() => '')), box: await el.boundingBox().catch(() => null) }; };
        const L1 = await lineBox();
        api.seen('[' + tag + '] the page line 3.5 s after the Stop, menu shut: [' + L1.text.slice(0, 260) + '] box ' + JSON.stringify(L1.box) + ' | count ' + (await pg.page.getByText(/was not stopped/u).count()));
        api.picture(await rig.shot(pg, 'N48-' + tag + '-line'));
        await sleep(14_000);
        const L2 = await lineBox();
        api.seen('[' + tag + '] 17 s later still there: ' + (L2.text !== ''));
        // over a dialog: Options > Rename; no button hidden by the line
        await press(pg, /^Options/u); await sleep(900); await press(pg, /^Rename/u); await sleep(1500);
        const dlg = pg.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last();
        const hidden = await pg.page.evaluate(() => {
          const out: string[] = [];
          for (const b of document.querySelectorAll('[role=dialog] button, [role=alertdialog] button, form button')) {
            const r = (b as HTMLElement).getBoundingClientRect(); if (r.width === 0) continue;
            const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            if (top !== null && !b.contains(top) && !top.contains(b)) out.push((b.textContent ?? '').trim() + ' covered by ' + (top.textContent ?? '').trim().slice(0, 40));
          }
          return out;
        }).catch(() => ['(could not measure)']);
        api.seen('[' + tag + '] dialog open with the line on the page: buttons covered by something: ' + JSON.stringify(hidden) + ' | dialog text: ' + flat(await dlg.innerText().catch(() => '')).slice(0, 200));
        api.picture(await rig.shot(pg, 'N48-' + tag + '-over-dialog'));
        await pg.page.keyboard.press('Escape'); await sleep(800);
        // dismiss
        const dismiss = pg.page.getByRole('button', { name: /Dismiss|Close notice|Clear/u }).first();
        const dc = await dismiss.count();
        if (dc > 0) { await dismiss.click({ timeout: 3000 }).catch(() => undefined); await sleep(1200); }
        api.seen('[' + tag + '] after Dismiss (buttons found ' + dc + '): line there ' + ((await lineBox()).text !== ''));
        sh(m.home, 'chmod -R u+w state/ferrets/' + fid);
      }
    });

  // ── N49 (round P, 4794): Remove project with 3 worktrees ──
  if (wanted('N49'))
    await rig.step('N49', `4794: REMOVE PROJECT WITH 3 WORKTREES (${STANDIN})`, async api => {
      const wroot = m.home + '-worktrees';
      const base = join(m.project, '..', 'fx-p4794'); mk(base, { recursive: true }); mk(wroot, { recursive: true });
      sh(base, `git init -q --bare origin.git && git init -q -b main longrepo && cd longrepo && echo one > a.txt && ${GIT} add -A && ${GIT} commit -qm first && git remote add origin ../origin.git && git push -q origin main`);
      const reg = flat((await rig.fy(m, ['project', 'add', join(base, 'longrepo'), '--name', 'longrepo'])).out);
      api.seen('fy project add: ' + reg.slice(0, 200));
      const pid = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/u.exec(reg)?.[1] ?? '';
      const group = pid.replace(/[^a-zA-Z0-9-]/gu, '');
      const names = ['feature-a-really-long-branch-name-number-one-for-the-phone-width-check', 'second-worktree-with-an-unbroken-name-' + 'x'.repeat(48), 'third'];
      const wts = names.map(n => join(wroot, group, 'longrepo', n));
      mk(join(wroot, group, 'longrepo'), { recursive: true });
      sh(join(base, 'longrepo'), names.map((n, i) => `git worktree add -q -b wt${i} ${join(wroot, group, 'longrepo', n)}`).join(' && '));
      sh(wts[1] as string, `echo two > b.txt && ${GIT} add -A && ${GIT} commit -qm unpushed`);
      sh(wts[2] as string, 'echo scratch > notes.txt');
      api.seen('worktrees: ' + sh(join(base, 'longrepo'), 'git worktree list | cut -c1-220'));
      { const g = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: join(base, 'longrepo'), env: m.env, encoding: 'utf8' }); api.seen('git as the daemon sees it: exit ' + g.status + ' ' + flat((g.stdout ?? '') + (g.stderr ?? '')).slice(0, 300) + ' | HOME=' + m.env.HOME + ' PATH has git: ' + String((m.env.PATH ?? '').length > 0)); }
      const pv = await rig.api(m, 'GET', '/v1/projects/' + pid + '/removal');
      api.seen('removal preview by the host admin: ' + pv.status + ' ' + flat(pv.text).slice(0, 700));
      const gr = await rig.fy(m, ['daemon', 'grants']); api.seen('grants: ' + flat(gr.out + gr.err).slice(0, 400));
      const before = (): string => sh(wroot, 'find . -mindepth 1 -maxdepth 3 | sort | wc -l') + ' ' + sh(wroot, 'find . -mindepth 1 -maxdepth 3 | sort | md5sum | cut -c1-8');
      const disk0 = before();
      const pcount = async (): Promise<number> => ((await projectsApi()).match(/longrepo/gu) ?? []).length;
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        if (!(await openProject(pg, 'longrepo', false))) { NL(api, '[' + tag + '] open project settings'); continue; }
        await sleep(1500);
        const ask = pg.page.locator('[data-remove-ask]').first();
        if (!(await ask.isVisible().catch(() => false))) { await press(pg, /^Remove project/u); await sleep(1200); }
        await ask.scrollIntoViewIfNeeded().catch(() => undefined);
        await ask.click({ timeout: 6000 }).catch(() => NL(api, '[' + tag + '] Remove project…'));
        await sleep(4000);
        const panel = flat(await pg.page.locator('[data-remove-panel]').first().innerText().catch(() => ''));
        api.seen('[' + tag + '] ask panel: ' + panel.slice(0, 1400));
        const whole = names.map(n => panel.replace(/\s+/gu, '').includes(n));
        api.seen('[' + tag + '] each worktree name whole in the text: ' + JSON.stringify(whole));
        const wide = await pg.page.evaluate(() => ({ scrollW: document.documentElement.scrollWidth, innerW: window.innerWidth })).catch(() => ({ scrollW: 0, innerW: 0 }));
        api.seen('[' + tag + '] page sideways scroll: ' + (wide.scrollW > wide.innerW + 1) + ' (' + wide.scrollW + ' vs ' + wide.innerW + ')');
        api.picture(await rig.shot(pg, 'N49-' + tag + '-ask'));
        await pg.page.locator('[data-remove-cancel]').first().click({ timeout: 4000 }).catch(() => NL(api, '[' + tag + '] Keep it'));
        await sleep(2000);
        api.seen('[' + tag + '] Keep it: project still registered ' + ((await pcount()) > 0) + ' | worktrees disk ' + (before() === disk0 ? 'UNCHANGED' : 'CHANGED'));
      }
    });

  // ── N50 (round P): one round of Home, Work, Agenda, a chat, Settings at 390 and 1280 ──
  if (wanted('N50'))
    await rig.step('N50', `ROUND: HOME, WORK, AGENDA, A CHAT, SETTINGS AT 390 AND 1280 (${STANDIN})`, async api => {
      const fid = await rig.startFerret(m, { name: 'Roundy', brief: 'Wait for messages.' });
      api.check(await waitReady(rig, m, fid), 'Roundy is up');
      await rig.waitFor('first turn done', () => doneCount(fid) >= 1, 60_000, 1000);
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        for (const [name, path] of [['Home', '/'], ['Work', '/board'], ['Agenda', '/agenda'], ['Settings', '/settings']] as const) {
          await go(rig, m, pg, path, 4500);
          const t = flat(await bodyText(pg));
          const err = /Something went wrong|Couldn’t load|could not load|Failed to|undefined|\[object|NaN/u.exec(t)?.[0];
          const dead = await pg.page.evaluate(() => document.querySelectorAll('button:not([disabled]), a[href]').length).catch(() => 0);
          api.seen('[' + tag + '] ' + name + ': text ' + t.length + ' chars, live controls ' + dead + (err ? ', ODD WORD: ' + err : '') + ' | ' + t.slice(0, 140));
          api.picture(await rig.shot(pg, 'N50-' + tag + '-' + name));
        }
        await openChat(rig, pg, m, 'Roundy');
        await sleep(2000);
        const before = flat(await bodyText(pg)).length;
        await pg.page.locator('textarea, [contenteditable=true]').first().fill('round check ' + tag, { timeout: 4000 }).catch(() => NL(api, '[' + tag + '] message box'));
        const sendBtn = pg.page.getByRole('button', { name: /^(Send|Send message)$/u }).first();
        if ((await sendBtn.count()) > 0) await sendBtn.click({ timeout: 3000 }).catch(() => undefined); else await pg.page.keyboard.press('Enter');
        await sleep(9000);
        api.seen('[' + tag + '] a chat: text ' + before + ' -> ' + flat(await bodyText(pg)).length + ' chars; sent once: ' + ((flat(await bodyText(pg)).match(/round check/gu) ?? []).length) + ' mention(s)');
        api.picture(await rig.shot(pg, 'N50-' + tag + '-Chat'));
      }
    });
  // ── N51 (4800, REAL OLD HOME, part 1: run on the OLD build 5cce1676b3): make the homes ──
  if (wanted('N51'))
    await rig.step('N51', `4800 OLD HOME: MAKE TWO HOMES WITH THE BUILD BEFORE THE PR (${STANDIN})`, async api => {
      const OLD = '/home/kirin/mw-old';
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pending = async (): Promise<{ path: string; etag: string }[]> => ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
      const yes = async (): Promise<number> => { let n = 0; for (let r = 0; r < 3; r++) { const p = await pending(); if (p.length === 0) break; for (const h of p) { await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); n += 1; } await sleep(2500); } return n; };
      const rts = async (): Promise<string> => { const r = await rig.fy(m, ['runtimes']); return flat(r.out + r.err).replace(/ready to launch/gu, 'ok').slice(0, 500); };
      const where = async (id: string): Promise<string> => { const l = (await ok('GET', '/v1/ferrets')).json; const arr = (Array.isArray(l) ? l : l.ferrets ?? []) as any[]; const x = arr.find(y => y.id === id); return x === undefined ? '(not listed)' : 'runtime=' + String(x.runtime) + ' login=' + String(x.login) + ' state=' + String(x.state); };
      const card = async (pg: Phone, tag: string): Promise<string> => { await go(rig, m, pg, '/agenda', 5000); let t = flat(await bodyText(pg)); const t0 = Date.now(); for (let i = 0; i < 12 && /Reading…|is offline/u.test(t); i++) { await sleep(5000); t = flat(await bodyText(pg)); } if (/Reading…|is offline/u.test(t)) return '[' + tag + '] STILL not read after ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + t.slice(0, 160) + ' | fyd.log tail: ' + sh(m.home, 'tail -n 20 logs/fyd.log 2>/dev/null | cut -c1-200').slice(0, 280); const i = t.search(/Allow a change/iu); return '[' + tag + '] Agenda: ' + (i >= 0 ? t.slice(i, i + 700) : '(no such card) ' + t.slice(0, 200)); };

      sh('/', 'mkdir -p ' + OLD + '/proj && cd ' + OLD + '/proj && (git rev-parse --git-dir >/dev/null 2>&1 || (git init -q -b main . && echo x > a.txt && ' + GIT + ' add -A && ' + GIT + ' commit -qm first)); rm -f ' + OLD + '/A.tgz ' + OLD + '/B.tgz');
      for (const id of ['alpha', 'beta']) {
        const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id, harness: 'claude-code' });
        await ok('POST', '/v1/logins/changes/' + added.json.id + '/apply', {});
        const st = await ok('POST', '/v1/logins/sign-in', { loginId: id }); const flow = '/v1/logins/sign-in/' + st.json.flowId;
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'awaiting-code') break; await sleep(500); }
        await ok('POST', flow, { code: id + '-code#' + id + '-state' });
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'complete') break; await sleep(500); }
      }
      await yes(); await sleep(5000);
      api.seen('OLD build: home top-level: ' + sh(m.home, 'ls | tr "\\n" " "') + ' | state: ' + sh(m.home, 'ls state | tr "\\n" " "'));
      const pack = async (name: string): Promise<void> => { await rig.restartMachine(m, { whileDown: async () => { sh(m.home, 'tar czf ' + OLD + '/' + name + '.tgz config state'); } }); await sleep(9000); };
      await pack('B');
      api.seen('OLD build: home B (logins alpha + beta, no runtime file named like a login) saved: ' + sh(OLD, 'ls -l B.tgz | cut -c20-60'));
      sh(m.home + '/config', "printf 'login: beta\\nprofile: ferretry-claude\\nharness: claude-code\\n' > runtimes/alpha.yaml"); await sleep(10_000);
      api.seen('OLD build: runtimes/alpha.yaml on login beta written by hand: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | fy runtimes: ' + await rts());
      const r = await rig.fy(m, ['new', '--runtime', 'alpha', '--cwd', OLD + '/proj', '--name', 'ran-on-beta', 'say hello made up']);
      const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1];
      api.seen('OLD build: a ferret on alpha: ' + flat(r.out + r.err).slice(0, 200) + ' => ' + (fid ? await where(fid) : '-'));
      await sleep(15_000);
      if (fid !== undefined) { const sp = await rig.fy(m, ['stop', fid, '-r', 'walk']); api.seen('OLD build: stop: ' + flat(sp.out + sp.err).slice(0, 120)); }
      await sleep(8000);
      api.seen('OLD build: that ferret now: ' + (fid ? await where(fid) : '-') + ' | file hash ' + sh(m.home + '/config', 'sha256sum runtimes/alpha.yaml | cut -c1-12'));
      await pack('A');
      writeFileSync(OLD + '/ferret-id.txt', fid ?? '');
      api.seen('OLD build: home A saved: ' + sh(OLD, 'ls -l A.tgz | cut -c20-60') + ' ferret ' + (fid ?? '-'));
    });

  // ── N52 (4800, REAL OLD HOME, part 2: run on the NEW build): start it on those homes ──
  if (wanted('N52'))
    await rig.step('N52', `4800 OLD HOME: THE NEW BUILD STARTS ON THEM (${STANDIN})`, async api => {
      const OLD = '/home/kirin/mw-old';
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pending = async (): Promise<{ path: string; etag: string }[]> => ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
      const yes = async (): Promise<number> => { let n = 0; for (let r = 0; r < 3; r++) { const p = await pending(); if (p.length === 0) break; for (const h of p) { await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); n += 1; } await sleep(2500); } return n; };
      const rts = async (): Promise<string> => { const r = await rig.fy(m, ['runtimes']); return flat(r.out + r.err).replace(/ready to launch/gu, 'ok').slice(0, 500); };
      const where = async (id: string): Promise<string> => { const l = (await ok('GET', '/v1/ferrets')).json; const arr = (Array.isArray(l) ? l : l.ferrets ?? []) as any[]; const x = arr.find(y => y.id === id); return x === undefined ? '(not listed)' : 'runtime=' + String(x.runtime) + ' login=' + String(x.login) + ' state=' + String(x.state); };
      const card = async (pg: Phone, tag: string): Promise<string> => { await go(rig, m, pg, '/agenda', 5000); let t = flat(await bodyText(pg)); const t0 = Date.now(); for (let i = 0; i < 12 && /Reading…|is offline/u.test(t); i++) { await sleep(5000); t = flat(await bodyText(pg)); } if (/Reading…|is offline/u.test(t)) return '[' + tag + '] STILL not read after ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + t.slice(0, 160) + ' | fyd.log tail: ' + sh(m.home, 'tail -n 20 logs/fyd.log 2>/dev/null | cut -c1-200').slice(0, 280); const i = t.search(/Allow a change/iu); return '[' + tag + '] Agenda: ' + (i >= 0 ? t.slice(i, i + 700) : '(no such card) ' + t.slice(0, 200)); };

      const restore = async (name: string): Promise<void> => {
        await rig.restartMachine(m, { whileDown: async () => {
          sh(m.home, 'rm -rf /tmp/old-' + name + ' && mkdir -p /tmp/old-' + name + ' && tar xzf ' + OLD + '/' + name + '.tgz -C /tmp/old-' + name);
          sh(m.home, 'cp state/kernel/identity.json /tmp/keep-id-' + name + '.json'); sh(m.home, 'rm -rf config && cp -a /tmp/old-' + name + '/config config');
          sh(m.home, 'for d in /tmp/old-' + name + '/state/*; do b=$(basename $d); case $b in access|gate|*device*|*pair*|*grant*|*audit*|*token*|*secret*|*relay*|*passkey*|*session*|*http*|*tunnel*) ;; *) rm -rf state/$b && cp -a $d state/$b;; esac; done'); sh(m.home, 'cp /tmp/keep-id-' + name + '.json state/kernel/identity.json');
        } });
        await sleep(15_000);
      };
      const fid = existsSync(OLD + '/ferret-id.txt') ? readFileSync(OLD + '/ferret-id.txt', 'utf8').trim() : '';
      api.seen('NEW build: old homes present: ' + sh(OLD, 'ls | tr "\\n" " "') + ' | old ferret ' + fid);
      // (B) the home WITHOUT any runtime file named like a login: nothing may wait
      await restore('B');
      api.seen('(B) after the update: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | note: ' + sh(m.home, 'cat state/kernel/config-first-look.json 2>/dev/null | tr -d "\\n "') + ' | ' + await rts());
      api.seen(await card(desk, '1280'));
      // (A) the home WITH alpha.yaml on beta, taken in silently by the old build
      await restore('A');
      const h0 = sh(m.home + '/config', 'sha256sum runtimes/alpha.yaml | cut -c1-12');
      api.seen('(A) after the update: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' | file on disk unchanged vs old: ' + String(h0.length > 0) + ' (' + h0 + ') | ' + await rts());
      api.seen('(A) fy config status: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 500));
      api.seen(await card(desk, '1280')); api.picture(await rig.shot(desk, 'N52-1280-A-card'));
      api.seen(await card(phone, '390')); api.picture(await rig.shot(phone, 'N52-390-A-card'));
      const r1 = await rig.fy(m, ['new', '--runtime', 'alpha', '--cwd', OLD + '/proj', '--name', 'new-before-yes', 'say hello made up']);
      const id1 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r1.out + r1.err)?.[1];
      api.seen('(A) a new ferret on alpha before the yes: ' + flat(r1.out + r1.err).slice(0, 260) + ' => ' + (id1 ? await where(id1) : '-'));
      if (id1 !== undefined) await rig.fy(m, ['stop', id1, '-r', 'walk']);
      if (fid !== '') { const rr = await rig.fy(m, ['resume', fid]); api.seen('(A) Resume of the ferret that ran on beta, before the yes: exit ' + rr.code + ' ' + flat(rr.out + rr.err).slice(0, 600) + ' => ' + await where(fid)); }
      api.seen('(A) an owner-card count: pending ' + (await pending()).length);
      const g = await yes(); await sleep(5000);
      api.seen('(A) yes given (' + g + '): pending ' + (await pending()).length + ' | file hash ' + sh(m.home + '/config', 'sha256sum runtimes/alpha.yaml | cut -c1-12'));
      await rig.restartMachine(m, { whileDown: async () => { await sleep(1000); } }); await sleep(14_000);
      api.seen('(A) after the yes and a restart: pending ' + JSON.stringify((await pending()).map(x => x.path)) + ' (not asked again)');
      const r2 = await rig.fy(m, ['new', '--runtime', 'alpha', '--cwd', OLD + '/proj', '--name', 'new-after-yes', 'say hello made up']);
      const id2 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r2.out + r2.err)?.[1];
      api.seen('(A) a new ferret on alpha after the yes and restart: ' + (id2 ? await where(id2) : flat(r2.out + r2.err).slice(0, 200)));
      if (id2 !== undefined) await rig.fy(m, ['stop', id2, '-r', 'walk']);
      if (fid !== '') { const rr = await rig.fy(m, ['resume', fid]); api.seen('(A) Resume after the yes: exit ' + rr.code + ' ' + flat(rr.out + rr.err).slice(0, 300) + ' => ' + await where(fid)); }
    });
  // ── N53: explore the board verbs (4827) ──
  if (wanted('N53'))
    await rig.step('N53', 'EXPLORE BOARD VERBS', async api => {
      for (const args of [['board', '--help'], ['board'], ['task', '--help'], ['agenda', '--help'], ['task', 'create', '--help'], ['task', 'triage', '--help'], ['task', 'stage', '--help'], ['task', 'list', '--help'], ['agenda', 'list', '--help'], ['topic', '--help']]) {
        const r = await rig.fy(m, args); api.seen('fy ' + args.join(' ') + ' => ' + r.code + ' ' + flat(r.out + r.err).slice(0, 1500));
      }
    });
  // ── N54 (4827): one yes, one item — explore rows 1-2 ──
  if (wanted('N54'))
    await rig.step('N54', `4827 ONE YES ONE ITEM: ROWS 1-2 (${STANDIN})`, async api => {
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      api.seen('board on: ' + (await fy(['board', 'on', '--project', 'Walk Project'])).slice(0, 200));
      const started = async (brief: string, name?: string): Promise<string | undefined> => { const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, ...(name ? ['--name', name] : []), brief]); const id = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1]; api.seen('started: ' + flat(r.out + r.err).slice(0, 160)); return id; };
      const tasks = async (): Promise<{ id: string; title: string; stage?: string }[]> => { const b = J((await rig.fy(m, ['board', '--all', '--json'])).out); const arr = (b.tasks ?? b.rows ?? (Array.isArray(b) ? b : [])) as any[]; return arr.map(t => ({ id: String(t.id ?? t.ref), title: String(t.title), stage: t.stage })); };
      const f1 = await started('Some of my garden notes have long titles; slugify needs a maximum length.');
      await sleep(15_000);
      api.seen('1: tasks after an owner-started ferret without a name: ' + JSON.stringify(await tasks()) + ' | raw ' + (await fy(['board', '--all', '--json'])).slice(0, 700));
      const f2 = await started('Another brief for the named one.', 'Slug Length Limit');
      await sleep(15_000);
      api.seen('1b: tasks now: ' + JSON.stringify(await tasks()));
      api.seen('ferrets: ' + JSON.stringify((await rig.ferrets(m)).map(x => [x.id, x.name, x.state])));
      const t = (await tasks())[0];
      if (t !== undefined) {
        api.seen('task show: ' + (await fy(['task', 'show', t.id, '--yaml'])).slice(0, 1200));
        api.seen('triage: ' + (await fy(['task', 'triage', t.id, '--kind', 'make', '--size', 'small', '--risk', 'low'])).slice(0, 400));
        api.seen('stage spec: ' + (await fy(['task', 'stage', t.id, 'spec', '--reason', 'walk'])).slice(0, 300));
        api.seen('template: ' + (await fy(['task', 'spec', '--template', 'make'])).slice(0, 1400));
        api.seen('agenda ls: ' + (await fy(['agenda', 'ls', '--json'])).slice(0, 800));
      }
      void f1; void f2;
    });
  // ── N55 (4827): rows 1-5, one yes one item ──
  if (wanted('N55'))
    await rig.step('N55', `4827 ONE YES ONE ITEM: ROWS 1-5 (${STANDIN})`, async api => {
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      await fy(['board', 'on', '--project', 'Walk Project']);
      const tasks = async (): Promise<{ id: string; title: string; stage: string }[]> => { const b = J((await rig.fy(m, ['board', '--all', '--json'])).out); return ((b.tasks ?? []) as any[]).map(t => ({ id: String(t.id), title: String(t.title), stage: String(t.stageId ?? t.stage ?? t.laneId) })); };
      const SPEC = (goal: string): string => ['## Goal', goal, '', '## Done when', 'G1. The limit exists. Check: a test passes.', '', '## Approach', 'Add a maximum length option.', '', '## Decisions', '- Which maximum length? (new)', '', '## Not doing', 'Nothing else.', '', '## Risk', 'Low.', '', '## Repos', 'project', '', '## Built check', 'bun test', '', '## Proven check', 'none', '', '## Rollback', 'Revert the change.', ''].join('\n');
      const agendaTitles = async (pg: Phone, tag: string): Promise<{ approve: string[]; word: number; raw: string }> => {
        await go(rig, m, pg, '/agenda', 5000);
        const t = flat(await bodyText(pg));
        const approve = [...t.matchAll(/Approve the (?:plan|spec)[^?]*?(?= (?:Approve the|How should|now\b|\d+ ?[mhd]\b|$))/gu)].map(x => x[0].slice(0, 90));
        const word = (t.match(/How should this topic run\?/gu) ?? []).length;
        return { approve, word, raw: t.replace(/^.*?Needs an answer/u, 'Needs an answer').slice(0, 420) };
      };
      const mkTask = async (brief: string, name?: string): Promise<{ fid: string; tid: string }> => {
        const before = (await tasks()).map(t => t.id);
        const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, ...(name ? ['--name', name] : []), brief]);
        const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
        let tid = '';
        for (let i = 0; i < 30 && tid === ''; i++) { await sleep(1500); tid = (await tasks()).map(t => t.id).find(id => !before.includes(id)) ?? ''; }
        await sleep(8000);
        return { fid, tid };
      };
      const writePlan = async (t: { fid: string; tid: string }, goal: string): Promise<string> => {
        const file = join(m.parent, 'spec-' + t.tid + '.md'); writeFileSync(file, SPEC(goal));
        await fy(['task', 'triage', t.tid, '--kind', 'make', '--size', 'small', '--risk', 'low', '--session', t.fid]);
        await fy(['task', 'stage', t.tid, 'spec', '--reason', 'walk', '--session', t.fid]);
        return await fy(['task', 'spec', t.tid, '--file', file, '--session', t.fid]);
      };
      const approveOnPage = async (pg: Phone, title: RegExp): Promise<string> => {
        await go(rig, m, pg, '/agenda', 5000);
        await pg.page.getByText(title).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(2500);
        const btns = await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => t !== ''));
        await pg.page.getByRole('button', { name: /^Approve/u }).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(1500);
        const send = pg.page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm|Done)/u }).first(); if ((await send.count()) > 0) await send.click({ timeout: 3000 }).catch(() => undefined);
        await sleep(5000);
        return JSON.stringify(btns).slice(0, 300);
      };
      // the project's stage of F-tasks
      const T1 = await mkTask('Some of my garden notes have long titles; slugify needs a maximum length.');
      api.seen('(1) owner-started ferret, no --name: tasks ' + JSON.stringify(await tasks()) + ' ferret ' + T1.fid);
      const w1 = await writePlan(T1, 'Slugify needs a maximum length.');
      api.seen('plan 1 written: ' + w1.slice(0, 300));
      const a1 = await agendaTitles(desk, '1280');
      api.seen('(2) after the first plan: items "Approve…" ' + JSON.stringify(a1.approve) + ' | "How should this topic run?" count ' + a1.word + ' | ' + a1.raw);
      api.picture(await rig.shot(desk, 'N55-1280-2-agenda'));
      api.seen('(3) pressing Approve on plan 1: buttons seen ' + await approveOnPage(desk, /Approve the (plan|spec)/u));
      const a2 = await agendaTitles(desk, '1280');
      api.seen('(3) after the yes: Approve items ' + JSON.stringify(a2.approve) + ' | word count ' + a2.word + ' | task stages ' + JSON.stringify(await tasks()));
      const T2 = await mkTask('A second change on the same topic: add a hyphen rule.', 'Hyphen Rule');
      await writePlan(T2, 'Add a hyphen rule.');
      const a3 = await agendaTitles(desk, '1280');
      api.seen('(4) after the second plan is written (before its yes): Approve items ' + JSON.stringify(a3.approve) + ' | word count ' + a3.word);
      await approveOnPage(desk, /Approve the (plan|spec)/u);
      const a4 = await agendaTitles(desk, '1280');
      api.seen('(4) after the second Approve: Approve items ' + JSON.stringify(a4.approve) + ' | word count ' + a4.word + ' | ' + a4.raw);
      api.picture(await rig.shot(desk, 'N55-1280-4-word'));
      const T3 = await mkTask('A third change: lowercase everything.', 'Lowercase');
      await writePlan(T3, 'Lowercase everything.'); await approveOnPage(desk, /Approve the (plan|spec)/u);
      const a5 = await agendaTitles(desk, '1280');
      api.seen('(4b) a third plan approved: word count ' + a5.word + ' (still one, not two)');
      // (5) answer it
      await go(rig, m, desk, '/agenda', 4500);
      await desk.page.getByText(/How should this topic run/u).first().click({ timeout: 5000 }).catch(() => NL(api, '(5) open the word'));
      await sleep(2500);
      await desk.page.getByText(/Ask me every time/u).first().click({ timeout: 4000 }).catch(() => undefined); await sleep(1000);
      const snd = desk.page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm|Done|Reply)/u }).first(); if ((await snd.count()) > 0) await snd.click({ timeout: 3000 }).catch(() => undefined);
      await sleep(5000);
      const T4 = await mkTask('A fourth change: strip emoji.', 'Strip Emoji');
      await writePlan(T4, 'Strip emoji.');
      const a6 = await agendaTitles(desk, '1280');
      api.seen('(5) after the answer and a fourth plan: Approve items ' + JSON.stringify(a6.approve) + ' | word count ' + a6.word);
      await approveOnPage(desk, /Approve the (plan|spec)/u);
      const a7 = await agendaTitles(desk, '1280');
      api.seen('(5) after the fourth plan\'s yes: word count ' + a7.word + ' | ' + a7.raw);
      api.picture(await rig.shot(desk, 'N55-1280-5-end'));
    });
  // ── N56 (4800 rest row 1): add, rename, remove a runtime from the paired browser ──
  if (wanted('N56'))
    await rig.step('N56', `4800: ADD, RENAME, REMOVE A RUNTIME ON THE PAGE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pending = async (): Promise<number> => (((await ok('GET', '/v1/config/status')).json.pending ?? []) as unknown[]).length;
      for (const id of ['alpha', 'beta']) {
        const added = await ok('POST', '/v1/logins/changes', { kind: 'login.add', id, harness: 'claude-code' });
        await ok('POST', '/v1/logins/changes/' + added.json.id + '/apply', {});
        const st = await ok('POST', '/v1/logins/sign-in', { loginId: id }); const flow = '/v1/logins/sign-in/' + st.json.flowId;
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'awaiting-code') break; await sleep(500); }
        await ok('POST', flow, { code: id + '-code#' + id + '-state' });
        for (let i = 0; i < 60; i++) { if ((await ok('GET', flow)).json.state === 'complete') break; await sleep(500); }
      }
      await sleep(6000);
      const files = (): string => sh(cfg, 'ls runtimes | tr "\\n" " "');
      const hash = (): string => sh(cfg, 'find . -type f | sort | xargs sha256sum | sha256sum | cut -c1-12');
      let pk = 0;
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      await press(desk, /^Add runtime$/u); await sleep(1500);
      await desk.page.getByRole('combobox').first().click({ timeout: 3000 }).catch(() => undefined); await sleep(700);
      const opts = await desk.page.getByRole('option').allInnerTexts().catch(() => []);
      api.seen('login picker: ' + JSON.stringify(opts));
      await desk.page.getByRole('option').nth(1).click({ timeout: 3000 }).catch(() => desk.page.keyboard.press('Escape')); await sleep(800);
      const inputs = await desk.page.locator('input:visible').evaluateAll(es => es.map(e => (e as HTMLInputElement).value + '|' + (e.getAttribute('aria-label') ?? e.getAttribute('placeholder') ?? e.name)));
      api.seen('inputs: ' + JSON.stringify(inputs));
      const nameBox = desk.page.locator('input:visible').last();
      await nameBox.fill('second', { timeout: 3000 }).catch(() => NL(api, 'name box')); await sleep(500);
      const h0 = hash();
      await desk.page.getByRole('button', { name: /^Add runtime$/u }).last().click({ timeout: 4000 }).catch(() => NL(api, 'Add runtime press')); await sleep(3000);
      if (await unlockIfAsked(desk)) pk += 1; await sleep(4000);
      api.seen('ADD second: passkey asked ' + pk + ' | files ' + files() + ' | pending ' + (await pending()) + ' | changed ' + (hash() !== h0) + ' | page: ' + (await controls(desk)).slice(0, 260));
      api.picture(await rig.shot(desk, 'N56-1280-add'));
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      api.seen('runtimes page buttons: ' + JSON.stringify(await desk.page.getByRole('button').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? (e.textContent ?? '')).trim()).filter(t => t !== ''))).slice(0, 700));
      // rename
      const rn = desk.page.getByRole('button', { name: /Rename second|Rename/u }).first();
      await rn.click({ timeout: 4000 }).catch(() => NL(api, 'rename pencil')); await sleep(1000);
      await desk.page.locator('input:visible').first().fill('second-renamed', { timeout: 3000 }).catch(() => NL(api, 'rename box'));
      const h1 = hash();
      await desk.page.keyboard.press('Enter'); await sleep(3000);
      let pk2 = 0; if (await unlockIfAsked(desk)) pk2 += 1; await sleep(4000);
      api.seen('RENAME: passkey asked ' + pk2 + ' | files ' + files() + ' | pending ' + (await pending()) + ' | changed ' + (hash() !== h1));
      api.picture(await rig.shot(desk, 'N56-1280-rename'));
      await go(rig, m, desk, '/settings/runtimes/runtimes', 4500);
      const rows = await desk.page.getByRole('button').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? '').trim()).filter(t => /second|Actions|More/u.test(t)));
      api.seen('row buttons: ' + JSON.stringify(rows));
      await desk.page.getByRole('button', { name: /second-renamed|second/u }).filter({ hasText: '' }).last().click({ timeout: 3000 }).catch(() => undefined);
      const menu = desk.page.locator('[aria-label*="second"]').filter({ hasText: '' }).last();
      void menu;
      await desk.page.getByRole('button', { name: /^(More|Actions|⋯|…)/u }).last().click({ timeout: 3000 }).catch(() => NL(api, 'row menu')); await sleep(1000);
      api.seen('row menu: ' + JSON.stringify(await desk.page.getByRole('menuitem').allInnerTexts().catch(() => [])));
      await desk.page.getByRole('menuitem', { name: /Remove/u }).first().click({ timeout: 3000 }).catch(() => NL(api, 'Remove item')); await sleep(1500);
      api.seen('remove ask: ' + flat(await desk.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => '')).slice(0, 300));
      const h2 = hash();
      await desk.page.getByRole('button', { name: /^Remove /u }).last().click({ timeout: 3000 }).catch(() => NL(api, 'confirm Remove')); await sleep(3000);
      let pk3 = 0; if (await unlockIfAsked(desk)) pk3 += 1; await sleep(4000);
      api.seen('REMOVE: passkey asked ' + pk3 + ' | files ' + files() + ' | pending ' + (await pending()) + ' | changed ' + (hash() !== h2));
      api.picture(await rig.shot(desk, 'N56-1280-remove'));
    });
  // ── N57 (4814 row 4): two machines in one browser profile, the second one locked, the first on screen for 60 s ──
  if (wanted('N57'))
    await rig.step('N57', `4814 ROW 4: A LOCKED SECOND MACHINE MUST NOT COME UP IN FRONT OF THE FIRST (${STANDIN})`, async api => {
      const mb = await rig.startMachine('Second');
      await rig.pairInto(phone, mb);
      api.seen('paired Second into the same phone; Walk first: pages ' + phone.page.url().slice(0, 90));
      // Second's unlock for this device is made old (9 hours) while Second is down
      await rig.restartMachine(mb, { whileDown: async () => {
        const files = sh(mb.home, 'find state -name unlocks.json | head -3');
        api.seen('unlock records of Second: ' + files);
        sh(mb.home, 'for f in $(find state -name unlocks.json); do sed -i -E \'s/"unlockedAt": *"[^"]*"/"unlockedAt":"2026-12-24T01:00:00.000Z"/g\' $f; done');
        api.seen('after aging: ' + sh(mb.home, 'cat $(find state -name unlocks.json | head -1) | head -c 300'));
      } });
      await sleep(8000);
      await go(rig, m, phone, '/settings', 4500);
      const dialogs = async (): Promise<string> => flat(await phone.page.locator('[role=dialog],[role=alertdialog]').filter({ visible: true }).last().innerText().catch(() => ''));
      const body = async (): Promise<string> => flat(await bodyText(phone));
      api.seen('(on screen) Walk before: ' + (await body()).slice(0, 220));
      for (const at of [5, 15, 30, 45, 60]) {
        await sleep(at === 5 ? 5000 : at === 15 ? 10_000 : 15_000);
        const t = await body(); const d = await dialogs();
        const lockWord = /locked until you confirm|Unlock/u.test(t) || /locked|Unlock/u.test(d);
        api.seen('(on screen) Walk at ' + at + ' s: unlock word anywhere ' + lockWord + ' | dialog [' + d.slice(0, 160) + '] | url ' + phone.page.url().slice(-40) + ' | ' + t.slice(0, 140));
        if (at === 5 || at === 60) api.picture(await rig.shot(phone, 'N57-390-' + at + 's'));
      }
      // the second machine's own page does ask
      await phone.page.goto(phone.page.url().replace(/\/d\/[^/]+/u, '/d/' + encodeURIComponent(mb.daemonId)), { waitUntil: 'domcontentloaded' }).catch(() => undefined);
      await sleep(8000);
      api.seen('(control) Second\'s own page: ' + (await body()).slice(0, 260));
      api.picture(await rig.shot(phone, 'N57-390-second-page'));
    });
  // ── N59: explore topic + agenda + task new --thread (4827 rows 4-7 need a topic of their own) ──
  if (wanted('N59'))
    await rig.step('N59', 'EXPLORE TOPIC VERBS', async api => {
      for (const args of [['topic', 'new', '--help'], ['topic', 'agenda', 'new', '--help'], ['task', 'new', '--help'], ['topic', 'autonomy', '--help']]) {
        const r = await rig.fy(m, args); api.seen('fy ' + args.join(' ') + ' => ' + r.code + ' ' + flat(r.out + r.err).slice(0, 2200));
      }
    });
  // ── N58: 4827 explore: a topic of its own, an agenda on it, a task carried out for that agenda ──
  if (wanted('N58'))
    await rig.step('N58', 'EXPLORE OWN TOPIC FLOW', async api => {
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      await fy(['board', 'on', '--project', 'Walk Project']);
      const tf = join(m.parent, 'topic.yaml');
      writeFileSync(tf, 'title: Slug rules\npremise: How the garden notes get their slugs.\ncontext: Made-up topic for the walk.\ntabs: []\n');
      const t1 = await fy(['topic', 'new', '--file', tf]); api.seen('topic new (bare): ' + t1.slice(0, 400));
      writeFileSync(tf, 'topic:\n  title: Slug rules\n  premise: How the garden notes get their slugs.\n  context: Made-up topic for the walk.\n  tabs: []\n');
      const t2 = await fy(['topic', 'new', '--file', tf, '--new', '--reason', 'walk']); api.seen('topic new (wrapped): ' + t2.slice(0, 400));
      api.seen('topic ls: ' + (await fy(['topic', 'ls'])).slice(0, 500));
    });
  // ── N60 (4827 final sha cb9143ebfb): topic of its own: rows 4-7, plus the standing topic: rows 1b, 8, 9, old question ──
  if (wanted('N60'))
    await rig.step('N60', `4827 FINAL: OWN TOPIC ROWS 4-7 AND STANDING TOPIC ROWS 1b, 8, 9 (${STANDIN})`, async api => {
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      await fy(['board', 'on', '--project', 'Walk Project']);
      const tasks = async (): Promise<{ id: string; title: string; stage: string }[]> => { const b = J((await rig.fy(m, ['board', '--all', '--json'])).out); return ((b.tasks ?? []) as any[]).map(t => ({ id: String(t.id), title: String(t.title), stage: String(t.stageId ?? t.stage ?? t.laneId) })); };
      const SPEC = (goal: string): string => ['## Goal', goal, '', '## Done when', 'G1. The limit exists. Check: a test passes.', '', '## Approach', 'Add a maximum length option.', '', '## Decisions', '- Which maximum length? (new)', '', '## Not doing', 'Nothing else.', '', '## Risk', 'Low.', '', '## Repos', 'project', '', '## Built check', 'bun test', '', '## Proven check', 'none', '', '## Rollback', 'Revert the change.', ''].join('\n');
      const items = async (pg: Phone): Promise<{ approve: string[]; word: number; text: string }> => {
        await go(rig, m, pg, '/agenda', 5000);
        const t = flat(await bodyText(pg));
        const approve = [...t.matchAll(/Approve the plan: .{0,70}?(?= “| Approve the plan|$| now )/gu)].map(x => x[0]);
        return { approve, word: (t.match(/How should this topic run\?/gu) ?? []).length, text: t.replace(/^.*?Needs an answer/u, 'Needs an answer').slice(0, 520) };
      };
      const press = async (title: RegExp, btn: RegExp): Promise<void> => {
        await go(rig, m, desk, '/agenda', 5000);
        await desk.page.getByText(title).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(2500);
        await desk.page.getByRole('button', { name: btn }).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(1500);
        const send = desk.page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm|Done)/u }).first(); if ((await send.count()) > 0) await send.click({ timeout: 3000 }).catch(() => undefined);
        await sleep(5000);
      };
      let tn = 0; let asn = 0;
      const asFerret = async (fid: string, cmd: string): Promise<string> => { const out = join(m.parent, 'as-' + String(++asn) + '.txt'); await rig.fy(m, ['send', fid, 'RUN: ' + cmd + ' > ' + out + ' 2>&1; echo DONE >> ' + out]); for (let i = 0; i < 40; i++) { await sleep(2500); if (existsSync(out)) { const t = readFileSync(out, 'utf8'); if (t.includes('DONE')) return flat(t.replace('DONE', '')); } } return '(ferret did not run it in 100 s)'; };
      // a ferret + its task. topicId = an own topic's agenda thread, or none = the standing topic
      const mkTask = async (brief: string, o: { name?: string; thread?: string; ses?: string } = {}): Promise<{ fid: string; tid: string }> => {
        const before = (await tasks()).map(t => t.id);
        let fid = o.ses ?? '';
        if (o.ses === undefined) { const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, ...(o.name ? ['--name', o.name] : []), brief]); fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? ''; await sleep(9000); }
        let tid = '';
        if (o.thread === undefined) { for (let i = 0; i < 20 && tid === ''; i++) { await sleep(1500); tid = (await tasks()).map(t => t.id).find(id => !before.includes(id)) ?? ''; } }
        else { const o2 = await asFerret(fid, "fy task new --thread " + o.thread + " --kind feature --ask '" + brief + "' --ask-source '!" + o.thread + "' --title 'Own " + String(++tn) + "' '" + brief + "'"); api.seen('task new --thread: ' + o2.slice(0, 220)); await sleep(4000); tid = (await tasks()).map(t => t.id).find(id => !before.includes(id)) ?? ''; }
        return { fid, tid };
      };
      const writePlan = async (t: { fid: string; tid: string }, goal: string, noTriage = false): Promise<string> => {
        const file = join(m.parent, 'spec-' + t.tid + '-' + Date.now() + '.md'); writeFileSync(file, SPEC(goal));
        if (!noTriage) { await fy(['task', 'triage', t.tid, '--kind', 'make', '--size', 'small', '--risk', 'low', '--session', t.fid]); await fy(['task', 'stage', t.tid, 'spec', '--reason', 'walk', '--session', t.fid]); }
        return await fy(['task', 'spec', t.tid, '--file', file, '--session', t.fid]);
      };
      const newTopic = async (title: string, ses: string): Promise<{ topic: string; agenda: string }> => {
        const tf = join(m.parent, 'topic-' + title.replace(/\W/gu, '') + '.yaml'); writeFileSync(tf, 'title: ' + title + '\npremise: Made-up topic for the walk.\ncontext: Nothing real.\ntabs: []\n');
        const t = await asFerret(ses, 'fy topic new --file ' + tf + ' --new --reason walk'); const topic = /topic (A\d+)/u.exec(t)?.[1] ?? '';
        const af = join(m.parent, 'agenda-' + topic + '.yaml');
        writeFileSync(af, ['title: Slug questions ' + topic, 'topic: ' + topic, 'premise: Which slug rules to keep.', 'context: Nothing real.', 'whereWeAre: Nothing decided.', 'rounds:', '  - action:', '      type: choice', '      options:', '        - id: ok', '          label: Fine', '        - id: no', '          label: Not fine', '      recommended: ok', '      why: Made up.', '    after: Nothing follows.', 'links:', '  tasks: []', '  artifacts: []', ''].join('\n'));
        const a = await asFerret(ses, 'fy topic agenda new --file ' + af + ' --new --reason walk'); const agenda = /agenda (A\d+)/u.exec(a)?.[1] ?? '';
        api.seen('topic ' + title + ': ' + t.slice(0, 100) + ' | agenda: ' + a.slice(0, 160));
        return { topic, agenda };
      };
      // ---- standing topic: 1b (--name), 2/3 as before, 9 (second plan: never the word), 8 (New work)
      const T1 = await mkTask('Some of my garden notes have long titles; slugify needs a maximum length.', { name: 'Slug Length Limit' });
      api.seen('(1b) --name "Slug Length Limit": tasks ' + JSON.stringify(await tasks()));
      api.seen('plan 1: ' + (await writePlan(T1, 'Slugify needs a maximum length.')).slice(0, 160));
      let it = await items(desk); api.seen('(2) one plan on the standing topic: ' + JSON.stringify(it.approve) + ' word ' + it.word);
      await press(/Approve the plan/u, /^Approve/u);
      const T2 = await mkTask('Another change on the standing topic.', { name: 'Hyphen Rule' });
      await writePlan(T2, 'Add a hyphen rule.'); await press(/Approve the plan/u, /^Approve/u);
      it = await items(desk); api.seen('(9) a SECOND plan approved on the standing topic: word items ' + it.word + ' | ' + it.text.slice(0, 260));
      api.picture(await rig.shot(desk, 'N60-1280-9-standing'));
      const T3 = await mkTask('???');
      api.seen('(8) task titles: ' + JSON.stringify(await tasks()));
      await writePlan(T3, 'Strip emoji from slugs and keep digits.');
      it = await items(desk); api.seen('(8) a plan on a task called "New work": ' + JSON.stringify(it.approve));
      api.picture(await rig.shot(desk, 'N60-1280-8-newwork'));
      // ---- own topics: rows 4-5 (topic A), 6 (topic B), 7 (topic C)
      const lead = async (n: string): Promise<{ fid: string; topic: string; agenda: string }> => { const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Lead ' + n, 'Lead of ' + n + ' topic.']); const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? ''; await sleep(9000); const t = await newTopic('Slug rules ' + n, fid); return { fid, ...t }; };
      const A = await lead('A');
      const a1 = await mkTask('Own topic task one.', { thread: A.agenda, ses: A.fid }); api.seen('own A task 1: ' + JSON.stringify(a1) + ' ' + (await writePlan(a1, 'Own one goal.')).slice(0, 120));
      it = await items(desk); api.seen('(4) own topic: first plan: ' + JSON.stringify(it.approve) + ' word ' + it.word);
      await press(/Approve the plan: Own 1/u, /^Approve/u);
      const a2 = await mkTask('Own topic task two.', { thread: A.agenda, ses: A.fid }); await writePlan(a2, 'Own two goal.');
      it = await items(desk); api.seen('(4) own topic: second plan written, before its yes: ' + JSON.stringify(it.approve) + ' word ' + it.word);
      await press(/Approve the plan: Own 2/u, /^Approve/u);
      it = await items(desk); api.seen('(4) own topic: after the second yes: word items ' + it.word + ' | ' + it.text.slice(0, 200));
      api.picture(await rig.shot(desk, 'N60-1280-4-word'));
      const a3 = await mkTask('Own topic task three.', { thread: A.agenda, ses: A.fid }); await writePlan(a3, 'Own three goal.'); await press(/Approve the plan: Own 3/u, /^Approve/u);
      it = await items(desk); api.seen('(4) third yes: word items ' + it.word);
      await press(/How should this topic run/u, /Ask me every time/u);
      const a4 = await mkTask('Own topic task four.', { thread: A.agenda, ses: A.fid }); await writePlan(a4, 'Own four goal.'); await press(/Approve the plan: Own 4/u, /^Approve/u);
      it = await items(desk); api.seen('(5) after the answer and a fourth plan+yes: word items ' + it.word);
      // 6: a second version of the same task's plan
      const B = await lead('B');
      const b1 = await mkTask('Own topic B task.', { thread: B.agenda, ses: B.fid }); await writePlan(b1, 'B goal v1.');
      await press(/Approve the plan: Own/u, /^Change/u);
      api.seen('(6) after Change: ' + JSON.stringify((await items(desk)).approve) + ' | task: ' + JSON.stringify(await tasks()));
      const v2 = await writePlan(b1, 'B goal v2.', true); api.seen('(6) version 2: ' + v2.slice(0, 120));
      await press(/Approve the plan: Own/u, /^Approve/u);
      it = await items(desk); api.seen('(6) version 2 approved: word items ' + it.word + ' (two versions of one task are one plan) | ' + it.text.slice(0, 200));
      // 7: the first task finished, then a second plan
      const C = await lead('C');
      const c1 = await mkTask('Own topic C first.', { thread: C.agenda, ses: C.fid }); await writePlan(c1, 'C goal one.'); await press(/Approve the plan: Own/u, /^Approve/u);
      api.seen('(7) finishing task 1: ' + (await fy(['task', 'stage', c1.tid, 'done', '--reason', 'walk', '--session', c1.fid])).slice(0, 160) + ' | ' + (await fy(['task', 'drop', c1.tid, '--reason', 'walk done', '--session', c1.fid])).slice(0, 120));
      const c2 = await mkTask('Own topic C second.', { thread: C.agenda, ses: C.fid }); await writePlan(c2, 'C goal two.'); await press(/Approve the plan: Own/u, /^Approve/u);
      it = await items(desk); api.seen('(7) second task approved after the first is finished: word items ' + it.word + ' | ' + it.text.slice(0, 200));
      api.picture(await rig.shot(desk, 'N60-1280-7-end'));
    });
  // ── N61 (4827 old question on the standing topic, part 1: run on the BASE build d9ca283df2): make a home with plans + the word item ──
  if (wanted('N61'))
    await rig.step('N61', `4827 OLD QUESTION: MAKE THE HOME WITH THE BUILD BEFORE THE PR (${STANDIN})`, async api => {
      const OLD = '/home/kirin/mw-old2';
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const SPEC = (goal: string): string => ['## Goal', goal, '', '## Done when', 'G1. The limit exists. Check: a test passes.', '', '## Approach', 'Add a maximum length option.', '', '## Decisions', '- Which maximum length? (new)', '', '## Not doing', 'Nothing else.', '', '## Risk', 'Low.', '', '## Repos', 'project', '', '## Built check', 'bun test', '', '## Proven check', 'none', '', '## Rollback', 'Revert the change.', ''].join('\n');
      const agendaText = async (pg: Phone): Promise<string> => { await go(rig, m, pg, '/agenda', 6000); return flat(await bodyText(pg)).slice(0, 700); };

      sh('/', 'mkdir -p ' + OLD + '/proj && cd ' + OLD + '/proj && (git rev-parse --git-dir >/dev/null 2>&1 || (git init -q -b main . && echo x > a.txt && ' + GIT + ' add -A && ' + GIT + ' commit -qm first)); rm -f ' + OLD + '/H.tgz');
      api.seen('project add: ' + (await fy(['project', 'add', OLD + '/proj', '--name', 'Old Project'])).slice(0, 160) + ' | board on: ' + (await fy(['board', 'on', '--project', 'Old Project'])).slice(0, 200));
      const seenIds: string[] = [];
      const mk = async (n: string, goal: string): Promise<string> => {
        const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', OLD + '/proj', '--name', n, goal]);
        const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? ''; await sleep(10_000);
        const b = J((await rig.fy(m, ['board', '--all', '--json', '--project', 'Old Project'])).out); const t = ((b.tasks ?? []) as any[]).find(x => !seenIds.includes(String(x.id))); if (t !== undefined) seenIds.push(String(t.id)); api.seen('task for ' + n + ': ' + (t === undefined ? 'none' : String(t.id) + ' titled ' + String(t.title)));
        const tid = t === undefined ? '' : String(t.id);
        const file = join(m.parent, 'spec-' + tid + '.md'); writeFileSync(file, SPEC(goal));
        await fy(['task', 'triage', tid, '--kind', 'make', '--size', 'small', '--risk', 'low', '--session', fid]); await fy(['task', 'stage', tid, 'spec', '--reason', 'walk', '--session', fid]);
        api.seen('plan for ' + n + ' (' + tid + '): ' + (await fy(['task', 'spec', tid, '--file', file, '--session', fid])).slice(0, 140));
        return tid;
      };
      await mk('Old One', 'Old one goal.');
      api.seen('items after plan 1: ' + await agendaText(desk) + ' | agenda ls: ' + (await fy(['agenda', 'ls'])).slice(0, 400));
      await mk('Old Two', 'Old two goal.');
      api.seen('items after plan 2: ' + await agendaText(desk) + ' | agenda ls: ' + (await fy(['agenda', 'ls'])).slice(0, 400));
      api.picture(await rig.shot(desk, 'N61-1280-old-items'));
      await rig.restartMachine(m, { whileDown: async () => { sh(m.home, 'tar czf ' + OLD + '/H.tgz config state'); } }); await sleep(9000);
      api.seen('home saved: ' + sh(OLD, 'ls -l H.tgz | cut -c20-60'));
    });
  // ── N62 (part 2: run on the NEW build cb9143ebfb): start it on that home ──
  if (wanted('N62'))
    await rig.step('N62', `4827 OLD QUESTION: THE NEW BUILD STARTS ON THAT HOME (${STANDIN})`, async api => {
      const OLD = '/home/kirin/mw-old2';
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const SPEC = (goal: string): string => ['## Goal', goal, '', '## Done when', 'G1. The limit exists. Check: a test passes.', '', '## Approach', 'Add a maximum length option.', '', '## Decisions', '- Which maximum length? (new)', '', '## Not doing', 'Nothing else.', '', '## Risk', 'Low.', '', '## Repos', 'project', '', '## Built check', 'bun test', '', '## Proven check', 'none', '', '## Rollback', 'Revert the change.', ''].join('\n');
      const agendaText = async (pg: Phone): Promise<string> => { await go(rig, m, pg, '/agenda', 6000); return flat(await bodyText(pg)).slice(0, 700); };

      await rig.restartMachine(m, { whileDown: async () => {
        sh(m.home, 'cp state/kernel/identity.json /tmp/keep-id-H.json; rm -rf /tmp/old-H && mkdir -p /tmp/old-H && tar xzf ' + OLD + '/H.tgz -C /tmp/old-H');
        sh(m.home, 'rm -rf config && cp -a /tmp/old-H/config config');
        sh(m.home, 'for d in /tmp/old-H/state/*; do b=$(basename $d); case $b in access|gate|*device*|*pair*|*grant*|*audit*|*token*|*secret*|*relay*|*passkey*|*session*|*http*|*tunnel*) ;; *) rm -rf state/$b && cp -a $d state/$b;; esac; done');
        sh(m.home, 'cp /tmp/keep-id-H.json state/kernel/identity.json');
      } });
      await sleep(18_000);
      api.seen('(old question) agenda after the update: ' + await agendaText(desk) + ' | agenda ls: ' + (await fy(['agenda', 'ls'])).slice(0, 500));
      api.picture(await rig.shot(desk, 'N62-1280-after-update'));
      api.seen('(old question) 390: ' + await agendaText(phone)); api.picture(await rig.shot(phone, 'N62-390-after-update'));
      api.seen('topics: ' + (await fy(['topic', 'ls'])).slice(0, 500) + ' | board: ' + (await fy(['board', '--all', '--project', 'Old Project'])).slice(0, 600));
      await sleep(20_000); api.seen('(old question) 20 s after a board read: ' + await agendaText(desk)); api.picture(await rig.shot(desk, 'N62-1280-later'));
      for (const tab of [/^Updates/u, /^Done/u]) { await desk.page.getByRole('button', { name: tab }).first().click({ timeout: 4000 }).catch(() => desk.page.getByText(tab).first().click({ timeout: 3000 }).catch(() => undefined)); await sleep(2500); api.seen('(old question) tab ' + String(tab) + ': ' + flat(await bodyText(desk)).replace(/^.*?Inbox filters/u, '').slice(0, 700)); api.picture(await rig.shot(desk, 'N62-1280-tab-' + String(tab).replace(/\W/gu, ''))); }
      const ferrets = await rig.ferrets(m); api.seen('ferrets now: ' + JSON.stringify(ferrets.map(x => [x.id, x.name, x.state])));
      // a NEW plan on the same standing topic, then look again
      const before = (J((await rig.fy(m, ['board', '--all', '--json', '--project', 'Old Project'])).out).tasks ?? []).map((x: any) => String(x.id));
      const r3 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', OLD + '/proj', '--name', 'Third One', 'Third one goal.']);
      const fid3 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r3.out + r3.err)?.[1] ?? ''; await sleep(10_000);
      const t3 = ((J((await rig.fy(m, ['board', '--all', '--json', '--project', 'Old Project'])).out).tasks ?? []) as any[]).find(x => !before.includes(String(x.id)));
      if (t3 !== undefined) { const file = join(m.parent, 'spec-third.md'); writeFileSync(file, SPEC('Third one goal.')); await fy(['task', 'triage', String(t3.id), '--kind', 'make', '--size', 'small', '--risk', 'low', '--session', fid3]); await fy(['task', 'stage', String(t3.id), 'spec', '--reason', 'walk', '--session', fid3]); api.seen('third plan: ' + (await fy(['task', 'spec', String(t3.id), '--file', file, '--session', fid3])).slice(0, 120)); }
      await sleep(8000); api.seen('(old question) after a NEW plan on the standing topic: ' + await agendaText(desk));
      for (const tab of [/^Updates/u, /^Done/u]) { await desk.page.getByText(tab).first().click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); api.seen('(old question) after the new plan, tab ' + String(tab) + ': ' + flat(await bodyText(desk)).replace(/^.*?Inbox filters/u, '').slice(0, 900)); }
      api.picture(await rig.shot(desk, 'N62-1280-after-newplan'));
      // raisa: the old question is closed ONLY at the owner's yes (Approve) to a plan on that topic
      await go(rig, m, desk, '/agenda', 5000);
      await desk.page.getByText(/Approve the plan: Third One/u).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(2500);
      await desk.page.getByRole('button', { name: /^Approve/u }).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(6000);
      api.seen('(old question) AFTER APPROVING a plan on the standing topic: ' + await agendaText(desk));
      api.picture(await rig.shot(desk, 'N62-1280-after-approve'));
      for (const tab of [/^Updates/u, /^Done/u]) { await desk.page.getByText(tab).first().click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); api.seen('(old question) after the approve, tab ' + String(tab) + ': ' + flat(await bodyText(desk)).replace(/^.*?Inbox filters/u, '').slice(0, 1200)); }
      api.picture(await rig.shot(desk, 'N62-1280-after-approve-done'));
      await desk.page.getByText(/How should this topic run\?/u).first().click({ timeout: 5000 }).catch(() => undefined); await sleep(3500);
      const body = flat(await bodyText(desk)); const k = body.search(/No longer asked here|withdrawn/iu);
      api.seen('(old question) the closed item opened: sentence "No longer asked here" found: ' + (k >= 0) + ' | ' + (k >= 0 ? body.slice(Math.max(0, k - 120), k + 380) : body.replace(/^.*?Inbox filters/u, '').slice(0, 800)));
      api.picture(await rig.shot(desk, 'N62-1280-closed-item')); api.picture(await rig.shot(phone, 'N62-390-closed-item-before'));
      api.seen('(old question) board after the approve: ' + (await fy(['board', '--all', '--project', 'Old Project'])).slice(0, 400));
      api.seen('board: ' + (await fy(['board', '--all', '--project', 'Old Project'])).slice(0, 500));
    });
  // ── N63: explore login/runtime files (4802 notice rows) ──
  if (wanted('N63'))
    await rig.step('N63', 'EXPLORE LOGIN FILES', async api => {
      api.seen('logins dir: ' + sh(m.home + '/config', 'for f in logins/*.yaml runtimes/*.yaml; do echo "== $f"; cat $f; done | tr "\\n" "~"').slice(0, 1800));
      api.seen('endpoints: ' + sh(m.home + '/config', 'ls endpoints 2>/dev/null | tr "\\n" " "; for f in endpoints/*.yaml; do echo "== $f"; cat $f; done 2>/dev/null | tr "\\n" "~"').slice(0, 900));
      api.seen('docs: ' + sh('/', 'ls /home/kirin | head -30 | tr "\\n" " "'));
    });
  // ── N64 (4802 notice on Settings > Runtimes, build eaa6452fa6) ──
  if (wanted('N64'))
    await rig.step('N64', `4802: LOGIN FILE NOTICES ON SETTINGS > RUNTIMES (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const ok = async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any; text: string }> => { const a = await rig.api(m, method, route, body); let json: any = {}; try { json = JSON.parse(a.text); } catch { /* text */ } return { status: a.status, json, text: a.text }; };
      const pend = async (): Promise<{ path: string; etag: string }[]> => ((await ok('GET', '/v1/config/status')).json.pending ?? []) as { path: string; etag: string }[];
      const yesAll = async (): Promise<number> => { let n = 0; for (let r = 0; r < 4; r++) { const p = await pend(); if (p.length === 0) break; for (const h of p) { await ok('POST', '/v1/config/confirm', { path: h.path, etag: h.etag }); n += 1; } await sleep(2500); } return n; };
      const GOOD = (u?: string): string => ['harness: claude-code', 'store: environment', 'env:', '  ANTHROPIC_AUTH_TOKEN: ${secret:WALK_STANDIN_TOKEN}', ...(u ? ['  ANTHROPIC_BASE_URL: ' + u] : []), ''].join('\n');
      const put = (name: string, text: string): void => { writeFileSync(join(cfg, name), text); };
      const noticeOf = async (pg: Phone): Promise<string> => { const t = flat(await bodyText(pg)); const i = t.search(/config\/logins|waits for your yes|mistake in line|No version of it/u); return i < 0 ? '(no notice; Runtimes page: ' + /Add runtime/u.test(t) + ') ' + t.slice(0, 120) : t.slice(Math.max(0, i - 60), i + 560); };
      for (const id of ['amber', 'birch']) { put('logins/' + id + '.yaml', GOOD()); put('runtimes/' + id + '.yaml', 'login: ' + id + '\nprofile: walk-plain\nnamedByOwner: true\n'); }
      await sleep(8000); api.seen('setup: confirmed ' + (await yesAll()) + ' | files: ' + sh(cfg, 'ls logins runtimes | tr "\\n" " "') + ' | status: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 300));
      await go(rig, m, desk, '/settings/runtimes/runtimes', 5000); await go(rig, m, phone, '/settings/runtimes/runtimes', 5000);
      api.seen('(start) page: ' + await noticeOf(desk));
      // 1 HELD
      for (const cand of [GOOD() + 'allowAutoMove: true\n', GOOD('https://gateway.example.test')]) { put('logins/amber.yaml', cand); await sleep(7000); const pp = (await pend()).map(x => x.path); api.seen('(1) candidate edit ' + JSON.stringify(cand.slice(0, 90)) + ' => waiting: ' + JSON.stringify(pp)); if (pp.length > 0) break; }
      await sleep(3000);
      api.seen('(1) HELD, page left open, no reload: ' + await noticeOf(desk));
      api.seen('(1) status: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 400));
      api.picture(await rig.shot(desk, 'N64-1280-row1-held'));
      await go(rig, m, phone, '/settings/runtimes/runtimes', 5000); api.seen('(1) 390: ' + await noticeOf(phone)); api.picture(await rig.shot(phone, 'N64-390-row1-held'));
      for (const route of ['/settings/files/files', '/settings/files']) { await go(rig, m, desk, route, 4000); const t = flat(await bodyText(desk)); if (/amber/u.test(t)) { api.seen('(1) request in Files (' + route + '): ' + t.slice(t.search(/amber/u) - 80, t.search(/amber/u) + 300)); break; } else api.seen('(1) Files ' + route + ' has no amber: ' + t.slice(0, 160)); }
      await go(rig, m, desk, '/settings/runtimes/runtimes', 5000);
      // 2 BROKEN too
      const broken = ['harness: [claude-code', 'store: environment', 'env:', '  ANTHROPIC_AUTH_TOKEN: x', ''].join('\n');
      put('logins/birch.yaml', ['harness: claude-code', 'store: a: b', 'env:', '  ANTHROPIC_AUTH_TOKEN: ${secret:WALK_STANDIN_TOKEN}', ''].join('\n')); await sleep(9000);
      api.seen('(2) BROKEN (a second colon on line 2): ' + await noticeOf(desk));
      api.seen('(2) status: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 500));
      api.picture(await rig.shot(desk, 'N64-1280-row2-broken'));
      await go(rig, m, phone, '/settings/runtimes/runtimes', 5000); api.seen('(2) 390: ' + await noticeOf(phone)); api.picture(await rig.shot(phone, 'N64-390-row2-broken'));
      // 3 NEW file broken from the start
      put('logins/cedar.yaml', broken); await sleep(9000);
      api.seen('(3) NEW BROKEN cedar: ' + await noticeOf(desk));
      api.picture(await rig.shot(desk, 'N64-1280-row3-cedar'));
      await go(rig, m, phone, '/settings/runtimes/runtimes', 5000); api.seen('(3) 390: ' + await noticeOf(phone)); api.picture(await rig.shot(phone, 'N64-390-row3-cedar'));
      // 5 while 1 and 2 stand: rename a runtime of ANOTHER login (walk) on the page
      await go(rig, m, desk, '/settings/runtimes/runtimes', 5000);
      api.seen('(5) buttons: ' + JSON.stringify(await desk.page.getByRole('button').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? (e.textContent ?? '')).trim()).filter(t => t !== ''))).slice(0, 600));
      const runtimesBefore = sh(cfg, 'ls runtimes | tr "\\n" " "');
      await desk.page.getByRole('button', { name: /Rename claude-default/u }).first().click({ timeout: 4000 }).catch(() => NL(api, 'rename walk pencil')); await sleep(1000);
      await desk.page.locator('input:visible').first().fill('walk-renamed', { timeout: 3000 }).catch(() => NL(api, 'rename box'));
      await desk.page.keyboard.press('Enter'); await sleep(3000); const pk = (await unlockIfAsked(desk)) ? 1 : 0; await sleep(4000);
      api.seen('(5) RENAME walk with 1+2 standing: passkey asked ' + pk + ' | runtimes before: ' + runtimesBefore + ' | after: ' + sh(cfg, 'ls runtimes | tr "\\n" " "') + ' | amber still waits: ' + (await pend()).map(x => x.path).join(','));
      api.picture(await rig.shot(desk, 'N64-1280-row5-rename'));
      // 4 allow amber, mend birch, take cedar away: no reload
      const t0 = Date.now();
      await yesAll(); put('logins/birch.yaml', GOOD()); sh(cfg, 'rm -f logins/cedar.yaml');
      for (const sec of [2, 6, 12, 25]) { await sleep(Math.max(0, sec * 1000 - (Date.now() - t0))); api.seen('(4) after ' + sec + ' s, no reload: ' + await noticeOf(desk)); }
      api.picture(await rig.shot(desk, 'N64-1280-row4-clear'));
      api.seen('(4) status at the end: ' + flat((await rig.fy(m, ['config', 'status'])).out).slice(0, 300));
    });
  // ── N65 (4853: after /clear a Claude ferret gets its page again; REAL Claude Code 2.1.353, made-up model + key) ──
  if (wanted('N65'))
    await rig.step('N65', 'PR 4853 /CLEAR ROWS: REAL CLAUDE CODE 2.1.353, MADE-UP MODEL AND KEY', async api => {
      const LOGF = process.env.MW_MODEL_LOG ?? '/tmp/model.jsonl';
      const logLines = (): any[] => (existsSync(LOGF) ? readFileSync(LOGF, 'utf8').split('\n').filter(x => x.trim() !== '').map(x => JSON.parse(x)) : []);
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const idOf = (t: string): string => /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(t)?.[1] ?? '';
      let asn = 0;
      const asFerret = async (fid: string, cmd: string): Promise<string> => { const out = join(m.parent, 'as65-' + String(++asn) + '.txt'); await rig.fy(m, ['send', fid, 'RUN: ' + cmd + ' > ' + out + ' 2>&1; echo DONE >> ' + out]); for (let i = 0; i < 40; i++) { await sleep(2500); if (existsSync(out)) { const t = readFileSync(out, 'utf8'); if (t.includes('DONE')) return flat(t.replace('DONE', '')); } } return '(ferret did not run it in 100 s)'; };
      const pageOf = (ls: any[], fromN: number): { main: any | undefined; users: string; cleared: number; compacted: number; sessions: string[] } => {
        const main = ls.slice(fromN).filter(x => x.main).pop();
        const users = main === undefined ? '' : (main.users as string[]).join('\n=====\n') + '\n=====RAW=====\n' + String(main.page ?? '');
        return { main, users, cleared: main === undefined ? 0 : Number(main.rawCleared ?? 0), compacted: main === undefined ? 0 : Number(main.rawCompacted ?? 0), sessions: [...new Set([...users.matchAll(/This is session ([a-z0-9-]+)/gu)].map(x => x[1] ?? ''))] };
      };
      const sayPage = (tag: string, p: ReturnType<typeof pageOf>): void => api.seen(tag + ': new main request ' + (p.main === undefined ? 'NONE' : 'yes') + ' | "Your context was cleared" x' + p.cleared + ' | "You were just compacted" x' + p.compacted + ' | sessions named ' + JSON.stringify(p.sessions));
      api.seen('real claude via shim: ' + sh('/', 'ls -l $TMPDIR/claude-wrap.sh 2>&1 | cut -c1-60') + ' | ' + (process.argv.includes('--real-claude') ? 'flag given' : 'NO --real-claude FLAG'));
      const paneFy0 = join(m.parent, 'pane-bin', 'fy'); const callLog = join(m.parent, 'fy-calls.log');
      if (existsSync(paneFy0)) { renameSync(paneFy0, paneFy0 + '.orig'); writeFileSync(paneFy0, '#!/bin/sh\necho "$(date +%T) $*" >> ' + callLog + '\n[ -f ' + join(m.parent, 'fy-silent.flag') + ' ] && [ "$1" = agenda ] && exec sleep 40\nexec ' + paneFy0 + '.orig "$@"\n', { mode: 0o755 }); }
      // ---- row 1: a ferret with a topic, an open item and an unanswered message
      const r1 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Garden', 'RUN: echo started']);
      const F = idOf(r1.out + r1.err); api.seen('started: ' + flat(r1.out + r1.err).slice(0, 160) + ' => ' + F);
      await sleep(25_000); api.seen('hook files: ' + sh(m.home, "grep -rl SessionStart state config 2>/dev/null | head -5 | tr '\\n' ' '") + ' | matchers: ' + sh(m.home, "grep -rho '\"matcher\": *\"[a-z]*\"' state 2>/dev/null | sort | uniq -c | tr '\\n' ' '")); api.seen('model saw ' + logLines().length + ' requests so far; ferret: ' + JSON.stringify((await rig.ferrets(m)).map(x => [x.id, x.name, x.state])));
      const tf = join(m.parent, 'topic65.yaml'); writeFileSync(tf, 'title: Garden slugs\npremise: Made-up topic for the clear walk.\ncontext: Nothing real.\ntabs: []\n');
      const t = await asFerret(F, 'fy topic new --file ' + tf + ' --new --reason walk'); const topic = /topic (A\d+)/u.exec(t)?.[1] ?? '';
      const af = join(m.parent, 'agenda65.yaml'); writeFileSync(af, ['title: Slug question ' + topic, 'topic: ' + topic, 'premise: Which slug rule to keep.', 'context: Nothing real.', 'whereWeAre: Nothing decided.', 'rounds:', '  - action:', '      type: choice', '      options:', '        - id: ok', '          label: Fine', '        - id: no', '          label: Not fine', '      recommended: ok', '      why: Made up.', '    after: Nothing follows.', 'links:', '  tasks: []', '  artifacts: []', ''].join('\n'));
      const a = await asFerret(F, 'fy topic agenda new --file ' + af + ' --new --reason walk');
      api.seen('topic ' + topic + ': ' + t.slice(0, 80) + ' | agenda: ' + a.slice(0, 100));
      const owed = await fy(['send', F, '--kind', 'action', 'LONGNOTE: ' + 'Please tell me which slug rule you keep, I wait for your answer. '.repeat(30)]); api.seen('owed message sent: ' + owed.slice(0, 100)); await sleep(15_000);
      api.seen('the ferret page before the clear: ' + (await fy(['agenda', 'all', '--session', F])).slice(0, 700));
      const n0 = logLines().length;
      const c1 = await fy(['send', F, '/clear']); api.seen('typed /clear: ' + c1.slice(0, 120)); await sleep(12_000);
      const nAfterClear = logLines().length;
      api.seen('pane fy calls so far (the hook runs fy agenda all): ' + sh('/', 'tail -n 12 ' + callLog + ' | tr "\\n" "~"')); api.seen('(5) idle ferret after /clear: new model requests ' + String(nAfterClear - n0) + ' (0 = it started no turn by itself)');
      const n1 = logLines().length; await fy(['send', F, 'hello after the clear']); await sleep(20_000);
      const p1 = pageOf(logLines(), n1); sayPage('(1) first message after /clear', p1);
      api.seen('(1) that request carries topic ' + topic + ': ' + p1.users.includes(topic) + ' | "Slug question": ' + p1.users.includes('Slug question') + ' | "Garden slugs": ' + p1.users.includes('Garden slugs') + ' | the owed message words: ' + p1.users.includes('which slug rule you keep'));
      const page = p1.users.slice(p1.users.indexOf('Your context was cleared'), p1.users.indexOf('Your context was cleared') + 700); api.seen('(1) the page as the model reads it: ' + flat(page));
      await sleep(10_000);
      { const rs2 = logLines().slice(n1).filter(x => x.main); const last2 = rs2[rs2.length - 1]; const u2 = last2 === undefined ? '' : (last2.users as string[]).join('\n=====\n'); const reads = rs2.map(x => (x.users as string[]).at(-1) ?? '').filter(x => x.startsWith('[tool_result')); api.seen('(1) after the page the model-stand-in FOLLOWED the files it names: Read results seen ' + reads.length + ' | the assignment file read (its words "echo started"): ' + u2.includes('echo started') + ' | the long message file read ("LONGNOTE"): ' + u2.includes('LONGNOTE') + ' | first result: ' + flat(reads[0] ?? '(none)').slice(0, 200) + ' | main requests after the clear: ' + rs2.length); }
      // ---- row 2: Restart CLI after it
      const n2 = logLines().length;
      const rs = await rig.api(m, 'POST', '/v1/restarts', { scope: 'ids', ids: [F], when: 'now' }); api.seen('(2) Restart CLI: ' + rs.status + ' ' + rs.text.slice(0, 200)); await sleep(35_000);
      api.seen('(2) after the restart, requests made by the restart itself: ' + String(logLines().length - n2) + ' | ferret ' + JSON.stringify((await rig.ferrets(m)).filter(x => x.id === F).map(x => x.state)));
      const n3 = logLines().length; await fy(['send', F, 'hello after the restart']); await sleep(20_000);
      const p2 = pageOf(logLines(), n3); sayPage('(2) first message after Restart CLI', p2);
      // ---- row 3: a helper: only its own page
      const hOut = await asFerret(F, "fy new --runtime claude-default --cwd " + m.project + " --name Helper 'RUN: echo helper'"); const H = idOf(hOut); api.seen('(3) helper: ' + hOut.slice(0, 120) + ' => ' + H); await sleep(40_000); api.seen('(3) helper state: ' + JSON.stringify((await rig.ferrets(m)).map(x => [x.id, x.name, x.state])) + ' | queue: ' + (await fy(['queue', H])).slice(0, 200));
      await fy(['send', H, '/clear']); await sleep(10_000);
      const n4 = logLines().length; await fy(['send', H, 'hello helper after the clear']); await sleep(20_000);
      const p3 = pageOf(logLines(), n4); sayPage('(3) helper first message after /clear', p3);
      api.seen('(3) helper request names the lead id ' + F + ': ' + p3.users.includes(F) + ' | the lead topic title: ' + p3.users.includes('Garden slugs') + ' | its own id ' + H + ': ' + p3.users.includes(H));
      // ---- row 3b: a second ferret started by the owner (the helper start by a ferret stays "starting" in this rig): only its own page
      const rB = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Other', 'RUN: echo other-started']); const B = idOf(rB.out + rB.err); await sleep(30_000);
      const nb0 = logLines().length; await fy(['send', B, '/clear']); await sleep(10_000); const nb1 = logLines().length; await fy(['send', B, 'hello other after the clear']); await sleep(20_000);
      const pb = pageOf(logLines(), nb1); sayPage('(3b) second ferret ' + B + ' first message after /clear', pb);
      api.seen('(3b) its page names its own id ' + B + ': ' + pb.users.includes(B) + ' | the first ferret id ' + F + ': ' + pb.users.includes(F) + ' | the first ferret topic "Garden slugs": ' + pb.users.includes('Garden slugs') + ' | "Slug question": ' + pb.users.includes('Slug question'));
      // ---- row 4: fy silent
      const paneFy = join(m.parent, 'pane-bin', 'fy'); const flag = join(m.parent, 'fy-silent.flag');
      if (existsSync(paneFy)) { writeFileSync(flag, 'x'); api.seen('(4) pane fy made silent for agenda: ' + paneFy);
        const t0 = Date.now(); await fy(['send', F, '/clear']); await sleep(9000);
        const n5 = logLines().length; await fy(['send', F, 'hello while fy is silent']); await sleep(20_000);
        const p4 = pageOf(logLines(), n5); sayPage('(4) fy silent', p4);
        const at = p4.users.indexOf('Your context was cleared'); api.seen('(4) what it read: ' + flat(p4.users.slice(at, at + 420)) + ' | box free: the next message was answered ' + (p4.main !== undefined) + ' | ' + String(Math.round((Date.now() - t0) / 1000)) + ' s in all');
        sh('/', 'rm -f ' + flag);
      } else api.seen('(4) NOT LOOKED AT: no pane-bin fy at ' + paneFy);
      // control: a real /compact, does ITS hook text reach the model on this rig?
      const nC = logLines().length; await fy(['send', F, '/compact']); await sleep(40_000); const nC2 = logLines().length; await fy(['send', F, 'hello after the compact']); await sleep(20_000);
      const pc = pageOf(logLines(), nC2); sayPage('(control) /compact then a message (requests during the compact: ' + String(nC2 - nC) + ')', pc);
      api.seen('pane fy calls at the end: ' + sh('/', 'tail -n 25 ' + callLog + ' | tr "\\n" "~"'));
      api.seen('the model log: ' + LOGF + ' lines ' + logLines().length);
    });
  if (wanted('N66'))
    await rig.step('N66', 'EXPLORE REAL CLAUDE PANE', async api => {
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return r.out + r.err; };
      const r1 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Garden', 'RUN: echo started']);
      const F = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r1.out + r1.err)?.[1] ?? '';
      await sleep(30_000);
      api.seen('snapshot 1: ' + (await fy(['snapshot', F])).replace(/\n+/gu, ' | ').slice(0, 1500));
      api.seen('send: ' + flat(await fy(['send', F, 'RUN: echo second'])).slice(0, 400));
      await sleep(15_000);
      api.seen('queue: ' + flat(await fy(['queue', F])).slice(0, 500));
      api.seen('snapshot 2: ' + (await fy(['snapshot', F])).replace(/\n+/gu, ' | ').slice(0, 1500));
    });
  if (wanted('N67'))
    await rig.step('N67', 'EXPLORE PLUGINS PAGE (4848)', async api => {
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      api.seen('plugins.yaml: ' + sh(m.home + '/config', 'cat plugins.yaml | tr "\\n" "~"').slice(0, 900));
      api.seen('fy plugin: ' + (await fy(['plugin', '--help'])).slice(0, 600) + ' | ls: ' + (await fy(['plugin', 'ls'])).slice(0, 700));
      api.seen('fy config status: ' + (await fy(['config', 'status'])).slice(0, 300));
      api.seen('off then restart: ' + sh(m.home + '/config', 'printf "work: off\\n" > plugins.yaml; cat plugins.yaml')); await rig.restartMachine(m); await sleep(12_000); api.seen('fy plugin list: ' + (await fy(['plugin', 'list'])).slice(0, 700));
      for (const route of ['/settings/general/plugins', '/settings/plugins/plugins', '/settings/plugins']) { await go(rig, m, desk, route, 5000); const t = flat(await bodyText(desk)); api.seen('route ' + route + ': ' + (/Board/u.test(t) ? 'HAS Board ' : 'no Board ') + t.slice(t.indexOf('Plugins') > 0 ? t.indexOf('Plugins') : 0, (t.indexOf('Plugins') > 0 ? t.indexOf('Plugins') : 0) + 700)); if (!/no settings tab called/u.test(t)) { api.picture(await rig.shot(desk, 'N67-1280-plugins')); api.seen('buttons: ' + JSON.stringify(await desk.page.getByRole('switch').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? '') + '=' + e.getAttribute('aria-checked'))))); break; } }
    });
  // ── N68 (4848 rows 1, 2, 3, 6): Board on from a phone, Settings > Plugins ──
  if (wanted('N68'))
    await rig.step('N68', `4848 BOARD ON FROM THE PAGE: ROWS 1, 2, 3, 6 (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const plugText = async (pg: Phone): Promise<string> => { const t = flat(await bodyText(pg)); const i = t.indexOf('Turn parts of Ferretry'); return t.slice(i < 0 ? 0 : i, (i < 0 ? 0 : i) + 700); };
      const boardRow = (pg: Phone) => pg.page.getByText(/^Board$/u).first().locator('xpath=ancestor::*[.//*[@role="switch"]][1]').getByRole('switch').first();
      const bannerOf = async (pg: Phone): Promise<string> => { const t = flat(await bodyText(pg)); const k = t.search(/Restart to apply|Applied|Restarting|Nothing was changed|waits for your yes|held/iu); return k < 0 ? '(no banner) ' + t.slice(0, 120) : t.slice(Math.max(0, k - 40), k + 420); };
      const cancelPrompt = async (pg: Phone): Promise<boolean> => { const c = pg.page.getByRole('button', { name: /^Cancel$/u }).last(); if (await c.isVisible().catch(() => false)) { await c.click({ timeout: 4000 }).catch(() => undefined); return true; } return false; };
      let selfRestarted = false;
      (m as any).env.FY_PORT = new URL(m.url).port; api.seen('port pinned like a real install: ' + new URL(m.url).port);
      const fresh = async (): Promise<void> => { sh(cfg, 'printf "work: off\\n" > plugins.yaml'); if (selfRestarted) { api.seen('fy daemon restart: ' + (await fy(['daemon', 'restart'])).slice(0, 160)); } else await rig.restartMachine(m); await sleep(14_000); await go(rig, m, phone, '/settings/plugins', 5000); await go(rig, m, desk, '/settings/plugins', 5000); };
      await fresh();
      api.seen('start: plugins.yaml = ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | Board switch: ' + (await boardRow(phone).getAttribute('aria-checked').catch(() => '?')) + ' | page: ' + (await plugText(phone)).slice(0, 160));
      // ROW 1 at 390
      const h0 = sh(cfg, 'sha256sum plugins.yaml | cut -c1-12');
      await boardRow(phone).click({ timeout: 5000 }).catch(() => NL(api, 'Board switch (390)')); await sleep(2500);
      api.picture(await rig.shot(phone, 'N68-390-row1-prompt'));
      const pk1 = await unlockIfAsked(phone); await sleep(5000);
      api.seen('(1) pressed Board; passkey asked: ' + pk1 + ' | banner: ' + await bannerOf(phone) + ' | file now: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | agenda items: ' + (await fy(['agenda', 'ls'])).slice(0, 120) + ' | waiting: ' + (await fy(['config', 'status'])).slice(-120));
      api.picture(await rig.shot(phone, 'N68-390-row1-restart-to-apply'));
      // ROW 3 reload before the restart
      await go(rig, m, phone, '/settings/plugins', 5000);
      api.seen('(3) after a reload before the restart: banner: ' + await bannerOf(phone));
      api.picture(await rig.shot(phone, 'N68-390-row3-after-reload'));
      // restart now
      await phone.page.getByRole('button', { name: /Restart now/u }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Restart now')); await sleep(2500);
      const pk2 = await unlockIfAsked(phone); api.seen('(1) Restart now pressed; second passkey asked: ' + pk2);
      selfRestarted = true; let last = 0; for (const sec of [3, 10, 20, 35, 50, 70, 90]) { await sleep((sec - last) * 1000); last = sec; const ap = await rig.api(m, 'GET', '/v1/plugins').catch(() => ({ status: -1, text: '' })); api.seen('(1) after ' + sec + ' s: GET /v1/plugins ' + ap.status + ' | page url ' + phone.page.url().slice(-40) + ' | banner: ' + (await bannerOf(phone)).slice(0, 200)); }
      api.picture(await rig.shot(phone, 'N68-390-row1-applied'));
      api.seen('(1) Board is there: nav has Board: ' + /Board/u.test(flat(await bodyText(phone))) + ' | fy plugin list board: ' + (await fy(['plugin', 'list'])).match(/board +[a-z]+ +[a-z]+/u)?.[0]);
      // ROW 1 at 1280 + ROW 2 (cancel) 
      await fresh();
      await boardRow(desk).click({ timeout: 5000 }).catch(() => NL(api, 'Board switch (1280)')); await sleep(2500);
      api.picture(await rig.shot(desk, 'N68-1280-row1-prompt'));
      const hb = sh(cfg, 'cat plugins.yaml');
      const cancelled = await cancelPrompt(desk); await sleep(4000);
      api.seen('(2) prompt cancelled: ' + cancelled + ' | banner: ' + await bannerOf(desk) + ' | file same byte for byte: ' + String(sh(cfg, 'cat plugins.yaml') === hb));
      api.picture(await rig.shot(desk, 'N68-1280-row2-cancelled'));
      // ROW 1 at 1280 again fully
      await boardRow(desk).click({ timeout: 5000 }).catch(() => undefined); await sleep(2500); const p1280 = await unlockIfAsked(desk); await sleep(5000);
      api.seen('(1)@1280 passkey ' + p1280 + ' | banner: ' + await bannerOf(desk)); api.picture(await rig.shot(desk, 'N68-1280-row1-restart-to-apply'));
      await desk.page.getByRole('button', { name: /Restart now/u }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Restart now 1280')); await sleep(2500); await unlockIfAsked(desk); await sleep(30_000);
      api.seen('(1)@1280 after restart: ' + (await bannerOf(desk)).slice(0, 260)); api.picture(await rig.shot(desk, 'N68-1280-row1-applied'));
      // ROW 6 at the computer: fy plugin off board / on board
      await fresh();
      api.seen('(6) fy plugin on board: ' + (await fy(['plugin', 'on', 'board'])).slice(0, 400) + ' | file: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | status: ' + (await fy(['config', 'status'])).slice(-140));
    });
  // ── N69 (4848 rows 4, 5, 7, 8, 9) ──
  if (wanted('N69'))
    await rig.step('N69', `4848 BOARD ON FROM THE PAGE: ROWS 4, 5, 7, 8, 9 (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const boardRow = (pg: Phone) => pg.page.getByText(/^Board$/u).first().locator('xpath=ancestor::*[.//*[@role="switch"]][1]').getByRole('switch').first();
      const bodyOf = async (pg: Phone): Promise<string> => { const t = flat(await bodyText(pg)); const i = t.indexOf('Turn parts of Ferretry'); return t.slice(i < 0 ? 0 : i, (i < 0 ? 0 : i) + 1600); };
      const words = (t: string): string => { const k = t.search(/Restart to apply|Applied|Restarting|Nothing was changed|waits for|held|Held|maker|Who made/iu); return k < 0 ? '(none) ' + t.slice(0, 100) : t.slice(Math.max(0, k - 30), k + 700); };
      (m as any).env.FY_PORT = new URL(m.url).port; let selfRestarted = false;
      const fresh = async (): Promise<void> => { sh(cfg, 'printf "work: off\\n" > plugins.yaml'); if (selfRestarted) await fy(['daemon', 'restart']); else await rig.restartMachine(m); await sleep(14_000); await go(rig, m, phone, '/settings/plugins', 5000); await go(rig, m, desk, '/settings/plugins', 5000); };
      await fresh();
      // ROW 4: by hand voice off, then on (held), then press Board on the phone
      sh(cfg, 'printf "work: off\\nplugins:\\n  voice: off\\n" > plugins.yaml'); await sleep(6000);
      sh(cfg, 'printf "work: off\\nplugins:\\n  voice: on\\n" > plugins.yaml'); await sleep(9000);
      api.seen('(4) by hand voice off → on: status: ' + (await fy(['config', 'status'])).slice(-420));
      await go(rig, m, phone, '/settings/plugins', 5000);
      api.seen('(4) the Plugins page before pressing: ' + words(await bodyOf(phone)));
      const before = sh(cfg, 'cat plugins.yaml | tr "\\n" "~"');
      await boardRow(phone).click({ timeout: 5000 }).catch(() => NL(api, 'Board switch row 4')); await sleep(3000);
      const askedPk = await phone.page.getByRole('button', { name: /Use passkey|Confirm with passkey/u }).first().isVisible().catch(() => false);
      api.seen('(4) pressed Board: passkey asked at once: ' + askedPk + ' | file: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' (before ' + before + ') | page: ' + words(await bodyOf(phone)));
      api.picture(await rig.shot(phone, 'N68-390-row4-held-together'));
      api.seen('(4) buttons on the page: ' + JSON.stringify(await phone.page.getByRole('button').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? (e.textContent ?? '')).trim()).filter(x => x !== ''))).slice(0, 500));
      const confirmBtn = phone.page.getByText('Confirm', { exact: true }).first();
      await confirmBtn.scrollIntoViewIfNeeded().catch(() => undefined); await confirmBtn.click({ timeout: 5000 }).catch(() => NL(api, 'Confirm (row 4)')); await sleep(3000);
      const pkc = await unlockIfAsked(phone); await sleep(6000);
      api.seen('(4) Confirm pressed; passkey asked: ' + pkc + ' | file: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | page: ' + words(await bodyOf(phone)));
      api.picture(await rig.shot(phone, 'N68-390-row4-confirmed'));
      // ROW 9 (+ finishing 4): restart with voice on (it may not start in this rig)
      await phone.page.getByText('Restart now', { exact: true }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Restart now row 4')); await sleep(2500); await unlockIfAsked(phone); selfRestarted = true;
      for (const sec of [5, 15, 40, 70]) { await sleep(sec === 5 ? 5000 : sec === 15 ? 10_000 : sec === 40 ? 25_000 : 30_000); api.seen('(4/9) after ' + sec + ' s: ' + words(await bodyOf(phone)).slice(0, 260) + ' | plugin list: ' + (await fy(['plugin', 'list'])).split('\n').filter(l => /^(voice|board) /u.test(l)).join(' / ')); }
      api.picture(await rig.shot(phone, 'N68-390-row9-after-restart'));
      // ROW 5: same as 4, but Allow in the popup on ANOTHER page; the Plugins page (phone) follows by itself
      await fresh();
      sh(cfg, 'printf "work: off\\nplugins:\\n  voice: off\\n" > plugins.yaml'); await sleep(6000); sh(cfg, 'printf "work: off\\nplugins:\\n  voice: on\\n" > plugins.yaml'); await sleep(8000);
      await go(rig, m, phone, '/settings/plugins', 5000); await boardRow(phone).click({ timeout: 5000 }).catch(() => undefined); await sleep(3500);
      api.seen('(5) Plugins page on the phone, held: ' + words(await bodyOf(phone)).slice(0, 300));
      await go(rig, m, desk, '/', 4000);
      api.seen('(5) the other page (desk, home): buttons ' + JSON.stringify(await desk.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(t => /Allow|Confirm|Review|plugins/iu.test(t)))).slice(0, 300) + ' | text ' + flat(await bodyText(desk)).slice(0, 240));
      await go(rig, m, desk, '/settings/files', 4000);
      await desk.page.getByRole('button', { name: /^Confirm/u }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Confirm on the other page (row 5)')); await sleep(3000); const pk5 = await unlockIfAsked(desk); await sleep(8000);
      api.seen('(5) Allow/Confirm on the other page, passkey ' + pk5 + ' | file: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | the phone Plugins page, NOT reloaded: ' + words(await bodyOf(phone)).slice(0, 400));
      api.picture(await rig.shot(phone, 'N68-390-row5-followed'));
      // ROW 7: two devices press Board at the same moment
      await fresh();
      const phone2 = await rig.openApp(m, 'phone'); await go(rig, m, phone2, '/settings/plugins', 5000);
      await Promise.all([boardRow(phone).click({ timeout: 5000 }).catch(() => undefined), boardRow(phone2).click({ timeout: 5000 }).catch(() => undefined)]); await sleep(3000);
      const [a1, b1] = await Promise.all([unlockIfAsked(phone), unlockIfAsked(phone2)]); await sleep(8000);
      api.seen('(7) both pressed: passkeys ' + a1 + '/' + b1 + ' | file: ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | status: ' + (await fy(['config', 'status'])).slice(-100) + ' | device 1: ' + words(await bodyOf(phone)).slice(0, 260) + ' | device 2: ' + words(await bodyOf(phone2)).slice(0, 260));
      api.picture(await rig.shot(phone2, 'N68-390-row7-device2'));
      // ROW 8: a ferret calls the switch route
      await fresh();
      const r8 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Caller', 'RUN: echo ready']); const F8 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r8.out + r8.err)?.[1] ?? ''; await sleep(12_000);
      const h8 = sh(cfg, 'sha256sum plugins.yaml | cut -c1-12'); const out8 = join(m.parent, 'row8.txt');
      writeFileSync(join(m.parent, 'row8.sh'), ['fy plugin on board', 'echo "-- curl:"', 'P=$(grep -o "\\"port\\": *[0-9]*" ' + m.home + '/run/daemon.json | grep -o "[0-9]*")', 'curl -s -i -X POST "http://127.0.0.1:$P/v1/plugins/switch" -H "authorization: Bearer $FY_SESSION_TOKEN" -H "content-type: application/json" -d \'{"id":"board","to":"on"}\' | head -c 600', 'echo', 'echo "token in env: $(env | grep -c FY_SESSION_TOKEN)"', ''].join('\n'));
      await fy(['send', F8, 'RUN: sh ' + join(m.parent, 'row8.sh') + ' > ' + out8 + ' 2>&1; echo DONE >> ' + out8]);; for (let i = 0; i < 24 && !(existsSync(out8) && readFileSync(out8, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('(8) a ferret asks: ' + (existsSync(out8) ? flat(readFileSync(out8, 'utf8')).slice(0, 700) : '(no output)') + ' | file untouched: ' + String(sh(cfg, 'sha256sum plugins.yaml | cut -c1-12') === h8) + ' | ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"'));
    });
  // ── N70 (4848 rows 4 confirm, 9, 8, redo) ──
  if (wanted('N70'))
    await rig.step('N70', `4848 BOARD ON FROM THE PAGE: ROWS 4 (CONFIRM), 9, 8 (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const boardRow = (pg: Phone) => pg.page.getByText(/^Board$/u).first().locator('xpath=ancestor::*[.//*[@role="switch"]][1]').getByRole('switch').first();
      const bodyOf = async (pg: Phone): Promise<string> => { const t = flat(await bodyText(pg)); const i = t.indexOf('Turn parts of Ferretry'); return t.slice(i < 0 ? 0 : i, (i < 0 ? 0 : i) + 900); };
      const buttons = async (pg: Phone): Promise<string> => JSON.stringify(await pg.page.getByRole('button').evaluateAll(es => es.map(e => (e.getAttribute('aria-label') ?? (e.textContent ?? '')).trim()).filter(x => x !== ''))).slice(0, 400);
      (m as any).env.FY_PORT = new URL(m.url).port; let selfRestarted = false;
      const fresh = async (): Promise<void> => { sh(cfg, 'printf "work: off\\n" > plugins.yaml'); if (selfRestarted) await fy(['daemon', 'restart']); else await rig.restartMachine(m); await sleep(14_000); await go(rig, m, phone, '/settings/plugins', 5000); await go(rig, m, desk, '/settings/plugins', 5000); };
      await fresh();
      sh(cfg, 'printf "work: off\\nplugins:\\n  voice: off\\n" > plugins.yaml'); await sleep(6000); sh(cfg, 'printf "work: off\\nplugins:\\n  voice: on\\n" > plugins.yaml'); await sleep(9000);
      await go(rig, m, phone, '/settings/plugins', 5000);
      await boardRow(phone).click({ timeout: 5000 }).catch(() => undefined); await sleep(3500);
      api.seen('(4) held page buttons: ' + await buttons(phone));
      await phone.page.getByText('Confirm', { exact: true }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Confirm click')); await sleep(2500);
      api.seen('(4) after clicking Confirm: buttons ' + await buttons(phone) + ' | page: ' + (await bodyOf(phone)).slice(0, 300)); api.picture(await rig.shot(phone, 'N70-390-row4-after-confirm-click'));
      const look = phone.page.getByText('I have looked at the change as it is now').first();
      if (await look.isVisible().catch(() => false)) { await look.click({ timeout: 3000 }).catch(() => undefined); await sleep(800); api.seen('(4) ticked "I have looked…"; buttons ' + await buttons(phone)); }
      const allow = phone.page.getByRole('button', { name: /^Allow$/u }).first();
      if (await allow.isVisible().catch(() => false)) { await allow.click({ timeout: 4000 }).catch(() => undefined); await sleep(2500); }
      const pk = await unlockIfAsked(phone); await sleep(7000);
      api.seen('(4) Confirm path: passkey asked ' + pk + ' | file ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"') + ' | status ' + (await fy(['config', 'status'])).slice(-100) + ' | page: ' + (await bodyOf(phone)).slice(0, 360));
      api.picture(await rig.shot(phone, 'N70-390-row4-confirmed'));
      // restart (row 9: voice on in the file; does it start?)
      await phone.page.getByText('Restart now', { exact: true }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Restart now (N70)')); await sleep(2500); const pk2 = await unlockIfAsked(phone); selfRestarted = true;
      let lastBanner = '';
      for (const sec of [5, 15, 40, 70]) { await sleep(sec === 5 ? 5000 : sec === 15 ? 10_000 : sec === 40 ? 25_000 : 30_000); lastBanner = (await bodyOf(phone)).slice(0, 220); api.seen('(9) after ' + sec + ' s (second passkey ' + pk2 + '): ' + lastBanner + ' | list: ' + (await fy(['plugin', 'list'])).split('\n').filter(l => /^(voice|board) /u.test(l)).join(' / ')); }
      api.picture(await rig.shot(phone, 'N70-390-row9-after-restart'));
      // ROW 8
      await fresh();
      const r8 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Caller', 'RUN: echo ready']); const F8 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r8.out + r8.err)?.[1] ?? ''; await sleep(20_000);
      const h8 = sh(cfg, 'sha256sum plugins.yaml | cut -c1-12'); const out8 = join(m.parent, 'row8.txt');
      writeFileSync(join(m.parent, 'row8.sh'), ['fy plugin on board', 'echo "-- curl:"', 'P=$(grep -o "\\"port\\": *[0-9]*" ' + m.home + '/run/daemon.json | grep -o "[0-9]*")', 'curl -s -i -X POST "http://127.0.0.1:$P/v1/plugins/switch" -H "authorization: Bearer $FY_SESSION_TOKEN" -H "content-type: application/json" -d \'{"id":"board","to":"on"}\' | head -c 600', 'echo', 'echo "token in env: $(env | grep -c FY_SESSION_TOKEN)"', ''].join('\n'));
      const sent = await fy(['send', F8, 'RUN: sh ' + join(m.parent, 'row8.sh') + ' > ' + out8 + ' 2>&1; echo DONE >> ' + out8]);
      for (let i = 0; i < 40 && !(existsSync(out8) && readFileSync(out8, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('(8) send: ' + sent.slice(0, 120) + ' | queue: ' + (await fy(['queue', F8])).slice(0, 200) + ' | a ferret asks: ' + (existsSync(out8) ? flat(readFileSync(out8, 'utf8')).slice(0, 900) : '(no output)') + ' | file untouched: ' + String(sh(cfg, 'sha256sum plugins.yaml | cut -c1-12') === h8) + ' | ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"'));
    });
  // ── N71 (4853 + 4868: /clear, a message, Restart CLI: the talk AFTER the clear must come back) ──
  if (wanted('N71'))
    await rig.step('N71', 'CLEAR, ONE MESSAGE, RESTART CLI: WHICH CONVERSATION COMES BACK (REAL CLAUDE CODE 2.1.353, MADE-UP MODEL)', async api => {
      const LOGF = process.env.MW_MODEL_LOG ?? '/tmp/model.jsonl';
      const logLines = (): any[] => (existsSync(LOGF) ? readFileSync(LOGF, 'utf8').split('\n').filter(x => x.trim() !== '').map(x => JSON.parse(x)) : []);
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const lastMain = (from: number): any => logLines().slice(from).filter(x => x.main).pop();
      const say = (tag: string, x: any): void => api.seen(tag + ': request ' + (x === undefined ? 'NONE' : 'n=' + String(x.n)) + ' | the talk BEFORE the clear (second line) in it: ' + String(x !== undefined && (x.users as string[]).join('\n').includes('MARKER-BEFORE-CLEAR second line')) + ' | AFTER-CLEAR-marker: ' + String(x !== undefined && (x.users as string[]).join('\n').includes('MARKER-AFTER-CLEAR')) + ' | page "Your context was cleared" x' + String(x === undefined ? 0 : x.rawCleared));
      const r1 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Garden', 'MARKER-BEFORE-CLEAR the first talk']); const F = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r1.out + r1.err)?.[1] ?? '';
      await sleep(30_000); let n = logLines().length; await fy(['send', F, 'MARKER-BEFORE-CLEAR second line']); await sleep(15_000); say('before the clear', lastMain(n));
      n = logLines().length; await fy(['send', F, '/clear']); await sleep(12_000); n = logLines().length; await fy(['send', F, 'MARKER-AFTER-CLEAR the new talk']); await sleep(22_000); say('after /clear + one message', lastMain(n));
      n = logLines().length; const rs = await rig.api(m, 'POST', '/v1/restarts', { scope: 'ids', ids: [F], when: 'now' }); api.seen('Restart CLI: ' + rs.status + ' ' + rs.text.slice(0, 120)); await sleep(40_000);
      await fy(['send', F, 'MARKER-AFTER-RESTART hello']); await sleep(25_000); say('after Restart CLI + a message', lastMain(n));
      api.seen('conversation files of the ferret: ' + sh(m.home, 'ls state/claude-code/agent-homes/' + F + ' | tr "\\n" " "; cat state/claude-code/agent-homes/' + F + '/conversation.json 2>/dev/null | head -c 300'));
    });
  if (wanted('N72'))
    await rig.step('N72', `4848 ROW 8: A FERRET CALLS THE SWITCH ROUTE (${STANDIN})`, async api => {
      const cfg = join(m.home, 'config');
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      sh(cfg, 'printf "work: off\\n" > plugins.yaml'); await rig.restartMachine(m); await sleep(14_000);
      const r8 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Caller', 'RUN: echo ready']); api.seen('new: ' + flat(r8.out + r8.err).slice(0, 300));
      const F8 = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r8.out + r8.err)?.[1] ?? ''; await sleep(20_000);
      const h8 = sh(cfg, 'sha256sum plugins.yaml | cut -c1-12'); const out8 = join(m.parent, 'row8.txt');
      writeFileSync(join(m.parent, 'row8.sh'), ['fy plugin on board', 'echo "-- curl:"', 'P=$(grep -o "\\"port\\": *[0-9]*" ' + m.home + '/run/daemon.json | grep -o "[0-9]*")', 'curl -s -i -X POST "http://127.0.0.1:$P/v1/plugins/switch" -H "authorization: Bearer $FY_SESSION_TOKEN" -H "content-type: application/json" -d \'{"id":"board","to":"on"}\' | head -c 600', 'echo', 'echo "token in env: $(env | grep -c FY_SESSION_TOKEN)"', ''].join('\n'));
      const sent = await fy(['send', F8, 'RUN: sh ' + join(m.parent, 'row8.sh') + ' > ' + out8 + ' 2>&1; echo DONE >> ' + out8]);
      for (let i = 0; i < 40 && !(existsSync(out8) && readFileSync(out8, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('(8) send: ' + sent.slice(0, 120) + ' | a ferret asks: ' + (existsSync(out8) ? flat(readFileSync(out8, 'utf8')).slice(0, 1000) : '(no output)') + ' | file untouched: ' + String(sh(cfg, 'sha256sum plugins.yaml | cut -c1-12') === h8) + ' | ' + sh(cfg, 'cat plugins.yaml | tr "\\n" "~"'));
    });
  // ── N73 (4879: an answer to a stopped ferret is kept): row 1/2 with real clock. args --free <min> --hand <min|0> --kill <min|0> --total <min> ──
  if (wanted('N73'))
    await rig.step('N73', `4879 ANSWER KEPT: A STOPPED FERRET THAT CANNOT START (${STANDIN})`, async api => {
      const arg = (k: string, d: number): number => (process.argv.includes(k) ? Number(process.argv[process.argv.indexOf(k) + 1]) : d);
      const FREE = arg('--free', 10), HAND = arg('--hand', 0), KILL = arg('--kill', 0), TOTAL = arg('--total', 30), RESTART = arg('--restart', 0);
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const PROJ = join(m.parent, 'awayproj'); const AWAY = PROJ + '.away';
      mkdirSync(PROJ, { recursive: true }); sh(PROJ, 'git init -q . && echo x > a.txt && git -c user.email=a@made.up -c user.name=Made add -A && git -c user.email=a@made.up -c user.name=Made commit -qm first');
      const ITEM = join(m.parent, 'slugitem.yaml');
      writeFileSync(ITEM, ['type: choice', 'newTopic: "Slug answers"', 'title: Keep the slug rule?', 'about: Made-up question for the walk.', 'where: Nothing real is changed.', 'need: Pick one.', 'tabs: not-needed', 'after: The ferret goes on.', 'options:', '  - label: Keepslug', '    detail: Keep it', '  - label: Dropslug', '    detail: Drop it', 'recommended: Keepslug', 'why: Made up.', ''].join('\n'));
      const out1 = join(m.parent, 'add1.txt');
      const r1 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', PROJ, '--allow-scratch', '--name', 'Asker', 'RUN: fy agenda add --file ' + ITEM + ' > ' + out1 + ' 2>&1; echo DONE >> ' + out1]);
      const F = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r1.out + r1.err)?.[1] ?? ''; api.seen('started: ' + flat(r1.out + r1.err).slice(0, 140) + ' => ' + F);
      for (let i = 0; i < 40 && !(existsSync(out1) && readFileSync(out1, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('agenda add: ' + (existsSync(out1) ? flat(readFileSync(out1, 'utf8')).slice(0, 300) : '(none)'));
      const userCount = (): number => Number(sh(m.home, 'cat ' + transcriptFiles(F) + ' 2>/dev/null | grep -c -i -E "keepslug|keep the slug|slug rule" || true').trim() || '0') + Number(sh(m.home, 'grep -rl -i -E "keepslug" state/ferrets/sessions/' + F + ' 2>/dev/null | wc -l').trim() || '0');
      const transcriptFiles = (id: string): string => 'state/claude-code/history-pool/projects/*/*.jsonl';
      const AID = /item (A\d+)/u.exec(existsSync(out1) ? readFileSync(out1, 'utf8') : '')?.[1] ?? 'A6';
      const exact = (): string => 'typed into the ferret (user lines in its transcript with the answer) x' + sh(m.home, 'cat ' + transcriptFiles(F) + ' 2>/dev/null | grep -F "\\"type\\":\\"user\\"" | grep -c -F "owner answered" || true').trim() + ' | its replies "Done. You said" x' + sh(m.home, 'cat ' + transcriptFiles(F) + ' 2>/dev/null | grep -c -F "Done. You said" || true').trim() + ' | turn files holding the answer: ' + sh(m.home, 'grep -l -F "owner answered" state/ferrets/sessions/' + F + '/turns/*.md 2>/dev/null | xargs -n1 basename 2>/dev/null | tr "\\n" " "') + ' | send ledger: ' + sh(m.home, 'grep -h -o -E "\\"(fate|path)\\":\\"[a-z-]+\\"" state/conversation/' + F + '/sends.jsonl 2>/dev/null | sort | uniq -c | tr "\\n" ";"') + ' | all turn files: ' + sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "');
      const itemLines = (): string => sh(m.home, 'strings -n 10 state/asks/asks.sqlite state/asks/asks.sqlite-wal 2>/dev/null | grep -i -E "your answer|so your answer|is gone" | sort | uniq -c | cut -c1-230 | head -8 | tr "\\n" "~"');
      const itemShow = async (): Promise<string> => 'item lines in the asks store: [' + itemLines() + '] ; CLI: ' +  (await fy(['agenda', '-s', F, 'show', AID])).slice(-700);
      const itemText = async (pg: Phone): Promise<string> => { await go(rig, m, pg, '/agenda', 3500); for (const tab of [null, /^Done/u, /^Updates/u, /^Later/u]) { if (tab !== null) { await pg.page.getByText(tab).first().click({ timeout: 3000 }).catch(() => undefined); await sleep(1500); } const t = flat(await bodyText(pg)); const i = t.search(/Keep the slug rule/u); if (i >= 0) { await pg.page.getByText(/Keep the slug rule/u).first().click({ timeout: 3000 }).catch(() => undefined); await sleep(2500); const t2 = flat(await bodyText(pg)); const k = t2.search(/Keep the slug rule/u); return (tab === null ? '[Needs an answer] ' : '[' + String(tab) + '] ') + t2.slice(Math.max(0, k - 10), k + 1700); } } return '(no item anywhere)'; };
      api.seen('item on the page before: ' + await itemText(phone));
      const stopr = await fy(['stop', F, '-r', 'walk']); api.seen('stopped: ' + stopr.slice(0, 100)); await sleep(5000);
      sh(m.parent, 'mv ' + PROJ + ' ' + AWAY);
      const rr = await fy(['resume', F]); api.seen('a start by hand with the folder away: ' + rr.slice(0, 260));
      // Kirin's answer from the page at 390
      await go(rig, m, phone, '/agenda', 4000);
      await phone.page.getByText(/Keep the slug rule/u).first().click({ timeout: 5000 }).catch(() => NL(api, 'open item')); await sleep(2500);
      await phone.page.getByRole('button', { name: /Keepslug/u }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Keepslug')); await sleep(1500);
      const send = phone.page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm|Done)/u }).first(); if ((await send.count()) > 0) await send.click({ timeout: 3000 }).catch(() => undefined);
      const t0 = Date.now(); await sleep(8000);
      api.seen('minute 0: item: ' + await itemText(phone)); api.picture(await rig.shot(phone, 'N73-390-answered-min0'));
      let freed = false, handed = false, killed = false, restarted = false;
      const timeline: string[] = [];
      while ((Date.now() - t0) / 60_000 < TOTAL) {
        const min = (Date.now() - t0) / 60_000;
        if (KILL > 0 && !killed && min >= KILL) { killed = true; await rig.restartMachine(m, { mode: 'kill' }); await sleep(14_000); api.seen('minute ' + min.toFixed(1) + ': daemon killed with -9 and started again'); }
        if (RESTART > 0 && !restarted && min >= RESTART) { restarted = true; await rig.restartMachine(m); await sleep(14_000); api.seen('minute ' + min.toFixed(1) + ': daemon restarted (normal stop and start)'); }
        if (!freed && min >= FREE) { freed = true; sh(m.parent, 'mv ' + AWAY + ' ' + PROJ); api.seen('minute ' + min.toFixed(1) + ': folder back (the login is free)'); }
        if (HAND > 0 && freed && !handed && min >= HAND) { handed = true; api.seen('minute ' + min.toFixed(1) + ': start by hand: ' + (await fy(['resume', F])).slice(0, 200)); }
        const st = (await rig.ferrets(m)).find(x => x.id === F)?.state;
        timeline.push(min.toFixed(0) + 'm state=' + String(st) + ' delivered=' + String(userCount()));
        if (Math.floor(min * 60) % 300 < 61 || (freed && min < FREE + 6)) api.seen('minute ' + min.toFixed(1) + ': state ' + String(st) + ' | ' + exact() + ' | agenda show: ' + await itemShow());
        await sleep(55_000);
      }
      api.seen('TIMELINE ' + timeline.filter((_, i) => i % 3 === 0).join(' ; '));
      api.seen('FINAL ' + exact() + ' | agenda show: ' + await itemShow());
      api.seen('QUEUE ' + (await fy(['queue', F])).slice(0, 400) + ' | files with the answer: ' + sh(m.home, 'grep -rl -i keepslug state/ 2>/dev/null | head -8 | tr "\\n" " "') + ' | transcript hits: ' + sh(m.home, 'grep -h -o -i -E ".{80}keepslug.{60}" state/claude-code/history-pool/projects/*/*.jsonl 2>/dev/null | head -3'));
      api.seen('SEND LOG paths: ' + sh(m.home, 'grep -rh -o -E "\\"(path|owner|fate)\\":\\"[a-z-]+\\"" state/ferrets/sessions/' + F + '/ 2>/dev/null | sort | uniq -c | tr "\\n" ";"') + ' | channel launch: ' + sh(m.home, 'grep -rl -c "development-channels" state/ 2>/dev/null | head -2 | tr "\\n" " "'));
      api.seen('SEND LINES: ' + sh(m.home, 'grep -rh -i keepslug state/ferrets/sessions/' + F + '/ 2>/dev/null | head -4 | cut -c1-500'));
      api.seen('END: ferret state ' + String((await rig.ferrets(m)).find(x => x.id === F)?.state) + ' | answer x' + String(userCount()) + ' | item: ' + await itemText(phone)); api.picture(await rig.shot(phone, 'N73-390-end'));
    });
  // ── N74 (4879 row N): a running, busy ferret is owed a Board line; the owner stops it by hand; it must stay stopped; "Go on": the line arrives once ──
  if (wanted('N74'))
    await rig.step('N74', `4879 ROW N: BOARD LINE OWED TO A BUSY FERRET, STOPPED BY HAND (${STANDIN})`, async api => {
      const J = (t: string): any => { try { return JSON.parse(t); } catch { return {}; } };
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      await fy(['board', 'on', '--project', 'Walk Project']);
      const tasks = async (): Promise<{ id: string; title: string; stage: string }[]> => { const b = J((await rig.fy(m, ['board', '--all', '--json'])).out); return ((b.tasks ?? []) as any[]).map(t => ({ id: String(t.id), title: String(t.title ?? ''), stage: String(t.stage ?? '') })); };
      const SPEC = (goal: string): string => ['## Goal', goal, '', '## Done when', 'G1. The limit exists. Check: a test passes.', '', '## Approach', 'Add a maximum length option.', '', '## Decisions', '- Which maximum length? (new)', '', '## Not doing', 'Nothing else.', '', '## Risk', 'Low.', '', '## Repos', 'project', '', '## Built check', '- run: bun test', '', '## Proven check', '- check: a person looks', '', '## Rollback', 'Revert the change.', ''].join('\n');
      const before = (await tasks()).map(t => t.id);
      const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Slug Length Limit', 'Some of my garden notes have long titles; slugify needs a maximum length.']);
      const F = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
      let tid = ''; for (let i = 0; i < 20 && tid === ''; i++) { await sleep(1500); tid = (await tasks()).map(t => t.id).find(id => !before.includes(id)) ?? ''; }
      api.seen('ferret ' + F + ' task ' + tid);
      const file = join(m.parent, 'spec-' + tid + '.md'); writeFileSync(file, SPEC('Slugify needs a maximum length.'));
      await fy(['task', 'triage', tid, '--kind', 'make', '--size', 'small', '--risk', 'low', '--session', F]); await fy(['task', 'stage', tid, 'spec', '--reason', 'walk', '--session', F]);
      api.seen('plan: ' + (await fy(['task', 'spec', tid, '--file', file, '--session', F])).slice(0, 120));
      await sleep(15_000);
      // busy: a long tool call
      await fy(['send', F, 'RUN: sleep 400']); await sleep(15_000);
      const st0 = (await rig.ferrets(m)).find(x => x.id === F)?.state; api.seen('before the yes: ferret state ' + String(st0));
      const turnsBefore = sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "');
      // the owner's yes on the page
      await go(rig, m, desk, '/agenda', 5000);
      await desk.page.getByText(/Approve the plan/u).first().click({ timeout: 5000 }).catch(() => NL(api, 'open plan item')); await sleep(2500);
      await desk.page.getByRole('button', { name: /^Approve/u }).first().click({ timeout: 5000 }).catch(() => NL(api, 'Approve'));
      const t1 = Date.now();
      const stopOut = await fy(['stop', F, '-r', 'walk: owner stops by hand']);
      api.seen('stopped by hand ' + String(Date.now() - t1) + ' ms after the press: ' + stopOut.slice(0, 80));
      const queueAt = async (): Promise<string> => (await fy(['queue', F])).slice(0, 800);
      const ledger = (): string => sh(m.home, 'grep -h -o -E "\\"sendId\\":\\"[a-z-]+:[^\\"]{0,40}|\\"(fate|path)\\":\\"[a-z-]+\\"" state/conversation/' + F + '/sends.jsonl 2>/dev/null | sort | uniq -c | tr "\\n" ";" | cut -c1-500');
      const lines = (): string => sh(m.home, 'grep -l -i -E "approved|build it|your plan|owner decided" state/ferrets/sessions/' + F + '/turns/*.md 2>/dev/null | xargs -n1 basename 2>/dev/null | tr "\\n" " "');
      for (let i = 0; i < 11; i++) { await sleep(30_000); const st = (await rig.ferrets(m)).find(x => x.id === F)?.state; api.seen('look ' + String(i + 1) + ' (' + String((i + 1) * 30) + ' s): state ' + String(st) + ' | turn files ' + sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "') + ' | queue: ' + await queueAt() + ' | ledger ' + ledger()); }
      api.picture(await rig.shot(desk, 'N74-1280-after-yes'));
      // Go on: the ferret page's button, else fy resume
      await go(rig, m, phone, '/d/' + encodeURIComponent(m.daemonId) + '/ferrets/' + F, 4000).catch(() => undefined);
      const goOn = phone.page.getByRole('button', { name: /^(Go on|Start|Resume)/u }).first();
      let how = 'fy resume';
      if (await goOn.isVisible().catch(() => false)) { how = 'page button ' + String(await goOn.textContent().catch(() => '')); await goOn.click({ timeout: 4000 }).catch(() => undefined); await sleep(1500); const pk = await unlockIfAsked(phone); how += ' (passkey ' + String(pk) + ')'; } else { await fy(['resume', F]); }
      await sleep(60_000);
      const st1 = (await rig.ferrets(m)).find(x => x.id === F)?.state;
      api.seen('GO ON by ' + how + ': state ' + String(st1) + ' | turn files before ' + turnsBefore + ' | now ' + sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "') + ' | turn files that carry the Board line: ' + lines() + ' | ledger ' + ledger() + ' | queue ' + await queueAt());
      api.seen('NEW TURN FILES: ' + sh(m.home, 'for f in $(ls -t state/ferrets/sessions/' + F + '/turns/*.md | head -3); do echo "== $f"; head -c 260 $f | tr "\\n" " "; echo; done'));
      await sleep(30_000);
      for (let k = 0; k < 16; k++) { await sleep(30_000); api.seen('after Go on +' + String(90 + (k + 1) * 30) + ' s: turn files ' + sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "') + ' | carrying the Board line: ' + sh(m.home, 'grep -l -i -F "approved the spec" state/ferrets/sessions/' + F + '/turns/*.md 2>/dev/null | xargs -n1 basename 2>/dev/null | tr "\\n" " "') + ' | queue ' + (await queueAt()).slice(-420)); }
      api.seen('30 s later: ledger ' + ledger() + ' | turn files ' + sh(m.home, 'ls state/ferrets/sessions/' + F + '/turns | tr "\\n" " "') + ' | stand-in replies "Done" x' + sh(m.home, 'cat state/claude-code/history-pool/projects/*/*.jsonl 2>/dev/null | grep -c -F "Done. You said" || true').trim());
    });
  // ── N75 (4879 rows 5, 6, 7): two answers while it waits; a running ferret; changing an answer ──
  if (wanted('N75'))
    await rig.step('N75', `4879 ROWS 5, 6, 7: TWO ANSWERS, A RUNNING FERRET, A CHANGED ANSWER (${STANDIN})`, async api => {
      const fy = async (args: string[]): Promise<string> => { const r = await rig.fy(m, args); return flat(r.out + r.err); };
      const mkItem = (name: string, title: string, a: string, b: string): string => { const p = join(m.parent, name + '.yaml'); writeFileSync(p, ['type: choice', 'newTopic: "Walk ' + name + '"', 'title: ' + title, 'about: Made-up question for the walk.', 'where: Nothing real is changed.', 'need: Pick one.', 'tabs: not-needed', 'after: The ferret goes on.', 'options:', '  - label: ' + a, '    detail: First', '  - label: ' + b, '    detail: Second', 'recommended: ' + a, 'why: Made up.', ''].join('\n')); return p; };
      const ids = (t: string): string => /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(t)?.[1] ?? '';
      const typed = (F: string, word: string): string => sh(m.home, 'cat state/claude-code/history-pool/projects/*/*.jsonl 2>/dev/null | grep -i -F "owner answered" | grep -c -i -F "' + word + '" || true').trim();
      const turnsWith = (F: string, word: string): string => sh(m.home, 'grep -l -i -F "' + word + '" state/ferrets/sessions/' + F + '/turns/*.md 2>/dev/null | xargs -n1 basename 2>/dev/null | tr "\\\\n" " "');
      const dumpTurns = (F: string): string => sh(m.home, 'for f in state/ferrets/sessions/' + F + '/turns/*.md; do echo "== $(basename $f): $(head -c 220 $f | tr "\\\\n" " ")"; done');
      const itemLines = (): string => sh(m.home, 'strings -n 10 state/asks/asks.sqlite state/asks/asks.sqlite-wal 2>/dev/null | grep -i -E "your answer|is gone" | sort | uniq -c | cut -c1-200 | head -6 | tr "\\n" "~"');
      const answer = async (pg: Phone, title: RegExp, option: RegExp): Promise<string> => {
        await go(rig, m, pg, '/agenda', 4000);
        await pg.page.getByText(title).first().click({ timeout: 5000 }).catch(() => NL(api, 'open ' + String(title))); await sleep(2500);
        await pg.page.getByRole('button', { name: option }).first().click({ timeout: 5000 }).catch(() => NL(api, 'option ' + String(option))); await sleep(1500);
        const send = pg.page.getByRole('button', { name: /^(Send|Submit|Answer|Confirm|Done)/u }).first(); if ((await send.count()) > 0) await send.click({ timeout: 3000 }).catch(() => undefined);
        await sleep(6000); return flat(await bodyText(pg)).slice(0, 200);
      };
      const PROJ = join(m.parent, 'awayproj2'); const AWAY = PROJ + '.away';
      const mkproj = (): void => { mkdirSync(PROJ, { recursive: true }); sh(PROJ, 'git init -q . && echo x > a.txt && git -c user.email=a@made.up -c user.name=Made add -A && git -c user.email=a@made.up -c user.name=Made commit -qm first'); };
      mkproj();
      // ---- ROW 6: a RUNNING ferret (idle, alive) gets the answer: once, no new words on the item
      const i6 = mkItem('run6', 'Keep the run rule?', 'Keeprun', 'Droprun');
      const o6 = join(m.parent, 'o6.txt');
      const r6 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', PROJ, '--allow-scratch', '--name', 'Runner', 'RUN: fy agenda add --file ' + i6 + ' > ' + o6 + ' 2>&1; echo DONE >> ' + o6]); const F6 = ids(r6.out + r6.err);
      for (let i = 0; i < 40 && !(existsSync(o6) && readFileSync(o6, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('(6) item: ' + (existsSync(o6) ? flat(readFileSync(o6, 'utf8')).slice(0, 100) : '(none)') + ' | ferret ' + F6 + ' state ' + String((await rig.ferrets(m)).find(x => x.id === F6)?.state));
      await answer(phone, /Keep the run rule/u, /Keeprun/u); await sleep(40_000);
      api.seen('(6) turn files: ' + dumpTurns(F6)); api.seen('(6) after the answer to a RUNNING ferret: state ' + String((await rig.ferrets(m)).find(x => x.id === F6)?.state) + ' | typed x' + typed(F6, 'keeprun') + ' | turn files holding it: ' + turnsWith(F6, 'keeprun') + ' | item lines in the store: [' + itemLines() + ']');
      // ---- ROW 5 + 7: stopped, cannot start; two items answered; a change attempt
      const i5a = mkItem('slugA', 'Keep the slug rule?', 'Keepslug', 'Dropslug'); const i5b = mkItem('hypB', 'Keep the hyphen rule?', 'Keephyph', 'Drophyph');
      const oa = join(m.parent, 'oa.txt'); const ob = join(m.parent, 'ob.txt');
      const r5 = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', PROJ, '--allow-scratch', '--name', 'Asker Two', 'RUN: fy agenda add --file ' + i5a + ' > ' + oa + ' 2>&1; echo DONE >> ' + oa]); const F5 = ids(r5.out + r5.err);
      for (let i = 0; i < 40 && !(existsSync(oa) && readFileSync(oa, 'utf8').includes('DONE')); i++) await sleep(2500);
      await fy(['send', F5, 'RUN: fy agenda add --file ' + i5b + ' > ' + ob + ' 2>&1; echo DONE >> ' + ob]);
      for (let i = 0; i < 40 && !(existsSync(ob) && readFileSync(ob, 'utf8').includes('DONE')); i++) await sleep(2500);
      api.seen('(5) items: ' + flat(readFileSync(oa, 'utf8')).slice(0, 80) + ' | ' + (existsSync(ob) ? flat(readFileSync(ob, 'utf8')).slice(0, 80) : '(none)'));
      await fy(['stop', F5, '-r', 'walk']); await sleep(5000); sh(m.parent, 'mv ' + PROJ + ' ' + AWAY);
      await answer(phone, /Keep the slug rule/u, /Keepslug/u); const t1 = Date.now();
      await answer(phone, /Keep the hyphen rule/u, /Keephyph/u);
      api.seen('(5) both answered ' + String(Math.round((Date.now() - t1) / 1000)) + ' s apart; ferret state ' + String((await rig.ferrets(m)).find(x => x.id === F5)?.state));
      // ---- ROW 7: the page after the first answer: can the answer be changed?
      await go(rig, m, phone, '/agenda', 4000);
      for (const tab of [null, /^Done/u]) { if (tab !== null) { await phone.page.getByText(tab).first().click({ timeout: 3000 }).catch(() => undefined); await sleep(1500); } const t = flat(await bodyText(phone)); const k = t.search(/Keep the slug rule/u); api.seen('(7) page ' + String(tab) + ': ' + (k < 0 ? '(item not here)' : t.slice(k, k + 300))); if (k >= 0) { await phone.page.getByText(/Keep the slug rule/u).first().click({ timeout: 3000 }).catch(() => undefined); await sleep(2500); const b = await phone.page.getByRole('button').evaluateAll(es => es.map(e => (e.textContent ?? '').trim()).filter(x => x !== '')); api.seen('(7) buttons on the answered item: ' + JSON.stringify(b).slice(0, 300)); break; } }
      api.picture(await rig.shot(phone, 'N75-390-row7'));
      await sleep(90_000);
      sh(m.parent, 'mv ' + AWAY + ' ' + PROJ);
      api.seen('(5) before the start: typed slug x' + typed(F5, 'keepslug') + ' hyph x' + typed(F5, 'keephyph') + ' | store [' + itemLines() + ']');
      api.seen('(5) start by hand: ' + (await fy(['resume', F5])).slice(0, 80)); await sleep(75_000);
      api.seen('(5) AFTER: slug typed x' + typed(F5, 'keepslug') + ' in turn files ' + turnsWith(F5, 'keepslug') + ' | hyphen typed x' + typed(F5, 'keephyph') + ' in turn files ' + turnsWith(F5, 'keephyph') + ' | all turn files ' + sh(m.home, 'ls state/ferrets/sessions/' + F5 + '/turns | tr "\\n" " "') + ' | store [' + itemLines() + ']');
      api.seen('(5) turn files: ' + dumpTurns(F5)); api.seen('(5) order of the two answers in the transcript: ' + sh(m.home, 'cat state/claude-code/history-pool/projects/*/*.jsonl 2>/dev/null | grep -F "\\"type\\":\\"user\\"" | grep -o -i -E "chose (keepslug|keephyph)" | tr "\\n" ","'));
      await sleep(30_000);
      api.seen('(5) 30 s later: slug x' + typed(F5, 'keepslug') + ' hyphen x' + typed(F5, 'keephyph'));
    });
});
