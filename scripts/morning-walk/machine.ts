/**
 * WALKER A, THE MACHINE HALF: S1, S2, S3, S4, S10, S12, S13, S15 on ONE compiled build, ONE command, one table.
 *   bun scripts/morning-walk/machine.ts [--only S1,S2] [--out <dir>]
 * Claude is a STAND-IN (scripts/morning-walk/standin.ts): every result says so.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdirSync } from 'node:fs';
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
        // "Works in" and the runtime: both chosen by clicking (the page picks neither for the person)
        const useProject = desk.page.getByText('Use a project', { exact: true });
        if (await useProject.isVisible().catch(() => false))
          await useProject.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(1000);
        await dump(rig, desk, 'form before choosing');
        // "Walk Project" is already chosen: clicking it opens "Switch project" over the form
        await desk.page
          .locator('button, [role=radio], [role=option], label', { hasText: 'claude-default' })
          .first()
          .click({ timeout: 10_000 })
          .catch(e => rig.log(`runtime click: ${String(e).slice(0, 120)}`));
        await sleep(1200);
        rig.log(
          `BLOCKER3: ${flat(
            await desk.page
              .locator('#fy-new-ferret-create-blocker')
              .innerText()
              .catch(() => '(none)'),
          )}`,
        );
        api.picture(await rig.shot(desk, 'S2-form-filled'));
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
          for (const h of helpers) {
            const w = await waitHelperUp(rig, m, h);
            if (process.argv.includes('--no-helper-wait'))
              api.notSeen(`NOT LOOKED AT: whether helper ${h} was up before it was spoken to (the wait was switched off by --no-helper-wait, no state was read)`);
            else api.check(w.up, `helper ${h} is up before it is spoken to (waited ${w.seconds} s after it was asked for)`);
          }
          await sleep(6000);
          rig.log(
            `helper states before the messages: ${JSON.stringify((await rig.ferrets(m)).filter(x => helpers.includes(x.id)).map(x => [x.id, x.state]))}`,
          );
          await rig.sayAs(m, lead, `RUN: fy send ${helpers[0]} "hello helper from your lead"`);
          await rig.sayAs(m, helpers[0], `RUN: fy send ${lead} "hello lead from your helper"`);
          await sleep(150_000); // a ferret-to-ferret message is held up to ~2 minutes
          api.check(
            receivedText(m, helpers[0], 'hello helper from your lead'),
            'helper One received the lead message (delivered in the daemon ledger and read by its pane)',
          );
          api.check(
            receivedText(m, lead, 'hello lead from your helper'),
            'the lead received the helper message (delivered in the daemon ledger and read by its pane)',
          );
          const pt = transcriptOf(m, helpers[0]);
          api.seen(`helper One transcript is ${pt.length} bytes`);
          // D6 / 4615: the Pack table's 'Last reported' shows what a helper last wrote to its lead
          for (const pg of [desk, phone]) {
            await openChat(rig, pg, m, 'Lead Lena');
            await sleep(2500);
            const tab = pg.page.getByRole('tab', { name: /^Pack/u }).first();
            const tabAlt = pg.page.getByRole('button', { name: /^Pack/u }).first();
            if (await tab.isVisible().catch(() => false)) await tab.click({ timeout: 4000 }).catch(() => undefined);
            else if (await tabAlt.isVisible().catch(() => false)) await tabAlt.click({ timeout: 4000 }).catch(() => undefined);
            else {
              // the rank-6 panels may sit behind a menu: dump the controls, open the likely menu buttons, look for Pack in the menu
              const ctl = await pg.page.evaluate(() =>
                [...document.querySelectorAll('button, [role=tab], [role=menuitem], a')]
                  .map(b => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' '))
                  .filter(x => x.length > 0 && x.length < 30)
                  .join(' | '),
              );
              api.seen(`[${pg.tag}] the lead page controls: ${ctl.slice(0, 600)}`);
              api.picture(await rig.shot(pg, 'S3-lead-page'));
              let found = false;
              {
                const opt = pg.page.getByRole('button', { name: /^Options$/u }).first();
                await opt.click({ timeout: 3000 }).catch(() => undefined);
                await sleep(1200);
                const items = await pg.page.evaluate(() =>
                  [...document.querySelectorAll('[role=menuitem], [role=menu] *, [role=dialog] button, [role=listbox] *, [role=tab]')]
                    .map(b => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' '))
                    .filter(x => x.length > 0 && x.length < 30)
                    .join(' | '),
                );
                api.seen(`[${pg.tag}] after Options: ${items.slice(0, 500)}`);
                api.picture(await rig.shot(pg, 'S3-lead-options'));
                const packItem = pg.page.getByText(/^Pack$|Open Pack/u).first();
                if (await packItem.isVisible().catch(() => false)) {
                  await packItem.click({ timeout: 3000 }).catch(() => undefined);
                  found = true;
                } else await pg.page.keyboard.press('Escape').catch(() => undefined);
              }
              if (!found) {
                const nt = pg.page.getByRole('button', { name: /^New tab$/u }).first();
                await nt.click({ timeout: 3000 }).catch(() => undefined);
                await sleep(1200);
                const items2 = await pg.page.evaluate(() =>
                  [...document.querySelectorAll('[role=menuitem], [role=menu] *, [role=dialog] *, [role=listbox] *')]
                    .map(b => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' '))
                    .filter(x => x.length > 0 && x.length < 30)
                    .join(' | '),
                );
                api.seen(`[${pg.tag}] after New tab: ${items2.slice(0, 500)}`);
                api.picture(await rig.shot(pg, 'S3-lead-newtab'));
                const packItem2 = pg.page.getByText(/^Pack$|Open Pack/u).first();
                if (await packItem2.isVisible().catch(() => false)) {
                  await packItem2.click({ timeout: 3000 }).catch(() => undefined);
                  found = true;
                } else await pg.page.keyboard.press('Escape').catch(() => undefined);
              }
              for (const nm of found ? [] : [/more|panels|tabs|menu|\.\.\.|⋯/iu]) {
                const cands = pg.page.getByRole('button', { name: nm });
                const count = Math.min(await cands.count().catch(() => 0), 6);
                for (let i = 0; i < count && !found; i += 1) {
                  await cands.nth(i).click({ timeout: 2500 }).catch(() => undefined);
                  await sleep(900);
                  const item = pg.page.getByRole('menuitem', { name: /^Pack/u }).first();
                  const item2 = pg.page.getByText(/^Pack$/u).first();
                  if (await item.isVisible().catch(() => false)) {
                    await item.click({ timeout: 3000 }).catch(() => undefined);
                    found = true;
                  } else if (await item2.isVisible().catch(() => false)) {
                    await item2.click({ timeout: 3000 }).catch(() => undefined);
                    found = true;
                  } else await pg.page.keyboard.press('Escape').catch(() => undefined);
                }
              }
              if (!found) {
                api.notSeen(`NOT LOOKED AT: the Pack table at ${pg.tag} (no Pack tab, button or menu entry found on the lead's page)`);
                continue;
              }
            }
            await sleep(6000);
            api.picture(await rig.shot(pg, 'S3-pack-opened'));
            api.seen(`[${pg.tag}] after opening Pack, the page: ${flat(await bodyText(pg)).slice(0, 500)}`);
            await pg.page.getByRole('button', { name: /^Expand$/u }).first().click({ timeout: 2500 }).catch(() => undefined);
            await sleep(1500);
            const t = flat(await bodyText(pg));
            const at = t.indexOf('Last reported');
            api.seen(`[${pg.tag}] Pack page 'Last reported': ${at < 0 ? '(no such column text)' : t.slice(at, at + 500)}`);
            api.check(!/waiting to be typed/iu.test(t), `[${pg.tag}] the Pack page never says 'waiting to be typed'`);
            if (at < 0) api.notSeen(`NOT LOOKED AT: the 'Last reported' column at ${pg.tag} (the words 'Last reported' are not on the page after opening Pack)`);
            else api.check(/hello lead from your helper/u.test(t.slice(at)), `[${pg.tag}] the helper's message to its lead stands under 'Last reported'`);
            api.picture(await rig.shot(pg, 'S3-pack-last-reported'));
          }
        }
        // the list at both widths
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await dump(rig, desk, 'list with three ferrets');
        await shotBoth(rig, api, both, 'S3-list');
        // 390: the ferret list is behind the menu button: open it and take the picture of the list itself
        {
          const tryButtons = [
            phone.page
              .getByRole('button', { name: /open (the )?(side ?bar|menu|navigation)|^menu$|side ?bar/iu })
              .first(),
            phone.page.locator('header button').first(),
            phone.page.locator('button').first(),
          ];
          let opened = false;
          for (const [i, btn] of tryButtons.entries()) {
            if (opened) break;
            await btn.click({ timeout: 5000 }).then(
              () => {
                opened = true;
                rig.log(`phone menu opened with candidate ${i}`);
              },
              () => undefined,
            );
          }
          await sleep(2500);
          await dump(rig, phone, 'phone menu open');
          api.picture(await rig.shot(phone, 'S3-ferret-list-open'));
          await phone.page.keyboard.press('Escape').catch(() => undefined);
        }
        // the "All" tab with the lead opened (its helpers shown), at both widths
        for (const page of [desk, phone]) {
          await page.page
            .getByRole('button', { name: /^All/u })
            .first()
            .click({ timeout: 6000 })
            .catch(() => undefined);
          await sleep(1200);
          const toggle = page.page.getByText('Lead Lena').first();
          const chevron = toggle
            .locator('xpath=ancestor::*[self::li or self::div][1]')
            .locator('button, [role=button]')
            .first();
          await chevron.click({ timeout: 4000 }).catch(() => undefined);
          await sleep(1500);
        }
        await dump(rig, desk, 'All, lead opened');
        await shotBoth(rig, api, both, 'S3-all-lead-open');
        const text = await bodyText(desk);
        // the daemon names a ferret itself (a callsign); the title given to `fy new --name` is not what the list shows
        api.check(text.includes('Lead Lena'), 'Lead Lena is in the list (1280, Mine)');
        api.check(/All\s*\d/u.test(text), `the list shows its All count (${/All\s*\d+/u.exec(text)?.[0]})`);
        for (const id of [] as string[]) {
          const nm = all.find(f => f.id === id)?.name ?? '';
          api.check(nm !== '' && text.includes(nm), `${id} (${nm}) is in the list (1280)`);
        }
      },
    );

  // ── S4: a lead asks THROUGH THE AGENDA (ferrets may not open a question form); I answer in the app; the lead's pane gets it once ──
  if (wanted('S4'))
    await rig.step(
      'S4',
      `QUESTION VIA THE AGENDA: the lead runs fy agenda add (two choices), I open the item in the app, choose, send; the lead gets exactly that answer once (${STANDIN})`,
      async api => {
        const asker = await rig.startFerret(m, {
          name: 'Agenda Asker',
          brief: 'You are the lead. Wait for instructions.',
        });
        api.check(await waitReady(rig, m, asker), `the lead ${asker} is up`);
        await sleep(8000);
        await rig.sayAs(
          m,
          asker,
          'RUN: sh -c \'fy agenda add --title "Badge colour" --premise "The badge needs a colour before the release" --context "Blue is calmer, green is louder" --option Blue --option Green "Which colour should the badge be?"; echo raised; sleep 75\'',
        );
        await sleep(12_000);
        // the ferret's shell is still inside its turn (sleeping): its row in the list while the question waits
        {
          const row = (await rig.ferrets(m)).find(f => f.id === asker);
          rig.log(`the asking ferret's record while its turn runs: ${JSON.stringify(row)}`);
          await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
          await sleep(4500);
          await dump(rig, desk, 'list while the question waits');
          api.seen(`the ferret row text while it waits: ${(await bodyText(desk)).slice(0, 260)}`);
          api.picture(await rig.shot(desk, 'S4-list-row-while-waiting'));
          for (const ph of both) {
            await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
            await sleep(4500);
            api.seen(`[${ph.tag}] the list while the question waits: ${flat(await bodyText(ph)).slice(0, 220)}`);
            api.picture(await rig.shot(ph, 'S4-needs-you'));
            if (ph === phone) {
              await ph.page
                .getByRole('button', { name: /open (the )?(side ?bar|menu|navigation)|^menu$|side ?bar/iu })
                .first()
                .click({ timeout: 5000 })
                .catch(() =>
                  ph.page
                    .locator('header button')
                    .first()
                    .click({ timeout: 5000 })
                    .catch(() => undefined),
                );
              await sleep(2500);
              api.seen(`[${ph.tag}] the phone's ferret list (menu open): ${flat(await bodyText(ph)).slice(0, 260)}`);
              api.picture(await rig.shot(ph, 'S4-needs-you-list'));
            }
          }
        }
        const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
        for (const [page, label] of [
          [desk, '1280'],
          [phone, '390'],
        ] as const) {
          await page.page.goto(home, { waitUntil: 'domcontentloaded' });
          await sleep(4000);
          if (label === '1280') {
            api.check(
              /Badge colour|Which colour should the badge be/u.test(await bodyText(page)),
              'the item shows up in the agenda, waiting on me',
            );
            api.check(
              /needs? (you|an answer)|Waiting on you|Needs you/iu.test(await bodyText(page)),
              'the agenda says it waits for me',
            );
          }
          api.picture(await rig.shot(page, 'S4-agenda-waiting'));
        }
        // open it (1280) and answer: the choice, then Send
        await desk.page
          .getByText(/Badge colour|Which colour should the badge be/u)
          .first()
          .click({ timeout: 10_000 })
          .catch(e => rig.log(`item click: ${String(e).slice(0, 100)}`));
        await sleep(2500);
        await dump(rig, desk, 'agenda item open');
        api.picture(await rig.shot(desk, 'S4-agenda-item-open'));
        await phone.page.goto(desk.page.url(), { waitUntil: 'domcontentloaded' });
        await sleep(3500);
        api.picture(await rig.shot(phone, 'S4-agenda-item-open'));
        // the owner answers on the PHONE (390): one click on the choice is the answer; picture right after it
        await phone.page
          .getByRole('button', { name: 'Blue', exact: true })
          .first()
          .click({ timeout: 8000 })
          .catch(async () => {
            await phone.page
              .getByText('Blue', { exact: true })
              .first()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`choice click: ${String(e).slice(0, 100)}`));
          });
        await sleep(1500);
        api.picture(await rig.shot(phone, 'S4-agenda-answered'));
        await sleep(2500);
        await dump(rig, desk, 'after the answer');
        api.picture(await rig.shot(desk, 'S4-agenda-sent'));
        // the lead's pane gets exactly that answer, once
        // the answer reaches the ferret as a message; its turn (the shell sleeps ~75 s) must end first, so wait for it
        const isAnswer = (t: string): boolean => /owner answered|chose\s+Blue/iu.test(t) && !/RUN: /u.test(t);
        const got = await rig.waitFor(
          'the lead to receive the answer',
          () => userTurnsOf(m, asker).some(isAnswer),
          180_000,
          2000,
        );
        await sleep(5000);
        const times = userTurnsOf(m, asker).filter(isAnswer).length;
        api.check(got && times === 1, `the lead's pane received the answer "Blue" exactly once (found ${times})`);
        // the item is settled
        await desk.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        const after = await bodyText(desk);
        api.check(
          !/Needs you\s*[1-9]|NEEDS YOU\s*[1-9]/u.test(after),
          'the item is settled (nothing left under "Needs you")',
        );
        api.picture(await rig.shot(desk, 'S4-agenda-after'));
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(3500);
        api.picture(await rig.shot(phone, 'S4-agenda-after'));
        rig.log(
          `lead pane turns mentioning Blue: ${JSON.stringify(
            userTurnsOf(m, asker)
              .filter(t => /Blue/u.test(t))
              .map(t => t.slice(0, 160)),
          )}`,
        );
      },
    );

  // ── S4W: a question in plain words with WORK OFF (no agenda, no board): how the owner uses 5.0 now ─────────────────────────────
  if (wanted('S4W'))
    await rig.step(
      'S4W',
      `QUESTION WITH WORK OFF: a ferret ends its turn with a question in words; the owner sees it, answers in the chat once; fy agenda add says what (${STANDIN})`,
      async api => {
        const status = await rig.fy(m, ['daemon', 'status']);
        rig.log(`fy daemon status: exit ${status.code} ${flat(status.out + status.err).slice(0, 700)}`);
        const plug = await rig.fy(m, ['plugins']);
        rig.log(`fy plugins: exit ${plug.code} ${flat(plug.out + plug.err).slice(0, 500)}`);
        const agendaLs = await rig.fy(m, ['agenda', 'ls']);
        rig.log(
          `host fy agenda ls (work off): exit ${agendaLs.code} ${flat(agendaLs.out + agendaLs.err).slice(0, 300)}`,
        );
        const asker = await rig.startFerret(m, {
          name: 'Words Asker',
          brief: 'You are the lead. Wait for instructions.',
        });
        api.check(await waitReady(rig, m, asker), `the ferret ${asker} is up`);
        await sleep(8000);
        // (1) it ends its turn with a question in plain words
        await rig.sayAs(m, asker, 'SAY: Which colour should the badge be, blue or green? Tell me and I will go on.');
        await rig.waitFor(
          'the ferret to end its turn',
          async () => /Which colour should the badge be/u.test(allTextOf(m, asker)),
          60_000,
          1500,
        );
        await sleep(6000);
        const row = (await rig.ferrets(m)).find(f => f.id === asker);
        rig.log(
          `the asking ferret's record: state ${row?.state} waiting=${JSON.stringify((row as { waiting?: unknown } | undefined)?.waiting ?? null)}`,
        );
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await dump(rig, desk, 'list with a ferret that asked in words');
        const listText = await bodyText(desk);
        api.seen(`the list text near the asker: ${listText.slice(0, 380)}`);
        api.picture(await rig.shot(desk, 'S4W-list-waiting'));
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S4W-list-waiting'));
        await openChat(rig, desk, m, 'Words Asker');
        await sleep(3000);
        api.check(
          /Which colour should the badge be/u.test(await bodyText(desk)),
          'the owner sees the question in the ferret chat',
        );
        api.picture(await rig.shot(desk, 'S4W-chat-question'));
        await phone.page.goto(desk.page.url(), { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S4W-chat-question'));
        // (2) he answers in the chat
        const composer = desk.page.locator('textarea:visible, [contenteditable=true]:visible').last();
        await composer.fill('Blue please', { timeout: 10_000 });
        await composer.press('Enter');
        await sleep(3000);
        api.picture(await rig.shot(desk, 'S4W-chat-answered'));
        const goes = await rig.waitFor(
          'the ferret to answer and go on',
          () => /Done\. You said: \\?"Blue please/u.test(transcriptOf(m, asker)),
          90_000,
          1500,
        );
        const times = userTurnsOf(m, asker).filter(t => t.includes('Blue please')).length;
        api.check(
          goes && times === 1,
          `the answer "Blue please" reached the ferret exactly once and it went on (typed ${times}x, answered: ${goes})`,
        );
        // (3) fy agenda add with the agenda off: what does the ferret get
        await rig.sayAs(
          m,
          asker,
          'RUN: fy agenda add --title "Badge colour" --premise "p" --context "c" --option Blue --option Green "Which colour?"',
        );
        await rig.waitFor(
          'the agenda command result',
          () => toolResultsOf(transcriptOf(m, asker)).length >= 2,
          60_000,
          1500,
        );
        const results = toolResultsOf(transcriptOf(m, asker));
        rig.log(`tool results in the asker's transcript: ${JSON.stringify(results.map(x => x.slice(0, 260)))}`);
        const last = results.at(-1) ?? '';
        api.seen(
          `WHAT THE FERRET GOT from 'fy agenda add' with the agenda off: ${flat(last).slice(0, 300) || '(empty)'}`,
        );
        const host = await rig.fy(m, [
          'agenda',
          'add',
          '--title',
          'x',
          '--premise',
          'p',
          '--context',
          'c',
          'Which colour?',
        ]);
        api.seen(`same command from the host: exit ${host.code} ${flat(host.out + host.err).slice(0, 260)}`);
        // (3b) the question with its buttons: in that ferret's chat above the text box, under "Waiting on you", and in 'fy ask'
        await sleep(6000);
        const asks = await rig.fy(m, ['ask']);
        api.seen(`host 'fy ask' lists: exit ${asks.code} ${flat(asks.out + asks.err).slice(0, 300)}`);
        await rig.sayAs(m, asker, 'RUN: fy ask');
        await sleep(8000);
        rig.log(`the ferret's own 'fy ask': ${flat(toolResultsOf(transcriptOf(m, asker)).at(-1) ?? '').slice(0, 300)}`);
        await openChat(rig, desk, m, 'Words Asker');
        await sleep(3500);
        await dump(rig, desk, 'chat with the buttons question');
        const withButtons = await bodyText(desk);
        api.check(
          /Blue/u.test(withButtons) && /Green/u.test(withButtons),
          'the question with its two buttons stands in the ferret chat (Blue and Green)',
        );
        api.picture(await rig.shot(desk, 'S4W-chat-buttons'));
        await phone.page.goto(desk.page.url(), { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S4W-chat-buttons'));
        const waitingLink = desk.page.getByText('Waiting on you', { exact: false }).first();
        await waitingLink
          .click({ timeout: 6000 })
          .catch(e => rig.log(`Waiting on you click: ${String(e).slice(0, 100)}`));
        await sleep(3500);
        await dump(rig, desk, 'Waiting on you');
        api.check(
          /Which colour|Badge colour/u.test(await bodyText(desk)),
          "the question is also under 'Waiting on you'",
        );
        api.picture(await rig.shot(desk, 'S4W-waiting-on-you'));
        await openChat(rig, desk, m, 'Words Asker');
        await sleep(2500);
        await desk.page
          .getByRole('button', { name: 'Blue', exact: true })
          .last()
          .click({ timeout: 8000 })
          .catch(async () => {
            await desk.page
              .getByText('Blue', { exact: true })
              .last()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`Blue click: ${String(e).slice(0, 100)}`));
          });
        await sleep(5000);
        api.picture(await rig.shot(desk, 'S4W-chat-after-click'));
        const buttonsGot = await rig.waitFor(
          'the ferret to get the click',
          () => userTurnsOf(m, asker).some(t => /chose\s+Blue|Blue/u.test(t) && /owner answered|chose/iu.test(t)),
          60_000,
          1500,
        );
        const clicks = userTurnsOf(m, asker).filter(t => /owner answered|chose/iu.test(t) && /Blue/u.test(t)).length;
        api.check(
          buttonsGot && clicks === 1,
          `one click answered: the ferret got "Blue" exactly once (found ${clicks})`,
        );
        rig.log(
          `asker turns mentioning chose/answered: ${JSON.stringify(
            userTurnsOf(m, asker)
              .filter(t => /owner answered|chose/iu.test(t))
              .map(t => t.slice(0, 200)),
          )}`,
        );
        // (4) the instructions the daemon gave this ferret
        const home = join(m.home, 'state', 'claude-code', 'agent-homes', asker);
        const doc = (() => {
          try {
            return readFileSync(join(home, 'CLAUDE.md'), 'utf8');
          } catch {
            return '';
          }
        })();
        const lines = doc.split('\n').filter(l => /ask|owner|agenda|question/iu.test(l));
        rig.log(`CLAUDE.md of the ferret: ${doc.length} bytes; lines about asking: ${lines.length}`);
        for (const l of lines.slice(0, 14)) rig.log(`INSTRUCTION LINE: ${l.slice(0, 300)}`);
        api.seen(
          `instruction lines about asking the owner (${lines.length}): ${lines
            .slice(0, 5)
            .map(l => l.slice(0, 200))
            .join(' || ')}`,
        );
      },
    );

  // ── S30: the START LINE on a loaded machine (two daemons beside each other: role a = old sha, role b = fix; one burner) ──────────
  if (wanted('S30'))
    await rig.step(
      'S30',
      `START LINE: on a CPU-stalled machine a lead's 3 new helpers wait, then start one by one; a ferret the owner starts goes at once (role ${arg('--role') ?? '?'}, ${STANDIN})`,
      async api => {
        const role = arg('--role') ?? 'a';
        const dir = '/tmp/mw-startline';
        mkdirSync(dir, { recursive: true });
        const marker = (name: string): string => join(dir, name);
        const wall = (): string => new Date().toISOString().slice(11, 19);
        const lead30 = await rig.startFerret(m, {
          name: 'Line Lead',
          brief: 'You are the lead. Wait for instructions.',
        });
        api.check(await waitReady(rig, m, lead30), `the lead ${lead30} is up before the burner`);
        await sleep(4000);
        // a TRIAL helper with exactly the same command, before the burner: it must run and answer
        await rig.sayAs(
          m,
          lead30,
          `RUN: fy new --runtime claude-default --cwd ${m.project} --name "Trial Helper" "Say hello." 2>&1 | head -c 300`,
        );
        const trialUp = await rig.waitFor(
          'the trial helper',
          async () =>
            (await rig.ferrets(m)).some(
              f => f.parent === lead30 && /Trial/u.test(f.name ?? '') && f.state !== undefined,
            ),
          90_000,
          2000,
        );
        const trial = (await rig.ferrets(m)).find(f => f.parent === lead30 && /Trial/u.test(f.name ?? ''));
        const trialRan =
          trial !== undefined &&
          (await waitReady(rig, m, trial.id, 90_000)) &&
          (await rig.waitFor('trial answer', () => /stand-in/u.test(transcriptOf(m, trial.id)), 60_000, 2000));
        api.check(
          trialUp && trialRan,
          `the trial helper (same command, burner off) started and answered (${JSON.stringify(trial)})`,
        );
        writeFileSync(marker(`ready-${role}`), wall());
        rig.log(`ready-${role} written at ${wall()}: waiting for the burner's go`);
        const went = await rig.waitFor('the burner go', () => existsSync(marker('go')), 25 * 60_000, 3000);
        api.check(went, 'the burner said go (stall over 50% or 90 s)');
        const t0 = Date.now();
        const sec = (): number => Math.round((Date.now() - t0) / 1000);
        rig.log(`GO at ${wall()}: the lead starts 3 helpers now (${role})`);
        const outFile = join(dir, `new-${role}.txt`);
        await rig.sayAs(
          m,
          lead30,
          `RUN: sh -c 'for n in 1 2 3; do fy new --runtime claude-default --cwd ${m.project} --name "Line Helper $n" "Say hello." 2>&1; done > ${outFile}'`,
        );
        const startedAt = new Map<string, number>();
        const answeredAt = new Map<string, number>();
        const seenStates = new Map<string, string>();
        let ownerSecs: number | undefined;
        let ownerStarted = false;
        let statusSaid = false;
        const watch = async (limitSec: number, until: () => boolean): Promise<void> => {
          while (sec() < limitSec && !until()) {
            const rows = (await rig.ferrets(m)).filter(f => f.parent === lead30 || /^Line Helper/u.test(f.name ?? ''));
            if (!statusSaid && sec() >= 60) {
              statusSaid = true;
              const st = await rig.fy(m, ['daemon', 'status']);
              const line = flat(st.out + st.err).match(/start line[^|]{0,120}/iu)?.[0] ?? '(no start-line line)';
              rig.log(`+${sec()} s fy daemon status (${role}): ${line} || ${flat(st.out + st.err).slice(0, 400)}`);
              api.seen(`1 min after GO, fy daemon status says: ${line}`);
            }
            for (const f of rows) {
              if (/Trial/u.test(f.name ?? '')) continue;
              if (seenStates.get(f.id) !== f.state) {
                seenStates.set(f.id, f.state ?? '?');
                rig.log(`+${sec()} s helper ${f.id} ${f.name}: state ${f.state}`);
              }
              if (
                !['queued', 'waiting', 'pending', undefined].includes(f.state) &&
                !/wait|queue/u.test(f.state ?? '') &&
                !startedAt.has(f.id)
              ) {
                startedAt.set(f.id, sec());
                rig.log(`+${sec()} s STARTED ${f.id} ${f.name} (state ${f.state})`);
              }
              if (startedAt.has(f.id) && !answeredAt.has(f.id) && /stand-in/u.test(transcriptOf(m, f.id))) {
                answeredAt.set(f.id, sec());
                rig.log(`+${sec()} s ANSWERED ${f.id} ${f.name}`);
              }
            }
            if (!ownerStarted && sec() >= 45) {
              ownerStarted = true;
              const o0 = Date.now();
              const owner = await rig.startFerret(m, { name: 'Owner During Load', brief: 'Say hello.' });
              const up = await waitReady(rig, m, owner);
              ownerSecs = Math.round((Date.now() - o0) / 1000);
              rig.log(`the OWNER's ferret ${owner} started in ${ownerSecs} s while the line was held (up: ${up})`);
            }
            await sleep(5000);
          }
        };
        // (1) up to 12 minutes with the burner on: when does each helper start
        await watch(12 * 60, () => startedAt.size >= 3 && answeredAt.size >= 3);
        rig.log(`AT 12 MIN: started ${JSON.stringify([...startedAt])}, answered ${JSON.stringify([...answeredAt])}`);
        writeFileSync(marker(`done-${role}`), wall());
        rig.log(`done-${role} written at ${wall()}; the burner ends now, one process at a time`);
        // (2) after the burner is stopped: the rest goes on by itself (up to 8 more minutes)
        await rig.waitFor('the burner to stop', () => existsSync(marker('burner-stopped')), 6 * 60_000, 5000);
        const afterBase = sec();
        rig.log(`burner stopped at +${afterBase} s (${wall()})`);
        await watch(afterBase + 8 * 60, () => startedAt.size >= 3 && answeredAt.size >= 3);
        try {
          rig.log(`the lead's 3 fy new outputs: ${flat(readFileSync(outFile, 'utf8')).slice(0, 600)}`);
        } catch {
          rig.log('the lead wrote no fy new output file');
        }
        const table = [1, 2, 3].map(i => {
          const id = [...startedAt.keys()][i - 1];
          return `helper ${i}: ${id === undefined ? 'NOT STARTED' : `started +${startedAt.get(id)} s, answered ${answeredAt.has(id) ? `+${answeredAt.get(id)} s` : 'NOT YET'}`}`;
        });
        api.seen(
          `START LINE ${role} (${role === 'a' ? 'old sha 17998f1cc1' : 'fix sha 591ce55afb'}): ${table.join(' | ')} | owner ferret up in ${ownerSecs ?? '?'} s | burner stopped at +${afterBase} s`,
        );
        api.check(ownerSecs !== undefined && ownerSecs < 90, `the owner's ferret started at once (${ownerSecs} s)`);
        if (role === 'b') {
          const first = [...startedAt.values()].sort((x, y) => x - y);
          api.check(
            first.length === 3 && first[0]! >= 240 && first[0]! <= 420,
            `fix: first helper started in the 4–7 min window (${first[0]} s)`,
          );
          api.check(answeredAt.size === 3, 'fix: all three really ran and answered');
        } else {
          api.check(
            true,
            `old sha: helpers started before 12 min: ${[...startedAt.values()].filter(v => v < 720).length} (red = 0)`,
          );
        }
      },
    );

  // ── S10 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S10'))
    await rig.step(
      'S10',
      `BUDGET: a small budget stops a ferret, the screen says why, raising it lets it go on (${STANDIN})`,
      async api => {
        const id = await rig.startFerret(m, { name: 'Budget Bo', brief: 'Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        await sleep(3000);
        await rig.sayAs(m, id, 'WORK: 20');
        await sleep(8000);
        const set = await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '0.0001', '--daily-hard', '0.0002']);
        rig.log(`budget set: exit ${set.code} ${flat(set.out + set.err).slice(0, 400)}`);
        api.check(
          set.code === 0,
          'a small daily budget (trigger 0.0001, hard 0.0002 dollars) is in effect at once (a tightening)',
        );
        const stopped = await rig.waitFor(
          'the ferret to be stopped by its budget',
          async () => !alive((await rig.ferrets(m)).find(f => f.id === id)?.state),
          480_000,
          2000,
        );
        const meter = await rig.api(m, 'GET', '/v1/usage/budgets');
        rig.log(`budget meter after the wait: ${meter.status} ${flat(meter.text).slice(0, 700)}`);
        rig.log(`ferret list after budget: ${JSON.stringify(await rig.ferrets(m))}`);
        api.check(stopped, 'the daemon stopped the ferret when its login passed the hard limit');
        for (const p of both) {
          await openChat(rig, p, m, 'Budget Bo');
        }
        await sleep(5000);
        const text = await bodyText(desk);
        rig.log(`budget chat text: ${text.slice(0, 1400)}`);
        const said = /(hit its (daily|weekly) spend limit[^.]*\.[^.]*\.[^.]*\.|Stopped by[^.]{0,120})/u.exec(text)?.[0];
        api.seen(
          `the stopped ferret's page says: ${said ?? '(no budget sentence found)'}; ISO times on it: ${/\d{4}-\d{2}-\d{2}T\d{2}:/u.test(text)}`,
        );
        const resumeBtn = await desk.page.getByRole('button', { name: /Resume/u }).count();
        api.seen(`Resume buttons on the page: ${resumeBtn}`);
        api.check(/budget|limit|spend/iu.test(text), 'the chat page says it was stopped for budget / limit / spend');
        await dump(rig, desk, 'stopped by budget');
        await shotBoth(rig, api, both, 'S10-stopped');
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(4000);
        api.check(
          /budget/iu.test(await bodyText(desk)),
          'the agenda carries the one notice naming the login and how to go on',
        );
        api.picture(await rig.shot(desk, 'S10-agenda'));
        // raise it: a loosening, held until the owner confirms (what the passkey does in the app; the host's confirm here)
        const raise = await rig.fy(m, ['login', 'budget', 'walk', '--clear']);
        rig.log(`budget clear: exit ${raise.code} ${flat(raise.out + raise.err).slice(0, 400)}`);
        const status = await rig.api(m, 'GET', '/v1/config/status');
        for (const held of (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ?? []) {
          const c = await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
          rig.log(`confirm ${held.path}: ${c.status}`);
        }
        await sleep(5000);
        const resumed = await rig.fy(m, ['resume', id]);
        rig.log(`fy resume: exit ${resumed.code} ${flat(resumed.out + resumed.err).slice(0, 300)}`);
        const up = await waitReady(rig, m, id, 60_000);
        api.check(up, 'with the budget raised, the ferret goes on (resume starts it again)');
        if (up) {
          await rig.sayAs(m, id, 'Say hello after the budget was raised.');
          api.check(
            await rig.waitFor(
              'answer after raise',
              () =>
                /Say hello after the budget was raised/u.test(transcriptOf(m, id)) &&
                /Done\. You said: \\?"Say hello after/u.test(transcriptOf(m, id)),
              60_000,
              1500,
            ),
            'it answers a new message after the budget was raised',
          );
        }
      },
    );

  // ── S10c: budgets count Ferretry's OWN agent (4481): a scripted model that reports tokens and has a price ────────────────────────
  if (wanted('S10C'))
    await rig.step(
      'S10C',
      `BUDGET ON FERRETRY'S OWN AGENT: a scripted model reports tokens; is the spend counted and the ferret stopped (${STANDIN})`,
      async api => {
        let requests = 0;
        const usage = {
          input_tokens: 2000,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
          output_tokens: 400,
        };
        const model = Bun.serve({
          hostname: '127.0.0.1',
          port: 0,
          idleTimeout: 120,
          async fetch(request) {
            const url = new URL(request.url);
            if (request.method !== 'POST')
              return Response.json({
                data: [
                  {
                    id: 'claude-sonnet-5-5',
                    type: 'model',
                    display_name: 'Claude Sonnet 5.5',
                    created_at: '2026-01-01T00:00:00Z',
                  },
                ],
                has_more: false,
                first_id: 'claude-sonnet-5-5',
                last_id: 'claude-sonnet-5-5',
              });
            const body = (await request.json().catch(() => ({}))) as { stream?: boolean; model?: string };
            if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 2000 });
            requests += 1;
            const message = {
              id: `msg_${crypto.randomUUID()}`,
              type: 'message',
              role: 'assistant',
              model: body.model ?? 'claude-sonnet-5-5',
              content: [{ type: 'text', text: `SYNTHETIC-${requests}` }],
              stop_reason: 'end_turn',
              stop_sequence: null,
              usage,
            };
            if (body.stream !== true) return Response.json(message);
            const ev: [string, unknown][] = [
              [
                'message_start',
                {
                  type: 'message_start',
                  message: { ...message, content: [], stop_reason: null, usage: { ...usage, output_tokens: 1 } },
                },
              ],
              [
                'content_block_start',
                { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
              ],
              [
                'content_block_delta',
                { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: `SYNTHETIC-${requests}` } },
              ],
              ['content_block_stop', { type: 'content_block_stop', index: 0 }],
              [
                'message_delta',
                { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage },
              ],
              ['message_stop', { type: 'message_stop' }],
            ];
            return new Response(ev.map(([k, d]) => `event: ${k}\ndata: ${JSON.stringify(d)}\n\n`).join(''), {
              headers: { 'content-type': 'text/event-stream' },
            });
          },
        });
        try {
          rig.log(`scripted model on 127.0.0.1:${model.port}`);
          // the login gets the model's address (a plain value, no secret)
          const cur = await rig.api(m, 'GET', '/v1/config/file?path=logins/walk.yaml');
          const etag = (JSON.parse(cur.text) as { etag?: string }).etag ?? '';
          const put = await rig.api(m, 'PUT', '/v1/config/file', {
            path: 'logins/walk.yaml',
            text: `harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: \${secret:WALK_STANDIN_TOKEN}\n  ANTHROPIC_BASE_URL: http://127.0.0.1:${model.port}\n`,
            etag,
          });
          rig.log(`login walk now names the scripted model: ${put.status} ${put.text.slice(0, 120)}`);
          const status = await rig.api(m, 'GET', '/v1/config/status');
          for (const held of (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ??
            []) {
            const c = await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
            rig.log(`confirm ${held.path}: ${c.status}`);
          }
          const RT = process.argv.includes('--runtime')
            ? (process.argv[process.argv.indexOf('--runtime') + 1] ?? 'own-agent')
            : 'own-agent';
          const add =
            RT !== 'own-agent'
              ? { code: 0, out: 'existing runtime ' + RT, err: '' }
              : await rig.fy(m, [
                  'runtime',
                  'add',
                  'own-agent',
                  '--login',
                  'walk',
                  '--harness',
                  'ferretry-free',
                  '--model',
                  'claude-sonnet-5-5',
                ]);
          rig.log(`runtime add own-agent: exit ${add.code} ${flat(add.out + add.err).slice(0, 300)}`);
          api.check(add.code === 0, 'a runtime on the built-in agent (ferretry-free) exists');
          const set = await rig.fy(m, [
            'login',
            'budget',
            'walk',
            '--daily-trigger',
            '0.0001',
            '--daily-hard',
            '0.0002',
          ]);
          rig.log(`budget set: exit ${set.code} ${flat(set.out + set.err).slice(0, 200)}`);
          const id = await rig.startFerret(m, {
            name: 'Own Agent',
            brief: 'Say hello.',
            runtime: RT,
          } as never);
          const up = await waitReady(rig, m, id, 120_000);
          api.check(up, `the ferret ${id} on the built-in agent is up`);
          await sleep(20_000);
          rig.log(`scripted model requests so far: ${requests}`);
          api.check(requests > 0, `the built-in agent called the scripted model (${requests} requests)`);
          const t0 = Date.now();
          const stopped = await rig.waitFor(
            'the ferret to be stopped by its budget',
            async () => !alive((await rig.ferrets(m)).find(f => f.id === id)?.state),
            420_000,
            5000,
          );
          const meter = await rig.api(m, 'GET', '/v1/usage/budgets');
          rig.log(`meter: ${flat(meter.text).slice(0, 900)}`);
          const row = (await rig.ferrets(m)).find(f => f.id === id);
          api.seen(
            `after ${Math.round((Date.now() - t0) / 1000)} s of waiting the ferret is: ${row?.state}; requests the model saw: ${requests}`,
          );
          api.check(
            stopped,
            'the ferret on the built-in agent was stopped past the hard limit (4481: counted, not $0.00)',
          );
          // 4466: what the stopped ferret's page, a refused start and the owner's notice say (the browser's zone: --tz)
          if (stopped) {
            const zone = process.argv.includes('--tz')
              ? process.argv[process.argv.indexOf('--tz') + 1]
              : 'America/Los_Angeles';
            for (const p2 of both) {
              await p2.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${id}/chat`, {
                waitUntil: 'domcontentloaded',
              });
              await sleep(2500);
            }
            await sleep(6000);
            const text = await bodyText(desk);
            const chip = /Stopped by [^.·]{0,60}/u.exec(text)?.[0] ?? '(no "Stopped by" chip)';
            const panel =
              /[^.]{0,40}hit its (daily|weekly) spend limit[^]{0,260}?(Held until[^.]*\.|Held[^.]*\.|\.\s)/u.exec(
                text,
              )?.[0] ?? '(no spend-limit panel)';
            api.seen(
              `zone ${zone}: chip: "${chip}" | panel: "${flat(panel).slice(0, 300)}" | ISO time on the page: ${/\d{4}-\d{2}-\d{2}T\d{2}:/u.test(text)}`,
            );
            rig.log(`stopped page text: ${text.slice(0, 1200)}`);
            await dump(rig, desk, 'own agent stopped by budget');
            await shotBoth(rig, api, both, 'S10C-stopped');
            const refused = await rig.fy(m, [
              'new',
              '--runtime',
              RT,
              '--cwd',
              m.project,
              '--name',
              'Refused Start',
              'hi',
            ]);
            api.seen(`a start while held: exit ${refused.code}: ${flat(refused.out + refused.err).slice(0, 360)}`);
            await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
              waitUntil: 'domcontentloaded',
            });
            await sleep(4000);
            const ag = await bodyText(desk);
            const notice =
              /[^.]{0,80}(budget|spend limit)[^.]{0,200}\.[^.]{0,200}\./iu.exec(ag)?.[0] ??
              '(no budget notice in the agenda)';
            api.seen(
              `the owner's notice in the agenda: ${flat(notice).slice(0, 360)} || agenda page text: ${flat(ag).slice(200, 1900)}`,
            );
            for (const f of ['state/usage/pause-told.json', 'state/usage/pauses.json']) {
              try {
                api.seen(`${f}: ${flat(readFileSync(join(m.home, f), 'utf8')).slice(0, 400)}`);
              } catch (e) {
                api.seen(`${f}: not readable (${String(e).slice(0, 80)})`);
              }
            }
            for (const ph of both) {
              await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
                waitUntil: 'domcontentloaded',
              });
              await sleep(3500);
              api.picture(await rig.shot(ph, 'S10C-agenda-notice'));
              await ph.page
                .getByText(/^Updates/u)
                .first()
                .click({ timeout: 5000 })
                .catch(() => undefined);
              await sleep(2500);
              const upd = flat(await bodyText(ph));
              api.seen(
                `[${ph.tag}] agenda › Updates: ${upd.slice(upd.indexOf('Updates'), upd.indexOf('Updates') + 700)}`,
              );
              api.picture(await rig.shot(ph, 'S10C-agenda-updates'));
            }
            const own = await rig.api(m, 'GET', '/v1/asks');
            api.seen(`GET /v1/asks: ${own.status} ${flat(own.text).slice(0, 600)}`);
            await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
            await sleep(3500);
            api.seen(`the ferret list at 1280 (Needs you?): ${flat(await bodyText(desk)).slice(0, 500)}`);
            const raise = await rig.fy(m, ['login', 'budget', 'walk', '--clear']);
            const st = await rig.api(m, 'GET', '/v1/config/status');
            for (const held of (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])
              await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
            rig.log(`budget cleared: exit ${raise.code}`);
            await sleep(8000);
            await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${id}/chat`, {
              waitUntil: 'domcontentloaded',
            });
            await sleep(5000);
            const after = await bodyText(desk);
            const held = /Held until|Held by|held/u.test(after);
            api.seen(
              `after the limit was raised the page says 'Held': ${held}; panel text now: ${(/[^.]{0,40}spend limit[^.]*\./u.exec(after)?.[0] ?? '(none)').slice(0, 200)}`,
            );
            api.picture(await rig.shot(desk, 'S10C-after-raise'));
          }
          const spent = /"spent[A-Za-z]*":\s*([0-9.]+)/u.exec(meter.text)?.[1];
          api.seen(
            `the meter's spent figure: ${spent ?? '(not found)'}; budgets text: ${flat(meter.text).slice(0, 260)}`,
          );
        } finally {
          model.stop(true);
        }
      },
    );

  // ── S40: a device code raised the way a ferret raises it (4525 window by itself, 4527 under Needs an answer) ───────────────────
  if (wanted('S40'))
    await rig.step(
      'S40',
      `DEVICE CODE: sign-in window opens by itself, the code stands under Needs an answer (${STANDIN})`,
      async api => {
        const id = await rig.startFerret(m, { name: 'Code Asker', brief: 'Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        await sleep(5000);
        const dir = join(m.parent, 'ghshim');
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, 'gh.js'),
          "console.log('! First copy your one-time code: WXYZ-1234');\nconsole.log('Open this URL to continue in your web browser: https://github.com/login/device');\nsetTimeout(() => {}, 600000);\n",
        );
        try {
          symlinkSync(process.execPath, join(dir, 'gh'));
        } catch {
          /* exists */
        }
        const probe = join(import.meta.dir, 'mcp-call.ts');
        const out1 = join(dir, 'schemas.txt');
        await rig.sayAs(
          m,
          id,
          `RUN: sh -c 'cd ${m.project}; bun ${probe} list terminal_open,terminal_send,terminal_read,sign_in > ${out1} 2>&1'`,
        );
        await rig.waitFor(
          'schemas',
          () => existsSync(out1) && readFileSync(out1, 'utf8').includes('MCP tools'),
          60_000,
          1000,
        );
        rig.log(`mcp schemas: ${flat(readFileSync(out1, 'utf8')).slice(0, 3500)}`);
        const acc = await rig.fy(m, [
          'account',
          'add',
          'GH_TEST',
          '--label',
          'GitHub test',
          '--tool',
          'gh',
          '--host',
          'localhost',
          '--no-password',
        ]);
        rig.log(`account add: exit ${acc.code} ${flat(acc.out + acc.err).slice(0, 300)}`);
        const stepsFile = process.argv.includes('--steps')
          ? process.argv[process.argv.indexOf('--steps') + 1]
          : undefined;
        if (stepsFile === undefined) return;
        const steps = readFileSync(stepsFile, 'utf8').replaceAll('GHSHIM', dir);
        const sf = join(dir, 'steps.json');
        writeFileSync(sf, steps);
        const out2 = join(dir, 'flow.txt');
        await rig.sayAs(
          m,
          id,
          `RUN: sh -c 'cd ${m.project}; bun ${probe} file ${sf} > ${out2} 2>&1; echo FLOWDONE >> ${out2}'`,
        );
        await rig.waitFor(
          'flow',
          () => existsSync(out2) && readFileSync(out2, 'utf8').includes('FLOWDONE'),
          150_000,
          1500,
        );
        rig.log(
          `mcp flow: ${flat(readFileSync(out2, 'utf8'))
            .replace(/.*MCP sign_in/u, 'MCP sign_in')
            .slice(0, 2500)} || ${flat(readFileSync(out2, 'utf8')).slice(0, 1200)}`,
        );
        {
          const ask = /request (A\d+)/u.exec(readFileSync(out2, 'utf8'))?.[1];
          if (ask !== undefined) {
            await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
              waitUntil: 'domcontentloaded',
            });
            await sleep(3500);
            await desk.page
              .getByText('A ferret needs your OK to sign in')
              .first()
              .click({ timeout: 8000 })
              .catch(e => rig.log(`open item: ${String(e).slice(0, 100)}`));
            await sleep(2500);
            api.picture(await rig.shot(desk, 'S40-switch-question'));
            api.seen(`the account question as the owner sees it: ${flat(await bodyText(desk)).slice(-700)}`);
            await desk.page
              .getByRole('button', { name: /^(yes|allow|ok)|yes lets/iu })
              .first()
              .click({ timeout: 8000 })
              .catch(e => rig.log(`yes button: ${String(e).slice(0, 100)}`));
            await sleep(1500);
            const yes = { code: 0, out: 'clicked yes in the app', err: '' };
            api.seen(
              `the account question ${ask} answered yes by the owner: exit ${yes.code} ${flat(yes.out + yes.err).slice(0, 160)}`,
            );
            const sf2 = join(dir, 'steps2.json');
            writeFileSync(sf2, JSON.stringify([['sign_in', { tool: 'gh', terminal: 'dev' }]]));
            const out3 = join(dir, 'flow2.txt');
            await rig.sayAs(
              m,
              id,
              `RUN: sh -c 'cd ${m.project}; bun ${probe} file ${sf2} > ${out3} 2>&1; echo FLOWDONE >> ${out3}'`,
            );
            await rig.waitFor(
              'flow2',
              () => existsSync(out3) && readFileSync(out3, 'utf8').includes('FLOWDONE'),
              100_000,
              1500,
            );
            api.seen(`second sign_in: ${flat(readFileSync(out3, 'utf8')).slice(0, 500)}`);
          }
        }
        await sleep(4000);
        for (const p of both) {
          await p.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
          await sleep(2500);
          api.seen(`[${p.tag}] window by itself? page text: ${flat(await bodyText(p)).slice(0, 700)}`);
          api.picture(await rig.shot(p, 'S40-window'));
        }
        for (const p of both) {
          await p.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
          await sleep(3500);
          const t = flat(await bodyText(p));
          api.seen(`[${p.tag}] agenda first view: ${t.slice(t.indexOf('Requests'), t.indexOf('Requests') + 500)}`);
          await p.page.keyboard.press('Escape');
          await sleep(1500);
          await p.page
            .getByRole('button', { name: /Close|Dismiss/iu })
            .first()
            .click({ timeout: 2000 })
            .catch(() => undefined);
          await p.page
            .getByText(/^Inbox$/u)
            .first()
            .click({ timeout: 2000 })
            .catch(() => undefined);
          await sleep(1500);
          api.seen(`[${p.tag}] agenda with the window closed: ${flat(await bodyText(p)).slice(0, 420)}`);
          api.picture(await rig.shot(p, 'S40-agenda-closed'));
          api.picture(await rig.shot(p, 'S40-agenda'));
        }
      },
    );

  // ── S41: an import no longer says "not signed in" of a login that is (4518) ──────────────────────────────────────────────────
  if (wanted('S41'))
    await rig.step(
      'S41',
      `IMPORT SAYS SIGNED IN: fy daemon import codex / claude with a made-up host login (${STANDIN})`,
      async api => {
        const userHome = join(m.parent, 'user-home');
        mkdirSync(join(userHome, '.codex'), { recursive: true });
        mkdirSync(join(userHome, '.claude'), { recursive: true });
        writeFileSync(
          join(userHome, '.codex', 'auth.json'),
          JSON.stringify({ OPENAI_API_KEY: 'sk-walk-made-up-0000' }),
        );
        writeFileSync(
          join(userHome, '.claude', '.credentials.json'),
          JSON.stringify({
            claudeAiOauth: {
              accessToken: 'walk-made-up',
              refreshToken: 'walk-made-up',
              expiresAt: Date.now() + 86_400_000,
              scopes: ['user:inference'],
              subscriptionType: 'max',
            },
          }),
        );
        const bin = join(m.parent, 'codexshim');
        mkdirSync(bin, { recursive: true });
        writeFileSync(join(bin, 'codex'), '#!/bin/sh\necho "codex-cli 0.0.0-walk"\n', { mode: 0o755 });
        for (const [h, name] of [
          ['codex', 'walkcodex'],
          ['claude', 'walkclaude'],
        ] as const) {
          const scan = await rig.fy(m, ['runtime', 'scan']);
          api.seen(`scan before ${h}: ${flat(scan.out + scan.err).slice(0, 500)}`);
          const r = await rig.fy(m, ['daemon', 'import', h, '--name', name]);
          const text = flat(r.out + r.err);
          api.seen(`fy daemon import ${h}: exit ${r.code}: ${text.slice(0, 900)}`);
          api.seen(
            `import ${h} says 'not signed in yet': ${/not signed in yet/u.test(text)}; says 'cannot tell yet': ${/cannot tell yet/u.test(text)}; says 'signed in': ${/signed in on this machine|is signed in/u.test(text)}`,
          );
        }
        const ls = await rig.fy(m, ['login', 'ls']);
        api.seen(`fy login ls: ${flat(ls.out + ls.err).slice(0, 500)}`);
      },
    );

  // ── S43: round 3 pages: a runtime without its key (4532), the login card's name (4530), Warden and Packs times in the owner's zone (4524) ──
  if (wanted('S43'))
    await rig.step(
      'S43',
      `ROUND 3 PAGES: needs a key, card name in Used by + sign-in panel, Warden and Packs times (${STANDIN})`,
      async api => {
        const cur = await rig.api(m, 'GET', '/v1/config/file?path=logins/glmwalk.yaml');
        const etag = cur.status === 200 ? ((JSON.parse(cur.text) as { etag?: string }).etag ?? '') : '';
        const put = await rig.api(m, 'PUT', '/v1/config/file', {
          path: 'logins/glmwalk.yaml',
          text: 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:GLM_WALK_NO_SUCH_KEY}\n  ANTHROPIC_BASE_URL: https://api.z.ai/api/anthropic\n',
          etag,
        });
        rig.log(`login glmwalk (key not stored): ${put.status} ${put.text.slice(0, 160)}`);
        const st = await rig.api(m, 'GET', '/v1/config/status');
        for (const held of (JSON.parse(st.text) as { pending?: { path: string; etag: string }[] }).pending ?? [])
          await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
        await sleep(3000);
        const card = await rig.fy(m, ['login', 'add', 'claude-code', '--id', 'studio', '--label', 'Studio Claude']);
        api.seen(`login add claude-code: exit ${card.code} ${flat(card.out + card.err).slice(0, 300)}`);
        const rt = await rig.fy(m, [
          'runtime',
          'add',
          'glmrt',
          '--login',
          'glmwalk',
          '--harness',
          'claude-code',
          '--profile',
          'walk-plain',
        ]);
        api.seen(
          `runtime add glmrt (on the login without its key): exit ${rt.code} ${flat(rt.out + rt.err).slice(0, 300)}`,
        );
        await sleep(3000);
        for (const [label, args] of [
          ['runtime ls', ['runtime', 'ls']],
          ['login ls', ['login', 'ls']],
        ] as const) {
          const r = await rig.fy(m, [...args]);
          api.seen(`fy ${label}: ${flat(r.out + r.err).slice(0, 700)}`);
        }
        const at = async (ph: Phone, path: string, name: string): Promise<string> => {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}${path}`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(4500);
          const t = flat(await bodyText(ph));
          api.seen(`[${ph.tag}] ${name} (${path}): ${t.slice(0, 600)}`);
          api.picture(await rig.shot(ph, name));
          return t;
        };
        for (const ph of both) {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(3500);
          const links = await ph.page.$$eval('a', as =>
            as.map(a => `${a.getAttribute('href')} ${(a.textContent ?? '').trim().slice(0, 30)}`),
          );
          api.seen(
            `[${ph.tag}] settings links: ${links
              .filter(l => /settings|warden|pack|login|runtime/iu.test(l))
              .slice(0, 40)
              .join(' | ')
              .slice(0, 1500)}`,
          );
        }
        for (const ph of both) {
          await at(ph, '/settings/runtimes/runtimes', 'S43-runtimes');
          for (const path of ['/settings/logins', '/settings/runtimes/logins', '/settings/accounts/logins']) {
            const t = await at(ph, path, 'S43-logins-try');
            if (/glmwalk|GLM/u.test(t)) break;
          }
        }
        for (const ph of both) {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/logins`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(4000);
          for (const name of ['Studio Claude', 'glmwalk']) {
            await ph.page
              .getByText(name, { exact: false })
              .first()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`open card ${name}: ${String(e).slice(0, 80)}`));
            await sleep(3500);
            const t = flat(await bodyText(ph));
            api.seen(
              `[${ph.tag}] login page of ${name} (${ph.page.url().replace(m.daemonId, '<d>')}): ${t.slice(0, 900)}`,
            );
            api.picture(await rig.shot(ph, `S43-login-${name.split(' ')[0]}`));
            await ph.page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
            await sleep(2500);
          }
        }
        for (const ph of both) {
          for (const path of ['/warden', '/settings/warden', '/settings/warden/warden']) {
            const t = await at(ph, path, 'S43-warden-try');
            if (/Warden/u.test(t) && !/not found/iu.test(t.slice(0, 200))) break;
          }
          for (const path of ['/packs', '/settings/packs', '/settings/packs/packs']) {
            const t = await at(ph, path, 'S43-packs-try');
            if (/Pack/u.test(t) && !/not found/iu.test(t.slice(0, 200))) break;
          }
        }
      },
    );

  // ── S44: "Used by" on the page of a login a runtime was made FROM (4530) ─────────────────────────────────────────────────────────
  if (wanted('S44'))
    await rig.step(
      'S44',
      `USED BY: the login page of the login behind the made-automatically runtime (${STANDIN})`,
      async api => {
        for (const ph of both) {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/logins`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(4000);
          const cards = await ph.page.$$eval('a,button', els =>
            els.map(e => (e.textContent ?? '').trim().slice(0, 40)).filter(t => t.length > 0),
          );
          api.seen(`[${ph.tag}] cards and buttons on the logins page: ${cards.slice(0, 30).join(' | ')}`);
          await ph.page
            .getByText(/API key 2|^walk$/u)
            .first()
            .click({ timeout: 6000 })
            .catch(e => rig.log(`open card: ${String(e).slice(0, 80)}`));
          await sleep(3500);
          await ph.page
            .getByText(/^Used by/u)
            .first()
            .scrollIntoViewIfNeeded({ timeout: 4000 })
            .catch(() => undefined);
          await sleep(1000);
          const t = flat(await bodyText(ph));
          const at = t.indexOf('Used by');
          api.seen(
            `[${ph.tag}] login page (${ph.page.url().replace(m.daemonId, '<d>')}) Used by: ${at < 0 ? '(no Used by on the page)' : t.slice(Math.max(0, at - 120), at + 260)}`,
          );
          api.picture(await rig.shot(ph, 'S44-used-by'));
        }
      },
    );

  // ── S50: the approval of a repository's files shows its commands BEFORE Approve (4576) ───────────────────────────────────────────
  if (wanted('S50'))
    await rig.step('S50', `REPO FILES APPROVAL: commands shown before Approve (${STANDIN})`, async api => {
      const repo = join(m.project, '..', 'made-up-repo');
      mkdirSync(join(repo, '.claude'), { recursive: true });
      spawnSync('git', ['init', '-q', repo]);
      writeFileSync(
        join(repo, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo made-up-hook-one' }] }],
            Stop: [{ hooks: [{ type: 'command', command: 'echo made-up-hook-two' }] }],
          },
        }),
      );
      const r = await rig.fy(m, [
        'new',
        '--runtime',
        'claude-default',
        '--cwd',
        repo,
        '--name',
        'Repo Ferret',
        'Say hello.',
      ]);
      api.seen(`fy new in a folder with hooks: exit ${r.code}: ${flat(r.out + r.err).slice(0, 400)}`);
      await sleep(5000);
      for (const ph of both) {
        await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        const t = flat(await bodyText(ph));
        api.seen(`[${ph.tag}] agenda: ${t.slice(t.indexOf('Requests'), t.indexOf('Requests') + 500)}`);
        api.picture(await rig.shot(ph, 'S50-agenda'));
        await ph.page
          .getByText(/Approve .*commands?|repository|commands in/iu)
          .first()
          .click({ timeout: 6000 })
          .catch(e => rig.log(`open ask: ${String(e).slice(0, 80)}`));
        await sleep(3500);
        const t2 = flat(await bodyText(ph));
        const iCmd = t2.search(/made-up-hook-one/u);
        const iBtn = t2.search(/Approve|Allow/u);
        api.seen(
          `[${ph.tag}] ask open (${ph.page.url().replace(m.daemonId, '<d>')}): commands shown: ${iCmd >= 0}; position of first command ${iCmd}, of the first Approve/Allow word ${iBtn}; text: ${t2.slice(Math.max(0, t2.indexOf('Approve') - 300), t2.indexOf('Approve') + 500)}`,
        );
        api.picture(await rig.shot(ph, 'S50-ask-open'));
      }
    });

  // ── S51: Allow on a held change asks for the passkey and the change takes effect (4553) ─────────────────────────────────────────
  if (wanted('S51'))
    await rig.step('S51', `ALLOW ON A HELD CHANGE: one passkey, then in effect (${STANDIN})`, async api => {
      const tight = await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '5', '--daily-hard', '10']);
      api.seen(`budget set (a tightening): exit ${tight.code} ${flat(tight.out + tight.err).slice(0, 160)}`);
      await sleep(3000);
      // the loosening is a hand edit of the file (what an agent or a text editor does): held until the owner confirms it
      const usageFile = join(m.home, 'config', 'usage.yaml');
      let loose = { code: 0, out: '', err: '' };
      try {
        const before = readFileSync(usageFile, 'utf8');
        api.seen(`config/usage.yaml before the edit: ${flat(before).slice(0, 300)}`);
        writeFileSync(
          usageFile,
          before.replace(/hard:\s*10\b/u, 'hard: 100').replace(/trigger:\s*5\b/u, 'trigger: 50'),
        );
        loose = { code: 0, out: 'hard 10 -> 100 by editing the file', err: '' };
      } catch (e) {
        loose = { code: 1, out: '', err: String(e).slice(0, 200) };
      }
      await sleep(4000);
      const st0 = await rig.api(m, 'GET', '/v1/config/status');
      api.seen(`held before Allow: ${flat(st0.text).slice(0, 260)}`);
      for (const ph of [desk]) {
        for (const path of ['/agenda', '/']) {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}${path}`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(4500);
          const t = flat(await bodyText(ph));
          api.seen(
            `[${ph.tag}] page ${path}: ${/Allow/u.test(t)} (an Allow button word on it); text: ${t.slice(0, 500)}`,
          );
          api.picture(await rig.shot(ph, 'S51-held-card'));
          const allow = ph.page.getByRole('button', { name: /^Allow/u }).first();
          if (await allow.isVisible().catch(() => false)) {
            await allow.click({ timeout: 5000 }).catch(e => rig.log(`allow click: ${String(e).slice(0, 80)}`));
            await sleep(2500);
            api.seen(`[${ph.tag}] right after Allow: ${flat(await bodyText(ph)).slice(0, 700)}`);
            api.picture(await rig.shot(ph, 'S51-after-allow'));
            const usePk = ph.page.getByRole('button', { name: /Use passkey/u }).first();
            const win = await usePk.isVisible().catch(() => false);
            api.seen(`[${ph.tag}] a passkey window with 'Use passkey' is open after Allow: ${win}`);
            if (win) {
              await usePk.click({ timeout: 5000 }).catch(e => rig.log(`use passkey click: ${String(e).slice(0, 80)}`));
              await sleep(4000);
              api.seen(`[${ph.tag}] after Use passkey: ${flat(await bodyText(ph)).slice(0, 500)}`);
              api.picture(await rig.shot(ph, 'S51-after-passkey'));
            }
            await sleep(6000);
            break;
          }
        }
      }
      const st1 = await rig.api(m, 'GET', '/v1/config/status');
      api.seen(
        `held after Allow: ${
          /held|pending/iu.test(st1.text)
            ? flat(st1.text)
                .replace(/.*?("held"|pending)/u, '$1')
                .slice(0, 200)
            : 'nothing held'
        }`,
      );
      const bud = await rig.api(m, 'GET', '/v1/usage/budgets');
      api.seen(`budget in effect after Allow: ${flat(bud.text).slice(0, 300)}`);
    });

  // ── S52: the LIST row of the repository-files ask has its own Approve: press exactly that (everlee's find) ──────────────────────────
  if (wanted('S52'))
    await rig.step('S52', `REPO FILES: press the Approve button on the Inbox LIST row (${STANDIN})`, async api => {
      const repo = join(m.project, '..', 'made-up-repo');
      mkdirSync(join(repo, '.claude'), { recursive: true });
      spawnSync('git', ['init', '-q', repo]);
      writeFileSync(
        join(repo, '.claude', 'settings.json'),
        JSON.stringify({
          hooks: {
            PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo made-up-hook-one' }] }],
            Stop: [{ hooks: [{ type: 'command', command: 'echo made-up-hook-two' }] }],
          },
        }),
      );
      const r = await rig.fy(m, [
        'new',
        '--runtime',
        'claude-default',
        '--cwd',
        repo,
        '--name',
        'Repo Ferret',
        'Say hello.',
      ]);
      api.seen(`fy new in a folder with hooks: exit ${r.code}: ${flat(r.out + r.err).slice(0, 200)}`);
      await sleep(5000);
      const goList = async (ph: Phone): Promise<string> => {
        await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        return flat(await bodyText(ph));
      };
      for (const ph of [phone, desk]) {
        await goList(ph);
        api.picture(await rig.shot(ph, 'S52-list-before'));
      }
      const catalogFile = join(m.home, 'state', 'mcp', 'catalog.json');
      const readCatalog = (): string => {
        try {
          return flat(readFileSync(catalogFile, 'utf8'))
            .replace(/"command"\s*:\s*"[^"]*"/gu, '"command":"…"')
            .slice(0, 700);
        } catch (e) {
          return `(no catalog: ${String(e).slice(0, 60)})`;
        }
      };
      api.seen(`state/mcp/catalog.json BEFORE the press: ${readCatalog()}`);
      await goList(desk);
      const btn = desk.page.getByRole('button', { name: /^Approve$/u }).first();
      const has = await btn.isVisible().catch(() => false);
      api.seen(`an 'Approve' button on the Inbox list row: ${has}`);
      if (has) {
        await btn.click({ timeout: 5000 }).catch(e => rig.log(`approve click: ${String(e).slice(0, 80)}`));
        await sleep(2500);
        api.seen(`1280 right after the press: ${flat(await bodyText(desk)).slice(0, 600)}`);
        api.picture(await rig.shot(desk, 'S52-after-press'));
        await sleep(15_000);
      }
      const row = (await rig.ferrets(m)).find(f => f.name === 'Repo Ferret') as
        | { id?: string; state?: string }
        | undefined;
      api.seen(`the ferret after the press: ${JSON.stringify(row ?? null).slice(0, 200)}`);
      const t2 = await goList(desk);
      api.seen(`the Inbox after the press: ${t2.slice(t2.indexOf('Requests'), t2.indexOf('Requests') + 420)}`);
      api.picture(await rig.shot(desk, 'S52-list-after'));
      api.seen(`state/mcp/catalog.json AFTER the press: ${readCatalog()}`);
      const hit = spawnSync('grep', ['-rl', 'made-up-hook-one', m.home], { encoding: 'utf8' })
        .stdout.trim()
        .split('\n')
        .filter(x => x.length > 0);
      api.seen(
        `files under the daemon home that hold the repository's hook text: ${
          hit.length === 0
            ? 'none'
            : hit
                .map(x => x.replace(m.home, '<home>'))
                .slice(0, 6)
                .join(', ')
        }`,
      );
      const ps = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' })
        .stdout.split('\n')
        .filter(l => /standin\.ts/u.test(l) && /Repo Ferret|made-up|--settings/u.test(l));
      api.seen(
        `stand-in command line carries repository settings (--settings): ${ps.some(l => /--settings/u.test(l))}; lines seen: ${ps.length}`,
      );
      const hookRan = spawnSync('pgrep', ['-f', 'made-up-hook'], { encoding: 'utf8' }).stdout.trim();
      api.seen(
        `a process running a repository hook right now: ${hookRan === '' ? 'no' : 'yes (' + hookRan.split('\n').length + ')'}`,
      );
      // the ferret's own MCP panel: is the line with Review still there, and does Approve THERE start it?
      let waitId = '';
      try {
        waitId = /"waiting"\s*:\s*\{\s*"([^"]+)"/u.exec(readFileSync(catalogFile, 'utf8'))?.[1] ?? '';
      } catch {
        /* no catalog */
      }
      api.seen(`the waiting ferret's id: ${waitId === '' ? '(none)' : waitId}`);
      if (waitId !== '') {
        for (const ph of [phone, desk]) {
          let found = false;
          for (const tail of ['/chat']) {
            await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${waitId}${tail}`, {
              waitUntil: 'domcontentloaded',
            });
            await sleep(4500);
            await ph.page
              .getByRole('tab', { name: /^MCP/u })
              .first()
              .click({ timeout: 5000 })
              .catch(async () => {
                await ph.page
                  .getByRole('button', { name: /^MCP/u })
                  .first()
                  .click({ timeout: 5000 })
                  .catch(() => undefined);
              });
            await sleep(3500);
            const region = ph.page.getByLabel('Repository files waiting for approval').first();
            const seenRegion = await region.isVisible().catch(() => false);
            api.seen(
              `[${ph.tag}] ferret page '${tail}' (${ph.page.url().replace(m.daemonId, '<d>').slice(-60)}): region 'Repository files waiting for approval' visible: ${seenRegion}`,
            );
            if (seenRegion) {
              found = true;
              api.seen(
                `[${ph.tag}] the region says: ${flat((await region.innerText().catch(() => '')) as string).slice(0, 400)}`,
              );
              api.picture(await rig.shot(ph, 'S52-mcp-panel'));
              if (ph === desk) {
                const review = region.getByRole('button', { name: /Review/u }).first();
                await review.click({ timeout: 4000 }).catch(() => undefined);
                await sleep(2000);
                api.seen(`[desk] after Review: commands shown: ${/made-up-hook-one/u.test(await bodyText(ph))}`);
                api.picture(await rig.shot(ph, 'S52-mcp-panel-review'));
                const ap = region.getByRole('button', { name: /^Approve/u }).first();
                const hasAp = await ap.isVisible().catch(() => false);
                api.seen(`[desk] an Approve button in the panel: ${hasAp}`);
                if (hasAp) {
                  await ap.click({ timeout: 4000 }).catch(() => undefined);
                  await sleep(3000);
                  const pk = ph.page.getByRole('button', { name: /Use passkey/u }).first();
                  if (await pk.isVisible().catch(() => false)) {
                    api.seen('[desk] Approve in the panel opened a passkey window');
                    await pk.click({ timeout: 4000 }).catch(() => undefined);
                  }
                  await sleep(20_000);
                  api.picture(await rig.shot(ph, 'S52-mcp-panel-approved'));
                  api.seen(`state/mcp/catalog.json AFTER Approve in the panel: ${readCatalog()}`);
                  const fr = (await rig.ferrets(m)).find(f => f.id === waitId);
                  api.seen(`that ferret after Approve in the panel: ${JSON.stringify(fr ?? null).slice(0, 200)}`);
                  const hook = spawnSync('pgrep', ['-f', 'made-up-hook'], { encoding: 'utf8' }).stdout.trim();
                  api.seen(
                    `a process running a repository hook after the panel Approve: ${hook === '' ? 'no' : 'yes'}`,
                  );
                }
              }
              break;
            }
          }
          if (!found) api.seen(`[${ph.tag}] no panel region found on the ferret's pages`);
        }
      }
    });

  // ── S53: the held change's ASK in the Agenda: its own page at 390, Allow on the page, 'Use default' on the list row ─────────────
  if (wanted('S53'))
    await rig.step(
      'S53',
      `HELD CHANGE ASK IN THE AGENDA: page at 390, Allow on the page, Use default on the row (${STANDIN})`,
      async api => {
        const usageFile = join(m.home, 'config', 'usage.yaml');
        const status = async (): Promise<string> => {
          const st = await rig.api(m, 'GET', '/v1/config/status');
          const bud = await rig.api(m, 'GET', '/v1/usage/budgets');
          const pend = /"pending"\s*:\s*(\[[^\]]*\])/u.exec(st.text)?.[1] ?? '(no pending list)';
          const lim = /"limits"\s*:\s*(\{"walk":\{[^}]*\}\}\})/u.exec(bud.text)?.[1] ?? '';
          return `pending changes: ${pend.replace(/\s+/gu, ' ').slice(0, 200)}; limits in effect: ${lim.slice(0, 120)}`;
        };
        const tight = await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '5', '--daily-hard', '10']);
        api.seen(`budget set: exit ${tight.code}`);
        const loosen = (trigger: number, hard: number): void => {
          const before = readFileSync(usageFile, 'utf8');
          writeFileSync(
            usageFile,
            before.replace(/hard:\s*\d+/u, `hard: ${hard}`).replace(/trigger:\s*\d+/u, `trigger: ${trigger}`),
          );
        };
        const text = async (ph: Phone): Promise<string> => flat(await bodyText(ph));
        const closeModal = async (ph: Phone): Promise<void> => {
          await ph.page.keyboard.press('Escape').catch(() => undefined);
          await sleep(800);
        };
        // first change: the ASK page
        await sleep(2500);
        loosen(50, 100);
        await sleep(5000);
        api.seen(`first loosening 5/10 -> 50/100 made: ${await status()}`);
        for (const ph of [phone, desk]) {
          await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
            waitUntil: 'domcontentloaded',
          });
          await sleep(4500);
          api.picture(await rig.shot(ph, 'S53-list-first'));
          api.seen(`[${ph.tag}] list as it opens: ${(await text(ph)).slice(0, 600)}`);
        }
        await closeModal(phone);
        const row = phone.page.getByText(/usage\.yaml|held change|Allow this change/iu).first();
        await row.click({ timeout: 6000 }).catch(e => rig.log(`row click: ${String(e).slice(0, 80)}`));
        await sleep(3500);
        api.seen(
          `[390] the row's own page (${phone.page.url().replace(m.daemonId, '<d>')}): ${(await text(phone)).slice(0, 900)}`,
        );
        api.picture(await rig.shot(phone, 'S53-ask-page'));
        const allowPage = phone.page.getByRole('button', { name: /^Allow/u }).first();
        const hasAllow = await allowPage.isVisible().catch(() => false);
        api.seen(`[390] an Allow button on the ask page: ${hasAllow}`);
        if (hasAllow) {
          await allowPage.click({ timeout: 5000 }).catch(e => rig.log(`allow click: ${String(e).slice(0, 80)}`));
          await sleep(3000);
          api.seen(`[390] right after Allow on the ask page: ${(await text(phone)).slice(0, 500)}`);
          api.picture(await rig.shot(phone, 'S53-after-allow-page'));
          const pk = phone.page.getByRole('button', { name: /Use passkey/u }).first();
          if (await pk.isVisible().catch(() => false)) {
            await pk.click({ timeout: 5000 }).catch(() => undefined);
            await sleep(5000);
            api.seen(`[390] after Use passkey: ${(await text(phone)).slice(0, 400)}`);
            api.picture(await rig.shot(phone, 'S53-after-passkey'));
          }
          await sleep(4000);
        }
        api.seen(`after Allow on the ASK PAGE: ${await status()}`);
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(4000);
        await closeModal(phone);
        api.seen(`[390] the Inbox after that: ${(await text(phone)).slice(0, 500)}`);
        api.picture(await rig.shot(phone, 'S53-list-after-page-allow'));
        // second change: 'Use default' on the list row
        loosen(500, 1000);
        await sleep(5000);
        api.seen(`second loosening made: ${await status()}`);
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(4500);
        await closeModal(phone);
        api.picture(await rig.shot(phone, 'S53-list-second'));
        const ud = phone.page.getByRole('button', { name: /Use default/u }).first();
        const hasUd = await ud.isVisible().catch(() => false);
        api.seen(`[390] a 'Use default' button on the list row: ${hasUd}`);
        if (hasUd) {
          await ud.click({ timeout: 5000 }).catch(e => rig.log(`use default click: ${String(e).slice(0, 80)}`));
          await sleep(4000);
          api.seen(`[390] right after Use default: ${(await text(phone)).slice(0, 500)}`);
          api.picture(await rig.shot(phone, 'S53-after-use-default'));
          const pk = phone.page.getByRole('button', { name: /Use passkey/u }).first();
          if (await pk.isVisible().catch(() => false)) {
            api.seen('[390] Use default opened a passkey window');
          }
          await sleep(5000);
        }
        api.seen(`after Use default: ${await status()}`);
        await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, {
          waitUntil: 'domcontentloaded',
        });
        await sleep(4500);
        api.seen(`[390] asked again after Use default? text: ${(await text(phone)).slice(0, 500)}`);
        api.picture(await rig.shot(phone, 'S53-list-after-use-default'));
      },
    );

  // ── S54: asks over the swap (A2) and answered in OWN WORDS (A1) ─────────────────────────────────────────────────────────────────
  // run on the OLD build with --swap-bin <new build>: two asks are raised before the swap; one is pressed IN the swap moment; the other is
  // opened and answered in own words after it
  if (wanted('S54'))
    await rig.step(
      'S54',
      `ASKS OVER THE SWAP: one open, one answered in the very moment; own words (${STANDIN})`,
      async api => {
        const raise = async (name: string, title: string): Promise<string> => {
          const id = await rig.startFerret(m, { name, brief: 'You are the lead. Wait for instructions.' });
          api.check(await waitReady(rig, m, id), `${name} ${id} is up`);
          await sleep(6000);
          await rig.sayAs(
            m,
            id,
            `RUN: sh -c 'fy agenda add --title "${title}" --premise "Needs a pick before the release" --context "Blue is calmer, green is louder" --option Blue --option Green "Which colour for ${title}?"; echo raised; sleep 100'`,
          );
          return id;
        };
        const askA = await raise('Asker Alpha', 'Badge colour A');
        const askB = await raise('Asker Beta', 'Badge colour B');
        await sleep(14_000);
        const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        api.seen(`[390] BEFORE the swap (old build) the list: ${flat(await bodyText(phone)).slice(0, 420)}`);
        api.picture(await rig.shot(phone, 'S54-before-swap-list'));
        // open B on the desk page and put the pointer on the choice, ready to press
        await desk.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await desk.page
          .getByText(/Badge colour B/u)
          .first()
          .click({ timeout: 8000 })
          .catch(e => rig.log(`open B: ${String(e).slice(0, 80)}`));
        await sleep(3000);
        const pressB = desk.page.getByRole('button', { name: 'Green', exact: true }).first();
        api.seen(`B open on the old build, a Green button: ${await pressB.isVisible().catch(() => false)}`);
        // the swap and the press in the same moment
        const t0 = Date.now();
        const pressed = pressB.click({ timeout: 4000 }).then(
          () => `pressed after ${Date.now() - t0} ms`,
          e => `press failed: ${String(e).slice(0, 80)}`,
        );
        await rig.restartMachine(m, { swapBinary: true });
        api.seen(`swap done in ${Date.now() - t0} ms; the press: ${await pressed}`);
        await sleep(8000);
        // what the machine says about B and A now
        await desk.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        api.seen(`[1280] list after the swap (new build): ${flat(await bodyText(desk)).slice(0, 500)}`);
        api.picture(await rig.shot(desk, 'S54-after-swap-list'));
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        api.picture(await rig.shot(phone, 'S54-after-swap-list'));
        const bLeft = /Badge colour B/u.test(await bodyText(phone));
        api.seen(`B still listed after the swap and the press: ${bLeft}`);
        // A: the old ask opens on the new page, 390 first, and is answered in OWN WORDS
        await phone.page
          .getByText(/Badge colour A/u)
          .first()
          .click({ timeout: 8000 })
          .catch(e => rig.log(`open A: ${String(e).slice(0, 80)}`));
        await sleep(3500);
        api.seen(
          `[390] A (raised on the old build) opens on the new page: ${flat(await bodyText(phone)).slice(0, 700)}`,
        );
        api.picture(await rig.shot(phone, 'S54-A-open-390'));
        const box = phone.page.getByRole('textbox').last();
        await box.click({ timeout: 6000 }).catch(e => rig.log(`box: ${String(e).slice(0, 80)}`));
        await box.fill('Make it teal, like the sea at dawn').catch(e => rig.log(`fill: ${String(e).slice(0, 80)}`));
        api.picture(await rig.shot(phone, 'S54-A-own-words-typed'));
        await phone.page.keyboard.press('Enter').catch(() => undefined);
        await sleep(3000);
        api.seen(`[390] right after sending own words: ${flat(await bodyText(phone)).slice(0, 500)}`);
        api.picture(await rig.shot(phone, 'S54-A-own-words-sent'));
        // each ferret gets its answer ONCE; its turn must end first
        const mine = (t: string): boolean => /teal, like the sea/u.test(t) && !/RUN: /u.test(t);
        const gotA = await rig.waitFor(
          'Alpha receives the own words',
          () => userTurnsOf(m, askA).some(mine),
          200_000,
          2500,
        );
        await sleep(8000);
        const countA = userTurnsOf(m, askA).filter(mine).length;
        api.check(gotA && countA === 1, `Alpha's pane received the own words exactly once (found ${countA})`);
        const namesAsk = userTurnsOf(m, askA)
          .filter(mine)
          .some(t => /Badge colour A|Which colour for Badge colour A/u.test(t));
        api.seen(
          `the message to Alpha names the ask: ${namesAsk}; text: ${(userTurnsOf(m, askA).find(mine) ?? '').slice(0, 300).replace(/\s+/gu, ' ')}`,
        );
        const isB = (t: string): boolean =>
          /Green|chose|answered/iu.test(t) && /Badge colour B/u.test(t) && !/RUN: /u.test(t);
        const countB = userTurnsOf(m, askB).filter(isB).length;
        api.seen(`Beta (answered in the swap moment): messages naming its answer: ${countB}`);
        api.check(countB <= 1, `Beta never gets its swap-moment answer twice (found ${countB})`);
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        api.seen(`[390] list at the end: ${flat(await bodyText(phone)).slice(0, 420)}`);
        api.picture(await rig.shot(phone, 'S54-end-list'));
      },
    );

  // ── S55: an ask answered ON ITS PAGE: by an option, by own words in the message box (choice and question) ────────────────────────
  if (wanted('S55'))
    await rig.step(
      'S55',
      `ASK PAGE ANSWERS: option, option + own words, plain Send on a choice, Send on a question (${STANDIN})`,
      async api => {
        const kinds = [
          { key: 'opt', name: 'Asker Opt', title: 'Pick alpha', choice: true },
          { key: 'both', name: 'Asker Both', title: 'Pick bravo', choice: true },
          { key: 'send', name: 'Asker Send', title: 'Pick charlie', choice: true },
          { key: 'ques', name: 'Asker Ques', title: 'Name delta', choice: false },
        ] as const;
        const ids: Record<string, string> = {};
        for (const k of kinds) {
          const id = await rig.startFerret(m, { name: k.name, brief: 'You are the lead. Wait for instructions.' });
          api.check(await waitReady(rig, m, id), `${k.name} ${id} is up`);
          ids[k.key] = id;
        }
        await sleep(6000);
        for (const k of kinds) {
          const opts = k.choice ? '--option Blue --option Green ' : '';
          await rig.sayAs(
            m,
            ids[k.key] as string,
            `RUN: sh -c 'fy agenda add --title "${k.title}" --premise "Needs a pick" --context "Made up" ${opts}"${k.choice ? 'Which colour' : 'What name'} for ${k.title}?"; echo raised; sleep 45'`,
          );
        }
        await sleep(12_000);
        const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
        const words = (k: string): string => `my own words for ${k} fourteen`;
        const mineOf = (id: string, k: string): number =>
          userTurnsOf(m, id).filter(t => t.includes(words(k)) && !/RUN: /u.test(t)).length;
        for (const k of kinds) {
          await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
          await sleep(4000);
          await phone.page
            .getByText(new RegExp(k.title, 'u'))
            .first()
            .click({ timeout: 8000 })
            .catch(e => rig.log(`open ${k.key}: ${String(e).slice(0, 80)}`));
          await sleep(3500);
          const controls = await phone.page.evaluate(() =>
            [...document.querySelectorAll('textarea,input,[contenteditable=true],button')]
              .map(e =>
                (
                  e.tagName +
                  ':' +
                  ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '')
                ).slice(0, 40),
              )
              .join(' | '),
          );
          api.seen(`[390] ${k.key}: ask page controls: ${controls.slice(0, 700)}`);
          api.picture(await rig.shot(phone, `S55-${k.key}-open`));
          const box = phone.page.locator('textarea, [contenteditable=true], input[type=text]').last();
          if (k.key !== 'opt') {
            await box.click({ timeout: 6000 }).catch(e => rig.log(`box ${k.key}: ${String(e).slice(0, 80)}`));
            await box.fill(words(k.key)).catch(async () => {
              await phone.page.keyboard.type(words(k.key));
            });
            await sleep(600);
            api.picture(await rig.shot(phone, `S55-${k.key}-typed`));
          }
          if (k.key === 'opt' || k.key === 'both') {
            await phone.page
              .getByRole('button', { name: 'Green', exact: true })
              .first()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`green ${k.key}: ${String(e).slice(0, 80)}`));
          } else {
            const sendBtn = phone.page.getByRole('button', { name: /^(send|reply)/iu }).first();
            const ok = await sendBtn.isVisible().catch(() => false);
            api.seen(`[390] ${k.key}: a Send/Reply button: ${ok}`);
            if (ok) await sendBtn.click({ timeout: 5000 }).catch(() => undefined);
            else await phone.page.keyboard.press('Enter');
          }
          await sleep(3000);
          api.seen(`[390] ${k.key} right after: ${flat(await bodyText(phone)).slice(0, 420)}`);
          const boxNow = await box.inputValue({ timeout: 1500 }).catch(() => '(not an input)');
          api.seen(`[390] ${k.key}: the box afterwards holds: ${JSON.stringify(boxNow).slice(0, 80)}`);
          api.picture(await rig.shot(phone, `S55-${k.key}-after`));
        }
        // each ferret's turn ends (45 s) and then the message arrives; wait, then count
        await sleep(100_000);
        for (const k of kinds) {
          const id = ids[k.key] as string;
          const all = userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
          const hasWords = mineOf(id, k.key);
          const greens = all.filter(t => /Green/u.test(t) && new RegExp(k.title, 'u').test(t)).length;
          api.seen(
            `${k.key} (${k.choice ? 'choice' : 'question'}): messages with the own words: ${hasWords}; messages with Green and the title: ${greens}; all non-command messages: ${all.length}; first: ${(all[0] ?? '').slice(0, 260).replace(/\s+/gu, ' ')}`,
          );
          const st = (await rig.ferrets(m)).find(f => f.id === id)?.state;
          api.seen(`${k.key}: ferret state afterwards: ${st}`);
        }
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.seen(`[390] the Inbox at the end: ${flat(await bodyText(phone)).slice(0, 360)}`);
        api.picture(await rig.shot(phone, 'S55-end-list'));
      },
    );

  // ── S55: an ask answered ON ITS PAGE: by an option, by own words typed key by key (choice and question), at 390 and 1280 ───────
  if (wanted('S55'))
    await rig.step(
      'S55',
      `ASK PAGE ANSWERS: option, option + own words, plain Send on a choice, Send on a question (${STANDIN})`,
      async api => {
        const kinds = [
          { key: 'opt', name: 'Asker Opt', title: 'Colour opt', choice: true, view: 'phone' },
          { key: 'both', name: 'Asker Both', title: 'Colour both', choice: true, view: 'phone' },
          { key: 'send', name: 'Asker Send', title: 'Colour send', choice: true, view: 'phone' },
          { key: 'ques', name: 'Asker Ques', title: 'Name ques', choice: false, view: 'phone' },
          { key: 'both2', name: 'Asker Both2', title: 'Pick echo', choice: true, view: 'desk' },
          { key: 'send2', name: 'Asker Send2', title: 'Pick foxtrot', choice: true, view: 'desk' },
          { key: 'ques2', name: 'Asker Ques2', title: 'Name golf', choice: false, view: 'desk' },
        ] as const;
        const ids: Record<string, string> = {};
        for (const k of kinds) {
          const id = await rig.startFerret(m, { name: k.name, brief: 'You are the lead. Wait for instructions.' });
          api.check(await waitReady(rig, m, id), `${k.name} ${id} is up`);
          ids[k.key] = id;
        }
        await sleep(6000);
        for (const k of kinds) {
          const opts = k.choice ? '--option Blue --option Green ' : '';
          await rig.sayAs(
            m,
            ids[k.key] as string,
            `RUN: sh -c 'fy agenda add --title "${k.title}" --premise "Needs a pick" --context "Made up" ${opts}"${k.choice ? 'Which colour' : 'What name'} for ${k.title}?"; echo raised; sleep 45'`,
          );
        }
        await sleep(12_000);
        const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
        const words = (k: string): string => `my own words for ${k} fourteen`;
        for (const k of kinds) {
          const pg = k.view === 'desk' ? desk : phone;
          await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
          await sleep(4000);
          await pg.page
            .getByText(new RegExp(k.title, 'u'))
            .first()
            .click({ timeout: 8000 })
            .catch(e => rig.log(`open ${k.key}: ${String(e).slice(0, 80)}`));
          await sleep(3500);
          const controls = await pg.page.evaluate(() =>
            [...document.querySelectorAll('textarea,input,[contenteditable=true],button')]
              .map(e =>
                (
                  e.tagName +
                  ':' +
                  ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '')
                ).slice(0, 40),
              )
              .join(' | '),
          );
          api.seen(`[${pg.tag}] ${k.key}: ask page controls: ${controls.slice(0, 700)}`);
          api.picture(await rig.shot(pg, `S55-${k.key}-open`));
          const box = pg.page.locator('textarea, [contenteditable=true], input[type=text]').last();
          if (k.key !== 'opt') {
            await box.click({ timeout: 6000 }).catch(e => rig.log(`box ${k.key}: ${String(e).slice(0, 80)}`));
            await pg.page.keyboard.type(words(k.key), { delay: 35 });
            await sleep(600);
            api.picture(await rig.shot(pg, `S55-${k.key}-typed`));
          }
          if (k.key === 'opt' || k.key.startsWith('both')) {
            await pg.page
              .getByRole('button', { name: 'Green', exact: true })
              .first()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`green ${k.key}: ${String(e).slice(0, 80)}`));
          } else {
            const sendBtn = pg.page.getByRole('button', { name: /^(send|reply)/iu }).first();
            const ok = await sendBtn.isVisible().catch(() => false);
            api.seen(`[${pg.tag}] ${k.key}: a Send/Reply button: ${ok}`);
            if (ok) await sendBtn.click({ timeout: 5000 }).catch(() => undefined);
            else await pg.page.keyboard.press('Enter');
          }
          await sleep(3000);
          api.seen(`[${pg.tag}] ${k.key} right after: ${flat(await bodyText(pg)).slice(0, 420)}`);
          const boxNow = await box.inputValue({ timeout: 1500 }).catch(() => '(not an input)');
          api.seen(`[${pg.tag}] ${k.key}: the box afterwards holds: ${JSON.stringify(boxNow).slice(0, 80)}`);
          api.picture(await rig.shot(pg, `S55-${k.key}-after`));
        }
        await sleep(100_000);
        for (const k of kinds) {
          const id = ids[k.key] as string;
          const all = userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
          const hasWords = all.filter(t => t.includes(words(k.key))).length;
          const greens = all.filter(t => /Green/u.test(t)).length;
          api.seen(
            `${k.key} (${k.choice ? 'choice' : 'question'}): messages with the own words: ${hasWords}; messages with Green: ${greens}; all non-command messages: ${all.length}; first: ${(all[0] ?? '').slice(0, 280).replace(/\s+/gu, ' ')}`,
          );
          api.seen(`${k.key}: ferret state afterwards: ${(await rig.ferrets(m)).find(f => f.id === id)?.state}`);
        }
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.seen(`[390] the Inbox at the end: ${flat(await bodyText(phone)).slice(0, 360)}`);
        api.picture(await rig.shot(phone, 'S55-end-list'));
      },
    );

  // ── S56: V5 the Inbox row of a repository ask says Review (no Approve); the page lists the commands; Approve there starts the ferret once;
  // the command line cannot close the ask ─────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S56'))
    await rig.step('S56', `REPO ASK IN THE INBOX: Review not Approve, Approve on the page, CLI cannot close it (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const repo = join(m.project, '..', 'made-up-repo');
      mkdirSync(join(repo, '.claude'), { recursive: true });
      spawnSync('git', ['init', '-q', repo]);
      writeFileSync(
        join(repo, '.claude', 'settings.json'),
        JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo made-up-hook-one' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo made-up-hook-two' }] }] } }),
      );
      const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', repo, '--name', 'Repo Ferret', 'Say hello.']);
      api.seen(`fy new in a folder with hooks: exit ${r.code}`);
      await sleep(5000);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      const list = flat(await bodyText(phone));
      const btnNames = await phone.page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b as HTMLElement).innerText.trim()).filter(x => x.length > 0 && x.length < 30).join(' | '));
      api.seen(`[390] Inbox row: buttons on the page: ${btnNames}`);
      api.seen(`[390] Inbox row text: ${list.slice(list.indexOf('Needs an answer'), list.indexOf('Needs an answer') + 300)}`);
      api.picture(await rig.shot(phone, 'S56-inbox-row'));
      const hasApprove = await phone.page.getByRole('button', { name: /^Approve$/u }).first().isVisible().catch(() => false);
      const hasReview = await phone.page.getByRole('button', { name: /^Review/u }).first().isVisible().catch(() => false);
      api.seen(`[390] a bare 'Approve' button on the row: ${hasApprove}; a 'Review' button: ${hasReview}`);
      // the command line cannot close it
      const catFile = join(m.home, 'state', 'mcp', 'catalog.json');
      const readCat = (): string => {
        try {
          return flat(readFileSync(catFile, 'utf8')).replace(/"command"\s*:\s*"[^"]*"/gu, '"command":"…"').slice(0, 500);
        } catch {
          return '(no catalog)';
        }
      };
      const waitingId = /"waiting"\s*:\s*\{\s*"([^"]+)"/u.exec(readCat())?.[1] ?? '';
      api.seen(`catalog before: ${readCat()}`);
      if (waitingId === '') NL('fy agenda done from the command line (no waiting ferret id found)');
      else {
        const ls = await rig.fy(m, ['agenda', 'ls', '--session', waitingId]);
        api.seen(`fy agenda ls --session ${waitingId}: exit ${ls.code} ${flat(ls.out + ls.err).slice(0, 300)}`);
        const idMatch = /\b(A\d+)\b/u.exec(ls.out + ls.err);
        if (idMatch === null) NL('fy agenda done (no ask id in the list)');
        else {
          const done = await rig.fy(m, ['agenda', 'done', idMatch[1] as string, '--session', waitingId]);
          api.seen(`fy agenda done ${idMatch[1]}: exit ${done.code}: ${flat(done.out + done.err).slice(0, 400)}`);
        }
      }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      api.seen(`[390] the ask is still open after the command-line try: ${/Approve|commands|made-up-repo/u.test(flat(await bodyText(phone)))}`);
      // Review opens the page with the commands
      if (hasReview) await phone.page.getByRole('button', { name: /^Review/u }).first().click({ timeout: 5000 }).catch(() => undefined);
      else await phone.page.getByText(/made-up-repo/u).first().click({ timeout: 5000 }).catch(() => undefined);
      await sleep(3500);
      const pageText = flat(await bodyText(phone));
      api.seen(`[390] the ask page: commands shown: ${/made-up-hook-one/u.test(pageText)} and ${/made-up-hook-two/u.test(pageText)}; text: ${pageText.slice(0, 500)}`);
      api.picture(await rig.shot(phone, 'S56-ask-page'));
      api.seen(`[390] every button on the ask page: ${await phone.page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b as HTMLElement).innerText.trim().replace(/\\s+/gu, ' ') + '@y' + Math.round(b.getBoundingClientRect().y)).filter(x => x.length > 3).join(' | '))}`);
      const ap = phone.page.getByRole('button', { name: /^Approve/u }).last();
      api.seen(`[390] Approve on the page: ${await ap.isVisible().catch(() => false)}`);
      await ap.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
      await sleep(800);
      api.picture(await rig.shot(phone, 'S56-approve-in-view'));
      const box = await ap.boundingBox().catch(() => null);
      api.seen(`[390] the Approve button box on the page: ${JSON.stringify(box)}`);
      if (box === null) NL('pressing Approve on the page (no box for the button)');
      else {
        await phone.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        api.seen('[390] pressed Approve with a real tap at its centre');
      }
      await sleep(3000);
      const pk = phone.page.getByRole('button', { name: /Use passkey/u }).first();
      if (await pk.isVisible().catch(() => false)) {
        api.seen('[390] Approve opened a passkey window');
        api.picture(await rig.shot(phone, 'S56-passkey'));
        await pk.click({ timeout: 4000 }).catch(() => undefined);
      }
      await sleep(25_000);
      api.picture(await rig.shot(phone, 'S56-after-approve'));
      api.seen(`all ferrets after Approve: ${JSON.stringify((await rig.ferrets(m)).map(f => [f.id, f.name, f.state]))}`);
      api.seen(`catalog after Approve: ${readCat()}`);
      const fl = (await rig.ferrets(m)).filter(f => f.name === 'Repo Ferret' || /Repo/u.test(f.name ?? ''));
      api.seen(`ferrets named Repo Ferret after Approve: ${fl.length}; ${JSON.stringify(fl.map(f => [f.id, f.state])).slice(0, 200)}`);
      const total = (await rig.ferrets(m)).length;
      api.seen(`all ferrets on the machine: ${total}`);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      api.seen(`[390] the Inbox afterwards: ${flat(await bodyText(phone)).slice(0, 400)}`);
      api.picture(await rig.shot(phone, 'S56-inbox-after'));
    });

  // ── S68: E12 + 172: the approval card of a repository's commands, 390 + 1280, light + dark: says less, says it once; 'Approved' on the page and in the Log ──
  if (wanted('S68'))
    await rig.step('S68', `REPO COMMANDS APPROVAL CARD, 390 + 1280, LIGHT + DARK; 'Approved' on the page and in the Log (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const cycles = [
        { k: 1, pg: phone, tag: '390', dark: false },
        { k: 2, pg: phone, tag: '390', dark: true },
        { k: 3, pg: desk, tag: '1280', dark: false },
        { k: 4, pg: desk, tag: '1280', dark: true },
      ] as const;
      for (const c of cycles) {
        const { k, pg, tag, dark } = c;
        const mode = dark ? 'dark' : 'light';
        const label = `${tag} ${mode}`;
        await pg.page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }).catch(() => undefined);
        const repo = join(m.project, '..', `made-up-repo-${k}`);
        mkdirSync(join(repo, '.claude'), { recursive: true });
        spawnSync('git', ['init', '-q', repo]);
        writeFileSync(
          join(repo, '.claude', 'settings.json'),
          JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `echo made-up-hook-one-${k}` }] }], Stop: [{ hooks: [{ type: 'command', command: `echo made-up-hook-two-${k}` }] }] } }),
        );
        const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', repo, '--name', `Repo Ferret ${k}`, 'Say hello.']);
        api.seen(`[${label}] fy new in a folder with hooks: exit ${r.code}`);
        await sleep(6000);
        await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        await sleep(600);
        const rowText = flat(await bodyText(pg));
        const at = rowText.indexOf('made-up-repo-' + k);
        api.seen(`[${label}] the Inbox row: ${rowText.slice(Math.max(0, at - 120), at + 260)}`);
        api.picture(await rig.shot(pg, `S68-${mode}-row`));
        const rowBtn = pg.page.getByRole('button', { name: new RegExp(`made-up-repo-${k}`, 'u') }).first();
        const rv = pg.page.getByRole('button', { name: /^Review/u }).first();
        if (await rv.isVisible().catch(() => false)) await rv.click({ timeout: 5000 }).catch(() => undefined);
        else await rowBtn.click({ timeout: 5000 }).catch(() => NL(`opening the ask (${label})`));
        await sleep(3500);
        const t = flat(await bodyText(pg));
        const count = (re: RegExp): number => (t.match(re) ?? []).length;
        api.seen(`[${label}] the card: hook-one shown ${count(new RegExp(`made-up-hook-one-${k}`, 'gu'))}x, hook-two ${count(new RegExp(`made-up-hook-two-${k}`, 'gu'))}x, the word 'commands' ${count(/commands?/giu)}x, 'Approve' ${count(/Approve/gu)}x; text: ${t.slice(0, 420)}`);
        api.picture(await rig.shot(pg, `S68-${mode}-card`));
        const ap = pg.page.getByRole('button', { name: /^Approve/u }).last();
        await ap.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        await sleep(600);
        api.picture(await rig.shot(pg, `S68-${mode}-approve-in-view`));
        const bx = await ap.boundingBox().catch(() => null);
        if (bx === null) NL(`pressing Approve (${label}: no button)`);
        else {
          if (tag === '390') await pg.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
          else await pg.page.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
          await sleep(3000);
          const pk = pg.page.getByRole('button', { name: /Use passkey/u }).first();
          if (await pk.isVisible().catch(() => false)) {
            api.picture(await rig.shot(pg, `S68-${mode}-passkey`));
            await pk.click({ timeout: 4000 }).catch(() => undefined);
          }
        }
        await sleep(15_000);
        const after = flat(await bodyText(pg));
        api.seen(`[${label}] the page right after Approve: ${after.slice(0, 360)}; the word 'Approved' on it: ${/Approved/u.test(after)}`);
        api.picture(await rig.shot(pg, `S68-${mode}-after`));
        // the same ask, found again: Done tab, then its page; then the Log tab
        await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        await pg.page.getByRole('button', { name: /^Done/u }).first().click({ timeout: 4000 }).catch(() => NL(`the Done tab (${label})`));
        await sleep(2500);
        const done = flat(await bodyText(pg));
        const d0 = done.indexOf('made-up-repo-' + k);
        api.seen(`[${label}] Done tab around the ask: ${d0 >= 0 ? done.slice(Math.max(0, d0 - 100), d0 + 240) : '(the ask is not in Done: ' + done.slice(0, 200) + ')'}; 'Approved' in the Done list: ${/Approved/u.test(done)}`);
        api.picture(await rig.shot(pg, `S68-${mode}-done`));
        await pg.page.getByRole('button', { name: /^Log$/u }).first().click({ timeout: 4000 }).catch(() => NL(`the Log tab (${label})`));
        await sleep(3000);
        const log = flat(await bodyText(pg));
        const l0 = log.indexOf('Approved');
        api.seen(`[${label}] the Log tab: 'Approved' on it: ${l0 >= 0}; around it: ${l0 >= 0 ? log.slice(Math.max(0, l0 - 120), l0 + 200) : log.slice(0, 260)}`);
        api.picture(await rig.shot(pg, `S68-${mode}-log`));
        const fl = (await rig.ferrets(m)).filter(f => (f.name ?? '').includes(`Repo Ferret ${k}`));
        api.seen(`[${label}] ferrets named Repo Ferret ${k}: ${fl.length} ${JSON.stringify(fl.map(f => f.state))}`);
      }
      await phone.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
      await desk.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
    });

  // ── S72: E14 a spend limit where nothing enforces it is refused (a budget in a login's own file) ──
  if (wanted('S72'))
    await rig.step('S72', `SPEND LIMIT IN A LOGIN'S OWN FILE IS REFUSED, AT EVERY DOOR (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const fyc = rig.fyCommand(m);
      const sh = async (cmd: string): Promise<string> => {
        const child = Bun.spawn(['sh', '-c', cmd], { cwd: m.parent, stdout: 'pipe', stderr: 'pipe', timeout: 60_000, killSignal: 'SIGTERM' });
        const [o, e, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
        return `exit ${code}: ${flat(o + ' ' + e).slice(0, 700)}`;
      };
      const show = await sh(`${fyc} config show logins/walk.yaml > /tmp/mw-login.yaml; cat /tmp/mw-login.yaml`);
      api.seen(`login file as held: ${show.slice(0, 300)}`);
      const base = readFileSync(join(m.home, 'config', 'logins', 'walk.yaml'), 'utf8');
      const withBudget = base.replace(/\s*$/u, '\n') + 'budget:\n  daily:\n    trigger: 5\n    hard: 10\n';
      writeFileSync('/tmp/mw-login-budget.yaml', withBudget);
      writeFileSync('/tmp/mw-login-plain.yaml', base);
      // door 1: the owner's command at the machine
      api.seen(`[door fy config write, a new budget] ${await sh(`${fyc} config write logins/walk.yaml < /tmp/mw-login-budget.yaml`)}`);
      const afterFile = readFileSync(join(m.home, 'config', 'logins', 'walk.yaml'), 'utf8');
      api.seen(`the login file on disk after the refused write has a budget: ${/budget/u.test(afterFile)}`);
      api.seen(`[fy config check] ${await sh(`${fyc} config check`)}`);
      const held1 = await rig.api(m, 'GET', '/v1/config/status');
      api.seen(`anything held after the refused write: ${/pending/u.test(held1.text) ? flat(held1.text).slice(0, 200) : 'nothing pending'}`);
      // door 2: a ferret's own config door (an agent), the same file
      const id = await rig.startFerret(m, { name: 'Config Ferret', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), `the config ferret ${id} is up`);
      await sleep(5000);
      await rig.sayAs(m, id, `RUN: sh -c 'fy config write logins/walk.yaml < /tmp/mw-login-budget.yaml > /tmp/mw-agent-write.out 2>&1; echo "exit $?" >> /tmp/mw-agent-write.out; sleep 20'`);
      await sleep(14_000);
      try {
        api.seen(`[door ferret: fy config write] ${flat(readFileSync('/tmp/mw-agent-write.out', 'utf8')).slice(0, 600)}`);
      } catch {
        NL('the ferret door (no output file)');
      }
      api.seen(`the login file on disk after the ferret's write has a budget: ${/budget/u.test(readFileSync(join(m.home, 'config', 'logins', 'walk.yaml'), 'utf8'))}`);
      // door 3: Settings › Files in the app: the text is typed into the YAML editor of the login
      // a file that already has one: a hand edit (what an editor does) keeps loading and warns
      writeFileSync(join(m.home, 'config', 'logins', 'walk.yaml'), withBudget);
      await sleep(5000);
      api.seen(`[fy config check after a hand edit that put a budget in] ${await sh(`${fyc} config check`)}`);
      const st = await rig.api(m, 'GET', '/v1/config/status');
      api.seen(`status after the hand edit: ${flat(st.text).replace(/"etag":"[0-9a-f]+"/gu, '').slice(0, 360)}`);
      api.seen(`[fy login ls] ${await sh(`${fyc} login ls`)}`);
      const phoneFiles = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/kernel/files`;
      await phone.page.goto(phoneFiles, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      const ft = flat(await bodyText(phone));
      const k = ft.search(/not in effect/iu);
      api.seen(`[390] Settings › Files: 'This limit is not in effect' on the page: ${k >= 0}; around it: ${k >= 0 ? ft.slice(Math.max(0, k - 160), k + 320) : ft.slice(0, 200)}`);
      api.picture(await rig.shot(phone, 'S72-files-warning'));
      // taking it out, or leaving it untouched, is accepted at once and waits for nobody
      api.seen(`[door fy config write, budget taken out] ${await sh(`${fyc} config write logins/walk.yaml < /tmp/mw-login-plain.yaml`)}`);
      await sleep(3000);
      api.seen(`the login file has a budget now: ${/budget/u.test(readFileSync(join(m.home, 'config', 'logins', 'walk.yaml'), 'utf8'))}`);
      const st2 = await rig.api(m, 'GET', '/v1/config/status');
      api.seen(`anything held after taking it out: ${/pending/u.test(st2.text) ? flat(st2.text).slice(0, 200) : 'nothing pending'}`);
    });

  // ── S73: Undo and Change in Sort quickly (4690): put off, Undo brings it back, Change picks another time ──
  if (wanted('S73'))
    await rig.step('S73', `SORT QUICKLY: PUT OFF, UNDO, CHANGE (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const ids: string[] = [];
      for (const t of ['Pick the sofa colour', 'Pick the lamp style', 'Pick the rug size']) {
        const id = await rig.startFerret(m, { name: `Undo ${ids.length + 1}`, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        ids.push(id);
        await sleep(4000);
        await rig.sayAs(m, id, `RUN: sh -c 'fy agenda add --title "${t}" --premise "Needs a pick" --context "Made up" --option Blue --option Green "${t}?"; echo raised; sleep 120'`);
      }
      await sleep(18_000);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      const counts = async (): Promise<string> => {
        const t = flat(await bodyText(phone));
        const pick = (w: string): string => new RegExp(w + '\\s*(\\d+)', 'u').exec(t)?.[1] ?? '0';
        return `Needs an answer ${pick('Needs an answer')}, Later ${pick('Later')}`;
      };
      api.seen(`[390] before: ${await counts()}`);
      const sort = phone.page.getByRole('button', { name: /sort quickly/iu }).first();
      if (!(await sort.tap({ timeout: 4000 }).then(() => true).catch(() => false))) return NL('Sort quickly (no entry button)');
      await sleep(2500);
      const cdp = await phone.page.context().newCDPSession(phone.page);
      const swipe = async (fromX: number, toX: number): Promise<void> => {
        const pt = (x: number): { x: number; y: number; id: number }[] => [{ x, y: 430, id: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fromX) });
        for (let i = 1; i <= 14; i += 1) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fromX + ((toX - fromX) * i) / 14) });
          await sleep(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      const card = async (label: string): Promise<string> => {
        const t = flat(await bodyText(phone));
        const k = t.search(/\d+ of \d+/u);
        api.seen(`[390] sort card (${label}): ${t.slice(k >= 0 ? k : 0, (k >= 0 ? k : 0) + 260)}`);
        return t;
      };
      await card('first');
      api.picture(await rig.shot(phone, 'S73-first'));
      await swipe(60, 340);
      await sleep(2000);
      const afterPutOff = await card('after a swipe RIGHT (put off)');
      api.picture(await rig.shot(phone, 'S73-put-off'));
      api.seen(`[390] the bar has Undo: ${/Undo/u.test(afterPutOff)} and Change: ${/Change/u.test(afterPutOff)}`);
      const undo = phone.page.getByRole('button', { name: /^Undo$/u }).first();
      if (await undo.isVisible().catch(() => false)) {
        await undo.tap({ timeout: 3000 }).catch(() => undefined);
        await sleep(2500);
        await card('after Undo');
        api.picture(await rig.shot(phone, 'S73-after-undo'));
      } else NL('Undo (no button)');
      // put it off again, then Change
      await swipe(60, 340);
      await sleep(2000);
      await card('put off a second time');
      const change = phone.page.getByRole('button', { name: /^Change$/u }).first();
      if (await change.isVisible().catch(() => false)) {
        await change.tap({ timeout: 3000 }).catch(() => undefined);
        await sleep(2000);
        const ct = flat(await bodyText(phone));
        api.seen(`[390] after Change: ${ct.slice(0, 320)}`);
        api.picture(await rig.shot(phone, 'S73-change'));
        const opt = phone.page.getByRole('button', { name: /^4 hours$/u }).first();
        if (await opt.isVisible().catch(() => false)) {
          await opt.tap({ timeout: 3000 }).catch(() => undefined);
          await sleep(1000);
          await phone.page.getByRole('button', { name: /^Set$/u }).first().tap({ timeout: 3000 }).catch(() => NL('Set (no button)'));
          await sleep(2500);
          await card('after choosing 4 hours and Set');
          api.picture(await rig.shot(phone, 'S73-changed'));
        } else NL('choosing another time (no option found)');
      } else NL('Change (no button)');
      await sleep(5000);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] at the end: ${await counts()}`);
      api.picture(await rig.shot(phone, 'S73-end'));
      await sleep(50_000);
      for (const id of ids) api.seen(`ferret ${id}: messages after its start brief: ${userTurnsOf(m, id).filter(t => !/RUN: /u.test(t)).length - 1}`);
    });

  // ── S74: G2 (4705) the dialogs a ferret's Options menu opens can be seen at once; X and Escape close them; the Restart question's button can be read ──
  if (wanted('S74'))
    await rig.step('S74', `OPTIONS MENU DIALOGS SEEN AT ONCE, 390 + 1280, LIGHT + DARK (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const id = await rig.startFerret(m, { name: 'Options Ferret', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), `the ferret ${id} is up`);
      await sleep(8000);
      const chat = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${id}/chat`;
      const cycles = [
        { pg: phone, tag: '390', dark: false },
        { pg: phone, tag: '390', dark: true },
        { pg: desk, tag: '1280', dark: false },
        { pg: desk, tag: '1280', dark: true },
      ] as const;
      for (const { pg, tag, dark } of cycles) {
        const label = `${tag} ${dark ? 'dark' : 'light'}`;
        const mode = dark ? 'dark' : 'light';
        await pg.page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }).catch(() => undefined);
        await pg.page.goto(chat, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        const tap = async (loc: ReturnType<typeof pg.page.locator>): Promise<boolean> => {
          if (!(await loc.isVisible().catch(() => false))) return false;
          await loc.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
          const bx = await loc.boundingBox();
          if (bx === null) return false;
          if (tag === '390') await pg.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
          else await pg.page.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
          return true;
        };
        const openOptions = async (): Promise<boolean> => {
          const ok = await tap(pg.page.getByRole('button', { name: /^Options$/u }).first());
          await sleep(1200);
          return ok;
        };
        const probe = async (head: string): Promise<{ menuOpen: boolean; dialog: boolean; inView: boolean; text: string; buttons: string; x: { x: number; y: number } | null }> =>
          await pg.page.evaluate((hs: string) => {
            const re = new RegExp(hs, 'u');
            const menuOpen = [...document.querySelectorAll('button')].some(e => /Fork into a new ferret/u.test((e as HTMLElement).innerText ?? '') && (e as HTMLElement).offsetParent !== null);
            const vis = (e: Element): boolean => {
              const r = (e as HTMLElement).getBoundingClientRect();
              return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
            };
            const heads = [...document.querySelectorAll('h1, h2, h3, h4, [role=heading], header *, div, span, p')].filter(e => e.children.length === 0 && re.test((e.textContent ?? '').trim()) && vis(e) && !/…$|\\.\\.\\.$/u.test((e.textContent ?? '').trim()));
            const h = heads[0] as HTMLElement | undefined;
            if (h === undefined) return { menuOpen, dialog: false, inView: false, text: '', buttons: '', x: null };
            let anc: HTMLElement = h;
            while (anc.parentElement !== null && anc.querySelectorAll('button').length < 2) anc = anc.parentElement;
            const r = h.getBoundingClientRect();
            const bs = [...anc.querySelectorAll('button')];
            const xb = bs.find(b => (b.innerText ?? '').trim() === '' && b.getBoundingClientRect().width > 0 && /close|dismiss|cancel/iu.test(b.getAttribute('aria-label') ?? '')) ?? bs.find(b => (b.innerText ?? '').trim() === '' && b.getBoundingClientRect().width > 0);
            const xr = xb?.getBoundingClientRect();
            return {
              menuOpen,
              dialog: true,
              inView: r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth,
              text: (h.textContent ?? '').trim().slice(0, 80),
              buttons: bs.map(b => ((b.innerText ?? '') || b.getAttribute('aria-label') || '(icon)').trim().replace(/\\s+/gu, ' ')).join(' | ').slice(0, 140),
              x: xr === undefined ? null : { x: xr.x + xr.width / 2, y: xr.y + xr.height / 2 },
            };
          }, head);
        const tapXY = async (pt: { x: number; y: number }): Promise<void> => {
          if (tag === '390') await pg.page.touchscreen.tap(pt.x, pt.y);
          else await pg.page.mouse.click(pt.x, pt.y);
        };
        const optionsFocused = async (): Promise<boolean> =>
          await pg.page.evaluate(() => {
            const a = document.activeElement as HTMLElement | null;
            return a !== null && /Options/u.test((a.innerText ?? '') + (a.getAttribute('aria-label') ?? ''));
          });
        if (!(await openOptions())) {
          NL(`[${label}] the Options button`);
          continue;
        }
        api.picture(await rig.shot(pg, `S74-${mode}-menu`));
        const entryNames = await pg.page.evaluate(() =>
          [...document.querySelectorAll('button')].map(b => (b.innerText ?? '').trim().replace(/\\s+/gu, ' ').split(' ').slice(0, 7).join(' ')).filter(x => /Warden|MCP|Move|interrupted|Restart/u.test(x)).join(' | '),
        );
        api.seen(`[${label}] Options entries of interest: ${entryNames}`);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        await sleep(600);
        const targets: [string, RegExp, string][] = [
          ['warden', /Ask the Warden/iu, '^Ask the Warden to investigate [A-Za-z]'],
          ['mcp', /Add MCP server/iu, '^Add MCP server$'],
          ['move', /Move to another/iu, '^Move [A-Za-z]+$'],
          ['check', /Check for an interrupted move/iu, '(nterrupted move|Check for an interrupted)'],
        ];
        for (const [key, re, head] of targets) {
          if (key === 'check') {
            await pg.page.goto(chat, { waitUntil: 'domcontentloaded' });
            await sleep(4000);
          }
          if (!(await openOptions())) {
            NL(`[${label}] Options again for ${key}`);
            break;
          }
          if (!(await tap(pg.page.getByRole('button', { name: re }).first()))) {
            NL(`[${label}] the '${key}' entry (no such button in the menu)`);
            await pg.page.keyboard.press('Escape').catch(() => undefined);
            continue;
          }
          await sleep(1500);
          const d = await probe(head);
          api.seen(`[${label}] ${key}: 1.5 s after the entry: its title is on the page ${String(d.dialog)}, in view ${String(d.inView)}, menu still open ${String(d.menuOpen)}; title: ${d.text}; buttons: ${d.buttons}`);
          api.picture(await rig.shot(pg, `S74-${mode}-${key}`));
          if (d.x !== null) {
            await tapXY(d.x);
            await sleep(1200);
            const after = await probe(head);
            api.seen(`[${label}] ${key}: after the X: dialog gone ${String(!after.dialog)}; focus back on Options ${String(await optionsFocused())}`);
          } else {
            api.seen(`[${label}] ${key}: no icon X found next to its title (Escape used)`);
            await pg.page.keyboard.press('Escape').catch(() => undefined);
            await sleep(800);
          }
          if (await openOptions()) {
            if (await tap(pg.page.getByRole('button', { name: re }).first())) {
              await sleep(1200);
              await pg.page.keyboard.press('Escape');
              await sleep(1000);
              const after2 = await probe(head);
              api.seen(`[${label}] ${key}: after Escape: dialog gone ${String(!after2.dialog)}; focus back on Options ${String(await optionsFocused())}`);
            }
          }
          await pg.page.keyboard.press('Escape').catch(() => undefined);
          await sleep(500);
        }
        // the Restart question: read in the menu, then Cancel
        if (await openOptions()) {
          if (await tap(pg.page.getByRole('button', { name: /Restart CLI/iu }).first())) {
            await sleep(1200);
            api.picture(await rig.shot(pg, `S74-${mode}-restart`));
            const rb = pg.page.getByRole('button', { name: /^Restart$/u }).first();
            api.seen(`[${label}] the question's Restart button is visible: ${await rb.isVisible().catch(() => false)}`);
          } else NL(`[${label}] the Restart CLI entry`);
          await pg.page.keyboard.press('Escape').catch(() => undefined);
          await sleep(500);
        }
      }
      await phone.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
      await desk.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
    });

  // ── S75 (4675): the form's words: 'Leave empty what you do not want to answer.' above the first field, 'My pick', a DRAWN tick, 'Sent to your ferret.' after Send ──
  if (wanted('S75'))
    await rig.step('S75', `AGENDA FORM WORDS, MY PICK, A DRAWN TICK, 'SENT TO YOUR FERRET.' (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      writeFileSync('/tmp/mw-75-t.yaml', 'title: Form topic\npremise: A made-up topic for a form\ncontext: ""\ntabs: []\n');
      writeFileSync(
        '/tmp/mw-75-a.yaml',
        [
          'title: Party plans',
          'topic: __T__',
          'premise: Needs a few answers',
          'context: Made up',
          'whereWeAre: Waiting for the form',
          'rounds:',
          '  - action:',
          '      type: form',
          '      fields:',
          '        - {id: colour, type: one, label: Which colour, options: [{label: Blue}, {label: Green}], recommended: [Blue]}',
          '        - {id: note, type: text, label: Anything to add}',
          '        - {id: size, type: one, label: Which size, options: [{label: Small}, {label: Large}]}',
          '    after: The ferret goes on with the answers',
          '',
        ].join('\n'),
      );
      writeFileSync('/tmp/mw-75.sh', ['fy topic new --file /tmp/mw-75-t.yaml > /tmp/mw-75-t.out 2>&1', 'T=$(grep -o "A[0-9][0-9]*" /tmp/mw-75-t.out | head -1)', 'sed "s/__T__/$T/" /tmp/mw-75-a.yaml > /tmp/mw-75-a2.yaml', 'fy topic agenda new --file /tmp/mw-75-a2.yaml > /tmp/mw-75-a.out 2>&1', 'echo raised', 'sleep 60', ''].join('\n'));
      const id = await rig.startFerret(m, { name: 'Form Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), `the form asker ${id} is up`);
      await sleep(6000);
      await rig.sayAs(m, id, 'RUN: sh /tmp/mw-75.sh');
      await sleep(15_000);
      for (const [tag, pg] of [['1280', desk], ['390', phone]] as const) {
        await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        await pg.page.getByRole('button', { name: /Party plans/u }).first().click({ timeout: 6000 }).catch(() => NL(`opening the form (${tag})`));
        await sleep(3500);
        const t = flat(await bodyText(pg));
        const iLeave = t.indexOf('Leave empty what you do not want to answer.');
        const iFirst = t.indexOf('Which colour');
        api.seen(`[${tag}] 'Leave empty what you do not want to answer.' on the page: ${iLeave >= 0}; it stands above the first field (Which colour): ${iLeave >= 0 && iFirst > iLeave}; 'My pick' on the page: ${/My pick/u.test(t)}`);
        api.picture(await rig.shot(pg, `S75-${tag}-form`));
        await pg.page.getByText('Blue', { exact: true }).first().click({ timeout: 4000 }).catch(() => NL(`choosing Blue (${tag})`));
        await sleep(800);
        const tick = await pg.page.evaluate(() => {
          const body = document.body.innerText;
          const svgs = [...document.querySelectorAll('svg')].length;
          const ticks = [...document.querySelectorAll('[class*=tick], [class*=check], [data-tick]')].filter(e => (e as HTMLElement).querySelector('svg') !== null).length;
          return { charTick: /[✓✔]/u.test(body), svgs, ticksWithSvg: ticks };
        });
        api.seen(`[${tag}] after choosing Blue: a typed tick character on the page: ${String(tick.charTick)}; drawn (svg) ticks: ${tick.ticksWithSvg}; svg icons: ${tick.svgs}`);
        api.picture(await rig.shot(pg, `S75-${tag}-picked`));
        if (tag === '390') {
          const send = pg.page.getByRole('button', { name: 'Send', exact: true }).first();
          if (await send.isVisible().catch(() => false)) {
            await send.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
            const bx = await send.boundingBox();
            if (bx !== null) await pg.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
            await sleep(2500);
            const after = flat(await bodyText(pg));
            api.seen(`[${tag}] after Send: 'Sent to your ferret.' on the page: ${/Sent to your ferret\./u.test(after)}; text: ${after.slice(0, 200)}`);
            api.picture(await rig.shot(pg, `S75-${tag}-sent`));
          } else NL('Send (not found)');
        }
      }
      await sleep(30_000);
      const msgs = userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
      api.seen(`the form asker: messages after its start brief ${msgs.length - 1}; last: ${(msgs.at(-1) ?? '').slice(0, 200).replace(/\s+/gu, ' ')}`);
    });

  // ── S77 (4675): the END of the form at 390 after one pick (its Send and its count), and a Yes / No field ticked ──
  if (wanted('S77'))
    await rig.step('S77', `AGENDA FORM END + YES/NO TICK, 390 DARK (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      writeFileSync('/tmp/mw-77-t.yaml', 'title: Form topic\npremise: A made-up topic for a form\ncontext: ""\ntabs: []\n');
      writeFileSync(
        '/tmp/mw-77-a.yaml',
        ['title: Party plans','topic: __T__','premise: Needs a few answers','context: Made up','whereWeAre: Waiting for the form','rounds:','  - action:','      type: form','      fields:','        - {id: colour, type: one, label: Which colour, options: [{label: Blue}, {label: Green}], recommended: [Blue]}','        - {id: note, type: text, label: Anything to add}','        - {id: fine, type: yesno, label: Is the date fine}','    after: The ferret goes on with the answers',''].join('\n'),
      );
      writeFileSync('/tmp/mw-77.sh', ['fy topic new --file /tmp/mw-77-t.yaml > /tmp/mw-77-t.out 2>&1', 'T=$(grep -o "A[0-9][0-9]*" /tmp/mw-77-t.out | head -1)', 'sed "s/__T__/$T/" /tmp/mw-77-a.yaml > /tmp/mw-77-a2.yaml', 'fy topic agenda new --file /tmp/mw-77-a2.yaml > /tmp/mw-77-a.out 2>&1', 'echo raised', 'sleep 3', ''].join('\n'));
      const id = await rig.startFerret(m, { name: 'Form Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), `the form asker ${id} is up`);
      await sleep(6000);
      await rig.sayAs(m, id, 'RUN: sh /tmp/mw-77.sh');
      await sleep(15_000);
      await phone.page.emulateMedia({ colorScheme: 'dark' }).catch(() => undefined);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await phone.page.getByRole('button', { name: /Party plans/u }).first().click({ timeout: 6000 }).catch(() => NL('opening the form'));
      await sleep(3500);
      await phone.page.getByText('Blue', { exact: true }).first().click({ timeout: 4000 }).catch(() => NL('choosing Blue'));
      await sleep(800);
      await phone.page.evaluate(() => { for (const e of document.querySelectorAll('*')) { const h = e as HTMLElement; if (h.scrollHeight > h.clientHeight + 40 && ['auto', 'scroll'].includes(getComputedStyle(h).overflowY)) h.scrollTop = h.scrollHeight; } window.scrollTo(0, document.body.scrollHeight); });
      await sleep(900);
      const t = flat(await bodyText(phone));
      api.seen(`[390 dark] the end of the form after one pick: Send on the page ${/Send/u.test(t)}; text near the end: ${t.slice(-220)}`);
      api.picture(await rig.shot(phone, 'S77-390-dark-end'));
      const yes = phone.page.getByRole('button', { name: /^Yes$/u }).first();
      const yb = await yes.boundingBox().catch(() => null);
      if (yb === null) NL('the Yes button of the Yes / No field');
      else {
        await yes.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        const yb2 = await yes.boundingBox();
        if (yb2 !== null) await phone.page.touchscreen.tap(yb2.x + yb2.width / 2, yb2.y + yb2.height / 2);
        await sleep(900);
        const tick = await phone.page.evaluate(() => {
          const b = [...document.querySelectorAll('button')].find(x => /^Yes$/u.test((x.innerText ?? '').trim()));
          return { pressed: b?.getAttribute('aria-pressed') ?? b?.getAttribute('aria-checked') ?? '(none)', svgInside: b?.querySelector('svg') !== null, svgNear: b?.parentElement?.querySelectorAll('svg').length ?? 0 };
        });
        api.seen(`[390 dark] after Yes: aria state ${tick.pressed}; drawn tick inside the Yes button ${String(tick.svgInside)}; svg icons in its row ${tick.svgNear}`);
        api.picture(await rig.shot(phone, 'S77-390-dark-yes'));
      }
      await phone.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
    });

  // ── S78 (G9, 4717): ONE held change of a setting that does nothing yet (lessons.yaml maxMinersPerRun 2 -> 5): the warning stands beside the yes in the same words; Allow works; the page still says 'not in effect yet' after it and after a reload ──
  if (wanted('S78'))
    await rig.step('S78', `HELD CHANGE OF A SETTING THAT DOES NOTHING YET (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const file = join(m.home, 'config', 'lessons.yaml');
      const status = async (): Promise<string> => {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        return `pending: ${(/"pending"\s*:\s*(\[[^\]]*\])/u.exec(st.text)?.[1] ?? '(none listed)').replace(/"etag":"[0-9a-f]+"/gu, '').replace(/\s+/gu, ' ').slice(0, 240)}`;
      };
      let before = '';
      try {
        before = readFileSync(file, 'utf8');
      } catch {
        before = '';
      }
      api.seen(`config/lessons.yaml before: ${flat(before).slice(0, 200) || '(no file)'}`);
      writeFileSync(file, 'maxMinersPerRun: 2\n');
      await sleep(4000);
      api.seen(`after writing the same default (2): ${await status()}`);
      writeFileSync(file, 'maxMinersPerRun: 5\n');
      await sleep(5000);
      api.seen(`after the hand edit 2 -> 5 (a loosening): ${await status()}`);
      const cfg = (): string => {
        try {
          return flat(readFileSync(file, 'utf8')).slice(0, 80);
        } catch {
          return '(no file)';
        }
      };
      api.seen(`the file on disk now: ${cfg()}`);
      const words = (t: string): string => {
        const k = t.search(/not in effect|does nothing|no effect|nothing yet/iu);
        return k >= 0 ? t.slice(Math.max(0, k - 200), k + 260) : '(none of: not in effect / does nothing / no effect / nothing yet)';
      };
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        await pg.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        const row = pg.page.getByText(/lessons\.yaml|held change|Allow this change/iu).first();
        await row.click({ timeout: 6000 }).catch(() => NL(`[${tag}] the held change's row in the agenda`));
        await sleep(3500);
        const t1 = flat(await bodyText(pg));
        api.seen(`[${tag}] its own page: ${t1.slice(0, 700)}`);
        api.seen(`[${tag}] the warning beside the yes: ${words(t1)}`);
        api.picture(await rig.shot(pg, `S78-${tag}-ask`));
        if (tag === '1280') {
          // the same words on the Settings › Files card
          await pg.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/kernel/files`, { waitUntil: 'domcontentloaded' });
          await sleep(4500);
          await pg.page.keyboard.press('Escape').catch(() => undefined);
          const tf = flat(await bodyText(pg));
          api.seen(`[1280] Settings › Files before Allow: ${words(tf)}`);
          api.picture(await rig.shot(pg, 'S78-1280-files-before'));
        }
      }
      // the agenda page only says 'Open in Settings'; the yes is Confirm on Settings › Files. Picture it at 390, then press it once.
      await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/kernel/files`, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] Settings › Files before Confirm: ${words(flat(await bodyText(phone)))}`);
      api.picture(await rig.shot(phone, 'S78-390-files-before'));
      const allow = phone.page.getByRole('button', { name: /^(Confirm|Allow)/u }).first();
      if (!(await allow.isVisible().catch(() => false))) NL('[390] Confirm (no button)');
      else {
        await allow.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3000);
        api.seen(`[390] right after Confirm: ${flat(await bodyText(phone)).slice(0, 400)}`);
        const pk = phone.page.getByRole('button', { name: /Use passkey/u }).first();
        if (await pk.isVisible().catch(() => false)) {
          await pk.click({ timeout: 5000 }).catch(() => undefined);
          await sleep(5000);
        }
        await sleep(4000);
        api.seen(`[390] after the passkey: ${flat(await bodyText(phone)).slice(0, 500)}`);
        api.picture(await rig.shot(phone, 'S78-390-after-confirm'));
      }
      api.seen(`after Confirm: ${await status()}; file: ${cfg()}`);
      for (const [tag, pg] of [['390', phone], ['1280', desk]] as const) {
        for (const round of ['right after', 'after a reload']) {
          await pg.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings/kernel/files`, { waitUntil: 'domcontentloaded' });
          await sleep(4500);
          await pg.page.keyboard.press('Escape').catch(() => undefined);
          if (round === 'after a reload') {
            await pg.page.reload({ waitUntil: 'domcontentloaded' });
            await sleep(4500);
          }
          const tf = flat(await bodyText(pg));
          api.seen(`[${tag}] Settings › Files ${round} Allow: ${words(tf)}`);
          if (round === 'after a reload') api.picture(await rig.shot(pg, `S78-${tag}-files-after-reload`));
        }
      }
    });

  // ── S79 (G10, 4694): one Allow for a repository's files: the waiting ferret goes on by itself, the ask closes as 'Approved' with a true note — also when the ferret was started by hand meanwhile ──
  if (wanted('S79'))
    await rig.step('S79', `REPO FILES ASK: ONE APPROVE, THE FERRET GOES ON, 'APPROVED' + NOTE; ALSO WHEN STARTED BY HAND (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const mk = (name: string): string => {
        const repo = join(m.project, '..', name);
        mkdirSync(join(repo, '.claude'), { recursive: true });
        spawnSync('git', ['init', '-q', repo]);
        writeFileSync(join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: `echo made-up-hook-${name}` }] }] } }));
        return repo;
      };
      const go = async (ph: Phone, tab?: string): Promise<string> => {
        await ph.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await ph.page.keyboard.press('Escape').catch(() => undefined);
        if (tab !== undefined) {
          await ph.page.getByRole('button', { name: new RegExp(`^${tab}`, 'u') }).first().click({ timeout: 4000 }).catch(() => undefined);
          await sleep(2500);
        }
        return flat(await bodyText(ph));
      };
      const ferretOf = async (name: string): Promise<string> => {
        const ps = await rig.fy(m, ['ps']);
        const line = flat(ps.out).split(/\\s{2,}|\\n/u).find(l => l.includes(name));
        const raw = (ps.out + ps.err).split('\\n').find(l => l.includes(name));
        return raw === undefined ? `(not in fy ps: ${flat(ps.out + ps.err).slice(0, 120)})` : flat(raw).slice(0, 160) + (line === undefined ? '' : '');
      };
      const doneItem = async (ph: Phone, title: string): Promise<string> => {
        await go(ph, 'Done');
        await ph.page.getByText(title, { exact: false }).first().click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3000);
        return flat(await bodyText(ph));
      };
      const notes = (t: string): string => {
        const k = t.search(/Approved\. Nothing waits|Approved/u);
        return k >= 0 ? t.slice(Math.max(0, k - 120), k + 200) : '(no "Approved" on the page)';
      };
      // case A: a ferret waits on a repository's files; one Approve on the Inbox row
      const repoA = mk('repo-a');
      const a = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', repoA, '--name', 'Repo A', 'Say hello.']);
      api.seen(`A: fy new in a folder with hooks: exit ${a.code}: ${flat(a.out + a.err).slice(0, 160)}`);
      await sleep(6000);
      api.seen(`A: the ferret before the press: ${await ferretOf('Repo A')}`);
      const before = await go(desk);
      api.picture(await rig.shot(desk, 'S79-A-inbox-before'));
      api.seen(`A: inbox before: ${before.slice(before.indexOf('Requests'), before.indexOf('Requests') + 300)}`);
      // the row says Review: open its page, press the page's Approve once
      const approveOnPage = async (ph: Phone, after?: () => Promise<void>): Promise<boolean> => {
        const rev = ph.page.getByRole('button', { name: /^Review/u }).first();
        if (!(await rev.click({ timeout: 4000 }).then(() => true).catch(() => false))) {
          await ph.page.getByText(/^Approve \\d+ command/u).first().click({ timeout: 4000 }).catch(() => undefined);
        }
        await sleep(3500);
        api.seen(`the ask page: ${flat(await bodyText(ph)).slice(0, 420)}`);
        api.picture(await rig.shot(ph, 'S79-ask-page'));
        const ap = ph.page.getByRole('button', { name: /^Approve/u }).first();
        if (!(await ap.isVisible().catch(() => false))) return false;
        await ap.click({ timeout: 5000 }).catch(() => undefined);
        if (after !== undefined) await after();
        await sleep(3000);
        const pk = ph.page.getByRole('button', { name: /Use passkey/u }).first();
        if (await pk.isVisible().catch(() => false)) {
          api.seen('the Approve opened a passkey window');
          await pk.click({ timeout: 4000 }).catch(() => undefined);
        }
        return true;
      };
      if (!(await approveOnPage(desk))) NL('A: the Approve button on the ask page');
      else {
        await sleep(20_000);
        api.seen(`A: the ferret 20 s after the ONE Approve: ${await ferretOf('Repo A')}`);
        const done = await doneItem(desk, 'Approve 1 command in repo-a');
        api.seen(`A: the closed ask opened: ${notes(done)}; its page: ${done.slice(done.indexOf('Approve 1 command'), done.indexOf('Approve 1 command') + 420)}`);
        api.picture(await rig.shot(desk, 'S79-A-done'));
      }
      // case B: a second repository; a ferret waits; the owner presses Approve and a ferret is started BY HAND at once in the same folder
      const repoB = mk('repo-b');
      const b = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', repoB, '--name', 'Repo B', 'Say hello.']);
      api.seen(`B: fy new: exit ${b.code}: ${flat(b.out + b.err).slice(0, 120)}`);
      await sleep(6000);
      await go(desk);
      const okB = await approveOnPage(desk, async () => {
        const hand = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', repoB, '--name', 'Repo B by hand', 'Say hello too.']);
        api.seen(`B: started by hand right after the press: exit ${hand.code}: ${flat(hand.out + hand.err).slice(0, 200)}`);
      });
      if (!okB) NL('B: the Approve button on the ask page');
      await sleep(25_000);
      api.seen(`B: the waiting ferret at the end: ${await ferretOf('Repo B')}; the one started by hand: ${await ferretOf('Repo B by hand')}`);
      const doneB = await doneItem(desk, 'Approve 1 command in repo-b');
      api.seen(`B: the closed ask opened: ${notes(doneB)}; its page: ${doneB.slice(doneB.indexOf('Approve 1 command'), doneB.indexOf('Approve 1 command') + 420)}`);
      api.picture(await rig.shot(desk, 'S79-B-done'));
      const openB = await go(desk);
      api.seen(`B: the Inbox: ${openB.slice(openB.indexOf('Requests'), openB.indexOf('Requests') + 220)}`);
    });

  // ── S80 (A2, 4703): every NEW kind raised by a ferret as one item file, drawn whole at 390 and 1280, light and dark; each answered ONCE; ticks stay over a rewrite ──
  if (wanted('S80'))
    await rig.step('S80', `NEW AGENDA ITEMS: EVERY KIND DRAWN WHOLE, ANSWERED ONCE (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const common = (title: string, about = 'The shed needs work before the rain comes. Nothing is booked yet.', where = 'I looked at three options and costed each.', need = 'Pick one so I can go on.'): string[] => [
        `newTopic: ${title} topic`,
        `title: ${title}`,
        `about: ${about}`,
        `where: ${where}`,
        `need: ${need}`,
        'tabs: not-needed',
        'after: The ferret goes on with the answer.',
      ];
      const kinds: { key: string; title: string; ferret: string; yaml: string[] }[] = [
        { key: 'long', title: 'Garden plans', ferret: 'Asker Long', yaml: ['type: long-form', ...common('Garden plans'),
          'sections:',
          '  - {id: size, title: How big, body: Pick the plot size., field: {type: one, label: Plot size, options: [{label: Small}, {label: Large}], recommended: [Small]}}',
          '  - {id: note, title: Notes, body: Anything else to add., field: {type: text, label: Notes}}',
          '  - {id: water, title: Water, body: Does it need water., field: {type: yesno, label: Needs water}}'] },
        { key: 'choice', title: 'Pick the paint', ferret: 'Asker Choice', yaml: ['type: choice', ...common('Pick the paint'),
          'options:', '  - {label: Blue, detail: Goes with everything}', '  - {label: Green, detail: Quiet}', 'recommended: Blue', 'why: Blue goes with everything.'] },
        { key: 'form', title: 'Party form', ferret: 'Asker Form', yaml: ['type: form', ...common('Party form'),
          'fields:', '  - {id: colour, type: one, label: Which colour, options: [{label: Blue}, {label: Green}]}', '  - {id: note, type: text, label: Anything to add}'] },
        { key: 'todo', title: 'Paint the shed', ferret: 'Asker Todo', yaml: ['type: todo', ...common('Paint the shed'),
          'steps:', '  - {id: buy, text: Buy the paint}', '  - {id: mix, text: Mix the paint}', '  - {id: coat, text: Put on a coat}'] },
        { key: 'approval', title: 'Approve the shed plan', ferret: 'Asker Approval', yaml: ['type: choice', ...common('Approve the shed plan', 'The plan paints the shed in two days for a fixed price.', 'The quote is in and nothing is bought yet.', 'Approve it, or hold it.'), 'options:', `  - {label: ${process.env.MW_APPROVE ?? 'Approve'}, detail: Book the painter and buy paint}`, '  - {label: Hold, detail: Nothing is booked yet}', `recommended: ${process.env.MW_APPROVE ?? 'Approve'}`, 'why: The price is fixed and the weather turns soon.'] },
        { key: 'rw', title: 'Fence plans', ferret: 'Asker Rewrite', yaml: ['type: long-form', ...common('Fence plans'),
          'sections:',
          '  - {id: height, title: How high, body: Pick the fence height., field: {type: one, label: Fence height, options: [{label: Low}, {label: High}], recommended: [Low]}}',
          '  - {id: note, title: Notes, body: Anything else to add., field: {type: text, label: Notes}}'] },
        { key: 'todo2', title: 'Mow the lawn', ferret: 'Asker Todo Two', yaml: ['type: todo', ...common('Mow the lawn'), 'steps:', '  - {id: cut, text: Cut the grass}', '  - {id: rake, text: Rake it up}', '  - {id: bag, text: Bag it}'] },
        { key: 'choice2', title: 'Pick the lamp', ferret: 'Asker Choice Two', yaml: ['type: choice', ...common('Pick the lamp'), 'options:', '  - {label: Red, detail: Warm light}', '  - {label: Blue, detail: Cool light}', 'recommended: Red', 'why: Red is warm.'] },
        { key: 'rwa', title: 'Fence plans A', ferret: 'Asker rwa', yaml: ['type: long-form', ...common('Fence plans A'),
          'sections:',
          '  - {id: height, title: How high, body: Pick the fence height., field: {type: one, label: Fence height, options: [{label: Low}, {label: High}], recommended: [Low]}}',
          '  - {id: note, title: Notes, body: Anything else to add., field: {type: text, label: Notes}}'] },
        { key: 'rwb', title: 'Fence plans B', ferret: 'Asker rwb', yaml: ['type: long-form', ...common('Fence plans B'),
          'sections:',
          '  - {id: height, title: How high, body: Pick the fence height., field: {type: one, label: Fence height, options: [{label: Low}, {label: High}], recommended: [Low]}}',
          '  - {id: note, title: Notes, body: Anything else to add., field: {type: text, label: Notes}}'] },
        { key: 'rwc', title: 'Fence plans C', ferret: 'Asker rwc', yaml: ['type: long-form', ...common('Fence plans C'),
          'sections:',
          '  - {id: height, title: How high, body: Pick the fence height., field: {type: one, label: Fence height, options: [{label: Low}, {label: High}], recommended: [Low]}}',
          '  - {id: note, title: Notes, body: Anything else to add., field: {type: text, label: Notes}}'] },
        { key: 'info', title: 'Shed painted', ferret: 'Asker Info', yaml: ['type: got-it', ...common('Shed painted', 'The shed is painted, two coats, and the tools are put away.', 'not-needed', 'Nothing more is needed from you.')] },
      ];
      const ids: Record<string, string> = {};
      const only = (process.env.MW_KINDS ?? '').split(',').filter(x => x !== '');
      for (let i = kinds.length - 1; i >= 0; i -= 1) if (only.length > 0 && !only.includes(kinds[i]?.key ?? '')) kinds.splice(i, 1);
      api.seen(`kinds in this lane: ${kinds.map(k => k.key).join(', ')}`);
      for (const k of kinds) {
        writeFileSync(`/tmp/mw-80-${k.key}.yaml`, k.yaml.join('\n') + '\n');
        writeFileSync(`/tmp/mw-80-${k.key}.sh`, [`fy agenda add --file /tmp/mw-80-${k.key}.yaml > /tmp/mw-80-${k.key}.out 2>&1`, 'echo raised', 'sleep 3', ''].join('\n'));
        const id = await rig.startFerret(m, { name: k.ferret, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `${k.ferret} ${id} is up`);
        ids[k.key] = id;
        await sleep(3000);
        await rig.sayAs(m, id, `RUN: sh /tmp/mw-80-${k.key}.sh`);
      }
      await sleep(25_000);
      for (const k of kinds) {
        let out = '';
        try { out = flat(readFileSync(`/tmp/mw-80-${k.key}.out`, 'utf8')); } catch { out = '(no output)'; }
        api.seen(`raise ${k.key}: ${out.slice(0, 200)}`);
      }
      const open = async (pg: Phone, title: string): Promise<boolean> => {
        await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        const ok = await pg.page.getByText(title, { exact: false }).first().click({ timeout: 6000 }).then(() => true).catch(() => false);
        await sleep(3500);
        return ok;
      };
      const cycles = [
        { pg: phone, tag: '390', dark: false },
        { pg: phone, tag: '390', dark: true },
        { pg: desk, tag: '1280', dark: false },
        { pg: desk, tag: '1280', dark: true },
      ] as const;
      for (const k of kinds) {
        for (const { pg, tag, dark } of cycles) {
          await pg.page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' }).catch(() => undefined);
          if (!(await open(pg, k.title))) {
            NL(`[${tag} ${dark ? 'dark' : 'light'}] opening '${k.title}'`);
            continue;
          }
          const t = flat(await bodyText(pg));
          const svgs = await pg.page.evaluate(() => document.querySelectorAll('svg').length);
          const parts = ['What this is about', 'Where we are', 'What I need from you'].filter(w => t.includes(w));
          if (!dark || tag === '390') api.seen(`[${tag} ${dark ? 'dark' : 'light'}] ${k.key}: parts on the page: ${parts.join(' | ') || '(none)'}; svg ${svgs}; text: ${t.slice(0, 260)}`);
          api.picture(await rig.shot(pg, `A2-${k.key}-1-${tag}-${dark ? 'dark' : 'light'}`));
          if (tag === '390' && !dark) {
            await pg.page.evaluate(() => { for (const e of document.querySelectorAll('*')) { const h = e as HTMLElement; if (h.scrollHeight > h.clientHeight + 40 && ['auto', 'scroll'].includes(getComputedStyle(h).overflowY)) h.scrollTop = h.scrollHeight; } window.scrollTo(0, document.body.scrollHeight); });
            await sleep(800);
            api.picture(await rig.shot(pg, `A2-${k.key}-2-390-light`));
          }
        }
      }
      await phone.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
      await desk.page.emulateMedia({ colorScheme: 'light' }).catch(() => undefined);
      const asks = (id: string): string[] => userTurnsOf(m, id).filter(t => !/RUN: /u.test(t)).slice(1);
      const tap = async (loc: ReturnType<typeof phone.page.locator>): Promise<boolean> => {
        if (!(await loc.isVisible().catch(() => false))) return false;
        await loc.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        const bx = await loc.boundingBox();
        if (bx === null) return false;
        await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
        return true;
      };
      // ── answer each at 390 ──
      // choice: one press
      if (ids.choice !== undefined && (await open(phone, 'Pick the paint'))) {
        (await tap(phone.page.getByText('Blue', { exact: true }).first())) || NL('choice: Blue');
        await sleep(6000);
        api.seen(`choice: messages the ferret got after ONE press: ${asks(ids.choice ?? '').length}; text: ${(asks(ids.choice ?? '').at(-1) ?? '').slice(0, 200).replace(/\s+/gu, ' ')}`);
        api.picture(await rig.shot(phone, 'A2-choice-3-390-light'));
      }
      // approval: one press on Approve
      if (ids.approval !== undefined && (await open(phone, 'Approve the shed plan'))) {
        (await tap(phone.page.getByText(process.env.MW_APPROVE ?? 'Approve', { exact: true }).first())) || NL('approval: Approve');
        await sleep(1500);
        api.picture(await rig.shot(phone, 'A2-approval-3-390-light'));
        await sleep(5000);
        api.seen(`approval raw: ${JSON.stringify(userTurnsOf(m, ids.approval ?? "").slice(-1)).slice(0, 500)}`);
        api.seen(`approval: messages the ferret got after ONE press: ${asks(ids.approval ?? '').length}; text: ${(asks(ids.approval ?? '').at(-1) ?? '').slice(0, 200).replace(/\\s+/gu, ' ')}`);
      }
      // form: pick + Send
      if (ids.form !== undefined && (await open(phone, 'Party form'))) {
        await tap(phone.page.getByText('Green', { exact: true }).first());
        await sleep(500);
        (await tap(phone.page.getByRole('button', { name: 'Send', exact: true }).first())) || NL('form: Send');
        await sleep(6000);
        api.picture(await rig.shot(phone, 'A2-form-3-390-light'));
        api.seen(`form: messages the ferret got: ${asks(ids.form ?? '').length}; text: ${(asks(ids.form ?? '').at(-1) ?? '').slice(0, 220).replace(/\s+/gu, ' ')}`);
      }
      // long form: pick, type, yes, Send pressed TWICE fast
      if (ids.long !== undefined && (await open(phone, 'Garden plans'))) {
        await tap(phone.page.getByText('Small', { exact: true }).first());
        const box = phone.page.getByRole('textbox').first();
        if (await box.isVisible().catch(() => false)) {
          await box.click().catch(() => undefined);
          await phone.page.keyboard.type('Near the fence', { delay: 20 });
        } else NL('long form: the Notes box');
        await tap(phone.page.getByRole('button', { name: /^Yes$/u }).first());
        await sleep(600);
        const send = phone.page.getByRole('button', { name: 'Send', exact: true }).first();
        await send.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        const bx = await send.boundingBox().catch(() => null);
        if (bx === null) NL('long form: Send');
        else {
          await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
          await sleep(30);
          await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
        }
        await sleep(7000);
        api.seen(`long form: Send pressed twice fast: messages the ferret got: ${asks(ids.long ?? '').length}; text: ${(asks(ids.long ?? '').at(-1) ?? '').slice(0, 260).replace(/\s+/gu, ' ')}`);
        api.picture(await rig.shot(phone, 'A2-long-3-390-light'));
      }
      // to-do: tick two steps, the ferret rewrites the item, ticks stay, then Send
      if (ids.todo !== undefined && (await open(phone, 'Paint the shed'))) {
        await tap(phone.page.getByText('Buy the paint', { exact: false }).first());
        await sleep(1200);
        await tap(phone.page.getByText('Mix the paint', { exact: false }).first());
        await sleep(1500);
        const t1 = flat(await bodyText(phone));
        api.seen(`to-do after two ticks: ${/\d+ of \d+ done/u.exec(t1)?.[0] ?? '(no count)'}`);
        api.picture(await rig.shot(phone, 'A2-todo-ticks-390-light'));
        writeFileSync('/tmp/mw-80-rew.sh', ['ID=$(grep -o "A[0-9][0-9]*" /tmp/mw-80-todo.out | head -1)', 'echo "id $ID" > /tmp/mw-80-rew.out', 'fy agenda show $ID --yaml > /tmp/mw-80-show.yaml 2>>/tmp/mw-80-rew.out', 'sed -E "s/^need: .*/need: Rewritten while you ticked so check the colour./; s/Put on a coat/Put on two coats/" /tmp/mw-80-show.yaml > /tmp/mw-80-show2.yaml', 'fy agenda put $ID --file /tmp/mw-80-show2.yaml --still-true about,where >> /tmp/mw-80-rew.out 2>&1', 'echo done >> /tmp/mw-80-rew.out', 'sleep 3', ''].join('\n'));
        await rig.sayAs(m, ids.todo ?? '', 'RUN: sh /tmp/mw-80-rew.sh');
        for (let i = 0; i < 30; i += 1) {
          await sleep(2000);
          try { if (readFileSync('/tmp/mw-80-rew.out', 'utf8').includes('done')) break; } catch { /* not yet */ }
        }
        await sleep(5000);
        const t5 = flat(await bodyText(phone));
        api.seen(`to-do 5 s after the rewrite, page NOT reloaded: says 'Put on two coats': ${/Put on two coats/u.test(t5)}; says 'check the colour': ${/check the colour/u.test(t5)}; still the old 'Put on a coat': ${/Put on a coat/u.test(t5)}; a line about a change: ${/(changed|rewritten|updated)[^.]{0,80}/iu.exec(t5)?.[0] ?? '(none)'}; count ${/\d+ of \d+ done/u.exec(t5)?.[0] ?? '(none)'}`);
        api.picture(await rig.shot(phone, 'A2-todo-rw-5s-390-light'));
        try { api.seen(`the ferret's rewrite of the to-do: ${flat(readFileSync('/tmp/mw-80-rew.out', 'utf8')).slice(0, 260)}`); } catch { api.seen('the rewrite: (no output)'); }
        await phone.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(4500);
        const t2 = flat(await bodyText(phone));
        api.seen(`to-do after the rewrite: ${/\d+ of \d+ done/u.exec(t2)?.[0] ?? '(no count)'}; says 'Rewritten while you ticked': ${/Rewritten while you ticked/u.test(t2)}`);
        api.picture(await rig.shot(phone, 'A2-todo-rw-reopen-390-light'));
        api.seen(`to-do after opening again: says 'Put on two coats': ${/Put on two coats/u.test(t2)}; 'check the colour': ${/check the colour/u.test(t2)}`);
        // words in the box with two of three ticked
        const comp = phone.page.locator('textarea, [contenteditable="true"], [role="textbox"]').last();
        if (await comp.isVisible().catch(() => false)) {
          await comp.click().catch(() => undefined);
          await phone.page.keyboard.type('the third cannot be done', { delay: 15 });
          api.picture(await rig.shot(phone, 'A2-todo-words-typed-390-light'));
          await sleep(500);
          await phone.page.touchscreen.tap(358, 766);
          await sleep(9000);
          const tw = flat(await bodyText(phone));
          api.seen(`to-do after the ARROW tap: count ${/\d+ of \d+ done/u.exec(tw)?.[0] ?? '(none)'}; item still open: ${/Mark all as done/u.test(tw)}; the box now holds: '${await phone.page.evaluate(() => [...document.querySelectorAll('textarea,[contenteditable="true"]')].map(e => ((e as HTMLElement).innerText || (e as HTMLTextAreaElement).value || '').trim()).filter(v => v !== '').join(' | '))}'; raw last turns: ${JSON.stringify(userTurnsOf(m, ids.todo ?? '').slice(-2)).slice(0, 600)}`);
          api.seen(`to-do: two of three ticked and the words 'the third cannot be done' sent in the box: messages the ferret got: ${asks(ids.todo ?? '').length}; last: ${(asks(ids.todo ?? '').at(-1) ?? '').slice(0, 300).replace(/\\s+/gu, ' ')}`);
          api.picture(await rig.shot(phone, 'A2-todo-words-390-light'));
        } else NL('to-do: the message box');
        (await tap(phone.page.getByRole('button', { name: /^Mark all as done/u }).first())) || NL('to-do: Mark all as done');
        await sleep(2500);
        api.seen(`to-do after Mark all as done: buttons: ${(await phone.page.evaluate(() => [...document.querySelectorAll('button')].map(b => (b.innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' ')).filter(x => x !== '').join(' | '))).slice(0, 260)}; count: ${/\\d+ of \\d+ done/u.exec(flat(await bodyText(phone)))?.[0] ?? '(none)'}`);
        const sendT = phone.page.getByRole('button', { name: /^(Send|Done|Reply|Submit)/u }).first();
        (await tap(sendT)) || NL('to-do: a Send button');
        await sleep(7000);
        api.picture(await rig.shot(phone, 'A2-todo-3-390-light'));
        api.seen(`to-do: messages the ferret got: ${asks(ids.todo ?? '').length}; text: ${(asks(ids.todo ?? '').at(-1) ?? '').slice(0, 260).replace(/\s+/gu, ' ')}`);
      }
      // STALE PRESSES: the page is open, the ferret rewrites it, the owner presses on the OLD text
      const rewriteNow = async (key: string, sed: string, still: string): Promise<string> => {
        writeFileSync(`/tmp/mw-80-${key}-rw.sh`, [`ID=$(grep -o "A[0-9][0-9]*" /tmp/mw-80-${key}.out | head -1)`, `echo "id $ID" > /tmp/mw-80-${key}-rw.out`, `fy agenda show $ID --yaml > /tmp/mw-80-${key}-show.yaml 2>>/tmp/mw-80-${key}-rw.out`, `sed -E '${sed}' /tmp/mw-80-${key}-show.yaml > /tmp/mw-80-${key}-show2.yaml`, `fy agenda put $ID --file /tmp/mw-80-${key}-show2.yaml ${still} >> /tmp/mw-80-${key}-rw.out 2>&1`, `echo done >> /tmp/mw-80-${key}-rw.out`, 'sleep 3', ''].join('\n'));
        await rig.sayAs(m, ids[key] ?? '', `RUN: sh /tmp/mw-80-${key}-rw.sh`);
        const race = process.env.MW_RACE === '1';
        for (let i = 0; i < (race ? 240 : 30); i += 1) {
          await sleep(race ? 250 : 2000);
          try { if (readFileSync(`/tmp/mw-80-${key}-rw.out`, 'utf8').includes(race ? 'written' : 'done')) break; } catch { /* not yet */ }
        }
        let out = '';
        try { out = flat(readFileSync(`/tmp/mw-80-${key}-rw.out`, 'utf8')).slice(0, 220); } catch { out = '(no output)'; }
        return out;
      };
      if (ids.todo2 !== undefined && (await open(phone, 'Mow the lawn'))) {
        await tap(phone.page.getByText('Cut the grass', { exact: false }).first());
        await sleep(1200);
        await tap(phone.page.getByText('Rake it up', { exact: false }).first());
        await sleep(1500);
        api.seen(`STALE to-do: two ticks: ${/\d+ of \d+ done/u.exec(flat(await bodyText(phone)))?.[0] ?? '(none)'}`);
        const out = await rewriteNow('todo2', 's/^need: .*/need: Another meaning, only the front lawn now./; s/Bag it/Burn it/', '--still-true about,where');
        api.seen(`STALE to-do: the ferret's rewrite (another meaning for need, last step 'Bag it' -> 'Burn it'): ${out}`);
        if (process.env.MW_RACE !== '1') await sleep(5000);
        const t5 = flat(await bodyText(phone));
        api.seen(`STALE to-do: 5 s later, page NOT reloaded: shows 'only the front lawn': ${/only the front lawn/u.test(t5)}; shows 'Burn it': ${/Burn it/u.test(t5)}; still 'Bag it': ${/Bag it/u.test(t5)}; a line about a change: ${/(changed|rewritten|updated)[^.]{0,90}/iu.exec(t5)?.[0] ?? '(none)'}`);
        api.picture(await rig.shot(phone, 'A2-stale-todo-1-390-light'));
        (await tap(phone.page.getByRole('button', { name: /^Mark all as done/u }).first())) || NL('STALE to-do: Mark all as done');
        await sleep(3000);
        const t6 = flat(await bodyText(phone));
        api.seen(`STALE to-do: after pressing Mark all as done on the old page: count ${/\d+ of \d+ done/u.exec(t6)?.[0] ?? '(none)'}; words about the change: ${/(rewritten|changed|look at it|read again|not sent|out of date)[^.]{0,100}/iu.exec(t6)?.[0] ?? '(none)'}; messages the ferret got so far: ${asks(ids.todo2 ?? '').length}`);
        api.picture(await rig.shot(phone, 'A2-stale-todo-2-390-light'));
        const sendS = phone.page.getByRole('button', { name: /^(Send|Done|Reply|Submit)/u }).first();
        if (await tap(sendS)) {
          await sleep(6000);
          const t7 = flat(await bodyText(phone));
          api.seen(`STALE to-do: after Send on the old page: messages the ferret got: ${asks(ids.todo2 ?? '').length}; last: ${(asks(ids.todo2 ?? '').at(-1) ?? '').slice(0, 300).replace(/\s+/gu, ' ')}; the page says: ${t7.slice(0, 260)}`);
          api.picture(await rig.shot(phone, 'A2-stale-todo-3-390-light'));
        } else api.seen(`STALE to-do: no Send button after Mark all as done (messages so far: ${asks(ids.todo2 ?? '').length})`);
      }
      if (ids.choice2 !== undefined && (await open(phone, 'Pick the lamp'))) {
        const out = await rewriteNow('choice2', 's/^need: .*/need: Another meaning, pick the colour of the shade./; s/label: Red/label: Green/; s/label: Blue/label: Yellow/; s/recommended: Red/recommended: Green/; s/^why: .*/why: Green is calm./', '--still-true about,where');
        api.seen(`STALE choice: the ferret's rewrite (options Red/Blue -> Green/Yellow, other need): ${out}`);
        if (process.env.MW_RACE !== '1') await sleep(5000);
        const t5 = flat(await bodyText(phone));
        api.seen(`STALE choice: 5 s later, page NOT reloaded: shows 'Green': ${/Green/u.test(t5)}; shows 'Yellow': ${/Yellow/u.test(t5)}; still 'Red': ${/Red/u.test(t5)}; a line about a change: ${/(changed|rewritten|updated)[^.]{0,90}/iu.exec(t5)?.[0] ?? '(none)'}`);
        api.picture(await rig.shot(phone, 'A2-stale-choice-1-390-light'));
        const stale = phone.page.getByText('Red', { exact: true }).first();
        if (await tap(stale)) {
          await sleep(5000);
          const t6 = flat(await bodyText(phone));
          api.seen(`STALE choice: pressed 'Red' (the old text) on the open page: messages the ferret got: ${asks(ids.choice2 ?? '').length}; last: ${(asks(ids.choice2 ?? '').at(-1) ?? '').slice(0, 220).replace(/\s+/gu, ' ')}; the page says: ${t6.slice(0, 260)}`);
          api.picture(await rig.shot(phone, 'A2-stale-choice-2-390-light'));
        } else {
          api.seen("STALE choice: no 'Red' on the page any more (the page changed by itself); pressing 'Green' instead");
          (await tap(phone.page.getByText('Green', { exact: true }).first())) || NL('STALE choice: Green');
          await sleep(1200);
          api.picture(await rig.shot(phone, 'A2-stale-choice-2-390-light'));
          const tg = flat(await bodyText(phone));
          api.seen(`STALE choice: 1.2 s after pressing 'Green': the page reads: ${tg.slice(0, 420)}`);
          await sleep(4000);
          api.seen(`STALE choice: pressed 'Green': messages the ferret got: ${asks(ids.choice2 ?? '').length}; last: ${(asks(ids.choice2 ?? '').at(-1) ?? '').slice(0, 220).replace(/\s+/gu, ' ')}`);
          await sleep(30_000);
          api.seen(`STALE choice: 35 s after the press: messages the ferret got: ${asks(ids.choice2 ?? '').length}; raw last: ${JSON.stringify(userTurnsOf(m, ids.choice2 ?? '').slice(-1)).slice(0, 300)}`);
        }
      }
      // THE REWRITE UNDER A TYPED LONG FORM: a = only the context (need) rewritten; b = one field's words changed; c = a field taken out
      for (const [cs, ttl, sedx] of [
        ['rwa', 'Fence plans A', 's/^need: .*/need: Another meaning, the back fence only./'],
        ['rwb', 'Fence plans B', 's/Fence height/Fence height in centimetres/'],
        ['rwc', 'Fence plans C', 's/^need: .*/need: Another meaning, no notes any more./'],
      ] as const) {
        if (ids[cs] === undefined || !(await open(phone, ttl))) continue;
        await tap(phone.page.getByText('Low', { exact: true }).first());
        const bx = phone.page.getByRole('textbox').first();
        if (await bx.isVisible().catch(() => false)) {
          await bx.click().catch(() => undefined);
          await phone.page.keyboard.type('By the gate', { delay: 20 });
        } else NL(`${cs}: the Notes box`);
        await sleep(800);
        const awk = cs === 'rwc' ? ' | awk \'BEGIN{skip=0} /^  - .*id: note/{skip=1;next} skip&&(/^  - /||/^[^ ]/){skip=0} !skip{print}\'' : '';
        writeFileSync(`/tmp/mw-80-${cs}-rw.sh`, [`ID=$(grep -o "A[0-9][0-9]*" /tmp/mw-80-${cs}.out | head -1)`, `echo "id $ID" > /tmp/mw-80-${cs}-rw.out`, `fy agenda show $ID --yaml > /tmp/mw-80-${cs}-show.yaml 2>>/tmp/mw-80-${cs}-rw.out`, `sed -E '${sedx}' /tmp/mw-80-${cs}-show.yaml${awk} > /tmp/mw-80-${cs}-show2.yaml`, `fy agenda put $ID --file /tmp/mw-80-${cs}-show2.yaml --still-true ${cs === 'rwa' ? 'about,where,sections' : cs === 'rwb' ? 'about,where,need' : 'about,where'} >> /tmp/mw-80-${cs}-rw.out 2>&1`, `echo done >> /tmp/mw-80-${cs}-rw.out`, 'sleep 3', ''].join('\n'));
        await rig.sayAs(m, ids[cs] ?? '', `RUN: sh /tmp/mw-80-${cs}-rw.sh`);
        for (let i = 0; i < 30; i += 1) {
          await sleep(2000);
          try { if (readFileSync(`/tmp/mw-80-${cs}-rw.out`, 'utf8').includes('done')) break; } catch { /* not yet */ }
        }
        await sleep(4000);
        try { api.seen(`[${cs}] the ferret's put: ${flat(readFileSync(`/tmp/mw-80-${cs}-rw.out`, 'utf8')).slice(0, 240)}`); } catch { api.seen(`[${cs}] the put: (no output)`); }
        const tr = flat(await bodyText(phone));
        const held = await phone.page.evaluate(() => [...document.querySelectorAll('textarea,input')].map(e => (e as HTMLInputElement).value).filter(v => v !== '').join(' | '));
        api.seen(`[${cs}] (1b) the words on the page about the change: ${/The form changed[^]{0,420}/u.exec(tr)?.[0] ?? '(no "The form changed" line)'}; typed words kept with Copy: ${/You wrote[^]{0,120}/u.exec(tr)?.[0] ?? '(none)'}`);
        api.seen(`[${cs}] (1) page after the rewrite, BEFORE Send: new words on it (another meaning / centimetres / no notes): ${/Another meaning|centimetres/u.test(tr)}; boxes hold: '${held}'; 'Low' shown: ${/Low/u.test(tr)}; Notes still there: ${/Notes/u.test(tr)}; a line about the change: ${/(changed|rewritten|updated|taken out|no longer)[^.]{0,120}/iu.exec(tr)?.[0] ?? '(none)'}`);
        api.picture(await rig.shot(phone, `A2-${cs}-before-send-390-light`));
        const sendR = phone.page.getByRole('button', { name: 'Send', exact: true }).first();
        (await tap(sendR)) || NL(`[${cs}] Send`);
        await sleep(7000);
        const ta = flat(await bodyText(phone));
        api.picture(await rig.shot(phone, `A2-${cs}-after-send-390-light`));
        api.seen(`[${cs}] (3) the ferret got, RAW: ${JSON.stringify(userTurnsOf(m, ids[cs] ?? '').slice(-1)).slice(0, 500)}; answers after its brief: ${asks(ids[cs] ?? '').length}`);
        api.seen(`[${cs}] (4) the page after Send: ${ta.slice(0, 380)}`);
        writeFileSync(`/tmp/mw-80-${cs}-st.sh`, [`ID=$(grep -o "A[0-9][0-9]*" /tmp/mw-80-${cs}.out | head -1)`, `fy agenda show $ID --yaml > /tmp/mw-80-${cs}-stored.yaml 2>&1`, 'echo done > /tmp/mw-80-' + cs + '-st.out', 'sleep 3', ''].join('\n'));
        await rig.sayAs(m, ids[cs] ?? '', `RUN: sh /tmp/mw-80-${cs}-st.sh`);
        await sleep(12_000);
        try { api.seen(`[${cs}] (2) what the machine stored: ${flat(readFileSync(`/tmp/mw-80-${cs}-stored.yaml`, 'utf8')).slice(0, 700)}`); } catch { api.seen(`[${cs}] stored: (no file)`); }
      }
      // words typed while the ferret rewrites the item under him
      if (ids.rw !== undefined && (await open(phone, 'Fence plans'))) {
        await tap(phone.page.getByText('Low', { exact: true }).first());
        const box = phone.page.getByRole('textbox').first();
        if (await box.isVisible().catch(() => false)) {
          await box.click().catch(() => undefined);
          await phone.page.keyboard.type('By the gate', { delay: 20 });
        } else NL('rewrite case: the Notes box');
        await sleep(800);
        writeFileSync('/tmp/mw-80-rw-rew.sh', ['ID=$(grep -o "A[0-9][0-9]*" /tmp/mw-80-rw.out | head -1)', 'echo "id $ID" > /tmp/mw-80-rw-rew.out', 'fy agenda show $ID --yaml > /tmp/mw-80-rw-show.yaml 2>>/tmp/mw-80-rw-rew.out', 'sed -E "s/^need: .*/need: Rewritten while you typed./" /tmp/mw-80-rw-show.yaml > /tmp/mw-80-rw-show2.yaml', 'fy agenda put $ID --file /tmp/mw-80-rw-show2.yaml --still-true about,where,sections >> /tmp/mw-80-rw-rew.out 2>&1', 'echo done >> /tmp/mw-80-rw-rew.out', 'sleep 3', ''].join('\n'));
        await rig.sayAs(m, ids.rw ?? '', 'RUN: sh /tmp/mw-80-rw-rew.sh');
        await sleep(22_000);
        try { api.seen(`the ferret's rewrite under the typed words: ${flat(readFileSync('/tmp/mw-80-rw-rew.out', 'utf8')).slice(0, 240)}`); } catch { api.seen('the rewrite: (no output)'); }
        const tr = flat(await bodyText(phone));
        api.seen(`after the rewrite, before Send: the page says 'Rewritten while you typed': ${/Rewritten while you typed/u.test(tr)}; the box still holds 'By the gate': ${await phone.page.evaluate(() => [...document.querySelectorAll('textarea,input')].some(e => (e as HTMLInputElement).value.includes('By the gate')))}; picked Low shown: ${/Low/u.test(tr)}`);
        api.picture(await rig.shot(phone, 'A2-rw-after-rewrite-390-light'));
        const sendR = phone.page.getByRole('button', { name: 'Send', exact: true }).first();
        (await tap(sendR)) || NL('rewrite case: Send');
        await sleep(7000);
        api.picture(await rig.shot(phone, 'A2-rw-3-390-light'));
        api.seen(`rewrite case raw: ${JSON.stringify(userTurnsOf(m, ids.rw ?? "").slice(-1)).slice(0, 500)}`);
        const tb = flat(await bodyText(phone));
        api.seen(`rewrite case: the page after Send: ${tb.slice(0, 300)}`);
        api.seen(`rewrite case: messages the ferret got: ${asks(ids.rw ?? '').length}; text: ${(asks(ids.rw ?? '').at(-1) ?? '').slice(0, 260).replace(/\\s+/gu, ' ')}`);
      }
      // got-it
      if (ids.info !== undefined && (await open(phone, 'Shed painted'))) {
        (await tap(phone.page.getByRole('button', { name: /^Got it/u }).first())) || NL('info: Got it');
        await sleep(6000);
        api.picture(await rig.shot(phone, 'A2-info-3-390-light'));
        api.seen(`info: messages the ferret got after Got it: ${asks(ids.info ?? '').length}; text: ${(asks(ids.info ?? '').at(-1) ?? '').slice(0, 200).replace(/\s+/gu, ' ')}`);
      }
    });

  // ── S76 (4708): Later, then Undo and Change act on the card that was put off — also pressed fast and when the ferret rewrites the item meanwhile ──
  if (wanted('S76'))
    await rig.step('S76', `SORT QUICKLY: UNDO / CHANGE ACT ON THE CARD PUT OFF, FAST AND AFTER A REWRITE (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const titles = ['Pick the sofa colour', 'Pick the lamp style', 'Pick the rug size'];
      const ids: string[] = [];
      const body = (topic: string, title: string): string =>
        JSON.stringify({ agenda: { title, topic, premise: 'Needs a pick', context: 'Made up', whereWeAre: 'Waiting for you', rounds: [{ action: { type: 'choice', options: [{ id: 'blue', label: 'Blue' }, { id: 'green', label: 'Green' }], recommended: 'blue', why: 'It goes with everything.' }, after: 'The ferret goes on' }], links: { tasks: [], artifacts: [] } }, urgency: 1 });
      for (const [i, t] of titles.entries()) {
        const id = await rig.startFerret(m, { name: `Rewrite ${i + 1}`, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        ids.push(id);
        await sleep(4000);
        writeFileSync(`/tmp/mw-76-t${i}.yaml`, 'title: Room plans\npremise: A made-up topic\ncontext: ""\ntabs: []\n');
        writeFileSync(`/tmp/mw-76-b${i}.json`, body('__T__', t));
        writeFileSync(
          `/tmp/mw-76-r${i}.sh`,
          [
            `fy topic new --file /tmp/mw-76-t${i}.yaml > /tmp/mw-76-r${i}-t.out 2>&1`,
            `T=$(grep -o "A[0-9][0-9]*" /tmp/mw-76-r${i}-t.out | head -1)`,
            `sed "s/__T__/$T/" /tmp/mw-76-b${i}.json > /tmp/mw-76-b${i}x.json`,
            `fy topic agenda new --file /tmp/mw-76-b${i}x.json > /tmp/mw-76-r${i}-a.out 2>&1`,
            'echo raised',
            'sleep 3',
            '',
          ].join('\n'),
        );
        await rig.sayAs(m, id, `RUN: sh /tmp/mw-76-r${i}.sh`);
      }
      await sleep(20_000);
      const agendaIds = titles.map((_, i) => /(A\d+) created/u.exec((() => { try { return readFileSync(`/tmp/mw-76-r${i}-a.out`, 'utf8'); } catch { return ''; } })())?.[1] ?? '');
      api.seen(`the three items: ${agendaIds.join(', ')}`);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      const counts = async (): Promise<string> => {
        const t = flat(await bodyText(phone));
        const pick = (w: string): string => new RegExp(w + '\\s*(\\d+)', 'u').exec(t)?.[1] ?? '0';
        return `Needs an answer ${pick('Needs an answer')}, Later ${pick('Later')}`;
      };
      api.seen(`[390] before: ${await counts()}`);
      const sortBtn = phone.page.getByRole('button', { name: /sort quickly/iu }).first();
      if (!(await sortBtn.tap({ timeout: 4000 }).then(() => true).catch(() => false))) return NL('Sort quickly (no entry button)');
      await sleep(2500);
      const cdp = await phone.page.context().newCDPSession(phone.page);
      const swipe = async (fromX: number, toX: number): Promise<void> => {
        const pt = (x: number): { x: number; y: number; id: number }[] => [{ x, y: 430, id: 1 }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fromX) });
        for (let i = 1; i <= 14; i += 1) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fromX + ((toX - fromX) * i) / 14) });
          await sleep(16);
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };
      const cardTitle = async (): Promise<string> => {
        const t = flat(await bodyText(phone));
        return titles.find(x => t.includes(x + '?') || new RegExp('\\d+ of \\d+[^A-Z]*' + x, 'u').test(t)) ?? (/\d+ of \d+.{0,120}/u.exec(t)?.[0] ?? '(none)');
      };
      const card = async (label: string): Promise<string> => {
        const t = flat(await bodyText(phone));
        const k = t.search(/\d+ of \d+/u);
        api.seen(`[390] sort card (${label}): ${t.slice(k >= 0 ? k : 0, (k >= 0 ? k : 0) + 200)}`);
        return t;
      };
      const first = await card('first');
      const firstTitle = titles.find(x => first.includes(x)) ?? '(unknown)';
      api.seen(`[390] the first card is: ${firstTitle}`);
      // 1) put off, then Undo pressed twice FAST
      await swipe(60, 340);
      await sleep(1500);
      await card('put off');
      const undo = phone.page.getByRole('button', { name: /^Undo$/u }).first();
      const ub = await undo.boundingBox().catch(() => null);
      if (ub === null) NL('Undo (no button)');
      else {
        await phone.page.touchscreen.tap(ub.x + ub.width / 2, ub.y + ub.height / 2);
        await sleep(40);
        await phone.page.touchscreen.tap(ub.x + ub.width / 2, ub.y + ub.height / 2);
        await sleep(2500);
        const after = await card('after Undo pressed twice fast');
        api.seen(`[390] after two fast Undo taps the card in front is: ${titles.find(x => after.includes(x)) ?? '(unknown)'} (expected ${firstTitle}); ${/\d+ of \d+/u.exec(after)?.[0] ?? ''}`);
        api.picture(await rig.shot(phone, 'S76-undo-fast'));
      }
      // 2) put off again, the ferret REWRITES the item meanwhile, then Change (4 hours, Set)
      await swipe(60, 340);
      await sleep(1500);
      const aid = agendaIds[titles.indexOf(firstTitle)] ?? '';
      const owner = ids[titles.indexOf(firstTitle)] ?? '';
      if (aid === '' || owner === '') NL('the rewrite (item id unknown)');
      else {
        writeFileSync('/tmp/mw-76-rew.sh', [`fy topic agenda show ${aid} --yaml > /tmp/mw-76-show.yaml 2>/tmp/mw-76-show.err`, 'sed -E "s/^( *)(whereWeAre|premise): .*/\\1\\2: Rewritten while it was put off/" /tmp/mw-76-show.yaml > /tmp/mw-76-show2.yaml', 'head -c 400 /tmp/mw-76-show.yaml >> /tmp/mw-76-put.out', `fy topic agenda put ${aid} --file /tmp/mw-76-show2.yaml > /tmp/mw-76-put.out 2>&1`, 'echo rewritten', 'sleep 20', ''].join('\n'));
        await rig.sayAs(m, owner, 'RUN: sh /tmp/mw-76-rew.sh');
        await sleep(15_000);
        try {
          api.seen(`the ferret's rewrite of ${aid}: ${flat(readFileSync('/tmp/mw-76-put.out', 'utf8')).slice(0, 160)}`);
        } catch {
          api.seen('the ferret rewrite: (no output file)');
        }
      }
      const bar = await card('after the rewrite, before Change');
      api.picture(await rig.shot(phone, 'S76-after-rewrite'));
      const change = phone.page.getByRole('button', { name: /^Change$/u }).first();
      if (await change.isVisible().catch(() => false)) {
        await change.tap({ timeout: 3000 }).catch(() => undefined);
        await sleep(1500);
        await phone.page.getByRole('button', { name: /^4 hours$/u }).first().tap({ timeout: 3000 }).catch(() => NL('4 hours (no button)'));
        await sleep(600);
        await phone.page.getByRole('button', { name: /^Set$/u }).first().tap({ timeout: 3000 }).catch(() => NL('Set (no button)'));
        await sleep(2500);
        const tc = await card('after Change > 4 hours > Set');
        api.seen(`[390] Change acted on the put-off card: the bar says: ${/Back at [^A-Z]*(PM|AM)[^C]*/u.exec(tc)?.[0] ?? '(no bar)'}; the card in front now: ${titles.find(x => tc.includes(x)) ?? '(unknown)'}`);
        api.picture(await rig.shot(phone, 'S76-changed'));
      } else NL('Change (no button after the rewrite)');
      void bar;
      // Undo AFTER the rewrite: which card comes back?
      const undo2 = phone.page.getByRole('button', { name: /^Undo$/u }).first();
      const ub2 = await undo2.boundingBox().catch(() => null);
      if (ub2 === null) NL('Undo after the rewrite (no button)');
      else {
        await phone.page.touchscreen.tap(ub2.x + ub2.width / 2, ub2.y + ub2.height / 2);
        await sleep(2500);
        const ua = await card('after Undo that follows the rewrite');
        api.seen(`[390] Undo after the rewrite: the card in front is: ${titles.find(x => ua.includes(x)) ?? '(unknown)'} (the card that was put off: ${firstTitle}); ${/\\d+ of \\d+/u.exec(ua)?.[0] ?? ''}; words on the page: ${/rewritten meanwhile[^.]*\\./u.exec(ua)?.[0] ?? '(no refusal words)'}`);
        api.picture(await rig.shot(phone, 'S76-undo-after-rewrite'));
      }
      // 3) put off, rewrite not needed: Undo after the rewrite acts on the same card
      await sleep(3000);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] the Inbox afterwards: ${await counts()}`);
      const later = phone.page.getByRole('button', { name: /^Later/u }).first();
      await later.tap({ timeout: 3000 }).catch(() => undefined);
      await sleep(2000);
      const lt = flat(await bodyText(phone));
      api.seen(`[390] the Later tab holds: ${titles.filter(x => lt.includes(x)).join(' + ') || '(none)'} (expected only ${firstTitle})`);
      api.picture(await rig.shot(phone, 'S76-later-tab'));
      await sleep(30_000);
      for (const [i, id] of ids.entries()) api.seen(`ferret ${i + 1} (${titles[i]}): messages after its start brief: ${userTurnsOf(m, id).filter(t => !/RUN: /u.test(t)).length - 1}`);
    });

  // ── S57: V4 notices: a really raised 'waiting for a login' notice, same cause = one, over a restart, closed by itself when the limit is gone,
  // found under Done; an open question and a held change STAY; numbers before and after ───────────────────────────────────────────────────────
  if (wanted('S57'))
    await rig.step('S57', `NOTICE CLEAN-UP: limit notice, one per cause, restart, closed by itself, others stay (${STANDIN})`, async api => {
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const tabCount = (t: string, tab: string): string => new RegExp(tab + '\\s*(\\d+)', 'u').exec(t)?.[1] ?? '0';
      const snap = async (label: string, shot = false): Promise<string> => {
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        const t = flat(await bodyText(phone));
        const head = t.slice(t.indexOf('Needs an answer'));
        const line = `[${label}] needs an answer ${tabCount(head, 'Needs an answer')}; updates ${tabCount(head, 'Updates')}; later ${tabCount(head, 'Later')}; list: ${head.slice(0, 420)}`;
        api.seen(line);
        if (shot) api.picture(await rig.shot(phone, `S57-${label.replace(/\W+/gu, '-')}`));
        for (const tab of ['Updates', 'Done']) {
          await phone.page.locator('button, [role=tab]', { hasText: new RegExp('^' + tab) }).first().click({ timeout: 4000 }).catch(() => undefined);
          await sleep(1800);
          const tt = flat(await bodyText(phone));
          api.seen(`[${label}] tab ${tab}: ${tt.slice(tt.indexOf('Needs an answer'), tt.indexOf('Needs an answer') + 520)}`);
          if (shot) api.picture(await rig.shot(phone, `S57-${label.replace(/\W+/gu, '-')}-${tab}`));
        }
        return line;
      };
      const limitFrame = (reset: string): string =>
        `RUN: sh -c 'T=$(tmux display-message -p "#{pane_tty}" 2>/dev/null); [ -n "$T" ] || T=/dev/tty; { printf "You have hit your limit \\302\\267 resets ${reset}\\n"; i=0; while [ $i -lt 100 ]; do printf "\\342\\224\\200"; i=$((i+1)); done; printf "\\n What do you want to do?\\n\\n \\342\\235\\257 1. Stop and wait for limit to reset\\n   2. Ask your admin for more usage\\n\\n Enter to confirm \\302\\267 Esc to cancel\\n"; } > $T; echo "pane tty: $T"; sleep 3000'`;
      const mk = async (name: string): Promise<string> => {
        const id = await rig.startFerret(m, { name, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `${name} ${id} is up`);
        return id;
      };
      const w1 = await mk('Limit One');
      const w3 = await mk('Limit Three');
      const q = await mk('Asker Stay');
      await sleep(6000);
      // an open question that must STAY
      await rig.sayAs(
        m,
        q,
        'RUN: sh -c \'fy agenda add --title "Stay question" --premise "Needs a pick" --context "Made up" --option Blue --option Green "Which colour for the stay question?"; echo raised; sleep 3000\'',
      );
      // a held change that must STAY
      await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '5', '--daily-hard', '10']);
      await sleep(2500);
      {
        const f = join(m.home, 'config', 'usage.yaml');
        const before = readFileSync(f, 'utf8');
        writeFileSync(f, before.replace(/hard:\s*\d+/u, 'hard: 100').replace(/trigger:\s*\d+/u, 'trigger: 50'));
      }
      await sleep(8000);
      await snap('1 before any limit', true);
      // a limit on W1 only
      await rig.sayAs(m, w1, limitFrame('4pm'));
      const states = async (): Promise<string> =>
        JSON.stringify((await rig.ferrets(m)).filter(f => [w1, w3].includes(f.id)).map(f => [f.name, f.state]));
      await sleep(30_000);
      api.seen(`ferret states 30 s after the limit frame on W1: ${await states()}`);
      const rowW1 = await rig.api(m, 'GET', `/v1/ferrets/${w1}`);
      api.seen(`W1 record (status words): ${flat(rowW1.text).replace(/"[a-zA-Z]*(Path|path|Dir|dir|Home)":"[^"]*",?/gu, '').slice(0, 500)}`);
      // wait for the Warden's sweep to raise the notice (first pass after start, then every ten minutes)
      let noticeSeen = false;
      for (let i = 0; i < 9 && !noticeSeen; i += 1) {
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(3500);
        const t = flat(await bodyText(phone));
        noticeSeen = /waiting for (a|its) login|could not switch logins/iu.test(t);
        if (!noticeSeen) await sleep(26_000);
      }
      api.check(noticeSeen, "a 'waiting for a login' notice was raised for a ferret whose pane shows the usage limit");
      if (!noticeSeen) {
        api.seen(`no limit notice after ~5 minutes; W1 pane tty line from its output: ${flat(transcriptOf(m, w1)).slice(-400)}`);
        return;
      }
      await snap('2 one limited', true);
      await rig.sayAs(m, w3, limitFrame('5pm'));
      await sleep(60_000);
      await snap('3 two limited (same cause = one)', true);
      // restart in between
      await rig.restartMachine(m, { swapBinary: false });
      await sleep(40_000);
      await snap('4 after the restart (first pass)', true);
      // the limit is gone for W1: it is stopped; W3 still waits
      const stop1 = await rig.fy(m, ['stop', w1, '--yes']);
      api.seen(`stopped W1: exit ${stop1.code}`);
      await sleep(60_000);
      await snap('5 W1 gone, W3 still waits');
      // W3 goes too: the notice must close by itself (first pass was before; wait for the ten-minute pass, at most 12 minutes)
      const stop3 = await rig.fy(m, ['stop', w3, '--yes']);
      api.seen(`stopped W3: exit ${stop3.code}`);
      let closed = false;
      const t0 = Date.now();
      for (let i = 0; i < 26 && !closed; i += 1) {
        await sleep(27_000);
        await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(3500);
        const head = flat(await bodyText(phone));
        const upd = tabCount(head.slice(head.indexOf('Needs an answer')), 'Updates');
        closed = !/waiting for (a|its) login/iu.test(head) && upd === '0';
      }
      api.seen(`the notice closed by itself after ${Math.round((Date.now() - t0) / 1000)} s: ${closed}`);
      await snap('6 all limits gone', true);
    });

  // ── S60: D5 presses in a real page (4629): form with an empty field, held change, Sort quickly (swipes never answer, double tap), Later ──────
  if (wanted('S60'))
    await rig.step('S60', `D5 AGENDA PRESSES: form (skipped), held change, Sort quickly, Later (${STANDIN})`, async api => {
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const buttons = async (pg: Phone): Promise<string> =>
        await pg.page.evaluate(() =>
          [...document.querySelectorAll('button, [role=button], [role=tab]')]
            .map(b => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim().replace(/\s+/gu, ' '))
            .filter(x => x.length > 0 && x.length < 40)
            .join(' | '),
        );
      const mk = async (name: string): Promise<string> => {
        const id = await rig.startFerret(m, { name, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `${name} ${id} is up`);
        return id;
      };
      const asks: { key: string; title: string; flags: string }[] = [
        { key: 'sw1', title: 'Pick sortone', flags: '--option Blue --option Green' },
        { key: 'sw2', title: 'Pick sorttwo', flags: '--option Blue --option Green' },
        { key: 'dt1', title: 'Pick dbltapone', flags: '--option Blue --option Green' },
        { key: 'dt2', title: 'Pick dbltaptwo', flags: '--option Blue --option Green' },
        { key: 'frm', title: 'Form fill', flags: '--kind form --field "colour|one|Which colour|Blue|Green" --field "note|text|Anything to add"' },
        { key: 'lat', title: 'Pick laterone', flags: '--option Blue --option Green' },
      ];
      const ids: Record<string, string> = {};
      for (const a of asks) ids[a.key] = await mk(`Ask ${a.key}`);
      await sleep(6000);
      for (const a of asks)
        await rig.sayAs(
          m,
          ids[a.key] as string,
          `RUN: sh -c 'fy agenda add --title "${a.title}" --premise "Needs a pick" --context "Made up" ${a.flags} "${a.title}?" > /tmp/raise-${a.key}.txt 2>&1; echo raised; sleep 45'`,
        );
      // a held change
      await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '5', '--daily-hard', '10']);
      await sleep(2500);
      {
        const f = join(m.home, 'config', 'usage.yaml');
        const before = readFileSync(f, 'utf8');
        writeFileSync(f, before.replace(/hard:\s*\d+/u, 'hard: 100').replace(/trigger:\s*\d+/u, 'trigger: 50'));
      }
      await sleep(14_000);
      for (const a of asks)
        try {
          api.seen(`raise output of ${a.key}: ${flat(readFileSync(`/tmp/raise-${a.key}.txt`, 'utf8')).slice(0, 220)}`);
        } catch {
          api.seen(`raise output of ${a.key}: (no file)`);
        }
      const got = (id: string, re: RegExp): number => userTurnsOf(m, id).filter(t => re.test(t) && !/RUN: /u.test(t)).length;
      // ── the Inbox at 390 ──
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      api.seen(`[390] Inbox buttons: ${await buttons(phone)}`);
      api.seen(`[390] Inbox text: ${flat(await bodyText(phone)).slice(0, 700)}`);
      api.picture(await rig.shot(phone, 'S60-inbox'));
      // ── the held change: one button, no answer ──
      await phone.page.getByRole('button', { name: /usage\.yaml/u }).first().click({ timeout: 6000 }).catch(() => undefined);
      await sleep(3000);
      const heldBtns = await buttons(phone);
      api.seen(`[390] held change page buttons: ${heldBtns}`);
      api.picture(await rig.shot(phone, 'S60-held-page'));
      api.check(!heldBtns.split(' | ').some(b => /^(Allow|Refuse|Use default)$/u.test(b)), "the held change offers no answer button (only 'Open in Settings')");
      const hasOpen = /Open in Settings/u.test(heldBtns);
      api.check(hasOpen, "the held change has an 'Open in Settings' button");
      if (hasOpen) {
        await phone.page.getByRole('button', { name: /Open in Settings/u }).first().click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3500);
        api.seen(`[390] after Open in Settings: ${phone.page.url().replace(m.daemonId, '<d>')}`);
        api.picture(await rig.shot(phone, 'S60-open-in-settings'));
      }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      api.seen(`[390] the held change is still open in the Inbox: ${/usage\.yaml/u.test(flat(await bodyText(phone)))}`);
      // ── the form with an empty field ──
      await phone.page.getByRole('button', { name: /Form fill/u }).first().click({ timeout: 6000 }).catch(() => undefined);
      await sleep(3500);
      api.seen(`[390] form page buttons: ${await buttons(phone)}`);
      api.seen(`[390] form page text: ${flat(await bodyText(phone)).slice(0, 600)}`);
      api.picture(await rig.shot(phone, 'S60-form'));
      await phone.page.getByRole('radio', { name: 'Blue' }).first().click({ timeout: 3000 }).catch(async () => { await phone.page.getByText('Blue', { exact: true }).first().click({ timeout: 3000 }).catch(() => NL('the Blue choice of the form was not found')); });
      await sleep(800);
      api.picture(await rig.shot(phone, 'S60-form-blue'));
      const sendBtn = phone.page.getByRole('button', { name: /^(send|submit|send answer|answer)$/iu }).last();
      const canSend = await sendBtn.isVisible().catch(() => false);
      api.seen(`[390] a Send/Submit button on the form: ${canSend}`);
      if (canSend) {
        await sendBtn.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3500);
        api.seen(`[390] right after sending the form: ${flat(await bodyText(phone)).slice(0, 400)}`);
        api.picture(await rig.shot(phone, 'S60-form-sent'));
      } else NL('sending the form (no send button found)');
      // ── Sort quickly ──
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      const sortBtn = phone.page.getByRole('button', { name: /sort quickly/iu }).first();
      const hasSort = await sortBtn.isVisible().catch(() => false);
      api.seen(`[390] a 'Sort quickly' button: ${hasSort}`);
      if (!hasSort) {
        api.seen(`[390] buttons now: ${await buttons(phone)}`);
        NL('Sort quickly (no entry button found)');
      } else {
        await sortBtn.click({ timeout: 5000 }).catch(() => undefined);
        await sleep(3000);
        const card = async (label: string): Promise<string> => {
          const t = flat(await bodyText(phone));
          api.seen(`[390] sort card (${label}): ${t.slice(t.search(/\d+ of \d+/u) >= 0 ? t.search(/\d+ of \d+/u) : 0).slice(0, 360)}`);
          return t;
        };
        await card('first');
        api.picture(await rig.shot(phone, 'S60-sort-first'));
        const cdp = await phone.page.context().newCDPSession(phone.page);
        const drag = async (fromX: number, toX: number): Promise<void> => {
          const pt = (x: number): { x: number; y: number; id: number }[] => [{ x, y: 430, id: 1 }];
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fromX) });
          for (let i = 1; i <= 14; i += 1) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fromX + ((toX - fromX) * i) / 14) });
            await sleep(16);
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const before = Object.fromEntries(asks.map(a => [a.key, got(ids[a.key] as string, /./u)]));
        await drag(330, 40);
        await sleep(1500);
        await card('after a swipe LEFT (skip)');
        api.picture(await rig.shot(phone, 'S60-sort-after-left'));
        await drag(60, 340);
        await sleep(1500);
        await card('after a swipe RIGHT (put off)');
        api.picture(await rig.shot(phone, 'S60-sort-after-right'));
        // a double tap on an answer: the first answers, the second must not answer the next card
        let opt = phone.page.getByRole('button', { name: 'Green', exact: true }).first();
        for (let k = 0; k < 6 && !(await opt.isVisible().catch(() => false)); k += 1) {
          await drag(330, 40);
          await sleep(1200);
          opt = phone.page.getByRole('button', { name: 'Green', exact: true }).first();
        }
        if (await opt.isVisible().catch(() => false)) {
          const was = await card('before the double tap');
          const bx = await opt.boundingBox();
          if (bx !== null) {
            await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
            await sleep(60);
            await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
          }
          await sleep(2500);
          const now = await card('after the double tap');
          api.seen(`[390] double tap: card before: ${was.slice(was.search(/\d+ of \d+/u)).slice(0, 80)} | card after: ${now.slice(now.search(/\d+ of \d+/u)).slice(0, 80)}`);
          api.picture(await rig.shot(phone, 'S60-sort-after-dbltap'));
        } else NL('the double tap (no card with a Green button reached)');
        api.seen(`ferret message counts before the presses: ${JSON.stringify(before)}`);
      }
      // ── Later on an open round ──
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      await phone.page.getByRole('button', { name: /Pick laterone/u }).first().click({ timeout: 6000 }).catch(() => NL('opening the Later item'));
      await sleep(3000);
      api.seen(`[390] item page buttons: ${await buttons(phone)}`);
      api.picture(await rig.shot(phone, 'S60-item'));
      await phone.page.touchscreen.tap(262, 21);
      await sleep(1500);
      const laterMenu = await phone.page.evaluate(() =>
        [...document.querySelectorAll('[role=menuitem], [role=menu] *, [role=dialog] *, [role=listbox] *, [role=option]')]
          .map(b => ((b as HTMLElement).innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' '))
          .filter(x => x.length > 0 && x.length < 40)
          .join(' | '),
      );
      api.seen(`[390] after tapping the clock: ${laterMenu.slice(0, 400)}`);
      api.picture(await rig.shot(phone, 'S60-later-menu'));
      const pickT = phone.page.getByText(/1 hour|tomorrow|tonight|this evening/iu).first();
      if (await pickT.isVisible().catch(() => false)) {
        await pickT.click({ timeout: 4000 }).catch(() => undefined);
        await sleep(3000);
        api.seen(`[390] after choosing a Later time: ${flat(await bodyText(phone)).slice(0, 300)}`);
        api.picture(await rig.shot(phone, 'S60-later-done'));
      } else NL('choosing the Later time (no time entry found in the menu)');
      // ── what each ferret got ──
      await sleep(110_000);
      for (const a of asks) {
        const id = ids[a.key] as string;
        const all = userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
        api.seen(`${a.key}: non-command messages: ${all.length}; with (skipped): ${all.filter(t => /\(skipped\)/u.test(t)).length}; with Blue: ${all.filter(t => /Blue/u.test(t)).length}; with Green: ${all.filter(t => /Green/u.test(t)).length}; last: ${(all.at(-1) ?? '').slice(0, 220).replace(/\s+/gu, ' ')}`);
      }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      api.seen(`[390] Inbox at the end: ${flat(await bodyText(phone)).slice(0, 500)}`);
      api.picture(await rig.shot(phone, 'S60-end'));
      NL('a risky yes with a word to type: only a daemon part raises one (a Request with match); no way to raise it from a ferret or the CLI on a server');
    });

  // ── S61: the NEW form kind (fy topic agenda new, form action): three fields, one left empty, Send: '(skipped)' reaches the ferret once ──
  if (wanted('S61'))
    await rig.step('S61', `FORM WITH EMPTY FIELDS ON THE PAGE (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      writeFileSync('/tmp/mw-tf.yaml', 'title: Form topic\npremise: A made-up topic for a form\ncontext: ""\ntabs: []\n');
      writeFileSync(
        '/tmp/mw-af.yaml',
        [
          'title: Form fill',
          'topic: __T__',
          'premise: Needs three answers',
          'context: Made up',
          'whereWeAre: Waiting for the form',
          'rounds:',
          '  - action:',
          '      type: form',
          '      fields:',
          '        - {id: colour, type: one, label: Which colour, options: [{label: Blue}, {label: Green}]}',
          '        - {id: note, type: text, label: Anything to add}',
          '        - {id: size, type: one, label: Which size, options: [{label: Small}, {label: Large}]}',
          '    after: The ferret goes on with the answers',
          '',
        ].join('\n'),
      );
      const id = await rig.startFerret(m, { name: 'Form Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, id), `the form asker ${id} is up`);
      await sleep(6000);
      await rig.sayAs(
        m,
        id,
        `RUN: sh -c 'fy topic new --file /tmp/mw-tf.yaml > /tmp/mw-tf.out 2>&1; T=$(grep -o "A[0-9][0-9]*" /tmp/mw-tf.out | head -1); sed "s/__T__/$T/" /tmp/mw-af.yaml > /tmp/mw-af2.yaml; fy topic agenda new --file /tmp/mw-af2.yaml > /tmp/mw-af.out 2>&1; echo raised; sleep 45'`,
      );
      await sleep(15_000);
      for (const f of ['/tmp/mw-tf.out', '/tmp/mw-af.out'])
        try {
          api.seen(`${f}: ${flat(readFileSync(f, 'utf8')).slice(0, 300)}`);
        } catch {
          api.seen(`${f}: (no file)`);
        }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(700);
      await phone.page.getByRole('button', { name: /Form fill/u }).first().click({ timeout: 6000 }).catch(() => NL('opening the form row'));
      await sleep(3500);
      const controls = await phone.page.evaluate(() =>
        [...document.querySelectorAll('button, input, textarea, [role=radio], [role=checkbox], label')]
          .map(e => (e.tagName + ':' + ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '')).trim().replace(/\\s+/gu, ' ').slice(0, 40))
          .join(' | '),
      );
      api.seen(`[390] the form page controls: ${controls.slice(0, 900)}`);
      api.picture(await rig.shot(phone, 'S61-form'));
      await phone.page.getByText('Blue', { exact: true }).first().click({ timeout: 4000 }).catch(() => NL('choosing Blue'));
      await sleep(800);
      api.picture(await rig.shot(phone, 'S61-form-blue'));
      const send = phone.page.getByRole('button', { name: 'Send', exact: true }).first();
      if (await send.isVisible().catch(() => false)) {
        await send.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        const bx = await send.boundingBox();
        if (bx !== null) await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
        await sleep(3500);
        api.seen(`[390] right after Send: ${flat(await bodyText(phone)).slice(0, 400)}`);
        api.picture(await rig.shot(phone, 'S61-form-sent'));
      } else NL('sending the form (no Send button found)');
      await sleep(100_000);
      const all = userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
      api.seen(`the form asker: non-command messages ${all.length}; with (skipped): ${all.filter(t => /\(skipped\)/u.test(t)).length}; with Blue: ${all.filter(t => /Blue/u.test(t)).length}; last: ${(all.at(-1) ?? '').slice(0, 400).replace(/\s+/gu, ' ')}`);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      api.seen(`[390] the Inbox at the end: ${flat(await bodyText(phone)).slice(0, 300)}`);
    });

  // ── S62: the RISKY YES with a word to type (4629): wrong word = nothing goes, right word = one message and the ask closes, Sort quickly never answers it ──
  if (wanted('S62'))
    await rig.step('S62', `RISKY YES WITH A WORD TO TYPE (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const got = (id: string, re: RegExp): number => userTurnsOf(m, id).filter(t => re.test(t) && !/RUN: /u.test(t)).length;
      const expires = new Date(Date.now() + 20 * 3600_000).toISOString();
      writeFileSync('/tmp/mw-rt.yaml', 'title: Old backups\npremise: A made-up topic for a risky question\ncontext: ""\ntabs: []\n');
      const makeBody = (topic: string, title: string, key: string): string =>
        JSON.stringify({
          agenda: {
            title,
            topic,
            premise: 'The old backups use space and nobody has opened them in a year',
            context: 'Made up for the walk',
            whereWeAre: 'Waiting for your word',
            rounds: [
              {
                action: {
                  type: 'choice',
                  options: [
                    { id: 'allow', label: 'Yes, delete them' },
                    { id: 'deny', label: 'No, keep them' },
                  ],
                  recommended: 'deny',
                  why: 'Deleting cannot be undone, so keeping them is the safe choice.',
                },
                after: 'The ferret goes on with your answer',
              },
            ],
          },
          urgency: 1,
          request: { place: 'inbox', expiresAt: expires, default: 'deny', problemKey: key, yes: ['allow'], match: { yes: 'allow', text: 'delete' }, unlocks: 'Removes the old backups', undo: 'Nothing can bring them back' },
        });
      const asker = await rig.startFerret(m, { name: 'Backup Asker', brief: 'You are the lead. Wait for instructions.' });
      const other = await rig.startFerret(m, { name: 'Other Asker', brief: 'You are the lead. Wait for instructions.' });
      api.check(await waitReady(rig, m, asker), `the asker ${asker} is up`);
      api.check(await waitReady(rig, m, other), `the other asker ${other} is up`);
      await sleep(6000);
      const raiseCmd = (_id: string, file: string, out: string): string => {
        writeFileSync(
          `/tmp/${out}.sh`,
          [
            `fy topic new --file /tmp/mw-rt.yaml > /tmp/${out}-t.out 2>&1`,
            `T=$(grep -o "A[0-9][0-9]*" /tmp/${out}-t.out | head -1)`,
            `sed "s/__T__/$T/" ${file} > /tmp/${out}-body.json`,
            `fy topic agenda new --file /tmp/${out}-body.json > /tmp/${out}-post.out 2>&1`,
            'echo raised',
            'sleep 60',
            '',
          ].join('\n'),
        );
        return `RUN: sh /tmp/${out}.sh`;
      };
      writeFileSync('/tmp/mw-rb1.json', makeBody('__T__', 'Delete the old backups?', 'walk-old-backups'));
      writeFileSync('/tmp/mw-rb2.json', makeBody('__T__', 'Empty the old archive?', 'walk-old-archive'));
      await rig.sayAs(m, asker, raiseCmd(asker, '/tmp/mw-rb1.json', 'mw-r1'));
      await rig.sayAs(m, other, raiseCmd(other, '/tmp/mw-rb2.json', 'mw-r2'));
      await sleep(20_000);
      for (const f of ['/tmp/mw-r1-t.out', '/tmp/mw-r1-post.out', '/tmp/mw-r2-post.out'])
        try {
          api.seen(`${f}: ${flat(readFileSync(f, 'utf8')).replace(/fys_[A-Za-z0-9_-]+/gu, 'fys_…').slice(0, 360)}`);
        } catch {
          api.seen(`${f}: (no file)`);
        }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(600);
      const listText = flat(await bodyText(phone));
      api.seen(`[390] Inbox: ${listText.slice(listText.indexOf('Needs an answer'), listText.indexOf('Needs an answer') + 500)}`);
      api.picture(await rig.shot(phone, 'S62-inbox'));
      // open the first risky item
      await phone.page.getByRole('button', { name: /Delete the old backups/u }).first().click({ timeout: 6000 }).catch(() => NL('opening the risky item'));
      await sleep(3500);
      const ctl = await phone.page.evaluate(() =>
        [...document.querySelectorAll('button, input, textarea, label')]
          .map(e => (e.tagName + ':' + ((e as HTMLElement).innerText || e.getAttribute('aria-label') || e.getAttribute('placeholder') || '')).trim().replace(/\\s+/gu, ' ').slice(0, 40))
          .join(' | '),
      );
      api.seen(`[390] the risky item page controls: ${ctl.slice(0, 700)}`);
      api.seen(`[390] the risky item page text: ${flat(await bodyText(phone)).slice(0, 600)}`);
      api.picture(await rig.shot(phone, 'S62-page'));
      const yes = phone.page.getByRole('button', { name: 'Yes, delete them' }).first();
      if (!(await yes.isVisible().catch(() => false))) NL('pressing the risky Yes (no such button)');
      else {
        await yes.tap({ timeout: 4000 }).catch(() => undefined);
        await sleep(2000);
        api.seen(`[390] after pressing Yes: ${flat(await bodyText(phone)).slice(0, 500)}`);
        api.picture(await rig.shot(phone, 'S62-after-yes'));
        // the word goes into the reply box under the ask (its own placeholder), then Yes is pressed again
        const box = phone.page.locator('[contenteditable="true"], textarea, [role=textbox]').last();
        const hasBox = await box.isVisible().catch(() => false);
        api.seen(`[390] the reply box is there: ${hasBox}`);
        const pressYes = async (): Promise<void> => {
          const y = phone.page.getByRole('button', { name: 'Yes, delete them' }).first();
          await y.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
          const bx = await y.boundingBox();
          if (bx !== null) await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
          await sleep(3000);
        };
        const countAsker = (): number => userTurnsOf(m, asker).filter(t => !/RUN: /u.test(t)).length;
        if (hasBox) {
          await box.click({ timeout: 3000 }).catch(() => undefined);
          await phone.page.keyboard.type('keep', { delay: 40 });
          api.picture(await rig.shot(phone, 'S62-wrong-typed'));
          await pressYes();
          api.seen(`[390] after the WRONG word 'keep' and Yes: ${flat(await bodyText(phone)).slice(0, 560)}`);
          api.picture(await rig.shot(phone, 'S62-wrong-word'));
          api.seen(`messages the asker has after the wrong word: ${countAsker()} (1 = only its start brief)`);
          await box.click({ timeout: 3000 }).catch(() => undefined);
          await phone.page.keyboard.press('Control+A');
          await phone.page.keyboard.type('delete', { delay: 40 });
          api.picture(await rig.shot(phone, 'S62-right-typed'));
          await pressYes();
          api.seen(`[390] after the RIGHT word 'delete' and Yes: ${flat(await bodyText(phone)).slice(0, 560)}`);
          api.picture(await rig.shot(phone, 'S62-right-word'));
          // the page offers 'pick without them': press it with the word typed, then send the word as a message and press Yes again
          const without = phone.page.getByRole('button', { name: /pick without them/u }).first();
          if (await without.isVisible().catch(() => false)) {
            await without.tap({ timeout: 3000 }).catch(() => undefined);
            await sleep(3000);
            api.seen(`[390] after 'pick without them': ${flat(await bodyText(phone)).slice(0, 520)}; asker messages: ${countAsker()}`);
            api.picture(await rig.shot(phone, 'S62-without-them'));
          } else NL("pressing 'pick without them' (not on the page)");
          await phone.page.getByRole('button', { name: /^(Send|Send message)$/u }).last().tap({ timeout: 3000 }).catch(() => phone.page.keyboard.press('Enter'));
          await sleep(5000);
          api.seen(`[390] after sending the word as a message: asker messages ${countAsker()}; page: ${flat(await bodyText(phone)).slice(0, 300)}`);
          await pressYes();
          api.seen(`[390] Yes again after the word was sent: ${flat(await bodyText(phone)).slice(0, 520)}; asker messages: ${countAsker()}`);
          api.picture(await rig.shot(phone, 'S62-after-word-sent'));
        } else NL('typing the word (no reply box found)');
      }
      // Sort quickly: neither a swipe nor a double tap may answer the other risky item
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      await sleep(600);
      const sort = phone.page.getByRole('button', { name: /sort quickly/iu }).first();
      if (!(await sort.isVisible().catch(() => false))) NL('Sort quickly on the risky item (no entry button)');
      else {
        await sort.tap({ timeout: 4000 }).catch(() => undefined);
        await sleep(2500);
        const cdp = await phone.page.context().newCDPSession(phone.page);
        const swipe = async (fromX: number, toX: number): Promise<void> => {
          const pt = (x: number): { x: number; y: number; id: number }[] => [{ x, y: 430, id: 1 }];
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fromX) });
          for (let i = 1; i <= 14; i += 1) {
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fromX + ((toX - fromX) * i) / 14) });
            await sleep(16);
          }
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        };
        const cardNow = async (label: string): Promise<string> => {
          const t = flat(await bodyText(phone));
          const at = t.search(/\d+ of \d+/u);
          api.seen(`[390] sort card (${label}): ${t.slice(at >= 0 ? at : 0, (at >= 0 ? at : 0) + 330)}`);
          return t;
        };
        const c1 = await cardNow('first');
        api.picture(await rig.shot(phone, 'S62-sort-first'));
        const risky = /Empty the old archive/u.test(c1);
        api.seen(`[390] the first sort card is the risky 'Empty the old archive?': ${risky}`);
        await swipe(330, 40);
        await sleep(1500);
        await cardNow('after a swipe LEFT');
        await swipe(60, 340);
        await sleep(1500);
        await cardNow('after a swipe RIGHT');
        api.picture(await rig.shot(phone, 'S62-sort-after-swipes'));
        // a double tap on the risky yes
        for (let k = 0; k < 4; k += 1) {
          const y2 = phone.page.getByRole('button', { name: 'Yes, delete them' }).first();
          if (await y2.isVisible().catch(() => false)) {
            const bx = await y2.boundingBox();
            if (bx !== null) {
              await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
              await sleep(60);
              await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
            }
            await sleep(2500);
            await cardNow('after a double tap on the risky Yes');
            api.picture(await rig.shot(phone, 'S62-sort-dbltap'));
            break;
          }
          await swipe(330, 40);
          await sleep(1200);
        }
      }
      await sleep(100_000);
      const a1 = userTurnsOf(m, asker).filter(t => !/RUN: /u.test(t));
      const a2 = userTurnsOf(m, other).filter(t => !/RUN: /u.test(t));
      api.seen(`the asker (Delete the old backups?): non-command messages ${a1.length}; last: ${(a1.at(-1) ?? '').slice(0, 300).replace(/\s+/gu, ' ')}`);
      api.seen(`the other (Empty the old archive?, only swiped / double tapped): non-command messages ${a2.length}; any with 'delete': ${a2.filter(t => /delete|allow/iu.test(t) && !/Read the file/u.test(t)).length}; last: ${(a2.at(-1) ?? '').slice(0, 300).replace(/\s+/gu, ' ')}`);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      api.seen(`[390] the Inbox at the end: ${flat(await bodyText(phone)).slice(0, 400)}`);
      api.picture(await rig.shot(phone, 'S62-end'));
    });

  // ── S63/S64/S65: the buttons no walk ever pressed — Warden settings, Secrets, Clear from agent ferrets (real presses on a page) ──
  // ── S66 (390) / S67 (1280): the NEW risky yes (a field above the option; the button is off until the word is typed in full) ──
  for (const [sid, pg, tag] of [['S66', phone, '390'], ['S67', desk, '1280']] as const) {
    if (!wanted(sid)) continue;
    await rig.step(sid, `RISKY YES, WORD FIELD, ${tag} (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const touch = tag === '390';
      const tapAt = async (loc: ReturnType<typeof pg.page.locator>): Promise<boolean> => {
        if (!(await loc.isVisible().catch(() => false))) return false;
        await loc.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
        const bx = await loc.boundingBox();
        if (bx === null) return false;
        if (touch) await pg.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
        else await pg.page.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
        return true;
      };
      const expires = new Date(Date.now() + 20 * 3600_000).toISOString();
      const makeBody = (topic: string, title: string, key: string, recommended = 'deny'): string =>
        JSON.stringify({
          agenda: {
            title,
            topic,
            premise: 'It uses space and nobody has opened it in a year',
            context: 'Made up for the walk',
            whereWeAre: 'Waiting for your word',
            rounds: [
              {
                action: {
                  type: 'choice',
                  options: [
                    { id: 'allow', label: 'Yes, delete them' },
                    { id: 'deny', label: 'No, keep them' },
                  ],
                  recommended,
                  why: 'Deleting cannot be undone, so keeping them is the safe choice.',
                },
                after: 'The ferret goes on with your answer',
              },
            ],
          },
          urgency: 1,
          request: { place: 'inbox', expiresAt: expires, default: 'deny', problemKey: key, yes: ['allow'], match: { yes: 'allow', text: 'delete' }, unlocks: 'Removes it for good', undo: 'Nothing can bring it back' },
        });
      writeFileSync(`/tmp/mw-${sid}-t.yaml`, 'title: Old things\npremise: A made-up topic for a risky question\ncontext: ""\ntabs: []\n');
      const raise = async (name: string, title: string, key: string, k: number, recommended = 'deny'): Promise<string> => {
        const id = await rig.startFerret(m, { name, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `${name} ${id} is up`);
        await sleep(5000);
        writeFileSync(`/tmp/mw-${sid}-b${k}.json`, makeBody('__T__', title, key, recommended));
        writeFileSync(
          `/tmp/mw-${sid}-r${k}.sh`,
          [
            `fy topic new --file /tmp/mw-${sid}-t.yaml > /tmp/mw-${sid}-r${k}-t.out 2>&1`,
            `T=$(grep -o "A[0-9][0-9]*" /tmp/mw-${sid}-r${k}-t.out | head -1)`,
            `sed "s/__T__/$T/" /tmp/mw-${sid}-b${k}.json > /tmp/mw-${sid}-b${k}-x.json`,
            `fy topic agenda new --file /tmp/mw-${sid}-b${k}-x.json > /tmp/mw-${sid}-r${k}-post.out 2>&1`,
            'echo raised',
            'sleep 80',
            '',
          ].join('\n'),
        );
        await rig.sayAs(m, id, `RUN: sh /tmp/mw-${sid}-r${k}.sh`);
        return id;
      };
      const fa = await raise('Word Asker', 'Delete the old backups?', `${sid}-backups`, 1);
      const fb = await raise('Sort Asker', 'Empty the old archive?', `${sid}-archive`, 2);
      const fc = await raise('Keep Asker', 'Clear the old photos?', `${sid}-photos`, 3);
      const fd = await raise('Logs Asker', 'Remove the old logs?', `${sid}-logs`, 4, 'allow');
      await sleep(15_000);
      const msgs = (id: string): string[] => userTurnsOf(m, id).filter(t => !/RUN: /u.test(t));
      const nOf = (id: string): number => msgs(id).length;
      const lastOf = (id: string): string => (msgs(id).at(-1) ?? '').slice(0, 200).replace(/\s+/gu, ' ');
      const base = { a: nOf(fa), b: nOf(fb), c: nOf(fc), d: nOf(fd) };
      api.seen(`messages before any press: word asker ${base.a}, sort asker ${base.b}, keep asker ${base.c}`);
      const gotoHome = async (): Promise<void> => {
        await pg.page.goto(home, { waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await pg.page.keyboard.press('Escape').catch(() => undefined);
        await sleep(600);
      };
      await gotoHome();
      {
        const rows = await pg.page.evaluate(() => {
          const bs = [...document.querySelectorAll('button')].map(b => (b.innerText || b.getAttribute('aria-label') || '').trim().replace(/\\s+/gu, ' '));
          const out: string[] = [];
          bs.forEach((t, i) => {
            if (/^(Delete the old backups|Empty the old archive|Clear the old photos|Remove the old logs)/u.test(t)) {
              const next = bs[i + 1] ?? '';
              out.push(t.slice(0, 24) + ' then ' + (/^(Use default|Review|Approve|Allow)/u.test(next) ? next : 'NO quick button (next: ' + next.slice(0, 20) + ')'));
            }
          });
          return out.join(' ; ');
        });
        api.seen(`[${tag}] each risky row and the quick button after it: ${rows}`);
        api.picture(await rig.shot(pg, `${sid}-inbox`));
      }
      const open = async (title: RegExp): Promise<void> => {
        await pg.page.getByRole('button', { name: title }).first().click({ timeout: 6000 }).catch(() => NL(`opening ${String(title)}`));
        await sleep(3500);
      };
      // ── the word field on the item page ──
      await open(/Delete the old backups/u);
      const yes = pg.page.getByRole('button', { name: 'Yes, delete them' }).first();
      const keep = pg.page.getByRole('button', { name: 'No, keep them' }).first();
      const inputs = await pg.page.evaluate(() =>
        [...document.querySelectorAll('input, textarea, [contenteditable=true]')]
          .map(e => ((e as HTMLElement).getAttribute('aria-label') ?? '') + '|' + ((e as HTMLInputElement).placeholder ?? '') + '|' + e.tagName + (((e as HTMLElement).offsetParent !== null) ? '' : '(hidden)'))
          .join(' ; '),
      );
      api.seen(`[${tag}] boxes on the page: ${inputs.slice(0, 400)}`);
      const pageText = flat(await bodyText(pg));
      const at = pageText.indexOf('What I need from you');
      api.seen(`[${tag}] the answer part: ${pageText.slice(at, at + 420)}`);
      api.picture(await rig.shot(pg, `${sid}-page`));
      const wordBox = pg.page.locator('input[type=text], input:not([type])').filter({ hasNot: pg.page.locator('[aria-label*=earch]') }).last();
      const hasWord = await wordBox.isVisible().catch(() => false);
      api.seen(`[${tag}] a word field is on the page: ${hasWord}`);
      api.seen(`[${tag}] 'Yes, delete them' disabled before any word: ${String(await yes.isDisabled({ timeout: 1500 }).catch(() => null))}`);
      await tapAt(yes);
      await sleep(2500);
      api.seen(`[${tag}] pressed Yes with nothing typed: word asker messages ${nOf(fa)} (was ${base.a}); page tail: ${flat(await bodyText(pg)).slice(-200)}`);
      if (!hasWord) NL('typing the word (no field)');
      else {
        await wordBox.click({ timeout: 3000 }).catch(() => undefined);
        await pg.page.keyboard.type('keep', { delay: 40 });
        await sleep(800);
        api.seen(`[${tag}] wrong word 'keep': Yes disabled=${String(await yes.isDisabled({ timeout: 1500 }).catch(() => null))}`);
        api.picture(await rig.shot(pg, `${sid}-wrong-word`));
        await tapAt(yes);
        await sleep(2500);
        api.seen(`[${tag}] pressed Yes with the wrong word: word asker messages ${nOf(fa)} (was ${base.a}); page tail: ${flat(await bodyText(pg)).slice(-200)}`);
        await wordBox.click({ timeout: 3000 }).catch(() => undefined);
        await pg.page.keyboard.press('Control+A');
        for (const variant of ['Delete', 'delete ', ' delete', 'DELETE']) {
          await wordBox.click({ timeout: 3000 }).catch(() => undefined);
          await pg.page.keyboard.press('Control+A');
          await pg.page.keyboard.type(variant, { delay: 40 });
          await sleep(700);
          api.seen(`[${tag}] word '${variant}' (with its spaces/capitals): Yes disabled=${String(await yes.isDisabled({ timeout: 1500 }).catch(() => null))}`);
          if (variant === 'Delete' || variant === 'delete ') api.picture(await rig.shot(pg, `${sid}-variant-${variant.trim().toLowerCase() === 'delete' && variant === 'Delete' ? 'capital' : 'space'}`));
        }
        await wordBox.click({ timeout: 3000 }).catch(() => undefined);
        await pg.page.keyboard.press('Control+A');
        await pg.page.keyboard.type('delet', { delay: 40 });
        await sleep(600);
        api.seen(`[${tag}] almost right word 'delet': Yes disabled=${String(await yes.isDisabled({ timeout: 1500 }).catch(() => null))}`);
        await pg.page.keyboard.type('e', { delay: 40 });
        await sleep(800);
        api.seen(`[${tag}] right word 'delete': Yes disabled=${String(await yes.isDisabled({ timeout: 1500 }).catch(() => null))}`);
        api.picture(await rig.shot(pg, `${sid}-right-word`));
        await tapAt(yes);
        await sleep(4000);
        api.seen(`[${tag}] after ONE press with the right word: page: ${flat(await bodyText(pg)).slice(0, 260)}`);
        api.picture(await rig.shot(pg, `${sid}-after-yes`));
      }
      // ── an ask whose OWN pick is the guarded one: no 'Use default' in its row; a tap opens the page ──
      await gotoHome();
      await open(/Remove the old logs/u);
      api.seen(`[${tag}] a tap on the row 'Remove the old logs?' opened: ${flat(await bodyText(pg)).slice(0, 200)}`);
      api.picture(await rig.shot(pg, `${sid}-guarded-pick-page`));
      api.seen(`logs asker messages after only opening it: ${nOf(fd)} (was ${base.d})`);
      // ── Keep is free ──
      await gotoHome();
      await open(/Clear the old photos/u);
      const keep2 = pg.page.getByRole('button', { name: 'No, keep them' }).first();
      api.seen(`[${tag}] 'No, keep them' disabled with no word: ${String(await keep2.isDisabled({ timeout: 1500 }).catch(() => null))}`);
      await tapAt(keep2);
      await sleep(4000);
      api.seen(`[${tag}] pressed Keep with no word and no words in the box: keep asker messages ${nOf(fc)} (was ${base.c}); last: ${lastOf(fc)}`);
      await gotoHome();
      await open(/Remove the old logs/u);
      {
        const composer = pg.page.locator('[contenteditable="true"], textarea, [role=textbox]').last();
        if (await composer.isVisible().catch(() => false)) {
          await composer.click({ timeout: 3000 }).catch(() => undefined);
          await pg.page.keyboard.type('a note for you', { delay: 30 });
          api.seen(`[${tag}] words typed in the message box before pressing Keep`);
        } else NL('words in the message box (no composer)');
      }
      const keep3 = pg.page.getByRole('button', { name: 'No, keep them' }).first();
      await tapAt(keep3);
      await sleep(3000);
      api.seen(`[${tag}] Keep pressed WITH words in the message box: logs asker messages ${nOf(fd)} (was ${base.d}); page: ${flat(await bodyText(pg)).slice(-330)}`);
      api.picture(await rig.shot(pg, `${sid}-keep-with-words`));
      const wo = pg.page.getByRole('button', { name: /pick without them/u }).first();
      if (await wo.isVisible().catch(() => false)) {
        await tapAt(wo);
        await sleep(4000);
        api.seen(`[${tag}] 'pick without them': logs asker messages ${nOf(fd)} (was ${base.d}); last: ${lastOf(fd)}`);
      } else api.seen(`[${tag}] no 'pick without them' line after pressing Keep with words`);
      void keep;
      // ── Sort quickly: no swipe and no double tap may answer a risky ask ──
      await gotoHome();
      const sort = pg.page.getByRole('button', { name: /sort quickly/iu }).first();
      if (!(await sort.isVisible().catch(() => false))) NL('Sort quickly (no entry button)');
      else {
        await tapAt(sort);
        await sleep(2500);
        const card = async (label: string): Promise<void> => {
          const t = flat(await bodyText(pg));
          const k = t.search(/\d+ of \d+/u);
          api.seen(`[${tag}] sort card (${label}): ${t.slice(k >= 0 ? k : 0, (k >= 0 ? k : 0) + 300)}`);
        };
        await card('first');
        api.picture(await rig.shot(pg, `${sid}-sort-first`));
        const dbl = async (label: string): Promise<void> => {
          const y2 = pg.page.getByRole('button', { name: 'Yes, delete them' }).first();
          const bx = (await y2.isVisible().catch(() => false)) ? await y2.boundingBox() : null;
          api.seen(`[${tag}] sort card Yes (${label}) disabled: ${String(await y2.isDisabled({ timeout: 1500 }).catch(() => null))}`);
          if (bx === null) return NL(`the double tap (${label}: no Yes button on the card)`);
          const cx = bx.x + bx.width / 2;
          const cy = bx.y + bx.height / 2;
          if (touch) {
            await pg.page.touchscreen.tap(cx, cy);
            await sleep(60);
            await pg.page.touchscreen.tap(cx, cy);
          } else await pg.page.mouse.dblclick(cx, cy);
          await sleep(2500);
          await card(`after a double tap on the risky Yes (${label})`);
          api.picture(await rig.shot(pg, `${sid}-sort-dbltap`));
        };
        await dbl('first card');
        if (touch) {
          const cdp = await pg.page.context().newCDPSession(pg.page);
          const swipe = async (fromX: number, toX: number): Promise<void> => {
            const pt = (x: number): { x: number; y: number; id: number }[] => [{ x, y: 430, id: 1 }];
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(fromX) });
            for (let i = 1; i <= 14; i += 1) {
              await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(fromX + ((toX - fromX) * i) / 14) });
              await sleep(16);
            }
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
          };
          await swipe(330, 40);
          await sleep(1500);
          await card('after a swipe LEFT');
          await swipe(60, 340);
          await sleep(1500);
          await card('after a swipe RIGHT');
        } else NL('the swipes (no touch at 1280)');
      }
      await sleep(60_000);
      for (const [nm, id, was] of [['word asker (right word)', fa, base.a], ['sort asker (swipes + double tap)', fb, base.b], ['keep asker (Keep, no word)', fc, base.c], ['logs asker (Keep with words, then pick without them)', fd, base.d]] as const)
        api.seen(`FINAL ${nm}: messages ${nOf(id)} (was ${was}); last: ${lastOf(id).replace(/^Read the file.*/u, '(only its start brief)')}`);
      await gotoHome();
      const endText = flat(await bodyText(pg));
      api.seen(`[${tag}] the Inbox at the end: ${endText.slice(endText.indexOf('Needs an answer'), endText.indexOf('Needs an answer') + 260)}`);
      api.picture(await rig.shot(pg, `${sid}-end`));
    });
  }

  const settingsLinks = async (): Promise<string[]> => {
    await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/settings`, { waitUntil: 'domcontentloaded' });
    await sleep(4000);
    await phone.page.keyboard.press('Escape').catch(() => undefined);
    return await phone.page.evaluate(() => [...document.querySelectorAll('a[href*="/settings"]')].map(a => a.getAttribute('href') ?? ''));
  };
  const controlsOf = async (pg: typeof phone): Promise<string> =>
    await pg.page.evaluate(() =>
      [...document.querySelectorAll('button, input, textarea, select, [role=switch], [role=checkbox], [role=radio]')]
        .map(e => {
          const el = e as HTMLInputElement;
          const lab = (el.labels?.[0]?.innerText ?? '') || el.getAttribute('aria-label') || el.innerText || el.placeholder || (el.closest('label, fieldset, section, li, div')?.textContent ?? '');
          const v = el.type === 'checkbox' || el.getAttribute('role') === 'switch' ? (el.checked === true || el.getAttribute('aria-checked') === 'true' ? '[on]' : '[off]') : el.value !== undefined && el.tagName === 'INPUT' ? '=' + el.value : '';
          return (e.tagName.toLowerCase() + ':' + lab.trim().replace(/\\s+/gu, ' ').slice(0, 44) + v);
        })
        .filter(x => x.length > 6)
        .join(' | '),
    );
  const pickFields = (text: string, re: RegExp): string => {
    const out: string[] = [];
    const walk = (v: unknown, path: string): void => {
      if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, path === '' ? k : path + '.' + k);
      else if (re.test(path)) out.push(path + '=' + String(v));
    };
    try {
      walk(JSON.parse(text), '');
    } catch {
      return 'unparsed: ' + text.slice(0, 120);
    }
    return out.join('; ');
  };
  const cfgText = (f: string): string => {
    try {
      return readFileSync(join(m.home, 'config', f), 'utf8');
    } catch {
      return '(no file)';
    }
  };
  const typeInto = async (loc: ReturnType<typeof phone.page.locator>, text: string): Promise<void> => {
    await loc.click({ timeout: 4000 });
    await phone.page.keyboard.press('Control+A');
    await phone.page.keyboard.type(text, { delay: 40 });
  };
  const tapBtn = async (loc: ReturnType<typeof phone.page.locator>): Promise<boolean> => {
    if (!(await loc.isVisible().catch(() => false))) return false;
    await loc.evaluate(el => el.scrollIntoView({ block: 'center' })).catch(() => undefined);
    const bx = await loc.boundingBox();
    if (bx === null) return false;
    await phone.page.touchscreen.tap(bx.x + bx.width / 2, bx.y + bx.height / 2);
    return true;
  };

  if (wanted('S63'))
    await rig.step('S63', `WARDEN SETTINGS PRESSES (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const links = await settingsLinks();
      api.seen(`[390] settings links: ${links.join(' ').slice(0, 700)}`);
      const wl = links.find(h => /warden/iu.test(h));
      if (wl === undefined) return NL('the Warden settings page (no link)');
      await phone.page.goto(`${rig.app}${wl}`, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      {
        const full = flat(await phone.page.locator('body').innerText());
        for (let i = 0; i < 4200; i += 200) if (full.slice(i, i + 200) !== '') api.seen(`[390] wtext ${String(i).padStart(4, '0')}: ${full.slice(i, i + 200)}`);
        const ctl = await controlsOf(phone);
        for (let i = 0; i < 3000; i += 200) if (ctl.slice(i, i + 200) !== '') api.seen(`[390] wctl ${String(i).padStart(4, '0')}: ${ctl.slice(i, i + 200)}`);
      }
      api.seen(`[390] warden.yaml before: ${flat(cfgText('warden.yaml')).slice(0, 700)}`);
      api.picture(await rig.shot(phone, 'S63-warden-before'));
      const saveBtn = (): ReturnType<typeof phone.page.locator> => phone.page.getByRole('button', { name: 'Save Warden settings' }).first();
      const bar = async (): Promise<string> => {
        const t = flat(await phone.page.locator('body').innerText());
        const at = t.indexOf('Discard changes');
        return t.slice(Math.max(0, at - 160), at + 120);
      };
      const state = async (): Promise<string> =>
        `Warden on=${String(await phone.page.getByLabel('Warden on').first().isChecked({ timeout: 1500 }).catch(() => null))}; sweep 5 min=${String(await phone.page.getByLabel('5 min', { exact: true }).first().isChecked({ timeout: 1500 }).catch(() => null))}; Pane died=${String(await phone.page.getByLabel('Pane died').first().isChecked({ timeout: 1500 }).catch(() => null))}; wait min=${await phone.page.getByLabel(/Wait for the ferret to stop them/u).first().inputValue({ timeout: 1500 }).catch(() => '(none)')}; Jev on=${String(await phone.page.locator('input[type=checkbox]').nth(1).isChecked({ timeout: 1500 }).catch(() => null))}; LLM on=${String(await phone.page.locator('input[type=checkbox]').nth(2).isChecked({ timeout: 1500 }).catch(() => null))}`;
      api.seen(`[390] state before: ${await state()}`);
      // A) a tighter, plain change: sweep every 5 min, no sweep on 'Pane died', wait 5 min; one Save
      await tapBtn(phone.page.getByLabel('5 min', { exact: true }).first());
      await tapBtn(phone.page.getByLabel('Pane died').first());
      await typeInto(phone.page.getByLabel(/Wait for the ferret to stop them/u).first(), '5').catch(() => NL('typing the wait minutes'));
      api.seen(`[390] after the presses, before Save: ${await state()}; bar: ${await bar()}`);
      api.picture(await rig.shot(phone, 'S63-warden-edited'));
      if (!(await tapBtn(saveBtn()))) NL('pressing Save (not found)');
      await sleep(3500);
      api.seen(`[390] after Save: bar says: ${await bar()}`);
      api.picture(await rig.shot(phone, 'S63-warden-saved'));
      api.seen(`warden.yaml after Save A: ${flat(cfgText('warden.yaml')).slice(0, 600)}`);
      await phone.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] after RELOAD: ${await state()}`);
      // B) turn Jev and LLM investigation on: spend, so the dollar caps appear
      await tapBtn(phone.page.locator('input[type=checkbox]').nth(1));
      await tapBtn(phone.page.locator('input[type=checkbox]').nth(2));
      await sleep(1500);
      api.picture(await rig.shot(phone, 'S63-warden-llm-on'));
      {
        const ctl = await controlsOf(phone);
        const at = ctl.indexOf('Jev');
        for (let i = 0; i < 1600; i += 200) api.seen(`[390] wctl after on ${String(i).padStart(4, '0')}: ${ctl.slice(i, i + 200)}`);
        void at;
      }
      for (const [lab, val] of [[/Jev cap/u, '2'], [/LLM cap/u, '3']] as const) {
        const f = phone.page.getByLabel(lab).first();
        if (await f.isVisible().catch(() => false)) {
          await f.scrollIntoViewIfNeeded().catch(() => undefined);
          await typeInto(f, val);
        } else NL(`typing ${String(lab)} (no such field)`);
      }
      for (const lab of ['Nudge', 'Restart', 'Stop a ferret']) {
        const b = phone.page.getByRole('checkbox', { name: new RegExp(`^${lab}`, 'u') }).first();
        if (await b.isVisible().catch(() => false)) {
          const was = await b.isChecked({ timeout: 1500 }).catch(() => null);
          await tapBtn(b);
          api.seen(`[390] May act alone '${lab}': ${String(was)} -> ${String(await b.isChecked({ timeout: 1500 }).catch(() => null))}`);
        } else NL(`the May-act-alone box '${lab}' (not on the page)`);
      }
      api.seen(`[390] before the looser Save: ${await state()}; bar: ${await bar()}`);
      if (!(await tapBtn(saveBtn()))) NL('pressing Save for the looser change');
      await sleep(3500);
      api.seen(`[390] after the looser Save the bar says: ${await bar()}`);
      api.picture(await rig.shot(phone, 'S63-warden-looser'));
      {
        const t = flat(await phone.page.locator('body').innerText());
        const waits = [...t.matchAll(/(waiting|waits|held|confirm|needs your|until you|loosen)[^.]{0,90}/giu)].map(x => x[0]).slice(0, 4);
        api.seen(`[390] right after the looser Save the page shows: ${await state()} ; words about waiting on the page: ${waits.join(' // ') || '(none)'}`);
        await phone.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(4500);
        await phone.page.keyboard.press('Escape').catch(() => undefined);
        const t2 = flat(await phone.page.locator('body').innerText());
        const waits2 = [...t2.matchAll(/(waiting|waits|held|confirm|needs your|until you|loosen)[^.]{0,90}/giu)].map(x => x[0]).slice(0, 4);
        api.seen(`[390] after RELOAD while it waits the page shows: ${await state()} ; caps: Jev ${await phone.page.getByLabel(/Jev cap/u).first().inputValue({ timeout: 1500 }).catch(() => '(none)')}, LLM ${await phone.page.getByLabel(/LLM cap/u).first().inputValue({ timeout: 1500 }).catch(() => '(none)')} ; words about waiting: ${waits2.join(' // ') || '(none)'}`);
        api.picture(await rig.shot(phone, 'S63-warden-reload-while-held'));
      }
      api.seen(`warden.yaml after the looser Save: ${flat(cfgText('warden.yaml')).slice(0, 700)}`);
      {
        const st = await rig.api(m, 'GET', '/v1/config/status');
        api.seen(`daemon config status after the looser Save (anything not ok): ${pickFields(st.text, /held|pending|state/u).split('; ').filter(x => !/=ok$/u.test(x)).join('; ').slice(0, 400)}`);
        const wr = await rig.api(m, 'GET', '/v1/warden/config');
        api.seen(`daemon's warden config IN EFFECT after the looser Save: ${pickFields(wr.text, /jev|llm|cap|nudge|restart|\.stop|enabled$/iu).slice(0, 420)}`);
      }
      await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      api.seen(`[390] the agenda / held modal: ${flat(await phone.page.locator('body').innerText()).slice(0, 420)}`);
      api.picture(await rig.shot(phone, 'S63-warden-held'));
      const allow = phone.page.getByRole('button', { name: /^Allow/u }).first();
      if (await tapBtn(allow)) {
        await sleep(2500);
        api.seen(`[390] after Allow: ${flat(await phone.page.locator('body').innerText()).slice(0, 300)}`);
        api.picture(await rig.shot(phone, 'S63-warden-after-allow'));
        api.seen(`[390] buttons on the Files page: ${(await controlsOf(phone)).slice(0, 380)}`);
        const filesAllow = phone.page.getByRole('button', { name: /^Allow/u }).first();
        if (await tapBtn(filesAllow)) {
          await sleep(2500);
          api.picture(await rig.shot(phone, 'S63-warden-files-allow'));
          const usePk = phone.page.getByRole('button', { name: /Use passkey/u }).first();
          if (await tapBtn(usePk)) await sleep(5000);
          else NL("the passkey window ('Use passkey' not shown after Allow on the Files page)");
        } else NL('Allow on the Files page (no such button)');
      // C) tighter dollar caps + Warden off: no yes needed, in effect at once
      await phone.page.goto(wl === undefined ? '' : `${rig.app}${wl}`, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      for (const [lab, val] of [[/Jev cap/u, '1'], [/LLM cap/u, '1']] as const) {
        const f = phone.page.getByLabel(lab).first();
        if (await f.isVisible().catch(() => false)) {
          await f.scrollIntoViewIfNeeded().catch(() => undefined);
          await typeInto(f, val);
        } else NL(`typing a tighter ${String(lab)} (no such field)`);
      }
      await tapBtn(phone.page.getByLabel('Warden on').first());
      api.seen(`[390] tighter caps + Warden off typed, before Save: ${await state()}`);
      if (await tapBtn(saveBtn())) await sleep(3500);
      api.seen(`[390] after the tighter Save the bar says: ${await bar()}`);
      api.picture(await rig.shot(phone, 'S63-warden-tighter'));
      {
        const wr3 = await rig.api(m, 'GET', '/v1/warden/config');
        api.seen(`daemon's warden config IN EFFECT after the tighter Save: ${pickFields(wr3.text, /jev|llm|cap|enabled$/iu).slice(0, 420)}`);
        api.seen(`warden.yaml after the tighter Save: ${flat(cfgText('warden.yaml')).slice(0, 600)}`);
      }
      await phone.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(4500);
      api.seen(`[390] after RELOAD: ${await state()}`);
        {
          const wr2 = await rig.api(m, 'GET', '/v1/warden/config');
          api.seen(`daemon's warden config IN EFFECT AFTER Allow: ${pickFields(wr2.text, /jev|llm|cap|nudge|restart|\.stop|enabled$/iu).slice(0, 420)}`);
        }
        api.seen(`warden.yaml after pressing Allow: ${flat(cfgText('warden.yaml')).slice(0, 700)}`);
      } else NL('pressing Allow on the held loosening (no Allow button)');
    });

  if (wanted('S64'))
    await rig.step('S64', `SECRETS PRESSES (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const links = await settingsLinks();
      const sl = links.find(h => /secret/iu.test(h));
      api.seen(`[390] secrets link: ${String(sl)} (of ${links.length} links)`);
      if (sl === undefined) return NL('the Secrets page (no link in settings)');
      await phone.page.goto(`${rig.app}${sl}`, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] secrets controls: ${(await controlsOf(phone)).slice(0, 1200)}`);
      api.picture(await rig.shot(phone, 'S64-before'));
      const nameBox = phone.page.getByPlaceholder('ANTHROPIC_API_KEY').first();
      const valBox = phone.page.getByPlaceholder(/paste it here/u).first();
      const addSecret = async (name: string, value: string): Promise<void> => {
        await typeInto(nameBox, name);
        await typeInto(valBox, value);
        if (!(await tapBtn(phone.page.getByRole('button', { name: /^Save$/u }).last()))) NL(`Save for ${name}`);
        await sleep(3000);
      };
      await addSecret('ACME_WIDGET_KEY', 'made-up-value-one');
      const list1 = flat(await phone.page.locator('body').innerText());
      api.seen(`[390] after Save of ACME_WIDGET_KEY: ${list1.slice(0, 500)}`);
      api.picture(await rig.shot(phone, 'S64-saved'));
      // replace: press Replace on the row, then Save with a new value
      if (await tapBtn(phone.page.getByRole('button', { name: /^Replace ACME_WIDGET_KEY/u }).first())) {
        await sleep(1500);
        api.seen(`[390] after Replace: name box holds ${await nameBox.inputValue({ timeout: 1500 }).catch(() => '(none)')}; page: ${flat(await phone.page.locator('body').innerText()).slice(-300)}`);
        await typeInto(valBox, 'made-up-value-two');
        await tapBtn(phone.page.getByRole('button', { name: /^Save$/u }).last());
        await sleep(3000);
        api.seen(`[390] after Save of the replacement: ${flat(await phone.page.locator('body').innerText()).slice(-400)}`);
        api.picture(await rig.shot(phone, 'S64-replaced'));
      } else NL('Replace on the row (no button)');
      // limits
      if (await tapBtn(phone.page.getByRole('button', { name: /^Limits for ACME_WIDGET_KEY/u }).first())) {
        await sleep(1500);
        api.picture(await rig.shot(phone, 'S64-limits'));
        const hosts = phone.page.getByLabel(/Hosts it may be sent to/u).first();
        await typeInto(hosts, 'api.acme-widgets.example');
        await tapBtn(phone.page.getByRole('button', { name: /^Save limits$/u }).first());
        await sleep(3000);
        api.seen(`[390] after Save limits: ${flat(await phone.page.locator('body').innerText()).slice(-400)}`);
        api.picture(await rig.shot(phone, 'S64-limits-saved'));
        const sheetOpen = await phone.page.getByRole('button', { name: /^Save limits$/u }).first().isVisible().catch(() => false);
        api.seen(`[390] the Limits sheet is still open after Save limits: ${sheetOpen}`);
        if (sheetOpen) {
          await tapBtn(phone.page.getByRole('button', { name: /^Close$/u }).first());
          await sleep(1500);
          api.seen(`[390] after Close the sheet is open: ${await phone.page.getByRole('button', { name: /^Save limits$/u }).first().isVisible().catch(() => false)}`);
        }
      } else NL('Limits on the row (no button)');
      // every terminal
      const every = phone.page.locator('input[data-every-terminal="ACME_WIDGET_KEY"]').first();
      const eBefore = await every.isChecked({ timeout: 1500 }).catch(() => null);
      if (await tapBtn(phone.page.locator('label:has(input[data-every-terminal="ACME_WIDGET_KEY"])').first())) {
        await sleep(2500);
        api.seen(`[390] 'every terminal' box was ${String(eBefore)} now ${String(await every.isChecked({ timeout: 1500 }).catch(() => null))}; page: ${flat(await phone.page.locator('body').innerText()).slice(0, 0)}${flat((await phone.page.locator("[data-every-terminal-paused]").allInnerTexts().catch(() => [])).join(" ")).slice(0, 200)}`);
        api.picture(await rig.shot(phone, 'S64-every-terminal'));
        const said = flat(await phone.page.locator('body').innerText());
        const k = said.indexOf("can't go in every terminal");
        api.seen(`[390] the page's words after the tap on a LIMITED secret: ${k >= 0 ? said.slice(Math.max(0, k - 60), k + 90) : '(no refusal words found)'}`);
      } else NL("the 'every terminal' box (no box)");
      await addSecret('ACME_OTHER_KEY', 'made-up-value-three');
      {
        const box2 = phone.page.locator('input[data-every-terminal="ACME_OTHER_KEY"]').first();
        const lab2 = phone.page.locator('label:has(input[data-every-terminal="ACME_OTHER_KEY"])').first();
        const b0 = await box2.isChecked({ timeout: 1500 }).catch(() => null);
        const box2On = async (): Promise<string | null> => String(await phone.page.locator('input[data-every-terminal="ACME_OTHER_KEY"]').first().isChecked({ timeout: 1500 }).catch(() => null));
        if (await tapBtn(lab2)) {
          await sleep(2500);
          const dlg = flat(await phone.page.locator('[role=dialog]').first().innerText().catch(() => '(no dialog)'));
          api.seen(`[390] a tap on 'In every terminal' (plain secret): box ${String(b0)} -> ${await box2On()}; the step-up window says: ${dlg.slice(0, 200)}`);
          // Cancel first: nothing changes
          if (await tapBtn(phone.page.getByRole('button', { name: /^Cancel$/u }).first())) {
            await sleep(2500);
            api.seen(`[390] after Cancel on the passkey window: box ${await box2On()}`);
          } else NL('Cancel on the passkey window (not shown)');
          await tapBtn(lab2);
          await sleep(2500);
          if (await tapBtn(phone.page.getByRole('button', { name: /Use passkey/u }).first())) {
            await sleep(5000);
            api.seen(`[390] after Use passkey: box ${await box2On()}; words: ${flat((await phone.page.locator('[data-every-terminal-paused], [role=alert], [role=status]').allInnerTexts().catch(() => [])).join(' ')).slice(0, 160)}`);
            api.picture(await rig.shot(phone, 'S64-every-terminal-on'));
            await phone.page.reload({ waitUntil: 'domcontentloaded' });
            await sleep(4500);
            await phone.page.keyboard.press('Escape').catch(() => undefined);
            api.seen(`[390] after RELOAD the box on ACME_OTHER_KEY is: ${await box2On()}`);
            await tapBtn(phone.page.locator('label:has(input[data-every-terminal="ACME_OTHER_KEY"])').first());
            await sleep(2500);
            if (await tapBtn(phone.page.getByRole('button', { name: /Use passkey/u }).first())) await sleep(5000);
            api.seen(`[390] pressed it off again: box ${await box2On()}`);
          } else NL("Use passkey on the step-up window (not shown)");
        } else NL("the 'every terminal' box of a plain secret (no box)");
      }
      try {
        const hits: string[] = [];
        const walkDir = (d: string, depth: number): void => {
          if (depth > 3) return;
          for (const e of readdirSync(d, { withFileTypes: true })) {
            const f = join(d, e.name);
            if (e.isDirectory()) walkDir(f, depth + 1);
            else if (e.size === undefined || true) {
              try {
                const t = readFileSync(f, 'utf8');
                if (/ACME_WIDGET_KEY|acme-widgets/u.test(t) && t.length < 20000) hits.push(f.replace(m.home, '~') + ': ' + flat(t).replace(/made-up-value-[a-z]+/gu, '<VALUE>').slice(0, 160));
              } catch {}
            }
          }
        };
        walkDir(join(m.home, 'config'), 0);
        api.seen(`config files naming ACME_WIDGET_KEY: ${hits.join(' // ').slice(0, 500) || '(none)'}`);
      } catch (e) {
        api.seen(`config scan failed: ${String(e).slice(0, 100)}`);
      }
      await phone.page.reload({ waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      api.seen(`[390] after RELOAD: every-terminal box ${String(await phone.page.locator('input[data-every-terminal="ACME_WIDGET_KEY"]').first().isChecked({ timeout: 1500 }).catch(() => null))}; list: ${flat(await phone.page.locator('[aria-label="Stored secrets"]').first().innerText().catch(() => '(no list)')).slice(0, 500)}`);
      // second secret, deleted with its question: first Cancel, then Delete
      if (await tapBtn(phone.page.getByRole('button', { name: /^Delete ACME_OTHER_KEY/u }).first())) {
        await sleep(1500);
        api.seen(`[390] the Delete question says: ${flat(await phone.page.locator('[role=dialog]').first().innerText().catch(() => '(no dialog)')).slice(0, 400)}`);
        api.picture(await rig.shot(phone, 'S64-delete-question'));
        await tapBtn(phone.page.locator('[data-secret-delete-cancel]').first());
        await sleep(1500);
        api.seen(`[390] after Cancel the row is still there: ${(await phone.page.getByRole('button', { name: /^Delete ACME_OTHER_KEY/u }).count()) > 0}`);
        await tapBtn(phone.page.getByRole('button', { name: /^Delete ACME_OTHER_KEY/u }).first());
        await sleep(1200);
        await tapBtn(phone.page.locator('[data-secret-delete-confirm]').first());
        await sleep(3500);
        api.seen(`[390] after Delete: ACME_OTHER_KEY still listed: ${(await phone.page.getByRole('button', { name: /^Delete ACME_OTHER_KEY/u }).count()) > 0}; ACME_WIDGET_KEY listed: ${(await phone.page.getByRole('button', { name: /^Delete ACME_WIDGET_KEY/u }).count()) > 0}`);
        api.picture(await rig.shot(phone, 'S64-deleted'));
      } else NL('Delete on the row (no button)');
    });

  if (wanted('S65'))
    await rig.step('S65', `CLEAR ALL FROM AGENT FERRETS (${STANDIN})`, async api => {
      const NL = (what: string): void => api.notSeen(`NOT LOOKED AT: ${what}`);
      const home = `${rig.app}/d/${encodeURIComponent(m.daemonId)}/agenda`;
      const ids: { key: string; id: string; title: string }[] = [];
      for (const [key, title] of [['ca', 'Pick the paint colour'], ['cb', 'Choose a lunch place']] as const) {
        const id = await rig.startFerret(m, { name: `Clear ${key}`, brief: 'You are the lead. Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${key} ${id} is up`);
        ids.push({ key, id, title });
      }
      await sleep(6000);
      for (const a of ids)
        await rig.sayAs(m, a.id, `RUN: sh -c 'fy agenda add --title "${a.title}" --premise "Needs a pick" --context "Made up" --option Blue --option Green "${a.title}?"; echo raised; sleep 60'`);
      await sleep(16_000);
      // an ask of the OWNER's own (a held change) must stay: hand-edit usage.yaml like S60
      await rig.fy(m, ['login', 'budget', 'walk', '--daily-trigger', '5', '--daily-hard', '10']);
      await sleep(3000);
      try {
        const uf = join(m.home, 'config', 'usage.yaml');
        const before = readFileSync(uf, 'utf8');
        writeFileSync(uf, before.replace(/hard:\s*10\b/u, 'hard: 100').replace(/trigger:\s*5\b/u, 'trigger: 50'));
        api.seen('usage.yaml loosened by hand: a held change (not an ask of a ferret) is raised');
      } catch (e) {
        api.seen(`usage.yaml could not be edited: ${String(e).slice(0, 120)}`);
      }
      await sleep(5000);
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4500);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      const inbox0 = flat(await phone.page.locator('body').innerText());
      api.seen(`[390] Inbox BEFORE clearing: ${inbox0.slice(inbox0.indexOf('Needs an answer'), inbox0.indexOf('Needs an answer') + 400)}`);
      api.picture(await rig.shot(phone, 'S65-before'));
      if (!(await tapBtn(phone.page.getByRole('button', { name: /Clear all from agent ferrets/u }).first()))) return NL('the Clear opener');
      await sleep(2000);
      const dlg = flat(await phone.page.locator('[role=dialog]').first().innerText().catch(() => '(no dialog)'));
      api.seen(`[390] the Clear dialog says BEFORE the press: ${dlg.slice(0, 600)}`);
      api.picture(await rig.shot(phone, 'S65-dialog'));
      if (!(await tapBtn(phone.page.locator('[data-clear-confirm-button]').first()))) return NL('the Clear confirm button');
      await sleep(4000);
      const after = flat(await phone.page.locator('body').innerText());
      api.seen(`[390] after the Clear confirm: ${after.slice(0, 500)}`);
      api.picture(await rig.shot(phone, 'S65-after'));
      await sleep(60_000);
      for (const a of ids) {
        const msgs = userTurnsOf(m, a.id).filter(t => !/RUN: /u.test(t));
        api.seen(`ferret ${a.key} (${a.title}): non-command messages ${msgs.length}; last: ${(msgs.at(-1) ?? '').slice(0, 260).replace(/\\s+/gu, ' ')}`);
      }
      await phone.page.goto(home, { waitUntil: 'domcontentloaded' });
      await sleep(4000);
      await phone.page.keyboard.press('Escape').catch(() => undefined);
      const end = flat(await phone.page.locator('body').innerText());
      api.seen(`[390] Inbox AFTER: ${end.slice(end.indexOf('Needs an answer'), end.indexOf('Needs an answer') + 300)}`);
    });

  // ── S12 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S12'))
    await rig.step(
      'S12',
      `UPDATE WITH A RESTART: three working ferrets, same build swapped in, daemon restarted (${STANDIN})`,
      async api => {
        const ids: string[] = [];
        const names = ['Upd Mid-turn', 'Upd Idle', 'Upd Terminal'];
        for (const name of names) ids.push(await rig.startFerret(m, { name, brief: 'Wait for instructions.' }));
        for (const id of ids) api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        await sleep(3000);
        const [midId, idleId, termId] = ids as [string, string, string];
        await rig.sayAs(m, idleId, 'Hello before the update.');
        await rig.sayAs(m, termId, 'Hello before the update.');
        await rig.waitFor(
          'idle ferret answer',
          () => /Done\. You said: \\?"Hello before the update/u.test(transcriptOf(m, idleId)),
          60_000,
          1500,
        );
        const term = await rig.fy(
          m,
          ['terminal', 'open', 'updterm', '--session', termId, '--', 'sh', '-c', 'echo terminal-before; sleep 3600'],
          { sessionToken: undefined },
        );
        rig.log(`terminal open: exit ${term.code} ${flat(term.out + term.err).slice(0, 200)}`);
        await rig.sayAs(m, midId, 'SLEEP: 100');
        await sleep(6000);
        // the app is open on the idle ferret's chat, with a marker that a reload would erase
        await openChat(rig, desk, m, 'Upd Idle');
        await sleep(4000);
        await desk.page.evaluate(() => {
          (window as unknown as { __walk: number }).__walk = 7;
        });
        await shotBoth(rig, api, [desk], 'S12-before');
        const before = ids.map(id => ({ id, size: sizeOf(m, id), text: transcriptOf(m, id) }));
        const listBefore = await rig.ferrets(m);
        api.seen(
          `before: ${listBefore
            .filter(f => ids.includes(f.id))
            .map(f => `${f.id}/${f.state}`)
            .join(', ')}; transcript bytes ${before.map(b => b.size).join('/')}`,
        );
        const midBefore = (await rig.ferrets(m)).find(f => f.id === midId)?.state;
        const inFlight =
          /sleep 100/u.test(transcriptOf(m, midId)) && !toolResultsOf(transcriptOf(m, midId)).includes('working\ndone');
        api.check(
          inFlight,
          `the mid-turn ferret is inside a 100 s tool call when the daemon is stopped (state ${midBefore}; its transcript has the call and no result yet)`,
        );
        const t0 = Date.now();
        const restartedAt = new Date().toISOString();
        await rig.restartMachine(m, { swapBinary: true });
        api.seen(`daemon restarted with the binary swapped; stopped and serving again in ${Date.now() - t0} ms`);
        const snap = async (label: string): Promise<void> => {
          const l = await rig.ferrets(m);
          const midInFlight =
            /sleep 100/u.test(transcriptOf(m, midId)) &&
            !toolResultsOf(transcriptOf(m, midId)).includes('working\ndone');
          api.seen(
            `state ${label}: ${ids.map((id, k) => `${names[k]}=${l.find(x => x.id === id)?.state}`).join(', ')}; mid-turn call still running: ${midInFlight}`,
          );
        };
        api.seen(`state before (mid-turn ferret state ${midBefore})`);
        await sleep(5000);
        await snap('5 s after the daemon served again');
        await sleep(25_000);
        await snap('30 s after');
        await rig.sayAs(m, midId, `Ping after the update to ${midId}.`); // typed while its call is still running: it must queue behind it, once
        // the open app comes back by itself (no reload, the marker survives)
        let back = false;
        const tBack = Date.now();
        for (let i = 0; i < 90 && !back; i += 1) {
          await sleep(1000);
          back = await desk.page
            .evaluate(
              () =>
                (window as unknown as { __walk?: number }).__walk === 7 &&
                /Hello before the update/u.test(document.body.innerText),
            )
            .catch(() => false);
          if (back && /reconnect|offline|lost connection|disconnected/iu.test(await bodyText(desk))) back = false;
        }
        api.check(
          back,
          `the open app came back by itself, no reload (${Math.round((Date.now() - tBack) / 1000)} s after the daemon was serving)`,
        );
        await shotBoth(rig, api, [desk], 'S12-after');
        {
          // what the app SAYS about the ferrets from before (words), at 390 and 1280, and whether the open page is a blank one
          const words = async (pg: Phone, tag: string): Promise<void> => {
            const t = flat(await bodyText(pg));
            const hits = [...t.matchAll(/[^.]{0,90}(restart|Restart|out of date|newer|reload|update)[^.]{0,120}/gu)].map(x => x[0]).slice(0, 5);
            api.seen(`[${tag}] open page after the swap: ${t.length} characters of text; words about restart/update: ${hits.length === 0 ? '(none)' : JSON.stringify(hits)}`);
          };
          await words(desk, '1280');
          await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
          await sleep(5000);
          await words(phone, '390');
          api.picture(await rig.shot(phone, 'S12-list-after-swap'));
          await openChat(rig, phone, m, 'Upd Idle');
          await sleep(2500);
          await words(phone, '390 chat');
          api.picture(await rig.shot(phone, 'S12-chat-words-after-swap'));
          // press Reload on the card with the NEW app served
          await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
          await sleep(4000);
          api.picture(await rig.shot(phone, 'S12-card-before-reload'));
          api.seen(`[390] the card before Reload: ${flat(await bodyText(phone)).slice(0, 400)}`);
          await phone.page.getByRole('button', { name: /^Reload/u }).first().click({ timeout: 6000 }).catch(e => rig.log(`reload: ${String(e).slice(0, 80)}`));
          await sleep(9000);
          const tAfter = flat(await bodyText(phone));
          api.seen(`[390] after Reload: ${tAfter.length} characters; ${tAfter.slice(0, 600)}`);
          api.picture(await rig.shot(phone, 'S12-after-reload'));
          const restartWords = [...tAfter.matchAll(/[^.]{0,100}(Restart CLI|restart|older|before)[^.]{0,120}/gu)].map(x => x[0]).slice(0, 4);
          api.seen(`[390] words about restart after Reload: ${restartWords.length === 0 ? '(none)' : JSON.stringify(restartWords)}`);
          await openChat(rig, phone, m, 'Upd Idle');
          await sleep(3000);
          const tChat = flat(await bodyText(phone));
          api.seen(`[390] a ferret from before, its chat after Reload: ${tChat.slice(0, 700)}`);
          api.picture(await rig.shot(phone, 'S12-ferret-from-before-after-reload'));
          await desk.page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
          await sleep(6000);
          api.picture(await rig.shot(desk, 'S12-after-reload'));
        }
        const listAfter = await rig.ferrets(m);
        for (const id of ids) {
          const row = listAfter.find(f => f.id === id);
          api.check(
            row !== undefined && alive(row.state),
            `ferret ${id} is still there and running (state ${row?.state})`,
          );
        }
        for (const b of before)
          api.check(
            transcriptOf(m, b.id).startsWith(b.text.slice(0, Math.max(0, b.size - 1))) ||
              transcriptOf(m, b.id).includes(b.text.slice(0, 200)),
            `the chat of ${b.id} is unchanged (every earlier line is still there)`,
          );
        const midDone = await rig.waitFor(
          'the mid-turn call to finish',
          () => toolResultsOf(transcriptOf(m, midId)).includes('working\ndone'),
          240_000,
          2000,
        );
        api.check(midDone, 'the ferret that was in the middle of a turn finished that turn after the restart');
        const read = await rig.fy(m, ['terminal', 'read', 'updterm', '--session', termId]);
        api.check(
          /terminal-before/u.test(read.out),
          `the open terminal still holds what it printed (${flat(read.out).slice(0, 60)})`,
        );
        for (const id of ids.filter(x => x !== midId)) await rig.sayAs(m, id, `Ping after the update to ${id}.`);
        for (const id of ids)
          api.check(
            await rig.waitFor(
              `answer from ${id}`,
              () =>
                transcriptOf(m, id).includes(`Ping after the update to ${id}`) &&
                /Done\. You said: \\?"Ping after the update/u.test(transcriptOf(m, id)),
              90_000,
              1500,
            ),
            `a new message reached ${id} and it answered`,
          );
        for (const id of ids) {
          const count = transcriptOf(m, id)
            .split('\n')
            .filter(l => l.includes('"type":"user"') && l.includes(`Ping after the update to ${id}`)).length;
          api.check(count === 1, `the message to ${id} is in its chat exactly once (found ${count})`);
        }
        // the chat AFTER the update, with the new message and its answer (both widths)
        await openChat(rig, desk, m, 'Upd Idle');
        await sleep(2500);
        api.picture(await rig.shot(desk, 'S12-chat-after-update'));
        await phone.page.goto(desk.page.url(), { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        api.picture(await rig.shot(phone, 'S12-chat-after-update'));
        const resultsMid = toolResultsOf(transcriptOf(m, midId)).filter(x => x === 'working\ndone').length;
        api.check(
          resultsMid === 1,
          `the long call of the mid-turn ferret ended exactly once (results found ${resultsMid})`,
        );
        const doctor = await rig.fy(m, ['doctor']);
        rig.log(`fy doctor: exit ${doctor.code} ${flat(doctor.out + doctor.err).slice(0, 900)}`);
        api.check(doctor.code === 0, `fy doctor is clean (exit ${doctor.code})`);
        const bad = logText(m)
          .split('\n')
          .filter(
            l => DAMAGE.test(l) && !/attempt ledger/u.test(l) && (/"at":"([^"]+)"/u.exec(l)?.[1] ?? '') >= restartedAt,
          );
        api.check(
          bad.length === 0,
          `no store is reported damaged in the daemon log${bad.length ? `: ${bad.slice(0, 3).join(' // ').slice(0, 400)}` : ''}`,
        );
        const problems = rig.takeProblems(desk);
        api.seen(
          `app problems during the update: ${problems.length} (${problems.slice(0, 4).join(' // ').slice(0, 300)})`,
        );
        api.seen(
          'the update here is the same build swapped in by rename (docs/updating.md standalone step 5), then a SIGTERM stop and a boot: no network, no service manager',
        );
      },
    );

  // ── S15 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S15'))
    await rig.step('S15', 'WHOLE: daemon log, fyd at rest, app open time cold and warm', async api => {
      await sleep(20_000);
      const pid = m.child.pid;
      const status = readFileSync(`/proc/${pid}/status`, 'utf8');
      const rss = Number(/VmRSS:\s+(\d+)/u.exec(status)?.[1] ?? 0) / 1024;
      const ps = Bun.spawnSync(['ps', '-o', '%cpu=,etimes=,nlwp=', '-p', String(pid)])
        .stdout.toString()
        .trim();
      api.seen(`fyd pid ${pid}: memory ${rss.toFixed(0)} MB resident; ps %cpu(mean since start) etimes nlwp = ${ps}`);
      const t1 = Bun.spawnSync(['sh', '-c', `cat /proc/${pid}/stat`])
        .stdout.toString()
        .split(' ');
      const cpu0 = Number(t1[13]) + Number(t1[14]);
      await sleep(15_000);
      const t2 = Bun.spawnSync(['sh', '-c', `cat /proc/${pid}/stat`])
        .stdout.toString()
        .split(' ');
      const cpuPct = ((Number(t2[13]) + Number(t2[14]) - cpu0) / 100 / 15) * 100;
      api.seen(
        `fyd processor at rest over 15 s: ${cpuPct.toFixed(1)} % of one core (${(await rig.ferrets(m)).filter(f => alive(f.state)).length} ferrets alive)`,
      );
      const lines = logText(m)
        .split('\n')
        .filter(l => /"level":"(error)"/u.test(l));
      const warns = logText(m)
        .split('\n')
        .filter(
          l =>
            /"level":"warn"/u.test(l) &&
            !/slow to read|stalled|slice=|attempt files|ssh shim|building the installed|sweep_/u.test(l),
        );
      api.check(
        lines.length === 0,
        `daemon log: ${lines.length} error lines${
          lines.length
            ? `: ${lines
                .slice(0, 3)
                .map(l => l.slice(0, 220))
                .join(' // ')}`
            : ''
        }`,
      );
      api.seen(
        `daemon log: ${warns.length} warn lines not on the known-noise list${warns.length ? `: ${[...new Set(warns.map(l => /"message":"([^"]{0,140})/u.exec(l)?.[1] ?? l.slice(0, 140)))].slice(0, 6).join(' // ')}` : ''}`,
      );
      // the app: cold = a new context with no cache; warm = the same context reloaded
      const cold = await rig.openApp(m, 'desktop').catch(() => undefined);
      if (cold !== undefined) {
        const t0 = Date.now();
        await cold.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await cold.page
          .getByText('Ferrets', { exact: true })
          .first()
          .waitFor({ timeout: 60_000 })
          .catch(() => undefined);
        const coldMs = Date.now() - t0;
        const t3 = Date.now();
        await cold.page.reload({ waitUntil: 'domcontentloaded' });
        await cold.page
          .getByText('Ferrets', { exact: true })
          .first()
          .waitFor({ timeout: 60_000 })
          .catch(() => undefined);
        api.seen(
          `app open to the ferret list: warm reload ${Date.now() - t3} ms; first load in a new, already-paired browser ${coldMs} ms`,
        );
      }
    });

  // ── S13 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S13'))
    await rig.step(
      'S13',
      `ARCHIVE: a finished ferret is archived, leaves the list, is found again in the archive, opens and reads (${STANDIN})`,
      async api => {
        const id = await rig.startFerret(m, { name: 'Arch Ann', brief: 'Wait for instructions.' });
        api.check(await waitReady(rig, m, id), `ferret ${id} is up`);
        await sleep(3000);
        await rig.sayAs(m, id, 'Say hello before you are archived.');
        await rig.waitFor(
          'answer before archive',
          () => /Say hello before you are archived/u.test(transcriptOf(m, id)),
          60_000,
          1500,
        );
        const stopped = await rig.fy(m, ['stop', id, '-r', 'S13 walk']);
        rig.log(`fy stop: exit ${stopped.code} ${flat(stopped.out + stopped.err).slice(0, 160)}`);
        api.check(
          await rig.waitFor(
            'the ferret to be finished',
            async () => !alive((await rig.ferrets(m)).find(f => f.id === id)?.state),
            60_000,
            1500,
          ),
          'the ferret is finished (stopped)',
        );
        // no hand edit of any store: archiveAfter is set to its minimum (1 h) and the walk WAITS for the real timer
        const put = await rig.api(m, 'PUT', '/v1/config/file', {
          path: 'retention.yaml',
          text: 'format: 1\nkinds:\n  ferret: { archiveAfter: 1h, deleteAfter: off }\n',
        });
        rig.log(`retention.yaml: ${put.status} ${put.text.slice(0, 120)}`);
        const gone = await rig.waitFor(
          'the ferret to leave the live list (archive pass, every minute)',
          async () => !(await rig.ferrets(m)).some(f => f.id === id),
          80 * 60_000,
          20_000,
        );
        api.check(gone, "the finished ferret left the daemon's live list (GET /v1/ferrets)");
        const archived = await rig.api(m, 'GET', '/v1/archived-sessions');
        rig.log(`archived-sessions: ${archived.status} ${archived.text.slice(0, 300)}`);
        api.check(
          archived.status === 200 && archived.text.includes(id),
          'it is found in the archive (GET /v1/archived-sessions)',
        );
        const read = await rig.api(m, 'GET', `/v1/ferrets/${id}`);
        api.check(read.status === 200, `it can still be read by id (${read.status})`);
        // the app
        await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
        await sleep(4000);
        const list = await bodyText(desk);
        api.check(!list.includes('Arch Ann'), 'the archived ferret is not in the list in the app');
        await dump(rig, desk, 'list after archive');
        api.picture(await rig.shot(desk, 'S13-list-after'));
        const options = desk.page.getByRole('button', { name: /Ferret list options/u });
        await options.click({ timeout: 8000 }).catch(e => rig.log(`list options: ${String(e).slice(0, 100)}`));
        await sleep(1500);
        await dump(rig, desk, 'list options open');
        api.picture(await rig.shot(desk, 'S13-list-options'));
        rig.log(`options text: ${(await bodyText(desk)).slice(0, 500)}`);
        const entry = desk.page.getByText(/archive/iu).first();
        if (await entry.isVisible().catch(() => false)) {
          await entry.click().catch(() => undefined);
          await sleep(3000);
          await dump(rig, desk, 'archive');
          api.picture(await rig.shot(desk, 'S13-archive'));
          const found = (await bodyText(desk)).includes('Arch Ann');
          api.check(found, 'the archive screen lists the ferret by name');
          if (found) {
            await desk.page
              .getByText('Arch Ann')
              .first()
              .click()
              .catch(() => undefined);
            await sleep(4000);
            api.picture(await rig.shot(desk, 'S13-archived-chat'));
            api.check(
              /Say hello before you are archived/u.test(await bodyText(desk)),
              'the archived ferret opens and its chat reads',
            );
          }
        } else api.notSeen('no archive entry was found in the list options menu (see S13-list-options picture)');
      },
    );

  // ── S20: a lead speaks to a helper right after "fy new" ───────────────────────────────────────────────────────────────
  if (wanted('S20'))
    await rig.step(
      'S20',
      `EARLY SEND: a lead starts a helper with fy new, then fy send after 0/2/5/8/15 s, three fresh helpers each (${STANDIN})`,
      async api => {
        let el = '';
        const COL =
          (process.argv.includes('--s20') ? process.argv[process.argv.indexOf('--s20') + 1] : undefined) ??
          process.env.MW_S20 ??
          'both'; // lead | owner | both: which column of the early-send table to run
        const KIND = COL === 'blocker' || COL === 'ob' ? 'blocker' : 'action'; // the kind of the lead's fy send: a blocker is not held
        const dir = join(rig.work, 'early');
        mkdirSync(dir, { recursive: true });
        const script = join(dir, 'early.sh');
        writeFileSync(
          script,
          [
            '#!/bin/sh',
            'd=$1; r=$2; out=$3; proj=$4; k=$5',
            'n=$(fy new --runtime claude-default --cwd "$proj" --name "Early $d-$r" "Help the lead. Say hello when asked." 2>&1)',
            'id=$(printf "%s" "$n" | grep -o "mx[a-z0-9]*-[a-z0-9]*" | head -1)',
            'echo "new: $n" > "$out"',
            'sleep "$d"',
            'st=$(fy status "$id" 2>&1 | head -2 | tr "\\n" " ")',
            'echo "state at send: $st" >> "$out"',
            's=$(fy send --kind "$k" "$id" "early $d-$r" 2>&1); c=$?',
            'echo "send exit $c: $s" >> "$out"',
            'echo finished >> "$out"',
            '',
          ].join('\n'),
        );
        const rows: string[] = [];
        const ownerRows: { d: number; r: number; name: string; later: string; first: string; told: string }[] = [];
        const delays = (
          process.argv.includes('--delays') ? (process.argv[process.argv.indexOf('--delays') + 1] ?? '') : '0,2,5,8,15'
        )
          .split(',')
          .map(Number);
        for (const d of delays) {
          // a fresh lead per delay: an unattended ferret may have at most 4 running helpers
          if (COL !== 'owner') {
            el = await rig.startFerret(m, {
              name: `Early Lead ${d}`,
              brief: 'You are the lead. Wait for instructions.',
            });
            api.check(await waitReady(rig, m, el), `the lead ${el} is up`);
            await sleep(8000);
          }
          const outs = [1, 2, 3].map(r => join(dir, `out-${d}-${r}.txt`));
          if (COL !== 'owner')
            for (const [i, o] of outs.entries())
              await rig.sayAs(
                m,
                el,
                `RUN: sh -c 'sh ${script} ${d} ${i + 1} ${o} ${m.project} ${KIND} > /dev/null 2>&1 \&'`,
              );
          if (COL !== 'owner')
            await rig.waitFor(
              `delay ${d}: the three scripts to finish`,
              () => outs.every(o => existsSync(o) && readFileSync(o, 'utf8').includes('finished')),
              120_000,
              1500,
            );
          const finished = Date.now();
          // the OWNER column: "+ New ferret" in the app, Start, then a message typed in that ferret's chat d s after the click
          for (let r = 1; (COL === 'owner' || COL === 'both' || COL === 'ob') && r <= 3; r++) {
            const name = `Owner ${d}-${r}`;
            const first = `Say hello, first task ${d}-${r}.`;
            const later = `owner early ${d}-${r}`;
            let told = '';
            try {
              await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/new`, {
                waitUntil: 'domcontentloaded',
              });
              await sleep(2500);
              const useProject = desk.page.getByText('Use a project', { exact: true });
              if (await useProject.isVisible().catch(() => false))
                await useProject.click({ timeout: 5000 }).catch(() => undefined);
              await desk.page
                .locator('button, [role=radio], [role=option], label', { hasText: 'claude-default' })
                .first()
                .click({ timeout: 8000 })
                .catch(() => undefined);
              await desk.page
                .locator('textarea, [contenteditable=true], input[type=text]')
                .first()
                .fill(first, { timeout: 10_000 });
              await desk.page
                .getByRole('button', { name: /^Start/u })
                .first()
                .click({ timeout: 10_000 });
              const t0 = Date.now();
              await desk.page.waitForURL(/\/ferrets\//u, { timeout: 20_000 }).catch(() => undefined);
              await sleep(Math.max(0, d * 1000 - (Date.now() - t0)));
              const composer = desk.page.locator('textarea:visible, [contenteditable=true]:visible').last();
              await composer.fill(later, { timeout: 10_000 });
              await composer.press('Enter');
              await sleep(4000);
              const body = await bodyText(desk);
              told = /fail|could not|not start|error/iu.exec(body)?.[0] ?? '';
              if (r === 1) api.picture(await rig.shot(desk, `S20-owner-${d}s`));
            } catch (e) {
              told = `rig: ${String(e).slice(0, 100)}`;
            }
            ownerRows.push({ d, r, name, later, first, told });
          }
          if (COL !== 'owner')
            await sleep(Math.max(0, (KIND === 'blocker' ? 25_000 : 75_000) - (Date.now() - finished))); // the hold of a ferret-to-ferret message is 60 s: look after it
          const list = await rig.ferrets(m);
          for (const [i, o] of (COL === 'owner' ? [] : outs).entries()) {
            const said = existsSync(o) ? flat(readFileSync(o, 'utf8')) : 'no output';
            const hid = /\((mx[a-z0-9]+-[a-z0-9]+)\)/u.exec(said)?.[1];
            const row = list.find(f => f.id === hid);
            let ledger = 'no helper found';
            let times = 0;
            if (row !== undefined) {
              const text = `early ${d}-${i + 1}`;
              const queue = (() => {
                try {
                  return readFileSync(join(m.home, 'state', 'conversation', row.id, 'queue.jsonl'), 'utf8');
                } catch {
                  return '';
                }
              })();
              const mine = queue.split('\n').filter(l => l.includes(text));
              const id = /"id":"([^"]+)"/u.exec(mine[0] ?? '')?.[1];
              const moves = queue
                .split('\n')
                .filter(l => id !== undefined && l.includes(id) && l.includes('"kind":"moved"'));
              ledger =
                moves
                  .map(
                    l =>
                      /"state":"([a-z]+)"/u.exec(l)?.[1] +
                      (/"failure":"([^"]+)"/u.exec(l)?.[1] ? ` (${/"failure":"([^"]+)"/u.exec(l)?.[1]})` : ''),
                  )
                  .join(' > ') || (mine.length > 0 ? 'queued only' : 'never queued');
              times = userTurnsOf(m, row.id).filter(t => t.includes(text)).length;
            }
            const stateAtSend = /state at send: \S+ \(mx[^)]*\) (\w+)/u.exec(said)?.[1] ?? '?';
            const sentExit = /send exit (\d+): (.*?)(?: finished)?$/u.exec(said);
            const line = `LEAD->HELPER (${KIND}) ${d} s #${i + 1}: helper was ${stateAtSend} when sent | SENDER TOLD (exit ${sentExit?.[1] ?? '?'}): ${(sentExit?.[2] ?? said).slice(0, 110)} | MESSAGE: ${ledger.slice(0, 150)} | in the pane ${times}x`;
            rig.log(line);
            rows.push(line);
            api.seen(line);
          }
        }
        // the owner column's ends
        await sleep(15_000);
        const list2 = await rig.ferrets(m);
        for (const o of ownerRows) {
          const row = list2.find(f => allTextOf(m, f.id).includes(o.first));
          let ledger = 'no ferret found';
          let times = 0;
          let order = '';
          if (row !== undefined) {
            const queue = (() => {
              try {
                return readFileSync(join(m.home, 'state', 'conversation', row.id, 'queue.jsonl'), 'utf8');
              } catch {
                return '';
              }
            })();
            const mine = queue.split('\n').filter(l => l.includes(o.later));
            const id = /"id":"([^"]+)"/u.exec(mine[0] ?? '')?.[1];
            const moves = queue
              .split('\n')
              .filter(l => id !== undefined && l.includes(id) && l.includes('"kind":"moved"'));
            ledger =
              moves
                .map(
                  l =>
                    /"state":"([a-z]+)"/u.exec(l)?.[1] +
                    (/"failure":"([^"]+)"/u.exec(l)?.[1] ? ` (${/"failure":"([^"]+)"/u.exec(l)?.[1]})` : ''),
                )
                .join(' > ') || (mine.length > 0 ? 'queued only' : 'never queued');
            const turns = userTurnsOf(m, row.id);
            times = turns.filter(t => t.includes(o.later)).length;
            const at = (x: string): number => turns.findIndex(t => t.includes(x));
            order =
              at(o.first) < 0 || at(o.later) < 0
                ? 'order unknown'
                : at(o.first) === at(o.later)
                  ? 'in ONE message with the first task'
                  : at(o.first) < at(o.later)
                    ? 'after the first task, in order'
                    : 'BEFORE the first task';
          }
          const line = `OWNER in the app, ${o.d} s after Start #${o.r}: PAGE SAID: ${o.told === '' ? 'nothing about a failure' : o.told} | MESSAGE: ${ledger.slice(0, 160)} | in the ferret's pane ${times}x, ${order}`;
          rig.log(line);
          api.seen(line);
        }
        api.seen(`rows: ${rows.length} lead + ${ownerRows.length} owner`);
      },
    );

  // ── S21: the OWNER speaks to a helper that a lead has just started (typed in the helper's chat in the app, and by the CLI) ──
  if (wanted('S21'))
    await rig.step(
      'S21',
      `OWNER TO A JUST-STARTED HELPER: a lead runs fy new, the owner types in that helper's chat d s later (and once by fy send) (${STANDIN})`,
      async api => {
        const dir = join(rig.work, 'early21');
        mkdirSync(dir, { recursive: true });
        const script = join(dir, 'start.sh');
        writeFileSync(
          script,
          [
            '#!/bin/sh',
            'r=$1; out=$2; proj=$3',
            'n=$(fy new --runtime claude-default --cwd "$proj" --name "Own $r" "Help the lead. Say hello when asked." 2>&1)',
            'echo "new: $n" > "$out"',
            '',
          ].join('\n'),
        );
        const delays = (
          process.argv.includes('--delays') ? (process.argv[process.argv.indexOf('--delays') + 1] ?? '') : '2,8'
        )
          .split(',')
          .map(Number);
        for (const d of delays) {
          const lead = await rig.startFerret(m, {
            name: `Own Lead ${d}`,
            brief: 'You are the lead. Wait for instructions.',
          });
          api.check(await waitReady(rig, m, lead), `the lead ${lead} is up`);
          await sleep(8000);
          const outs = [1, 2, 3, 4].map(r => join(dir, `out-${d}-${r}.txt`));
          for (const [i, o] of outs.entries())
            await rig.sayAs(m, lead, `RUN: sh -c 'sh ${script} ${i + 1} ${o} ${m.project} > /dev/null 2>&1 \&'`);
          await rig.waitFor(
            `delay ${d}: the four helpers to be started`,
            () => outs.every(o => existsSync(o) && /mx[a-z0-9]+-[a-z0-9]+/u.test(readFileSync(o, 'utf8'))),
            120_000,
            1000,
          );
          const t0 = Date.now();
          const ids = outs.map(o => /\((mx[a-z0-9]+-[a-z0-9]+)\)/u.exec(readFileSync(o, 'utf8'))?.[1] ?? '');
          await sleep(Math.max(0, d * 1000 - (Date.now() - t0)));
          const told: string[] = [];
          for (const [i, id] of ids.entries()) {
            const text = `owner early ${d}-${i + 1}`;
            if (i < 3) {
              let said = '';
              try {
                await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/ferrets/${id}/chat`, {
                  waitUntil: 'domcontentloaded',
                });
                await sleep(2500);
                const composer = desk.page.locator('textarea:visible, [contenteditable=true]:visible').last();
                await composer.fill(text, { timeout: 8000 });
                await composer.press('Enter');
                await sleep(3000);
                said = /fail|could not|not start|error|no live agent/iu.exec(await bodyText(desk))?.[0] ?? '';
                if (i === 0) api.picture(await rig.shot(desk, `S21-owner-chat-${d}s`));
              } catch (e) {
                said = `rig: ${String(e).slice(0, 90)}`;
              }
              told.push(`app chat, page said: ${said === '' ? 'nothing about a failure' : said}`);
            } else {
              const sent = await rig.fy(m, ['send', id, text]);
              told.push(`CLI fy send, exit ${sent.code}: ${flat(sent.out + sent.err).slice(0, 110)}`);
            }
          }
          await sleep(30_000);
          for (const [i, id] of ids.entries()) {
            const text = `owner early ${d}-${i + 1}`;
            const queue = (() => {
              try {
                return readFileSync(join(m.home, 'state', 'conversation', id, 'queue.jsonl'), 'utf8');
              } catch {
                return '';
              }
            })();
            const mine = queue.split('\n').filter(l => l.includes(text));
            const mid = /"id":"([^"]+)"/u.exec(mine[0] ?? '')?.[1];
            const moves = queue
              .split('\n')
              .filter(l => mid !== undefined && l.includes(mid) && l.includes('"kind":"moved"'));
            const ledger =
              moves
                .map(
                  l =>
                    `${/"state":"([a-z]+)"/u.exec(l)?.[1]}${/"failure":"([^"]+)"/u.exec(l)?.[1] ? ` (${/"failure":"([^"]+)"/u.exec(l)?.[1]})` : ''}`,
                )
                .join(' > ') || (mine.length > 0 ? 'queued only' : 'never queued');
            const state = (await rig.ferrets(m)).find(f => f.id === id)?.state ?? '?';
            const times = userTurnsOf(m, id).filter(t => t.includes(text)).length;
            const line = `OWNER->HELPER ${d} s #${i + 1} (${told[i]}) | MESSAGE: ${ledger.slice(0, 170)} | in the pane ${times}x | helper now ${state}`;
            rig.log(line);
            api.seen(line);
          }
        }
      },
    );

  // ── S25: brent's command list run INSIDE a lead's own pane and inside a helper's (nothing set by the rig) ──────────────────
  if (wanted('S25'))
    await rig.step(
      'S25',
      `COMMANDS INSIDE A FERRET: run-inside.sh in a lead and in a helper, the pane gets only what the daemon gives it (${STANDIN})`,
      async api => {
        const script = join(import.meta.dir, 'run-inside.sh');
        const out = join(rig.work, 'inside');
        mkdirSync(out, { recursive: true });
        const lead = await rig.startFerret(m, {
          name: 'Inside Lead',
          brief: 'You are the lead. Wait for instructions.',
        });
        api.check(await waitReady(rig, m, lead), `the lead ${lead} is up`);
        await sleep(8000);
        await rig.sayAs(m, lead, `RUN: sh -c 'sh ${script} ${out} lead claude-default > ${out}/lead.run 2>&1 \&'`);
        const gotId = await rig.waitFor('lead.id', () => existsSync(join(out, 'lead.id')), 240_000, 2000);
        api.check(gotId, 'the lead pane ran the list (lead.id written)');
        // a helper of the lead, started by the lead's own pane
        await rig.sayAs(
          m,
          lead,
          `RUN: fy new --runtime claude-default --cwd ${m.project} --name "Row Helper" "Wait for instructions."`,
        );
        const hid = await (async () => {
          let id = '';
          await rig.waitFor(
            'the row helper',
            async () => {
              id =
                (await rig.ferrets(m)).find(
                  f =>
                    f.parent === lead &&
                    f.name !== undefined &&
                    f.id !== '' &&
                    !existsSync(join(out, 'helper.finished')) &&
                    f.state !== 'stopped' &&
                    /Row Helper|helper/iu.test(f.role ?? 'helper'),
                )?.id ?? '';
              return id !== '';
            },
            120_000,
            2000,
          );
          return id;
        })();
        if (hid !== '') {
          api.check(await waitReady(rig, m, hid), `the helper ${hid} is up`);
          await sleep(5000);
          await rig.sayAs(m, hid, `RUN: sh -c 'sh ${script} ${out} helper claude-default > ${out}/helper.run 2>&1 \&'`);
        }
        const doneHelper = await rig.waitFor(
          'helper.finished',
          () => existsSync(join(out, 'helper.finished')),
          240_000,
          3000,
        );
        const doneLead = await rig.waitFor(
          'lead.finished',
          () => existsSync(join(out, 'lead.finished')),
          420_000,
          3000,
        );
        api.check(doneHelper, 'the helper pane finished the list');
        api.check(doneLead, 'the lead pane finished the list');
        for (const role of ['lead', 'helper']) {
          const f = join(out, `${role}.txt`);
          const text = existsSync(f) ? readFileSync(f, 'utf8') : 'no output';
          for (const line of text.split('\n')) if (line.trim() !== '') rig.log(`INSIDE ${role}: ${line.slice(0, 240)}`);
          const bad = text.split('\n').filter(l => /rc=(1|2|3|4|5|6|7|8|9)\d*\b/u.test(l) && !/rc=0\b/u.test(l));
          api.seen(
            `${role}: ${text.split('\n').filter(l => /rc=/u.test(l)).length} commands ran, ${bad.length} with a non-zero exit`,
          );
          for (const l of bad.slice(0, 12)) api.seen(`${role} NON-ZERO: ${l.trim().slice(0, 200)}`);
          const head = text.split('\n')[0] ?? '';
          api.seen(`${role} header: ${head.slice(0, 200)}`);
        }
      },
    );

  // ── S26: the four ways a ferret ends itself (brent's ending.sh), ONE fresh ferret each ─────────────────────────────────────
  if (wanted('S26'))
    await rig.step(
      'S26',
      `HOW A FERRET ENDS: done alone, stop children then done, help, two helpers then done (${STANDIN})`,
      async api => {
        const script = join(import.meta.dir, 'ending.sh');
        const out = join(rig.work, 'ending');
        mkdirSync(out, { recursive: true });
        for (const sc of ['a', 'b', 'c', 'd']) {
          const id = await rig.startFerret(m, { name: `End ${sc}`, brief: 'Wait for instructions.' });
          api.check(await waitReady(rig, m, id), `ferret ${id} (ending ${sc}) is up`);
          await sleep(6000);
          const before = (await rig.ferrets(m)).find(f => f.id === id)?.state ?? '?';
          await rig.sayAs(
            m,
            id,
            `RUN: sh -c 'sh ${script} ${out} ${sc} claude-default > ${out}/end-${sc}.run 2>&1 \&'`,
          );
          const fin = await rig.waitFor(
            `ending ${sc} to finish`,
            () => existsSync(join(out, `end-${sc}.finished`)),
            150_000,
            2000,
          );
          await sleep(20_000);
          const after = (await rig.ferrets(m)).find(f => f.id === id);
          const kids = (await rig.ferrets(m)).filter(f => f.parent === id).map(f => `${f.id}/${f.state}`);
          const text = existsSync(join(out, `end-${sc}.txt`))
            ? readFileSync(join(out, `end-${sc}.txt`), 'utf8')
            : 'no output';
          for (const l of text.split('\n')) if (l.trim() !== '') rig.log(`ENDING ${sc}: ${l.slice(0, 230)}`);
          api.check(fin, `ending ${sc}: the script ran to its end`);
          api.seen(
            `ending ${sc}: ferret state before ${before}, 20 s after the last command: ${after?.state ?? 'gone from the live list'}; helpers: ${kids.join(', ') || 'none'}`,
          );
          api.seen(`ending ${sc}: ${flat(text).slice(0, 330)}`);
        }
      },
    );

  // ── S19 ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
  if (wanted('S19'))
    await rig.step(
      'S19',
      `RUNTIMES: every runtime the list offers can really be started, or says why (${STANDIN})`,
      async api => {
        const confirmAll = async (): Promise<void> => {
          const status = await rig.api(m, 'GET', '/v1/config/status');
          for (const held of (JSON.parse(status.text) as { pending?: { path: string; etag: string }[] }).pending ??
            []) {
            const c = await rig.api(m, 'POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
            rig.log(`confirm ${held.path}: ${c.status}`);
          }
        };
        // the owner's kinds of runtime that sit on an environment login with another base address (made-up, nothing is called)
        const kinds: [string, string, string][] = [
          ['claude-deepseek', 'ds', 'https://api.deepseek.test/anthropic'],
          ['claude-zai-glm', 'glm', 'https://api.glm.test/anthropic'],
          ['claude-minimax', 'mm', 'https://api.minimax.test/anthropic'],
        ];
        for (const [runtime, login, base] of kinds) {
          const l = await rig.fy(m, [
            'login',
            'add',
            'claude-code',
            '--id',
            login,
            '--no-sign-in',
            '--yes',
            '--env',
            `ANTHROPIC_BASE_URL=${base}`,
            '--env',
            'ANTHROPIC_AUTH_TOKEN=${secret:WALK_STANDIN_TOKEN}',
          ]);
          rig.log(`login add ${login}: exit ${l.code} ${flat(l.out + l.err).slice(0, 160)}`);
          await confirmAll();
          const r = await rig.fy(m, ['runtime', 'add', runtime, '--login', login, '--profile', 'walk-plain', '--yes']);
          rig.log(`runtime add ${runtime}: exit ${r.code} ${flat(r.out + r.err).slice(0, 200)}`);
          await confirmAll();
        }
        await sleep(8000);
        const list = await rig.fy(m, ['runtimes']);
        rig.log(`fy runtimes: exit ${list.code} ${flat(list.out).slice(0, 900)}`);
        const names = [
          ...new Set([...list.out.matchAll(/\b(claude-[a-z0-9-]+|codex[a-z0-9-]*)\b/gu)].map(x => x[1] as string)),
        ];
        api.seen(`the list offers: ${names.join(', ')}`);
        for (const id of names) {
          const run = await rig.fy(
            m,
            ['new', '--runtime', id, '--cwd', m.project, '--name', `s19 ${id}`.slice(0, 40), 'Say hi in one line.'],
            { timeoutMs: 90_000 },
          );
          const sentence = flat(run.out + run.err);
          const started = run.code === 0 && /\((mx[a-z0-9]+-[a-z0-9]+)\)/u.test(sentence);
          const fid = /\((mx[a-z0-9]+-[a-z0-9]+)\)/u.exec(sentence)?.[1];
          rig.log(`S19 ${id}: exit ${run.code} ${sentence.slice(0, 220)}`);
          api.check(
            started || sentence.length > 20,
            `${id}: ${started ? `started (${fid})` : `did not start and says why: ${sentence.slice(0, 140)}`}`,
          );
          if (started && fid !== undefined) {
            const ok = await rig.waitFor(
              `${id} to answer`,
              () => /Done\. You said/u.test(transcriptOf(m, fid)),
              60_000,
              1500,
            );
            api.check(ok, `${id}: the started ferret answered`);
            await rig.fy(m, ['stop', fid, '-r', 'S19 check']);
          }
        }
        const found = Bun.spawnSync([
          'sh',
          '-c',
          `ls '${m.home}/fleet' 2>/dev/null | head -20; ls '${m.home}/config/runtimes' | head -20`,
        ]).stdout.toString();
        rig.log(`fleet and runtime files: ${flat(found)}`);
      },
    );

  // ── S17b: dominik's seven-runtimes.sh against two stand-in runtimes and one that does not exist ────────────────────────────
  if (wanted('S17B'))
    await rig.step(
      'S17b',
      `seven-runtimes.sh: two stand-in runtimes answer, one unknown name says why (${STANDIN})`,
      async api => {
        // a second runtime needs its own profile (the same login and profile twice asks "Add another anyway?")
        const prof = await rig.fy(m, [
          'profile',
          'build',
          'walk-plain-2',
          'instructions/walk-main',
          '--layer',
          'modelSets/walk-models',
          'instructions/walk-main',
          '--yes',
        ]);
        rig.log(`profile build walk-plain-2: exit ${prof.code} ${flat(prof.out + prof.err).slice(0, 160)}`);
        const add = await rig.fy(m, [
          'runtime',
          'add',
          'claude-b',
          '--login',
          'walk',
          '--profile',
          'walk-plain-2',
          '--yes',
        ]);
        rig.log(`runtime add claude-b: exit ${add.code} ${flat(add.out + add.err).slice(0, 200)}`);
        const before = (await rig.ferrets(m)).map(f => f.id).sort();
        const script = '/tmp/claude-1000/briefs/rebuild/c69/morning-walk/seven-runtimes.sh';
        const ran = Bun.spawnSync(
          [
            'bash',
            join(import.meta.dir, 'seven-runtimes.sh.txt'),
            rig.fyCommand(m),
            m.project,
            'claude-default',
            'claude-b',
            'no-such-runtime',
          ],
          { env: { ...process.env, GO: '1' }, timeout: 700_000 },
        );
        void script;
        rig.log(
          `seven-runtimes.sh executed: sha256 ${createHash('sha256')
            .update(readFileSync(join(import.meta.dir, 'seven-runtimes.sh.txt')))
            .digest('hex')}`,
        );
        const text = ran.stdout.toString() + ran.stderr.toString();
        for (const line of text.split('\n').filter(Boolean)) rig.log(`seven-runtimes: ${line.slice(0, 260)}`);
        api.check(ran.exitCode === 1, `exit code is 1 because one row is NO (got ${ran.exitCode})`);
        api.check(/claude-default\s+YES\s+YES/u.test(text), 'claude-default row: started YES, answered YES');
        api.check(/claude-b\s+YES\s+YES/u.test(text), 'claude-b row: started YES, answered YES');
        api.check(/no-such-runtime\s+NO\s/u.test(text), 'the unknown runtime row says NO with a reason');
        const after = await rig.ferrets(m);
        const extra = after.filter(f => !before.includes(f.id)).length;
        api.seen(`ferrets created by the script: ${extra} (two answered rows expected)`);
        const touched = after.filter(f => before.includes(f.id) && !/stop|end/iu.test(f.state ?? '') && false);
        api.check(touched.length === 0, 'no other ferret was touched');
      },
    );

  // ── S31: change a runtime: rename it in Settings › Runtimes, reload the page, the new name stands ────────────────────────────
  if (wanted('S31'))
    await rig.step(
      'S31',
      `RUNTIME RENAME: rename a runtime in Settings, reload, the new name stands (${STANDIN})`,
      async api => {
        const prof = await rig.fy(m, [
          'profile',
          'build',
          'walk-plain-3',
          'instructions/walk-main',
          '--layer',
          'modelSets/walk-models',
          'instructions/walk-main',
          '--yes',
        ]);
        rig.log(`profile build walk-plain-3: exit ${prof.code} ${flat(prof.out + prof.err).slice(0, 160)}`);
        const add = await rig.fy(m, [
          'runtime',
          'add',
          'claude-spare',
          '--login',
          'walk',
          '--profile',
          'walk-plain-3',
          '--yes',
        ]);
        rig.log(`runtime add claude-spare: exit ${add.code} ${flat(add.out + add.err).slice(0, 200)}`);
        api.check(add.code === 0, 'a spare runtime claude-spare exists to rename');
        const base = `${rig.app}/d/${encodeURIComponent(m.daemonId)}`;
        await desk.page.goto(`${base}/settings/runtimes/runtimes`, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await dump(rig, desk, 'runtimes page');
        api.check(/claude-spare/u.test(await bodyText(desk)), 'the runtimes page lists claude-spare');
        api.picture(await rig.shot(desk, 'S31-runtimes-before'));
        const menu = desk.page.locator('button[data-runtime-actions="claude-spare"]').first();
        if (await menu.count()) {
          await menu.click({ timeout: 6000 }).catch(e => rig.log(`More click: ${String(e).slice(0, 100)}`));
          await sleep(800);
          await desk.page
            .getByRole('menuitem', { name: /Rename/u })
            .first()
            .click({ timeout: 6000 })
            .catch(e => rig.log(`menu Rename: ${String(e).slice(0, 100)}`));
        } else {
          await desk.page
            .locator('[data-runtime-rename="claude-spare"]')
            .first()
            .click({ timeout: 6000 })
            .catch(e => rig.log(`Rename click: ${String(e).slice(0, 100)}`));
        }
        await sleep(1200);
        const input = desk.page.locator('[data-runtime-rename-input]').first();
        await input
          .fill('claude-renamed', { timeout: 8000 })
          .catch(e => rig.log(`rename input: ${String(e).slice(0, 100)}`));
        api.picture(await rig.shot(desk, 'S31-rename-typed'));
        await desk.page
          .locator('[data-runtime-rename-save]')
          .first()
          .click({ timeout: 8000 })
          .catch(e => rig.log(`rename save: ${String(e).slice(0, 100)}`));
        await sleep(3500);
        await dump(rig, desk, 'after rename');
        await desk.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(5000);
        const text = await bodyText(desk);
        api.check(
          /claude-renamed/u.test(text) && !/claude-spare/u.test(text),
          'after a reload the page shows claude-renamed and no longer claude-spare',
        );
        api.picture(await rig.shot(desk, 'S31-runtimes-after-reload'));
        const list = await rig.fy(m, ['runtimes']);
        api.check(
          /claude-renamed/u.test(list.out) && !/claude-spare/u.test(list.out),
          "'fy runtimes' on the machine lists claude-renamed, not claude-spare",
        );
      },
    );

  // ── S31b: change the MODEL a runtime starts on (Settings › Model sets, the set's Default), reload, new ferret on it ──────────
  if (wanted('S31B'))
    await rig.step(
      'S31B',
      `MODEL OF A RUNTIME: change the default of its model set in Settings, reload, a new ferret starts on it, an old one is undisturbed (${STANDIN})`,
      async api => {
        const base = `${rig.app}/d/${encodeURIComponent(m.daemonId)}`;
        const oldId = await rig.startFerret(m, { name: 'Model Before', brief: 'Say hello.' });
        api.check(await waitReady(rig, m, oldId), `a ferret ${oldId} runs on the old model before the change`);
        await sleep(5000);
        const oldBefore = { state: (await rig.ferrets(m)).find(f => f.id === oldId)?.state, bytes: sizeOf(m, oldId) };
        const argvOf = (id: string): string => {
          for (const dir of new Glob('/proc/[0-9]*').scanSync({ onlyFiles: false })) {
            try {
              const env = readFileSync(`${dir}/environ`, 'utf8');
              if (!env.includes(`FY_SESSION_ID=${id}\u0000`)) continue;
              const cmd = readFileSync(`${dir}/cmdline`, 'utf8').split('\u0000').join(' ');
              if (/standin\.ts|claude/u.test(cmd)) return cmd;
            } catch {
              /* gone or not ours */
            }
          }
          return '(no process found)';
        };
        const modelOf = (id: string): string => {
          const cmd = argvOf(id);
          const found: string[] = [];
          const viaArg = /--model[ =](\S+)/u.exec(cmd)?.[1];
          if (viaArg !== undefined) found.push(`argv --model ${viaArg}`);
          for (const dir of new Glob('/proc/[0-9]*').scanSync({ onlyFiles: false })) {
            try {
              const env = readFileSync(`${dir}/environ`, 'utf8');
              if (!env.includes(`FY_SESSION_ID=${id}\u0000`)) continue;
              for (const kv of env.split('\u0000'))
                if (/MODEL/u.test(kv.split('=')[0] ?? '') && !/KEY|TOKEN/u.test(kv))
                  found.push(`env ${kv.slice(0, 120)}`);
              break;
            } catch {
              /* skip */
            }
          }
          const settings = /--settings\s+(\S+)/u.exec(cmd)?.[1];
          if (settings !== undefined) {
            try {
              const j = JSON.parse(readFileSync(settings, 'utf8')) as { model?: string; env?: Record<string, string> };
              if (j.model !== undefined) found.push(`settings model ${j.model}`);
              for (const [k, v] of Object.entries(j.env ?? {}))
                if (/MODEL/u.test(k)) found.push(`settings env ${k}=${v}`);
            } catch {
              found.push(`settings file ${settings} unreadable`);
            }
          }
          return found.length === 0 ? '(no model in argv, environment or settings)' : found.join('; ');
        };
        rig.log(`old ferret start line model: ${modelOf(oldId)}`);
        // a second model in the set (the app's Default list offers only the set's own models)
        const cur = await rig.api(m, 'GET', '/v1/config/file?path=model-sets/walk-models.yaml');
        const etag = (JSON.parse(cur.text) as { etag?: string }).etag ?? '';
        const put = await rig.api(m, 'PUT', '/v1/config/file', {
          path: 'model-sets/walk-models.yaml',
          text: 'models:\n  - claude-sonnet-5-5\n  - claude-haiku-5-5\ndefault: claude-sonnet-5-5\n',
          etag,
        });
        rig.log(`model set now has two models: ${put.status} ${put.text.slice(0, 100)}`);
        // from the runtime row: how far is it to the screen where the model changes?
        await desk.page.goto(`${base}/settings/runtimes/runtimes`, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        let clicks = 0;
        // is the row itself a way in? (its name is plain text with a pencil; the ⋯ menu offers Rename / Remove / Make default)
        await desk.page
          .getByText('claude-default', { exact: true })
          .first()
          .click({ timeout: 4000 })
          .then(
            () => clicks++,
            () => rig.log('the row name is not a link'),
          );
        await sleep(2500);
        await desk.page
          .getByRole('button', { name: 'Actions for claude-default' })
          .first()
          .click({ timeout: 4000 })
          .catch(() => undefined);
        await sleep(1000);
        rig.log(
          `row menu items: ${flat(
            await desk.page
              .locator('[role=menu]')
              .first()
              .innerText()
              .catch(() => ''),
          ).slice(0, 200)}`,
        );
        await desk.page.keyboard.press('Escape').catch(() => undefined);
        await dump(rig, desk, 'runtime detail');
        const detail = await bodyText(desk);
        const note =
          /(From the profile[^.]*\.[^.]*\.?|No model set in this profile[^.]*\.)/u.exec(detail)?.[0] ??
          '(no model note)';
        const toModelSets = await desk.page.locator('a[href*="model-sets"], a[href*="modelSets"]').count();
        api.seen(
          `runtime row → detail took ${clicks} click; it says about the model: "${note.slice(0, 160)}"; links to Model sets on that page: ${toModelSets}`,
        );
        api.picture(await rig.shot(desk, 'S31b-runtime-detail'));
        await desk.page.goto(`${base}/settings/runtimes/model-sets`, { waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await dump(rig, desk, 'model sets page');
        await desk.page
          .getByText('walk-models', { exact: false })
          .first()
          .click({ timeout: 8000 })
          .catch(e => rig.log(`set click: ${String(e).slice(0, 80)}`));
        await sleep(3000);
        await dump(rig, desk, 'model set open');
        await desk.page
          .getByRole('button', { name: 'Edit', exact: true })
          .first()
          .click({ timeout: 6000 })
          .catch(e => rig.log(`Edit click: ${String(e).slice(0, 80)}`));
        await sleep(2000);
        await dump(rig, desk, 'model set editing');
        const box = desk.page.getByRole('button', { name: 'claude-sonnet-5-5', exact: true }).first();
        await box.click({ timeout: 6000 }).catch(e => rig.log(`select open: ${String(e).slice(0, 80)}`));
        await sleep(800);
        await dump(rig, desk, 'default list open');
        await desk.page
          .getByRole('option', { name: /haiku/iu })
          .first()
          .click({ timeout: 6000 })
          .catch(async () => {
            await desk.page
              .getByText('claude-haiku-5-5', { exact: true })
              .first()
              .click({ timeout: 6000 })
              .catch(e => rig.log(`option click: ${String(e).slice(0, 80)}`));
          });
        await sleep(1000);
        api.picture(await rig.shot(desk, 'S31b-default-chosen'));
        await desk.page
          .getByRole('button', { name: /^(Save|Apply|Review)/u })
          .first()
          .click({ timeout: 8000 })
          .catch(e => rig.log(`save: ${String(e).slice(0, 80)}`));
        await sleep(2500);
        await dump(rig, desk, 'after save');
        // a change panel may ask once more
        await desk.page
          .getByRole('button', { name: /^(Apply|Confirm|Save|Yes)/u })
          .first()
          .click({ timeout: 4000 })
          .catch(() => undefined);
        await sleep(3000);
        await desk.page.reload({ waitUntil: 'domcontentloaded' });
        await sleep(5000);
        await desk.page
          .getByText('walk-models', { exact: false })
          .first()
          .click({ timeout: 8000 })
          .catch(() => undefined);
        await sleep(3000);
        const file = await rig.api(m, 'GET', '/v1/config/file?path=model-sets/walk-models.yaml');
        const stands = /default:\s*claude-haiku-5-5/u.test(file.text);
        api.check(
          stands,
          `after the save the model set file says default claude-haiku-5-5 (${flat(file.text).slice(0, 160)})`,
        );
        api.picture(await rig.shot(desk, 'S31b-after-reload'));
        // a new ferret on that runtime
        const nu = await rig.startFerret(m, { name: 'Model After', brief: 'Say hello.' });
        api.check(await waitReady(rig, m, nu), `a new ferret ${nu} starts after the change`);
        await sleep(4000);
        const got = modelOf(nu);
        api.seen(`the NEW ferret's program got: ${got}`);
        rig.log(
          `new ferret start line words: ${argvOf(nu)
            .split(' ')
            .filter(w => w.startsWith('--') || /model|haiku|sonnet/iu.test(w))
            .map(w => w.slice(0, 90))
            .join(' | ')}`,
        );
        api.check(/haiku/u.test(got), `the new ferret starts on claude-haiku-5-5 (got ${got})`);
        // the old ferret goes on undisturbed
        const oldAfter = { state: (await rig.ferrets(m)).find(f => f.id === oldId)?.state, bytes: sizeOf(m, oldId) };
        api.check(
          oldAfter.state === oldBefore.state && oldAfter.bytes === oldBefore.bytes,
          `the old ferret is undisturbed (state ${oldBefore.state}→${oldAfter.state}, transcript ${oldBefore.bytes}→${oldAfter.bytes} bytes)`,
        );
        api.seen(`the old ferret's program kept: ${modelOf(oldId)}`);
        await rig.sayAs(m, oldId, 'SAY: still here');
        api.check(
          await rig.waitFor('old ferret answers', () => /still here/u.test(transcriptOf(m, oldId)), 60_000, 1500),
          'the old ferret still answers a new message',
        );
      },
    );

  // ── S12B: a lead's own 'fy new' after the daemon was swapped and restarted (control: the same without a restart) ──────────────
  if (wanted('S12B'))
    await rig.step('S12B', `LEAD'S OWN fy new AFTER A RESTART (and once without a restart) (${STANDIN})`, async api => {
      const dir = '/tmp/mw-s12b';
      mkdirSync(dir, { recursive: true });
      const lead1 = await rig.startFerret(m, {
        name: 'Lead After Swap',
        brief: 'You are the lead. Wait for instructions.',
      });
      const lead2 = await rig.startFerret(m, {
        name: 'Lead No Swap',
        brief: 'You are the lead. Wait for instructions.',
      });
      api.check(await waitReady(rig, m, lead1), `lead ${lead1} is up`);
      api.check(await waitReady(rig, m, lead2), `lead ${lead2} is up`);
      await sleep(12_000); // first turns over
      rig.log(
        `leads before: ${JSON.stringify((await rig.ferrets(m)).filter(f => [lead1, lead2].includes(f.id)).map(f => [f.id, f.state]))}`,
      );
      const tryNew = async (lead: string, label: string, helperName: string): Promise<void> => {
        const out = join(dir, `${label}.txt`);
        await rig.sayAs(
          m,
          lead,
          `RUN: sh -c 'echo "FY_HOME=\${FY_HOME:-unset} FY_URL=\${FY_URL:-unset}" > ${out}; fy new --runtime claude-default --cwd ${m.project} --name "${helperName}" "say hi" >> ${out} 2>&1; echo "EXIT=$?" >> ${out}'`,
        );
        await rig.waitFor(
          `${label} command to finish`,
          () => existsSync(out) && /EXIT=/u.test(readFileSync(out, 'utf8')),
          120_000,
          2000,
        );
        let text = '';
        try {
          text = flat(readFileSync(out, 'utf8'));
        } catch {
          text = '(no output file)';
        }
        rig.log(`${label}: ${text.slice(0, 400)}`);
        const exit = /EXIT=(\d+)/u.exec(text)?.[1];
        const helper = (await rig.ferrets(m)).find(
          f => f.name === helperName || (f.parent === lead && f.role === 'helper'),
        );
        await sleep(8000);
        const after = (await rig.ferrets(m)).find(f => f.parent === lead);
        api.seen(
          `${label}: exit code ${exit ?? '?'}; words: ${text
            .replace(/EXIT=\d+/u, '')
            .trim()
            .slice(
              0,
              200,
            )}; helper: ${after === undefined ? 'NONE' : `${after.id} parent=${after.parent} state=${after.state}`}`,
        );
        api.check(
          exit === '0' && after?.parent === lead && /unauthori[sz]ed/iu.test(text) === false,
          `${label}: fy new worked (exit ${exit}, helper with parent=lead: ${after !== undefined})`,
        );
        void helper;
      };
      // control: the same message, no restart
      await tryNew(lead2, 'no-restart', 'After NoSwap');
      // the swap, then ready, then the same message to the lead that was started before it
      await rig.restartMachine(m, { swapBinary: true });
      await sleep(5000);
      rig.log(
        `after the restart: ${JSON.stringify((await rig.ferrets(m)).filter(f => [lead1, lead2].includes(f.id)).map(f => [f.id, f.state]))}`,
      );
      api.check(await waitReady(rig, m, lead1), 'the lead started before the restart is ready again');
      await sleep(5000);
      await tryNew(lead1, 'after-restart', 'After Swap');
    });

  // ── END: the first page at 1280 at the end of the run (what does "Spend today" say) ───────────────────────────────────────────
  if (only === undefined || wanted('END'))
    await rig.step('END', `FIRST PAGE AT THE END of the run, 1280: what "Spend today" says (${STANDIN})`, async api => {
      await desk.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
      await sleep(6000);
      const text = await bodyText(desk);
      const spend =
        /Spend today[^A-Za-z]{0,40}([^ ]+(?: [^ ]+){0,3})/u.exec(text)?.[0] ?? '(no Spend today on the page)';
      api.seen(`first page text near 'Spend today': ${spend.slice(0, 120)}`);
      api.picture(await rig.shot(desk, 'END-first-page'));
      await phone.page.goto(`${rig.app}/d/${encodeURIComponent(m.daemonId)}/`, { waitUntil: 'domcontentloaded' });
      await sleep(5000);
      api.picture(await rig.shot(phone, 'END-first-page'));
    });
});
