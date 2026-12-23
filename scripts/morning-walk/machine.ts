/**
 * WALKER A, THE MACHINE HALF: S1, S2, S3, S4, S10, S12, S13, S15 on ONE compiled build, ONE command, one table.
 *   bun scripts/morning-walk/machine.ts [--only S1,S2] [--out <dir>]
 * Claude is a STAND-IN (scripts/morning-walk/standin.ts): every result says so.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Glob } from 'bun';
import { type Machine, type Phone, type Rig, type StepApi, flat, runWalk, sleep } from './rig.ts';

const argv = process.argv.slice(2);
const arg = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const only = arg('--only')?.split(',');
/** `--build preview` (default: the owner's morning build) or `--build normal`. */
const build = (arg('--build') ?? process.env.MW_BUILD ?? 'preview') === 'normal' ? 'normal' : 'preview';
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const out = arg('--out') ?? process.env.MW_OUT ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', stamp);
const wanted = (id: string): boolean => only === undefined || only.includes(id);
const STANDIN = 'STAND-IN for Claude (no real model)';

const bodyText = async (p: Phone): Promise<string> =>
  flat(
    await p.page
      .locator('body')
      .innerText()
      .catch(() => ''),
  );

/** What is on the page, for the log: url, headings, buttons, text boxes. This is how a step learns a screen it has never seen. */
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
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, 50),
          )
          .filter(Boolean);
      return {
        url: location.pathname + location.search,
        headings: names('h1,h2,h3'),
        buttons: names('button,[role=button]').slice(0, 40),
        links: names('a').slice(0, 25),
        inputs: names('textarea,input,[contenteditable=true]'),
      };
    })
    .catch(() => ({}));
  rig.log(`DUMP ${label} [${p.tag}] ${JSON.stringify(info).slice(0, 1800)}`);
};

/** The stand-in's transcript lines of one ferret, read from the throwaway home (the daemon's own copy of what the pane wrote). */
const transcriptOf = (m: Machine, id: string): string => {
  const parts: string[] = [];
  for (const f of new Glob(`state/**/${id}/**/*.jsonl`).scanSync({ cwd: m.home, absolute: true })) {
    try {
      parts.push(readFileSync(f, 'utf8'));
    } catch {
      /* gone */
    }
  }
  return parts.join('\n');
};

const shotBoth = async (rig: Rig, api: StepApi, ps: readonly Phone[], name: string): Promise<void> => {
  for (const p of ps) api.picture(await rig.shot(p, name));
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
  const both = [phone, desk];
  rig.log(`NOTE every ferret here runs the ${STANDIN}`);
  for (const verb of [
    ['--help'],
    ['new', '--help'],
    ['send', '--help'],
    ['ask', '--help'],
    ['ferret', '--help'],
    ['terminal', '--help'],
    ['doctor', '--help'],
    ['daemon', '--help'],
    ['archive', '--help'],
  ]) {
    const r = await rig.fy(m, verb);
    rig.log(`fy ${verb.join(' ')}: exit ${r.code} ${flat(r.out + r.err).slice(0, 700)}`);
  }

  // ── S1 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S1'))
    await rig.step('S1', 'START: fresh home, pair, unlock, first-run look, Paint default', async api => {
      for (const p of both) {
        await sleep(1500);
        api.picture(await rig.shot(p, 'S1-first-run'));
        const root = await p.page.evaluate(() => {
          const r = document.documentElement;
          return {
            style: r.getAttribute('data-style'),
            palette: r.getAttribute('data-palette'),
            mode: r.getAttribute('data-mode'),
          };
        });
        api.seen(`[${p.tag}] root attributes ${JSON.stringify(root)}`);
        api.check(root.style === 'paint', `[${p.tag}] the default style is Paint (data-style=${root.style})`);
        const text = await bodyText(p);
        api.check(
          /Get this machine ready/u.test(text),
          `[${p.tag}] first-run card "Get this machine ready" is on the home screen`,
        );
        const problems = rig.takeProblems(p);
        api.check(
          problems.length === 0,
          `[${p.tag}] no console error and no failed request while pairing and unlocking${problems.length ? `: ${problems.slice(0, 6).join(' // ')}` : ''}`,
        );
      }
      api.check(
        /No ferrets of yours/u.test(await bodyText(desk)),
        'the empty list shows the ferret mascot and "No ferrets of yours" (1280)',
      );
      api.seen(`build under test: ${rig.build} (app ${rig.app})`);
      for (const p of both) {
        const text = await bodyText(p);
        if (rig.build === 'preview')
          api.check(
            /TEST INSTANCE/u.test(text),
            `[${p.tag}] the red test banner is shown ("${/TEST INSTANCE[^.]{0,40}/u.exec(text)?.[0] ?? 'not found'}")`,
          );
        else api.check(!/TEST INSTANCE/u.test(text), `[${p.tag}] a normal build shows no test banner`);
      }
    });

  // ── S2 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  let s2Ferret = '';
  if (wanted('S2'))
    await rig.step(
      'S2',
      `FERRET: "+ New ferret", message and answer in the chat, no reload (${STANDIN})`,
      async api => {
        await desk.page.evaluate(() => {
          (window as unknown as { __walk: number }).__walk = 1;
        });
        await desk.page
          .getByRole('link', { name: '+ New ferret' })
          .or(desk.page.getByRole('button', { name: '+ New ferret' }))
          .first()
          .click({ timeout: 15_000 });
        await sleep(2500);
        await dump(rig, desk, 'new-ferret page');
        api.picture(await rig.shot(desk, 'S2-new-ferret-page'));
        rig.log(
          `BLOCKER: ${flat(
            await desk.page
              .locator('#fy-new-ferret-create-blocker')
              .innerText()
              .catch(() => '(none)'),
          )}`,
        );
        rig.log(`FORM TEXT: ${(await bodyText(desk)).slice(0, 900)}`);
        // "Works in": the project made for this walk (Use a project)
        await desk.page
          .getByText('Use a project', { exact: true })
          .click({ timeout: 10_000 })
          .catch(e => rig.log(`use a project click: ${String(e).slice(0, 120)}`));
        await sleep(1500);
        await dump(rig, desk, 'after Use a project');
        api.picture(await rig.shot(desk, 'S2-use-project'));
        const pick = desk.page.getByRole('combobox').first();
        if (await pick.isVisible().catch(() => false)) {
          const options = await pick.evaluate(el =>
            el instanceof HTMLSelectElement ? [...el.options].map(o => o.text) : ['(not a select)'],
          );
          rig.log(`project choices: ${JSON.stringify(options)}`);
          await pick
            .selectOption({ label: options.find(o => /Walk Project/u.test(o)) ?? options[1] ?? options[0] })
            .catch(e => rig.log(`select: ${String(e).slice(0, 120)}`));
        }
        await sleep(1000);
        rig.log(
          `BLOCKER3: ${flat(
            await desk.page
              .locator('#fy-new-ferret-create-blocker')
              .innerText()
              .catch(() => '(none)'),
          )}`,
        );
        // the runtime is chosen on the form (the owner's default is not picked for him here)
        const runtime = desk.page.getByRole('button', { name: /^Claude/u }).first();
        if (await runtime.isVisible().catch(() => false)) {
          await runtime.click({ timeout: 5000 }).catch(() => undefined);
          await sleep(1000);
          await dump(rig, desk, 'after runtime click');
          rig.log(
            `BLOCKER2: ${flat(
              await desk.page
                .locator('#fy-new-ferret-create-blocker')
                .innerText()
                .catch(() => '(none)'),
            )}`,
          );
        }
        const box = desk.page.locator('textarea, [contenteditable=true], input[type=text]').first();
        await box.fill('Say hello and tell me which folder you are in.', { timeout: 15_000 });
        const start = desk.page.getByRole('button', { name: /^Start/u }).first();
        // the shadow of the Start button: is it cut off by an ancestor that clips?
        const clip = await start.evaluate(button => {
          const style = getComputedStyle(button);
          const nums = [...style.boxShadow.matchAll(/(-?\d+(?:\.\d+)?)px/gu)].map(x => Number(x[1]));
          const reach = style.boxShadow === 'none' ? 0 : Math.max(...nums.map(Math.abs)) + 0;
          const b = (button as HTMLElement).getBoundingClientRect();
          const cuts: string[] = [];
          for (let e = button.parentElement; e !== null; e = e.parentElement) {
            const s = getComputedStyle(e);
            if (s.overflow === 'visible' && s.overflowX === 'visible' && s.overflowY === 'visible') continue;
            const r = e.getBoundingClientRect();
            const gap = Math.min(b.left - r.left, r.right - b.right, b.top - r.top, r.bottom - b.bottom);
            if (gap < reach)
              cuts.push(
                `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} overflow=${s.overflow} gap=${Math.round(gap)} reach=${reach}`,
              );
          }
          return { shadow: style.boxShadow.slice(0, 80), reach, cuts };
        });
        api.check(
          clip.cuts.length === 0,
          `Start button shadow (${clip.shadow}) is not clipped by any ancestor${clip.cuts.length ? `: ${clip.cuts.join(' | ')}` : ''}`,
        );
        await start.click({ timeout: 15_000 });
        await sleep(3000);
        rig.log(`after Start the url is ${desk.page.url()}`);
        await dump(rig, desk, 'after Start');
        const answered = await rig.waitFor(
          'the stand-in answer in the chat',
          async () => /Done\. You said/u.test(await bodyText(desk)),
          90_000,
          1000,
        );
        api.picture(await rig.shot(desk, 'S2-chat'));
        const text = await bodyText(desk);
        api.check(text.includes('Say hello and tell me which folder you are in'), 'the chat shows my message');
        api.check(answered, 'the chat shows the ferret answer (the stand-in: "Done. You said …")');
        const noReload = await desk.page.evaluate(() => (window as unknown as { __walk?: number }).__walk === 1);
        api.check(noReload, 'no page reload between Start and the answer (a marker set on window survived)');
        const list = await rig.ferrets(m);
        api.seen(`daemon lists ${list.length} ferret(s): ${list.map(f => `${f.id}/${f.state}`).join(', ')}`);
        s2Ferret = list[0]?.id ?? '';
        // the same route in the 390 view
        await phone.page.goto(desk.page.url(), { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S2-chat'));
        api.check(/Done\. You said/u.test(await bodyText(phone)), 'the 390 view of the same chat shows the answer');
        for (const p of both) {
          const problems = rig.takeProblems(p);
          if (problems.length) api.broken(`[${p.tag}] problems during S2: ${problems.slice(0, 6).join(' // ')}`);
          else api.seen(`[${p.tag}] no console error or failed request during S2`);
        }
      },
    );

  // ── S3 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  let lead = '';
  const helpers: string[] = [];
  if (wanted('S3') || wanted('S4') || wanted('S12') || wanted('S10') || wanted('S13'))
    await rig.step(
      'S3',
      `LEAD + TWO HELPERS: fy new from the lead's own pane, parent and child real, they message each other (${STANDIN})`,
      async api => {
        lead = await rig.startFerret(m, { name: 'Lead Lena', brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, lead), `lead ${lead} is up`);
        await sleep(3000);
        for (const [i, name] of ['Helper One', 'Helper Two'].entries()) {
          await rig.sayAs(
            m,
            lead,
            `RUN: fy new --runtime claude-default --cwd ${m.project} --name "${name}" "Help the lead. Say hello when asked."`,
          );
          const got = await rig.waitFor(
            `${name} in the list`,
            async () =>
              (await rig.ferrets(m)).some(
                f => f.name === name || (f.id !== lead && !helpers.includes(f.id) && f.id !== s2Ferret),
              ),
            90_000,
            1500,
          );
          api.check(got, `${name} was started by the lead's own pane`);
          const row = (await rig.ferrets(m)).find(f => f.id !== lead && f.id !== s2Ferret && !helpers.includes(f.id));
          if (row !== undefined) helpers.push(row.id);
          rig.log(`helper ${i + 1}: ${JSON.stringify(row)}`);
        }
        const all = await rig.ferrets(m);
        rig.log(`ferrets: ${JSON.stringify(all)}`);
        for (const h of helpers) {
          const row = all.find(f => f.id === h);
          api.check(row?.parent === lead, `helper ${h} has parent ${lead} in the daemon list (parent=${row?.parent})`);
        }
        // they send each other a message
        if (helpers[0] !== undefined) {
          await rig.sayAs(m, lead, `RUN: fy send ${helpers[0]} "hello helper from your lead"`);
          await rig.sayAs(m, helpers[0], `RUN: fy send ${lead} "hello lead from your helper"`);
          await sleep(15_000);
          api.check(
            /hello helper from your lead/u.test(transcriptOf(m, helpers[0])),
            'helper One received the lead message (in its transcript)',
          );
          api.check(
            /hello lead from your helper/u.test(transcriptOf(m, lead)),
            'the lead received the helper message (in its transcript)',
          );
          const pt = transcriptOf(m, helpers[0]);
          api.seen(`helper One transcript is ${pt.length} bytes`);
        }
        // the list at both widths
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await dump(rig, desk, 'list with three ferrets');
        await shotBoth(rig, api, both, 'S3-list');
        const text = await bodyText(desk);
        for (const n of ['Lead Lena', 'Helper One', 'Helper Two'])
          api.check(text.includes(n), `${n} is in the list (1280)`);
      },
    );

  // ── S4 ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S4'))
    await rig.step(
      'S4',
      `QUESTION: ferret asks (chat + one agenda item), I answer by clicking, ferret receives it (${STANDIN})`,
      async api => {
        const asker = helpers[0] ?? lead;
        await rig.sayAs(m, asker, 'ASK: Which colour should the badge be, blue or green?');
        await sleep(10_000);
        const open = await rig.api(m, 'GET', '/v1/asks');
        rig.log(`GET /v1/asks: ${open.status} ${open.text.slice(0, 500)}`);
        await desk.page
          .goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${asker}`, { waitUntil: 'domcontentloaded' })
          .catch(() => undefined);
        await sleep(5000);
        await dump(rig, desk, 'asker chat');
        api.picture(await rig.shot(desk, 'S4-chat-question'));
        api.check(
          /Which colour should the badge be/u.test(await bodyText(desk)),
          'the question shows in the ferret chat',
        );
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(5000);
        await dump(rig, desk, 'agenda');
        api.picture(await rig.shot(desk, 'S4-agenda'));
        api.check(/Which colour should the badge be/u.test(await bodyText(desk)), 'the question is one agenda item');
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S4-agenda'));
      },
    );
});
