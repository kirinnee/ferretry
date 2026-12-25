/** Throwaway (bela, hand E): a plan written with the agenda off, then the agenda switched on again; and a held setting. Prints OFF2 lines. */
import { afterAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

setDefaultTimeout(600_000);
let daemon: RealDaemon | undefined;
afterAll(async () => { await daemon?.dispose().catch(() => undefined); });
const say = (what: string, detail: string) => console.log(`OFF2 ${what} | ${detail.replace(/\s+/gu, ' ').slice(0, 700)}`);
const ctx = (text: string) => (text.match(/.{0,50}agenda.{0,50}/giu) ?? []).slice(0, 4).join(' ## ');
const FORMED: Record<string, string> = { '## Done when': '- G1: the badge is green', '## Built check': '- run: bun test (proves G1)', '## Fits with the open work': 'nothing fits: a badge of its own' };

describe('agenda off, then on again', () => {
  it('the plan, the words, the way back, a held setting', async () => {
    daemon = await bootRealDaemon([{ id: 'fx-lead', mode: 'auto' }], {}, { workOn: 'work: on\nplugins:\n  agenda: off\n', restartable: true });
    const d = daemon;
    const made = await d.fy('owner', ['task', 'new', 'Garden badge', '--kind', 'feature', '--ask', 'Make the garden badge green.', '--ask-source', 'the owner', '--assignee', 'fx-lead', '--json']);
    const id = ((made.json as { task: { id: string } } | undefined)?.task.id) ?? '';
    say('task new', `code=${String(made.code)} id=${id} ${made.err.slice(0, 200)}`);
    const tri = await d.fy('owner', ['task', 'triage', id, '--kind', 'make', '--size', 'small', '--risk', 'low', '--loop', 'no', '--loop-why', 'easy to see and to undo']);
    say('triage (words the ferret reads)', `code=${String(tri.code)} agenda words: ${ctx(tri.out + tri.err) || 'none'} | ${tri.out.slice(0, 300)}`);
    const st = await d.fy('owner', ['task', 'stage', id, 'spec', '--reason', 'to spec']);
    say('stage spec', `code=${String(st.code)} agenda words: ${ctx(st.out + st.err) || 'none'}`);
    const tpl = await d.fy('owner', ['task', 'spec', '--template', 'make']);
    const file = join(mkdtempSync(join(tmpdir(), 'fy-spec-')), 'spec.md');
    writeFileSync(file, tpl.out.split('\n').flatMap(l => (l.startsWith('## ') ? [l, FORMED[l] ?? 'Made-up words for the plan, long enough to scroll.', ''] : [l])).join('\n'));
    const wrote = await d.fy('fx-lead', ['task', 'spec', id, '--file', file]);
    say('plan written by the ferret', `code=${String(wrote.code)} agenda words: ${ctx(wrote.out + wrote.err) || 'none'} | out=${wrote.out.slice(0, 400)} | err=${wrote.err.slice(0, 300)}`);
    const shown = await d.fy('owner', ['task', 'show', id]);
    say('task show (what the owner reads)', `agenda words: ${ctx(shown.out) || 'none'} | ${shown.out.slice(0, 500)}`);
    for (const argv of [['plugin', 'on', 'loops'], ['config']]) {
      const r = await d.fy('fx-lead', argv);
      say('ferret runs fy ' + argv.join(' '), `code=${String(r.code)} out=${r.out.slice(0, 300)} err=${r.err.slice(0, 300)}`);
    }
    // the agenda is switched on again: the plugins file, then a restart by the CLI
    const on = await d.fy('owner', ['plugin', 'on', 'agenda']);
    say('fy plugin on agenda', `code=${String(on.code)} ${on.out.slice(0, 300)} ${on.err.slice(0, 300)}`);
    const yamlNow = await d.call('GET', '/v1/config/file?path=plugins.yaml');
    say('plugins.yaml after', yamlNow.text.slice(0, 380));
    const restart = await d.fy('owner', ['daemon', 'restart']);
    say('daemon restart', `code=${String(restart.code)} ${restart.out.slice(0, 200)} ${restart.err.slice(0, 200)}`);
    let plugins = '';
    for (let i = 0; i < 40; i += 1) {
      const r = await d.call('GET', '/v1/plugins').catch(() => ({ status: 0, text: '' }));
      if (r.status === 200) { plugins = r.text; if (/"id":"agenda","on":true|"agenda"[^}]*"on":true/u.test(r.text)) break; }
      await new Promise(done => setTimeout(done, 1500));
    }
    say('agenda state after the restart', /agenda[^}]*"on":true/u.test(plugins) ? 'on' : 'NOT on: ' + plugins.slice(0, 200));
    const list = await d.fy('fx-lead', ['agenda', 'ls']);
    const shownJson = await d.fy('owner', ['task', 'show', id, '--json']);
    const topicOf = JSON.stringify((shownJson.json as { task?: { work?: { topic?: unknown } } } | undefined)?.task?.work?.topic ?? null);
    say('the task topic', topicOf);
    const topicId = /"id":"([^"]+)"/u.exec(topicOf)?.[1] ?? '';
    const byTopic = topicId === '' ? { status: 0, text: '(no topic)' } : await d.call('GET', '/v1/agendas?topic=' + topicId);
    say('agendas on that topic', `${String(byTopic.status)} ${byTopic.text.slice(0, 700)}`);
    const planOnAgenda = /Approve the plan|Garden badge/u.test(byTopic.text);
    say('fy agenda ls', `code=${String(list.code)} ${list.out.slice(0, 600)} ${list.err.slice(0, 200)}`);
    const found = planOnAgenda || /Approve the plan|Garden badge/u.test(list.out + list.err);
    say('the same plan stands on the agenda', found ? 'ok' : 'BAD not found in the list');
    const topics = await d.call('GET', '/v1/asks').catch(() => ({ status: 0, text: '' }));
    say('GET /v1/asks', `${String(topics.status)} ${topics.text.slice(0, 300)}`);
    const agendaId = ((JSON.parse(byTopic.text) as { agendas: { id: string }[] }).agendas[0]?.id) ?? '';
    say('how many agendas for the plan', String((byTopic.text.match(/Approve the plan/gu) ?? []).length));
    const shownAgenda = await d.fy('owner', ['topic', 'agenda', 'show', agendaId, '--yaml']);
    say('agenda item as the owner reads it', shownAgenda.out.slice(0, 900) + shownAgenda.err.slice(0, 200));
    const helpAnswer = await d.fy('owner', ['topic', 'agenda', 'answer', '--help']);
    say('answer help', helpAnswer.out.slice(0, 500) + helpAnswer.err.slice(0, 200));
    const optionId = /id: (\S*approve\S*)/iu.exec(shownAgenda.out)?.[1] ?? /options:[\s\S]*?id: (\S+)/u.exec(shownAgenda.out)?.[1] ?? 'approve';
    say('option chosen', optionId);
    const etag = /etag: ['"]?([^'"\s]+)/u.exec(shownAgenda.out)?.[1] ?? '';
    say('etag read', etag);
    for (const argv of [['topic', 'agenda', 'answer', agendaId, '--etag', etag, '--choice', optionId]]) {
      const r = await d.fy('owner', argv);
      say('answer try: fy ' + argv.join(' '), `code=${String(r.code)} out=${r.out.slice(0, 300)} err=${r.err.slice(0, 300)}`);
      if (r.code === 0) break;
    }
    const stageAgenda = await d.fy('owner', ['task', 'show', id, '--json']);
    say('task stage after the answer on the agenda', JSON.stringify((stageAgenda.json as { task?: { work?: { stage?: string } } } | undefined)?.task?.work?.stage ?? null));
    const agendasAfter = await d.call('GET', '/v1/agendas?topic=' + topicId);
    say('agendas after the answer', agendasAfter.text.slice(0, 500));
    const appr = await d.fy('owner', ['task', 'approve', id]);
    say('approve after the way back', `code=${String(appr.code)} ${appr.out.slice(0, 200)} ${appr.err.slice(0, 200)}`);
    const after = await d.fy('owner', ['task', 'show', id, '--json']);
    say('stage after the yes', JSON.stringify((after.json as { task?: { work?: { stage?: string } } } | undefined)?.task?.work ?? {}));
    // a held setting (a ferret loosens what it may do): how many questions reach the owner
    const token = d.tokenOf('fx-lead');
    for (const text of ['command: ok\n', 'command: ok\n']) {
      const w = await d.call('PUT', '/v1/config/file', { path: 'warden.yaml', text }, { authorization: `Bearer ${token}` });
      say('ferret writes warden.yaml (held?)', `${String(w.status)} ${w.text.slice(0, 260)}`);
    }
    const pending = await d.call('GET', '/v1/config/file?path=warden.yaml');
    say('warden.yaml state', pending.text.slice(0, 300));
    for (const route of ['/v1/config/pending', '/v1/asks?state=open', '/v1/agendas?state=open']) {
      const r = await d.call('GET', route).catch(() => ({ status: 0, text: '' }));
      say('GET ' + route, `${String(r.status)} ${r.text.slice(0, 400)}`);
    }
    expect(true).toBe(true);
  });
});
