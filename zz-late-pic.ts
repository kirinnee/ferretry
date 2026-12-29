// Run in the run folder on a server: the real voice mode over a made-up machine, every note of the lock, one sheet.
const D = 'packages/plugins/voice/tests/integration/app/';
let s = await Bun.file(D + 'fixtures/voice-mode-panel-scene.tsx').text();
const r = (a: string, b: string) => { if (s.split(a).length !== 2) throw new Error(a.slice(0, 60)); s = s.replace(a, () => b); };
r("import { createRoot } from 'react-dom/client';", "import { createRoot } from 'react-dom/client';\nimport { registerSpeakerLock } from '../../../../app/features/speaker-lock/speaker-lock.tsx';");
r("const store = createVoiceModeStore();", "const store = createVoiceModeStore();\nregisterSpeakerLock(store);");
r("  const told = { turn: machineTurn, ...patch };", "  const lock = (window as unknown as { __lock?: string }).__lock;\n  const told = { turn: machineTurn, ...(lock === undefined ? {} : { speaker: { lock } }), ...patch } as Partial<StreamSnapshot>;");
r("    fake.deliver = text => {", "    (window as unknown as { __tell: (patch: Partial<StreamSnapshot>) => void }).__tell = patch => listeners.onFrame(snapshot(patch));\n    fake.deliver = text => {");
await Bun.write(D + 'fixtures/zz-late-scene.tsx', s);
let t = await Bun.file(D + 'voice-mode-inline.visual.test.ts').text();
t = t.slice(0, t.indexOf('interface Fake {')).replaceAll('fixtures/voice-mode-panel-scene.tsx', 'fixtures/zz-late-scene.tsx').replace("import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout }", "import { afterAll, beforeAll, it, setDefaultTimeout }").replace('setDefaultTimeout(60_000)', 'setDefaultTimeout(240_000)');
t += `
const DIR = process.env.FY_LATE_DIR + '/';
it('notes', async () => {
  const shots: string[] = [];
  for (const [width, mode] of [[390, 'light'], [390, 'dark'], [1280, 'light'], [1280, 'dark']] as const) {
    const context = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 700 }, hasTouch: width === 390, isMobile: width === 390, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    const tab = await context.newPage();
    tab.on('pageerror', error => console.log('PIC ERROR', String(error)));
    await tab.goto(server?.url.origin + '/?theme=watercolour-' + mode + '&talk=hearing' + (width === 390 ? '&phone=1' : ''));
    tab.on('console', m => console.log('PIC CONSOLE', m.type(), m.text().slice(0, 300)));
    await tab.locator('[data-fake-composer]').waitFor({ state: 'visible' });
    await tab.locator('[data-voice-mode-start]').click();
    try { await tab.waitForFunction(() => '__tell' in window, undefined, { timeout: 8000 }); } catch { console.log('PIC BODY', (await tab.locator('body').innerText()).replace(/\s+/gu, ' ').slice(0, 500)); await tab.screenshot({ path: DIR + 'stuck.png' }); throw new Error('the call did not begin'); }
    await tab.waitForTimeout(900);
    await tab.addStyleTag({ content: 'body{padding-top:150px}' });
    const tell = async (lock: string, patch: object) => {
      await tab.evaluate(([lock, patch]) => { (window as never as { __lock: string }).__lock = lock as string; (window as never as { __tell: (p: object) => void }).__tell(patch as object); }, [lock, patch] as const);
      await tab.waitForTimeout(250);
    };
    for (const [name, lock, patch] of [['coming', 'coming', { state: 'listening', turn: 1 }], ['learning', 'learning', { state: 'listening', turn: 2 }], ['joined', 'locked', { state: 'listening', turn: 3 }], ['spoke again', 'locked', { state: 'hearing', turn: 4 }], ['failed', 'failed', { state: 'listening', turn: 4 }], ['unavailable', 'unavailable', { state: 'listening', turn: 4 }]] as const) {
      await tell(lock, patch);
      const note = tab.locator('[data-speaker-note]');
      const text = (await note.count()) === 0 ? 'none' : await note.innerText();
      const seen = (await note.count()) === 0 ? '' : await note.evaluate(el => { const b = el.getBoundingClientRect(); const at = document.elementFromPoint(b.left + 30, b.top + b.height / 2); return JSON.stringify({ x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), onTop: el.contains(at), color: getComputedStyle(el).color, bg: getComputedStyle(el).backgroundColor }); });
      console.log('PIC', width, mode, name, '|', text, '|', seen, '| wider by', await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth));
      const file = DIR + name.replace(' ', '-') + '-' + width + '-' + mode + '.png';
      await tab.screenshot({ path: file, clip: { x: 0, y: 40, width, height: 260 } });
      shots.push('<figure style="margin:0"><figcaption>' + width + ' ' + mode + ' ' + name + '</figcaption><img style="width:' + (width === 390 ? 350 : 700) + 'px" src="data:image/png;base64,' + (await readFile(file)).toString('base64') + '"></figure>');
    }
    await context.close();
  }
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
  await page.setContent('<body style="font:14px sans-serif;background:#999;margin:16px"><div style="display:flex;flex-wrap:wrap;gap:16px;align-items:flex-start">' + shots.join('') + '</div></body>');
  await page.waitForFunction(() => [...document.images].every(i => i.complete && i.naturalWidth > 0));
  await page.screenshot({ path: DIR + 'notes.jpg', type: 'jpeg', quality: 72, fullPage: true });
});
`;
await Bun.write(D + 'zz-late.visual.test.ts', t);
