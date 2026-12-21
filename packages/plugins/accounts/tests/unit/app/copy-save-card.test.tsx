import { afterEach, describe, expect, it } from 'bun:test';
import { COPY_SAVE_WORDS, CopySaveCard } from '../../../app/features/sign-in-approval/copy-save-card.tsx';
import { CopySaveHost } from '../../../app/features/sign-in-approval/copy-save-host.tsx';
import { type CopySaveView, CopySaveViewSchema, type SaveCopyRequest } from '../../../contract/routes/index.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';
import { click, settle, typeInto } from '../../support/app/dom-form.ts';
import { pickOption } from '../../support/app/select-box.ts';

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
    choices: { accounts: [{ id: 'ACME', label: 'Acme', fields: [], revision: 'r1' }], canCreate: false },
    raisedAt: '2026-12-20T09:00:00.000Z',
    expiresAt: '2026-12-20T09:15:00.000Z',
    ...over,
  });

/** What the daemon answers once the owner's decision committed: the save with that state. */
const answered = (decision: 'save' | 'decline'): CopySaveView =>
  save({ state: decision === 'save' ? 'saved' : 'declined' });

const draw = async (
  value: CopySaveView | undefined,
  onDecide: (d: 'save' | 'decline', choice?: SaveCopyRequest) => Promise<CopySaveView> = async d => answered(d),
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
    expect(card.q('[data-copy-save-profile]')?.textContent).toBe('Profilework');
    expect(card.q('[data-copy-save-account]')?.textContent).toBe('AccountAcme');
    expect((card.q('[data-copy-save-field] input') as HTMLInputElement).value).toBe('API key');
    expect(card.q('[data-copy-save-replaces]')).toBeNull();
  });

  it('should say a new account is new, a command copy has no host, and one character is singular', async () => {
    const card = await draw(save({ account: { label: 'Stripe', isNew: true }, from: undefined, length: 1 }));
    expect(card.q('[data-copy-save-account] dt')?.textContent).toBe('New API key account');
    expect(card.q('[data-copy-save-from]')?.textContent).toBe('Copied froma command · 1 character');
  });

  it('should show the amber replace line when the field already holds a value', async () => {
    const card = await draw(
      save({
        field: { label: 'API key', replaces: true },
        choices: { accounts: [{ id: 'ACME', label: 'Acme', fields: ['API key'], revision: 'r1' }], canCreate: false },
      }),
    );
    expect(card.q('[data-copy-save-replaces]')?.textContent).toBe(COPY_SAVE_WORDS.replaces);
  });

  it('should send Save or Decline once, then say what happened, and show a refusal in words', async () => {
    const answers: string[] = [];
    const card = await draw(save(), async decision => {
      answers.push(decision);
      return answered(decision);
    });
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(answers).toEqual(['save']);
    expect(card.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.saved);

    const declined = await draw(save());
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

  it('should show the answer the daemon committed, not the button this card pressed', async () => {
    const lost = await draw(save(), async () => save({ state: 'saved' }));
    await click(lost.q('[data-copy-save-decline]') as HTMLElement);
    await settle();
    expect(lost.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.saved);
    const opposite = await draw(save(), async () => save({ state: 'declined' }));
    await click(opposite.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(opposite.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.declined);
    const expired = await draw(save(), async () => save({ state: 'expired' }));
    await click(expired.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(expired.q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
  });

  it('should not let an existing account be saved onto without the account and revision to name back', async () => {
    const blind = await draw(
      save({ account: { label: 'an account', isNew: false }, choices: { accounts: [], canCreate: false } }),
    );
    expect((blind.q('[data-copy-save-save]') as HTMLButtonElement).disabled).toBe(true);
    const fresh = await draw(
      save({ account: { label: 'a.com', isNew: true }, choices: { accounts: [], canCreate: true } }),
    );
    expect((fresh.q('[data-copy-save-save]') as HTMLButtonElement).disabled).toBe(false);
  });

  it('should say a save that is gone or already answered is no longer waiting', async () => {
    expect((await draw(undefined)).q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
    expect((await draw(save({ state: 'saved' }))).q('[data-copy-save-state]')?.textContent).toBe(COPY_SAVE_WORDS.gone);
  });
});

describe('the owner picks the account', () => {
  const picker = (over: Record<string, unknown> = {}) =>
    save({
      choices: {
        accounts: [
          { id: 'ACME', label: 'Acme', fields: [], revision: 'r1' },
          { id: 'BETA', label: 'Beta', fields: ['API key'], revision: 'r1' },
        ],
        canCreate: true,
      },
      ...over,
    });
  const pick = async (card: Awaited<ReturnType<typeof draw>>, words: string) =>
    await pickOption(card.view.container, 'Save on', words);
  const type = async (input: HTMLInputElement, value: string) => await typeInto(input, value);

  it('should send {} when the owner keeps what the ferret suggested', async () => {
    const sent: (SaveCopyRequest | undefined)[] = [];
    const card = await draw(picker(), async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    expect(card.q('[data-copy-save-account] [role="combobox"]')).not.toBeNull();
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(sent).toEqual([{ account: 'ACME', seen: 'r1' }]);
  });

  it('should send the account the owner picked, and warn when its field already holds a value', async () => {
    const sent: (SaveCopyRequest | undefined)[] = [];
    const card = await draw(picker(), async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    await pick(card, 'Beta');
    expect(card.q('[data-copy-save-replaces]')?.textContent).toBe(COPY_SAVE_WORDS.replaces);
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(sent).toEqual([{ account: 'BETA', seen: 'r1' }]);
  });

  it('should send a new account with its name, and the field label the owner typed', async () => {
    const sent: (SaveCopyRequest | undefined)[] = [];
    const card = await draw(picker(), async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    await pick(card, 'New API key account');
    expect((card.q('[data-copy-save-new-name] input') as HTMLInputElement).value).toBe('dashboard.stripe.com');
    await type(card.q('[data-copy-save-new-name] input') as HTMLInputElement, 'Stripe live');
    await type(card.q('[data-copy-save-field] input') as HTMLInputElement, 'Secret key');
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(sent).toEqual([{ account: 'new', field: 'Secret key', name: 'Stripe live' }]);
  });

  it('should not send Decline with a choice, and should not let Save go with an empty field', async () => {
    const sent: (SaveCopyRequest | undefined)[] = [];
    const card = await draw(picker(), async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    await type(card.q('[data-copy-save-field] input') as HTMLInputElement, '  ');
    expect((card.q('[data-copy-save-save]') as HTMLButtonElement).disabled).toBe(true);
    await click(card.q('[data-copy-save-decline]') as HTMLElement);
    await settle();
    expect(sent).toEqual([undefined]);
  });
});

describe('the overwrite warning and the name', () => {
  it('should warn against a PLAIN field the account holds, with no picker, as the label changes', async () => {
    const only = save({
      choices: { accounts: [{ id: 'ACME', label: 'Acme', fields: ['Region'], revision: 'r7' }], canCreate: false },
    });
    const sent: (SaveCopyRequest | undefined)[] = [];
    const card = await draw(only, async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    expect(card.q('[data-copy-save-replaces]')).toBeNull();
    await typeInto(card.q('[data-copy-save-field] input') as HTMLInputElement, 'region');
    expect(card.q('[data-copy-save-replaces]')?.textContent).toBe(COPY_SAVE_WORDS.replaces);
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(sent).toEqual([{ account: 'ACME', field: 'region', seen: 'r7' }]);
  });

  it('should let the owner rename the only destination, a new account', async () => {
    const sent: (SaveCopyRequest | undefined)[] = [];
    const fresh = save({
      account: { label: 'dashboard.stripe.com', isNew: true },
      choices: { accounts: [], canCreate: true },
    });
    const card = await draw(fresh, async (decision, choice) => {
      sent.push(choice);
      return answered(decision);
    });
    await typeInto(card.q('[data-copy-save-new-name] input') as HTMLInputElement, 'Stripe live');
    await click(card.q('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(sent).toEqual([{ name: 'Stripe live' }]);
  });
});

describe('the save-to-account host', () => {
  it('should read the card again when Save is refused', async () => {
    const reads: string[] = [];
    const client = {
      call: async (key: string) => {
        reads.push(key);
        if (key.startsWith('POST')) throw new Error('that account changed since the card was drawn');
        return save();
      },
    } as never;
    const view = await mount(<CopySaveHost client={client} saveId={ID} />);
    mounted.push(view);
    await settle();
    await click(view.container.querySelector('[data-copy-save-save]') as HTMLElement);
    await settle();
    expect(reads).toEqual([
      'GET /v1/copy-saves/:saveId',
      'POST /v1/copy-saves/:saveId/save',
      'GET /v1/copy-saves/:saveId',
    ]);
    expect(view.container.querySelector('[data-copy-save-refused]')?.textContent).toContain('changed');
  });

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
