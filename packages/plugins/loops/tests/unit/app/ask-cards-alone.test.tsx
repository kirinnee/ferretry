import { afterEach, describe, expect, test } from 'bun:test';
import { viewerMoment } from '@ferretry/app';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { aloneAskKey } from '../../../contract/ask-keys.ts';
import { loopsAskRenderer } from '../../../app/features/ask-cards/renderer.tsx';
import { DIGEST, fakeClient, flush, press, refused, watchRow } from './ask-cards-rig.ts';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const WATCH = 'GET /v1/watches/:task';
const STOP = 'POST /v1/watches/:task/stop';

const draw = async (client: ReturnType<typeof fakeClient>['client']) => {
  const Card = loopsAskRenderer(client);
  mounted = await mount(
    <Card value={{ raiseKey: aloneAskKey('F12', 1), subject: 'A watch started: The oak stands' }} />,
  );
  await flush();
  return mounted.container;
};

describe('the quiet line of a watch its ferret started for itself', () => {
  test('says what it looks at, how often and until when, with one button: Stop', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ approval: 'approved', startedAlone: true }) });
    const root = await draw(client);
    const line = root.querySelector('[data-alone-line]')?.textContent ?? '';
    for (const part of [
      'started on its own',
      './check-oak.sh --quiet',
      'every 5 minutes',
      viewerMoment('2026-12-24T18:00:00Z'),
    ])
      expect(line).toContain(part);
    expect([...root.querySelectorAll('button')].map(each => each.textContent)).toEqual(['Stop']);
  });

  test('a watch that reads GitHub says it reads, not that it runs', async () => {
    for (const [state, said] of [
      ['active', 'it reads on GitHub pine/ridge#4'],
      ['stopped', 'it read on GitHub pine/ridge#4'],
    ] as const) {
      const row = watchRow({ approval: 'approved', startedAlone: true, state }, 'pine/ridge#4');
      const spec = { ...row.spec, probe: { ...row.spec.probe, kind: 'github' }, rules: [{ kind: 'changed' as const }] };
      const { client } = fakeClient({ [WATCH]: () => ({ ...row, spec }) });
      const line = (await draw(client)).querySelector('[data-alone-line]')?.textContent ?? '';
      expect(line).toContain(said);
      expect(line).not.toContain('it runs');
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('a watch that only looks says it reads the file or the page, not that it runs', async () => {
    for (const [kind, target, said] of [
      ['file', 'logs/shop.txt', 'it reads the file logs/shop.txt'],
      ['http', 'https://example.com/shop', 'it reads the page https://example.com/shop'],
    ] as const) {
      const row = watchRow({ approval: 'approved', startedAlone: true }, target);
      const spec = { ...row.spec, probe: { ...row.spec.probe, kind }, rules: [{ kind: 'changed' as const }] };
      const { client } = fakeClient({ [WATCH]: () => ({ ...row, spec }) });
      expect((await draw(client)).querySelector('[data-alone-line]')?.textContent).toContain(said);
      await mounted?.unmount();
      mounted = null;
    }
  });

  test('Stop stops exactly the start that was shown (its digest), and the card reads again', async () => {
    let state = 'active';
    const { client, sent } = fakeClient({
      [WATCH]: () => watchRow({ approval: 'approved', startedAlone: true, state }),
      [STOP]: () => {
        state = 'stopped';
        return {};
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-stop]');
    await flush();
    expect(sent(STOP)[0]?.init).toEqual({ params: { task: 'F12' }, body: { digest: DIGEST } });
    expect(root.querySelector('[data-settled]')?.textContent).toBe('This watch was stopped. Nothing runs.');
    expect(root.querySelector('[data-alone-line]')?.textContent).toContain('it ran ');
    expect(root.querySelector('button')).toBeNull();
  });

  test('a watch whose yes was taken back says that you are asked now, with no button', async () => {
    const { client } = fakeClient({ [WATCH]: () => watchRow({ approval: 'pending' }) });
    const root = await draw(client);
    expect(root.querySelector('[data-settled]')?.textContent).toContain('you are asked about it now');
    expect(root.querySelector('button')).toBeNull();
  });

  test('a refused stop is said in words and the button stays', async () => {
    const { client } = fakeClient({
      [WATCH]: () => watchRow({ approval: 'approved', startedAlone: true }),
      [STOP]: () => {
        throw refused(409, 'the watch changed since you read it: read it again');
      },
    });
    const root = await draw(client);
    await press(root, '[data-ask-stop]');
    await flush();
    expect(root.querySelector('[data-refused]')?.textContent).toContain('changed');
    expect(root.querySelector('[data-ask-stop]')).not.toBeNull();
  });
});
