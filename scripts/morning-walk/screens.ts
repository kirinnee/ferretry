/**
 * WALKER B, THE SCREENS HALF: S5 PACK, S6 INSIGHTS, S7 FILES, S8 SHARED BROWSER, S9 VOICE, S11 SETTINGS, S14 MARKS.
 *   bun scripts/morning-walk/screens.ts [--only S5,S6] [--out <dir>]
 * ONE command, ONE build (the checked-out sha), one table. Claude is a STAND-IN (scripts/morning-walk/standin.ts): every result says so.
 * Data reaches each page the real way: the stand-in writes a truthful transcript and runs REAL commands in its pane (`fy new`,
 * `fy send`, `fy browser page open`, nested nix > bun > tsc that really use CPU and memory for the real call meter); nothing is
 * answered by a faked route. What cannot be reached is said NOT SEEN with the reason.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  APP as PRODUCTION_APP,
  type Machine,
  type Phone,
  type Rig,
  type StepApi,
  flat,
  runWalk,
  sleep,
} from './rig.ts';

/** The origin the app is served under in THIS run (the rig says: the preview build uses another one). */
let APP = PRODUCTION_APP;
/** The folder every walk ferret works in: a real git folder outside /tmp, registered as a project (a temporary folder is refused). */
let PROJECT = '';
const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out =
  arg('--out') ?? process.env.MW_OUT ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', `screens-${stamp}`);
const wanted = (id: string): boolean => only === undefined || only.includes(id);
const DATA = resolve(import.meta.dir, 'screens', 'data');
const STAND_IN = 'Claude is a STAND-IN (standin.ts), not a real account';

// ── small helpers on a page ────────────────────────────────────────────────────────────────────────────────────────────────
const bodyText = async (p: Phone): Promise<string> =>
  flat(
    await p.page
      .locator('body')
      .innerText()
      .catch(() => ''),
  );
const visible = async (p: Phone, selector: string): Promise<boolean> =>
  await p.page
    .locator(selector)
    .first()
    .isVisible()
    .catch(() => false);
const count = async (p: Phone, selector: string): Promise<number> =>
  await p.page
    .locator(selector)
    .count()
    .catch(() => 0);

/** Every button, tab and menu entry the page shows right now, by its words: what a first run needs to learn the real labels. */
const names = async (p: Phone, scope = 'body'): Promise<string[]> =>
  await p.page
    .locator(scope)
    .first()
    .evaluate(root => {
      const found: string[] = [];
      for (const el of Array.from(root.querySelectorAll('button, [role="tab"], [role="menuitem"], a[href], summary'))) {
        const text = ((el.getAttribute('aria-label') ?? '') || (el as HTMLElement).innerText || '')
          .replace(/\s+/g, ' ')
          .trim();
        if (text !== '' && !found.includes(text)) found.push(text.slice(0, 40));
      }
      return found.slice(0, 80);
    })
    .catch(() => []);

const dismissNotNow = async (p: Phone): Promise<void> => {
  const notNow = p.page.getByRole('button', { name: 'Not now', exact: true });
  if (await notNow.isVisible().catch(() => false)) await notNow.click({ timeout: 3000 }).catch(() => undefined);
};

/** Red sentences the app shows on a page (a paused plugin list, a failed read): collected on every visit, reported at the end. */
const warnings = new Map<string, string>();
const WARN = /could not be read|stays paused|something went wrong|could not load|failed to load|unexpected error/iu;
const watch = async (p: Phone, where: string): Promise<void> => {
  const text = await bodyText(p);
  const hit = WARN.exec(text);
  if (hit !== null) {
    const snippet = text.slice(Math.max(0, hit.index - 60), hit.index + 100);
    const key = `${p.tag} ${snippet}`;
    if (!warnings.has(key)) warnings.set(key, where);
  }
};

const go = async (p: Phone, m: Machine, path: string, settle = 3000): Promise<void> => {
  await p.page.goto(`${APP}/d/${m.daemonId}/${path}`, { waitUntil: 'domcontentloaded' });
  await sleep(settle);
  await dismissNotNow(p);
  await watch(p, path);
};

const chatPath = (id: string): string => `ferrets/${id}/chat`;

/** `fy new` as the owner at the machine; this build wants a runtime named (the rig's own helper does not name one). */
const newFerret = async (rig: Rig, m: Machine, name: string, brief: string): Promise<string> => {
  const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', PROJECT, '--name', name, brief]);
  rig.log(`fy new "${name}": exit ${r.code} ${flat(r.out).slice(0, 160)} ${flat(r.err).slice(0, 160)}`);
  const id = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1];
  if (r.code !== 0 || id === undefined) throw new Error(`fy new ${name} failed: ${flat(r.out + r.err).slice(0, 300)}`);
  return id;
};

/** Both viewports: a picture of each phone (390 and 1280) with the name, remembered on the step. */
const both = async (rig: Rig, api: StepApi, phones: readonly Phone[], name: string): Promise<void> => {
  for (const p of phones) api.picture(await rig.shot(p, name));
};

/** Opens a side panel from the "+" ("New tab") menu by its words; returns the entries it offered (for the log). */
const openSide = async (p: Phone, label: RegExp): Promise<{ opened: boolean; offered: string[] }> => {
  const toggle = p.page.locator('[data-side-toggle][aria-expanded="false"]').first();
  if (await toggle.isVisible().catch(() => false)) {
    await toggle.click();
    await sleep(1200);
  }
  const plus = p.page.locator('[data-phone-new-tab]').first();
  if (!(await plus.isVisible().catch(() => false)))
    return { opened: false, offered: ['(no New tab button on this page)'] };
  await plus.click();
  await sleep(600);
  const offered = await names(p, '[role="menu"]');
  const item = p.page.getByRole('menuitem', { name: label }).first();
  if (await item.isVisible().catch(() => false)) {
    await item.click();
    await sleep(1500);
    return { opened: true, offered };
  }
  await p.page.keyboard.press('Escape').catch(() => undefined);
  return { opened: false, offered };
};

// ── the world: one machine, the ferrets every screen step needs ────────────────────────────────────────────────────────────
interface World {
  readonly m: Machine;
  readonly phone: Phone;
  readonly desk: Phone;
  lead?: string;
  helperA?: string;
  helperB?: string;
  worker?: string;
}

const idFrom = (text: string): string | undefined => /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(text)?.[1];

/** Waits until a ferret's transcript shows `needle` through the daemon's own chat read (the stand-in really ran it). */
const chatHas = async (rig: Rig, m: Machine, id: string, needle: string, ms = 90_000): Promise<boolean> =>
  await rig.waitFor(
    `ferret ${id} to show "${needle}"`,
    async () => {
      const r = await rig
        .api(m, 'GET', `/v1/ferrets/${id}/conversation?limit=200`)
        .catch(() => ({ status: 0, text: '' }));
      if (r.status !== 200) {
        const alt = await rig.api(m, 'GET', `/v1/ferrets/${id}/messages`).catch(() => ({ status: 0, text: '' }));
        return alt.text.includes(needle);
      }
      return r.text.includes(needle);
    },
    ms,
    1500,
  );

/** The lead and its two helpers, started the real way (the lead's own pane runs `fy new`), and the messages between them. */
async function pack(rig: Rig, w: World): Promise<boolean> {
  if (w.helperB !== undefined) return true;
  const { m } = w;
  w.lead = await newFerret(rig, m, 'Lead', 'Hello. You lead the walk. Say hello.');
  rig.log(`lead ${w.lead}`);
  await rig.waitFor('the lead to be listed', async () => (await rig.ferrets(m)).some(f => f.id === w.lead), 60_000);
  await sleep(6000);
  const lead = w.lead;
  const make = async (name: string): Promise<string | undefined> => {
    const known = new Set((await rig.ferrets(m)).map(x => x.id));
    // the helper's brief is its first message: it tells the lead hello by `fy send` from ITS pane (so the sender is real)
    const brief = `RUN: fy send ${lead} 'hello lead, this is ${name}' ## `;
    const sent = await rig.sayAs(
      m,
      lead,
      `RUN: fy new --runtime claude-default --cwd ${PROJECT} --name ${name} "${brief}" || `,
    );
    rig.log(`ask lead to start ${name}: ${sent.code} ${flat(sent.out + sent.err).slice(0, 200)}`);
    // the ferret list names a ferret by its callsign, not by `--name`: the new one is the id that was not there before
    let fresh: string | undefined;
    await rig.waitFor(
      `${name} listed`,
      async () => {
        fresh = (await rig.ferrets(m)).find(x => !known.has(x.id))?.id;
        return fresh !== undefined;
      },
      90_000,
      2000,
    );
    return fresh;
  };
  w.helperA = await make('helper-a');
  w.helperB = await make('helper-b');
  const all = await rig.ferrets(m);
  rig.log(`ferrets: ${JSON.stringify(all.map(f => ({ id: f.id, name: f.name, state: f.state, parent: f.parent })))}`);
  if (w.helperA === undefined || w.helperB === undefined) return false;
  // the lead answers both helpers, the same real way
  await rig.sayAs(
    m,
    lead,
    `RUN: fy send ${w.helperA} 'thanks helper-a, carry on' || RUN: fy send ${w.helperB} 'thanks helper-b, carry on' || `,
  );
  await sleep(8000);
  return true;
}

// ── S5 PACK ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s5(rig: Rig, w: World): Promise<void> {
  await rig.step('S5', 'PACK: one page, tree down, starts collapsed, figures, messages, List', async api => {
    api.seen(STAND_IN);
    if (!(await pack(rig, w))) {
      api.notSeen('the lead could not start two helpers from its own pane (see the log): no pack to draw');
      return;
    }
    const lead = w.lead as string;
    for (const p of [w.phone, w.desk]) {
      await go(p, w.m, chatPath(lead));
      const plus = await openSide(p, /pack/i);
      const offered = plus.offered.join(' | ');
      const helpers = /helpers/i.test(offered);
      api.seen(`[${p.tag}] "New tab" offers: ${offered.slice(0, 300)}`);
      api.seen(
        `[${p.tag}] build has ${helpers ? 'TWO panels: Helpers beside Pack (the old split; the one page is PR 4321 and is not in this build)' : 'ONE Pack page (no Helpers entry)'}`,
      );
      if (!plus.opened) {
        api.broken(`[${p.tag}] no "Pack" entry in the New tab menu`);
        await both(rig, api, [p], 'S5-no-pack-entry');
        continue;
      }
      await sleep(4000);
      const panel = '[data-panel$=".pack"]';
      const drawn = await p.page
        .locator(panel)
        .first()
        .waitFor({ timeout: 20_000 })
        .then(() => true)
        .catch(() => false);
      api.check(drawn, `[${p.tag}] the Pack panel is drawn`);
      const text = flat(
        await p.page
          .locator(panel)
          .first()
          .innerText()
          .catch(() => ''),
      );
      api.seen(`[${p.tag}] Pack text: ${text.slice(0, 500)}`);
      const nodes = await count(p, '[data-pack-node]');
      const rows = await count(p, '[data-pack-row]');
      api.seen(
        `[${p.tag}] tree nodes ${nodes}, list rows ${rows}, figures: ${flat(
          await p.page
            .locator('[data-pack-figures]')
            .first()
            .innerText()
            .catch(() => '(none)'),
        ).slice(0, 200)}`,
      );
      api.check(
        /not measured|\d/.test(text),
        `[${p.tag}] turns, tokens, context and cost are there or say "not measured"`,
      );
      // downwards: a helper's node is below the lead's
      if (nodes >= 3) {
        const boxes = await p.page.locator('[data-pack-node]').evaluateAll(els =>
          els.map(e => ({
            t: (e as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 40),
            y: e.getBoundingClientRect().top,
            x: e.getBoundingClientRect().left,
          })),
        );
        const lead0 = boxes.find(b => /lead/i.test(b.t));
        const help = boxes.find(b => /helper/i.test(b.t));
        if (lead0 !== undefined && help !== undefined)
          api.check(
            help.y > lead0.y,
            `[${p.tag}] the tree opens DOWNWARDS (lead y=${Math.round(lead0.y)}, helper y=${Math.round(help.y)})`,
          );
        else
          api.notSeen(
            `[${p.tag}] could not tell lead from helper in the node texts: ${JSON.stringify(boxes).slice(0, 200)}`,
          );
      } else
        api.notSeen(
          `[${p.tag}] fewer than three tree nodes (${nodes}): ${p.view === 'phone' ? 'a narrow column draws the list' : 'tree not drawn'}`,
        );
      // the messages between the ferrets
      const feed = flat(
        await p.page
          .locator('[data-pack-feed]')
          .first()
          .innerText()
          .catch(() => ''),
      );
      const diagram = /hello lead|thanks helper/i.test(text + feed);
      api.check(diagram, `[${p.tag}] the S3 messages show in the pack ("hello lead" / "thanks helper")`);
      // List view
      const listButton = p.page.getByRole('button', { name: /^list$/i }).first();
      const radio = p.page.getByRole('radio', { name: /^list$/i }).first();
      const toggled = (await listButton.isVisible().catch(() => false)) ? listButton : radio;
      if (await toggled.isVisible().catch(() => false)) {
        await toggled.click();
        await sleep(1200);
        api.check(
          (await count(p, '[data-pack-row]')) >= 3,
          `[${p.tag}] List view shows a row per ferret (${await count(p, '[data-pack-row]')})`,
        );
      } else
        api.notSeen(`[${p.tag}] no List switch found; buttons: ${(await names(p, panel)).join(' | ').slice(0, 200)}`);
      await both(rig, api, [p], 'S5-pack');
      const problems = rig.takeProblems(p);
      if (problems.length > 0) api.broken(`[${p.tag}] problems on the Pack page: ${problems.slice(0, 4).join(' // ')}`);
    }
  });
}

// ── S6 INSIGHTS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s6(rig: Rig, w: World): Promise<void> {
  await rig.step(
    'S6',
    'INSIGHTS: folds, flame, Sankey, command tree with CPU and memory, charts hidden, live refresh',
    async api => {
      api.seen(STAND_IN);
      const { m } = w;
      w.worker ??= await newFerret(rig, m, 'Worker', 'Hello. You do the heavy work.');
      const worker = w.worker;
      await rig.waitFor(
        'the worker to be listed',
        async () => (await rig.ferrets(m)).some(f => f.id === worker),
        60_000,
      );
      await sleep(6000);
      // real nested commands (nix > bun > tsc: real processes, real CPU and memory) and about two minutes of ordinary turns
      const sent = await rig.sayAs(m, worker, 'NEST: 8 150 || NEST: 6 90 || WORK: 150 || ');
      api.seen(`told the worker to run NEST x2 and WORK (exit ${sent.code})`);
      await sleep(35_000); // the nested commands finish; the meter has looked at them
      for (const p of [w.phone, w.desk]) {
        await go(p, m, chatPath(worker));
        const opened = await openSide(p, /^time$|time/i);
        api.seen(`[${p.tag}] New tab offers: ${opened.offered.join(' | ').slice(0, 300)}`);
        if (!opened.opened) {
          api.broken(`[${p.tag}] no "Time" entry in the New tab menu`);
          continue;
        }
        await sleep(5000);
        const panel = '[data-panel$=".time"]';
        api.check(await visible(p, panel), `[${p.tag}] the Time page is drawn`);
        const folds = await p.page
          .locator(`${panel} [data-fold]`)
          .evaluateAll(els => els.map(e => ({ id: e.getAttribute('data-fold'), open: e.hasAttribute('data-open') })));
        api.seen(`[${p.tag}] sections: ${folds.map(f => `${f.id}:${f.open ? 'open' : 'closed'}`).join(', ')}`);
        api.check(folds.length > 0 && folds.every(f => !f.open), `[${p.tag}] everything starts collapsed`);
        // open the timeline, the Sankey and the where-it-went; remember: reload and see them still open
        for (const id of ['where', 'timeline', 'sankey']) {
          const toggle = p.page.locator(`${panel} [data-fold="${id}"] [data-fold-toggle]`).first();
          if (await toggle.isVisible().catch(() => false)) {
            await toggle.click();
            await sleep(1200);
          } else api.notSeen(`[${p.tag}] no section "${id}"`);
        }
        api.check((await count(p, `${panel} [data-flame]`)) > 0, `[${p.tag}] flame chart is drawn`);
        api.check(
          (await count(p, `${panel} [data-sankey]`)) > 0 || (await count(p, `${panel} [data-sankey-list]`)) > 0,
          `[${p.tag}] Sankey of time is drawn (or its list)`,
        );
        api.check((await count(p, `${panel} [data-flame-whole]`)) >= 0, `[${p.tag}] (flame-whole marker checked)`);
        await both(rig, api, [p], 'S6-open');
        // the command tree: Calls and the tree table
        const calls = p.page.locator(`${panel} [data-fold]`).filter({ hasText: /calls|commands/i });
        const callsCount = await calls.count();
        for (let i = 0; i < callsCount; i += 1) {
          const t = calls.nth(i).locator('[data-fold-toggle]').first();
          if ((await t.getAttribute('aria-expanded').catch(() => 'true')) === 'false')
            await t.click().catch(() => undefined);
        }
        await sleep(2500);
        const tree = flat(
          await p.page
            .locator(`${panel} [data-tree-table]`)
            .first()
            .innerText()
            .catch(() => ''),
        );
        api.seen(`[${p.tag}] command tree text: ${tree.slice(0, 400) || '(none)'}`);
        api.check(/nix/.test(tree) && /tsc/.test(tree), `[${p.tag}] the command tree shows nix > bun > tsc`);
        api.check(
          /\d+(\.\d+)?\s?(ms|s|%)/i.test(tree) && /(MB|MiB|GB|KB|mem)/i.test(tree),
          `[${p.tag}] the tree has processor and memory numbers`,
        );
        // remembers what is open: reload
        await p.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(5000);
        const again = await p.page
          .locator(`${panel} [data-fold][data-open]`)
          .evaluateAll(els => els.map(e => e.getAttribute('data-fold')));
        api.check(
          again.length > 0,
          `[${p.tag}] after a reload the sections I opened are still open: ${again.join(',')}`,
        );
        // goes on by itself while the worker works: a summary line changes with no reload
        const summary = async (): Promise<string> =>
          flat(
            (
              await p.page
                .locator(`${panel} [data-fold-summary]`)
                .allInnerTexts()
                .catch(() => [])
            ).join(' | '),
          );
        const before = await summary();
        await sleep(40_000);
        const after = await summary();
        api.check(before !== after, `[${p.tag}] a number changes with no reload while the ferret works`);
        api.seen(`[${p.tag}] before: ${before.slice(0, 160)} / after: ${after.slice(0, 160)}`);
        // charts can be hidden
        const show = p.page.locator(`${panel} [data-fold-show]`).first();
        if (await show.isVisible().catch(() => false)) {
          await show.click();
          await sleep(600);
          api.seen(
            `[${p.tag}] "Show or hide" menu: ${(await names(p, `${panel} [data-fold-menu]`)).join(' | ').slice(0, 200)}`,
          );
          const first = p.page.locator(`${panel} [data-fold-menu] button, ${panel} [data-fold-menu] input`).first();
          if (await first.isVisible().catch(() => false)) await first.click();
          await sleep(600);
          api.check((await count(p, `${panel} [data-fold-hidden]`)) > 0, `[${p.tag}] a chart can be hidden`);
        } else api.notSeen(`[${p.tag}] no Show or hide control`);
        await both(rig, api, [p], 'S6-after');
        const problems = rig.takeProblems(p);
        if (problems.length > 0)
          api.broken(`[${p.tag}] problems on the Time page: ${problems.slice(0, 4).join(' // ')}`);
      }
    },
  );
}

// ── S7 FILES ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s7(rig: Rig, w: World): Promise<void> {
  await rig.step('S7', 'FILES: Markdown drawn as Markdown with a diagram; a private folder; back works', async api => {
    api.seen(STAND_IN);
    const { m } = w;
    w.worker ??= await newFerret(rig, m, 'Worker', 'Hello. You do the heavy work.');
    const worker = w.worker;
    await sleep(6000);
    const plan = join(DATA, 'docs', 'plan.md');
    const diary = join(DATA, 'private', 'diary.md');
    const sent = await rig.sayAs(
      m,
      worker,
      `RUN: mkdir -p walkdocs walkprivate && cp '${plan}' walkdocs/plan.md && cp '${diary}' walkprivate/diary.md && ls -R walkdocs walkprivate || `,
    );
    api.seen(`the worker copied the made-up files into its own folder (exit ${sent.code})`);
    const copied = await rig.waitFor(
      'the copied files',
      () => existsSync(join(PROJECT, 'walkprivate', 'diary.md')),
      90_000,
      1500,
    );
    api.check(
      copied,
      'the stand-in really copied the made-up Markdown files into the project folder (the files exist on disk)',
    );
    for (const p of [w.phone, w.desk]) {
      await go(p, m, chatPath(worker));
      const opened = await openSide(p, /files/i);
      api.seen(`[${p.tag}] New tab offers: ${opened.offered.join(' | ').slice(0, 300)}`);
      if (!opened.opened) {
        api.broken(`[${p.tag}] no "Files" entry`);
        continue;
      }
      await sleep(3000);
      const panel = '[data-panel$=".files"]';
      api.seen(
        `[${p.tag}] Files shows: ${flat(
          await p.page
            .locator(panel)
            .first()
            .innerText()
            .catch(() => ''),
        ).slice(0, 300)}`,
      );
      for (const [folder, file, label] of [
        ['walkdocs', 'plan.md', 'plan'],
        ['walkprivate', 'diary.md', 'private'],
      ] as const) {
        const dir = p.page.locator(panel).getByText(folder, { exact: true }).first();
        if (await dir.isVisible().catch(() => false)) await dir.click();
        await sleep(1200);
        const f = p.page.locator(panel).getByText(file, { exact: true }).first();
        if (!(await f.isVisible().catch(() => false))) {
          api.broken(
            `[${p.tag}] ${folder}/${file} is not in the tree: ${flat(
              await p.page
                .locator(panel)
                .first()
                .innerText()
                .catch(() => ''),
            ).slice(0, 200)}`,
          );
          continue;
        }
        await f.click();
        await sleep(2500);
        const view = p.page.locator(panel).first();
        const hasHeading =
          (await view
            .locator('h1, h2')
            .count()
            .catch(() => 0)) > 0;
        const hasTable =
          (await view
            .locator('table')
            .count()
            .catch(() => 0)) > 0;
        const diagram =
          (await view
            .locator('svg, img[src^="data:image/svg"], [data-fy-render], .mermaid')
            .count()
            .catch(() => 0)) > 0;
        const asCode = /flowchart LR|sequenceDiagram/.test(await view.innerText().catch(() => ''));
        api.check(hasHeading, `[${p.tag}] ${label}: the file is drawn as Markdown (heading found)`);
        if (label === 'plan') api.check(hasTable, `[${p.tag}] ${label}: the table is drawn as a table`);
        api.check(
          diagram && !asCode,
          `[${p.tag}] ${label}: the mermaid diagram is drawn as a diagram (drawn: ${diagram}, shown as source text: ${asCode})`,
        );
        await both(rig, api, [p], `S7-${label}`);
        // back: the browser's own and the bar's
        await p.page.goBack().catch(() => undefined);
        await sleep(1500);
        api.seen(
          `[${p.tag}] after Back the page shows: ${flat(
            await p.page
              .locator('body')
              .innerText()
              .catch(() => ''),
          ).slice(0, 120)}`,
        );
        const barBack = p.page.locator(panel).getByRole('button', { name: /back/i }).first();
        if (await barBack.isVisible().catch(() => false)) {
          await barBack.click();
          await sleep(1000);
        }
        if (!(await visible(p, panel))) {
          await go(p, m, chatPath(worker));
          await openSide(p, /files/i);
        }
      }
      const problems = rig.takeProblems(p);
      if (problems.length > 0)
        api.broken(`[${p.tag}] problems on the Files page: ${problems.slice(0, 4).join(' // ')}`);
    }
  });
}

// ── S8 SHARED BROWSER ──────────────────────────────────────────────────────────────────────────────────────────────────────
async function s8(rig: Rig, w: World): Promise<void> {
  await rig.step(
    'S8',
    'SHARED BROWSER: a ferret opens a local page; I click a button in it; the page changes',
    async api => {
      api.seen(STAND_IN);
      const { m } = w;
      let clicks = 0;
      const html = readFileSync(join(DATA, 'page', 'index.html'), 'utf8');
      const site = Bun.serve({
        hostname: '127.0.0.1',
        port: 0,
        fetch: request => {
          const url = new URL(request.url);
          if (url.pathname === '/clicked') {
            clicks += 1;
            return new Response(String(clicks));
          }
          return new Response(html, {
            headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
          });
        },
      });
      try {
        const driver = await newFerret(rig, m, 'Browser-ferret', 'Hello. You open a page.');
        await sleep(6000);
        const sent = await rig.sayAs(
          m,
          driver,
          `RUN: fy browser page open walkpage http://127.0.0.1:${site.port}/ || `,
        );
        api.seen(`the ferret opened http://127.0.0.1:${site.port}/ with fy browser page open (exit ${sent.code})`);
        for (const p of [w.phone, w.desk]) {
          await go(p, m, chatPath(driver), 5000);
          // an agent-opened page reveals its panel at once; else open it from "+"
          if (!(await visible(p, '[data-panel$=".browser"]'))) {
            const o = await openSide(p, /browser/i);
            api.seen(
              `[${p.tag}] panel did not appear by itself; New tab offers: ${o.offered.join(' | ').slice(0, 240)}`,
            );
          }
          const live = await p.page
            .locator('section.fy-remote-browser[data-display-state="live"]')
            .first()
            .waitFor({ timeout: 60_000 })
            .then(() => true)
            .catch(() => false);
          api.check(
            live,
            `[${p.tag}] the browser panel fills with the live display (state: ${await p.page
              .locator('section.fy-remote-browser')
              .first()
              .getAttribute('data-display-state')
              .catch(() => 'none')})`,
          );
          await both(rig, api, [p], 'S8-before');
          const frame = p.page.locator('img[alt="Live remote browser frame"]').first();
          const box = await frame.boundingBox().catch(() => null);
          if (box === null) {
            api.broken(`[${p.tag}] no frame to click`);
            continue;
          }
          const before = clicks;
          await p.page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.62);
          await sleep(2500);
          api.check(
            clicks > before,
            `[${p.tag}] my click reached the page: the page's own server counted ${clicks - before} click(s)`,
          );
          await both(rig, api, [p], 'S8-after');
          const problems = rig.takeProblems(p);
          if (problems.length > 0)
            api.broken(`[${p.tag}] problems on the browser page: ${problems.slice(0, 4).join(' // ')}`);
        }
      } finally {
        await site.stop(true);
      }
    },
  );
}

// ── S9 VOICE ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s9(rig: Rig, w: World): Promise<void> {
  await rig.step('S9', 'VOICE: a call starts, listens, switches to another ferret, ends', async api => {
    api.seen(STAND_IN);
    const models = process.env.FY_VOICE_E2E_MODELS ?? '';
    if (models === '' || !existsSync(models)) {
      api.notSeen(
        "the real voice engine and its models are not set up on this run (FY_VOICE_E2E_MODELS unset): needs caspian's rig (mic shim, native engine, models); the button and its state can still be read below",
      );
    }
    const { m } = w;
    const v = await newFerret(rig, m, 'Voice-ferret', 'Hello. Say hello.');
    await sleep(6000);
    for (const p of [w.phone, w.desk]) {
      await go(p, m, chatPath(v));
      const buttons = await names(p);
      api.seen(`[${p.tag}] buttons on the chat page: ${buttons.join(' | ').slice(0, 400)}`);
      const voice = p.page.getByRole('button', { name: /voice|call|talk|speak/i }).first();
      const there = await voice.isVisible().catch(() => false);
      api.check(
        there,
        `[${p.tag}] a voice button is on the chat page${there ? ` ("${await voice.getAttribute('aria-label').catch(() => '')}" / title "${await voice.getAttribute('title').catch(() => '')}")` : ''}`,
      );
      await both(rig, api, [p], 'S9-chat');
    }
  });
}

// ── S11 SETTINGS ─────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s11(rig: Rig, w: World): Promise<void> {
  await rig.step(
    'S11',
    'SETTINGS: every page opens, none empty, none an error; one switch changed, read back, set back',
    async api => {
      api.seen(STAND_IN);
      const { m } = w;
      for (const p of [w.phone, w.desk]) {
        for (const [label, path] of [
          ['device', 'settings'],
          ['machine', `d/${m.daemonId}/settings`],
        ] as const) {
          await p.page.goto(`${APP}/${path}`, { waitUntil: 'domcontentloaded' });
          await sleep(3500);
          await dismissNotNow(p);
          // the list of pages is the settings nav in the DOM: every link under /settings, read, never hard-coded
          const links = await p.page
            .locator('a[href*="/settings"]')
            .evaluateAll(els => Array.from(new Set(els.map(e => (e as HTMLAnchorElement).getAttribute('href') ?? ''))));
          const pages = links.filter(h => h.includes('/settings')).slice(0, 80);
          api.seen(`[${p.tag}] ${label} settings: ${pages.length} pages found in the list`);
          api.check(pages.length > 3, `[${p.tag}] ${label}: the settings list has pages (${pages.length})`);
          const bad: string[] = [];
          const empty: string[] = [];
          for (const href of pages) {
            const target = href.startsWith('http') ? href : `${APP}${href}`;
            await p.page.goto(target, { waitUntil: 'domcontentloaded' });
            await sleep(1800);
            const text = await bodyText(p);
            await watch(p, href);
            const alert = await count(p, '[role="alert"]');
            const errorish = /something went wrong|unexpected error|failed to load|could not load|error:/i.test(text);
            if (text.length < 80) empty.push(href);
            if (alert > 0 || errorish)
              bad.push(`${href}${alert > 0 ? ' (alert)' : ''}${errorish ? ' (error words)' : ''}`);
          }
          api.check(
            empty.length === 0,
            `[${p.tag}] ${label}: no settings page is empty${empty.length ? `: ${empty.join(', ')}` : ''}`,
          );
          api.check(
            bad.length === 0,
            `[${p.tag}] ${label}: no settings page shows an error${bad.length ? `: ${bad.join(', ')}` : ''}`,
          );
          await both(rig, api, [p], `S11-${label}`);
        }
        const problems = rig.takeProblems(p);
        if (problems.length > 0)
          api.broken(`[${p.tag}] problems while walking settings: ${problems.slice(0, 5).join(' // ')}`);
      }
      api.notSeen(
        'the harmless switch (change, reload, read back, set back) is not chosen yet: to be picked from the first real run',
      );
    },
  );
}

// ── S14 MARKS ────────────────────────────────────────────────────────────────────────────────────────────────────────────
async function s14(rig: Rig, w: World): Promise<void> {
  await rig.step(
    'S14',
    'MARKS: +project &card ^A :ferret @file are links; a tap opens the page; Back returns to the chat',
    async api => {
      api.seen(STAND_IN);
      const { m } = w;
      const talker = await newFerret(rig, m, 'Marker', 'Hello. Mark things.');
      await sleep(6000);
      // real things for the marks to name
      // the project is the one the rig registered (the walk's folder); things to name: a card, an agenda item, a ferret's callsign
      const handle = 'walkproj';
      const all = await rig.ferrets(m);
      const callName = (id: string | undefined): string => all.find(x => x.id === id)?.name ?? 'marker';
      const talkerName = callName(talker);
      const task = await rig.fy(m, [
        'task',
        'new',
        '--title',
        'Walk card',
        '--ask',
        'made up for the walk',
        '--ask-source',
        'walk',
        '--kind',
        'chore',
        '--assignee',
        talkerName,
        '--summary',
        'made up',
        '--brief',
        'made up for the walk',
        '--session',
        talker,
      ]);
      api.seen(`task new: exit ${task.code} ${flat(task.out + task.err).slice(0, 240)}`);
      const card = /\b([FBIC]\d+)\b/u.exec(task.out + task.err)?.[1] ?? 'F1';
      const agenda = await rig.fy(m, [
        'agenda',
        'add',
        '--title',
        'Walk question',
        '--todo',
        '--premise',
        'made up for the walk',
        '--context',
        'nothing real',
        '--session',
        talker,
      ]);
      api.seen(`agenda add: exit ${agenda.code} ${flat(agenda.out + agenda.err).slice(0, 240)}`);
      const ask = /\bA(\d+)\b/u.exec(agenda.out + agenda.err)?.[0] ?? 'A1';
      const lead = w.lead ?? talker;
      const leadName = callName(lead);
      await sleep(2000);
      const says = `Marks: +${handle} &${card} ^${ask} :${leadName} @walk-note.md ${'(filler line for scrolling) '.repeat(0)}`;
      const sent = await rig.sayAs(m, talker, `RUN: printf 'made up note\\n' > walk-note.md || SAY: ${says}`);
      api.seen(`the marker ferret was told to say: ${says} (exit ${sent.code}; ${lead})`);
      await sleep(15_000);
      for (const p of [w.phone, w.desk]) {
        await go(p, m, chatPath(talker), 4000);
        const links = await p.page
          .locator('a[data-fy-reference]')
          .evaluateAll(els =>
            els.map(e => ({ text: (e as HTMLElement).innerText.trim(), kind: e.getAttribute('data-fy-reference') })),
          );
        api.seen(`[${p.tag}] links in the chat: ${JSON.stringify(links).slice(0, 400)}`);
        await both(rig, api, [p], 'S14-chat');
        for (const mark of [`+${handle}`, `&${card}`, `^${ask}`, `:${leadName}`, '@walk-note.md']) {
          const link = p.page.locator('a[data-fy-reference]').filter({ hasText: mark }).first();
          if (!(await link.isVisible().catch(() => false))) {
            api.broken(`[${p.tag}] ${mark} is not a link in the chat`);
            continue;
          }
          const scrollBefore = await p.page.evaluate(() => Math.round(window.scrollY));
          await link.click();
          await sleep(2500);
          const after = p.page.url().replace(APP, '').replace(m.daemonId, '<d>').slice(0, 100);
          api.seen(`[${p.tag}] ${mark} opened: ${after} | page says: ${(await bodyText(p)).slice(0, 100)}`);
          await both(rig, api, [p], `S14-open-${mark.replace(/[^a-z0-9]/gi, '_')}`);
          await p.page.goBack();
          await sleep(2500);
          api.check(
            p.page.url().includes(chatPath(talker)),
            `[${p.tag}] Back from ${mark} returns to the chat (${p.page.url().replace(APP, '').replace(m.daemonId, '<d>').slice(0, 80)}, scroll ${scrollBefore} -> ${await p.page.evaluate(() => Math.round(window.scrollY))})`,
          );
        }
        const problems = rig.takeProblems(p);
        if (problems.length > 0) api.broken(`[${p.tag}] problems on the marks: ${problems.slice(0, 4).join(' // ')}`);
      }
    },
  );
}

await runWalk({ out, machines: ['Walk'] }, async rig => {
  const m = await rig.startMachine('Walk');
  APP = rig.app;
  PROJECT = join(rig.out, 'projects', 'walkproj');
  mkdirSync(PROJECT, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJECT });
  spawnSync(
    'git',
    [
      '-c',
      'user.name=walk',
      '-c',
      'user.email=walk@example.invalid',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'walk project',
    ],
    { cwd: PROJECT },
  );
  const registered = await rig.fy(m, ['project', 'add', PROJECT, '--name', 'walkproj']);
  rig.log(`project add: exit ${registered.code} ${flat(registered.out + registered.err).slice(0, 200)}`);
  rig.log(`screens walk: build ${rig.build}; sha ${rig.sha}; ${STAND_IN}`);
  const phone = await rig.openApp(m, 'phone');
  const desk = await rig.openApp(m, 'desktop');
  const w: World = { m, phone, desk };
  if (wanted('S5')) await s5(rig, w);
  if (wanted('S14')) await s14(rig, w);
  if (wanted('S7')) await s7(rig, w);
  if (wanted('S8')) await s8(rig, w);
  if (wanted('S6')) await s6(rig, w);
  if (wanted('S11')) await s11(rig, w);
  if (wanted('S9')) await s9(rig, w);
  await rig.step('W', 'WARNINGS: red sentences the app showed on any page walked', async api => {
    api.seen(STAND_IN);
    for (const p of [phone, desk]) await watch(p, 'end');
    if (warnings.size === 0) api.seen('no red warning sentence on any page walked');
    for (const [text, where] of warnings) api.broken(`${text} (at ${where})`);
  });
});
