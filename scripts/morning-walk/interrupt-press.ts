/**
 * interrupt-press.ts — "Interrupt & send" and Options > "Interrupt turn" with the REAL Claude Code (a real program, a made-up model server).
 *   bun scripts/morning-walk/interrupt-press.ts --real-claude <claude path> [--out <dir>]
 * The made-up /v1/messages server answers a prompt holding BUSYSLEEP with one Bash tool call (sleep 120), so the turn is busy for two minutes;
 * a prompt holding NEWWORD gets the text ANSWER-AFTER-NEWWORD. Real clicks on the real page, 1280 and 390.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP as PRODUCTION_APP, type Machine, type Phone, flat, runWalk, sleep } from './rig.ts';

let APP = PRODUCTION_APP;
const argv = process.argv.slice(2);
const arg = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const out = arg('--out') ?? join(process.env.HOME ?? '/tmp', 'morning-walk-out', `interrupt-${Date.now()}`);
mkdirSync(out, { recursive: true });
const REAL = 'Claude Code is the REAL program (' + (arg('--real-claude') ?? '?') + '); the model server is made up';

// ── the made-up model server ──────────────────────────────────────────────────────────────────────────────────────────────
type Req = { at: number; stream: boolean; last: string; n: number; tool: boolean };
const reqs: Req[] = [];
const flatText = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(b => (b?.type === 'text' ? String(b.text) : '')).join('\n') : '');
const hasToolResult = (c: unknown): boolean => Array.isArray(c) && c.some(b => b?.type === 'tool_result');
const sse = (events: [string, unknown][]): Response => new Response(events.map(([n, d]) => `event: ${n}\ndata: ${JSON.stringify(d)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const server = Bun.serve({
  hostname: '127.0.0.1', port: 0, idleTimeout: 0,
  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET') return Response.json({ data: [], has_more: false });
    const text = await request.text();
    if (url.pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 10 });
    const body = (() => { try { return JSON.parse(text); } catch { return {}; } })() as { stream?: boolean; model?: string; messages?: { role?: string; content?: unknown }[]; tools?: unknown[] };
    const msgs = body.messages ?? [];
    const stream = body.stream === true;
    const message = { id: `msg_${Date.now()}`, type: 'message', role: 'assistant', model: body.model ?? 'fake', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 5 } };
    let lastPrompt = -1;
    msgs.forEach((m, i) => { if (m.role === 'user' && !hasToolResult(m.content) && flatText(m.content).trim() !== '') lastPrompt = i; });
    const prompt = lastPrompt >= 0 ? flatText(msgs[lastPrompt]?.content) : '';
    const toolAfter = msgs.slice(lastPrompt + 1).some(m => m.role === 'user' && hasToolResult(m.content));
    if (!stream) return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    if ((body.tools?.length ?? 0) > 0) reqs.push({ at: Date.now(), stream, last: prompt.replace(/\s+/g, ' ').slice(0, 140), n: msgs.length, tool: toolAfter });
    const busy = /BUSYSLEEP/.test(prompt) && !toolAfter;
    const ev: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...message, content: [], stop_reason: null } }]];
    if (busy) ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: `toolu_${Date.now()}`, name: 'Bash', input: {} } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ command: 'sleep 120', description: 'wait', timeout: 130000 }) } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    else ev.push(['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }], ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: /NEWWORD/.test(prompt) ? 'ANSWER-AFTER-NEWWORD' : 'PLAIN-REPLY' } }], ['content_block_stop', { type: 'content_block_stop', index: 0 }], ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } }]);
    ev.push(['message_stop', { type: 'message_stop' }]);
    return sse(ev);
  },
});

const dismiss = async (p: Phone): Promise<void> => { const n = p.page.getByRole('button', { name: 'Not now', exact: true }); if (await n.isVisible().catch(() => false)) await n.click({ timeout: 3000 }).catch(() => undefined); };
const body = async (p: Phone): Promise<string> => flat(await p.page.locator('body').innerText().catch(() => ''));
const sleepLines = (): string[] => Bun.spawnSync(['pgrep', '-af', 'sleep 120']).stdout.toString().split('\n').map(l => l.trim()).filter(l => /sleep 120/.test(l) && !/pgrep|interrupt-press|remote\.sh|bash -c bun/.test(l));
const sleeping = (): string => sleepLines().map(l => l.split(' ')[0]).join(',');

await runWalk({ out, machines: ['Interrupt'] }, async rig => {
  const login = `harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: \${secret:WALK_STANDIN_TOKEN}\n  ANTHROPIC_BASE_URL: http://127.0.0.1:${server.port}\n`;
  const m: Machine = await rig.startMachine('Interrupt', { extraFiles: { 'logins/walk.yaml': login } });
  APP = rig.app;
  rig.log(`interrupt walk: build ${rig.build}; sha ${rig.sha}; ${REAL}; made-up server :${server.port}`);
  const phone = await rig.openApp(m, 'phone');
  const desk = await rig.openApp(m, 'desktop');
  const state = async (id: string): Promise<string> => (await rig.ferrets(m)).find(x => x.id === id)?.state ?? '?';
  const newFerret = async (name: string): Promise<string> => {
    const r = await rig.fy(m, ['new', '--runtime', 'claude-default', '--cwd', m.project, '--name', name, 'BUSYSLEEP please wait']);
    return /\b([a-z0-9]{8}-[0-9a-f]{8})\b/u.exec(r.out + r.err)?.[1] ?? '';
  };
  const waitBusy = async (id: string): Promise<boolean> => { for (let i = 0; i < 90; i++) { if (reqs.some(r => /BUSYSLEEP/.test(r.last)) && sleeping() !== '' && (await state(id)) === 'working') return true; await sleep(1000); } return false; };
  const open = async (p: Phone, id: string): Promise<void> => { await p.page.goto(`${APP}/d/${m.daemonId}/ferrets/${id}/chat`, { waitUntil: 'domcontentloaded' }); await sleep(4000); await dismiss(p); };

  for (const p of [desk, phone]) {
    await rig.step(`I1-${p.tag}`, `INTERRUPT & SEND while busy (${p.tag}), real Claude Code`, async api => {
      api.seen(REAL);
      const before = reqs.length;
      const id = await newFerret(p === desk ? 'Dina' : 'Pia');
      api.seen(`ferret ${id}`);
      const busy = await waitBusy(id);
      api.check(busy, `the ferret is busy (state working, a 'sleep 120' tool process ${sleeping() || 'none'}); requests so far ${reqs.length - before}`);
      await open(p, id);
      api.picture(await rig.shot(p, `I1-busy-${p.tag}`));
      const btn = p.page.getByRole('button', { name: 'Interrupt & send' }).first();
      api.check(await btn.isVisible().catch(() => false), `[${p.tag}] the button 'Interrupt & send' is on the page while busy`);
      const box = p.page.locator('textarea, [contenteditable="true"], [role="textbox"], input[type="text"]').first();
      api.seen(`[${p.tag}] composer candidates: ${JSON.stringify(await p.page.evaluate(() => Array.from(document.querySelectorAll('textarea,[contenteditable],[role=textbox],input')).map(e => `${e.tagName}|${e.getAttribute('role') ?? ''}|${e.getAttribute('aria-label') ?? ''}|${(e as HTMLInputElement).placeholder ?? ''}`).slice(0, 12)))}; pgrep lines: ${JSON.stringify(Bun.spawnSync(['pgrep', '-af', 'sleep']).stdout.toString().split('\n').slice(0, 6))}`);
      await box.click({ timeout: 5000 }).catch(() => undefined);
      await box.fill(`NEWWORD-${p.tag} please answer now`);
      await sleep(600);
      const t0 = Date.now();
      await btn.click({ timeout: 5000 }).catch(() => undefined);
      let idleAt = -1; let answered = -1;
      for (let i = 0; i < 90 && (idleAt < 0 || answered < 0); i++) {
        await sleep(500);
        if (idleAt < 0 && sleeping() === '') idleAt = Date.now() - t0;
        if (answered < 0 && (await body(p)).includes('ANSWER-AFTER-NEWWORD')) answered = Date.now() - t0;
      }
      await sleep(8000);
      const got = reqs.filter(r => r.at >= t0 && r.last.includes(`NEWWORD-${p.tag}`) && !r.tool);
      api.check(idleAt >= 0 && idleAt < 10000, `[${p.tag}] the busy tool process (sleep 120) ended ${idleAt} ms after the press (within seconds if < 10000)`);
      api.check(got.length === 1, `[${p.tag}] the new message reached the model server ${got.length} time(s) (want 1); all requests since: ${JSON.stringify(reqs.filter(r => r.at >= t0).map(r => r.last.slice(0, 40)))}`);
      api.check(answered >= 0, `[${p.tag}] the answer ANSWER-AFTER-NEWWORD showed on the page ${answered} ms after the press (after the message)`);
      const tr = await rig.fy(m, ['transcript', id, '--limit', '40']);
      const flatTr = flat(tr.out);
      const iNew = flatTr.indexOf(`NEWWORD-${p.tag}`); const iAns = flatTr.indexOf('ANSWER-AFTER-NEWWORD');
      api.check(iNew >= 0 && iAns > iNew, `[${p.tag}] transcript order: message at ${iNew}, answer at ${iAns}; message count ${flatTr.split(`NEWWORD-${p.tag}`).length - 1}`);
      api.seen(`[${p.tag}] state now ${await state(id)}`);
      await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
      api.seen(`[${p.tag}] after reload the page still shows the answer: ${(await body(p)).includes('ANSWER-AFTER-NEWWORD')}; message shown ${(await body(p)).split(`NEWWORD-${p.tag}`).length - 1} time(s)`);
      api.picture(await rig.shot(p, `I1-after-${p.tag}`));
    });
  }

  for (const p of [desk, phone]) {
    await rig.step(`I2-${p.tag}`, `OPTIONS > INTERRUPT TURN while busy (${p.tag}), real Claude Code`, async api => {
      api.seen(REAL);
      const id = await newFerret(p === desk ? 'Dora' : 'Pip');
      api.seen(`ferret ${id}`);
      const busy = await waitBusy(id);
      api.check(busy, `the ferret is busy (state working, 'sleep 120' process ${sleeping() || 'none'})`);
      await open(p, id);
      const reqsBefore = reqs.length;
      const opt = p.page.getByRole('button', { name: /^Options/ }).first();
      api.check(await opt.isVisible().catch(() => false), `[${p.tag}] the button 'Options' is on the chat page`);
      await opt.click({ timeout: 5000 }).catch(() => undefined); await sleep(900);
      api.picture(await rig.shot(p, `I2-menu-${p.tag}`));
      const item = p.page.getByRole('menuitem', { name: /Interrupt turn/ }).or(p.page.getByRole('button', { name: /Interrupt turn/ })).first();
      const there = await item.isVisible().catch(() => false);
      api.check(there, `[${p.tag}] 'Interrupt turn' is in the Options menu`);
      const t0 = Date.now();
      if (there) await item.click({ timeout: 5000 }).catch(() => undefined);
      let idleAt = -1; let calm = -1;
      for (let i = 0; i < 60 && (idleAt < 0 || calm < 0); i++) {
        await sleep(500);
        if (idleAt < 0 && sleeping() === '') idleAt = Date.now() - t0;
        if (calm < 0 && (await state(id)) !== 'working') calm = Date.now() - t0;
      }
      await sleep(6000);
      api.check(idleAt >= 0 && idleAt < 10000, `[${p.tag}] the 'sleep 120' process ended ${idleAt} ms after the press`);
      api.check(calm >= 0 && calm < 10000, `[${p.tag}] the ferret left 'working' ${calm} ms after the press; state now ${await state(id)}`);
      api.seen(`[${p.tag}] requests to the model after the press: ${JSON.stringify(reqs.slice(reqsBefore).map(r => r.last.slice(0, 40)))} (an interrupt sends no message of its own)`);
      api.picture(await rig.shot(p, `I2-after-${p.tag}`));
      await p.page.reload({ waitUntil: 'domcontentloaded' }); await sleep(4000);
      api.seen(`[${p.tag}] after reload 'Interrupt & send' button still shown: ${await p.page.getByRole('button', { name: 'Interrupt & send' }).first().isVisible().catch(() => false)} (want false)`);
    });
  }
  writeFileSync(join(out, 'requests.json'), JSON.stringify(reqs, null, 1));
});
server.stop(true);
