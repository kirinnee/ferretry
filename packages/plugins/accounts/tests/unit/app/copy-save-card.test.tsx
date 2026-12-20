import { afterEach, describe, expect, it } from 'bun:test';
import { COPY_SAVE_WORDS, CopySaveCard } from '../../../app/features/sign-in-approval/copy-save-card.tsx';
import { CopySaveHost } from '../../../app/features/sign-in-approval/copy-save-host.tsx';
import { type CopySaveView, CopySaveViewSchema } from '../../../contract/routes/index.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const ID = 'cs_000000000000000000000001';
const save = (over: Record<string, unknown> = {}): CopySaveView =>
  CopySaveViewSchema.parse({
    id: ID,
    ferret: 'f1',
    handle: 'key',
    state: 'pending',
    from: 'dashboard.stripe.com',
    length: 24,
    account: { id: 'ACME', label: 'Acme', isNew: false },
    field: { label: 'API key', replaces: false },
    profile: 'work',
    raisedAt: '2026-12-20T09:00:00.000Z',
    expiresAt: '2026-12-20T09:15:00.000Z',
    ...over,
  });

const draw = async (
  value: CopySaveView | undefined,
  onDecide: (d: 'save' | 'decline') => Promise<void> = async () => undefined,
) => {
  const view = await mount(<CopySaveCard onDecide={onDecide} save={value} />);
  mounted.push(view);
  const q = (selector: string) => view.container.querySelector<HTMLElement>(selector);
  return { view, q, text: () => view.container.textContent ?? '' };
};

describe('the save-to-account card', () => {
  it('should name the source host, the length, the account with its profile and the field, from the daemon only', async () => {
    const card = await draw(save());
    expect(card.q('[data-copy-save-from]')?.textContent).toBe('Copied fromdashboard.stripe.com · 24 characters');
    expect(card.q('[data-copy-save-account]')?.textContent).toBe('AccountAcme · work');
    expect(card.q('[data-copy-save-field]')?.textContent).toBe('Saved asAPI key');
    expect(card.q('[data-copy-save-replaces]')).toBeNull();
  });

  it('should say a new account is new, a command copy has no host, and one character is singular', async () => {
    const card = await draw(save({ account: { label: 'Stripe', isNew: true }, from: undefined, length: 1 }));
    expect(card.q('[data-copy-save-account] dt')?.textContent).toBe('New API key account');
    expect(card.q('[data-copy-save-from]')?.textContent).toBe('Copied froma command · 1 character');
  });

  it('should show the amber replace line when the field already holds a value', async () => {
    const card = await draw(save({ field: { label: 'API key', replaces: true } }));
    expect(card.q('[data-copy-save-replaces]')?.textContent).toBe(COPY_SAVE_WORDS.replaces);
  });

  it('should send Save or Decline once, then say what happened, and show a refusal in words', async () => {
    const answers: string[] = [];
    const card = await draw(save(), async decision => {
      answers.push(decision);
    });
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(answers).toEqual(['save']);
    expect(card.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.saved);

    const declined = await draw(save(), async () => undefined);
    await click(declined.q('[data-copy-save-decline]') as HTMLElement);
    await settle();
    expect(declined.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.declined);

    const refused = await draw(save(), async () => {
      throw new Error('the account changed');
    });
    await click(refused.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(refused.q('[data-copy-save-refused]')?.textContent).toBe('the account changed');
    expect(refused.q('[data-copy-save-save]')).not.toBeNull();
  });

  it('should say a save that is gone or already answered is no longer waiting', async () => {
    expect((await draw(undefined)).q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
    expect((await draw(save({ state: 'saved' }))).q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
  });
});

describe('the save-to-account host', () => {
  const clientOf = (answers: Record<string, unknown>, calls: string[]) =>
    ({
      call: async (key: string) => {
        calls.push(key);
        if (!(key in answers)) throw new Error('refused');
        return answers[key];
      },
    }) as never;

  it('should read the save by its id, draw it, and send Save then finish', async () => {
    const calls: string[] = [];
    let done = 0;
    const client = clientOf(
      { 'GET /v1/copy-saves/:saveId': save(), 'POST /v1/copy-saves/:saveId/save': save({ state: 'saved' }) },
      calls,
    );
    const view = await mount(<CopySaveHost client={client} onDone={() => (done += 1)} saveId={ID} />);
    mounted.push(view);
    await settle();
    await click(view.container.querySelector('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(calls).toEqual(['GET /v1/copy-saves/:saveId', 'POST /v1/copy-saves/:saveId/save']);
    expect(done).toBe(1);
  });

  it('should send Decline, and draw "no longer waiting" when the daemon does not know the save', async () => {
    const calls: string[] = [];
    const client = clientOf(
      { 'GET /v1/copy-saves/:saveId': save(), 'POST /v1/copy-saves/:saveId/decline': save({ state: 'declined' }) },
      calls,
    );
    const view = await mount(<CopySaveHost client={client} saveId={ID} />);
    mounted.push(view);
    await settle();
    await click(view.container.querySelector('[data-copy-save-decline]') as HTMLElement);
    await settle();
    expect(calls.at(-1)).toBe('POST /v1/copy-saves/:saveId/decline');
    const gone = await mount(<CopySaveHost client={clientOf({}, [])} saveId={ID} />);
    mounted.push(gone);
    await settle();
    expect(gone.container.querySelector('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
  });
});
