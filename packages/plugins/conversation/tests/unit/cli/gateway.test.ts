import { describe, expect, it } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { CommandError } from '../../../cli/lib/errors.ts';
import { sentFrom } from '@ferretry/core-ferrets/contract';
import { ClientConversationGateway, NO_FILE_ACCESS } from '../../../cli/lib/gateway.ts';

type Init = NonNullable<Parameters<PluginClient['call']>[1]>;

/** A client that answers each route key from `answers`, and records what it was asked. */
const build = (answers: Record<string, unknown | Error>) => {
  const calls: Array<{ route: string; init: Init | undefined }> = [];
  const client = {
    call: (async (route: string, init?: Init) => {
      calls.push({ route, init });
      const answer = answers[route];
      if (answer instanceof Error) throw answer;
      return answer;
    }) as unknown as PluginClient['call'],
  };
  return { client, gateway: new ClientConversationGateway(client, () => 'minted-1'), calls };
};

const record = {
  v: 1,
  sendId: 's1',
  acceptedAt: '2026-11-07T12:00:00.000Z',
  acceptedTurn: 3,
  path: 'direct',
  message: 'hello',
  attachmentIds: [],
  fate: 'delivered',
};

describe('ClientConversationGateway', () => {
  it('sends through the send route and parses the result', async () => {
    const { gateway, calls } = build({
      'POST /v1/ferrets/:ferretId/send': { ferret: 'f1', disposition: 'queued', sendId: 's1' },
    });
    const result = await gateway.send('f1', { message: 'hello' } as never);
    expect([result.ferret, result.disposition, result.sendId]).toEqual(['f1', 'queued', 's1']);
    // The daemon refuses a send without `x-fy-request-id`: the call carries the id, and the body names the same one.
    expect(calls[0]?.init).toEqual({
      params: { ferretId: 'f1' },
      body: { message: 'hello', sendId: 'minted-1' },
      headers: { 'x-fy-request-id': 'minted-1' },
    });
  });

  it('says where the send was made: its terminal, and that it has none; a ferret’s own send says neither', async () => {
    const { client, calls } = build({
      'POST /v1/ferrets/:ferretId/send': { ferret: 'f1', disposition: 'queued', sendId: 's1' },
    });
    const asked = async (env: Record<string, string>) => {
      await new ClientConversationGateway(client, () => 'minted-1', undefined, sentFrom(env)).send('f1', {
        message: 'hello',
      } as never);
      return calls.at(-1)?.init?.query;
    };
    expect(await asked({ PWD: '/work' })).toBeUndefined();
    expect(await asked({ FY_TERMINAL: 'd1/nova-1/t1' })).toEqual({ terminal: 'd1/nova-1/t1' });
    expect(await asked({ FY_TERMINAL: 'd1/nova-1/t1', FY_UNATTENDED: '1' })).toEqual({
      terminal: 'd1/nova-1/t1',
      unattended: '1',
    });
    expect(await asked({ FY_SESSION_ID: 'nova-1', FY_TERMINAL: 'd1/nova-1/t1', FY_UNATTENDED: '1' })).toBeUndefined();
  });

  it('keeps a sendId the caller already chose: the header and the body carry that one, so a retry reuses it', async () => {
    const { gateway, calls } = build({
      'POST /v1/ferrets/:ferretId/send': { ferret: 'f1', disposition: 'queued', sendId: 'chosen-7' },
    });
    await gateway.send('f1', { message: 'hello', sendId: 'chosen-7' } as never);
    expect(calls[0]?.init).toEqual({
      params: { ferretId: 'f1' },
      body: { message: 'hello', sendId: 'chosen-7' },
      headers: { 'x-fy-request-id': 'chosen-7' },
    });
  });

  it('reads a send’s ledger row, and answers a 404 (a send the daemon does not know) as none rather than a failure', async () => {
    const missing = Object.assign(new Error('not found'), { status: 404 });
    const { gateway, calls } = build({ 'GET /v1/ferrets/:ferretId/sends/:sendId': record });
    expect((await gateway.sendStatus('f1', 's1'))?.sendId).toBe('s1');
    expect(calls[0]?.init).toEqual({ params: { ferretId: 'f1', sendId: 's1' } });

    const waiting = build({ 'GET /v1/ferrets/:ferretId/sends/:sendId': missing });
    expect(await waiting.gateway.sendStatus('f1', 's1')).toBeUndefined();

    const broken = build({
      'GET /v1/ferrets/:ferretId/sends/:sendId': Object.assign(new Error('boom'), { status: 500 }),
    });
    await expect(broken.gateway.sendStatus('f1', 's1')).rejects.toThrow('boom');
  });

  it('uploads a staged file through the attachments route and answers its id', async () => {
    const view = {
      id: 'a1',
      filename: 'shot.png',
      mime: 'image/png',
      size: 4,
      sha256: 'a'.repeat(64),
      createdAt: '2026-11-07T12:00:00.000Z',
    };
    const staged = { filename: 'shot.png', mime: 'image/png', base64: 'iVBORw==' };
    const calls: Array<{ route: string; init: Init | undefined }> = [];
    const client = {
      call: (async (route: string, init?: Init) => {
        calls.push({ route, init });
        return view;
      }) as unknown as PluginClient['call'],
    };
    const gateway = new ClientConversationGateway(client, () => 'minted-1', {
      readAttachment: async path => {
        expect(path).toBe('/tmp/shot.png');
        return staged;
      },
    });

    expect((await gateway.upload('f1', '/tmp/shot.png')).id).toBe('a1');
    expect(calls).toEqual([
      { route: 'POST /v1/ferrets/:ferretId/attachments', init: { params: { ferretId: 'f1' }, body: staged } },
    ]);
  });

  it('cannot upload when the host gave it no file source', async () => {
    const { gateway } = build({});
    await expect(gateway.upload('f1', 'a.png')).rejects.toBeInstanceOf(CommandError);
    await expect(gateway.upload('f1', 'a.png')).rejects.toThrow(NO_FILE_ACCESS);
  });

  it('parks a ferret on a reply through Ferrets’ signal route', async () => {
    const { gateway, calls } = build({ 'POST /v1/ferrets/:ferretId/signal': {} });
    await gateway.parkUntilReply('f1', { peer: 'f2', condition: 'their answer' });
    expect(calls[0]).toEqual({
      route: 'POST /v1/ferrets/:ferretId/signal',
      init: { params: { ferretId: 'f1' }, body: { kind: 'waiting', peer: 'f2', condition: 'their answer' } },
    });
  });

  it('reads the question a ferret asked, or none', async () => {
    const question = {
      format: 1,
      toolUseId: 't1',
      text: 'Which one?',
      options: [{ label: 'A' }],
      multiple: false,
      askedAt: '2026-11-07T12:00:00.000Z',
    };
    const asked = build({ 'GET /v1/ferrets/:ferretId/question': { question } });
    expect((await asked.gateway.question('f1'))?.text).toBe('Which one?');
    const none = build({ 'GET /v1/ferrets/:ferretId/question': { question: null } });
    expect(await none.gateway.question('f1')).toBeUndefined();
  });

  it('answers and interrupts through their routes', async () => {
    const { gateway, calls } = build({
      'POST /v1/ferrets/:ferretId/answer': {},
      'POST /v1/ferrets/:ferretId/interrupt': {},
    });
    await gateway.answer('f1', { answers: [] } as never);
    await gateway.interrupt('f1');
    // An answer is refused without `x-fy-request-id` too (`missing_request_id`): the same header rides the call.
    expect(calls.map(call => call.init)).toEqual([
      { params: { ferretId: 'f1' }, body: { answers: [] }, headers: { 'x-fy-request-id': 'minted-1' } },
      { params: { ferretId: 'f1' }, body: {} },
    ]);
  });

  it('reads and writes the compaction threshold, parsing both answers', async () => {
    const { gateway, calls } = build({
      'GET /v1/ferrets/:ferretId/compact-at': { effective: 'auto', restartRequired: false, note: 'default' },
      'PATCH /v1/ferrets/:ferretId/compact-at': { effective: 200_000, restartRequired: true, note: 'on restart' },
    });
    expect((await gateway.read('f1')).effective).toBe('auto');
    const written = await gateway.write('f1', { compactAt: 200_000 } as never);
    expect(written).toEqual({ effective: 200_000, restartRequired: true, note: 'on restart' });
    expect(calls[1]?.init).toEqual({ params: { ferretId: 'f1' }, body: { compactAt: 200_000 } });
  });
});
