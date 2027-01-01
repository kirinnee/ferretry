/**
 * THE ONE TABLE, READ TWICE: `requestMark` over a row and `REQUEST_ROW_SQL` in the WHERE say the same of every row, over the real store and
 * over the stub that stands in for it. `requests: 'only'` and `'none'` share every row between them: none is lost, none is in both.
 */
import { afterAll, expect, test } from 'bun:test';
import { StubAsksV2Store } from '../../../../contract/testing/v2.ts';
import {
  AskRowSchema,
  type AsksApiV2,
  oneOffKey,
  oneOffTopicKey,
  type RaiseInput,
} from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});

/** name → who raises it, under which key, as what, and what it is. */
const ROWS: Readonly<
  Record<string, readonly [raiser: string, key: string | undefined, kind: RaiseInput['kind'], is: string | undefined]>
> = {
  code: ['vault', 'vault.input:0123456789abcdef0123456789abcdef', 'input', 'own'],
  codeTwin: ['vault', oneOffKey('vault.input:0123456789abcdef0123456789abcdef'), 'task', undefined],
  codeTopic: ['vault', oneOffTopicKey('vault.input:0123456789abcdef0123456789abcdef'), 'task', undefined],
  phone: ['accounts', 'accounts.phone-approval:pa_1', 'notice', 'own'],
  ended: ['logins', 'logins.login-ended:work', 'notice', 'own'],
  limit: ['logins', 'logins.limit:work', 'notice', undefined],
  signedOut: ['git-accounts', 'git-accounts.signed-out:g1:17', 'notice', 'own'],
  mcp: ['mcp', 'mcp.sign-in:linear', 'task', 'own'],
  workerAsk: ['worker-access', 'worker-access.ask:0a1b', 'task', 'own'],
  workerCopied: ['board', 'worker-access.ask:0a1c', 'task', undefined],
  command: ['conversation', 'conversation.prompt:p:permission:aa:bb', 'task', 'own'],
  question: ['conversation', 'conversation.prompt:p:prompt:aa:bb', 'task', undefined],
  dialog: ['warden', 'f.mx-1.warden-dialog:abc', 'notice', 'own'],
  move: ['warden', 'warden-move.f1.a.b.verdict.e', 'permission', 'own'],
  budget: ['usage', 'budget:work:week', 'notice', undefined],
  copied: ['board', 'accounts.phone-approval:pa_2', 'task', undefined],
  keyless: ['board', undefined, 'task', undefined],
  approval: ['tools', undefined, 'permission', 'own'],
  // Every yes is a Request: a merge, a push, a GitHub command and a tool a ferret asks for are rows of the Requests, by raiser AND key,
  // and one raised before this rule (the same key) is one too, still open and still answerable.
  mergeAsk: ['git-accounts', 'merge-press:ab12:1', 'task', 'own'],
  ghAsk: ['git-accounts', 'gh-ask:final:ab12:1', 'task', 'own'],
  toolAsk: ['tools', 'tool-ask:ab12', 'task', 'own'],
  toolNeed: ['tools', 'tools.need:p:jq:1', 'task', 'own'],
  toolUpdate: ['tools', 'tools.update:p:jq:abc:1', 'task', 'own'],
  // Another plugin's copy of such a key, and a ferret's, is none.
  mergeCopied: ['board', 'merge-press:ab12:2', 'task', undefined],
};

async function raiseAll(view: (caller: string) => Pick<AsksApiV2, 'raise'>): Promise<void> {
  for (const [name, [raiser, key, kind]] of Object.entries(ROWS))
    await view(raiser).raise({ kind, title: name, why: 'Look at it.', raisedBy: 'daemon' } as RaiseInput, {
      requestId: `r-${name}`,
      ...(key === undefined ? {} : { raiseKey: key }),
    });
  await view('f1').raise(
    { kind: 'permission', title: 'ferret', why: 'May I?', raisedBy: 'agent', from: 'f1' } as RaiseInput,
    { requestId: 'r-ferret' },
  );
}

async function expectBothSame(asks: Pick<AsksApiV2, 'find'>): Promise<void> {
  const all = await asks.find({ limit: 200 });
  const named = Object.fromEntries(all.rows.map(row => [row.title, row.request]));
  expect(named).toEqual({
    ...Object.fromEntries(Object.entries(ROWS).map(([n, row]) => [n, row[3]])),
    ferret: undefined,
  });
  for (const row of all.rows) expect(AskRowSchema.safeParse(row).success).toBe(true);

  const titles = async (requests: 'only' | 'none') =>
    (await asks.find({ limit: 200, requests })).rows.map(row => row.title).sort();
  const marked = all.rows.filter(row => row.request !== undefined).map(row => row.title);
  const others = all.rows.filter(row => row.request === undefined).map(row => row.title);
  expect(await titles('only')).toEqual(marked.sort());
  expect(await titles('none')).toEqual(others.sort());
}

test('the real store: the mark on a row and the filter agree on every row', async () => {
  const rig = await asksRig({});
  rigs.push(rig);
  const service = rig.service();
  await raiseAll(caller => service.view(caller));
  await expectBothSame(service.view('agenda'));
  // Read whole, a Request carries its mark too.
  const code = (await service.view('agenda').find({ requests: 'only', limit: 200 })).rows.find(r => r.title === 'code');
  expect(await service.view('agenda').show(code?.id as never)).toMatchObject({ request: 'own' });
});

test('the stub: the same', async () => {
  const store = new StubAsksV2Store();
  await raiseAll(caller => store.view(caller));
  await expectBothSame(store.view('agenda'));
});
