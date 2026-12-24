/**
 * board-press.ts — THE WORK BOARD AS THE OWNER USES IT: real presses on the real page (Chrome, 390 + 1280) of a real compiled daemon in a throwaway home.
 *   bun scripts/morning-walk/board-press.ts [--out <dir>]
 * Claude is a STAND-IN here (no ferret is asked anything real). Every press: does the page do it, does it stand after a reload, does the command line (fy) say the same.
 * Before and after every press: the files of the machine's home with their hashes; a file that was there and is gone is printed LOST.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP as PRODUCTION_APP, type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

let APP = PRODUCTION_APP;
const argv = process.argv.slice(2);
const arg = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = arg('--out') ?? process.env.MW_OUT ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', `board-${stamp}`);
const STAND_IN = 'Claude is a STAND-IN (standin.ts), not a real account';
const ROWS: string[] = [];
const row = (id: string, what: string, page: string, reload: string, cli: string): void => { ROWS.push(`${id} | ${what} | page: ${page} | after reload: ${reload} | command line: ${cli}`); };

// ── snapshot of the machine's files ───────────────────────────────────────────────────────────────────────────────────────
type Snap = Map<string, string>;
const SKIP = /(\/logs\/|\/tmp\/|\.sock$|\/run\/|-wal$|-shm$|\.pid$|tmux|\/cache\/|\/browser)/;
const snap = (home: string): Snap => {
  const s: Snap = new Map();
  const walk = (dir: string, depth: number): void => {
    if (depth > 9) return;
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { return; }
    for (const n of names) {
      const p = join(dir, n);
      let st; try { st = statSync(p); } catch { continue; }
      if (st.isDirectory()) walk(p, depth + 1);
      else if (st.isFile() && !SKIP.test(p)) {
        let h = `size${st.size}`;
        if (st.size < 6_000_000) { try { h = createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 10); } catch { /* unreadable */ } }
        s.set(p.slice(home.length), h);
      }
    }
  };
  walk(home, 0);
  return s;
};
const diff = (a: Snap, b: Snap): { lost: string[]; added: number; changed: string[] } => {
  const lost: string[] = []; const changed: string[] = []; let added = 0;
  for (const [k, v] of a) { if (!b.has(k)) lost.push(k); else if (b.get(k) !== v) changed.push(k); }
  for (const k of b.keys()) if (!a.has(k)) added++;
  return { lost, added, changed };
};

// ── page helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────────
const bodyText = async (p: Phone): Promise<string> => flat(await p.page.locator('body').innerText().catch(() => ''));
const names = async (p: Phone, scope = 'body'): Promise<string[]> =>
  await p.page.locator(scope).first().evaluate(root => {
    const found: string[] = [];
    for (const el of Array.from(root.querySelectorAll('button, [role="tab"], [role="menuitem"], [role="radio"], input, textarea, select, a[href], summary'))) {
      const tag = el.tagName.toLowerCase();
      const text = ((el.getAttribute('aria-label') ?? '') || (el as HTMLElement).innerText || (el as HTMLInputElement).placeholder || '').replace(/\s+/g, ' ').trim();
      const item = `${tag}${text !== '' ? ':' + text.slice(0, 44) : ''}`;
      if (!found.includes(item)) found.push(item);
    }
    return found.slice(0, 120);
  }).catch(() => []);
const TASK = '[aria-label^="Task "]';
const taskText = async (p: Phone): Promise<string> => flat(await p.page.locator(TASK).first().innerText().catch(() => ''));
const dismiss = async (p: Phone): Promise<void> => { const n = p.page.getByRole('button', { name: 'Not now', exact: true }); if (await n.isVisible().catch(() => false)) await n.click({ timeout: 3000 }).catch(() => undefined); };
const go = async (p: Phone, m: Machine, path: string, settle = 3000): Promise<void> => { await p.page.goto(`${APP}/d/${m.daemonId}/${path}`, { waitUntil: 'domcontentloaded' }); await sleep(settle); await dismiss(p); };
const find = (p: Phone, re: RegExp) => p.page.getByRole('button', { name: re }).or(p.page.getByRole('link', { name: re })).or(p.page.getByRole('tab', { name: re })).first();
const tryClick = async (p: Phone, re: RegExp, wait = 1800): Promise<boolean> => {
  const el = find(p, re);
  if (!(await el.isVisible().catch(() => false))) return false;
  await el.click({ timeout: 5000 }).catch(() => undefined);
  await sleep(wait);
  return true;
};
const short = (p: Phone, m: Machine): string => p.page.url().replace(APP, '').replace(m.daemonId, '<d>').slice(0, 110);

const pressed = async (rig: Rig, api: StepApi, m: Machine, label: string, act: () => Promise<void>): Promise<{ lost: string[]; changed: number; added: number }> => {
  const before = snap(m.home);
  await act();
  await sleep(1200);
  const after = snap(m.home);
  const d = diff(before, after);
  api.seen(`[files] ${label}: before ${before.size}, after ${after.size}, changed ${d.changed.length}, added ${d.added}, LOST ${d.lost.length}${d.lost.length > 0 ? ': ' + d.lost.slice(0, 6).join(', ') : ''}`);
  if (d.lost.length > 0) api.broken(`${label}: ${d.lost.length} file(s) gone: ${d.lost.slice(0, 6).join(', ')}`);
  void rig;
  return { lost: d.lost, changed: d.changed.length, added: d.added };
};

await runWalk({ out, machines: ['Board'] }, async rig => {
  const m = await rig.startMachine('Board');
  APP = rig.app;
  rig.log(`board walk: build ${rig.build}; sha ${rig.sha}; ${STAND_IN}`);
  const phone = await rig.openApp(m, 'phone');
  const desk = await rig.openApp(m, 'desktop');
  const pages = [desk, phone];
  const fy = async (...a: string[]) => { const r = await rig.fy(m, a); rig.log(`fy ${a.slice(0, 4).join(' ')} -> ${r.code} ${flat(r.out + ' ' + r.err).slice(0, 200)}`); return r; };

  await rig.step('B0', 'SETUP: Work on, a made-up company, three tasks as a person writes them', async api => {
    api.seen(STAND_IN);
    const st = await fy('board', 'status', '--project', 'Walk Project'); api.seen(`fy board status: ${st.code} ${flat(st.out + st.err).slice(0, 200)}`);
    const on = await fy('board', 'on', '--project', 'Walk Project'); api.seen(`fy board on: ${on.code} ${flat(on.out + on.err).slice(0, 200)}`);
    const hold = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', 'Cora', 'Hello. You hold the cards.']);
    const holder = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(hold.out + hold.err)?.[1] ?? '';
    api.seen(`holder ferret ${holder} (${hold.code})`);
    writeFileSync(join(out, 'holder.id'), holder);
    const all = await rig.ferrets(m);
    const callName = all.find(x => x.id === holder)?.name ?? 'cora';
    api.seen(`holder callsign: ${callName}`);
    const mk = async (title: string, summary: string, extra: string[] = []) => {
      const r = await rig.fy(m, ['task', 'new', '--title', title, '--ask', 'made up for the walk', '--ask-source', 'walk', '--kind', 'feature', '--summary', summary, '--brief', summary, '--assignee', callName, '--project', 'Walk Project', '--public', ...extra]);
      if (r.code !== 0) { api.seen(`(owner create failed: ${flat(r.out + r.err).slice(0, 200)}); trying with the holder's session`); const r2 = await rig.fy(m, ['task', 'new', '--title', title, '--ask', 'made up for the walk', '--ask-source', 'walk', '--kind', 'feature', '--summary', summary, '--brief', summary, '--assignee', callName, '--project', 'Walk Project', '--public', '--session', holder, ...extra]); return /\b([FBIC]\d+)\b/u.exec(r2.out + r2.err)?.[1] ?? ''; }
      api.seen(`task new "${title}": ${r.code} ${flat(r.out + r.err).slice(0, 200)}`);
      return /\b([FBIC]\d+)\b/u.exec(r.out + r.err)?.[1] ?? '';
    };
    const a = await mk('Jam shop website', "Make Dolores's jam shop site: menu & prices (50% off)");
    const b = await mk('Label printer - drivers?', 'Find out which driver the label printer needs');
    const c = await mk('Fix: "Open" hours', 'Hours show 9-5 on the page, should be 8-6');
    writeFileSync(join(out, 'tasks.json'), JSON.stringify({ a, b, c, holder }));
    await sleep(2000);
    api.seen(`board after setup: ${flat((await rig.fy(m, ['task', 'show', a || 'F1'])).out).slice(0, 300)}`);
  });
  const meta = (): { a: string; b: string; c: string; holder: string } => JSON.parse(readFileSync(join(out, 'tasks.json'), 'utf8'));

  await rig.step('B1', 'NEW TASK BY THE PAGE: is there a control; the board and its five views', async api => {
    api.seen(STAND_IN);
    const t = meta();
    for (const p of pages) {
      await go(p, m, 'board', 4000);
      const list = await names(p);
      api.seen(`[${p.tag}] controls on /board: ${JSON.stringify(list).slice(0, 900)}`);
      api.seen(`[${p.tag}] page words: ${(await bodyText(p)).slice(0, 300)}`);
      api.picture(await rig.shot(p, `B1-board-${p.tag}`));
      const adders = list.filter(x => /new task|add task|add a task|create task|new card|\+ ?task/i.test(x));
      if (adders.length === 0) { api.notSeen(`[${p.tag}] NO control to make a task on the board page (page offers: see above); the repo doc says the page has no "Add task"`); row('B1', 'new task by the page', `NO CONTROL on the page (${p.tag})`, '-', `fy task new works (${t.a})`); }
      else { await tryClick(p, new RegExp(adders[0]!.replace(/^[a-z]+:/, ''), 'i')); api.seen(`[${p.tag}] pressed ${adders[0]}: ${(await bodyText(p)).slice(0, 200)}`); }
      // the five views
      for (const v of ['Kanban', 'Table', 'Tree', 'Dependencies', 'Archive']) {
        const ok = await tryClick(p, new RegExp(`^${v}$`, 'i'), 2200);
        const where = short(p, m);
        const txt = (await bodyText(p)).slice(0, 160);
        const stands = await (async () => { await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3000); await dismiss(p); return short(p, m) === where; })();
        api.check(ok, `[${p.tag}] view ${v}: pressed=${ok}; url ${where}; after reload same url=${stands}; page: ${txt}`);
        api.picture(await rig.shot(p, `B1-view-${v}-${p.tag}`));
        row('B1', `view ${v} (${p.tag})`, ok ? `opens (${where})` : 'NO tab', stands ? 'stands' : 'does not stand', '-');
      }
    }
  });

  await rig.step('B2', 'OPEN FROM THE BOARD, MOVE BETWEEN LANES, EDIT TITLE AND TEXT, ARCHIVE AND BRING BACK', async api => {
    api.seen(STAND_IN);
    const t = meta();
    for (const p of pages) {
      await go(p, m, 'board', 3500);
      await tryClick(p, /^Kanban$/i, 1500);
      const title = p.page.getByText('Jam shop website', { exact: false }).first();
      const vis = await title.isVisible().catch(() => false);
      api.check(vis, `[${p.tag}] the card "Jam shop website" is on the board: ${vis}`);
      if (!vis) { row('B2', `open card (${p.tag})`, 'card not on the board', '-', `fy task show ${t.a}`); continue; }
      const snapBefore = snap(m.home);
      await title.click({ timeout: 5000 }).catch(() => undefined); await sleep(3000);
      api.seen(`[${p.tag}] after pressing the card: ${short(p, m)}; controls: ${JSON.stringify((await names(p, 'body')).filter(x => !/^a:(Ferrets|Agenda|Waiting|Board|Projects)|Collapse the side|Ferret list|Pin |Actions for|Find Ctrl|^button:(Mine|All|Agents),/.test(x)))}`);
      api.picture(await rig.shot(p, `B2-task-${p.tag}`));
      const cli = flat((await rig.fy(m, ['task', 'show', t.a])).out).slice(0, 200);
      await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500); await dismiss(p);
      api.seen(`[${p.tag}] after reload: ${short(p, m)}; page words: ${(await bodyText(p)).slice(0, 260)}`);
      row('B2', `open card (${p.tag})`, `opens ${short(p, m)}`, 'still on the task', cli);
      // edit title/text
      api.seen(`[${p.tag}] ALL controls inside the task page: ${JSON.stringify(await names(p, TASK))}`);
      api.seen(`[${p.tag}] task page words: ${(await taskText(p)).slice(0, 700)}`);
      const edits = (await names(p, TASK)).filter(x => /edit|rename|title|save|description|notes?/i.test(x));
      api.seen(`[${p.tag}] edit-like controls on the task page: ${JSON.stringify(edits)}`);
      if (edits.length === 0) { api.notSeen(`[${p.tag}] NO control to edit title or text`); row('B2', `edit title and text (${p.tag})`, 'NO CONTROL on the page', '-', '`fy task edit` exists'); }
      // archive / bring back
      const arch = (await names(p, TASK)).filter(x => /archive|restore|bring back|reopen|close task|drop/i.test(x));
      api.seen(`[${p.tag}] archive-like controls: ${JSON.stringify(arch)}`);
      if (arch.length === 0) { api.notSeen(`[${p.tag}] NO control to archive or bring back`); row('B2', `archive / bring back (${p.tag})`, 'NO CONTROL on the page', '-', '`fy task drop` exists'); }
      else {
        const r = await pressed(rig, api, m, `archive (${p.tag})`, async () => { await tryClick(p, new RegExp(arch[0]!.replace(/^[a-z]+:/, ''), 'i'), 2500); });
        api.seen(`[${p.tag}] archive: lost ${r.lost.length}; page: ${(await bodyText(p)).slice(0, 200)}`);
      }
      // close
      const closed = await tryClick(p, /Back to the Board/i, 2000);
      api.check(closed, `[${p.tag}] Back to the Board pressed=${closed}; now ${short(p, m)}`);
      // move between lanes: drag the card to another lane (the page is read-only by its own comment)
      if (p === desk) {
        await go(p, m, 'board', 3500);
        const card = p.page.getByText('Label printer', { exact: false }).first();
        const lanes = await p.page.locator('[class*="lane"]').count().catch(() => 0);
        const bx = await card.boundingBox().catch(() => null);
        api.seen(`[${p.tag}] lanes on the page: ${lanes}; card box ${JSON.stringify(bx)}`);
        if (bx !== null) {
          const before = flat((await rig.fy(m, ['task', 'show', t.b])).out).slice(0, 300);
          await p.page.mouse.move(bx.x + 20, bx.y + 10); await p.page.mouse.down(); await p.page.mouse.move(bx.x + 520, bx.y + 20, { steps: 12 }); await p.page.mouse.up(); await sleep(2000);
          const after = flat((await rig.fy(m, ['task', 'show', t.b])).out).slice(0, 300);
          api.check(before === after, `[${p.tag}] dragging a card to another lane: the task is ${before === after ? 'UNCHANGED (page is read-only)' : 'CHANGED'}`);
          row('B2', 'move between lanes by drag (desktop)', 'nothing happens (read-only)', '-', before === after ? 'same stage' : 'stage changed');
        }
      }
    }
  });

  await rig.step('B3', 'TASK PAGE: Approve version N on a spec (once; the ferret hears it once), Open chat', async api => {
    api.seen(STAND_IN);
    const t = meta();
    // a spec for task c: triage, stage spec, spec file with the make template
    const tri = await rig.fy(m, ['task', 'triage', t.c, '--kind', 'make', '--size', 'small', '--risk', 'low']); api.seen(`triage: ${tri.code} ${flat(tri.out + tri.err).slice(0, 200)}`);
    const stg = await rig.fy(m, ['task', 'stage', t.c, 'spec']); api.seen(`stage spec: ${stg.code} ${flat(stg.out + stg.err).slice(0, 200)}`);
    const tpl = await rig.fy(m, ['task', 'spec', '--template', 'make']); api.seen(`spec template: ${tpl.code} ${tpl.out.length} chars`);
    const specFile = join(out, 'spec.md');
    const sec = (h: string, b: string): string => `## ${h}\n${b}\n\n`;
    writeFileSync(specFile, '# Fix the open hours\n\n' + sec('Goal', 'The page says 8-6 as the shop does.') + sec('Done when', 'The hours on the page read 8-6 and the shop owner has looked.') + sec('Approach', 'Change the hours text in the page and publish it.') + sec('Decisions', 'None.') + sec('Not doing', 'Any other page.') + sec('Risk', 'Low: one line of text.') + sec('Built check', 'Open the page and read the hours.'));
    const sp = await rig.fy(m, ['task', 'spec', t.c, '--file', specFile]); api.seen(`spec write: ${sp.code} ${flat(sp.out + sp.err).slice(0, 300)}`);
    await sleep(2000);
    const tri2 = await rig.fy(m, ['task', 'triage', t.b, '--kind', 'make', '--size', 'small', '--risk', 'low']); await rig.fy(m, ['task', 'stage', t.b, 'spec']);
    writeFileSync(join(out, 'spec2.md'), readFileSync(specFile, 'utf8').replace('open hours', 'label printer'));
    const sp2 = await rig.fy(m, ['task', 'spec', t.b, '--file', join(out, 'spec2.md')]); api.seen(`second spec for ${t.b}: ${tri2.code} ${sp2.code} ${flat(sp2.out + sp2.err).slice(0, 160)}`);
    await sleep(2000);
    for (const p of pages) {
      const tid = p === desk ? t.c : t.b;
      await go(p, m, `board/${tid}`, 3500);
      api.seen(`[${p.tag}] task page ${t.c}: ${short(p, m)}; controls: ${JSON.stringify(await names(p)).slice(0, 700)}`);
      api.picture(await rig.shot(p, `B3-spec-${p.tag}`));
      const btn = find(p, /Approve version/i);
      const there = await btn.isVisible().catch(() => false);
      api.check(there, `[${p.tag}] "Approve version N" is on the page: ${there}`);
      if (there) {
        const label = flat(await btn.innerText().catch(() => ''));
        const heard = async (): Promise<number> => { const tr = await rig.fy(m, ['transcript', t.holder, '--json', '--limit', '200']); return (tr.out.match(/approv/gi) ?? []).length; };
        const q0 = await heard();
        const r = await pressed(rig, api, m, `Approve (${p.tag})`, async () => { await btn.click({ timeout: 5000 }).catch(() => undefined); await sleep(2500); });
        const text = (await taskText(p)).slice(0, 360);
        await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3500); await dismiss(p);
        const text2 = (await taskText(p)).slice(0, 360);
        const again = await find(p, /Approve version/i).isVisible().catch(() => false);
        const show = flat((await rig.fy(m, ['task', 'show', tid])).out).slice(0, 260);
        const spec = await rig.fy(m, ['task', 'show', tid, '--yaml']);
        const approvedCount = (spec.out.match(/approved/gi) ?? []).length;
        const q1 = await heard();
        api.seen(`[${p.tag}] pressed "${label}": page after: ${text}; after reload: ${text2}; button still there=${again}; fy task show: ${show}; 'approved' occurrences in yaml ${approvedCount}; holder transcript mentions of 'approv' went ${q0} -> ${q1}`);
        const hist = flat((await rig.fy(m, ['task', 'show', tid])).out); const hi = hist.indexOf('History');
        api.seen(`[${p.tag}] task history after Approve: ${hist.slice(hi, hi + 900)}`);
        const qq = flat((await rig.fy(m, ['queue', t.holder])).out); api.seen(`[${p.tag}] holder queue after Approve: ${qq.slice(0, 500)}`);
        const ag = flat((await rig.fy(m, ['agenda', 'ls'])).out); api.seen(`[${p.tag}] agenda after Approve: ${ag.slice(0, 400)}`);
        api.picture(await rig.shot(p, `B3-approved-${p.tag}`));
        row('B3', `Approve version (${p.tag})`, `pressed "${label}"; ${text.slice(0, 60)}`, again ? 'button still offered' : 'no longer offered', show.slice(0, 120));
        if (r.lost.length > 0) api.broken(`approve lost files ${r.lost.join(',')}`);
      }
    }
    // Open chat: the card a ferret holds
    for (const p of pages) {
      await go(p, m, `board/${t.a}`, 3500);
      const asg = await rig.fy(m, ['task', 'assign', t.a, t.holder]); if (p === desk) api.seen(`assign: ${asg.code} ${flat(asg.out + asg.err).slice(0, 200)}`);
      await go(p, m, `board/${t.a}`, 3500);
      const opened = await tryClick(p, /Open chat/i, 3000);
      api.check(opened, `[${p.tag}] "Open chat" pressed=${opened}; now ${short(p, m)}; page: ${(await bodyText(p)).slice(0, 160)}`);
      api.picture(await rig.shot(p, `B3-openchat-${p.tag}`));
      row('B3', `Open chat (${p.tag})`, opened ? `goes to ${short(p, m)}` : 'NO such button for this card', '-', `holder ${t.holder}`);
    }
  });

  await rig.step('B4', 'LINK TO A SECOND TASK, THEN CLOSE', async api => {
    api.seen(STAND_IN);
    const t = meta();
    const dep = await rig.fy(m, ['task', 'depend', t.a, t.b]); api.seen(`depend ${t.a} -> ${t.b}: ${dep.code} ${flat(dep.out + dep.err).slice(0, 200)}`);
    for (const p of pages) {
      await go(p, m, `board/${t.a}`, 3500);
      const chips = await p.page.locator(`a[href*="${t.b}"], [data-fy-reference]`).allInnerTexts().catch(() => []);
      api.seen(`[${p.tag}] link chips on the task page: ${JSON.stringify(chips).slice(0, 300)}; controls: ${JSON.stringify((await names(p)).filter(x => !/^a:(Ferrets|Agenda|Waiting|Board|Projects)|Collapse the side|Ferret list|Pin |Actions for|Find Ctrl|^button:(Mine|All|Agents),/.test(x)))}; words: ${(await bodyText(p)).slice(300, 900)}`);
      const chip = p.page.locator(TASK).getByText(new RegExp(`&${t.b}\\b`)).first();
      api.seen(`[${p.tag}] chip tag/href: ${JSON.stringify(await chip.evaluate(e => ({ tag: e.tagName, href: e.getAttribute('href'), role: e.getAttribute('role') })).catch(() => null))}`);
      const ok = await chip.isVisible().catch(() => false);
      api.seen(`[${p.tag}] chip element: ${JSON.stringify(await chip.evaluate(e => { let n: Element | null = e; const path: string[] = []; for (let i = 0; i < 5 && n; i++, n = n.parentElement) path.push(`${n.tagName}${n.getAttribute('href') !== null ? '[href=' + n.getAttribute('href') + ']' : ''}${n.getAttribute('role') !== null ? '[role=' + n.getAttribute('role') + ']' : ''}`); return path; }).catch(() => null))}`);
      if (ok) { const u0 = p.page.url(); await chip.click({ timeout: 5000 }).catch(() => undefined); await sleep(2500); api.seen(`[${p.tag}] url before ${u0.slice(-30)} after ${p.page.url().slice(-30)}; task page words after: ${(await taskText(p)).slice(0, 260)}`); }
      api.check(ok, `[${p.tag}] the link to the second task: shown=${ok}; after pressing ${short(p, m)}; page: ${(await bodyText(p)).slice(0, 140)}`);
      api.picture(await rig.shot(p, `B4-second-${p.tag}`));
      await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(3000);
      const stays = short(p, m).includes(t.b);
      const closed = await tryClick(p, /Back to the Board|Close/i, 2200);
      api.check(closed, `[${p.tag}] close pressed=${closed}; now ${short(p, m)}; reload stood on ${t.b}: ${stays}`);
      row('B4', `link then close (${p.tag})`, ok ? `opens ${t.b}` : 'no link chip', stays ? 'stands' : 'does not stand', `depend ${dep.code}`);
    }
  });

  await rig.step('B9', 'RESULT TABLE', async api => { for (const r of ROWS) api.seen(r); mkdirSync(out, { recursive: true }); writeFileSync(join(out, 'ROWS.txt'), ROWS.join('\n') + '\n'); void existsSync; });
});
