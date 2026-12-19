import { describe, it } from 'bun:test';
import should from 'should';
import { bestCodeBoxes, codeBoxScore } from '../../../../contract/index.ts';
import type { InputRaise, InputTargetFacts } from '../../../../contract/index.ts';
import { padInputValue } from '../../../../daemon/lib/inputs/wire.ts';
import { page, pageField, SESSION } from './grant-fixtures.ts';
import { OWNER, refusal, world, type WorldOptions } from './world.ts';

/**
 * A code box the page redrew is found again by what it is FOR and typed into on the SAME approval (docs/input-requests.md,
 * "When the target changes"): same exact host, same sign-in step, the site (not the ferret) moved the page, one clear best box.
 * The page and the browser's re-find are fakes here; the browser's own search is Browsers' unit test.
 */

const RAISE: InputRaise = {
  target: { kind: 'page', key: 'app' },
  prompt: 'GitHub asks for a code',
  fields: [{ id: 'code', label: 'Code', sensitivity: 'code', element: { kind: 'selector', selector: '#otp' } }],
  submit: 'owner-default',
};
const ATTRS = {
  name: 'otp',
  autocomplete: 'one-time-code',
  inputmode: 'numeric',
  maxlength: '6',
  label: 'Verification code',
  formAction: 'https://github.com/sessions/two-factor',
};
const PROVED = { ownerFrame: 'FRAME-1', ownerLoader: 'LOADER-1' };
const VALUE = '123456';

const shown = (): InputTargetFacts =>
  page({}, [pageField('code', { backendNodeId: 7, box: { x: 100, y: 200, w: 120, h: 32 }, ...PROVED }, ATTRS)]);

/** The page after the site redrew it: a NEW document, a new node, another place and other attributes (`attrs`). */
const redrawn = (
  attrs: Record<string, string | undefined> = {},
  facts: Parameters<typeof page>[0] = { navigationId: 'n2' },
  field: Parameters<typeof pageField>[1] = {},
): InputTargetFacts =>
  page(facts, [
    pageField(
      'code',
      { backendNodeId: 99, box: { x: 300, y: 40, w: 200, h: 48 }, ...PROVED, ...field },
      Object.fromEntries(Object.entries({ ...ATTRS, id: 'new-otp', ...attrs }).filter(([, v]) => v !== undefined)),
    ),
  ]);

async function sent(
  after: () => InputTargetFacts,
  options: Pick<WorldOptions, 'pageSteer' | 'withObserver'> & { ambiguous?: boolean } = {},
) {
  const { ambiguous, ...rest } = options;
  let now = shown();
  let stale = false;
  const w = world({
    pageSteer: () => undefined,
    ...rest,
    // The agent's pointer is stale once the page redrew the box: only the re-find sees the page then.
    observe: () => (stale ? { ok: false, reason: 'target_gone' } : { ok: true, facts: now, names: ['page-1'] }),
    refind: () => ({
      ok: true,
      facts: now,
      names: ['page-1'],
      ...(ambiguous === true ? { ambiguous: true as const } : {}),
    }),
  });
  await w.service.raise(SESSION, RAISE);
  const request = await w.pending();
  now = after();
  stale = true;
  const body = { ...w.send(request), padded: padInputValue(VALUE) };
  return { w, request, deliver: () => w.service.deliver(SESSION, request.id, body, OWNER) };
}

const stops = async (deliver: () => Promise<unknown>, reason: string, w: { writes: unknown[] }) => {
  const error = await refusal(deliver());
  should((error as { reason?: string }).reason).equal(reason);
  should(w.writes.length).equal(0);
};

describe('a code box the site redrew', () => {
  it('should be found again and typed into on the same Send: a new document, node, place and id', async () => {
    const { w, deliver } = await sent(() => redrawn());

    await deliver();

    should(w.writes.map(write => write.values)).eql([[VALUE]]);
    should(w.writes.length).equal(1);
  });

  it('should be typed into when the page only moved the same box', async () => {
    const { w, deliver } = await sent(() => redrawn({}, {}, { box: { x: 0, y: 900, w: 90, h: 20 } }));

    await deliver();

    should(w.writes.length).equal(1);
  });

  it('should be typed into when only its purpose is left: the label and name changed but it is still one-time-code', async () => {
    const { w, deliver } = await sent(() => redrawn({ name: 'x1', label: 'Enter it' }));

    await deliver();

    should(w.writes.length).equal(1);
  });

  it('should NOT be typed into when the ferret moved the page, or that cannot be told', async () => {
    for (const options of [
      { pageSteer: () => 'acted' as const },
      { pageSteer: () => 'scripted' as const },
      { withObserver: false },
    ]) {
      const { w, deliver } = await sent(() => redrawn(), options);
      await stops(deliver, 'target_changed', w);
    }
  });

  it('should stop and tell, typing nothing, on a look-alike host', async () => {
    for (const origin of ['https://github.com.evil.example', 'https://gist.github.com', 'https://github.com:8443']) {
      const { w, deliver } = await sent(() =>
        page({ navigationId: 'n2', origin }, [
          pageField('code', { backendNodeId: 99, frameOrigin: origin, ...PROVED }, ATTRS),
        ]),
      );
      await stops(deliver, 'target_changed', w);
    }
  });

  it('should stop and tell, typing nothing, when two boxes are equally good (ambiguous)', async () => {
    const { w, deliver } = await sent(() => redrawn(), { ambiguous: true });
    await stops(deliver, 'target_changed', w);
  });

  it('should stop when the form now sends what is typed to another origin', async () => {
    const { w, deliver } = await sent(() => redrawn({ formAction: 'https://evil.example/collect' }));
    await stops(deliver, 'target_changed', w);
  });

  it('should stop when the page went back to a password step', async () => {
    const { w, deliver } = await sent(() =>
      redrawn({ autocomplete: 'current-password', type: 'password', name: 'password', label: 'Password' }),
    );
    await stops(deliver, 'target_changed', w);
  });

  it('should stop when the box is now covered, in another frame, or a challenge appeared', async () => {
    for (const next of [
      () => redrawn({}, { navigationId: 'n2' }, { covered: true }),
      () => redrawn({}, { navigationId: 'n2' }, { frameId: 'iframe-2' }),
      () => redrawn({}, { navigationId: 'n2' }, { ownerFrame: 'FRAME-2' }),
      () => redrawn({}, { navigationId: 'n2', challenge: { provider: 'recaptcha' } as never }),
      () => redrawn({}, { navigationId: 'n2' }, { frameOrigin: 'https://ads.example' }),
    ]) {
      const { w, deliver } = await sent(next);
      await stops(deliver, 'target_changed', w);
    }
  });
});

describe('what scores as the code box', () => {
  const SHOWN = { tag: 'input', ...ATTRS };
  const box = (field: Record<string, string>) => ({ field: { tag: 'input', ...field } });

  it('should rank purpose over role over attributes over form, strongest first', () => {
    const purpose = box({ autocomplete: 'one-time-code' });
    const role = box({ name: 'otp', inputmode: 'numeric', maxlength: '6', formAction: ATTRS.formAction });
    should(bestCodeBoxes(SHOWN, [role, purpose])).eql([purpose]);
  });

  it('should return every box tied for best and none that cannot be a code box', () => {
    const one = box({ autocomplete: 'one-time-code' });
    const two = box({ autocomplete: 'one-time-code' });
    const zip = box({ name: 'zipcode', inputmode: 'numeric', maxlength: '5' });
    should(bestCodeBoxes(SHOWN, [one, two, zip])).eql([one, two]);
    should(bestCodeBoxes(SHOWN, [zip])).eql([]);
    should(codeBoxScore(SHOWN, { tag: 'input', type: 'password', autocomplete: 'one-time-code' })).equal(undefined);
  });
});
