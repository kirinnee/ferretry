import { describe, expect, test } from 'bun:test';
import type { ApiRequest, CallContext } from '@ferretry/kernel/contract';
import type { PromptStore, PromptWrite } from '../../daemon/lib/prompt-store.ts';
import { writingRoutes } from '../../daemon/routes.ts';
import { fakeWritingDocument } from '../../contract/testing/index.ts';

const call = (text: () => Promise<string>): CallContext =>
  ({ request: { text } as unknown as ApiRequest, params: new Map() }) as unknown as CallContext;
const body = (value: unknown) => call(async () => JSON.stringify(value));

const routes = (answer: PromptWrite) =>
  writingRoutes({
    document: async () => fakeWritingDocument(),
    write: async () => answer,
  } as unknown as PromptStore);

const put = (answer: PromptWrite, context: CallContext) =>
  routes(answer)
    ['PUT /v1/writing'](context as never)
    .then(
      response => ({ status: response.status }),
      (error: { status: number; code?: string }) => ({ status: error.status, code: error.code }),
    );

const WRITTEN: PromptWrite = { kind: 'written', document: fakeWritingDocument() };

describe('the writing route handlers', () => {
  test('a body that cannot be read, is too large or is not JSON is refused with a status that says which', async () => {
    const unreadable = call(async () => {
      throw new Error('socket closed');
    });
    expect(await put(WRITTEN, unreadable)).toEqual({ status: 400, code: 'unreadable_body' });
    const large = call(async () => {
      throw Object.assign(new Error('too big'), { name: 'BodyTooLargeError' });
    });
    expect(await put(WRITTEN, large)).toEqual({ status: 413, code: 'body_too_large' });
    expect(
      await put(
        WRITTEN,
        call(async () => '{nope'),
      ),
    ).toEqual({ status: 400, code: 'invalid_request' });
  });

  test('a body that fails the schema is a 400 naming the problem', async () => {
    expect(await put(WRITTEN, body({ text: 'x' }))).toEqual({ status: 400, code: 'invalid_request' });
  });

  test('a conflict is a 409, a refusal a 400 with the kernel’s words, a write the document', async () => {
    const good = body({ text: 'x', etag: 'e' });
    expect(await put({ kind: 'conflict' }, good)).toEqual({ status: 409, code: 'writing_conflict' });
    expect(await put({ kind: 'refused', why: 'too long' }, good)).toEqual({ status: 400, code: 'invalid_request' });
    expect(await put(WRITTEN, good)).toEqual({ status: 200 });
  });

  test('the answer to a save says whether THIS save is the prompt in effect, from the write itself: written is, held is not', async () => {
    const good = body({ text: 'x', etag: 'e' });
    const answered = async (answer: PromptWrite) =>
      JSON.parse(((await routes(answer)['PUT /v1/writing'](good as never)).body as string) ?? '{}') as {
        inEffect: boolean;
        text: string;
      };
    // The document the reply reads can be NEWER than this save (another save landed after its commit): the words
    // differ from what was sent, and the save still took effect.
    expect(await answered({ kind: 'written', document: fakeWritingDocument({ text: 'a newer save' }) })).toMatchObject({
      inEffect: true,
      text: 'a newer save',
    });
    expect(
      await answered({ kind: 'held', document: fakeWritingDocument({ text: 'old words', held: ['x'] }) }),
    ).toMatchObject({ inEffect: false, text: 'old words' });
  });

  test('GET answers the document', async () => {
    const response = await routes(WRITTEN)['GET /v1/writing']();
    expect(JSON.parse(response.body as string).etag).toBe('e1');
  });
});
