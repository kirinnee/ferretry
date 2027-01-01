/**
 * FROM A PRESS TO THE WORDS (docs/performance.md, "Kept and shown at once"): the real signed app, a sandbox daemon and a real Chromium,
 * straight to the daemon and over a slow rendezvous (150 ms each way). A page a person opens is measured twice: `new` is the first time
 * on this page load, `again` is after they were somewhere else, which is what a person does all day.
 *
 *   FY_REALWORLD_KEPT_ONLY=<text>   only the presses whose name holds the text       FY_REALWORLD_KEPT_ROADS=direct,relay   FY_REALWORLD_KEPT_WIDTHS=390,1280
 *   FY_REALWORLD_KEPT_JUDGE=1       red when a page seen before takes longer than its limit; left out, the walk only measures
 *   FY_REALWORLD_KEPT_HEAVY=<list>  nearer to a machine in daily use, any of: crowd (10,000 ferrets that ended, 9,000 of them archived; FY_REALWORLD_KEPT_CROWD=<n> for another number), writers (25 that write all the time), long
 *                                   (4000 messages with drawings), plain (one sentence a message), drawn (every third with a drawing or a card), work (one turn of hours: 3000 steps, each a sentence and a command), narrow (300 kbit/s), phone (a CPU four times slower), desk (an ordinary window with a mouse, not a phone), hold (every answer 3 s late)
 *   FY_REALWORLD_KEPT_PROFILE=<text> a CPU profile and what React drew, of every press whose name holds the text (with FY_REALWORLD_NAMES=1 it can be read)
 *   FY_REALWORLD_KEPT_OUT=<folder>  where `kept.jsonl` (with every request of a press) and the pictures go
 */
import { afterAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { CLEAN, type LinkProfile } from '../../../../../scripts/test/shaper/index.ts';
import { pageSettled } from '../../support/browser/index.ts';
import { chatUrl, talkOf } from '../bad-network/chat.ts';
import { screenText, scrubbed } from '../bad-network/phone.ts';
import { pageFacts } from './page-facts.ts';
import { ANSWER_CHOICES, ANSWER_FERRET, ARCHIVED_CODEX, ARCHIVED_FERRET, LEAD_FERRET } from '../bad-network/seed.ts';
import { TALK_FERRET, madeUpText } from '../bad-network/talk.ts';
import { startWorld, type World } from '../bad-network/world.ts';
import { takeCommits, watchCommits } from './commits.ts';
import { openStopwatch, press, type Press, type Timing } from './stopwatch.ts';
import { loadAt, openSwitchWatch, switchTo, type Switched } from './switch-watch.ts';

setDefaultTimeout(60 * 60_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';

const ONLY = process.env.FY_REALWORLD_KEPT_ONLY ?? '';
const ROADS = (process.env.FY_REALWORLD_KEPT_ROADS ?? 'direct,relay').split(',');
const WIDTHS = (process.env.FY_REALWORLD_KEPT_WIDTHS ?? '390,1280').split(',').map(Number);
const JUDGE = process.env.FY_REALWORLD_KEPT_JUDGE === '1';
const OUT = process.env.FY_REALWORLD_KEPT_OUT ?? join(tmpdir(), `kept-${process.pid}`);
mkdirSync(OUT, { recursive: true });
const HEAVY = new Set((process.env.FY_REALWORLD_KEPT_HEAVY ?? '').split(',').filter(each => each !== ''));
/** So many minutes six ferrets work (one of them on screen) and what comes into the relay is counted, the page seen and then hidden. */
const COUNT = Number(process.env['FY_REALWORLD_KEPT_COUNT'] ?? 0);
/** So many times the page is hidden, every ferret writes, the page is seen again and a chat is pressed at once. */
const SEEN = Number(process.env['FY_REALWORLD_KEPT_SEEN'] ?? 0);
/** So long the page is seen before that press. */
const REST = Number(process.env['FY_REALWORLD_KEPT_REST'] ?? 0);
/** So often a folded letter that begins above the edge is opened and closed again, and where it stands is written down. */
const MORE = Number(process.env['FY_REALWORLD_KEPT_MORE'] ?? 0);
/** So many seconds a chat is left alone on the screen, and every read of the page is counted by route. */
const TERMINAL = process.env['FY_REALWORLD_KEPT_TERMINAL'] === '1';
const STILL = Number(process.env['FY_REALWORLD_KEPT_STILL'] ?? 0);
/** Opens the chat of an archived ferret and says what its head tells. */
const PROMPTS = Number(process.env['FY_REALWORLD_KEPT_PROMPTS'] ?? 0);
/** So many seconds the ferret's terminal stands still before each of those prompts. */
const PROMPT_REST = Number(process.env['FY_REALWORLD_KEPT_PROMPT_REST'] ?? 60);
const ARCHIVED = process.env['FY_REALWORLD_KEPT_ARCHIVED'] === '1';
/** So many rounds of the presses a person makes on another ferret: after a load, seen before, never seen; each kept ready and not. */
const SWITCH = Number(process.env['FY_REALWORLD_KEPT_SWITCH'] ?? 0);
const WRITERS = HEAVY.has('first') ? 20 : SWITCH > 0 ? 4 * SWITCH + 8 : COUNT > 0 ? 5 : SEEN > 0 ? 4 : HEAVY.has('writers') ? 25 : 1;
/** How often a reader further up is looked at while messages come in. */
const ROUNDS = Number(process.env.FY_REALWORLD_KEPT_ROUNDS ?? 5);
const HOLD_MS = 3000;
const CROWD = Number(process.env.FY_REALWORLD_KEPT_CROWD ?? (HEAVY.has('crowd') ? 10_000 : 200));
const PROFILE = process.env.FY_REALWORLD_KEPT_PROFILE ?? '';

/** Words that stand in every message of one ferret alone. */
const ownWord = (ferret: string): string => `${ferret.slice(0, 8)}:`;
/** Writer 0 is seen and left behind; of the others the first `2 * SWITCH` are never kept ready. */
const coldOf = (at: number): boolean => at <= 2 * SWITCH;

const SLOW_RELAY: LinkProfile = { name: 'relay', rttMs: 300, kbps: HEAVY.has('narrow') ? 300 : 1500, loss: 0 };
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const shaOf = (text: string): string => createHash('sha256').update(text).digest('hex');

interface Row extends Timing {
  readonly name: string;
  readonly asks: number;
  readonly bytes: number;
  readonly limitMs: number | undefined;
}
const rows: Row[] = [];
const line = (row: Row): string =>
  `KEPT ${row.name} | first ${row.firstMs ?? '-'} | filled ${row.filledMs ?? '-'} | wanted ${row.wantedMs ?? '-'} | loader ${row.loaderMs} | shift ${row.shift} | asks ${row.asks} | ${Math.round(row.bytes / 1024)} KB${row.drawn === '' ? '' : ` | drawings ${row.drawn}`}`;

/** A long conversation: a thousand messages, every tenth with a table, a list and code. */
const messages = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) =>
    index % 10 === 0
      ? [
          `## Step ${index + 1}`,
          '',
          '| Bed | Water | When |',
          '| --- | --- | --- |',
          ...Array.from({ length: 5 }, (_row, at) => `| ${at + 1} | ${at * 3} litres | before sunrise |`),
          '',
          '- the **hose** is laid',
          '- the `clock` is set',
          '',
          '```ts',
          `const bed = ${index};`,
          '```',
        ].join('\n')
      : `Message ${index + 1}: the garden is watered before sunrise and the hose is rolled up again after it.`,
  );

const FENCE = '`'.repeat(3);
/** The same, and every third with a drawing or a card the chat makes itself. */
const drawnMessages = (count: number): readonly string[] =>
  messages(count).map((text, index) =>
    index % 3 !== 0
      ? text
      : [
          text,
          '',
          ...(index % 6 === 0
            ? [`${FENCE}chart`, 'kind: bar', 'x: [Roses, Herbs]', 'series:', '  - name: Litres', '    data: [12, 4]', FENCE]
            : ['> [!NOTE]', `> Bed ${String(index)} was watered twice.`]),
        ].join('\n'),
  );
/** One sentence each: no table, no list, no code, nothing a library draws. */
const plainMessages = (count: number): readonly string[] =>
  Array.from({ length: count }, (_, index) => `Message ${index + 1}: the hose is rolled up again after the garden is watered.`);
/** What the chat is made of. */
const someMessages = HEAVY.has('plain') ? plainMessages : HEAVY.has('drawn') || HEAVY.has('long') ? drawnMessages : messages;
const talkOfLength = (): readonly string[] => someMessages(HEAVY.has('long') ? 4000 : 1000);
/** One turn of sixteen hours or so: a sentence and a command every twenty seconds. */
const WORK_STEPS = 3000;
const sentenceOf = (step: number): string => `I look at bed ${String(step)} now, and then whether its water runs before sunrise.`;
/** The drawing of a chart part. */
const CHART = '[class*="chart"] svg';
/** How many new messages (or steps of work) lie in the chat at each of those openings; 0 opens it as it was left. */
const NEWS = Number(process.env.FY_REALWORLD_KEPT_NEWS ?? 20);
/** How often a person turns up right after the opening, while the older rows are still being put in above them; 0 leaves it out. */
const EARLY = Number(process.env.FY_REALWORLD_KEPT_EARLY ?? 0);
/** How long a person who turned up at once stays before the chat is left. */
const LEAVE = Number(process.env['FY_REALWORLD_KEPT_LEAVE'] ?? 6000);
/** `1`: the page is loaded anew before each early turn, so a message is plain text first and grows when it has been read. */
const RELOAD = process.env.FY_REALWORLD_KEPT_RELOAD === '1';
/** `1`: the pointer leaves the chat after the turn, as a phone has none: a message under it shows its time and is taller for it. */
const AWAY = process.env['FY_REALWORLD_KEPT_AWAY'] === '1';
/** `1`: at the end, the chat of a ferret that writes three words a second is opened and left open for a minute. */
const BUSY = process.env.FY_REALWORLD_KEPT_BUSY === '1';
/** `off`: the browser does not hold the line a person reads, as Safari does not; then only the program holds it. */
const ANCHOR = process.env.FY_REALWORLD_KEPT_ANCHOR ?? '';
/** `<file>,<t or j>`: the openings begin when both versions stand ready on the same machine. */
const GATE = process.env.FY_REALWORLD_KEPT_GATE ?? '';
/** How often a chat with 20 new messages is opened again, for a comparison of two versions. */
const TIMES = Number(process.env.FY_REALWORLD_KEPT_TIMES ?? 0);

const DESIGN = Array.from({ length: 10 }, (_, index) =>
  [
    `# Bed ${index + 1}`,
    '',
    ...Array.from({ length: 25 }, (_line, at) => `Line ${at + 1} of bed ${index + 1}: it is watered before sunrise.\n`),
  ].join('\n'),
);

const call = async (world: World, method: string, path: string, body?: unknown): Promise<unknown> => {
  const answer = await world.adminCall(method, path, body);
  if (answer.status < 200 || answer.status > 299)
    throw new Error(`${method} ${path} answered ${answer.status}: ${answer.text.slice(0, 300)}`);
  return JSON.parse(answer.text);
};

/**
 * The pages that show their last answer when they are opened again, and are judged by it. The others ask each time: a machine's own view and
 * the accounts (`docs/security/kept-answers.md`), and those that have a memory of their own or none yet. Their times stand in the table.
 */
const STANDS_AT_THE_PRESS: ReadonlySet<string> = new Set([
  'move page',
  'new ferret',
  'settings',
  'profiles',
  'model sets',
  'model list',
  'skills',
  'lessons settings',
  'topics',
  'lessons',
]);

/** A task whose design waits to be read; answers its number. */
const plantDesign = async (world: World): Promise<string> => {
  const made = (await call(world, 'POST', '/v1/board/tasks', {
    kind: 'feature',
    title: 'Water the garden',
    assignee: LEAD_FERRET,
    ask: { text: 'How shall the garden be watered?', source: 'owner' },
  })) as { task?: { id: string }; card?: { id: string } };
  const task = (made.task ?? made.card)?.id ?? '';
  await call(world, 'POST', `/v1/board/tasks/${task}/triage`, {
    triage: {
      kind: 'find-out',
      size: 'large',
      clarity: {
        answers: {
          doneCheckable: true,
          placeKnown: true,
          approachKnown: false,
          inputsReachable: true,
          noBlockingUnknowns: true,
          easyToUndo: true,
        },
        goalUnclear: false,
      },
      assumptions: [],
      discovery: null,
      risk: { level: 'low', tags: [] },
      emergency: false,
    },
  });
  const at = `/v1/board/tasks/${task}/design`;
  for (const text of DESIGN) await call(world, 'PUT', `${at}/parts/${shaOf(text)}`, { kind: 'page', text });
  await call(world, 'PUT', at, {
    content: {
      pages: DESIGN.map((text, index) => ({
        id: `bed-${index + 1}`,
        title: `Bed ${index + 1}`,
        sha: shaOf(text),
        bytes: Buffer.byteLength(text),
      })),
      pictures: [],
    },
  });
  return task;
};

/** A window of the owner's, paired over the clean link, with the app installed on it. */
const paired = async (world: World): Promise<Page> => {
  const target = await world.pairTarget();
  try {
    const { page } = await (HEAVY.has('desk') ? world.desk() : world.phone());
    if (PROFILE !== '') await watchCommits(page);
    page.on('pageerror', error => console.log(`KEPT-PAGE-ERROR ${scrubbed(error, [target.fragment, target.code]).slice(0, 300)}`));
    page.on('console', said => {
      if (said.type() === 'error') console.log(`KEPT-PAGE-SAID ${scrubbed(said.text(), [target.fragment, target.code]).slice(0, 300)}`);
    });
    await page.goto(target.url);
    await page.waitForSelector('[data-step-page]', { state: 'attached', timeout: 60_000 });
    await page.evaluate(fragment => {
      window.location.hash = fragment;
    }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    await page.waitForFunction(
      () => !location.pathname.startsWith('/pair') || document.querySelector('[data-first-passkey-offer]') !== null,
      null,
      { timeout: 90_000 },
    );
    const wave = async (): Promise<void> =>
      page
        .getByRole('button', { name: 'Not now' })
        .first()
        .click({ timeout: 5000 })
        .catch(() => undefined);
    await wave();
    await page.waitForURL(url => !url.pathname.startsWith('/pair'), { timeout: 60_000 });
    await wave();
    await page.waitForFunction(
      async () => (await navigator.serviceWorker.getRegistration())?.active != null,
      null,
      { timeout: 240_000, polling: 500 },
    );
    return page;
  } catch (error) {
    throw new Error(`pairing failed: ${scrubbed(error, [target.fragment, target.code]).split('\n')[0]}`);
  }
};

for (const road of ROADS)
  describe(`from a press to the words, ${road}`, () => {
    let world: World;
    let page: Page;
    let task = '';
    let marker = '';
    let base = '';
    let never = '';
    let writing: ReturnType<typeof setInterval> | undefined;

    const watchMs = HEAVY.size > 0 ? 15_000 : road === 'relay' ? 9000 : 4000;
    const measure = async (
      name: string,
      width: number,
      given: Omit<Press, 'watchMs'>,
      limitMs?: number,
    ): Promise<Row | undefined> => {
      const full = `${road}-${width}-${name}`;
      if (!full.includes(ONLY)) return undefined;
      world.resetCounters();
      const pressed = Date.now();
      try {
        const profiler = PROFILE !== '' && full.includes(PROFILE) ? await page.context().newCDPSession(page) : undefined;
        await profiler?.send('Profiler.enable');
        await profiler?.send('Profiler.start');
        if (profiler !== undefined) await takeCommits(page);
        const timing = await press(page, { ...given, watchMs });
        if (profiler !== undefined) {
          const { profile } = await profiler.send('Profiler.stop');
          await Bun.write(join(OUT, `${full.replaceAll(' ', '-')}.cpuprofile`), JSON.stringify(profile));
          await Bun.write(join(OUT, `${full.replaceAll(' ', '-')}.commits.json`), JSON.stringify(await takeCommits(page)));
          await profiler.detach();
        }
        const asked = world.routeEntries();
        const row: Row = {
          name: full,
          ...timing,
          asks: asked.length,
          bytes: asked.reduce((sum, each) => sum + each.bytes, 0),
          limitMs,
        };
        rows.push(row);
        appendFileSync(
          join(OUT, 'kept.jsonl'),
          `${JSON.stringify({ ...row, routes: asked.map(each => [each.route, each.startedAt - pressed, each.endedAt - pressed, each.bytes, each.status]) })}\n`,
        );
        console.log(line(row));
        return row;
      } catch (error) {
        console.log(`KEPT ${full} | FAILED ${String(error).split('\n')[0]}`);
        await page.screenshot({ path: join(OUT, `${full}-failed.png`) }).catch(() => undefined);
        return undefined;
      }
    };
    const step = async (path: string, wait = 3500): Promise<void> => {
      await page.evaluate(href => {
        const link = document.createElement('a');
        link.href = href;
        document.querySelector('.fy-frame')?.append(link);
        link.click();
        link.remove();
      }, path);
      await sleep(road === 'relay' ? wait * 2 : wait);
    };

    test('set up', async () => {
      world = await startWorld({
        seed: 20261231,
        board: false,
        talk: true,
        tailHost: true,
        crowd: CROWD,
        writers: WRITERS,
        ...(road === 'relay' ? { relay: true, shapeRelay: true } : {}),
      });
      base = `/d/${encodeURIComponent(world.daemonId)}`;
      task = await plantDesign(world);
      marker = `LAST-${road}`;
      if (HEAVY.has('work')) {
        talkOf(world).transcript.appendOwner(['Please look after every bed of the garden, one after the other.']);
        talkOf(world).transcript.appendWork(WORK_STEPS, 20_000, sentenceOf);
        talkOf(world).transcript.append([`${marker} the ferret is waiting for you`]);
      } else talkOf(world).transcript.append([...talkOfLength(), `${marker} the ferret is waiting for you`]);
      for (let wait = 0; ; wait += 1) {
        const tail = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/conversation-rows`);
        if (tail.text.includes(marker)) break;
        if (wait > 120) throw new Error(`the daemon does not serve the conversation: ${tail.status} ${tail.text.slice(0, 300)}`);
        await sleep(500);
      }
      never = world.writers[0]?.ferret ?? '';
      world.writers[0]?.transcript.append([...talkOfLength(), `NEVER-${road} this chat was not opened before`]);
      if (SWITCH > 0) {
        // The chats that are never kept ready moved first of all, so every other one is newer.
        for (const old of [true, false]) {
          for (const [at, each] of world.writers.entries())
            if (at > 0 && coldOf(at) === old) each.transcript.append([...talkOfLength().map(text => `${ownWord(each.ferret)} ${text}`), `NEWEST-${each.ferret} the ferret is waiting for you`]);
          await sleep(25_000);
        }
      }
      page = await paired(world);
      await openStopwatch(page);
      if (SWITCH > 0) await openSwitchWatch(page);
      if (HEAVY.has('phone')) {
        const devtools = await page.context().newCDPSession(page);
        await devtools.send('Emulation.setCPUThrottlingRate', { rate: 4 });
      }
      if (HEAVY.has('writers'))
        writing = setInterval(() => {
          for (const each of world.writers.slice(1)) if (Math.random() < 0.4) each.transcript.append(drawnMessages(3));
        }, 500);
    });

    for (const width of WIDTHS)
      test(`the presses at ${width}`, async () => {
        world.setProfile(CLEAN);
        world.holdAnswers(0);
        await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
        await page.goto(chatUrl(world));
        await page
          .waitForFunction(text => (document.body?.innerText ?? '').includes(text), marker, { timeout: 90_000 })
          .catch(async () => {
            await page.screenshot({ path: join(OUT, `${road}-${width}-no-chat.png`) });
            throw new Error(`the chat never came: ${await screenText(page, 600)}`);
          });
        await sleep(4000);
        world.setProfile(road === 'relay' ? SLOW_RELAY : CLEAN);
        await page.goto(`${world.siteOrigin}${base}/ferrets/${LEAD_FERRET}/chat`);
        await sleep(road === 'relay' ? 12_000 : 6000);
        if (road === 'relay') {
          expect(world.relay?.open().client).toBeGreaterThan(0);
          // The page's own traffic crosses the slow link, not a way round it.
          const before = world.relayShaper?.counters().down ?? 0;
          await page.reload();
          await sleep(12_000);
          expect((world.relayShaper?.counters().down ?? 0) - before).toBeGreaterThan(20_000);
        }

        if (HEAVY.has('hold')) world.holdAnswers(HOLD_MS);

        // A chat this device holds, first after the page was loaded, then after another one was read, then with new messages in it.
        const chat = `${base}/ferrets/${TALK_FERRET}/chat`;
        const lead = `${base}/ferrets/${LEAD_FERRET}/chat`;
        const words = { region: '.fy-transcript-content', want: marker };
        if (SWITCH > 0) {
          const at = WIDTHS.indexOf(width);
          const open = (ferret: string): string => `${base}/ferrets/${ferret}/chat`;
          const watch = road === 'relay' ? 12_000 : 8000;
          const place = async (ferret: string): Promise<number> => {
            const listed = JSON.parse((await world.adminCall('GET', '/v1/ferrets')).text) as readonly { readonly id: string; readonly mode?: string; readonly state: string; readonly stateAt: string }[];
            return listed.filter(each => each.mode === 'interactive' && each.state !== 'stopped').sort((a, b) => Date.parse(b.stateAt) - Date.parse(a.stateAt)).findIndex(each => each.id === ferret) + 1;
          };
          const say = (round: number, name: string, moved: number, got: Switched, pressed: number): void => {
            const asked = world.routeEntries().filter(each => each.startedAt <= pressed + (got.words ?? watch));
            console.log(`KEPT-SWITCH ${road}-${width} ${round} ${name} | first ${got.first ?? '-'} | newest ${got.words ?? '-'} | in sight ${got.sight ?? '-'} | still ${got.still ?? '-'} | moves ${got.moves} | busy ${got.busyWords}/${got.busyStill} | asks until newest ${asked.length} | moved as number ${moved}`);
            console.log(`KEPT-STEPS ${road}-${width} ${round} ${name} | ${got.steps.slice(0, 24).join(' ')}`);
            appendFileSync(join(OUT, 'switch.jsonl'), `${JSON.stringify({ road, width, round, name, ...got, asked: world.routeEntries().map(each => [each.route, each.startedAt - pressed, each.endedAt - pressed, each.bytes, each.status]) })}\n`);
          };
          const go = async (round: number, name: string, ferret: string, want: string): Promise<void> => {
            const moved = await place(ferret);
            world.resetCounters();
            const pressed = Date.now();
            await page.evaluate(() => {
              (globalThis as unknown as { keptMarks?: unknown[] }).keptMarks = [];
            });
            const got = await switchTo(page, { go: open(ferret), want, ferret, watchMs: watch });
            say(round, name, moved, got, pressed);
            // Only a trial page writes these down: what it asked, when that left, and how many waited before it.
            const marks = await page.evaluate(() => (globalThis as unknown as { keptMarks?: [number, string, string, number][] }).keptMarks ?? []);
            const mine = marks.filter(([, what, which]) => what === 'chat' || which.includes('conversation-rows'));
            if (mine.length > 0) {
              const until = mine.find(([, what]) => what === 'left')?.[0] ?? 0;
              console.log(`KEPT-MARKS ${road}-${width} ${round} ${name} | ${mine.slice(0, 9).map(([when, what, which, many]) => `${String(Math.round(when - pressed))} ${what} ${which.slice(-22)} ${String(many)}`).join(' | ')}`);
              const before = marks.filter(([when, what]) => what === 'left' && when <= until).map(([when, , which]) => `${String(Math.round(when - pressed))} ${which.replace(/\/v1\//u, '').replace(/[a-z0-9]{8}-[0-9a-f]{8}/gu, '*').slice(0, 30)}`);
              console.log(`KEPT-LEFT ${road}-${width} ${round} ${name} | ${String(before.length)} left from the press until then | ${before.join(', ').slice(0, 1500)}`);
            }
            if (round === 1) await page.screenshot({ path: join(OUT, `${road}-${width}-${name.replaceAll(/[ ,]+/gu, '-')}.png`) });
          };
          const news = async (transcript: { append(texts: readonly string[]): number }, last: string, ferret = ''): Promise<void> => {
            transcript.append([...messages(20).map(text => (ferret === '' ? text : `${ownWord(ferret)} ${text}`)), `${last} there is more to read`]);
            await sleep(8000);
          };
          const left = world.writers[0];
          if (left === undefined) throw new Error('the world has its writers');
          if (HEAVY.has('unseen')) {
            // Never opened on this device, with 20 new messages each: the one that moved last of all (kept ready) beside the one that moved first.
            const pressed = new Set<string>([TALK_FERRET, LEAD_FERRET]);
            for (let round = 1; round <= SWITCH; round += 1)
              for (const ready of round % 2 === 1 ? [true, false] : [false, true]) {
                const listed = JSON.parse((await world.adminCall('GET', '/v1/ferrets')).text) as readonly { readonly id: string; readonly mode?: string; readonly state: string; readonly stateAt: string }[];
                const line = listed
                  .filter(each => each.mode === 'interactive' && each.state !== 'stopped' && !pressed.has(each.id))
                  .sort((x, y) => Date.parse(y.stateAt) - Date.parse(x.stateAt))
                  .filter(each => world.writers.some(one => one.ferret === each.id));
                const id = (ready ? line.at(0) : line.at(-1))?.id ?? '';
                const writer = world.writers.find(each => each.ferret === id);
                if (writer === undefined) throw new Error('no ferret left that was never opened');
                await step(lead);
                const last = `UNSEEN-${road}-${width}-${round}-${ready ? 'r' : 'n'}`;
                await sleep(15_000);
                await news(writer.transcript, last, id);
                await sleep(7000);
                pressed.add(id);
                await go(round, ready ? 'unseen, first in line' : 'unseen, last in line', id, last);
              }
            return;
          }
          if (HEAVY.has('press')) {
            // The chat of a ferret with one open question is loaded anew and its first answer pressed the moment it can be: when does the press leave, when does the computer have it?
            for (let round = 1; round <= SWITCH; round += 1) {
              await page.goto('about:blank');
              const id = await world.raiseQuestion(`PRESS-${road}-${width}-${round}: ship the fix?`);
              await sleep(3000);
              world.resetCounters();
              const began = Date.now();
              await page.goto(`${world.siteOrigin}${open(ANSWER_FERRET)}`, { waitUntil: 'commit' });
              const pressed = await page.evaluate(async word => {
                for (const end = Date.now() + 20_000; Date.now() < end; await new Promise(next => setTimeout(next, 20))) {
                  // A person's press lands only where the buttons are no longer held back.
                  const button = [...document.querySelectorAll<HTMLButtonElement>('[data-dock-place="answers"] [data-answer]:not(:disabled)')].find(each => (each.textContent ?? '').includes(word) && each.closest('[inert]') === null);
                  if (button === undefined) continue;
                  button.click();
                  return Date.now();
                }
                return 0;
              }, ANSWER_CHOICES[0]);
              await sleep(9000);
              const marks = await page.evaluate(() => (globalThis as unknown as { keptMarks?: [number, string, string, number][] }).keptMarks ?? []);
              const mine = marks.filter(([when, , which]) => when >= pressed && (which.includes(`/${id}`) || /agendas?(\/answer)?$/u.test(which))).map(([when, what, which, many]) => `${what} ${which.slice(-18)} ${String(Math.round(when - pressed))} (${String(many)} waiting)`);
              const had = world.routeEntries().find(each => each.startedAt >= pressed && each.route.startsWith('POST') && /agenda/u.test(each.route));
              console.log(`KEPT-PRESSED ${road}-${width} ${round} | pressed ${pressed === 0 ? 'never' : String(pressed - began)} | ${mine.join(', ')} | computer had it ${had === undefined ? '-' : String(had.startedAt - pressed)} | answered back ${had === undefined ? '-' : String(had.endedAt - pressed)} | applied ${String(await world.appliedAnswers(id))} | POST ${world.routeEntries().filter(each => each.startedAt >= pressed && each.route.startsWith('POST')).map(each => `${each.route} ${String(each.startedAt - pressed)}`).join(', ')} | page ${(await page.evaluate(() => document.body.innerText)).replaceAll(/\s+/gu, ' ').slice(-160)} | asked before the press ${String(marks.filter(([when, what]) => what === 'asked' && when <= pressed).length)}`);
              if (round === 1) await page.screenshot({ path: join(OUT, `${road}-${width}-pressed.png`) });
              if (round === 1)
                console.log(`KEPT-BUTTONS ${road}-${width} | ${await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('button, [role=radio], [role=option], label')].map(each => `<${each.tagName.toLowerCase()} ${[...each.attributes].filter(({ name }) => name.startsWith('data-') || name === 'disabled' || name === 'aria-label' || name === 'role').map(({ name, value }) => `${name}=${value.slice(0, 40)}`).join(' ')}> ${(each.textContent ?? '').trim().slice(0, 30)}${each.closest('[inert]') === null ? '' : ' (inert)'} in ${each.closest('section, [data-dock-place], form')?.className ?? ''}`).filter(each => !/message|copy/iu.test(each)).slice(-40).join(' || '))}`);
              await world.dismissQuestion(id).catch(() => undefined);
            }
            return;
          }
          if (HEAVY.has('address')) {
            // A chat this device read before and Home, each loaded by its own address: when do the newest words stand?
            await page.addInitScript(() => {
              const seen: Record<string, number> = {};
              const said: [number, string][] = [];
              Object.assign(globalThis, { __fySeen: seen, __fySaid: said });
              setInterval(() => {
                const text = document.querySelector('.fy-transcript-content')?.textContent ?? '';
                if (text !== '') seen['first'] ??= Date.now();
                for (const word of text.match(/ADDR-[a-z0-9-]+/gu) ?? []) seen[word] ??= Date.now();
                const words = (document.body?.innerText ?? '').replace(/[0-9]+/gu, '#');
                if (said.at(-1)?.[1] !== words) said.push([Date.now(), words]);
              }, 30);
            });
            // What the line does in that time: every socket, its first records both ways.
            const line: { at: number; what: string }[] = [];
            const cdp = await page.context().newCDPSession(page);
            await cdp.send('Network.enable');
            const sockets = new Map<string, { n: number; sent: number; got: number }>();
            let clock = 0;
            cdp.on('Network.webSocketWillSendHandshakeRequest', each => {
              clock = each.wallTime * 1000 - each.timestamp * 1000;
              sockets.set(each.requestId, { n: sockets.size + 1, sent: 0, got: 0 });
              line.push({ at: each.wallTime * 1000, what: `s${String(sockets.size)} dialled` });
            });
            const say = (id: string, timestamp: number, what: 'open' | 'sent' | 'got'): void => {
              const socket = sockets.get(id);
              if (socket === undefined) return;
              const count = what === 'open' ? 0 : (socket[what] += 1);
              if (count <= 4) line.push({ at: timestamp * 1000 + clock, what: `s${String(socket.n)} ${what}${count === 0 ? '' : String(count)}` });
            };
            cdp.on('Network.webSocketHandshakeResponseReceived', each => say(each.requestId, each.timestamp, 'open'));
            cdp.on('Network.webSocketFrameSent', each => say(each.requestId, each.timestamp, 'sent'));
            cdp.on('Network.webSocketFrameReceived', each => say(each.requestId, each.timestamp, 'got'));
            const load = async (path: string): Promise<number> => {
              await page.goto('about:blank');
              await sleep(1500);
              world.resetCounters();
              line.length = 0;
              sockets.clear();
              const pressed = Date.now();
              await page.goto(`${world.siteOrigin}${path}`);
              await sleep(13_000);
              return pressed;
            };
            const kb = (): string => String(Math.round((world.relayShaper?.counters().down ?? 0) / 1024));
            let word = '';
            for (let round = 0; round <= SWITCH; round += 1) {
              for (const kind of ['new', 'same'] as const) {
                if (kind === 'new') {
                  word = `ADDR-${road}-${width}-${round}`;
                  await page.goto('about:blank');
                  await news(talkOf(world).transcript, word);
                }
                const pressed = await load(open(TALK_FERRET));
                const seen = await page.evaluate(() => (globalThis as unknown as { __fySeen: Record<string, number> }).__fySeen);
                const asked = world.routeEntries().filter(each => each.route.includes('conversation-rows'));
                const at = (when: number | undefined): string => (when === undefined ? '-' : String(when - pressed));
                // Round 0 only reads the chat once, so this device holds it.
                if (round > 0 || seen[word] === undefined)
                  console.log(`KEPT-ADDRESS ${road}-${width} ${round} ${kind} | first ${at(seen['first'])} | newest ${at(seen[word])} | rows asked ${asked.map(each => `${String(each.startedAt - pressed)} to ${String(each.endedAt - pressed)} (${String(Math.round(each.bytes / 1024))} KB)`).join(', ')} | KB ${kb()}`);
                if (round > 0) {
                  const marks = await page.evaluate(() => {
                    const from = performance.timeOrigin;
                    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming;
                    const files = (performance.getEntriesByType('resource') as PerformanceResourceTiming[]).filter(each => /\.(js|css)(\?|$)/u.test(each.name));
                    return {
                      page: from + nav.responseEnd,
                      ready: from + nav.domContentLoadedEventEnd,
                      paint: from + (performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? 0),
                      files: files.map(each => [from + each.startTime, from + each.responseEnd] as const),
                      marks: performance.getEntriesByType('mark').filter(each => each.name.startsWith('fy-early')).map(each => [each.name.slice(9), from + each.startTime] as const),
                    };
                  });
                  const first = Math.min(...line.map(each => each.at), pressed + 13_000);
                  const before = marks.files.filter(([start]) => start < first);
                  console.log(
                    `KEPT-TIMELINE ${road}-${width} ${String(round)} ${kind} | page in ${at(Math.round(marks.page))} | painted ${at(Math.round(marks.paint))} | ready ${at(Math.round(marks.ready))} | files before the line ${String(before.length)}, last in ${at(Math.round(Math.max(pressed, ...before.map(([, end]) => end))))}, of ${String(marks.files.length)} | early: ${marks.marks.map(([name, when]) => `${name} ${at(Math.round(when))}`).join(', ')}, files by then ${String(marks.files.filter(([start]) => start < (marks.marks[0]?.[1] ?? 0)).length)} | line: ${line
                      .toSorted((a, b) => a.at - b.at)
                      .slice(0, 26)
                      .map(each => `${each.what} ${at(Math.round(each.at))}`)
                      .join(', ')} | asked: ${world
                      .routeEntries()
                      .toSorted((a, b) => a.startedAt - b.startedAt)
                      .slice(0, 30)
                      .map(each => `${each.route.replace('/v1/', '')} ${String(each.startedAt - pressed)}-${String(each.endedAt - pressed)}`)
                      .join(', ')}`,
                  );
                }
                if (round === 0) break;
              }
              if (round === 0) continue;
              const pressed = await load(base);
              const said = await page.evaluate(() => (globalThis as unknown as { __fySaid: [number, string][] }).__fySaid);
              const last = said.at(-1)?.[1] ?? '';
              const stood = said.findLastIndex(([, words]) => words !== last) + 1;
              console.log(`KEPT-ADDRESS ${road}-${width} ${round} home | first - | newest ${String((said[stood]?.[0] ?? 0) - pressed)} | letters ${String(last.length)} | KB ${kb()}`);
            }
            return;
          }
          if (HEAVY.has('openings')) {
            // Pages that are not a ferret's, loaded anew: when their words stand, and when the answers they asked for were in.
            await page.addInitScript(() => {
              const said: [number, string][] = [];
              (globalThis as unknown as { __fySaid: typeof said }).__fySaid = said;
              setInterval(() => {
                // The numbers of a clock that runs on are no news.
                const words = (document.body?.innerText ?? '').replace(/[0-9]+/gu, '#');
                if (said.at(-1)?.[1] !== words) said.push([Date.now(), words]);
              }, 50);
            });
            for (let round = 1; round <= SWITCH; round += 1)
              for (const [name, path] of [['home', ''], ['agenda', '/agenda']] as const) {
                await page.goto('about:blank');
                await sleep(1500);
                world.resetCounters();
                const pressed = Date.now();
                await page.goto(`${world.siteOrigin}${base}${path}`);
                await sleep(14_000);
                const said = await page.evaluate(() => (globalThis as unknown as { __fySaid: [number, string][] }).__fySaid);
                const last = said.at(-1)?.[1] ?? '';
                // The last time the page said anything else than what it says in the end.
                const stood = said.findLastIndex(([, words]) => words !== last) + 1;
                const answered = world.routeEntries().map(each => each.endedAt - pressed).filter(each => each > 0 && each < 12_000).sort((x, y) => x - y);
                const at = (many: number): string => String(answered[many - 1] ?? '-');
                console.log(`KEPT-OPENED ${road}-${width} ${round} ${name} | words stand ${String((said[stood]?.[0] ?? 0) - pressed)} | ${String(last.length)} letters | answers ${String(answered.length)}: 10th ${at(10)} 20th ${at(20)} 25th ${at(25)} 30th ${at(30)} 35th ${at(35)}`);
                if (round === 1) await page.screenshot({ path: join(OUT, `${road}-${width}-opened-${name}.png`) });
              }
            return;
          }
          for (let round = 1; round <= SWITCH; round += 1) {
            const tag = `${road}-${width}-${round}`;
            const cold = world.writers[1 + at * SWITCH + (round - 1)];
            const warm = world.writers[1 + 2 * SWITCH + at * SWITCH + (round - 1)];
            if (cold === undefined || warm === undefined) throw new Error('not enough writers');
            const kind = (['calls', 'answers', 'results', 'words'] as const).find(each => HEAVY.has(each));
            if (kind !== undefined) {
              // The last rows of the chat are long: files a ferret wrote, or long answers. First with nothing new since it was read, then with twenty new rows.
              const heavy = (rows: number): void => {
                if (kind === 'calls') talkOf(world).transcript.appendFiles(rows / 2, 15_000);
                else if (kind === 'results') talkOf(world).transcript.appendFiles(rows / 2, 60, madeUpText(6000, round * 100 + rows));
                else if (kind === 'words') talkOf(world).transcript.append(messages(rows));
                else talkOf(world).transcript.append(Array.from({ length: rows }, (_, each) => madeUpText(15_000, round * 1000 + rows * 50 + each)));
              };
              await step(lead);
              await step(chat);
              heavy(10);
              talkOf(world).transcript.append([`HELD-${tag} there is more to read`]);
              await sleep(20_000);
              for (const [name, last] of [[`${kind}, nothing new`, `HELD-${tag}`], [`${kind}, 20 new`, `MORE-${tag}`]] as const) {
                await page.goto('about:blank');
                if (name.endsWith('20 new')) {
                  heavy(20);
                  talkOf(world).transcript.append([`${last} there is more to read`]);
                  await sleep(6000);
                }
                await page.goto(`${world.siteOrigin}${base}`);
                await page.waitForSelector('.fy-frame', { timeout: 60_000 });
                await sleep(1500);
                await go(round, name, TALK_FERRET, last);
                console.log(`KEPT-BYTES ${road}-${width} ${round} ${name} | ${world.routeEntries().filter(each => each.route.includes('conversation-rows')).map(each => `${String(each.bytes)}`).join(' ')}`);
                await sleep(8000);
              }
              continue;
            }
            // 1. The app is opened at its first page and a chat read before is pressed soon after; 20 messages came meanwhile.
            await page.goto('about:blank');
            await news(talkOf(world).transcript, `LOAD-${tag}`);
            await page.goto(`${world.siteOrigin}${base}`);
            await page.waitForSelector('.fy-frame', { timeout: 60_000 });
            await sleep(1500);
            await go(round, 'after a load', TALK_FERRET, `LOAD-${tag}`);
            if (HEAVY.has('first')) continue;
            // 2. The same chat's own address is loaded anew, with 20 more.
            await page.evaluate(() => sessionStorage.clear());
            await news(talkOf(world).transcript, `ADDR-${tag}`);
            world.resetCounters();
            const loaded = Date.now();
            say(round, 'its address loaded', await place(TALK_FERRET), await loadAt(page, `${world.siteOrigin}${open(TALK_FERRET)}`, { want: `ADDR-${tag}`, ferret: TALK_FERRET, watchMs: watch + 4000 }), loaded);
            // 3. Seen on this page, another chat read, 20 more came meanwhile: kept ready.
            await step(lead);
            await news(talkOf(world).transcript, `SEEN-${tag}`);
            await sleep(12_000);
            await go(round, 'seen, kept ready', TALK_FERRET, `SEEN-${tag}`);
            // 4. Never opened on this device, one of those that moved last: kept ready.
            await step(lead);
            await news(warm.transcript, `WARM-${tag}`, warm.ferret);
            await sleep(20_000);
            await go(round, 'never seen, kept ready', warm.ferret, `WARM-${tag}`);
            // 5. Never opened, and it moved long ago: nobody asked for it.
            await step(lead);
            await go(round, 'never seen, not ready', cold.ferret, `NEWEST-${cold.ferret}`);
            // 6. Seen, then four others opened and many moved since: no longer kept ready.
            await step(open(left.ferret));
            await news(left.transcript, `LEFT-${tag}`);
            for (const each of world.writers.slice(-5)) await step(open(each.ferret));
            for (const each of world.writers.slice(1 + 2 * SWITCH)) each.transcript.append([`${ownWord(each.ferret)} the hose is rolled up again.`]);
            await sleep(30_000);
            await go(round, 'seen, not ready any more', left.ferret, `LEFT-${tag}`);
          }
          return;
        }

        await measure('chat new', width, { go: chat, ...words });
        await page.screenshot({ path: join(OUT, `${road}-${width}-chat.png`) });
        await step(lead);
        await measure('chat again', width, { go: chat, ...words }, 300);
        await step(lead);
        const fresh = `NEW-${road}-${width}`;
        talkOf(world).transcript.append([...messages(20), `${fresh} there is more to read`]);
        await sleep(road === 'relay' ? 8000 : 4000);
        await measure('chat with news', width, { go: chat, region: words.region, want: fresh }, 300);

        if (ARCHIVED && HEAVY.has('models')) {
          // The model button of an archived ferret, pressed: what it shows, and whether the ferret stays archived.
          for (const [what, ferret] of [['claude', ARCHIVED_FERRET], ['codex', ARCHIVED_CODEX]] as const) {
            const live = async (): Promise<string> => String((await world.adminCall('GET', '/v1/ferrets')).text.includes(ferret));
            const before = await live();
            world.resetCounters();
            await page.goto(`${world.siteOrigin}${base}/ferrets/${ferret}/chat`);
            await sleep(9_000);
            const open = await live();
            const chips = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-runtime-chip]')].map(each => `${each.dataset.runtimeChip ?? ''}: ${each.getAttribute('aria-label') ?? ''}${(each as HTMLButtonElement).disabled ? ' (off)' : ''}`));
            const chip = page.locator('[data-runtime-chip]').first();
            const pressed = await chip.click({ timeout: 8_000 }).then(() => 'pressed', (reason: unknown) => `not pressed: ${String(reason).slice(0, 160)}`);
            await sleep(6_000);
            const shown = await page.evaluate(() => document.querySelector<HTMLElement>('[data-runtime-popover]')?.innerText.replaceAll('\n', ' / ').slice(0, 500) ?? 'nothing');
            const asked = world.routeEntries().filter(each => each.route.includes('runtime-models') || !each.route.startsWith('GET ')).map(each => `${each.route} ${String(each.status)}`);
            console.log(`KEPT-MODELS ${road}-${width} ${what} | live before ${before}, chat open ${open}, after the press ${await live()} | ${pressed} | buttons ${JSON.stringify(chips)} | shows: ${shown} | asked ${JSON.stringify(asked)}`);
            await page.screenshot({ path: join(OUT, `${road}-${width}-models-${what}.png`) });
          }
          return;
        }
        if (ARCHIVED) {
          world.resetCounters();
          for (const route of ['', '/causes']) console.log(`KEPT-ARCHIVED-SAID ${route} ${(await world.adminCall('GET', `/v1/ferrets/${ARCHIVED_FERRET}${route}`)).text.slice(0, 700)}`);
          const listed = await world.adminCall('GET', '/v1/ferrets');
          console.log(`KEPT-ARCHIVED-LISTED ${String(listed.text.includes(ARCHIVED_FERRET))} of ${String(listed.text.length)}`);
          const stands = async (): Promise<boolean> => (await world.adminCall('GET', '/v1/ferrets')).text.includes(ARCHIVED_FERRET);
          await sleep(5_000);
          console.log(`KEPT-ARCHIVED-ONE after 45 s, nothing opened: listed ${String(await stands())}`);
          for (const route of ['/compact-at', '/hypermedia', '/pack/switch', '/attachments', '/conversation-rows', '/sends']) {
            const answer = await world.adminCall('GET', `/v1/ferrets/${ARCHIVED_FERRET}${route}`);
            await sleep(2_000);
            console.log(`KEPT-ARCHIVED-ONE GET ${route === '' ? '(itself)' : route} ${String(answer.status)}: listed ${String(await stands())}`);
          }
          await page.goto(`${world.siteOrigin}${base}/ferrets/${ARCHIVED_FERRET}/chat`);
          for (let each = 0; each < 10; each += 1) {
            await sleep(3_000);
            console.log(`KEPT-ARCHIVED-ONE chat open ${String((each + 1) * 3)} s: listed ${String(await stands())} | asked ${JSON.stringify(world.routeEntries().filter(one => one.route.includes(':ferretId')).map(one => one.route.replace('/v1/ferrets/:ferretId', '')).slice(-6))}`);
          }
          const sign = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-warden-why]')].map(each => `${each.dataset.wardenWhy ?? ''}/${each.dataset.stoppedBy ?? ''}: ${each.textContent ?? ''}`));
          console.log(`KEPT-ARCHIVED ${road}-${width} | sign ${JSON.stringify(sign)} | asked ${JSON.stringify(world.routeEntries().filter(each => /ferrets($|\/:ferretId($|\/causes))/.test(each.route)).map(each => `${each.route} ${String(each.status)}`))}`);
          console.log(`KEPT-ARCHIVED-TEXT ${page.url().replace(/.*ferrets/, '')} `+`${(await screenText(page, 500)).replaceAll('\n', ' / ')}`);
          const all = world.routeEntries();
          const writes = all.filter(each => !each.route.startsWith('GET '));
          console.log(`KEPT-ARCHIVED-WRITES ${road}-${width} ${JSON.stringify(writes.map(each => `${each.route} ${String(each.status)}`))} | every route ${JSON.stringify([...new Set(all.map(each => each.route))])}`);
          const after = await world.adminCall('GET', '/v1/ferrets');
          console.log(`KEPT-ARCHIVED-AFTER ${road}-${width} listed ${String(after.text.includes(ARCHIVED_FERRET))}`);
          await page.screenshot({ path: join(OUT, `${road}-${width}-archived.png`) });
          return;
        }

        if (PROMPTS > 0) {
          const drawnAt = join(world.daemon.home, 'state', 'claude-code', 'agent-homes', TALK_FERRET);
          const prompt = readFileSync(join(import.meta.dir, '../../../../plugins/terminals/tests/fixtures/permission-prompts/claude-2.1.281-bash.txt'), 'utf8').trimEnd();
          const draw = (text: string): number => {
            writeFileSync(join(drawnAt, 'talk-screen.new'), text);
            renameSync(join(drawnAt, 'talk-screen.new'), join(drawnAt, 'talk-screen'));
            return Date.now();
          };
          const CLEAR = '\u001b[2J\u001b[3J\u001b[H';
          const known = async (): Promise<boolean> => (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/prompt`)).text.includes('permissionRequest');
          const shown = async (): Promise<boolean> => await page.evaluate(() => document.querySelector('[data-permission-request]') !== null);
          const until = async (is: () => Promise<boolean>, want: boolean, from: number): Promise<number | undefined> => {
            while (Date.now() - from < 45_000) {
              if ((await is()) === want) return Date.now();
              await sleep(100);
            }
            return undefined;
          };
          await step(chat);
          for (let round = 1; round <= PROMPTS; round += 1) {
            for (const [what, text, want] of [['drawn', `${CLEAR}${prompt}\n`, true], ['gone', `${CLEAR}> `, false]] as const) {
              await sleep(PROMPT_REST * 1000 + round * 700);
              world.resetCounters();
              const at = draw(text);
              const [computer, pageAt] = await Promise.all([until(known, want, at), until(shown, want, at)]);
              const s = (each: number | undefined): string => (each === undefined ? 'never' : ((each - at) / 1000).toFixed(1));
              const asks = world.routeEntries().filter(each => computer !== undefined && each.startedAt >= computer - 1500).map(each => `${((each.startedAt - (computer ?? at)) / 1000).toFixed(1)} ${each.route.replace('/v1/ferrets/:ferretId', '').replace('GET ', '')}`);
              console.log(`KEPT-PROMPT ${road}-${width} ${String(round)} ${what} | computer ${s(computer)} | page ${s(pageAt)} | asks from the computer's moment: ${asks.slice(0, 16).join(', ')}`);
              if (round === 1) await page.screenshot({ path: join(OUT, `${road}-${width}-prompt-${what}.png`) });
            }
          }
          return;
        }

        if (STILL > 0) {
          for (const state of ['nobody works', 'the one on screen works'] as const) {
            await step(chat);
            if (TERMINAL) {
              const at = page.url().replace(/.*ferrets\/([^/?]+).*/, '$1');
              if (state === 'nobody works') {
                const made = await world.adminCall('POST', `/v1/ferrets/${at}/terminals`, {});
                console.log(`KEPT-TERMINAL made for ${at}: ${made.text.slice(0, 160)}`);
              }
              await sleep(4_000);
              const column = await page.evaluate(() => {
                const has = (): boolean => {
                  const side = document.querySelector<HTMLElement>('[data-ferret-side]');
                  return side !== null && side.offsetWidth > 0;
                };
                if (has()) return 'was open';
                const toggle = [...document.querySelectorAll<HTMLElement>('button')].find(each => /side (panel|pane)|panel/iu.test(`${each.getAttribute('aria-label') ?? ''} ${each.title}`));
                toggle?.click();
                return `pressed ${toggle?.getAttribute('aria-label') ?? 'nothing'}`;
              });
              await sleep(6_000);
              const picked = await page.evaluate(() => {
                const tabs = [...document.querySelectorAll<HTMLElement>('[role="tab"]')];
                const tab = tabs.find(each => /terminal/iu.test(each.textContent ?? ''));
                tab?.click();
                return tabs.map(each => (each.textContent ?? '').trim());
              });
              await sleep(1_000);
              const shown = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')].map(each => (each.textContent ?? '').trim()));
              console.log(`KEPT-TERMINAL ${road}-${width} tabs ${JSON.stringify(picked)} picked ${JSON.stringify(shown)} column ${column}, terminal in sight ${String(await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-ferret-side] .xterm, [data-ferret-side] canvas, [data-ferret-side] [data-terminal]')].some(each => each.offsetWidth > 0)))}`);
              await page.screenshot({ path: join(OUT, `${road}-${width}-terminal.png`) });
            }
            await sleep(10_000);
            world.resetCounters();
            const until = Date.now() + STILL * 1000;
            for (let said = 0; Date.now() < until; said += 1) {
              if (state !== 'nobody works') talkOf(world).transcript.append([`I looked at bed ${String(said)} and its water runs.`]);
              await sleep(10_000);
            }
            const sums = new Map<string, { asks: number; bytes: number; whole: number }>();
            for (const each of world.routeEntries()) {
              const sum = sums.get(each.route) ?? { asks: 0, bytes: 0, whole: 0 };
              sums.set(each.route, { asks: sum.asks + 1, bytes: sum.bytes + each.bytes, whole: sum.whole + (each.status === 200 ? 1 : 0) });
            }
            const all = [...sums.values()];
            console.log(`KEPT-STILL ${road}-${width} ${state} | ${String(STILL)} s | asks ${String(all.reduce((sum, each) => sum + each.asks, 0))} | ${String(Math.round(all.reduce((sum, each) => sum + each.bytes, 0) / 1024))} KB`);
            for (const [route, sum] of [...sums].sort(([, a], [, b]) => b.bytes - a.bytes).slice(0, 14))
              console.log(`KEPT-STILL-ROUTE ${road}-${width} ${state} | ${route} | asks ${String(sum.asks)}, whole ${String(sum.whole)} | ${String(sum.bytes)} bytes`);
          }
          return;
        }

        if (MORE > 0) {
          const words = Array.from({ length: 40 }, (_, at) => `${String(at + 1)}. Bed ${String(at + 1)} was watered before sunrise and the hose is rolled up again.`).join('\n');
          for (let round = 1; round <= MORE; round += 1) {
            await step(lead);
            talkOf(world).transcript.append(messages(4));
            talkOf(world).transcript.appendOwner([
              `[message · action from ferret ada (session ${world.writers[0]?.ferret ?? LEAD_FERRET}) — not from the owner] To reply: fy send ada "<reply>"\nLetter ${String(round)}.\n${words}`,
            ]);
            talkOf(world).transcript.append(messages(12));
            await sleep(4000);
            await step(chat);
            if (ANCHOR === 'off') await page.addStyleTag({ content: '.fy-transcript { overflow-anchor: none !important; }' });
            const box = page.locator('.fy-transcript');
            await box.hover();
            // Up to the letter as a person goes there, until its top is a little above the edge.
            const standing = async (): Promise<{ top: number; height: number; next: number; scroll: number; button: string; at: number } | undefined> =>
              await page.evaluate(() => {
                const view = document.querySelector<HTMLElement>('.fy-transcript');
                const button = [...document.querySelectorAll<HTMLElement>('[data-transcript-row] button[aria-expanded]')].findLast(each => /^Show (more|less)$/.test(each.textContent ?? ''));
                const row = button?.closest<HTMLElement>('[data-transcript-row]');
                if (view === null || button === undefined || row == null) return undefined;
                const edge = view.getBoundingClientRect();
                const at = row.getBoundingClientRect();
                const rows = [...document.querySelectorAll<HTMLElement>('[data-transcript-row]')];
                const next = rows[rows.indexOf(row) + 1]?.getBoundingClientRect().top ?? Number.NaN;
                return { top: Math.round(at.top - edge.top), height: Math.round(at.height), next: Math.round(next - edge.top), scroll: Math.round(view.scrollTop), button: button.textContent ?? '', at: Math.round((row.querySelector('.fy-peer-text')?.getBoundingClientRect().top ?? Number.NaN) - edge.top) };
              });
            for (let turn = 0; turn < 40; turn += 1) {
              const now = await standing();
              if (now !== undefined && Math.abs(now.top + 30) < 3) break;
              await page.mouse.wheel(0, now === undefined ? -300 : Math.max(-300, Math.min(300, now.top + 30)));
              await sleep(200);
            }
            await sleep(1000);
            const said: string[] = [];
            const note = async (when: string): Promise<void> => {
              const now = await standing();
              said.push(`${when}: top ${String(now?.top)} height ${String(now?.height)} next ${String(now?.next)} ${now?.button ?? '-'} | words at ${String(now?.at)}`);
            };
            await note('before');
            // By its own place on the screen: nothing scrolls for the press.
            const at = await page.evaluate(() => {
              // The button is there for the keyboard; a mouse presses the words.
              const place = [...document.querySelectorAll<HTMLElement>('[data-transcript-row] .fy-peer-text')].at(-1)?.getBoundingClientRect();
              return place === undefined ? undefined : { x: place.x + place.width / 2, y: place.bottom - 8 };
            });
            if (at === undefined) throw new Error('no letter to open');
            await page.mouse.click(at.x, at.y);
            await sleep(1200);
            await note('opened');
            await page.evaluate(() => {
              const button = [...document.querySelectorAll<HTMLElement>('[data-transcript-row] button[aria-expanded]')].findLast(each => /^Show less$/.test(each.textContent ?? ''));
              button?.click();
            });
            await sleep(1200);
            await note('closed');
            if (round === 1) await page.screenshot({ path: join(OUT, 'more.png') });
            console.log(`KEPT-MORE ${road}-${width} ${round} | ${said.join(' | ')}`);
          }
          return;
        }

        if (SEEN > 0) {
          const see = (to: 'hidden' | 'visible'): Promise<void> =>
            page.evaluate(state => {
              Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
              Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
              document.dispatchEvent(new Event('visibilitychange'));
            }, to);
          for (let round = 1; round <= SEEN; round += 1) {
            await page.goto(`${world.siteOrigin}${lead}`);
            // A quiet moment, and the six one after the other.
            await sleep(40_000);
            // The one the page asks for last of all it keeps ready: the chat on screen takes a place, then the ferrets that moved last.
            const writing = [{ ferret: TALK_FERRET, transcript: talkOf(world).transcript }, ...world.writers];
            const listed = JSON.parse((await world.adminCall('GET', '/v1/ferrets')).text) as readonly {
              readonly id: string;
              readonly mode?: string;
              readonly state: string;
              readonly stateAt: string;
            }[];
            const line = listed
              .filter(each => each.mode === 'interactive' && each.state !== 'stopped' && each.id !== LEAD_FERRET)
              .sort((a, b) => Date.parse(b.stateAt) - Date.parse(a.stateAt))
              .slice(0, 5)
              .map(each => each.id);
            const pressedOne = line.findLast(id => writing.some(each => each.ferret === id)) ?? '';
            console.log(`KEPT-LINE ${round} | ${line.map(id => (writing.some(each => each.ferret === id) ? id.slice(0, 8) : `(${id.slice(0, 8)})`)).join(' ')} | pressed ${pressedOne.slice(0, 8)} as number ${line.indexOf(pressedOne) + 2} of ${line.length + 1}`);
            await see('hidden');
            await sleep(20_000);
            const last = `SEEN-${road}-${width}-${round}`;
            for (const each of writing) {
              each.transcript.appendWork(20, 1000, sentenceOf);
              each.transcript.append([`${each.ferret === pressedOne ? last : 'Well,'} there is more to read`]);
            }
            await sleep(15_000);
            const came: { readonly at: number; readonly messages: number; readonly bytes: number }[] = [];
            const look = (): void => {
              const now = world.relay?.came().daemon;
              if (now !== undefined) came.push({ at: Date.now(), ...now });
            };
            look();
            const looking = setInterval(look, 20);
            await page.evaluate(() => {
              const kept = window as unknown as { keptTasks?: { at: number; ms: number }[] };
              if (kept.keptTasks === undefined)
                new PerformanceObserver(seen => {
                  for (const task of seen.getEntries()) kept.keptTasks?.push({ at: performance.timeOrigin + task.startTime, ms: task.duration });
                }).observe({ entryTypes: ['longtask'] });
              kept.keptTasks = [];
            });
            await see('visible');
            if (REST > 0) await sleep(REST);
            const pressed = Date.now();
            const row = await measure(`chat seen again ${round}`, width, { go: `${base}/ferrets/${pressedOne}/chat`, region: words.region, want: last });
            clearInterval(looking);
            const begin = came[0];
            const until = pressed + (row?.wantedMs ?? 0);
            const then = came.findLast(each => each.at <= until);
            const all = came.at(-1);
            const tasks = await page.evaluate(() => (window as unknown as { keptTasks?: { at: number; ms: number }[] }).keptTasks ?? []);
            // Each quarter of a second after the press: messages / KB come so far, and how long the page was busy in it (long tasks only).
            const steps = Array.from({ length: 16 }, (_, at) => pressed + at * 250);
            console.log(
              `KEPT-TIME ${road}-${width} ${round} | ${steps
                .map(from => {
                  const now = came.findLast(each => each.at <= from + 250) ?? begin;
                  const busy = tasks.reduce((sum, task) => sum + Math.max(0, Math.min(from + 250, task.at + task.ms) - Math.max(from, task.at)), 0);
                  return `${String(from + 250 - pressed)}: ${String((now?.messages ?? 0) - (begin?.messages ?? 0))}/${String(Math.round(((now?.bytes ?? 0) - (begin?.bytes ?? 0)) / 1024))} busy ${String(Math.round(busy))}`;
                })
                .join(' | ')}`,
            );
            // Only a trial build writes these: when each object was asked for and answered.
            const spoken = await page.evaluate(() => (window as unknown as { keptSpoken?: [number, string, string, number][] }).keptSpoken ?? []);
            const heard: string[] = [];
            for (const [at, what, id, many] of spoken) {
              const ms = Math.round(at - pressed);
              if (ms < -400 || ms > 4000) continue;
              const who = id.endsWith(pressedOne) ? 'PRESSED' : id.slice(0, 22);
              heard.push(`${String(ms)} ${what} ${who}${many > 0 ? ` ${String(many)}` : ''}`);
            }
            if (heard.length > 0) console.log(`KEPT-SPOKEN ${road}-${width} ${round} | ${heard.slice(0, 90).join(' | ')}`);
            console.log(
              `KEPT-SEEN ${road}-${width} ${round} | first words ${row?.firstMs ?? '-'} | last words ${row?.wantedMs ?? '-'} | from the computer until then ${String((then?.messages ?? 0) - (begin?.messages ?? 0))} messages ${String(Math.round(((then?.bytes ?? 0) - (begin?.bytes ?? 0)) / 1024))} KB | in the whole watch ${String((all?.messages ?? 0) - (begin?.messages ?? 0))} messages ${String(Math.round(((all?.bytes ?? 0) - (begin?.bytes ?? 0)) / 1024))} KB`,
            );
          }
          return;
        }

        if (COUNT > 0) {
          await step(chat);
          // The six are followed by now: a quiet moment, and one after the other.
          const working = [talkOf(world), ...world.writers];
          for (const each of working) await each.transcript.step('I begin with the first bed now.', 500);
          await sleep(40_000);
          const turned = async (to: 'hidden' | 'visible'): Promise<void> => {
            await page.evaluate(state => {
              Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
              Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
              document.dispatchEvent(new Event('visibilitychange'));
            }, to);
            await sleep(5000);
          };
          for (const state of ['visible', 'hidden', 'nobody works'] as const) {
            if (state !== 'nobody works') await turned(state);
            else await turned('visible');
            const before = world.relay?.came();
            const until = Date.now() + COUNT * 60_000;
            let steps = 0;
            // Four commands a minute each, as a ferret at work was counted: not in step with one another.
            if (state !== 'nobody works')
              await Promise.all(
                working.map(async (each, at) => {
                  await sleep(at * 2500);
                  while (Date.now() < until) {
                    steps += 1;
                    await each.transcript.step(`I look at bed ${String(steps)} now, and then whether its water runs before sunrise.`, 4000);
                    await sleep(11_000);
                  }
                }),
              );
            else await sleep(COUNT * 60_000);
            await sleep(5000);
            const after = world.relay?.came();
            if (before === undefined || after === undefined) throw new Error('counting needs the relay');
            const gone = (who: 'daemon' | 'client'): string =>
              `${String(after[who].messages - before[who].messages)} messages ${String(Math.round((after[who].bytes - before[who].bytes) / 1024))} KB`;
            console.log(`KEPT-COUNT ${road}-${width} ${state} | ${String(COUNT)} minutes, ${String(steps)} steps of ${String(working.length)} ferrets | from the computer ${gone('daemon')} | from the page ${gone('client')} | pings ${String(after.pings - before.pings)}`);
          }
          return;
        }

        if (GATE !== '') {
          // Two versions are compared side by side: the first one that is ready waits for the other.
          const [gate = '', me = ''] = GATE.split(',');
          await Bun.write(`${gate}.${me}-${width}`, 'ready');
          const both = ['t', 'j'].map(each => `${gate}.${each}-${width}`);
          for (let wait = 0; ; wait += 1) {
            if ((await Promise.all(both.map(async each => await Bun.file(each).exists()))).every(Boolean)) break;
            if (wait > 1500) throw new Error('the other version never came: nothing is compared');
            await sleep(1000);
          }
          console.log(`KEPT-GATE both ready at ${new Date().toISOString()}`);
        }
        const facts = TIMES === 0 ? undefined : await pageFacts(page);
        let last = fresh;
        for (let time = 1; time <= TIMES; time += 1) {
          await step(lead);
          if (NEWS > 0) {
            last = `NEW-${road}-${width}-${time}`;
            if (HEAVY.has('work')) talkOf(world).transcript.appendWork(NEWS, 1000, sentenceOf);
            else talkOf(world).transcript.append(someMessages(NEWS));
            talkOf(world).transcript.append([`${last} there is more to read`]);
            await sleep(4000);
          }
          const held = await facts?.held();
          await facts?.begin();
          const given = { go: chat, region: words.region, want: last, drawings: CHART, settleMs: 1500 };
          const row = await measure(`chat news time ${time}`, width, given, 300);
          const rows = await page.locator(`${words.region} .fy-message`).count();
          const pieces = await page.locator(`${words.region} [data-transcript-piece]`).count();
          const way = row === undefined ? '-' : await facts?.way(row.pressedAt, row.wantedMs);
          console.log(`KEPT-WAY ${road}-${width} ${time} | first words ${row?.firstMs ?? '-'} | last words ${row?.wantedMs ?? '-'} | ${way} | messages ${rows} pieces ${pieces} | before it: ${held}`);
        }
        if (EARLY > 0) {
          const wrong: string[] = [];
          talkOf(world).transcript.append(messages(200));
          await step(chat);
          await sleep(8000);
          const anchorOff = async (): Promise<void> => {
            if (ANCHOR === 'off')
              await page.addStyleTag({ content: '.fy-transcript { overflow-anchor: none !important; }' });
          };
          await anchorOff();
          for (let round = 1; round <= EARLY; round += 1) {
            await step(lead);
            if (RELOAD) {
              await page.reload();
              await page.locator('.fy-transcript').waitFor();
              await anchorOff();
            }
            await sleep(1500);
            await page.evaluate(() => {
              const seen = { lines: [] as string[], tops: [] as number[], blank: 0, frames: 0, drawn: [] as number[] };
              (globalThis as unknown as { keptEarly: typeof seen }).keptEarly = seen;
              const look = (): void => {
                const box = document.querySelector<HTMLElement>('.fy-transcript');
                if (box !== null) {
                  const edge = box.getBoundingClientRect();
                  seen.frames += 1;
                  const drawn = document.querySelectorAll('.fy-transcript [data-transcript-kind]').length;
                  if (seen.drawn.at(-1) !== drawn) seen.drawn.push(drawn);
                  // What a person sees of the first frames: how far down from the top of the box the first drawn row begins.
                  if (seen.tops.length < 6) {
                    const first = document.querySelector('.fy-transcript [data-transcript-kind]');
                    if (first !== null) seen.tops.push(Math.round(first.getBoundingClientRect().top - edge.top));
                  }
                  for (const space of document.querySelectorAll<HTMLElement>('.fy-transcript-space')) {
                    const at = space.getBoundingClientRect();
                    if (at.bottom > edge.top + 1 && at.top < edge.bottom) seen.blank += 1;
                  }
                  // WHAT IS PAINTED: a fresh observer is told last of all, after the browser's layout and after the page's own observers put the line back.
                  const painted = new ResizeObserver(() => {
                    painted.disconnect();
                    const row = document.querySelector('[data-kept-early]');
                    const line = row === null ? undefined : Math.round(row.getBoundingClientRect().top);
                    if (line !== undefined && seen.lines.at(-1) !== String(line)) {
                      seen.lines.push(String(line));
                      const names = [...document.querySelectorAll<HTMLElement>('[data-transcript-row]')].filter(each => {
                        const at = each.getBoundingClientRect();
                        return at.height > 0 && at.bottom > edge.top && at.top < edge.bottom;
                      });
                      const trace = ((globalThis as unknown as { keptTrace?: string[] }).keptTrace ??= []);
                      if (trace.length < 16)
                        trace.push(
                          `line ${line} scroll ${Math.round(box.scrollTop)}/${Math.round(box.scrollHeight)} box ${Math.round(edge.top)}-${Math.round(edge.bottom)} | ` +
                            names
                              .slice(0, 9)
                              .map(each => {
                                const at = each.getBoundingClientRect();
                                const mouse = each.matches(':hover') || each.querySelector(':hover') !== null ? '*' : '';
                                return `${mouse}${each.hasAttribute('data-kept-early') || each.querySelector('[data-kept-early]') !== null ? 'L' : ''}${Math.round(at.top)}+${Math.round(at.height)}`;
                              })
                              .join(' '),
                        );
                    }
                  });
                  painted.observe(document.documentElement);
                }
                requestAnimationFrame(look);
              };
              look();
            });
            // No wait at all: the wheel turns as soon as there are rows to turn.
            await step(chat, 0);
            await page.locator('.fy-transcript [data-transcript-kind]').last().waitFor();
            await page.locator('.fy-transcript').hover();
            for (let turn = 0; turn < 4; turn += 1) {
              await page.mouse.wheel(0, -400);
              await sleep(60);
            }
            if (AWAY) await page.mouse.move(1, 1);
            await sleep(250);
            const drawnThen = await page.evaluate(() => {
              const box = document.querySelector('.fy-transcript')?.getBoundingClientRect();
              [...document.querySelectorAll('[data-transcript-kind]')]
                .find(each => each.getBoundingClientRect().top >= (box?.top ?? 0) + 20)
                ?.setAttribute('data-kept-early', '');
              return document.querySelectorAll('.fy-transcript [data-transcript-kind]').length;
            });
            await sleep(LEAVE);
            const seen = await page.evaluate(() => {
              const { keptEarly } = globalThis as unknown as {
                keptEarly: { lines: string[]; tops: number[]; blank: number; frames: number; drawn: number[] };
              };
              const row = document.querySelector('[data-kept-early]');
              const box = document.querySelector<HTMLElement>('.fy-transcript');
              return {
                ...keptEarly,
                words: row?.textContent?.slice(0, 60) ?? '',
                line: row?.getBoundingClientRect().top ?? Number.NaN,
                below: (box?.scrollHeight ?? 0) - (box?.scrollTop ?? 0) - (box?.clientHeight ?? 0),
              };
            });
            for (const each of await page.evaluate(() => (globalThis as unknown as { keptTrace?: string[] }).keptTrace ?? []))
              console.log(`KEPT-TRACE ${round} ${each}`);
            // Left at that line and opened again: the same words stand at the same height.
            await step(lead);
            await sleep(1000);
            await step(chat);
            await sleep(3000);
            const again = await page.evaluate(
              words =>
                [...document.querySelectorAll('[data-transcript-kind]')]
                  .find(each => (each.textContent ?? '').startsWith(words))
                  ?.getBoundingClientRect().top ?? null,
              seen.words,
            );
            console.log(
              `KEPT-EARLY ${road}-${width} ${round} | drawn then ${drawnThen} | drawn ${seen.drawn.join(',')} | the line stood at ${seen.lines.join(',')} | blank frames ${seen.blank} of ${seen.frames} | first rows at ${seen.tops.join(',')} | below ${seen.below} | opened again ${again}`,
            );
            if (!(seen.below > 300)) wrong.push(`${round}: the wheel did not leave the end`);
            if (LEAVE === 6000 && drawnThen >= (seen.drawn.at(-1) ?? 0)) wrong.push(`${round}: nothing was put in behind: says nothing`);
            const lines = seen.lines.map(Number);
            if (Math.max(...lines) - Math.min(...lines) > 2) wrong.push(`${round}: the line went`);
            if (seen.blank > 0) wrong.push(`${round}: a blank stretch was on screen`);
            if (again === null || Math.abs(again - seen.line) > 2) wrong.push(`${round}: opened again at another line`);
            const jump = page.locator('.fy-jump-latest');
            if ((await jump.count()) > 0) await jump.click();
            await sleep(1000);
          }
          if (BUSY) {
            await step(lead);
            await step(chat, 200);
            const counts: string[] = [];
            for (let word = 0; word < 180; word += 1) {
              talkOf(world).transcript.append(messages(1));
              await sleep(330);
              if (word % 6 !== 0) continue;
              counts.push(String(await page.locator('.fy-transcript [data-transcript-kind]').count()));
            }
            const spaces = await page.locator('.fy-transcript-space').count();
            console.log(`KEPT-BUSY ${road}-${width} | rows drawn, each 2 s: ${counts.join(',')} | rooms kept at the end ${spaces}`);
          }
          expect(wrong).toEqual([]);
        }
        if (TIMES === 0 && EARLY === 0 && (`${road}-${width}-chat`.includes(ONLY) || ONLY.includes('chat'))) {
          // Somebody who reads further up stays at their line while twenty more come in below.
          const moved: string[] = [];
          // The last round turns the wheel once and hardly at all: a shorter way than the line that goes.
          for (let round = 1; round <= ROUNDS + 1; round += 1) {
            const gentle = round === ROUNDS + 1;
            if (round > 1) {
              await step(lead);
              await step(chat);
              await sleep(2000);
            }
          // Every frame on which the box moved or grew, said once: what moved a reader is read from this, not guessed.
          await page.evaluate(() => {
            const seen: string[] = [];
            (globalThis as unknown as { keptFrames: string[] }).keptFrames = seen;
            const from = performance.now();
            let last = '';
            const look = (): void => {
              const box = document.querySelector('.fy-transcript') as HTMLElement | null;
              const pieces = [...document.querySelectorAll<HTMLElement>('[data-transcript-piece]')];
              const now = [
                Math.round(box?.scrollTop ?? -1),
                box?.scrollHeight,
                box?.clientHeight,
                pieces.length,
                pieces[0]?.dataset.transcriptPiece?.slice(-8),
                pieces.at(-1)?.dataset.transcriptPiece?.slice(-8),
                document.querySelectorAll('[data-staged]').length,
                document.querySelector('.fy-jump-latest') === null ? '-' : 'jump',
              ].join(' ');
              if (now !== last) seen.push(`${Math.round(performance.now() - from)}ms ${now}`);
              last = now;
              requestAnimationFrame(look);
            };
            look();
          });
          // From the end, with the pointer on a message whose time line shows only under it: the turn takes it away in the same frame. Every
          // round ends with the same words, so that the same message stands under the pointer when the next one begins.
          const jump = page.locator('.fy-jump-latest');
          if ((await jump.count()) > 0) await jump.click();
          await sleep(700);
          await page.locator('.fy-transcript').hover();
          await sleep(500);
          for (let turn = 0; turn < (gentle ? 1 : 6); turn += 1) {
            await page.mouse.wheel(0, gentle ? -5 : -400);
            await sleep(150);
          }
          await sleep(1500);
          const placeOf = async (mark: boolean) =>
            await page.evaluate(first => {
              const scroller = document.querySelector('.fy-transcript') as HTMLElement | null;
              const box = scroller?.getBoundingClientRect();
              const row = first
                ? [...document.querySelectorAll('[data-transcript-kind]')].find(
                    each => each.getBoundingClientRect().top >= (box?.top ?? 0) + 20,
                  )
                : document.querySelector('[data-kept-read]');
              if (first) row?.setAttribute('data-kept-read', '');
              return {
                line: row?.getBoundingClientRect().top,
                top: scroller?.scrollTop ?? 0,
                below: (scroller?.scrollHeight ?? 0) - (scroller?.scrollTop ?? 0) - (scroller?.clientHeight ?? 0),
              };
            }, mark);
          const stood = await placeOf(true);
          talkOf(world).transcript.append([...messages(20), `NEW-${road}-${width} there is more to read`]);
          await sleep(road === 'relay' ? 8000 : 4000);
          const stands = await placeOf(false);
          console.log(`KEPT ${road}-${width}-reading further up ${round} | stood ${JSON.stringify(stood)} | stands ${JSON.stringify(stands)}`);
          for (const each of await page.evaluate(() => (globalThis as unknown as { keptFrames: string[] }).keptFrames))
            console.log(`KEPT-FRAME ${road}-${width} ${round} ${each}`);
            // The wheel really went up, and the messages really came: only then does the place say anything.
            if (!gentle && !(stood.below > 300)) moved.push(`${round}: the wheel did not leave the end`);
            else if (Math.abs((stands.line ?? Number.NaN) - (stood.line ?? 0)) > 2) moved.push(`${round}: the line went`);
            else if (!(stands.below > stood.below + 300)) moved.push(`${round}: no message came`);
          }
          expect(moved).toEqual([]);
        }

        await step(lead);
        await measure('chat never opened', width, { go: `${base}/ferrets/${never}/chat`, region: words.region, want: `NEVER-${road}` });
        await step(chat);

        await measure('options new', width, { click: '[data-modes-trigger]', region: '[data-modes-body]' }, 300);
        await page.screenshot({ path: join(OUT, `${road}-${width}-options.png`) });
        await page.keyboard.press('Escape');
        await step(lead);
        await step(chat);
        await measure('options again', width, { click: '[data-modes-trigger]', region: '[data-modes-body]' }, 300);
        await page.keyboard.press('Escape');

        for (const [name, path] of [
          ['move page', `${base}/ferrets/${TALK_FERRET}/move`],
          ['new ferret', `${base}/new`],
          ['settings', `${base}/settings`],
          ['runtimes', `${base}/settings/runtimes`],
          ['profiles', `${base}/settings/runtimes/profiles`],
          ['model sets', `${base}/settings/runtimes/model-sets`],
          ['agents', `${base}/settings/runtimes/agents`],
          ['model list', `${base}/settings/feed`],
          ['accounts', `${base}/settings/accounts`],
          ['skills', `${base}/settings/skills`],
          ['mcp', `${base}/settings/mcp/mcp`],
          ['warden settings', `${base}/settings/warden`],
          ['budgets', `${base}/settings/usage`],
          ['lessons settings', `${base}/settings/lessons`],
          ['warden', `${base}/warden`],
          ['topics', `${base}/topics`],
          ['board', `${base}/board`],
          ['agenda', `${base}/agenda`],
          ['lessons', `${base}/lessons`],
          ['status', `${base}/status`],
        ] as const) {
          if (!`${road}-${width}-${name} new again`.includes(ONLY.replace(/ (?:new|again)$/u, ''))) continue;
          await step(lead, 1500);
          await measure(`${name} new`, width, { go: path, region: 'main' });
          await page.screenshot({ path: join(OUT, `${road}-${width}-${name.replaceAll(' ', '-')}.png`) });
          await step(lead, 1500);
          await measure(`${name} again`, width, { go: path, region: 'main' }, STANDS_AT_THE_PRESS.has(name) ? 300 : undefined);
        }

        await step(`${base}/task/${task}?tab=history`, 4000);
        // Every answer may be held back: the tab is there when the task and its design were read.
        await page.getByRole('tab', { name: 'Design' }).waitFor({ timeout: 30_000 });
        const design = { click: '[role="tab"][data-tab="design"], [role="tab"]:is([id*="design"])', region: 'main', want: 'Line 3 of bed 1' };
        await page.getByRole('tab', { name: 'Design' }).evaluateAll(all => {
          for (const each of all) each.setAttribute('data-tab', 'design');
        });
        await measure('design tab new', width, design);
        await page.screenshot({ path: join(OUT, `${road}-${width}-design.png`) });
        await page.getByRole('tab', { name: 'History' }).click();
        await sleep(1500);
        await page.getByRole('tab', { name: 'Design' }).evaluateAll(all => {
          for (const each of all) each.setAttribute('data-tab', 'design');
        });
        await measure('design tab again', width, design, 100);
      });

    test('put away', async () => {
      clearInterval(writing);
      await world?.stop();
    });
  });

describe('the table', () => {
  afterAll(() => {
    for (const row of rows) console.log(line(row));
  });
  test.skipIf(SWITCH > 0)('a page seen before stands at the press', () => {
    expect(rows.length).toBeGreaterThan(0);
    if (!JUDGE) return;
    const slow = rows.flatMap(row => {
      const took = row.wantedMs ?? row.filledMs;
      return row.limitMs !== undefined && (took === null || took > row.limitMs)
        ? [`${row.name}: ${took ?? 'never'} ms, wanted ${row.limitMs}`]
        : [];
    });
    expect(slow).toEqual([]);
  });
});
