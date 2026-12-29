/** The longer yes: writing in one other project for as long as the agent runs. The daemon alone knows of it; the agent is told "allow once". */
import { describe, expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import type { AskMode, AutoSays, ChatYes, PermissionParams } from '../../contract/index.ts';
import { AcpRunSchema, MAX_CHAT_YESES, SavedRequestSchema, type SavedYes } from '../../contract/run.ts';
import { AskDesk, type AskDeskPorts } from '../../daemon/lib/ask-desk.ts';
import { choiceOf, holdRequest } from '../../daemon/lib/permission.ts';

const garden: ChatYes = { folder: '/home/sam/work/garden', mark: '1 2 3' };
const label = 'Allow in garden for this chat\nWriting in /home/sam/work/garden only';
const WHY = 'It writes outside.';
const params = (tool: string, command = 'ls'): PermissionParams =>
  ({
    sessionId: 's',
    toolCall: { toolCallId: tool, title: 'bash', kind: 'execute', rawInput: { command } },
    options: [
      { optionId: 'yes', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  }) as PermissionParams;
const card = (offered?: ChatYes, mask = (text: string) => text, command = 'ls') =>
  holdRequest(7, 'req', params('t', command), 'ferretry-strict', mask, 'key', WHY, offered);
const optionsOf = (held: ReturnType<typeof card>) =>
  (held.view as { options: { label: string; kind: string }[] }).options;

describe('the card', () => {
  test('puts it beside the one-time yes, with the whole folder on it, and keeps the one-time yes first', () => {
    const held = card(garden);
    expect(optionsOf(held).map(({ label: shown, kind }) => [shown, kind])).toEqual([
      ['Allow once', 'allow'],
      [label, 'allow-always'],
      ['Reject', 'deny'],
    ]);
    expect(held.chat).toEqual(garden);
    expect((held.view as { selected: number }).selected).toBe(1);
    expect(SavedRequestSchema.safeParse(held).success).toBe(true);
  });

  test('has none without a project, for a folder that cannot be shown as it is, and where only a no is possible', () => {
    const long = { folder: `/home/${'a'.repeat(300)}`, mark: 'm' };
    for (const held of [
      card(),
      card(long),
      card({ folder: '/home/sam/gar\u202Eden', mark: 'm' }),
      card({ folder: '/home/sam/gar\nden', mark: 'm' }),
      card(garden, text => text.replaceAll('sam', '***')),
      card(garden, undefined, 'x'.repeat(20_000)),
    ]) {
      expect(held.chat).toBeUndefined();
      expect(optionsOf(held).some(({ kind }) => kind === 'allow-always')).toBe(false);
    }
  });

  test('takes it from a paired device alone; the one-time yes and a no from anybody as before', () => {
    const held = card(garden);
    expect(choiceOf(held, { kind: 'choice', number: 2 })).toBe('invalid_choice');
    expect(choiceOf(held, { kind: 'choice', number: 2, fromDevice: true })).toMatchObject({
      chat: true,
      optionId: 'yes',
    });
    expect(choiceOf(held, { kind: 'choice', number: 1 })).toMatchObject({ optionId: 'yes' });
    expect(choiceOf(held, { kind: 'deny' })).toMatchObject({ optionId: 'no' });
  });
});

const rig = (yeses: readonly SavedYes[] = []) => {
  const said: string[] = [];
  const saved: (readonly SavedYes[])[] = [];
  const audits: string[] = [];
  const events: unknown[] = [];
  const state: { permissions: AskMode; says: () => AutoSays | Promise<AutoSays>; written: boolean; ids: number } = {
    permissions: 'auto',
    says: () => ({ asks: WHY, chat: garden }),
    written: true,
    ids: 0,
  };
  const log: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => log };
  const ports: AskDeskPorts = {
    step: async event => {
      events.push(event);
      saved.push(desk.yeses);
    },
    respond: (id, result) => {
      if (state.written)
        said.push(`${id} ${(result as { outcome: { optionId?: string } }).outcome.optionId ?? 'cancelled'}`);
      return state.written;
    },
    respondError: () => true,
    hold: async (id, asked, because, offered) =>
      holdRequest(id, `card-${id}`, asked, 'ferretry-strict', text => text, `key-${id}`, because, offered),
    auto: () => state.says(),
    now: () => ({
      at: '2026-12-26T00:00:00.000Z',
      starting: false,
      exited: false,
      sessionId: 's',
      permissions: state.permissions,
      extensionsInFlight: 0,
    }),
    audit: () => undefined,
    auditYes: (what, id) => void audits.push(`${what} ${id}`),
    newId: () => `yes-${++state.ids}`,
    log,
  };
  const desk: AskDesk = new AskDesk(ports, [], yeses);
  const ask = (id: number) => desk.request(id, 'session/request_permission', params(`t${id}`));
  return { desk, ask, said, saved, audits, events, state };
};
const press = { kind: 'choice', number: 2, fromDevice: true } as const;

describe('the desk', () => {
  test('tells the agent "allow once", keeps the yes with the run, and lets the next command there go', async () => {
    const r = rig();
    await r.ask(1);
    expect(r.said).toEqual([]);
    expect(await r.desk.answer('card-1', press)).toBe('answered');
    expect(r.said).toEqual(['1 yes']);
    expect(r.saved.at(-1)).toEqual([{ ...garden, id: 'yes-1' }]);
    expect(r.events.at(-1)).toMatchObject({ t: 'chose', label: 'Allow in garden for this chat', auto: false });
    expect(r.audits).toEqual(['given yes-1']);
    await r.ask(2);
    expect(r.said).toEqual(['1 yes', '2 yes']);
    expect(r.desk.head).toBeUndefined();
  });

  test('a one-time yes and a no keep nothing', async () => {
    const r = rig();
    await r.ask(1);
    await r.desk.answer('card-1', { kind: 'choice', number: 1, fromDevice: true });
    await r.ask(2);
    await r.desk.answer('card-2', { kind: 'deny' });
    expect(r.desk.yeses).toEqual([]);
    expect(r.said).toEqual(['1 yes', '2 no']);
  });

  test('a yes that was not written to the agent is none', async () => {
    const r = rig();
    await r.ask(1);
    r.state.written = false;
    expect(await r.desk.answer('card-1', press)).toBe('gone');
    expect(r.desk.yeses).toEqual([]);
  });

  test('answers what waits for the same project, on every device, and leaves the others', async () => {
    const r = rig();
    await r.ask(1);
    r.state.says = () => ({ asks: 'It pushes.' });
    await r.ask(2);
    r.state.says = () => ({ asks: WHY, chat: { ...garden, mark: 'another stands there now' } });
    await r.ask(3);
    r.state.says = () => ({ asks: WHY, chat: garden });
    await r.ask(4);
    await r.desk.answer('card-1', press);
    expect(r.said).toEqual(['1 yes', '4 yes']);
    expect(r.desk.all().map(({ request }) => request.requestId)).toEqual(['card-2', 'card-3']);
  });

  test('covers no other folder, no other project under the same name, and nothing that asks for more', async () => {
    const r = rig([{ ...garden, id: 'a' }]);
    for (const says of [
      { asks: WHY, chat: { ...garden, mark: 'x' } },
      { asks: WHY, chat: { ...garden, folder: '/home/sam/work/garden/inner' } },
      { asks: WHY },
    ]) {
      r.state.says = () => says;
      await r.ask(r.desk.all().length + 1);
    }
    expect(r.said).toEqual([]);
    expect(r.desk.all()).toHaveLength(3);
  });

  test('taken back: what waits still waits, the next one asks, also one that was just being looked at', async () => {
    const r = rig([{ ...garden, id: 'a' }]);
    let look = (_: AutoSays): void => undefined;
    r.state.says = () => new Promise(resolve => (look = resolve));
    const asked = r.ask(1);
    expect(await r.desk.takeBack('a')).toBe(true);
    look({ asks: WHY, chat: garden });
    await asked;
    expect(r.said).toEqual([]);
    expect(r.desk.head?.requestId).toBe('card-1');
    expect(r.saved.at(-1)).toEqual([]);
    expect(await r.desk.takeBack('a')).toBe(false);
    expect(r.audits).toEqual(['taken-back a']);
  });

  test('ends with Auto, and does not come back with it', async () => {
    const r = rig([{ ...garden, id: 'a' }]);
    r.state.permissions = 'ask';
    await r.ask(1);
    r.state.permissions = 'auto';
    await r.ask(2);
    expect(r.said).toEqual([]);
    expect(r.desk.yeses).toEqual([]);
    expect(r.audits).toEqual(['taken-back a']);
  });

  test('a Stop leaves it, and beyond the most there may be only the one-time yes is offered', async () => {
    const r = rig(Array.from({ length: MAX_CHAT_YESES }, (_, at) => ({ folder: `/w/${at}`, mark: 'm', id: `${at}` })));
    await r.ask(1);
    expect(r.desk.head?.chat).toBeUndefined();
    r.desk.cancelAll();
    await r.desk.settled();
    expect(r.desk.yeses).toHaveLength(MAX_CHAT_YESES);
  });
});

test('a run file without a longer yes and one with it are both read; an odd one is not', () => {
  const run = {
    v: 1,
    generation: 'g',
    pid: 1,
    start: 1,
    handle: 'h',
    startedAt: '2026-12-26T00:00:00.000Z',
    harness: 'ferretry-strict',
    sessionId: 's',
    transcript: 't',
    life: 1,
    place: 0,
    asks: [],
    queue: [],
  };
  expect(AcpRunSchema.parse(run)).not.toHaveProperty('yeses');
  expect(AcpRunSchema.parse({ ...run, yeses: [{ ...garden, id: 'a' }] }).yeses).toEqual([{ ...garden, id: 'a' }]);
  expect(AcpRunSchema.safeParse({ ...run, yeses: [{ ...garden }] }).success).toBe(false);
});
