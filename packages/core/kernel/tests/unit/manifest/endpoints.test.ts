import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { BodyTooLargeError } from '../../../contract/body.ts';
import { endpoint, endpoints } from '../../../contract/endpoint.ts';
import { ApiError, type ApiRequest, jsonResponse } from '../../../contract/http.ts';
import type { CallContext } from '../../../contract/route.ts';
import { endpointsClient, rawAnswer, serveEndpoints } from '../../../manifest/endpoints.ts';

const Note = z.object({ id: z.string(), text: z.string() });
const NotesApi = endpoints({
  list: endpoint('GET /v1/notes', { response: Note.array() }),
  write: endpoint('PUT /v1/ferrets/:ferretId/notes/:id', {
    request: z.strictObject({ text: z.string().min(1), loud: z.boolean().default(false) }),
    maxBytes: 64,
    response: Note,
    status: 201,
    names: { id: 'note id' },
  }),
});

function call(params: Record<string, string>, body = ''): CallContext {
  const request = {
    text: async (limit: number) => {
      if (body.length > limit) throw new BodyTooLargeError(limit);
      return body;
    },
  } as unknown as ApiRequest;
  return { request, params: new Map(Object.entries(params)) } as unknown as CallContext;
}

const served = serveEndpoints(NotesApi, {
  list: async () => [{ id: '1', text: 'one' }],
  write: async ({ params, body }) => {
    if (body.text === 'raw') return rawAnswer(jsonResponse({ code: 'confirm' }, 403));
    if (body.text === 'boom') throw new RangeError('not today');
    return { id: `${params.ferretId}/${params.id}`, text: body.loud ? body.text.toUpperCase() : body.text };
  },
});
const write = served['PUT /v1/ferrets/:ferretId/notes/:id'];
const at = { ferretId: 'f1', id: 'a%20b' };

async function refusal(work: Promise<unknown>): Promise<ApiError> {
  const error = await work.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (error instanceof ApiError) return error;
  throw new Error(`expected a refusal, got ${String(error)}`);
}

describe('serveEndpoints', () => {
  test('hands the handler a parsed body and decoded path, and answers with the row’s status', async () => {
    const answer = await write(call(at, '{"text":"hi","loud":true}'));
    expect(answer.status).toBe(201);
    expect(JSON.parse(answer.body as string)).toEqual({ id: 'f1/a b', text: 'HI' });
    expect((await served['GET /v1/notes'](call({}))).status).toBe(200);
  });

  test('answers only what the row’s schema names: an extra field is dropped, or refused when the schema is strict', async () => {
    const leaky = { id: '1', text: 'one', token: 'FAKE' };
    const table = endpoints({
      open: NotesApi.list,
      strict: endpoint('GET /v1/notes/one', { response: z.strictObject(Note.shape) }),
    });
    const handlers = serveEndpoints(table, { open: async () => [leaky], strict: async () => leaky });
    expect((await handlers['GET /v1/notes'](call({}))).body).toBe('[{"id":"1","text":"one"}]');
    await expect(handlers['GET /v1/notes/one'](call({}))).rejects.toThrow(z.ZodError);
  });

  test('judges what JSON would send: an undeclared field that holds undefined refuses nothing, a missing answer is refused', async () => {
    const strict = endpoint('GET /v1/notes/one', { response: z.strictObject(Note.shape) });
    const answering = (answer: unknown) =>
      serveEndpoints({ strict }, { strict: async () => answer as z.infer<typeof Note> })['GET /v1/notes/one'](call({}));
    expect((await answering({ id: '1', text: 'one', token: undefined })).body).toBe('{"id":"1","text":"one"}');
    await expect(answering(undefined)).rejects.toThrow(z.ZodError);
  });

  test('a handler’s own answer leaves as it was built', async () => {
    const answer = await write(call(at, '{"text":"raw"}'));
    expect([answer.status, answer.body]).toEqual([403, '{"code":"confirm"}']);
  });

  test.each([
    ['not JSON', '{', 400, 'invalid_json'],
    ['a wrong field', '{"text":""}', 400, 'invalid_request'],
    ['over the row’s own limit', `{"text":"${'x'.repeat(80)}"}`, 413, 'body_too_large'],
  ])('a body that is %s is refused before the handler', async (_, body, status, code) => {
    const error = await refusal(write(call(at, body)));
    expect([error.status, error.code]).toEqual([status, code]);
  });

  test('a path that would leave its segment is refused by name before the body is read', async () => {
    const traversal = await refusal(write(call({ ferretId: 'f1', id: '..%2Fx' }, '{')));
    expect([traversal.message, traversal.code]).toEqual(['the note id in the path is not usable', 'invalid_note_id']);
    const missing = await refusal(write(call({ id: '1' }, '{')));
    expect([missing.message, missing.code]).toEqual(['the ferret id in the path is not usable', 'invalid_ferret_id']);
  });

  test('restates the plugin’s own error, and leaves any other as it was', async () => {
    const restated = serveEndpoints(
      endpoints({ list: NotesApi.list }),
      { list: () => Promise.reject(new RangeError('no')) },
      (error, route) => (error instanceof RangeError ? new ApiError(409, `${route} is busy`, 'busy') : error),
    );
    expect((await refusal(restated['GET /v1/notes'](call({})))).message).toBe('GET /v1/notes is busy');
    await expect(write(call(at, '{"text":"boom"}'))).rejects.toThrow(RangeError);
  });
});

test('two rows for one route are refused at load', () => {
  expect(() => endpoints({ a: NotesApi.list, b: NotesApi.list })).toThrow('two endpoints describe "GET /v1/notes"');
});

test('the client sends the row’s key and hands back only an answer its schema accepts', async () => {
  const sent: unknown[] = [];
  let answer: unknown = [{ id: '1', text: 'one', extra: true }];
  const notes = endpointsClient(NotesApi, {
    call: async <Answer>(...asked: unknown[]) => {
      sent.push(asked);
      return answer as Answer;
    },
  });
  expect(await notes.list()).toEqual([{ id: '1', text: 'one' }]);
  answer = { id: '1', text: 'one' };
  await notes.write({ params: { ferretId: 'f1', id: '1' }, body: { text: 'hi' }, timeoutMs: 5 });
  expect(sent).toEqual([
    ['GET /v1/notes'],
    [
      'PUT /v1/ferrets/:ferretId/notes/:id',
      { params: { ferretId: 'f1', id: '1' }, body: { text: 'hi' }, timeoutMs: 5 },
    ],
  ]);
  answer = { error: 'nope' };
  await expect(notes.list()).rejects.toThrow();
  // @ts-expect-error a row with a path and a body cannot be called without them
  const refused = () => notes.write({ body: { text: 'hi' } });
  // @ts-expect-error a row that takes a body must say how much of it is read
  const unbounded = () => endpoint('POST /v1/notes', { request: Note, response: Note });
  expect([refused, unbounded]).toHaveLength(2);
});
