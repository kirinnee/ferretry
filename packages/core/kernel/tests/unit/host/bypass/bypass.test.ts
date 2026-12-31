import { describe, expect, test } from 'bun:test';
import { ApiError, errorResponse, jsonResponse } from '../../../../contract/http.ts';
import type { FerretId } from '../../../../contract/ids.ts';
import { BODY_MAX, LOOK_MS, PER_FERRET, PRESS_WAIT_MS } from '../../../../host/bypass/bypass.ts';
import { CARD_BODY_MAX, TOLD_MAX } from '../../../../host/bypass/words.ts';
import { ALLOW, call, FERRET, NO, refusal, world } from './world.ts';

/** A made-up token of a known shape, put together here so that no file holds one. */
const SECRET = ['ghp', '0123456789abcdefghijABCDEFGHIJ012345'].join('_');

const ARCHIVE = () =>
  call('POST', '/v1/projects/alpha/archive', { keep: true }, { 'content-type': 'application/json' });

/** The ferret's own call that asks. */
const OWN = call('POST', '/v1/bypass');

/** Refused, asked for: the state a card stands in. */
async function asked(
  options: Parameters<typeof world>[0] = {},
  request = ARCHIVE(),
  key = 'POST /v1/projects/:id/archive',
) {
  const w = world(options);
  const { bypass: code } = await w.refused(request, key);
  const says = await w.way.ask({ code, why: 'The project is finished.' }, FERRET, OWN);
  return { ...w, code: code as string, says };
}

describe('the refusal', () => {
  test('carries one ready line with its code, and keeps its own words and code', async () => {
    const answer = await world().refused(ARCHIVE());
    expect(answer.code).toBe('owner_only');
    expect(answer.bypass).toMatch(/^[a-z0-9]{6}$/u);
    expect(answer.error).toStartWith('only a person does this. To ask the owner for exactly this call: ');
    expect(answer.error).toContain(`fy bypass ${String(answer.bypass)} --why "<one sentence>"`);
  });

  test('the same call has the same code, another one has another', async () => {
    const w = world();
    const first = await w.refused(ARCHIVE());
    expect((await w.refused(ARCHIVE())).bypass).toBe(first.bypass);
    expect((await w.refused(call('POST', '/v1/projects/beta/archive', { keep: true }))).bypass).not.toBe(first.bypass);
    expect((await w.refused(call('POST', '/v1/projects/alpha/archive', { keep: false }))).bypass).not.toBe(
      first.bypass,
    );
  });

  test.each([
    ['the answer to a request', 'POST /v1/config/confirm', 'already waits in their Requests'],
    ['the value of a secret', 'POST /v1/secrets/reveal', 'fy secret use --help'],
    ['a step of a form', 'POST /v1/antigravity/sign-in/code', 'a form or a sign-in the owner has open'],
    ['what is drawn on their own screen', 'POST /v1/pair/code', "shown on the owner's own screen"],
    ['their own message box', 'POST /v1/ferrets/:ferretId/composer', 'there is fy send'],
  ])('%s says what to do instead, with no code', async (_name, key, words) => {
    const answer = await world().refused(call('POST', '/v1/x', {}), key);
    expect(answer.bypass).toBeUndefined();
    expect(answer.error).toContain(words);
  });

  test('a ferret does not ask for the yes to its own prompt; its lead may be let past', async () => {
    const own = call('POST', `/v1/ferrets/${FERRET}/permission`, {});
    expect((await world().refused(own, 'POST /v1/ferrets/:ferretId/permission')).bypass).toBeUndefined();
    const lead = await world().refused(own, 'POST /v1/ferrets/:ferretId/permission', refusal(), 'f-0' as FerretId);
    expect(lead.bypass).toBeDefined();
  });

  test('a no that a yes would not change goes as it is: a file that holds a value, a passkey, another status', async () => {
    const w = world();
    for (const code of ['holds_secret', 'private_folder', 'grant_step_up_required', 'ferret_only'])
      expect((await w.refused(ARCHIVE(), undefined, refusal(code))).error).toBe('only a person does this');
    const conflict = errorResponse(409, 'it changed', 'stale');
    expect(await w.way.offer({ request: ARCHIVE(), key: 'POST /v1/x', owner: 'X' }, FERRET, conflict)).toBe(conflict);
  });

  test('a body that is too large to keep, or cannot be read, leaves the refusal as it is', async () => {
    const large = { ...ARCHIVE(), text: async () => Promise.reject(new Error(`over ${String(BODY_MAX)}`)) };
    expect((await world().refused(large)).bypass).toBeUndefined();
  });

  test('the final check stays the door’s own', async () => {
    const w = world();
    let now = refusal();
    const answer = await w.way.offer({ request: ARCHIVE(), key: 'POST /v1/x', owner: 'X' }, FERRET, {
      ...now,
      late: () => now as never,
    });
    expect(answer.late?.().body).toContain('fy bypass');
    now = errorResponse(409, 'held back', 'withheld');
    expect(answer.late?.().status).toBe(409);
  });

  test('only the newest calls of a ferret are kept, and never one that was asked for goes', async () => {
    const w = await asked();
    for (let n = 0; n < PER_FERRET + 5; n += 1) await w.refused(call('POST', `/v1/projects/p${String(n)}/archive`, {}));
    expect(await w.way.ask({ code: w.code, why: 'again' }, FERRET, OWN)).toContain('asked already');
    const first = await world().refused(call('POST', '/v1/projects/p0/archive', {}));
    await expect(w.way.ask({ code: `${String(first.bypass)}`, why: 'x' }, 'other' as FerretId, OWN)).rejects.toThrow(
      'no refused call',
    );
  });
});

test('the result of a ferret that is not its own can be asked for, and a yes tells it', async () => {
  const key = 'GET /v1/ferrets/:ferretId/result';
  const w = world({ answer: () => jsonResponse({ result: 'The beds are planted.' }) });
  const { bypass: code } = await w.refused(
    call('GET', '/v1/ferrets/f-2/result'),
    key,
    refusal('not_own_session', 'a ferret reads only its own result'),
  );
  expect(await w.way.ask({ code, why: 'I go on where it stopped.' }, FERRET, OWN)).toContain('“read result” on :otis');
  expect(await w.press('A1', ALLOW)).toBe('applied');
  expect(w.told[0]?.text).toContain('The beds are planted.');
});

describe('the card', () => {
  test('one Request: who, whose helper, what in plain words, the exact call, and why in its own words', async () => {
    const w = await asked(
      { lead: 'f-0' as FerretId },
      call('DELETE', '/v1/projects/alpha', {}),
      'DELETE /v1/projects/:id',
    );
    expect(w.raised).toHaveLength(1);
    const [card] = w.raised;
    expect(card?.title).toBe('Wren asks to delete the project garden');
    expect(card?.why).toStartWith(
      'Wren, a helper of :robin, asks to delete the project garden.\n\n**It deletes a project from this computer for good.**',
    );
    expect(card?.tabs).toEqual([
      { name: 'Its reason', body: 'The project is finished.' },
      { name: 'What Allow runs', body: 'DELETE /v1/projects/alpha\n\n{}' },
    ]);
    expect(card).toMatchObject({
      kind: 'choice',
      options: [{ label: 'Allow' }, { label: 'No' }],
      about: { kind: 'ferret', ref: FERRET },
    });
    expect(w.shelf.rows[0]?.raiseKey).toBe(`bypass:${FERRET}:${w.code}`);
    expect(w.says).toContain('Go on with other work');
  });

  test.each([
    ['POST /v1/ferrets/:ferretId/stop', '/v1/ferrets/f-2/stop', 'Wren asks to stop otis', 'asked to stop :otis.'],
    [
      'POST /v1/projects/:id/archive',
      '/v1/projects/odd/archive',
      'Wren asks to archive the project x http y z',
      'the project x http y z.',
    ],
    [
      'POST /v1/projects/:id/archive',
      '/v1/projects/none/archive',
      'Wren asks to archive the project none',
      'the project none.',
    ],
    [
      'POST /v1/daemon/restart',
      '/v1/daemon/restart',
      'Wren asks for “daemon restart”',
      'The owner is asked for “daemon restart”.',
    ],
    ['PUT /v1/ferrets/:ferretId/tags', '/v1/ferrets/f-2/tags', 'Wren asks for “set tags” on otis', 'on :otis.'],
    [
      'POST /v1/pulls/:project/:number/merge',
      '/v1/pulls/alpha/12/merge',
      'Wren asks to merge the pull request 12 of the…',
      'project garden.',
    ],
    [
      'POST /v1/ferrets/:ferretId/stop',
      '/v1/ferrets/mxko2u9z-c3d4b16d/stop',
      'Wren asks to stop the ferret',
      'The owner is asked to stop the ferret.',
    ],
    ['DELETE /v1/x/:id', '/v1/x/%5Ba%5D(b)', 'Wren asks to delete the x', 'asked to delete the x.'],
  ])('%s names the thing as a person does', async (key, path, title, words) => {
    const { raised, says } = await asked({}, call(key.slice(0, key.indexOf(' ')), path, {}), key);
    expect(raised[0]?.title).toBe(title);
    expect(says).toContain(words);
    // The sentence stands on the card only when its title does not say all of it.
    expect(raised[0]?.why.includes(' asks ')).toBe(title.endsWith('…'));
  });

  test('asked twice it is one card; with no code it is the last call that was refused', async () => {
    const w = await asked();
    expect(await w.way.ask({ code: w.code, why: 'x' }, FERRET, OWN)).toContain('asked already');
    await w.refused(call('POST', '/v1/projects/beta/archive', {}));
    await w.way.ask({ why: 'The other one.' }, FERRET, OWN);
    expect(w.raised).toHaveLength(2);
    expect(w.raised[1]?.tabs?.[1]?.body).toContain('/v1/projects/beta/archive');
  });

  // The masking-walk of Runtimes names this row for `words.ts`.
  test('a made-up secret stands nowhere: not on the card, not in what is told, and the card says that something is hidden', async () => {
    const secret = SECRET;
    const w = await asked(
      { answer: () => jsonResponse({ token: secret }) },
      call('POST', '/v1/projects/alpha/archive', { token: secret, name: 'alpha' }),
      'POST /v1/projects/:id/archive',
    );
    await w.press('A1', ALLOW);
    expect(JSON.stringify([w.raised, w.told, w.shelf])).not.toContain(secret);
    expect(w.raised[0]?.tabs?.[1]?.body).toContain('(hidden)');
    expect(w.raised[0]?.tabs?.[1]?.body).toContain('"name": "alpha"');
    expect(w.told[0]?.text).toContain('It is done.');
    // The call itself runs whole.
    expect(await w.ran[0]?.text()).toContain(secret);
  });

  test('a long call says what is not shown, and the card itself stays short', async () => {
    const w = await asked({}, call('POST', '/v1/projects/alpha/archive', { text: 'x'.repeat(CARD_BODY_MAX) }));
    const [card] = w.raised;
    expect(card?.why.length).toBeLessThan(400);
    expect(card?.tabs?.[1]?.body).toStartWith('POST /v1/projects/alpha/archive');
    expect(card?.tabs?.[1]?.body).toContain('more characters that are not shown');
  });

  test('a reason that holds a key is not shown', async () => {
    const w = world();
    const { bypass: code } = await w.refused(ARCHIVE());
    await w.way.ask({ code, why: `use ${SECRET}` }, FERRET, OWN);
    expect(w.raised[0]?.tabs?.[0]?.body).toContain('looks like a key');
    expect(JSON.stringify(w.raised)).not.toContain('ghp_');
  });
});

describe('Allow', () => {
  test('sends exactly the call that was refused, once, as the person who pressed, and tells the ferret', async () => {
    const w = await asked();
    expect(await w.press('A1', ALLOW)).toBe('applied');
    expect(w.ran).toHaveLength(1);
    const [ran] = w.ran;
    expect([ran?.method, ran?.path, await ran?.text()]).toEqual([
      'POST',
      '/v1/projects/alpha/archive',
      '{"keep":true}',
    ]);
    // The device is the presser's, the request id is the act's own.
    expect(ran?.headers.get('x-device')).toBe('phone');
    expect(ran?.headers.get('content-type')).toBe('application/json');
    expect(ran?.headers.get('x-fy-request-id')).toBe('bypass-A1-1');
    expect(w.told).toHaveLength(1);
    expect(w.told[0]).toMatchObject({ ferret: FERRET });
    expect(w.told[0]?.text).toContain('The owner allowed “archive the project garden”. It is done.');
  });

  test('two presses are one act, also at the same moment', async () => {
    let end = (): void => undefined;
    const w = await asked({
      answer: () => new Promise(resolve => (end = () => resolve(jsonResponse({ ok: true })))),
    });
    const presses = [w.press('A1', ALLOW), w.press('A1', ALLOW)];
    await Bun.sleep(1);
    end();
    expect(await Promise.all(presses)).toEqual(['applied', 'applied']);
    expect(w.ran).toHaveLength(1);
    expect(w.told).toHaveLength(1);
  });

  test('a passkey the door asks for goes to the app, and the press after it runs the call', async () => {
    let proved = false;
    const w = await asked({
      answer: () =>
        proved
          ? jsonResponse({ ok: true })
          : errorResponse(403, 'confirm', 'grant_step_up_required', {
              demand: { capability: 'fleet', axis: 'configure' },
            }),
    });
    const refused = await w.press('A1', ALLOW).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(ApiError);
    expect(refused).toMatchObject({
      status: 403,
      code: 'grant_step_up_required',
      extra: { demand: { capability: 'fleet', axis: 'configure' } },
    });
    expect(w.told).toEqual([]);
    proved = true;
    expect(await w.press('A1', ALLOW)).toBe('applied');
    expect(w.ran.map(each => each.headers.get('x-fy-request-id'))).toEqual(['bypass-A1-1', 'bypass-A1-2']);
    expect(w.told).toHaveLength(1);
  });

  test('a door that still says no: both are told, it does not count as done, and it can be pressed again', async () => {
    let gone = true;
    const w = await asked({
      answer: () => (gone ? errorResponse(404, 'there is no such project', 'not_found') : jsonResponse({})),
    });
    expect(await w.press('A1', ALLOW)).toEqual({ refused: 'Not done: there is no such project' });
    expect(w.told[0]?.text).toContain('did not go through: there is no such project');
    gone = false;
    expect(await w.press('A1', ALLOW)).toBe('applied');
  });

  test('a call that throws is no yes', async () => {
    const w = await asked({ answer: () => Promise.reject(new Error('x')) });
    expect(await w.press('A1', ALLOW)).toEqual({ refused: 'Not done: the call failed' });
  });

  test('a long act does not hold the press: it goes on, and the ferret hears its end', async () => {
    for (const [end, words] of [
      [jsonResponse({ ok: true }), 'It is done.'],
      [errorResponse(500, 'the disk is full'), 'did not go through: the disk is full.'],
      [
        errorResponse(403, 'confirm', 'grant_step_up_required'),
        'it needed the passkey of the owner. Run the command again',
      ],
    ] as const) {
      let finish = (): void => undefined;
      const w = await asked({ answer: () => new Promise(resolve => (finish = () => resolve(end))) });
      const press = w.press('A1', ALLOW);
      await Bun.sleep(1);
      await w.tick(PRESS_WAIT_MS);
      expect(await press).toBe('applied');
      expect(w.told).toEqual([]);
      finish();
      await Bun.sleep(1);
      expect(w.told[0]?.text).toContain(words);
      expect(w.told).toHaveLength(1);
      // It is over: the same call is asked for anew.
      expect((await w.refused(ARCHIVE())).bypass).not.toBe(w.code);
    }
  });

  test('the answer of a read and of ordinary work is told; of anything else only that it is done', async () => {
    const answer = () => jsonResponse({ id: 'P7' });
    const read = await asked({ answer }, call('GET', '/v1/hosts'), 'GET /v1/hosts');
    await read.press('A1', ALLOW);
    expect(read.told[0]?.text).toContain('The answer: {"id":"P7"}');
    const asks = await asked({ answer }, call('DELETE', '/v1/projects/alpha'), 'DELETE /v1/projects/:id');
    await asks.press('A1', ALLOW);
    expect(asks.told[0]?.text).not.toContain('P7');
  });

  test('the answer stands after a blank line, so the first paragraph the chat shows holds none of it', async () => {
    const w = await asked({ answer: () => jsonResponse({ id: 'P7' }) }, call('GET', '/v1/hosts'), 'GET /v1/hosts');
    await w.press('A1', { ...ALLOW, text: 'thanks' });
    const text = w.told[0]?.text ?? '';
    const [shown, ...behind] = text.split('\n\n');
    expect(shown).toMatch(/^\[ferretry\] The owner allowed “[^”]+”\. It is done\. Their words: “thanks”$/u);
    expect(shown).not.toContain('P7');
    expect(behind.join('\n\n')).toBe('The answer: {"id":"P7"}');
  });

  test('what looks like a key in an answer is hidden, and the rest is told', async () => {
    // What reading one file answers: its text, and a hash of it that no rule can tell from a key.
    const version = new Bun.CryptoHasher('sha256').update('trees').digest('base64url');
    const file = { path: 'trees.md', version, content: 'Three apple trees.', note: `use ${SECRET}` };
    const w = await asked({ answer: () => jsonResponse(file) }, call('GET', '/v1/hosts'), 'GET /v1/hosts');
    await w.press('A1', ALLOW);
    const text = w.told[0]?.text ?? '';
    expect(text).toEndWith(
      'The answer: {"path":"trees.md","version":"•••• (hidden)","content":"Three apple trees.","note":"•••• (hidden)"}',
    );
    for (const kept of [version, SECRET, 'ghp_']) expect(text).not.toContain(kept);
  });

  test('an answer that can not be told says so; a door that answers with nothing is only done', async () => {
    for (const [body, words] of [
      ['<p>Three apple trees.</p>', '\n\nThe answer: (not repeated here: it is no plain text)'],
      [`{"${SECRET}":1}`, '\n\nThe answer: (not repeated here: something in it looks like a key or a password)'],
      ['', 'It is done.'],
    ] as const) {
      const answer = () => ({ ...jsonResponse({}), body });
      const w = await asked({ answer }, call('GET', '/v1/hosts'), 'GET /v1/hosts');
      await w.press('A1', ALLOW);
      expect(w.told[0]?.text).toEndWith(words);
      expect(w.told[0]?.text).not.toContain('ghp_');
    }
  });

  test('a long answer is cut and says so', async () => {
    const w = await asked(
      { answer: () => jsonResponse({ rows: 'word '.repeat(TOLD_MAX) }) },
      call('GET', '/v1/hosts'),
      'GET /v1/hosts',
    );
    await w.press('A1', ALLOW);
    expect(w.told[0]?.text).toContain('more characters)');
  });

  test('their words go along', async () => {
    const w = await asked();
    await w.press('A1', { ...ALLOW, text: 'but tell me\nafterwards' });
    expect(w.told[0]?.text.split('\n\n')[0]).toEndWith('Their words: “but tell me afterwards”');
  });

  test('a ferret that ended meanwhile: the call runs, and nothing starts it again', async () => {
    const w = await asked();
    w.state.standing = 'ended';
    expect(await w.press('A1', ALLOW)).toBe('applied');
    expect(w.ran).toHaveLength(1);
    expect(w.told).toEqual([]);
  });

  test('an answer to anything else the kernel raised is not touched', async () => {
    const w = await asked();
    w.shelf.rows.push({ id: 'A9', raiseKey: 'config-held:x', open: true });
    expect(await w.press('A9', ALLOW)).toBe('applied');
    expect(w.ran).toEqual([]);
  });
});

describe('No, and what else ends a card', () => {
  test('No runs nothing and tells the ferret, with their words', async () => {
    const w = await asked();
    expect(await w.press('A1', { ...NO, text: 'keep it' })).toBe('applied');
    expect(w.ran).toEqual([]);
    expect(w.told[0]?.text).toContain('The owner said no to “archive the project garden”. Their words: “keep it”');
    // The same call can be asked for anew.
    const again = await w.refused(ARCHIVE());
    expect(again.bypass).not.toBe(w.code);
  });

  test.each([
    [
      'a refusal of another kind',
      { effect: 'reject', text: 'not today' },
      'The owner said no to “archive the project garden”.',
    ],
    [
      'an answer in their own words',
      { effect: 'clarify', text: 'yes, but stop otis first' },
      'in their own words, so nothing was run yet. Their words: “yes, but stop otis first”',
    ],
  ] as const)('%s runs nothing, and the ferret hears it as it was said', async (_name, answer, words) => {
    const w = await asked();
    expect(await w.press('A1', answer)).toBe('applied');
    expect(w.ran).toEqual([]);
    expect(w.told[0]?.text).toContain(words);
    // It may ask for the same call again, as a new card.
    expect((await w.refused(ARCHIVE(), 'POST /v1/projects/:id/archive')).bypass).not.toBe(w.code);
  });

  test('a card the owner closed is a no for its ferret; the card of a ferret that is gone goes', async () => {
    const w = await asked();
    const row = w.shelf.rows[0];
    if (row !== undefined) Object.assign(row, { closeReason: 'dismissed', open: false });
    await w.tick(LOOK_MS);
    expect(w.told[0]?.text).toContain('without a yes');
    const gone = await asked();
    gone.state.standing = 'gone';
    await gone.tick(LOOK_MS);
    expect(gone.shelf.rows[0]?.open).toBe(false);
    expect(gone.told).toEqual([]);
  });

  test('after a restart the call is gone: its card goes and the ferret is told to ask anew', async () => {
    const before = await asked();
    before.stop();
    const after = world({ shelf: before.shelf });
    await Bun.sleep(1);
    expect(before.shelf.rows[0]?.open).toBe(false);
    expect(after.told[0]).toMatchObject({ ferret: FERRET });
    expect(after.told[0]?.text).toContain('ask anew');
  });

  test('a ferret on its way back hears it when it is there; until then the press says what happened', async () => {
    const before = await asked();
    before.stop();
    const after = world({ shelf: before.shelf, standing: 'away' });
    await Bun.sleep(1);
    expect(after.told).toEqual([]);
    expect(await after.press('A1', ALLOW)).toMatchObject({ refused: expect.stringContaining('started again') });
    after.state.standing = 'here';
    await after.tick(LOOK_MS);
    expect(after.told).toHaveLength(1);
  });
});
