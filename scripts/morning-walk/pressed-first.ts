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
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const only = arg('--only')?.split(',');
const want = (id: string): boolean => only === undefined || only.includes(id);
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

const ids = { clean: '', dirty: '', unpushed: '', busy: '' };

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

const setup = async (rig: Rig, m: Machine, base: string, titleA: string, titleB: string): Promise<void> => {
  const origin = join(base, 'origin-jam.git');
  const main = join(base, titleA);
  mkdirSync(base, { recursive: true });
  sh(base, 'init', '-q', '--bare', '-b', 'main', origin);
  sh(base, 'clone', '-q', origin, main);
  writeFileSync(join(main, 'index.html'), '<h1>Marlowe & Finch Jam Co.</h1>\n');
  writeFileSync(join(main, 'prices.txt'), 'plum 4.50\nquince 5.25\n');
  sh(main, 'add', '.');
  sh(main, 'commit', '-q', '-m', 'first page of the jam shop');
  sh(main, 'push', '-q', '-u', 'origin', 'main');
  const loose = join(base, 'loose');
  mkdirSync(loose, { recursive: true });
  for (const [kind, branch] of [
    ['clean', 'jam/clean'],
    ['dirty', 'jam/dirty'],
    ['unpushed', 'jam/unpushed'],
    ['busy', 'jam/busy'],
  ] as const) {
    const dir = join(loose, kind);
    sh(main, 'worktree', 'add', '-q', '-b', branch, dir, 'main');
    sh(dir, 'push', '-q', '-u', 'origin', branch);
    ids[kind] = dir;
  }
  writeFileSync(join(ids.dirty, 'prices.txt'), 'plum 4.80 (edited, not saved in git)\n');
  writeFileSync(join(ids.dirty, 'notes-for-rosa.txt'), 'call the jar supplier\n');
  writeFileSync(join(ids.unpushed, 'spring-sale.html'), '<p>Spring sale: two jars for one</p>\n');
  sh(ids.unpushed, 'add', '.');
  sh(ids.unpushed, 'commit', '-q', '-m', 'spring sale banner (not pushed yet)');
  const added = await rig.fy(m, ['project', 'add', main, '--name', titleA]);
  rig.log(`project add A: ${added.code} ${flat(added.out + added.err).slice(0, 160)}`);
  // a second project: only a clean loose worktree, to press the "keep them" choice on
  const main2 = join(base, titleB);
  sh(base, 'clone', '-q', origin, main2);
  const keepDir = join(base, 'loose-b', 'clean');
  sh(main2, 'worktree', 'add', '-q', '-b', 'jam/b-clean', keepDir, 'main');
  sh(keepDir, 'push', '-q', '-u', 'origin', 'jam/b-clean');
  const addedB = await rig.fy(m, ['project', 'add', main2, '--name', titleB]);
  rig.log(`project add B: ${addedB.code} ${flat(addedB.out + addedB.err).slice(0, 160)}`);
  // a ferret that works in the "busy" checkout
  const ferret = await rig.fy(m, [
    'new',
    '--runtime',
    'claude-default',
    '--cwd',
    ids.busy,
    '--name',
    'Jam busy helper',
    'SLOW20 tidy the price list',
  ]);
  rig.log(`busy ferret: ${ferret.code} ${flat(ferret.out + ferret.err).slice(0, 160)}`);
  await sleep(4000);
};

const listAll = (): string => [ids.clean, ids.dirty, ids.unpushed, ids.busy].map(snap).join('\n');

await runWalk({ out, machines: ['Jam'] }, async rig => {
  const m = await rig.startMachine('Jam');
  const TITLE_A = 'Jam shop website';
  const TITLE_B = 'Jam shop (v2) & co.';
  const base = join(process.env.HOME ?? '/tmp', 'mw-pressed', stamp);
  const mainA = join(base, TITLE_A);
  await setup(rig, m, base, TITLE_A, TITLE_B);
  const desk = await rig.openApp(m, 'desktop');
  const phone = await rig.openApp(m, 'phone');
  const logSnap = (label: string): void => rig.log(`=== FILES ${label} ===\n${listAll()}`);
  logSnap('start');
  const worktreeList = (): string[] =>
    sh(mainA, 'worktree', 'list', '--porcelain')
      .out.split('\n')
      .filter(l => l.startsWith('worktree '))
      .map(l => l.slice(9));

  // ── MOVE ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (want('move')) {
    await rig.step('MOVE', 'Project settings: "Move to the project’s worktree root"', async api => {
      if (!(await openSettings(rig, desk, m, TITLE_A, api))) return;
      api.picture(await rig.shot(desk, 'move-1-settings-1280'));
      rig.log(`settings page text (first 900): ${(await text(desk)).slice(0, 900)}`);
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
        if (await openSettings(rig, phone, m, TITLE_A, api)) {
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

  // ── REMOVE ────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (want('remove')) {
    await rig.step('REMOVE', 'Project settings: "Remove project…" (cancel, choices, ticks, confirm)', async api => {
      const wts = worktreeList();
      rig.log(`worktrees now: ${wts.join(' | ')}`);
      const movedClean = wts.find(w => w.includes('-worktrees') && /clean/.test(w));
      if (movedClean !== undefined) writeFileSync(join(movedClean, 'draft-label.txt'), 'raspberry label draft\n');
      const files0 = wts.map(snap).join('\n');
      rig.log(`=== FILES before REMOVE ===\n${files0}`);
      if (!(await openSettings(rig, desk, m, TITLE_A, api))) return;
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
      // a phone look at the same ask
      if (await openSettings(rig, phone, m, TITLE_A, api)) {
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
      api.check(/jam shop website/i.test(stillListed), `the project is still listed after Keep it: ${stillListed.slice(0, 200)}`);
      // ASK again: the remove choice demands the ticks; the keep choice shows no losses
      await desk.page.locator('[data-remove-ask]').first().click();
      await sleep(3000);
      const confirmBtn = desk.page.locator('[data-remove-confirm]').first();
      api.check(
        (await confirmBtn.isDisabled().catch(() => false)) || loss === '',
        `with losses named, the confirm button is DISABLED until each is ticked (disabled: ${await confirmBtn.isDisabled().catch(() => 'n/a')})`,
      );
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
      await confirmBtn.click();
      await sleep(8000);
      api.seen(`after confirm: ${(await text(desk)).slice(0, 500)}`);
      api.picture(await rig.shot(desk, 'remove-5-after-confirm-1280'));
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
      const plain = join(base, 'jam-notes-folder');
      mkdirSync(plain, { recursive: true });
      const mk = async (name: string, brief: string): Promise<string> => {
        const folder = join(plain, name);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, 'scratch-notes.txt'), `${name}: made-up scratch for the jam shop\n`.repeat(2000));
        const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', folder, '--name', name, brief]);
        rig.log(`tidy ferret ${name}: ${r.code} ${flat(r.out + r.err).slice(0, 160)}`);
        return /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
      };
      const stopped = await mk('Stopped ferret', 'jam ledger');
      await mk('Idle ferret', 'jam list');
      await mk('Running ferret', 'SLOW60 jam work');
      await sleep(5000);
      if (stopped !== '') rig.log(`fy stop: ${flat((await rig.fy(m, ['stop', stopped])).out).slice(0, 160)}`);
      await sleep(3000);
      const dirs = ['Stopped ferret', 'Idle ferret', 'Running ferret'].map(n => join(plain, n));
      rig.log(`=== FILES before TIDY ===\n${dirs.map(snap).join('\n')}`);
      await desk.page.goto(`${rig.app}/d/${m.daemonId}/settings`, { waitUntil: 'domcontentloaded' });
      await sleep(2500);
      const link = desk.page.locator('a[href*="/settings"]', { hasText: /Tidy/i }).first();
      if (!(await link.isVisible().catch(() => false))) {
        api.broken(`no Tidy entry in settings: ${await names(desk)}`);
        return;
      }
      await link.click();
      await sleep(2500);
      rig.log(`TIDY page: ${(await text(desk)).slice(0, 900)}`);
      api.picture(await rig.shot(desk, 'tidy-1-before-1280'));
      const clear = desk.page.getByRole('button', { name: /Clear now/ }).first();
      api.seen(`Clear now disabled: ${await clear.isDisabled().catch(() => 'n/a')}; total "${flat(await desk.page.locator('[data-tidy-total]').first().innerText().catch(() => ''))}"`);
      api.seen(`rows: ${(await desk.page.locator('[data-eligible]').allInnerTexts().catch(() => [])).map(flat).join(' || ')}`);
    });
  }

  rig.log(`STEPS: ${rig.results.map(r => `${r.id}=${r.verdict}`).join(' ')}`);
});
