import { afterEach, describe, expect, it } from 'bun:test';
import { MovePage } from '../../../../app/features/move/move-page.tsx';
import { type Call, scripted } from '../support/client.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { keepsAnswers } from '@ferretry/app/testing';
import { chosenAccount, fakeSlot } from './slot.tsx';
import { summaryOf } from './support.ts';

let live: Mounted | undefined;
afterEach(async () => {
  await live?.unmount();
  live = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const FERRET = summaryOf({
  id: 'f-1',
  harness: 'claude-code',
  runtime: 'claude-default',
  model: 'claude-opus-5',
  state: 'idle',
});
const text = (root: HTMLElement): string => root.textContent ?? '';
const control = (root: HTMLElement, label: string): HTMLButtonElement =>
  must(
    [...root.querySelectorAll('button')].find(node => (node.textContent ?? '').includes(label)),
    `the ${label} button`,
  );
const click = async (node: HTMLElement): Promise<void> => {
  await interact(() => node.click());
  await settle();
};

const show = async (routes: Parameters<typeof scripted>[0], calls: Call[] = [], kept?: object) => {
  let closes = 0;
  const client = scripted(routes, calls);
  if (kept !== undefined) await keepsAnswers(client)('GET /v1/ferrets/:ferretId', { ferretId: 'f-1' }, kept);
  live = await mount(
    <MovePage
      client={client}
      ferret="f-1"
      onClose={() => {
        closes += 1;
      }}
      slot={fakeSlot([chosenAccount('claude-b', 'claude-code'), chosenAccount('codex-a', 'codex')])}
    />,
  );
  await settle();
  return { root: live.container, closes: () => closes };
};

describe('MovePage', () => {
  it('reads the ferret by id and offers its login move without conversion controls', async () => {
    const calls: Call[] = [];
    const { root } = await show({ 'GET /v1/ferrets/:ferretId': FERRET }, calls);
    expect(calls[0]).toMatchObject({ route: 'GET /v1/ferrets/:ferretId', params: { ferretId: 'f-1' } });
    expect(text(root)).toContain('Move Hadi to another login');
    expect(root.querySelector('form')).not.toBeNull();
    expect(root.querySelector('[data-move-mode]')).toBeNull();
    expect(text(root)).not.toContain('Move to Codex');
  });

  /** Presses Move for claude-b. */
  const pressMove = async (root: HTMLElement): Promise<void> => {
    await click(must(root.querySelector<HTMLElement>('[data-account="claude-b"]'), 'account'));
    await interact(() =>
      must(root.querySelector('form'), 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    await settle();
  };
  const moves = (calls: readonly Call[]): number => calls.filter(call => call.route.startsWith('POST')).length;

  it('stands on what this device kept before the machine answers, and a move waits for that answer', async () => {
    const calls: Call[] = [];
    const answer = Promise.withResolvers<object>();
    const { root } = await show(
      { 'GET /v1/ferrets/:ferretId': () => answer.promise, 'POST /v1/ferrets/:ferretId/move': FERRET },
      calls,
      FERRET,
    );
    expect(text(root)).toContain('Move Hadi to another login');
    await pressMove(root);
    expect(moves(calls)).toBe(0);
    answer.resolve(FERRET);
    await settle();
    expect(moves(calls)).toBe(1);
  });

  it('sends no move read off what was kept when the ferret is on another login by now', async () => {
    const calls: Call[] = [];
    const answer = Promise.withResolvers<object>();
    const { root } = await show(
      { 'GET /v1/ferrets/:ferretId': () => answer.promise, 'POST /v1/ferrets/:ferretId/move': FERRET },
      calls,
      { ...FERRET, model: 'claude-old' },
    );
    await pressMove(root);
    answer.resolve(FERRET);
    await settle();
    expect(moves(calls)).toBe(0);
    expect(text(root)).toContain('This ferret has changed meanwhile.');
  });

  it('begins the form again with the model the ferret has now, and sends that one when only the login was chosen', async () => {
    const calls: Call[] = [];
    const answer = Promise.withResolvers<object>();
    const { root } = await show(
      { 'GET /v1/ferrets/:ferretId': () => answer.promise, 'POST /v1/ferrets/:ferretId/move': FERRET },
      calls,
      { ...FERRET, model: 'claude-old' },
    );
    answer.resolve(FERRET);
    await settle();
    expect(root.querySelector('[data-move-changed]')).not.toBeNull();
    await pressMove(root);
    const sent = calls.find(call => call.route.startsWith('POST'));
    expect(JSON.stringify(sent?.body)).not.toContain('claude-old');
    expect(moves(calls)).toBe(1);
  });

  it('keeps what stood when the machine cannot be asked again, and says so; a device refused sees nothing of it', async () => {
    const lost = await show(
      {
        'GET /v1/ferrets/:ferretId': () => {
          throw new Error('the daemon is unreachable');
        },
      },
      [],
      FERRET,
    );
    expect(text(must(lost.root.querySelector('[data-move-old]'), 'the note'))).toContain('the daemon is unreachable');
    expect(text(lost.root)).toContain('Move Hadi to another login');
    await live?.unmount();
    const refused = await show(
      {
        'GET /v1/ferrets/:ferretId': () => {
          throw Object.assign(new Error('not for this device'), { status: 403, code: 'grant_not_granted' });
        },
      },
      [],
      FERRET,
    );
    expect(refused.root.querySelector('[data-move-failed]')).not.toBeNull();
    expect(text(refused.root)).not.toContain('Hadi');
  });

  it('says a failed read, and reads again on Try again', async () => {
    let attempts = 0;
    const { root } = await show({
      'GET /v1/ferrets/:ferretId': () => {
        attempts += 1;
        if (attempts === 1) throw new Error('the daemon is unreachable');
        return FERRET;
      },
    });
    expect(text(must(root.querySelector('[data-move-failed]'), 'failure'))).toContain('the daemon is unreachable');
    await click(control(root, 'Try again'));
    expect(text(root)).toContain('Move Hadi to another login');
  });

  it('moves onto another account of its CLI and shows the done line, then goes back to the ferret', async () => {
    const calls: Call[] = [];
    const { root, closes } = await show(
      {
        'GET /v1/ferrets/:ferretId': FERRET,
        'POST /v1/ferrets/:ferretId/move': summaryOf({ id: 'f-1', runtime: 'claude-b' }),
      },
      calls,
    );
    await click(must(root.querySelector<HTMLElement>('[data-account="claude-b"]'), 'account'));
    await interact(() =>
      must(root.querySelector('form'), 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    await settle();
    expect(calls.at(-1)).toMatchObject({
      route: 'POST /v1/ferrets/:ferretId/move',
      params: { ferretId: 'f-1' },
      body: { agent: 'claude-b', model: 'claude-opus-5', allowContextDowngrade: false, forceInflight: false },
    });
    expect(text(must(root.querySelector('[data-move-done]'), 'done')).includes('Moved to claude-b.')).toBe(true);
    await click(must(root.querySelector<HTMLElement>('[data-move-open]'), 'back'));
    expect(closes()).toBe(1);
  });

  it('shows the daemon’s own sentence for a refused move, and the ferret is left as it was', async () => {
    const forbidden = Object.assign(new Error('this device may not move ferrets'), { status: 403, code: 'forbidden' });
    const { root } = await show({
      'GET /v1/ferrets/:ferretId': FERRET,
      'POST /v1/ferrets/:ferretId/move': forbidden,
    });
    await click(must(root.querySelector<HTMLElement>('[data-account="claude-b"]'), 'account'));
    await interact(() =>
      must(root.querySelector('form'), 'form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
    await settle();
    expect(text(root)).toContain('this device may not move ferrets');
    expect(root.querySelector('[data-move-done]')).toBeNull();
  });
});
