import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

/**
 * A MADE-UP BROWSER PROGRAM for the rows about what the WORKER does with one: its lines are those of `fyd-browser-worker --host under-a-yes`
 * (`browsers/tests/integration/worker/under-yes-chrome.test.ts` holds the real ones over a real Chrome). It keeps a sign-in in the folder it was
 * given, as a profile does, and starts a tree of processes in a group of its own, as Chrome is one. It ends nothing of that by itself: whatever
 * is gone afterwards, the worker ended.
 */
const state = process.env.FYW_STATE ?? '';
const say = (record: object): void => void process.stdout.write(`${JSON.stringify(record)}\n`);
const kept = join(state, 'signed-in');
const pages = new Map<string, string>();
let prefix: string | undefined;

say({ type: 'list', list: 'under-a-yes' });
for await (const line of createInterface({ input: process.stdin })) {
  if (prefix === undefined) {
    prefix = String(JSON.parse(line).prefix);
    // It ends after some minutes whatever happens, so a row that broke leaves nothing for long.
    const tree = spawn('/bin/sh', ['-c', 'sleep 240 & sleep 240 & sleep 240 & wait', `--user-data-dir=${state}`], {
      detached: true,
      stdio: 'ignore',
    });
    writeSync(Number(process.env.FYW_GROUPS_FD), `+${tree.pid}\n`);
    say({ type: 'ready' });
    continue;
  }
  const { id, method, params } = JSON.parse(line);
  if (method === 'newPage') {
    const answer = await fetch(params.url, {
      headers: existsSync(kept) ? { cookie: readFileSync(kept, 'utf8') } : {},
    });
    const cookie = answer.headers.get('set-cookie')?.split(';')[0];
    if (cookie !== undefined) writeFileSync(kept, cookie);
    const actedPageId = `${prefix}${pages.size + 1}`;
    pages.set(actedPageId, (await answer.text()).replace(/<[^>]*>/gu, ''));
    say({ id, ok: true, result: { actedPageId } });
  } else if (method === 'read') say({ id, ok: true, result: { text: pages.get(params.pageId) } });
  else say({ id, ok: false, error: `the stand-in does not know ${method}` });
}
