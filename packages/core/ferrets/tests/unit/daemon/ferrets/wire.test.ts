import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import {
  asksTopLevel,
  parseRenameBody,
  parseResumeBody,
  parseStartBody,
  parseStopBody,
} from '../../../../daemon/lib/ferrets/wire.ts';

const refused = (run: () => unknown): ApiError => {
  try {
    run();
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('expected the body to be refused');
};

test('an auto start without a prompt, or with a blank one, is refused naming the prompt', () => {
  for (const prompt of [undefined, '   ']) {
    const error = refused(() =>
      parseStartBody({ mode: 'auto', folder: '/work', ...(prompt === undefined ? {} : { prompt }) }),
    );
    expect(error.status).toBe(400);
    expect(error.code).toBe('invalid_request');
    expect(error.validationIssues).toEqual([{ path: ['prompt'], message: 'an auto start needs a prompt' }]);
  }
});

test('an auto start with a prompt, and an interactive start with none, are accepted', () => {
  expect(parseStartBody({ mode: 'auto', folder: '/work', prompt: 'go' }).options).toMatchObject({ mode: 'auto' });
  expect(parseStartBody({ mode: 'interactive', folder: '/work' })).toBeDefined();
});

test('--auto and a named runtime together are refused naming the runtime', () => {
  const error = refused(() => parseStartBody({ auto: true, runtime: 'x', folder: '/work' }));
  expect(error.validationIssues).toEqual([{ path: ['runtime'], message: '--auto picks the runtime; do not name one' }]);
});

test('--auto and a named login together are refused naming the login', () => {
  const error = refused(() => parseStartBody({ auto: true, login: 'x', folder: '/work' }));
  expect(error.validationIssues).toEqual([{ path: ['login'], message: '--auto picks the login too; do not name one' }]);
});

test('a start with no folder is refused with the folder sentence', () => {
  const error = refused(() => parseStartBody({ name: 'sam' }));
  expect(error.status).toBe(400);
  expect(error.message).toBe('a start must name the absolute working directory to run in');
});

test('a start splits identity fields from option fields, leaving options out when there are none', () => {
  const bare = parseStartBody({ folder: '/work', name: 'sam' });
  expect(bare).toEqual({ folder: '/work', name: 'sam' });
  expect('options' in bare).toBe(false);
  const withOptions = parseStartBody({ folder: '/work', model: 'm1' });
  expect(withOptions.folder).toBe('/work');
  expect(withOptions.options).toMatchObject({ model: 'm1' });
});

test('fy start --detach rides the body as a request fact: it reaches the request beside the identity, never the stored options', () => {
  const detached = parseStartBody({ folder: '/work', detach: true, model: 'm1' });
  expect(detached.detach).toBe(true);
  expect(detached.options).toEqual({ model: 'm1' });
  expect(parseStartBody({ folder: '/work' }).detach).toBeUndefined();
});

test('a start body with an unknown field is refused', () => {
  expect(refused(() => parseStartBody({ folder: '/work', bogus: 1 })).code).toBe('invalid_request');
});

test('a rename needs a name or a title', () => {
  const error = refused(() => parseRenameBody({}));
  expect(error.validationIssues).toEqual([{ path: [], message: 'name, title or tags is required' }]);
  expect(parseRenameBody({ title: 'Fix the thing' })).toEqual({ title: 'Fix the thing' });
});

test('tags are read in their one spelling, on their own, and a change that says nothing is refused', () => {
  expect(parseRenameBody({ tags: { add: ['  Garden  Shed ', 'GRÖSSE'], remove: ['Shop'] } })).toEqual({
    tags: { add: ['garden-shed', 'grösse'], remove: ['shop'] },
  });
  for (const tags of [
    {},
    { add: [] },
    { add: ['a/b'] },
    { add: [''] },
    { add: ['x'.repeat(25)] },
    { add: ['a'], remove: ['A'] },
  ])
    expect(refused(() => parseRenameBody({ tags })).code).toBe('invalid_request');
  expect(refused(() => parseRenameBody({ tags: { add: ['garden'] }, title: 'x' })).code).toBe('invalid_request');
});

test('V-0443 a start body carries initialAttachments into the request options exactly as v4 shaped them, and refuses a malformed one', () => {
  const file = { filename: 'shot.png', mime: 'image/png', base64: 'iVBORw0K' };
  expect(parseStartBody({ mode: 'auto', folder: '/work', prompt: 'go', initialAttachments: [file] }).options).toEqual({
    mode: 'auto',
    initialAttachments: [file],
  });
  // The mime is optional (the CLI states one only for an image).
  const bare = { filename: 'brief.docx', base64: 'QUJD' };
  expect(parseStartBody({ folder: '/work', initialAttachments: [bare] }).options?.initialAttachments).toEqual([bare]);
  const bad: readonly unknown[] = [
    [{ filename: '', base64: 'QUJD' }],
    [{ filename: 'a.png', base64: '' }],
    [{ filename: 'a.png', base64: 'not base64!' }],
    [{ filename: 'a.png', base64: 'QUJ' }],
    [{ filename: 'a.png', mime: '', base64: 'QUJD' }],
    [{ filename: 'a.png', base64: 'QUJD', path: '/etc/passwd' }],
    'shot.png',
  ];
  for (const initialAttachments of bad) {
    const error = refused(() => parseStartBody({ folder: '/work', initialAttachments }));
    expect(error.status).toBe(400);
    expect(error.code).toBe('invalid_request');
  }
});

test('V-0443 a malformed attachment is refused with a sentence naming the field and why, never the submitted bytes', () => {
  for (const base64 of ['not base64!', 'QUJ', 'QU=D', '====', 'A===']) {
    const error = refused(() =>
      parseStartBody({ folder: '/work', initialAttachments: [{ filename: 'a.png', base64 }] }),
    );
    expect(error.status).toBe(400);
    expect(error.message).toBe(
      'the request body is not valid — initialAttachments.0.base64: an attachment must be padded standard base64 (A-Z, a-z, 0-9, +, /, =)',
    );
  }
});

test('V-0443 an attachment AT the 32 MiB bound passes the start schema (the base64 check is linear, so a file over ~5 MiB is no longer refused as malformed)', () => {
  // A real payload, not a stand-in: today's backtracking pattern answered false here, for valid base64.
  const bound = 32 * 1024 * 1024;
  for (const size of [8 * 1024 * 1024, bound - 1, bound]) {
    const base64 = Buffer.alloc(size, size % 251).toString('base64');
    const parsed = parseStartBody({
      folder: '/work',
      prompt: 'go',
      initialAttachments: [{ filename: 'big.pdf', base64 }],
    });
    expect(parsed.options?.initialAttachments?.[0]?.base64.length).toBe(base64.length);
  }
});

test('stop and resume bodies parse strictly: an empty reason or message is refused, empty bodies pass', () => {
  expect(parseStopBody({})).toEqual({});
  expect(parseStopBody({ reason: 'done' })).toEqual({ reason: 'done' });
  expect(refused(() => parseStopBody({ reason: '' })).status).toBe(400);
  expect(parseResumeBody({ message: 'continue' })).toEqual({ message: 'continue' });
  expect(refused(() => parseResumeBody({ extra: 1 })).status).toBe(400);
});

test('a start names the task it takes over as `task` and files it under the stored option', () => {
  expect(parseStartBody({ folder: '/work', task: 'F21' }).options).toEqual({ card: 'F21' });
});

test('the former card key is refused in a start body', () => {
  const error = refused(() => parseStartBody({ folder: '/work', task: 'F1', card: 'F2' }));
  expect(error.status).toBe(400);
  expect(error.message).toContain('Unrecognized key');
});

test('W-09 a start may say what the ferret is for, from the fixed list only', () => {
  expect(parseStartBody({ mode: 'interactive', folder: '/work', purpose: 'review' }).options).toMatchObject({
    purpose: 'review',
  });
  const error = refused(() => parseStartBody({ mode: 'interactive', folder: '/work', purpose: 'chores' }));
  expect(error.status).toBe(400);
  expect(error.validationIssues?.map(issue => issue.path)).toEqual([['purpose']]);
});

test('a start with no lead is a fact of the request: it is read beside the start and never stored', () => {
  const body = { folder: '/work', topLevel: true };
  expect(asksTopLevel(body)).toBe(true);
  expect(parseStartBody(body)).not.toHaveProperty('topLevel');
  expect(asksTopLevel({ folder: '/work' })).toBe(false);
  expect(asksTopLevel(null)).toBe(false);
  expect(() => parseStartBody({ folder: '/work', topLevel: 'yes' })).toThrow();
});
