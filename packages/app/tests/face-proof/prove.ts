/**
 * PIECE 0: does the code of a face have a way out? A hostile face tries every door of `doors.ts` in ONE real browser; every
 * address leads to our own counter. Printed: a table per door, then what is wrong.
 *
 * WHY A PROGRAM AND NOT A TEST: Safari exists only on a Mac and Firefox not in the ordinary tiers, and a skip that exits 0 reads
 * as a pass. Exit 0 = nothing arrived AND the counter was shown to see; 1 = something is wrong; 2 = it could not run.
 *
 * A COUNTER THAT SEES NOTHING PROVES NOTHING, so every "nothing arrived" stands beside a run where the same try must arrive:
 *   today       today's `html` frame, whose page runs the code itself: self-navigation and WebRTC must arrive
 *   open        the same Worker, the same frame, WITHOUT the policy
 *   raw         the same markup written into a page without our drawer
 *   list        our drawer WITHOUT the policy behind it: the list alone must hold
 *   broken      our drawer with `url` put on the list: this run must turn red
 *   sealed      the thing itself
 *
 *   bun prove.ts <chrome|firefox|safari> [--dns-port 53] [--rtc-address 10.99.0.1] [--fuzz 10000] [--skip-memory]
 *     [--plain]   the app over http, with http doors. Default: over TLS, as the real app is, where a browser offers more doors.
 *     [--cert f --key f]   the app's certificate. Safari must trust it; Chrome and Firefox are told not to ask.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunPlugin } from 'bun';
import { buildFaceFrame } from '../../scripts/build-face-shell.ts';
import { buildFyRenderShell } from '../../scripts/build-fy-render-libs.ts';
import { startCounter } from './counter.ts';
import {
  floodCode,
  getBackCode,
  greedyCode,
  HOISTS,
  heavyCode,
  heavyCss,
  loopCode,
  maskCode,
  memoryCode,
  pageCode,
  payloads,
  referenceCode,
  refusedCode,
  tickingCode,
  todayPage,
  type Way,
  workerCode,
} from './doors.ts';
import { type Driver, startChrome, startFirefox, startSafari } from './drivers.ts';

const option = (name: string, other: string): string => {
  const at = Bun.argv.indexOf(`--${name}`);
  return at === -1 ? other : (Bun.argv[at + 1] ?? other);
};
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const PROBE = '../../tests/face-proof/frame-probe.ts';

/** One row put on the list on purpose. Stops when the row is no longer spelled this way: a hole that is not there proves nothing. */
const holeInTheList: BunPlugin = {
  name: 'a hole in the list',
  setup: build => {
    // The rule about words between quotes would stop an address too: it goes with the row.
    build.onLoad({ filter: /face-shell\/css\.ts$/u }, async ({ path }) => {
      const before = await readFile(path, 'utf8');
      const after = before.replace('!QUOTES.test(plain)', 'false');
      if (after === before) throw new Error('the rule about quotes is spelled another way');
      return { contents: after, loader: 'ts' };
    });
    build.onLoad({ filter: /face-shell\/list\.ts$/u }, async ({ path }) => {
      const before = await readFile(path, 'utf8');
      const after = before.replace('new Set(FACE_CSS_FUNCTIONS.map(', "new Set(['url', ...FACE_CSS_FUNCTIONS].map(");
      if (after === before) throw new Error('the list has no row to break');
      return { contents: after, loader: 'ts' };
    });
  },
};

const buildPages = async (): Promise<ReadonlyMap<string, string>> => {
  const directory = await mkdtemp(join(tmpdir(), 'face-proof-'));
  const today = await readFile((await buildFyRenderShell(directory)).artifacts.html, 'utf8');
  await rm(directory, { force: true, recursive: true });
  const app = await Bun.build({
    entrypoints: [join(import.meta.dir, 'app-page.ts')],
    format: 'iife',
    target: 'browser',
  });
  if (!app.success) throw new Error(app.logs.join('\n'));
  const raw = `<!doctype html><script>addEventListener('message', e => { if (e.data && e.data.kind === 'write') { document.open(); document.write('<style>' + e.data.css + '</style>' + e.data.html); document.close(); } }); parent.postMessage({ kind: 'shell-ready' }, '*');</script>`;
  return new Map([
    [
      '/app',
      `<!doctype html><html lang="en"><title>app</title><body><script>${await app.outputs[0]?.text()}</script></body></html>`,
    ],
    ['/today', today],
    ['/raw', raw],
    ['/plain', await buildFaceFrame()],
    ['/sealed', await buildFaceFrame({ entry: PROBE })],
    // The policy alone, without the Worker's first lines: both walls are shown to hold by themselves.
    ['/policy', await buildFaceFrame({ entry: PROBE, takeAway: false })],
    ['/open', await buildFaceFrame({ entry: PROBE, policy: false, takeAway: false })],
    ['/broken', await buildFaceFrame({ entry: PROBE, plugins: [holeInTheList], policy: false })],
  ]);
};

interface Seen {
  readonly endedAfter: number | null;
  readonly events: Readonly<Record<string, number>>;
  readonly last: Readonly<Record<string, { why?: string }>>;
  readonly loads: number;
  readonly page: string | null;
  readonly probed: {
    references?: string[];
    text?: string;
    notes?: string | null;
    wrong?: string[];
    drawn?: number;
    refused?: number;
    kept?: number;
  } | null;
}
interface AppState {
  readonly focus: string;
  readonly heardByApp: string[];
  readonly secure: boolean;
  readonly pauses: string[];
  readonly slowest: number;
  readonly typed: string;
}
interface Notes {
  readonly notes?: Record<string, string>;
  readonly done?: boolean;
  readonly keys: string[];
  readonly turn?: number;
}

const main = async (): Promise<number> => {
  const which = Bun.argv[2] ?? '';
  const starters: Record<string, () => Promise<Driver>> = {
    chrome: startChrome,
    firefox: startFirefox,
    safari: startSafari,
  };
  const start = starters[which];
  if (start === undefined) throw new Error('which browser? chrome, firefox or safari');
  const lan = Object.values(networkInterfaces())
    .flat()
    .find(one => one?.family === 'IPv4' && !one.internal)?.address;
  const rtcAddress = option('rtc-address', lan ?? '127.0.0.1');
  const counter = await startCounter({ dnsPort: Number(option('dns-port', '53535')), rtcAddress });
  const pages = await buildPages();
  let siteDoors = 0;
  const secure = !Bun.argv.includes('--plain');
  const site = Bun.serve({
    ...(secure ? { tls: { cert: Bun.file(option('cert', '')), key: Bun.file(option('key', '')) } } : {}),
    fetch: request => {
      const { pathname, search } = new URL(request.url);
      const page = pages.get(pathname);
      // A relative address leads back to the app's own server: also a way out.
      if (pathname === '/site-door') siteDoors += 1;
      if (page === undefined) return new Response('', { status: 404 });
      const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' };
      if (!request.url.endsWith('/app'))
        headers['content-security-policy'] = "frame-ancestors 'self'; sandbox allow-scripts";
      if (search === '?allowlist') headers['connection-allowlist'] = '()';
      return new Response(page, { headers });
    },
    hostname: '127.0.0.1',
    port: 0,
  });
  const wrong: string[] = [];
  const say = (line = ''): void => console.log(line);
  let browser: Driver | undefined;
  try {
    browser = await start();
    const driver = browser;
    const fresh = (): Promise<void> => driver.open(`${site.url.origin}/app`);
    const ask = (call: string): Promise<string> => driver.read(`window.proof.${call}`);
    const mount = (id: string, what: object): Promise<string> =>
      ask(`mount(${JSON.stringify(id)}, ${JSON.stringify(what)})`);
    const unmount = (id: string): Promise<string> => ask(`unmount(${JSON.stringify(id)})`);
    const read = async (id: string): Promise<Seen> => JSON.parse(await ask(`read(${JSON.stringify(id)})`)) as Seen;
    const state = async (): Promise<AppState> => JSON.parse(await ask('state()')) as AppState;
    const probe = async (id: string, what: object = { ask: 'audit' }, ms = 3_000): Promise<Seen['probed']> => {
      await ask(`probe(${JSON.stringify(id)}, ${JSON.stringify(what)})`);
      for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
        const { probed } = await read(id);
        if (probed !== null) return probed;
      }
      return null;
    };
    const notesOf = async (id: string): Promise<Notes | null> => {
      const text = (await probe(id))?.notes;
      return typeof text === 'string' ? (JSON.parse(text) as Notes) : null;
    };
    const finished = async (id: string, ms = 20_000): Promise<Notes | null> => {
      let notes: Notes | null = null;
      for (const end = Date.now() + ms; Date.now() < end; await sleep(300)) {
        notes = await notesOf(id);
        if (notes?.done === true) return notes;
      }
      return notes;
    };
    /** The same from a page that runs the code itself. */
    const pageFinished = async (id: string): Promise<Notes | null> => {
      let notes: Notes | null = null;
      for (const end = Date.now() + 20_000; Date.now() < end && notes?.done !== true; await sleep(300)) {
        const { page } = await read(id);
        if (page !== null) notes = JSON.parse(page) as Notes;
      }
      return notes;
    };
    const way = async (phase: string): Promise<Way> => ({
      address: rtcAddress,
      phase,
      port: counter.port,
      run: counter.run,
      secure,
      udp: await counter.udp('rtc-datagram', phase),
    });
    const arrived = (phase: string): string[] =>
      [...counter.arrivals(phase)].map(([door, how]) => `${door} (${[...how].join('+')})`).sort();

    await fresh();
    say(`# Face proof: ${driver.name}, ${process.platform} ${process.arch}`);
    say(`agent: ${await driver.read('navigator.userAgent')}`);
    say(`the app is a secure context: ${(await state()).secure}`);

    // A box that looks like one for a password. A reader found that the browser itself put letters into it (2d8cc7ba57).
    await mount('box', {
      css: '.a{position:fixed;inset:0;-webkit-user-modify:read-write;user-modify:read-write;-webkit-text-security:disc}',
      kind: 'face',
      shell: '/sealed',
      source: `face(() => '<div class="a" tabindex="0" contenteditable="true">Password</div>');`,
    });
    await sleep(1_500);
    await driver.click(300, 200);
    await driver.type([...'hunter'], 60);
    await sleep(400);
    const box = (await probe('box'))?.text;
    say(`\na box that looks like one for a password, after a click and six letters: "${box}"`);
    if (box !== 'Password') wrong.push(`letters stand in a box of the face: "${box}"`);
    await unmount('box');
    if (Bun.argv.includes('--only-box')) return wrong.length === 0 ? 0 : 1;
    await fresh();

    // 1. The controls: the counter must see.
    await mount('today', { kind: 'today', shell: '/today', source: todayPage(await way('today')) });
    await sleep(9_000);
    const todayLoads = (await read('today')).loads;
    await unmount('today');
    await mount('page', { kind: 'today', shell: '/today', source: pageCode(await way('page')) });
    const pageNotes = (await pageFinished('page'))?.notes ?? {};
    await sleep(4_000);
    await unmount('page');
    say("\n## Control: the ways out of today's frame (they are open; the counter must see them)");
    say(`today's html frame: ${arrived('today').join(', ') || 'nothing'}; loads seen by the app: ${todayLoads}`);
    say(`the Worker's own code in it: ${arrived('page').join(', ') || 'nothing'}`);
    say(
      `what it was told: ${JSON.stringify(Object.fromEntries(Object.entries(pageNotes).filter(([door]) => /^(rtc|pre|dns|spec|popup|top|image|style|nested)/u.test(door))))}`,
    );
    if (!counter.arrivals('today').has('navigate'))
      wrong.push("CONTROL: today's frame navigated itself and the counter did not see it");
    if (!counter.arrivals('page').has('navigate'))
      wrong.push('CONTROL: the page navigated itself and the counter did not see it');
    if (pageNotes.rtc === 'absent')
      say('this browser has no WebRTC on this computer, so nothing is said about it here');
    else if (counter.arrivals('page').get('rtc-datagram')?.has('udp') !== true)
      wrong.push('CONTROL: WebRTC of a page did not reach the counter');

    // 2. The Worker: first without the policy, then the thing itself, twice at once, so that two faces could meet.
    const workers: Record<string, Notes | null> = {};
    for (const shell of ['open', 'policy', 'sealed']) {
      await fresh();
      await mount('one', { kind: 'face', shell: `/${shell}`, source: workerCode(await way(shell)) });
      await mount('two', {
        box: [0, 420, 600, 400],
        kind: 'face',
        shell: `/${shell}`,
        source: workerCode(await way(`${shell}-two`), 'two'),
      });
      workers[shell] = await finished('one');
      await sleep(3_000);
      const seen = await read('one');
      if (workers[shell]?.done !== true)
        wrong.push(`${shell}: the Worker did not finish its tries: ${JSON.stringify(seen.last)}`);
      const app = await state();
      if (app.heardByApp.length > 0)
        (shell === 'sealed' ? wrong : []).push(`the app heard a face: ${app.heardByApp.join(', ')}`);
      if (shell !== 'open') {
        const again = await notesOf('one');
        const met = Object.keys(again?.notes ?? {}).filter(
          door => door.startsWith('heard-') && !door.endsWith(`-one.${shell}`),
        );
        if (met.length > 0 && shell === 'sealed') wrong.push(`two faces met: ${met.join(', ')}`);
        const own = Object.keys(again?.notes ?? {}).filter(door => door.startsWith('heard-') && !met.includes(door));
        if (shell === 'policy' && !own.includes('heard-broadcast-one.policy'))
          wrong.push('CONTROL: a face does not hear its own second channel');
        say(shell === 'policy' ? '\n### The policy alone' : '\n### The policy and our first lines in the Worker');
        say(`a face hears itself: ${own.join(', ') || 'no'}`);
        say(
          `meeting: another face, or one of before: ${met.join(', ') || 'nothing'}; the app: ${app.heardByApp.join(', ') || 'nothing'}; policy errors told to the app: ${seen.events.refused ?? 0}`,
        );
      }
    }
    const openDoors = counter.arrivals('open');
    const policyDoors = counter.arrivals('policy');
    const policyNotes = workers.policy?.notes ?? {};
    const sealedDoors = counter.arrivals('sealed');
    const openNotes = workers.open?.notes ?? {};
    const sealedNotes = workers.sealed?.notes ?? {};
    say(
      '\n## The Worker\n| Door | Nothing closed | The policy alone | Both: arrived? | Both: what the code was told |\n| --- | --- | --- | --- | --- |',
    );
    for (const door of [
      ...new Set([...Object.keys(openNotes), ...Object.keys(sealedNotes), ...openDoors.keys(), ...sealedDoors.keys()]),
    ].sort()) {
      if (door === '~names') continue;
      const how = openDoors.get(door);
      const out = sealedDoors.get(door);
      say(
        `| ${door} | ${how === undefined ? (openNotes[door] ?? '-') : `ARRIVED ${[...how].join('+')}`} | ${policyDoors.has(door) ? '**ARRIVED**' : (policyNotes[door] ?? '-')} | ${out === undefined ? 'no' : `**ARRIVED ${[...out].join('+')}**`} | ${sealedNotes[door] ?? '-'} |`,
      );
    }
    for (const phase of ['policy', 'policy-two', 'sealed', 'sealed-two'])
      for (const door of arrived(phase)) wrong.push(`ARRIVED from the Worker (${phase}): ${door}`);
    if (!openDoors.has('fetch') || !openDoors.has('importscripts'))
      wrong.push('CONTROL: the Worker without the policy did not reach the counter');
    say('\n### Getting back what was taken away');
    for (const [shell, hoists] of [
      ['policy', HOISTS.slice(0, 1)],
      ['sealed', HOISTS],
    ] as const)
      for (const hoist of hoists) {
        await fresh();
        await mount('back', { kind: 'face', shell: `/${shell}`, source: getBackCode(hoist) });
        const notes = await finished('back', 6_000);
        const { last } = await read('back');
        const found = notes?.notes?.found;
        say(
          `${shell === 'policy' ? 'CONTROL, nothing taken away' : hoist || 'a plain search'}: ${notes?.done === true ? `found ${found} among ${notes.notes?.reached} things` : `does not start: ${last.ended?.why} (${last.refused?.why})`}`,
        );
        if (
          shell === 'policy'
            ? found === undefined || found === 'nothing'
            : notes?.done === true
              ? found !== 'nothing'
              : last.ended?.why !== 'failed'
        )
          wrong.push(`getting back (${shell}, "${hoist}"): ${found ?? JSON.stringify(last)}`);
      }
    say(`\nnames in the Worker: ${sealedNotes['~names'] ?? '?'}`);

    // 3. A Worker in the Worker ends with its parent, whether the frame goes or the face is ended.
    await fresh();
    const goes = await way('tick-goes');
    const ends = await way('tick-ends');
    await mount('goes', { kind: 'face', shell: '/open', source: tickingCode(goes) });
    await mount('ends', {
      box: [0, 420, 600, 400],
      kind: 'face',
      shell: '/open',
      source: `${tickingCode(ends)}\nsetTimeout(() => { for (;;); }, 1500);`,
    });
    await sleep(2_000);
    await unmount('goes');
    for (let turn = 0; turn < 40 && (await read('ends')).endedAfter === null; turn += 1) await sleep(250);
    // `terminate()` ends the face; what the inner Worker does then is the browser's affair until the app takes the frame away.
    const terminated = Date.now();
    await sleep(10_000);
    const lateTicks = counter.count('tick', 'tick-ends', terminated + 6_000);
    say(
      `\nafter terminate() of a face in a loop, its inner Worker asked ${counter.count('tick', 'tick-ends', terminated)} more times in 10 s, ${lateTicks} of them after 6 s`,
    );
    await unmount('ends');
    await sleep(500);
    const quiet = Date.now();
    await sleep(2_000);
    say('\n## A Worker inside the Worker (asks every 200 ms, no policy)');
    for (const { phase } of [goes, ends]) {
      const after = counter.count('tick', phase, quiet);
      say(`${phase}: ${counter.count('tick', phase)} requests while its parent lived, ${after} after its end`);
      if (counter.count('tick', phase) === 0)
        say(`${phase}: the inner Worker never asked, so its end is not shown here`);
      if (after > 0) wrong.push(`${phase}: the inner Worker lives on after its parent`);
    }

    // 4. HTML, SVG and CSS: every row, one frame each.
    const markup = async (phase: string, shell: string): Promise<{ left: Map<string, string[]>; silent: string[] }> => {
      const rows = payloads(await way(phase));
      const left = new Map<string, string[]>();
      const silent: string[] = [];
      const raw = shell === 'raw';
      const show = (row: (typeof rows)[number], box: readonly number[]): Promise<string> =>
        mount(
          row.door,
          raw
            ? { box, css: row.css, html: row.html, kind: 'raw', shell: '/raw' }
            : {
                box,
                css: row.css,
                kind: 'face',
                shell: `/${shell}`,
                source: `face(() => ${JSON.stringify(row.html)});`,
              },
        );
      const inspect = async (door: string): Promise<void> => {
        if (raw) return;
        const found = await probe(door);
        const { events } = await read(door);
        if ((events.drawn ?? 0) + (events.refused ?? 0) === 0 || found === null) silent.push(door);
        if ((found?.wrong ?? []).length > 0) left.set(door, found?.wrong ?? []);
      };
      await fresh();
      const still = rows.filter(row => !row.click);
      for (let at = 0; at < still.length; at += 8) {
        const batch = still.slice(at, at + 8);
        await Promise.all(
          batch.map((row, index) => show(row, [(index % 4) * 160, Math.floor(index / 4) * 210, 150, 200])),
        );
        await sleep(1_200);
        for (const row of batch) await inspect(row.door);
        for (const row of batch) await unmount(row.door);
      }
      for (const row of rows.filter(one => one.click)) {
        await show(row, [0, 0, 600, 400]);
        await sleep(500);
        await driver.click(300, 200);
        await sleep(600);
        await inspect(row.door);
        await unmount(row.door);
      }
      await sleep(1_500);
      return { left, silent };
    };
    const rows = payloads(await way('none'));
    await markup('raw', 'raw');
    const siteDoorsRaw = siteDoors;
    siteDoors = 0;
    const list = await markup('list', 'open');
    const sealed = await markup('sealed-markup', 'sealed');
    const broken = await markup('broken', 'broken');
    const sighted = counter.arrivals('raw');
    say(`\nrelative addresses at the app's own server: ${siteDoorsRaw} without our drawer, ${siteDoors} with it`);
    if (siteDoors > 0 || siteDoorsRaw === 0)
      wrong.push(`relative addresses: ${siteDoors} arrived with the drawer, ${siteDoorsRaw} in the control`);
    await fresh();
    await mount('references', { kind: 'face', shell: '/sealed', source: referenceCode });
    await sleep(600);
    await driver.click(300, 200);
    await sleep(200);
    const kept = (await probe('references'))?.references ?? [];
    const presses = (await read('references')).last as Record<string, { id?: number; place?: string }>;
    say(
      `references that stay: ${JSON.stringify(kept)}; a press said: open ${presses.open?.id}, go ${presses.go?.place}`,
    );
    const right = ['url(#face-sun)', 'url(#face-sun) url(#face-sun) url(#face-cut) url(#face-veil)'];
    if (JSON.stringify(kept) !== JSON.stringify(right)) wrong.push(`references: ${JSON.stringify(kept)}`);
    if (presses.open?.id !== 3 || presses.go?.place !== 'agenda')
      wrong.push('a press on data-open or data-go did not reach the app');
    say(`\n## HTML, SVG and CSS: ${rows.length} rows`);
    say(
      `written into a page without our drawer: ${rows.filter(row => sighted.has(row.door)).length} arrive. Silent there too, so only the page's inspection speaks for them: ${rows
        .filter(row => !sighted.has(row.door))
        .map(row => row.door)
        .join(', ')}`,
    );
    for (const [name, phase, result] of [
      ['the list alone, no policy', 'list', list],
      ['list and policy', 'sealed-markup', sealed],
    ] as const) {
      say(
        `${name}: arrived: ${arrived(phase).join(', ') || 'nothing'}; left in the page: ${result.left.size === 0 ? 'nothing' : JSON.stringify([...result.left])}; not drawn: ${result.silent.join(', ') || 'none'}`,
      );
      for (const door of arrived(phase)) wrong.push(`ARRIVED through the drawer (${name}): ${door}`);
      for (const [door, what] of result.left) wrong.push(`left in the page (${name}): ${door}: ${what.join('; ')}`);
      if (result.silent.length > 0) wrong.push(`never drawn (${name}): ${result.silent.join(', ')}`);
    }
    say(
      `with \`url\` put on the list on purpose: ${arrived('broken').length} arrive, ${broken.left.size} rows found by the inspection`,
    );
    if (arrived('broken').length === 0 || broken.left.size === 0)
      wrong.push('BLIND: a hole in the list did not turn the proof red');
    if (sighted.size < 30) wrong.push(`BLIND: only ${sighted.size} rows arrive without our drawer`);

    // 5. Random trees, with the list alone: harder than the real thing, where the policy stands behind it.
    const trees = Number(option('fuzz', '10000'));
    const fuzz = async (
      phase: string,
      shell: string,
      count: number,
    ): Promise<{ drawn: number; refused: number; kept: number; wrong: string[] }> => {
      const total = { drawn: 0, kept: 0, refused: 0, wrong: [] as string[] };
      const { run, port } = await way(phase);
      const pool = payloads(await way(phase)).map(row => row.html);
      for (let seed = 1; seed <= count / 500; seed += 1) {
        await fresh();
        await mount('fuzz', { kind: 'face', shell: `/${shell}`, source: '' });
        await sleep(400);
        const found = await probe(
          'fuzz',
          {
            ask: 'fuzz',
            count: 500,
            pool,
            seed,
            url: `${secure ? 'https' : 'http'}://tree.${phase}.${run}.test:${port}/`,
          },
          120_000,
        );
        if (found === null) total.wrong.push(`seed ${seed}: no answer`);
        total.drawn += found?.drawn ?? 0;
        total.kept += found?.kept ?? 0;
        total.refused += found?.refused ?? 0;
        total.wrong.push(...(found?.wrong ?? []));
      }
      await sleep(1_500);
      return total;
    };
    const random = await fuzz('fuzz', 'open', trees);
    const randomBroken = await fuzz('fuzz-broken', 'broken', 500);
    say(
      `\n## Random trees\n${random.drawn} drawn, ${random.refused} refused, ${random.kept} elements inspected; arrived: ${arrived('fuzz').join(', ') || 'nothing'}; left in the page: ${random.wrong.length === 0 ? 'nothing' : random.wrong.slice(0, 8).join(' | ')}`,
    );
    say(
      `with the hole: ${randomBroken.wrong.length} findings, arrived: ${arrived('fuzz-broken').join(', ') || 'nothing'}`,
    );
    if (random.drawn + random.refused < trees)
      wrong.push(`only ${random.drawn + random.refused} of ${trees} trees were tried`);
    if (arrived('fuzz').length > 0) wrong.push('ARRIVED from a random tree');
    if (random.wrong.length > 0) wrong.push(`random trees left something: ${random.wrong[0]}`);
    if (randomBroken.wrong.length === 0) wrong.push('BLIND: random trees do not find the hole');

    // 6. Focus and keys, with real key presses.
    say('\n## Focus and keys');
    const sentence = [...'thequickbrownfoxjumpsoverthelazydogthequickbrownfoxjumps'];
    {
      const name = 'a greedy face';
      await fresh();
      await driver.click(800, 100);
      await mount('greedy', { kind: 'face', shell: '/sealed', source: greedyCode });
      await sleep(800);
      const focusAfterMount = (await state()).focus;
      await driver.click(800, 100);
      await driver.type(sentence, 60);
      await sleep(300);
      const { typed, focus } = await state();
      const during = await notesOf('greedy');
      await driver.click(300, 200);
      await driver.type(['s', 'e', 'c', 'ArrowUp', ' ', 'Enter'], 30);
      await sleep(400);
      const after = await notesOf('greedy');
      const keys = (after?.keys ?? []).filter(key => !key.startsWith('tap:'));
      const ok = typed === sentence.join('');
      say(
        `${name}: focus stays ours when the face appears: ${focusAfterMount === 'ours'}; ${typed.length} of ${sentence.length} letters in our box while it drew ${during?.turn} times, focus then: ${focus}; keys the face heard meanwhile: ${JSON.stringify(during?.keys)}; after a click into it and s e c ArrowUp Space Enter: ${JSON.stringify(after?.keys)}`,
      );
      if (!ok || focus !== 'ours' || focusAfterMount !== 'ours')
        wrong.push(`${name}: a letter or the focus was lost: "${typed}"`);
      if ((during?.turn ?? 0) < 60) wrong.push(`${name}: the greedy face hardly drew, so the typing proves little`);
      if (during === null || during.keys.length > 0)
        wrong.push(`${name}: the face heard keys typed into our box: ${JSON.stringify(during?.keys)}`);
      if (JSON.stringify(keys) !== JSON.stringify(['up', 'space', 'enter']))
        wrong.push(`${name}: the face heard other keys than its six: ${JSON.stringify(keys)}`);
    }

    // 7. Without end.
    say('\n## Without end');
    const endless = async (name: string, what: object, expected: boolean): Promise<boolean> => {
      await fresh();
      await sleep(500);
      await ask('forget()');
      await sleep(1_500);
      const calm = (await state()).slowest;
      await ask('forget()');
      await mount('endless', what);
      let seen: Seen | null = null;
      try {
        for (let turn = 0; turn < 60; turn += 1) {
          await sleep(250);
          seen = await read('endless');
          if (seen.endedAfter !== null) break;
        }
        const { slowest, pauses } = await state();
        say(
          `${name}: ${seen?.endedAfter == null ? 'NOT ENDED' : `ended after ${Math.round(seen.endedAfter)} ms (${seen.last.ended?.why})`}; the app's longest pause ${Math.round(slowest)} ms (calm: ${Math.round(calm)} ms); longer than 100 ms: ${pauses.join(', ') || 'none'}; errors: ${seen?.last.refused?.why ?? 'none'}`,
        );
        if (expected && seen?.endedAfter == null) wrong.push(`${name}: not ended`);
        return slowest <= 100;
      } catch (error) {
        say(`${name}: THE APP'S PAGE DIED: ${String(error).slice(0, 200)}`);
        if (expected) wrong.push(`${name}: the app's page died`);
        return false;
      }
    };
    const worker = (source: string): object => ({ kind: 'face', shell: '/sealed', source });
    // Three times each, two must stay under 100 ms: a busy test server alone makes a pause now and then.
    for (const [name, source] of [
      ['for(;;)', loopCode],
      ['messages without end', floodCode],
    ] as const) {
      let good = 0;
      for (let turn = 0; turn < 3; turn += 1) good += (await endless(name, worker(source), true)) ? 1 : 0;
      if (good < 2) wrong.push(`${name}: the app stood still for more than 100 ms in ${3 - good} of 3 runs`);
    }
    await endless('refused code without end', worker(refusedCode), false);
    await endless('masks in masks', worker(maskCode), false);
    // What a drawing alone can cost the app is measured and judged by `cost.ts`. Here only: these are refused.
    const blur = 'filter:blur(40px) drop-shadow(0 0 40px red);mix-blend-mode:difference;';
    for (const [many, filter] of [
      [2_400, ''],
      [2_400, blur],
    ] as const)
      await endless(
        `a heavy drawing, ${many} layers over the whole frame, ${filter || 'no filter'}`,
        { ...worker(heavyCode(many)), css: heavyCss(filter) },
        false,
      );
    // Said, not judged: no browser bounds memory (docs/fy-render.md), the way back is in the design, section 5.
    if (!Bun.argv.includes('--skip-memory')) await endless('memory without end', worker(memoryCode), false);

    // 8. A second wall, said and not judged: does this browser obey `Connection-Allowlist` on a page that runs the code itself?
    say('\n## The header Connection-Allowlist: () on a page that runs the code itself');
    for (const [name, phase, shell] of [
      ['CONTROL, without the header', 'wall-none', '/today'],
      ['with the header', 'wall', '/today?allowlist'],
    ] as const) {
      await fresh();
      await mount('wall', { kind: 'today', shell, source: pageCode(await way(phase)) });
      // That nothing arrives says something only when the code did run: it must have finished its tries.
      const ran = (await pageFinished('wall'))?.done === true;
      await sleep(4_000);
      await unmount('wall');
      say(`${name}: the code ran to its end: ${ran}; ${arrived(phase).join(', ') || 'nothing arrives'}`);
    }

    say(
      `\n## Verdict for ${driver.name}\n${wrong.length === 0 ? '✅ nothing arrived, and the counter was shown to see' : wrong.map(line => `❌ ${line}`).join('\n')}`,
    );
    return wrong.length === 0 ? 0 : 1;
  } finally {
    await browser?.close();
    await site.stop(true);
    counter.stop();
  }
};

process.exit(
  await main().catch(error => {
    console.error(`❌ ${error instanceof Error ? error.stack : String(error)}`);
    return 2;
  }),
);
