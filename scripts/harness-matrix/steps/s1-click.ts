/**
 * Step 1c — the REAL click of step 1: the real signed app in headless real Chrome, paired to this world's compiled daemon, then
 * "+ New ferret" -> Works in (the project the matrix made) -> the runtime the matrix made (`ctx.runtime`) -> a first task -> Start.
 *   a. Start pressed while the runtime's program REFUSES (the program in the PATH is swapped for a file that exits 1): the app must say
 *      it failed, in its own words (recorded), and no ferret may run;
 *   b. the program put back, the SAME Start pressed again: must not be refused for the first press and must start a ferret
 *      (the app navigates to it); the made-up model server must receive the first task exactly once and answer.
 * Red twin: Codex on 21c52784ee ("the ferret's assigned task could not be typed into its pane": a second press stays refused).
 *
 * RIG OR PRODUCT: a failure of the rig (no site, Chrome would not start, pairing failed, the app newer than the daemon, a click target absent
 * or Start disabled BEFORE the press, any error that is not the product's answer) returns `facts.rig = '<reason>'` and is never red.
 * RED only when a press happened and the app / daemon answered wrongly.
 *
 * THE APP IS THE DAEMON'S OWN: the signed site is picked by the sha the build folder says it was compiled from (`--build <dir>`'s BUILT-FROM-SHA,
 * already checked by matrix.ts) from `${HM_SITES:-$HOME/hm/sites}/<sha>-normal` (made by `click/build-site.sh` in a checkout of that sha;
 * `click/ensure-sites.sh <sha>…` makes the missing ones through remote.sh). A site of another sha is refused as RIG: an app newer than its daemon says
 * "This app is newer than <machine>" and cannot pair.
 *
 * BUILD KIND: NORMAL only (cbin `<sha>-normal`; pairing ends in a passkey made by Chrome's virtual authenticator; the app is served as
 * https://ferretry.pages.dev). The TEST kind (FY_TRY_INSTANCE) needs port 7457 + FY_PREVIEW_INSTANCE=1 and is refused as RIG.
 * Chrome has an end time: it is launched through `timeout 600`, so it dies by itself after 10 minutes whatever happens to this process.
 * NEEDS ON THE SERVER: Chrome (/usr/bin/google-chrome), network for `playwright-core@1.62.1` on the first run. SERVERS ONLY.
 */
import { chmodSync, existsSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import {
  type Ctx,
  type Facts,
  type StepDef,
  answeredNonce,
  lastSeen,
  listFerrets,
  newNonce,
  sleep,
  typedNonce,
  waitFor,
  waitSaid,
} from '../ctx.ts';
import { openClick } from '../click/browser.ts';

const CLICK_NONCE = newNonce();
const TASK = `${CLICK_NONCE} Please say CLICK-FIRST-TASK-7731 back to me.`;
const FERRET_ID = /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u;
const flat = (text: string): string => text.replace(/\s+/gu, ' ').trim();
const readText = (file: string): string => (existsSync(file) ? readFileSync(file, 'utf8').trim() : '');

/** Swaps the program in the world's PATH for one that refuses (exit 1), or puts the real one back. */
const programFile = (ctx: Ctx): string => join(ctx.world.bin, ctx.program.binaryName);
const refuse = (ctx: Ctx): string => {
  const file = programFile(ctx);
  const real = readlinkSync(file);
  rmSync(file);
  writeFileSync(file, '#!/bin/sh\necho "matrix: this program refuses to start" >&2\nexit 1\n');
  chmodSync(file, 0o755);
  return real;
};
const restore = (ctx: Ctx, real: string): void => {
  rmSync(programFile(ctx), { force: true });
  symlinkSync(real, programFile(ctx));
};

/** The build under test, from the command line matrix.ts was given (it already refused a folder that is not its sha). */
const buildUnderTest = (): { dir: string; sha: string } | undefined => {
  const at = process.argv.indexOf('--build');
  const dir = at < 0 ? '' : resolve(process.argv[at + 1] ?? '');
  const sha = dir === '' ? '' : readText(join(dir, 'BUILT-FROM-SHA'));
  return sha === '' ? undefined : { dir, sha };
};

class Rig extends Error {}
const rigIf = (bad: boolean, reason: string): void => {
  if (bad) throw new Rig(reason);
};

export const s1c: StepDef = {
  id: '1c',
  name: 'Start by the real click, a failed start pressed again',
  startsOn: 'build',
  async run(ctx): Promise<Facts> {
    const facts: Facts = { runtime: ctx.runtime, program: ctx.program.harness, pressed: 0 };
    let real = '';
    let click: Awaited<ReturnType<typeof openClick>> | undefined;
    try {
      // 1. the site of the daemon's own sha
      const build = buildUnderTest();
      rigIf(
        build === undefined,
        'the build folder says no sha (BUILT-FROM-SHA) or --build is not on the command line: the site cannot be picked',
      );
      const { dir, sha } = build as { dir: string; sha: string };
      facts.buildSha = sha;
      rigIf(/-(test|rc)$/u.test(basename(dir)), `build kind of ${basename(dir)} is not supported (normal only)`);
      const site =
        process.env.HM_SITE ??
        join(process.env.HM_SITES ?? join(process.env.HOME ?? homedir(), 'hm', 'sites'), `${sha}-normal`);
      rigIf(
        !existsSync(join(site, 'index.html')),
        `no signed site for ${sha.slice(0, 10)} at ${site}: run click/ensure-sites.sh ${sha}`,
      );
      const siteSha = readText(join(site, 'BUILT-FROM-SHA'));
      facts.siteSha = siteSha;
      rigIf(
        siteSha !== sha,
        `the site is built from ${siteSha.slice(0, 10)} but the daemon from ${sha.slice(0, 10)}: an app newer or older than its daemon cannot pair`,
      );

      // 2. the project, Chrome, pairing
      const projectName = 'Matrix Project';
      const added = ctx.world.fy(['project', 'add', ctx.world.project, '--name', projectName]);
      ctx.log(`project add: exit ${String(added.code)} ${flat(added.out + added.err).slice(0, 160)}`);
      rigIf(added.code !== 0, `fy project add failed: ${flat(added.out + added.err).slice(0, 160)}`);
      const known = new Set((await listFerrets(ctx)).map(f => f.id));
      click = await openClick({ world: ctx.world, siteFolder: site, kind: 'normal', out: ctx.out, log: ctx.log }).catch(
        (error: unknown) => {
          const said = String(error);
          throw new Rig(
            /app is newer than/iu.test(said)
              ? `the app is newer than the daemon: ${said.slice(0, 300)}`
              : `Chrome or pairing did not work: ${said.slice(0, 400)}`,
          );
        },
      );
      const opened = click;
      const page = opened.page;
      const bodyText = async (): Promise<string> =>
        flat(
          await page
            .locator('body')
            .innerText()
            .catch(() => ''),
        );
      real = readlinkSync(programFile(ctx));

      // 3. the form; every failure up to the press is the rig's
      await sleep(2000);
      await page
        .getByRole('link', { name: '+ New ferret' })
        .or(page.getByRole('button', { name: '+ New ferret' }))
        .first()
        .click({ timeout: 30_000 });
      await sleep(2500);
      const useProject = page.getByText('Use a project', { exact: true });
      if (await useProject.isVisible().catch(() => false))
        await useProject.click({ timeout: 5000 }).catch(() => undefined);
      await sleep(800);
      // "Works in" is a button that opens a project switcher (the only project is also the form's default): choose the project in it, close it
      await page.locator('button', { hasText: projectName }).first().click({ timeout: 15_000 });
      await sleep(700);
      const dialog = page.getByRole('dialog');
      if (await dialog.isVisible().catch(() => false)) {
        await dialog
          .locator('button', { hasText: projectName })
          .first()
          .click({ timeout: 8000 })
          .catch(() => undefined);
        await sleep(600);
        if (await dialog.isVisible().catch(() => false)) await page.keyboard.press('Escape');
        await sleep(500);
      }
      const picked = await page
        .locator('button, [role=radio], [role=option], label', { hasText: ctx.runtime })
        .first()
        .click({ timeout: 6000 })
        .then(
          () => true,
          () => false,
        );
      if (!picked)
        await page
          .locator('#fy-new-ferret-runtime')
          .fill(ctx.runtime, { timeout: 5000 })
          .catch(() => undefined);
      await sleep(800);
      await page.locator('textarea, [contenteditable=true]').first().fill(TASK, { timeout: 15_000 });
      await opened.shot('form-filled');
      facts.formText = (await bodyText()).slice(0, 700);
      facts.blocker = flat(
        await page
          .locator('#fy-new-ferret-create-blocker')
          .innerText()
          .catch(() => ''),
      );

      // a press: the target must be there and enabled BEFORE (rig otherwise); after it, whatever the product answers is the product's
      const press = async (label: string): Promise<Record<string, unknown>> => {
        const start = page.getByRole('button', { name: /^Start/u }).first();
        // the first press needs a target: the rig's own page. The SECOND press follows a refused one: a Start that is gone or stays
        // disabled then is the very fault this row looks for (a refused start that locks the form), so it is answered, never RIG
        const second = label !== 'press-1-refused';
        const gone = !(await start.isVisible().catch(() => false));
        const disabled = !gone && !(await start.isEnabled().catch(() => false));
        if (second && (gone || disabled))
          return {
            skipped: gone
              ? `the Start button is not on the page after the refused first press (page: ${(await bodyText()).slice(0, 160)})`
              : `the Start button stays disabled after the refused first press (the form says: ${String(facts.blocker)})`,
            left: false,
            alert: '',
            url: page.url(),
          };
        rigIf(gone, `before ${label}: the Start button is not visible (page: ${(await bodyText()).slice(0, 160)})`);
        rigIf(disabled, `before ${label}: the Start button is disabled (the form says: ${String(facts.blocker)})`);
        const urlBefore = page.url();
        const t0 = Date.now();
        facts.pressed = Number(facts.pressed) + 1;
        await start.click({ timeout: 15_000 });
        // the end of a press: the page left the form for a ferret, or the form says it failed
        const ended = await waitFor(
          `${label} outcome`,
          async () =>
            page.url() !== urlBefore ||
            (await page
              .getByRole('alert')
              .first()
              .isVisible()
              .catch(() => false)),
          100_000,
          400,
        );
        await sleep(1500);
        const alert = flat(
          await page
            .getByRole('alert')
            .first()
            .innerText({ timeout: 2000 })
            .catch(() => ''),
        );
        await opened.shot(label);
        return {
          ended,
          ms: Date.now() - t0,
          url: page.url(),
          title: await page.title().catch(() => ''),
          alert,
          left: page.url() !== urlBefore,
          problems: opened.problems().slice(0, 6),
        };
      };

      // a. the program refuses
      const original = refuse(ctx);
      ctx.log(`program swapped for one that refuses (real: ${original})`);
      try {
        facts.first = await press('press-1-refused');
      } finally {
        restore(ctx, original);
        ctx.log('program put back');
      }
      const listAll = async (): Promise<{ id: string; state?: string }[]> =>
        (await listFerrets(ctx)).filter(f => !known.has(f.id));
      const afterFirst = await listAll();
      facts.afterFirst = afterFirst.map(f => `${f.id}/${f.state ?? '-'}`);

      // b. the same Start again, program back
      const firstLeft = (facts.first as { left: boolean }).left;
      const press2At = Date.now();
      // from the second press on, the page is read every 250 ms for up to 90 s: when does the task first stand on it (the page asks again by itself)
      let shownAfterMs = -1;
      // the chat's own sentence "no replies can be read for this ferret right now": when it first and last stood on the page (ms from the press)
      let alertFirstMs = -1;
      let alertLastMs = -1;
      let readingOn = !firstLeft;
      const reader = (async (): Promise<void> => {
        while (readingOn && Date.now() - press2At < 90_000) {
          const body = await bodyText().catch(() => '');
          if (body.includes('no replies can be read for this ferret')) {
            if (alertFirstMs < 0) alertFirstMs = Date.now() - press2At;
            alertLastMs = Date.now() - press2At;
          }
          if (body.includes('CLICK-FIRST-TASK-7731')) {
            shownAfterMs = Date.now() - press2At;
            return;
          }
          await sleep(250);
        }
      })();
      facts.second = firstLeft
        ? { skipped: 'the first press already left the form (the refusal did not hold)' }
        : await press('press-2-again');
      const second = facts.second as { url?: string; left?: boolean };
      const urlId = FERRET_ID.exec(second.url ?? page.url())?.[1] ?? '';
      const listed = (await listAll()).filter(f => !afterFirst.some(a => a.id === f.id));
      const id = urlId !== '' ? urlId : (listed[0]?.id ?? '');
      facts.ferretId = id;
      facts.ferretListed = listed.map(f => `${f.id}/${f.state ?? '-'}`);
      if (id !== '') {
        // the task typed in the app carries a nonce of its own (CLICK_NONCE); the program's answer to it counts, and its transcript must hold it
        facts.modelAnswered = await waitFor(
          'first task answered',
          () => answeredNonce(ctx, id, CLICK_NONCE),
          90_000,
          300,
        );
        facts.programSaid = (await waitSaid(ctx, [CLICK_NONCE])).has(CLICK_NONCE);
        // the program is told the first task as a pointer to the turn file the daemon wrote: typed once, and the file holds the words typed in the app
        facts.taskTyped = typedNonce(ctx, id, CLICK_NONCE);
        const seen = lastSeen(ctx, id);
        const path = seen?.userTexts.map(t => /(\S+\/turns\/turn-\d+\.md)/u.exec(t)?.[1]).find(p => p !== undefined);
        facts.turnFileHasTask =
          path !== undefined && existsSync(path) && readFileSync(path, 'utf8').includes('CLICK-FIRST-TASK-7731');
        // the page keeps reading the transcript by itself: it has 90 s from the second press to show the task; the seconds it took are a fact
        await reader;
        readingOn = false;
        facts.chatShowsTask = shownAfterMs >= 0;
        facts.chatShowedAfterMs = shownAfterMs;
        facts.chatAlertFirstMs = alertFirstMs;
        facts.chatAlertLastMs = alertLastMs;
      }
      facts.problemsAtEnd = opened.problems().slice(0, 8);
    } catch (error) {
      // a Rig is the rig's by name; anything else that threw is a rig fault too (a target that never came, a closed page), never the product's answer
      const where = Number(facts.pressed) === 0 ? 'before any press' : `after press ${String(facts.pressed)}`;
      // RIG only for a NAMED fault of the rig, or anything before the first press (nothing of the product was asked yet); a fault AFTER a press is the run's own failure: RED
      if (error instanceof Rig || Number(facts.pressed) === 0)
        facts.rig = error instanceof Rig ? error.message : `${where}: ${String(error).slice(0, 300)}`;
      else facts.broke = `${where}: ${String(error).slice(0, 300)}`;
    } finally {
      try {
        if (real !== '' && !existsSync(programFile(ctx))) restore(ctx, real);
        else if (real !== '' && !isLink(programFile(ctx))) restore(ctx, real);
      } catch {
        /* already back */
      }
      await click?.close().catch(() => undefined);
    }
    return facts;
  },
};

const isLink = (file: string): boolean => {
  try {
    readlinkSync(file);
    return true;
  } catch {
    return false;
  }
};
