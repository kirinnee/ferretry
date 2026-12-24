/**
 * "A FERRET JUST ASKED SOMETHING" in a real browser (390 px, touch) over the real daemon.
 *
 * A ferret's pane stands on a tool-permission dialog (the stand-in `claude` draws it when it is sent `ASK`); the daemon's own turn
 * watch reads it as `needs-input` and `GET /v1/ferrets/:id/prompt` answers it. A question becomes an Agenda item only after a minute,
 * so until then an empty Inbox must say so, and never "All done". The words are made up. With FY_AGENDA_SHOTS_DIR set it also
 * saves pictures.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';
import { pageSettled } from '../support/browser/index.ts';
import { plantExtraFerret, TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
const shots = process.env.FY_AGENDA_SHOTS_DIR;
const HELPER = 'mwbn0004-6e66d5d9';
const JUST = 'A ferret just asked something. If it still needs you in a minute, it shows here.';
const ALL_DONE = 'All done. Nothing needs an answer.';

let world: World;
let page: Page;
let context: BrowserContext;

beforeAll(async () => {
  if (shots !== undefined) await mkdir(shots, { recursive: true });
  world = await startWorld({
    seed: 11,
    talk: true,
    board: false,
    plant: async home => {
      await plantExtraFerret(home, { id: HELPER, name: 'Hel', role: 'helper', parent: TALK_FERRET });
      // A sandbox cannot reach the update source: that panel would say "Could not check updates" and the first page says nothing else.
      await writeFile(
        join(home, 'config', 'plugins.yaml'),
        'work: on\nplugins:\n  git-accounts: off\n  pulls: off\n  shells: off\n  ferretry-harness: off\n  updates: off\n',
      );
    },
  });
  const hostFile = JSON.parse((await world.adminCall('GET', '/v1/config/file?path=host.yaml')).text) as {
    etag: string;
  };
  const named = await world.adminCall('PUT', '/v1/config/file', {
    path: 'host.yaml',
    text: 'name: Garden computer\n',
    etag: hostFile.etag,
  });
  if (named.status !== 200)
    throw new Error('naming the machine answered ' + named.status + ': ' + named.text.slice(0, 200));
  const target = await world.pairTarget();
  ({ context, page } = await world.phone());
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
});

afterAll(async () => {
  await world?.stop();
});

const sleep = (ms: number) => page.waitForTimeout(ms);
const agendaUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/agenda`;
const firstPageUrl = () => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}`;
const body = (): Promise<string> => page.locator('body').innerText();
const shot = async (name: string): Promise<void> => {
  if (shots !== undefined) await page.screenshot({ path: `${shots}/${name}.jpg`, type: 'jpeg', quality: 80 });
};

const closeBanners = async (): Promise<void> => {
  const card = page
    .getByText('Name this machine')
    .first()
    .locator('xpath=ancestor::*[.//button[normalize-space()="Not now"]][1]')
    .getByRole('button', { name: 'Not now' });
  await card.waitFor({ timeout: 6_000 }).catch(() => undefined);
  if ((await card.count()) > 0) await card.click({ timeout: 5_000 }).catch(() => undefined);
  for (let round = 0; round < 4; round += 1) {
    const close = page.locator('button[aria-label^="Dismiss" i], button[aria-label^="Close" i]').first();
    if ((await close.count()) === 0 || !(await close.isVisible())) return;
    await close.click().catch(() => undefined);
    await sleep(300);
  }
};

/** The empty Inbox, "Needs an answer". */
const openInbox = async (): Promise<void> => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(agendaUrl());
  await page.locator('[data-place="inbox"]').first().waitFor({ timeout: 90_000 });
  await sleep(1_500);
  await closeBanners();
  await page.locator('[data-place="inbox"]').first().click();
  await sleep(1_000);
};

const jsonOf = (text: string): Record<string, unknown> => JSON.parse(text) as Record<string, unknown>;
const prompt = async (ferret: string): Promise<Record<string, unknown>> =>
  jsonOf((await world.adminCall('GET', `/v1/ferrets/${ferret}/prompt`)).text);
const start = async (ferret: string): Promise<void> => {
  const withPath = world.withTalkPath;
  if (withPath === undefined) throw new Error('this world has no talking path');
  await withPath(async () => {
    let answer = await world.adminCall('POST', `/v1/ferrets/${ferret}/resume`, {});
    // The daemon may have looked for the harness a moment ago on another PATH: a 409 "not installed" is tried again.
    for (let again = 0; again < 10 && answer.status === 409; again += 1) {
      await new Promise(done => setTimeout(done, 3_000));
      answer = await world.adminCall('POST', `/v1/ferrets/${ferret}/resume`, {});
    }
    if (answer.status !== 200) throw new Error(`starting ${ferret} answered ${answer.status}: ${answer.text.slice(0, 200)}`);
    for (let wait = 0; wait < 100; wait += 1) {
      const state = (jsonOf((await world.adminCall('GET', `/v1/ferrets/${ferret}`)).text) as { state?: string }).state;
      if (state === 'working' || state === 'idle') return;
      await new Promise(done => setTimeout(done, 200));
    }
    throw new Error(`${ferret} did not start`);
  });
};
/** The ferret is sent `ASK`: its pane draws the dialog. Waits (in the daemon's own words) for `needs-input`; returns the ms it took. */
const ask = async (ferret: string): Promise<number> => {
  const sent = await world.adminCall('POST', `/v1/ferrets/${ferret}/send`, { message: 'ASK about the garden leaves', now: true });
  // 409: typed into the box but not seen there yet (the stand-in redraws at once); it still arrives, and the daemon's own read below is the proof.
  expect([200, 409], sent.text.slice(0, 200)).toContain(sent.status);
  const at = Date.now();
  for (let wait = 0; wait < 300; wait += 1) {
    if ((await prompt(ferret)).turnState === 'needs-input') return Date.now() - at;
    await new Promise(done => setTimeout(done, 200));
  }
  throw new Error(`${ferret} never read as needs-input: ${JSON.stringify(await prompt(ferret)).slice(0, 300)}`);
};
/** The dialog is answered through the daemon's own route (it types the digit into the pane). */
const approve = async (ferret: string): Promise<void> => {
  const shown = (await prompt(ferret)).permissionRequest as { id?: string } | undefined;
  expect(shown?.id, 'the prompt names its request').toBeDefined();
  const answered = await world.adminCall('POST', `/v1/ferrets/${ferret}/permission`, {
    kind: 'choice',
    requestId: shown?.id,
    number: 1,
  });
  console.log('APPROVE ' + ferret + ' ' + answered.status + ' ' + answered.text.slice(0, 200));
  expect(answered.status, answered.text.slice(0, 200)).toBe(200);
  // The stand-in's turn ends the way a harness's does: an assistant record.
  if (ferret === TALK_FERRET) world.talk?.transcript.append(['Done with the garden leaves.']);
  for (let wait = 0; wait < 150; wait += 1) {
    if ((await prompt(ferret)).turnState !== 'needs-input') return;
    await new Promise(done => setTimeout(done, 200));
  }
  throw new Error(`${ferret} still needs input after the answer: ${JSON.stringify(await prompt(ferret)).slice(0, 400)}`);
};

/** Watches the page text every 100 ms: how many frames said each thing. */
const watchStart = async (): Promise<void> => {
  await page.evaluate(
    ({ just, done }) => {
      const state = { frames: 0, just: 0, done: 0, checking: 0, other: 0, flips: [] as string[], last: '' };
      (window as unknown as { __watch: typeof state }).__watch = state;
      const timer = setInterval(() => {
        const text = document.body.innerText;
        const now = text.includes(just) ? 'just' : text.includes(done) ? 'done' : /Checking/u.test(text) ? 'checking' : 'other';
        state.frames += 1;
        state[now] += 1;
        if (now !== state.last) {
          state.flips.push(`${state.frames}:${now}`);
          state.last = now;
        }
      }, 100);
      (window as unknown as { __watchStop: () => void }).__watchStop = () => clearInterval(timer);
    },
    { just: JUST, done: ALL_DONE },
  );
};
const watchEnd = async () =>
  await page.evaluate(() => {
    (window as unknown as { __watchStop: () => void }).__watchStop();
    return (window as unknown as { __watch: Record<string, unknown> }).__watch;
  });

const waitFor = async (what: (text: string) => boolean, timeoutMs: number): Promise<number> => {
  const at = Date.now();
  while (Date.now() - at < timeoutMs) {
    if (what(await body())) return Date.now() - at;
    await sleep(100);
  }
  throw new Error(`not within ${timeoutMs} ms; the page says: ${(await body()).replace(/\s+/gu, ' ').slice(0, 400)}`);
};

test('1 to 3: an empty Inbox says All done; a ferret parked on a question turns it into the sentence by itself; the answer brings All done back', async () => {
  await start(TALK_FERRET);
  await openInbox();
  const first = await body();
  console.log('STEP1 text has all-done=' + first.includes(ALL_DONE) + ' just=' + first.includes(JUST));
  expect(first, 'step 1: all done').toContain(ALL_DONE);
  await shot('just-asked-1-all-done-390');
  const reading = await ask(TALK_FERRET);
  console.log(`STEP2 the daemon read needs-input after ${reading} ms`);
  const took = await waitFor(text => text.includes(JUST), 60_000);
  console.log(`STEP2 the open page said the sentence ${took} ms after the daemon read it`);
  expect(await body(), 'step 2: never "All done" above the sentence').not.toContain(ALL_DONE);
  await shot('just-asked-2-sentence-390');
  await page.setViewportSize({ width: 1280, height: 900 });
  await sleep(800);
  await shot('just-asked-2-sentence-1280');
  await page.setViewportSize({ width: 390, height: 844 });
  await sleep(500);
  await approve(TALK_FERRET);
  const back = await waitFor(text => text.includes(ALL_DONE), 60_000);
  console.log(`STEP3 All done came back ${back} ms after the answer`);
  expect(await body()).not.toContain(JUST);
});

test('7: with first-run setup put away the first page says Nothing needs you; a ferret parked on a question makes it say it just asked; the answer brings Nothing back', async () => {
  console.log('STEP7 before: prompt ' + JSON.stringify(await prompt(TALK_FERRET)));
  console.log('STEP7 before: list ' + (await world.adminCall('GET', '/v1/ferrets')).text.slice(0, 700));
  // The passkey offer is a card that needs you too: it is put away the way "Not now" does (the page's own stored dismissal, per machine).
  await page.evaluate(daemon => localStorage.setItem(`fy-passkey-nudge-dismissed-v1:${daemon}`, '1'), world.daemonId);
  await page.goto(firstPageUrl());
  await sleep(2_500);
  await closeBanners();
  const skip = page.getByRole('button', { name: 'Skip for now' }).first();
  await skip.waitFor({ timeout: 30_000 }).catch(() => undefined);
  if ((await skip.count()) > 0) await skip.click();
  // The passkey offer is a card that needs you too: put it away ("Not now") so only the ferret can make the page say anything.
  for (let turn = 0; turn < 20 && (await page.getByText('Add a passkey for this device').count()) > 0; turn += 1) {
    await page.getByRole('button', { name: 'Not now' }).first().click({ timeout: 5_000 }).catch(() => undefined);
    await sleep(700);
  }
  console.log('STEP7 passkey card still there: ' + ((await page.getByText('Add a passkey for this device').count()) > 0));
  await sleep(1_000);
  const NOTHING = 'Nothing needs you right now.';
  const calm = await waitFor(text => text.includes(NOTHING), 60_000);
  console.log('STEP7 the first page said Nothing needs you ' + calm + ' ms after the setup was put away');
  await shot('just-asked-7-first-page-nothing-390');
  await ask(TALK_FERRET);
  const said = await waitFor(text => text.includes('A ferret just asked something') && !text.includes(NOTHING), 60_000);
  console.log('STEP7 the first page said it just asked ' + said + ' ms later');
  await shot('just-asked-7-first-page-asked-390');
  await approve(TALK_FERRET);
  const back = await waitFor(text => text.includes(NOTHING) && !text.includes('A ferret just asked something'), 60_000);
  console.log('STEP7 Nothing came back ' + back + ' ms after the answer');
});

test('4: a question left alone past its minute becomes the real item and the sentence goes', async () => {
  await openInbox();
  await ask(TALK_FERRET);
  await waitFor(text => text.includes(JUST), 60_000);
  const at = Date.now();
  const took = await waitFor(text => !text.includes(JUST) && !text.includes(ALL_DONE), 300_000);
  console.log(`STEP4 the sentence went and an item stood after ${Math.round((Date.now() - at) / 1000)} s (${took} ms of waiting)`);
  expect(await page.locator('[data-ask]').count(), 'the item is a row of the Inbox').toBeGreaterThan(0);
  await shot('just-asked-4-item-390');
  await approve(TALK_FERRET);
  await waitFor(text => text.includes(ALL_DONE), 120_000);
});

test('5 to 7: a helper whose lead runs keeps All done; the lead stops: the sentence; it stands 30 s without flipping; the first page says it too', async () => {
  await start(HELPER);
  await openInbox();
  await ask(HELPER);
  const kept = await watchStart().then(async () => {
    await sleep(8_000);
    return await watchEnd();
  });
  console.log('STEP5 while the lead runs ' + JSON.stringify(kept));
  expect((kept as { just: number }).just, 'no sentence while the lead can answer').toBe(0);
  const stopped = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/stop`, {});
  expect(stopped.status, stopped.text.slice(0, 200)).toBe(200);
  const came = await waitFor(text => text.includes(JUST), 60_000);
  console.log(`STEP5 the lead stopped: the sentence came ${came} ms later`);
  // 6a: the sentence stands 15 s, nothing else changes: watched every 100 ms, requests counted by the daemon's own meter.
  world.resetCounters();
  await watchStart();
  await sleep(15_000);
  const quiet = (await watchEnd()) as { frames: number; just: number; done: number; checking: number; other: number; flips: string[] };
  const quietMeter = world.routeEntries();
  const quietLists = quietMeter.filter(entry => entry.route === 'GET /v1/ferrets').length;
  const quietPrompts = quietMeter.filter(entry => entry.route === 'GET /v1/ferrets/:ferretId/prompt').length;
  console.log('STEP6a ' + JSON.stringify({ ...quiet, lists: quietLists, prompts: quietPrompts }));
  expect(quiet.done, 'step 6: never All done in between').toBe(0);
  expect(quiet.checking, 'step 6: never Checking in between').toBe(0);
  expect(quiet.other, 'step 6: no other text in between').toBe(0);
  // 6b: ANOTHER ferret (the stopped lead) changes every second for 15 s: the list is read at most once per 5 s, the text does not move.
  world.resetCounters();
  await watchStart();
  for (let second = 1; second <= 15; second += 1) {
    const renamed = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/rename`, { title: `Garden leaves round ${second}` });
    if (second === 1) console.log('STEP6b rename answered ' + renamed.status + ' ' + renamed.text.slice(0, 120));
    await sleep(1_000);
  }
  const busy = (await watchEnd()) as { frames: number; just: number; done: number; checking: number; other: number; flips: string[] };
  const busyMeter = world.routeEntries();
  const busyLists = busyMeter.filter(entry => entry.route === 'GET /v1/ferrets').length;
  const busyPrompts = busyMeter.filter(entry => entry.route === 'GET /v1/ferrets/:ferretId/prompt').length;
  console.log('STEP6b ' + JSON.stringify({ ...busy, lists: busyLists, prompts: busyPrompts }));
  expect(busy.done, 'step 6b: never All done in between').toBe(0);
  expect(busy.checking, 'step 6b: never Checking in between').toBe(0);
  expect(busy.other, 'step 6b: no other text in between').toBe(0);
  expect(busyLists, 'step 6b: at most one list read per 5 s (3 in 15 s, one more for the edge)').toBeLessThanOrEqual(4);
});
