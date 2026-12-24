/**
 * PRESSED-FIRST (emogene): the buttons that DELETE or MOVE, pressed on a REAL page of a real daemon (the morning-walk rig, real Chrome).
 *   bun scripts/morning-walk/pressed-first.ts [--only move,remove,tidy] [--out <dir>]
 * Rows: MOVE  = Project settings, "Move to the project's worktree root" (dirty one, one with a ferret in it, a clean one, an unpushed one)
 *       REMOVE = Project settings, "Remove project…": cancel, both choices, the loss ticks, confirm
 *       TIDY  = Settings › Tidy, "Clear now": only files of STOPPED ferrets go
 * Before and after each press: the list of files with sha256 (and git status / unpushed count) of every checkout.
 * Claude is a STAND-IN (standin.ts). Made-up company; made-up names; nothing from any real home.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const only = arg('--only')?.split(',');
const want = (id: string): boolean => only === undefined || only.includes(id);
process.env.MW_USER_HOME ??= join(process.env.HOME ?? '/tmp', 'mw-uhome', Date.now().toString(36));
mkdirSync(join(process.env.MW_USER_HOME as string, 'Jam'), { recursive: true });
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = arg('--out') ?? process.env.MW_OUT ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', `pressed-${stamp}`);

const sh = (cwd: string, ...args: string[]): { code: number; out: string } => {
  const r = spawnSync('git', ['-c', 'user.name=Rosa Marlowe', '-c', 'user.email=rosa@jam.example.test', ...args], { cwd, encoding: 'utf8' });
  return { code: r.status ?? -1, out: (r.stdout ?? '') + (r.stderr ?? '') };
};
const shell = (cwd: string, line: string): string => {
  const r = spawnSync('bash', ['-c', line], { cwd, encoding: 'utf8' });
  return (r.stdout ?? '') + (r.stderr ?? '');
};

/** What is in a checkout, as a person would list it: every file (not .git's insides) with its sha256, plus git's own words. */
const snap = (dir: string): string => {
  if (!existsSync(dir)) return `${dir}: GONE (no such folder)`;
  const files = shell(
    dir,
    `find . -path ./.git -prune -o -type f -print | sort | while IFS= read -r f; do printf '%s  %s\\n' "$(sha256sum "$f" | cut -c1-12)" "$f"; done`,
  ).trim();
  const status = flat(sh(dir, 'status', '--porcelain').out) || '(clean)';
  const ahead = flat(sh(dir, 'log', '--oneline', '@{u}..HEAD').out) || '(none unpushed / no upstream)';
  return `${dir}\n    status: ${status}\n    unpushed: ${ahead}\n${files
    .split('\n')
    .map(l => '    ' + l)
    .join('\n')}`;
};

const helperIds: string[] = [];
const forksOnly = process.env.PF_FORKS_ONLY === '1';
const ids: Record<string, string> = { clean: '', dirty: '', unpushed: '', busy: '' };

const text = async (p: Phone): Promise<string> => flat(await p.page.locator('body').innerText().catch(() => ''));
const vis = async (p: Phone, sel: string): Promise<boolean> => await p.page.locator(sel).first().isVisible().catch(() => false);

/** The names of the controls on the page, to learn real labels when a selector misses. */
const names = async (p: Phone): Promise<string> =>
  (
    await p.page
      .locator('body')
      .evaluate(root =>
        Array.from(root.querySelectorAll('button,a[href],[role=tab],summary'))
          .map(el => ((el.getAttribute('aria-label') ?? '') || (el as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim().slice(0, 40))
          .filter(x => x !== '')
          .slice(0, 60)
          .join(' | '),
      )
      .catch(() => '')
  ).slice(0, 900);

/** From the machine's Projects page to ONE project's settings page, the way a person goes (links, not a guessed address). */
const openSettings = async (rig: Rig, p: Phone, m: Machine, title: string, api: StepApi): Promise<boolean> => {
  await p.page.goto(`${rig.app}/d/${m.daemonId}/projects`, { waitUntil: 'domcontentloaded' });
  await sleep(2500);
  const card = p.page.locator('a', { hasText: title }).first();
  if (!(await card.isVisible().catch(() => false))) {
    api.broken(`the project list shows no link named "${title}": ${await names(p)}`);
    return false;
  }
  await card.click();
  await sleep(2500);
  const set = p.page.locator('[data-project-settings-link]').first();
  if (!(await set.isVisible().catch(() => false))) {
    api.broken(`the project page has no Settings link: ${await names(p)}`);
    return false;
  }
  await set.click();
  await sleep(2500);
  const ok = await vis(p, '[data-project-settings]');
  if (!ok) api.broken(`the settings page did not open: ${await names(p)}`);
  return ok;
};

const mkRepo = (base: string, origin: string, dirName: string): string => {
  const main = join(base, dirName);
  sh(base, 'clone', '-q', origin, main);
  return main;
};

const setup = async (rig: Rig, m: Machine, base: string, titleA: string, titleB: string, titleC: string): Promise<void> => {
  const origin = join(base, 'origin-jam.git');
  mkdirSync(base, { recursive: true });
  sh(base, 'init', '-q', '--bare', '-b', 'main', origin);
  const seed = join(base, 'seed');
  sh(base, 'clone', '-q', origin, seed);
  writeFileSync(join(seed, 'index.html'), '<h1>Marlowe & Finch Jam Co.</h1>\n');
  writeFileSync(join(seed, 'prices.txt'), 'plum 4.50\nquince 5.25\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-q', '-m', 'first page of the jam shop');
  sh(seed, 'push', '-q', '-u', 'origin', 'main');
  const worktreesOf = (main: string, loose: string, tag: string): Record<'clean' | 'dirty' | 'unpushed' | 'busy', string> => {
    mkdirSync(loose, { recursive: true });
    const made = { clean: '', dirty: '', unpushed: '', busy: '' };
    for (const kind of ['clean', 'dirty', 'unpushed', 'busy'] as const) {
      const dir = join(loose, kind);
      sh(main, 'worktree', 'add', '-q', '-b', `jam/${tag}-${kind}`, dir, 'main');
      sh(dir, 'push', '-q', '-u', 'origin', `jam/${tag}-${kind}`);
      made[kind] = dir;
    }
    writeFileSync(join(made.dirty, 'prices.txt'), 'plum 4.80 (edited, not saved in git)\n');
    writeFileSync(join(made.dirty, 'notes-for-rosa.txt'), 'call the jar supplier\n');
    writeFileSync(join(made.unpushed, 'spring-sale.html'), '<p>Spring sale: two jars for one</p>\n');
    sh(made.unpushed, 'add', '.');
    sh(made.unpushed, 'commit', '-q', '-m', 'spring sale banner (not pushed yet)');
    return made;
  };
  // C: the plain control (the chain runs here)
  const mainC = mkRepo(base, origin, titleC);
  Object.assign(ids, worktreesOf(mainC, join(base, 'loose-c'), 'c'));
  // A: a name a person writes (spaces); B: signs; both with worktrees, to look at what their pages say
  const mainA = mkRepo(base, origin, titleA);
  worktreesOf(mainA, join(base, 'loose-a'), 'a');
  const mainB = mkRepo(base, origin, titleB);
  const keepDir = join(base, 'loose-b', 'clean');
  sh(mainB, 'worktree', 'add', '-q', '-b', 'jam/b-clean', keepDir, 'main');
  sh(keepDir, 'push', '-q', '-u', 'origin', 'jam/b-clean');
  for (const [title, folder] of [[titleC, mainC], [titleA, mainA], [titleB, mainB]] as const) {
    const added = await rig.fy(m, ['project', 'add', folder, '--name', title]);
    rig.log(`project add ${title}: ${added.code} ${flat(added.out + added.err).slice(0, 160)}`);
  }
  // a ferret that works in C's "busy" checkout
  const ferret = forksOnly ? { out: '', err: '', code: 0 } : await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', ids.busy, '--name', 'Jam busy helper', 'SLOW20 tidy the price list']);
  helperIds.push(/\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(ferret.out + ferret.err)?.[1] ?? '');
  rig.log(`busy ferret: ${ferret.code} ${flat(ferret.out + ferret.err).slice(0, 160)}`);
  // dominik's way in: a ferret has stood in each project's MAIN folder and is stopped (its folder is then reachable for the worktree reader)
  for (const folder of [mainC, mainA, mainB]) {
    const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', folder, '--name', `Jam main helper ${basename(folder).slice(0, 6)}`, 'jam ledger']);
    const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
    rig.log(`main ferret in ${basename(folder)}: ${r.code} ${fid}`);
    await sleep(6000);
    if (fid !== '') rig.log(`fy stop main ferret: ${flat((await rig.fy(m, ['stop', fid])).out).slice(0, 100)}`);
  }
  // a ferret has stood in (and left) each hand-made checkout: only then may the daemon reach it to adopt it (read in pf14m: "adoption requires an authorized ... checkout")
  for (const k of (forksOnly ? [] : ['clean', 'dirty', 'unpushed']) as ('clean' | 'dirty' | 'unpushed')[]) {
    const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', ids[k] as string, '--name', `Jam ${k} helper`, 'jam ledger']);
    const fid = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
    rig.log(`loose ferret in ${k}: ${r.code} ${fid}`);
    await sleep(6000);
    if (fid !== '') rig.log(`fy stop loose ferret: ${flat((await rig.fy(m, ['stop', fid])).out).slice(0, 100)}`);
  }
  // worktrees MADE BY FERRETRY (fy worktree fork, filed under the project's worktree root): the ones "Remove project" may delete
  for (const k of ['clean', 'dirty', 'unpushed', 'busy'] as const) {
    const r = await rig.fy(m, ['worktree', 'fork', `jam/f-${k}`, '--from', mainC, '--project', titleC, '--from-head']);
    rig.log(`fork ${k}: ${r.code} ${flat(r.out + r.err).slice(0, 220)}`);
  }
  const listed = sh(mainC, 'worktree', 'list', '--porcelain').out.split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9));
  for (const k of ['clean', 'dirty', 'unpushed', 'busy'] as const) ids[`f_${k}`] = listed.find(p => p.includes(`f-${k}`)) ?? '';
  rig.log(`forked worktrees: ${JSON.stringify(Object.fromEntries(Object.entries(ids).filter(([k]) => k.startsWith('f_'))))}`);
  if (ids.f_clean) sh(ids.f_clean, 'push', '-q', '-u', 'origin', 'jam/f-clean');
  if (ids.f_dirty) {
    sh(ids.f_dirty, 'push', '-q', '-u', 'origin', 'jam/f-dirty');
    writeFileSync(join(ids.f_dirty, 'prices.txt'), 'plum 4.80 (edited, not saved in git)\n');
    writeFileSync(join(ids.f_dirty, 'notes-for-rosa.txt'), 'call the jar supplier\n');
  }
  if (ids.f_unpushed) {
    writeFileSync(join(ids.f_unpushed, 'spring-sale.html'), '<p>Spring sale: two jars for one</p>\n');
    sh(ids.f_unpushed, 'add', '.');
    sh(ids.f_unpushed, 'commit', '-q', '-m', 'spring sale banner (not pushed yet)');
  }
  if (ids.f_busy) {
    sh(ids.f_busy, 'push', '-q', '-u', 'origin', 'jam/f-busy');
    const fb = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', ids.f_busy, '--name', 'Jam busy helper in a Ferretry worktree', 'SLOW20 tidy the price list']);
    helperIds.push(/\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(fb.out + fb.err)?.[1] ?? '');
    rig.log(`busy ferret in the forked worktree: ${fb.code} ${flat(fb.out + fb.err).slice(0, 140)}`);
  }
  await sleep(4000);
};

const listAll = (): string => Object.values(ids).filter(Boolean).map(snap).join('\n');

await runWalk({ out, machines: ['Jam'] }, async rig => {
  const m = await rig.startMachine('Jam', want('tidy') ? { extraFiles: { 'tidy.yaml': 'scratch:\n  enabled: true\n  ttlHours: 1\n' } } : undefined);
  const TITLE_A = 'Jam shop website';
  const TITLE_B = 'Jam shop (v2) & co.';
  const TITLE_C = 'jamplain';
  const base = join(process.env.MW_USER_HOME as string, 'Jam', 'work');
  const mainA = join(base, TITLE_C);
  if (want('move') || want('remove') || want('close')) await setup(rig, m, base, TITLE_A, TITLE_B, TITLE_C);
  const desk = await rig.openApp(m, 'desktop');
  const phone = await rig.openApp(m, 'phone');
  const logSnap = (label: string): void => rig.log(`=== FILES ${label} ===\n${listAll()}`);
  if (want('move') || want('remove')) logSnap('start');
  const worktreeList = (): string[] =>
    sh(mainA, 'worktree', 'list', '--porcelain')
      .out.split('\n')
      .filter(l => l.startsWith('worktree '))
      .map(l => l.slice(9));

  // ── LOOK: the three projects' settings pages (the name with spaces, the name with signs, the plain control) ──────────────
  if (want('move')) {
    await rig.step('LOOK', 'Project settings of three names: Repos, Worktrees, the remove ask', async api => {
      for (const [title, tag] of [['Walk Project', 'rig-own'], [TITLE_C, 'plain'], [TITLE_A, 'spaces'], [TITLE_B, 'signs']] as const) {
        if (!(await openSettings(rig, desk, m, title, api))) continue;
        const t0 = await text(desk);
        const repos = /Repos(.{0,260})/u.exec(t0)?.[1] ?? '';
        api.seen(`[${tag}] Repos card: ${repos.trim().slice(0, 240)}`);
        api.seen(`[${tag}] Worktrees part: ${(/WORKTREES(.{0,360})/u.exec(t0)?.[1] ?? '(none)').trim()}`);
        api.picture(await rig.shot(desk, `look-${tag}-settings-1280`));
        const scan = desk.page.getByRole('button', { name: /Scan again/ }).first();
        if (await scan.isVisible().catch(() => false)) {
          await scan.click();
          await sleep(5000);
          api.seen(`[${tag}] after Scan again, Repos card: ${((/Repos(.{0,200})/u.exec(await text(desk))?.[1]) ?? '').trim().slice(0, 200)}`);
        }
        await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
        await desk.page.locator('[data-remove-ask]').first().click().catch(() => undefined);
        await sleep(3500);
        const grab = async (sel: string): Promise<string> => flat(await desk.page.locator(sel).first().innerText().catch(() => ''));
        api.seen(`[${tag}] remove ask: headline "${await grab('[data-remove-headline]')}"; loss "${(await grab('[data-remove-loss]')) || '-'}"; blockers "${(await grab('[data-remove-blockers]')) || '-'}"; stays "${(await grab('[data-remove-stays]')) || '-'}"`);
        await desk.page.locator('[data-remove-cancel]').first().click().catch(() => undefined);
        await sleep(800);
      }
      const plist = (await rig.fy(m, ['project', 'list'])).out;
      for (const [title, tag] of [['Walk Project', 'rig-own'], [TITLE_C, 'plain']] as const) {
        const line = plist.split('\n').find(l => l.includes(title)) ?? '';
        const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/u.exec(line)?.[0];
        if (id === undefined) { api.notSeen(`[${tag}] no project id in the list line: ${line.slice(0, 120)}`); continue; }
        for (const [method, path] of [['GET', `/v1/projects/${id}/repos`], ['POST', `/v1/projects/${id}/repos/scan`], ['GET', `/v1/projects/${id}/removal`], ['GET', `/v1/worktrees/repo?project=${id}`], ['GET', `/v1/worktrees/repo?commonDir=${encodeURIComponent(`${join(base, TITLE_C)}/.git`)}`]] as const) {
          const r = await rig.api(m, method, path, method === 'POST' ? {} : undefined);
          api.seen(`[${tag}] ${method} ${path.replace(id, '<id>')} -> ${r.status} ${flat(r.text).slice(0, 420)}`);
        }
      }
      const lines = shell(m.parent, `grep -a -i 'scan\\|could not\\|unreadable\\|denied\\|fence\\|EACCES\\|EPERM' '${m.logFile}' | tail -12 | cut -c1-260; ls -la '${m.parent}' | head -3; ls -ld '${m.project}' '${m.home}'`);
      api.seen(`daemon log lines about scans: ${lines.replace(/\n/g, ' // ').slice(0, 900)}`);
    });
  }

  // ── OUTSIDE: the rig's own project lies OUTSIDE the daemon's home: can a person allow it? can it at least leave the list? ──────
  if (want('outside')) {
    await rig.step('OUTSIDE', 'A project outside the home folder: allow it? take it off the list?', async api => {
      if (!(await openSettings(rig, desk, m, 'Walk Project', api))) return;
      const t0 = await text(desk);
      api.seen(`words about allowing/confirming/outside on the page: ${(t0.match(/[^.]{0,80}(allow|confirm it|permission|outside|your home|not below)[^.]{0,80}/giu) ?? ['(none)']).slice(0, 6).join(' | ')}`);
      api.seen(`controls on the page: ${await names(desk)}`);
      api.picture(await rig.shot(desk, 'outside-1-settings-1280'));
      await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3500);
      const grab = async (sel: string): Promise<string> => flat(await desk.page.locator(sel).first().innerText().catch(() => ''));
      api.seen(`remove ask there: headline "${await grab('[data-remove-headline]')}"; blockers "${await grab('[data-remove-blockers]')}"`);
      const keep = desk.page.locator('[data-remove-choice="keep"]').first();
      api.seen(`the "Keep them where they are" choice is shown: ${await keep.isVisible().catch(() => false)}`);
      if (await keep.isVisible().catch(() => false)) await keep.check();
      await sleep(800);
      const conf = desk.page.locator('[data-remove-confirm]').first();
      api.seen(`confirm label "${flat(await conf.innerText().catch(() => ''))}", disabled ${await conf.isDisabled().catch(() => 'n/a')}`);
      api.picture(await rig.shot(desk, 'outside-2-keep-choice-1280'));
      const folder = m.project;
      const before = snap(folder);
      if (!(await conf.isDisabled().catch(() => true))) {
        await conf.click();
        await sleep(6000);
        api.seen(`after confirm: ${(await text(desk)).slice(0, 300)}`);
        api.picture(await rig.shot(desk, 'outside-3-after-1280'));
      }
      const listed = flat((await rig.fy(m, ['project', 'list'])).out);
      api.check(!listed.includes('Walk Project'), `the project is off the list: ${listed.slice(0, 200)}`);
      api.check(snap(folder) === before && existsSync(join(folder, 'README.md')), 'its folder and files are untouched');
    });
  }

  // ── MOVE ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (want('move')) {
    await rig.step('MOVE', 'Project settings: "Move to the project’s worktree root"', async api => {
      if (!(await openSettings(rig, desk, m, TITLE_C, api))) return;
      api.picture(await rig.shot(desk, 'move-1-settings-1280'));
      rig.log(`settings page text (first 900): ${(await text(desk)).slice(0, 900)}`);
      // the loose checkouts are Git's, not tracked by Ferretry: press the Adopt button first (it keeps them where they are)
      const adopt = desk.page.getByRole('button', { name: /Adopt \d+ worktree/ }).first();
      api.seen(`adopt button: ${(await adopt.isVisible().catch(() => false)) ? flat(await adopt.innerText()) : 'NOT SHOWN'}`);
      if (await adopt.isVisible().catch(() => false)) {
        const pre = [ids.clean, ids.dirty, ids.unpushed, ids.busy].map(snap).join('\n');
        await adopt.click();
        await sleep(2500);
        const saveBtn = desk.page.getByRole('button', { name: 'Save' }).first();
        if (await saveBtn.isVisible().catch(() => false)) {
          api.seen(`save button after Adopt: disabled ${await saveBtn.isDisabled().catch(() => 'n/a')}`);
          if (!(await saveBtn.isDisabled().catch(() => true))) { await saveBtn.click(); await sleep(4000); }
        }
        api.check(pre === [ids.clean, ids.dirty, ids.unpushed, ids.busy].map(snap).join('\n'), 'Adopt keeps every checkout and file where it is');
        await desk.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(3000);
        api.picture(await rig.shot(desk, 'move-1b-after-adopt-1280'));
        api.seen(`worktrees part after Adopt: ${(/WORKTREES(.{0,500})/u.exec(await text(desk))?.[1] ?? '(none)').trim()}`);
      }
      if (!(await adopt.isVisible().catch(() => false))) {
        for (const k of ['clean', 'dirty', 'unpushed', 'busy'] as const) {
          const r = await rig.fy(m, ['worktree', 'adopt', ids[k] as string]);
          rig.log(`fy worktree adopt ${k}: ${r.code} ${flat(r.out + r.err).slice(0, 160)}`);
        }
        await desk.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(3500);
        api.seen('no Adopt box on the page: the four hand-made checkouts were adopted with "fy worktree adopt" (a real command) before the Move presses');
        api.picture(await rig.shot(desk, 'move-1c-after-cli-adopt-1280'));
      }
      for (const [kind, dir] of Object.entries(ids)) {
        const btn = desk.page.locator(`[data-project-worktree-move="${dir}"]`).first();
        const why = desk.page.locator(`[data-project-worktree-no-move="${dir}"]`).first();
        const hasBtn = await btn.isVisible().catch(() => false);
        const hasWhy = await why.isVisible().catch(() => false);
        api.seen(`MOVE ${kind}: move button ${hasBtn}; "not offered" reason ${hasWhy ? flat(await why.innerText()) : '-'}`);
      }
      // 1. the DIRTY one: press, read what the sheet says, then confirm and read the answer
      const before = snap(ids.dirty);
      const dirtyBtn = desk.page.locator(`[data-project-worktree-move="${ids.dirty}"]`).first();
      if (await dirtyBtn.isVisible().catch(() => false)) {
        await dirtyBtn.click();
        await sleep(2500);
        api.picture(await rig.shot(desk, 'move-2-dirty-sheet-1280'));
        api.seen(`dirty: sheet/answer after the press: ${(await text(desk)).slice(0, 500)}`);
        const conf = desk.page.locator('[data-project-worktree-confirm-move]').first();
        if (await conf.isVisible().catch(() => false)) {
          await conf.click();
          await sleep(4000);
          api.seen(`dirty: after confirm: ${(await text(desk)).slice(0, 500)}`);
          api.picture(await rig.shot(desk, 'move-3-dirty-after-confirm-1280'));
        }
      }
      const afterDirty = snap(ids.dirty);
      api.check(before === afterDirty, `the dirty worktree is untouched by its move press (files and status before = after): ${before === afterDirty}`);
      if (before !== afterDirty) rig.log(`MOVE dirty before:\n${before}\nMOVE dirty after:\n${afterDirty}`);
      await desk.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(800);
      // 2. the BUSY one (a ferret works in it)
      const beforeBusy = snap(ids.busy);
      const busyBtn = desk.page.locator(`[data-project-worktree-move="${ids.busy}"]`).first();
      if (await busyBtn.isVisible().catch(() => false)) {
        await busyBtn.click();
        await sleep(2500);
        api.seen(`busy: sheet/answer after the press: ${(await text(desk)).slice(0, 500)}`);
        const conf = desk.page.locator('[data-project-worktree-confirm-move]').first();
        if (await conf.isVisible().catch(() => false)) {
          await conf.click();
          await sleep(4000);
          api.seen(`busy: after confirm: ${(await text(desk)).slice(0, 500)}`);
          api.picture(await rig.shot(desk, 'move-4-busy-after-confirm-1280'));
        }
      }
      api.check(beforeBusy === snap(ids.busy), `the worktree with a ferret in it is untouched by its move press: ${beforeBusy === snap(ids.busy)}`);
      await desk.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(800);
      // 3. the CLEAN one: Cancel first (and a phone look), then confirm
      const cleanBtn = desk.page.locator(`[data-project-worktree-move="${ids.clean}"]`).first();
      if (await cleanBtn.isVisible().catch(() => false)) {
        const b = snap(ids.clean);
        await cleanBtn.click();
        await sleep(2500);
        api.seen(`clean: move sheet: ${(await text(desk)).slice(0, 450)}`);
        api.picture(await rig.shot(desk, 'move-5-clean-sheet-1280'));
        await desk.page.getByRole('button', { name: 'Cancel' }).first().click().catch(() => undefined);
        await sleep(1200);
        api.check(b === snap(ids.clean), `Cancel on the move sheet moves nothing: ${b === snap(ids.clean)}`);
        if (await openSettings(rig, phone, m, TITLE_C, api)) {
          const pb = phone.page.locator(`[data-project-worktree-move="${ids.clean}"]`).first();
          if (await pb.isVisible().catch(() => false)) {
            await pb.click();
            await sleep(2000);
            api.picture(await rig.shot(phone, 'move-6-clean-sheet-390'));
            await phone.page.getByRole('button', { name: 'Cancel' }).first().click().catch(() => undefined);
            await sleep(800);
          } else api.notSeen('no move button for the clean worktree at 390');
        }
        await desk.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(2500);
        await desk.page.locator(`[data-project-worktree-move="${ids.clean}"]`).first().click();
        await sleep(2000);
        await desk.page.locator('[data-project-worktree-confirm-move]').first().click();
        await sleep(6000);
        api.seen(`clean: after confirm: ${(await text(desk)).slice(0, 400)}`);
        api.picture(await rig.shot(desk, 'move-7-clean-after-move-1280'));
        const wl = worktreeList();
        api.check(!existsSync(ids.clean), `the clean worktree left its old folder (old folder exists: ${existsSync(ids.clean)})`);
        api.seen(`worktree list now: ${wl.join(' | ')}`);
      }
      // 4. the UNPUSHED one: a commit not pushed is not a reason to refuse a move; the commit must go with it
      await desk.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(2500);
      const upBtn = desk.page.locator(`[data-project-worktree-move="${ids.unpushed}"]`).first();
      if (await upBtn.isVisible().catch(() => false)) {
        await upBtn.click();
        await sleep(2000);
        await desk.page.locator('[data-project-worktree-confirm-move]').first().click();
        await sleep(6000);
        api.seen(`unpushed: after confirm: ${(await text(desk)).slice(0, 400)}`);
        api.check(!existsSync(ids.unpushed), `the unpushed worktree left its old folder`);
        const moved = worktreeList().find(w => w.includes('-worktrees') && /unpushed/.test(w));
        if (moved !== undefined) api.seen(`unpushed worktree now at ${moved}: ${snap(moved).replace(/\n/g, ' / ').slice(0, 400)}`);
        else api.broken('the unpushed worktree is in no -worktrees folder after its move');
      }
      logSnap('after MOVE (old places)');
      rig.log(`=== worktree list after MOVE ===\n${worktreeList().join('\n')}`);
    });
  }

  // ── CLOSE: press the delete, close the page after 10 s: does the daemon finish, stop half way? ──────────────────────────────
  if (want('close')) {
    await rig.step('CLOSE', 'Remove project: press, close the page after 10 s, look again', async api => {
      const wts = worktreeList();
      const forked = wts.filter(w => w.includes('-worktrees'));
      api.seen(`before: ${wts.length - 1} extra worktrees, ${forked.length} Ferretry-made`);
      if (!(await openSettings(rig, desk, m, TITLE_C, api))) return;
      await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3500);
      for (const id of helperIds) if (id !== '') await rig.fy(m, ['stop', id]);
      await sleep(3000);
      await desk.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(3000);
      await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3500);
      const ticks = desk.page.locator('[data-accept-unpushed],[data-accept-dirty]');
      const n = await ticks.count();
      for (let i = 0; i < n; i += 1) await ticks.nth(i).check();
      await sleep(600);
      const conf = desk.page.locator('[data-remove-confirm]').first();
      api.seen(`ticks ${n}; confirm "${flat(await conf.innerText().catch(() => ''))}" disabled ${await conf.isDisabled().catch(() => 'n/a')}`);
      const t0 = Date.now();
      await conf.click();
      await sleep(10_000);
      api.seen(`10 s after the press (page still open): button "${flat(await conf.innerText().catch(() => ''))}"; Ferretry-made worktrees still on disk: ${worktreeList().filter(w => w.includes('-worktrees')).length}`);
      await desk.page.close();
      api.seen('the page was CLOSED at 10 s');
      for (let i = 0; i < 18; i += 1) {
        await sleep(10_000);
        const left = worktreeList().filter(w => w.includes('-worktrees')).length;
        const listed = /jamplain/.test(flat((await rig.fy(m, ['project', 'list'])).out));
        rig.log(`CLOSE t+${Math.round((Date.now() - t0) / 1000)} s: Ferretry-made worktrees on disk ${left}; project listed ${listed}`);
        if (left === 0 && !listed) break;
      }
      const left = worktreeList().filter(w => w.includes('-worktrees')).length;
      const listed = /jamplain/.test(flat((await rig.fy(m, ['project', 'list'])).out));
      api.seen(`after waiting (up to 3 min) with the page closed: Ferretry-made worktrees left ${left}; project still listed ${listed}; hand-made still there ${worktreeList().filter(w => !w.includes('-worktrees')).length - 1}`);
      api.seen(`branches: ${sh(mainA, 'branch', '-v').out.replace(/\n/g, ' // ').slice(0, 600)}`);
      const desk2 = await rig.openApp(m, 'desktop');
      await desk2.page.goto(`${rig.app}/d/${m.daemonId}/projects`, { waitUntil: 'domcontentloaded' });
      await sleep(3500);
      api.seen(`a NEW page, Projects: ${(await text(desk2)).slice(0, 400)}`);
      api.picture(await rig.shot(desk2, 'close-1-projects-after-reopen-1280'));
    });
  }

  // ── REMOVE ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (want('remove')) {
    await rig.step('REMOVE', 'Project settings: "Remove project…" (cancel, choices, ticks, confirm)', async api => {
      const wts = worktreeList();
      rig.log(`worktrees now: ${wts.join(' | ')}`);
      const movedClean = wts.find(w => w.includes('-worktrees') && /clean/.test(w));
      if (movedClean !== undefined) writeFileSync(join(movedClean, 'draft-label.txt'), 'raspberry label draft\n');
      const files0 = wts.map(snap).join('\n');
      const branchesBefore = sh(mainA, 'branch', '-a', '-v').out;
      rig.log(`=== BRANCHES before REMOVE ===\n${branchesBefore}`);
      rig.log(`=== FILES before REMOVE ===\n${files0}`);
      if (!(await openSettings(rig, desk, m, TITLE_C, api))) return;
      await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3500);
      rig.log(`REMOVE preview text: ${(await text(desk)).slice(0, 1500)}`);
      api.picture(await rig.shot(desk, 'remove-1-preview-1280'));
      const grab = async (sel: string): Promise<string> => flat(await desk.page.locator(sel).first().innerText().catch(() => ''));
      const loss = await grab('[data-remove-loss]');
      api.seen(`headline: ${await grab('[data-remove-headline]')}`);
      api.seen(`loss line: ${loss || '(none)'}`);
      api.seen(`going: ${await grab('[data-remove-worktrees]')}`);
      api.seen(`stays: ${(await grab('[data-remove-stays]')) || '(none)'}`);
      api.seen(`blockers: ${(await grab('[data-remove-blockers]')) || '(none)'}`);
      api.seen(`WHOLE ask before any press: ${((/Remove project(.{0,2200})/u.exec(await text(desk)))?.[1] ?? '').trim()}`);
      // a phone look at the same ask
      if (await openSettings(rig, phone, m, TITLE_C, api)) {
        await phone.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
        await phone.page.locator('[data-remove-ask]').first().click().catch(() => undefined);
        await sleep(3000);
        api.picture(await rig.shot(phone, 'remove-2-preview-390'));
        await phone.page.locator('[data-remove-cancel]').first().click().catch(() => undefined);
      }
      // CANCEL ("Keep it"): nothing may change
      await desk.page.locator('[data-remove-cancel]').first().click();
      await sleep(1500);
      const back = await vis(desk, '[data-remove-ask]');
      const files1 = wts.map(snap).join('\n');
      api.check(back && files0 === files1, `"Keep it" closes the ask and changes no file in any checkout: ask button back ${back}, files same ${files0 === files1}`);
      const stillListed = flat((await rig.fy(m, ['project', 'list'])).out);
      api.check(/jamplain/i.test(stillListed), `the project is still listed after Keep it: ${stillListed.slice(0, 200)}`);
      // ASK again: the remove choice demands the ticks; the keep choice shows no losses
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3000);
      const confirmBtn = desk.page.locator('[data-remove-confirm]').first();
      api.check(
        (await confirmBtn.isDisabled().catch(() => false)) || loss === '',
        `with losses named, the confirm button is DISABLED until each is ticked (disabled: ${await confirmBtn.isDisabled().catch(() => 'n/a')})`,
      );
      const blockedNow = await grab('[data-remove-blockers]');
      if (blockedNow !== '') {
        api.seen(`a RUNNING ferret inside is refused: confirm disabled ${await confirmBtn.isDisabled().catch(() => 'n/a')}; the page says: ${blockedNow.slice(0, 400)}`);
        api.picture(await rig.shot(desk, 'remove-2b-busy-refused-1280'));
        for (const id of helperIds) if (id !== '') rig.log(`fy stop helper: ${flat((await rig.fy(m, ['stop', id])).out).slice(0, 100)}`);
        await sleep(4000);
        await openSettings(rig, desk, m, TITLE_C, api);
        await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
        await desk.page.locator('[data-remove-ask]').first().click();
        await sleep(3500);
        api.seen(`after the helpers were stopped: headline ${await grab('[data-remove-headline]')}; loss ${(await grab('[data-remove-loss]')) || '(none)'}; blockers ${(await grab('[data-remove-blockers]')) || '(none)'}`);
        api.seen(`WHOLE ask after the stop: ${((/Remove project(.{0,2200})/u.exec(await text(desk)))?.[1] ?? '').trim()}`);
      }
      const keepRadio = desk.page.locator('[data-remove-choice="keep"]').first();
      if (await keepRadio.isVisible().catch(() => false)) {
        await keepRadio.check();
        await sleep(800);
        api.picture(await rig.shot(desk, 'remove-3-keep-choice-1280'));
        api.seen(
          `keep choice: ticks shown ${await desk.page.locator('[data-accept-unpushed],[data-accept-dirty]').count()}, confirm label "${flat(await confirmBtn.innerText().catch(() => ''))}", disabled ${await confirmBtn.isDisabled().catch(() => 'n/a')}`,
        );
        await desk.page.locator('[data-remove-choice="remove"]').first().check();
        await sleep(800);
      }
      const allTicks = desk.page.locator('[data-accept-unpushed],[data-accept-dirty]');
      const n = await allTicks.count();
      api.seen(`ticks to agree to a loss: ${n}`);
      for (let i = 0; i < n - 1; i += 1) await allTicks.nth(i).check();
      await sleep(600);
      if (n > 1) api.check(await confirmBtn.isDisabled().catch(() => false), 'with one loss still unticked the confirm stays disabled');
      for (let i = 0; i < n; i += 1) await allTicks.nth(i).check();
      await sleep(800);
      api.picture(await rig.shot(desk, 'remove-4-all-ticked-1280'));
      api.seen(`all ticked: confirm "${flat(await confirmBtn.innerText().catch(() => ''))}", disabled ${await confirmBtn.isDisabled().catch(() => 'n/a')}`);
      // CONFIRM
      const tClick = Date.now();
      await confirmBtn.click();
      // the removal takes seconds per worktree: wait until the button stops saying "Removing…" (up to 4 min), then settle
      for (let i = 0; i < 120; i += 1) {
        await sleep(2000);
        const label = flat(await confirmBtn.innerText().catch(() => ''));
        if (!/Removing/.test(label)) break;
      }
      api.seen(`the press took ${Math.round((Date.now() - tClick) / 1000)} s until the button stopped saying Removing`);
      await sleep(3000);
      api.seen(`after confirm: ${(await text(desk)).slice(0, 500)}`);
      api.seen(`REFUSAL sentence on the page after confirm: ${(/This daemon refused it:(.{0,900})/u.exec(await text(desk))?.[1] ?? '(none)').trim()}`);
      api.picture(await rig.shot(desk, 'remove-5-after-confirm-1280'));
      const branchesAfter = sh(mainA, 'branch', '-a', '-v').out;
      api.seen(`branches after: ${branchesAfter.replace(/\n/g, ' // ')} (before: ${branchesBefore.replace(/\n/g, ' // ')}) — every branch and its commit hash still there: ${branchesBefore === branchesAfter}`);
      rig.log(`=== FILES after REMOVE confirm ===\n${wts.map(snap).join('\n')}`);
      api.seen(`project list after: ${flat((await rig.fy(m, ['project', 'list'])).out).slice(0, 300)}`);
      api.check(existsSync(join(mainA, 'index.html')), 'the project’s own folder and its files stay');
      for (const w of wts.slice(1)) api.seen(`${w}: ${existsSync(w) ? 'STILL THERE' : 'GONE'}`);
      // the second project: the "keep them" choice
      if (await openSettings(rig, desk, m, TITLE_B, api)) {
        const keepDir = join(base, 'loose-b', 'clean');
        const kb = snap(keepDir);
        await desk.page.locator('[data-remove-ask]').first().scrollIntoViewIfNeeded().catch(() => undefined);
        await desk.page.locator('[data-remove-ask]').first().click();
        await sleep(3500);
        const radio = desk.page.locator('[data-remove-choice="keep"]').first();
        if (await radio.isVisible().catch(() => false)) await radio.check();
        await sleep(600);
        api.picture(await rig.shot(desk, 'remove-6-keep-confirm-1280'));
        await desk.page.locator('[data-remove-confirm]').first().click();
        await sleep(6000);
        const ka = snap(keepDir);
        api.check(kb === ka && existsSync(keepDir), `"Keep them where they are": the worktree and every file stay (same listing: ${kb === ka})`);
        api.seen(`project B after: ${flat((await rig.fy(m, ['project', 'list'])).out).slice(0, 300)}`);
      }
    });
  }

  // ── TIDY ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (want('tidy')) {
    await rig.step('TIDY', 'Settings › Tidy: "Clear now"', async api => {
      const WAIT_MIN = Number(process.env.PF_TIDY_WAIT_MIN ?? '62');
      // Tidy looks ONLY at stopped ferrets whose folder lies inside <FY_HOME>-worktrees (dominik, from scratch-collector.ts)
      const W = `${m.home}-worktrees`;
      const outsideDir = join(process.env.MW_USER_HOME as string, 'projects');
      const outsideTarget = join(outsideDir, 'price-list-original.txt');
      mkdirSync(outsideDir, { recursive: true });
      writeFileSync(outsideTarget, 'made-up price list, must stay\n');
      const folders: Record<string, string> = {
        'Old stopped ferret': join(W, 'plain-a'),
        'Idle ferret': join(W, 'plain-b'),
        'Running ferret': join(W, 'plain-c'),
        'Recently stopped ferret': join(W, 'plain-d'),
        'Stopped ferret in a repo': join(W, 'repo-e'),
        'Stopped ferret below a repo': join(W, 'repo-e', 'sub'),
        'Stopped ferret with a link': join(W, 'plain-f'),
        'Stopped ferret with idle ferret below': join(W, 'plain-g'),
        'Idle ferret below a stopped one': join(W, 'plain-g', 'below'),
        'Stopped ferret with a fresh file': join(W, 'plain-h'),
        'Stopped ferret OUTSIDE the worktree folder': join(outsideDir, 'outside-old'),
      };
      mkdirSync(folders['Stopped ferret in a repo'] as string, { recursive: true });
      sh(folders['Stopped ferret in a repo'] as string, 'init', '-q', '-b', 'main');
      const mk = async (name: string, folder: string, brief: string): Promise<string> => {
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'report.md'), `# ${name}\nmade-up jam shop report, older than an hour\n`.repeat(300));
        const r = await rig.fy(m, ['new', '--allow-scratch', '--runtime', 'claude-default', '--cwd', folder, '--name', name, brief]);
        rig.log(`tidy ferret ${name}: ${r.code} ${flat(r.out + r.err).slice(0, 140)}`);
        return /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
      };
      const idOf: Record<string, string> = {};
      for (const n of Object.keys(folders)) {
        if (n === 'Recently stopped ferret') continue;
        const brief = n === 'Running ferret' ? 'SLOW1000 jam work' : n === 'Old stopped ferret' ? 'jam ledger' : 'jam list';
        idOf[n] = await mk(n, folders[n] as string, brief);
      }
      symlinkSync(outsideTarget, join(folders['Stopped ferret with a link'] as string, 'link-to-price-list.txt'));
      await sleep(10000);
      const stopNames = Object.keys(folders).filter(n => /^Stopped|^Old stopped/u.test(n));
      for (const n of stopNames) {
        const r = await rig.fy(m, ['stop', idOf[n] as string]);
        rig.log(`fy stop ${n}: ${r.code} ${flat(r.out + r.err).slice(0, 120)}`);
      }
      // every file older than an hour (two hours back) except the fresh-file row, touched again just before the press
      const old2h = new Date(Date.now() - 2 * 3_600_000);
      for (const f of Object.values(folders)) {
        for (const entry of shell(f, "find . -type f ! -path './.git/*'").split('\n').filter(Boolean)) {
          try { utimesSync(join(f, entry), old2h, old2h); } catch { /* a link target stays as it is */ }
        }
      }
      await sleep(60_000);
      const gc = await rig.api(m, 'GET', '/v1/gc');
      rig.log(`GC plan 2 min after the stops: ${gc.status} ${flat(gc.text).slice(0, 1500)}`);
      const t0 = Date.now();
      rig.log(`TIDY: two ferrets stopped at ${new Date(t0).toISOString()}; waiting ${WAIT_MIN} min (the shortest wait Tidy allows is 1 hour)`);
      await sleep(Math.max(0, WAIT_MIN - 10) * 60_000 - (Date.now() - t0));
      idOf['Recently stopped ferret'] = await mk('Recently stopped ferret', folders['Recently stopped ferret'] as string, 'jam recent');
      await sleep(8000);
      { const f = folders['Recently stopped ferret'] as string; const d = new Date(Date.now() - 2 * 3_600_000); utimesSync(join(f, 'report.md'), d, d); }
      rig.log(`fy stop recent: ${flat((await rig.fy(m, ['stop', idOf['Recently stopped ferret'] as string])).out).slice(0, 100)}`);
      await sleep(Math.max(0, WAIT_MIN * 60_000 - (Date.now() - t0) - 120_000));
      writeFileSync(join(folders['Stopped ferret with a fresh file'] as string, 'fresh-note.txt'), 'written two minutes before the press\n');
      await sleep(120_000);
      const gc2 = await rig.api(m, 'GET', '/v1/gc');
      api.seen(`GC plan right before the press: ${gc2.status} ${flat(gc2.text).slice(0, 1500)}`);
      const dirs = Object.values(folders);
      const before = dirs.map(snap).join('\n');
      rig.log(`=== FILES before TIDY ===\n${before}`);
      await desk.page.goto(`${rig.app}/d/${m.daemonId}/settings`, { waitUntil: 'domcontentloaded' });
      await sleep(2500);
      const link = desk.page.locator('a[href*="/settings"]', { hasText: /Tidy/i }).first();
      if (!(await link.isVisible().catch(() => false))) {
        api.broken(`no Tidy entry in settings: ${await names(desk)}`);
        return;
      }
      await link.click();
      await sleep(3000);
      const tidyUrl = desk.page.url();
      rig.log(`TIDY page text: ${(await text(desk)).slice(0, 1100)}`);
      api.picture(await rig.shot(desk, 'tidy-1-before-1280'));
      const clear = desk.page.getByRole('button', { name: /Clear now/ }).first();
      api.seen(`before: Clear now disabled ${await clear.isDisabled().catch(() => 'n/a')}; "${flat(await desk.page.locator('[data-tidy-total]').first().innerText().catch(() => ''))}"`);
      api.seen(`rows before: ${(await desk.page.locator('[data-eligible]').allInnerTexts().catch(() => [])).map(flat).join(' || ')}`);
      await phone.page.goto(tidyUrl, { waitUntil: 'domcontentloaded' });
      await sleep(3000);
      api.picture(await rig.shot(phone, 'tidy-2-before-390'));
      await clear.click();
      await sleep(6000);
      api.picture(await rig.shot(desk, 'tidy-3-after-1280'));
      api.seen(`after: last line "${flat(await desk.page.locator('[data-tidy-last]').first().innerText().catch(() => '(none)'))}"; Clear now disabled ${await clear.isDisabled().catch(() => 'n/a')}`);
      api.seen(`rows after: ${(await desk.page.locator('[data-eligible]').allInnerTexts().catch(() => [])).map(flat).join(' || ')}`);
      await phone.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(3000);
      api.picture(await rig.shot(phone, 'tidy-4-after-390'));
      const after = dirs.map(snap).join('\n');
      rig.log(`=== FILES after TIDY ===\n${after}`);
      for (const [n, f] of Object.entries(folders)) {
        const was = snap(f) === before.split('\n').filter(Boolean).join('\n') ? '' : '';
        void was;
        api.seen(`${n}: folder ${existsSync(f) ? 'STILL THERE' : 'GONE'}; files now: ${shell(f, "find . -type f | wc -l").trim()}`);
      }
      // a ferret whose files went must still resume and be readable
      const gone = folders['Old stopped ferret'] as string;
      api.seen(`plain-a report.md exists after the press: ${existsSync(join(gone, 'report.md'))}; the link target untouched: ${existsSync(outsideTarget)} (${shell(outsideDir, 'cat price-list-original.txt').trim()}); the outside ferret's file kept: ${existsSync(join(folders['Stopped ferret OUTSIDE the worktree folder'] as string, 'report.md'))}`);
      const old = idOf['Old stopped ferret'] as string;
      const read = await rig.api(m, 'GET', `/v1/ferrets/${old}`);
      api.seen(`the cleared ferret's record: HTTP ${read.status}; ${flat(read.text).slice(0, 200)}`);
      await desk.page.goto(`${rig.app}/d/${m.daemonId}/ferrets/${old}/chat`, { waitUntil: 'domcontentloaded' });
      await sleep(3500);
      api.check((await text(desk)).includes('jam ledger'), 'the cleared stopped ferret can still be opened and read (its first message "jam ledger" is in the chat)');
      api.picture(await rig.shot(desk, 'tidy-5-cleared-ferret-chat-1280'));
      const resumed = await rig.fy(m, ['send', old, 'Please open report.md and tell me what is in it. Do you still have your files?']);
      api.seen(`resume by a message: fy send -> ${resumed.code} ${flat(resumed.out + resumed.err).slice(0, 160)}`);
      await sleep(15000);
      const st = await rig.ferrets(m);
      api.seen(`state of the cleared ferret after the message: ${st.find(f => f.id === old)?.state ?? '(not listed)'}`);
    });
  }

  rig.log(`STEPS: ${rig.results.map(r => `${r.id}=${r.verdict}`).join(' ')}`);
});
