import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { RegistryItemRow, type RegistryItemRowProps } from '../../../../app/features/registries/registry-item-row.tsx';
import { type RegistryRowsHost, useRegistryRows } from '../../../../app/features/registries/registry-row-tools.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { memberView } from '../support/registry-sharing.ts';
import {
  addedAnswer,
  REGISTRY,
  ITEM,
  itemPreview,
  ownedRegistry,
  sharedItem,
  TOKEN,
} from '../support/registry-views.ts';
import { byText, click, settle } from '../support/dom-form.ts';
import { healthOf } from '../support/health.ts';
import { interact, mount, must } from '@ferretry/app/testing';
import { choose as chooseOption, labelsOf, shownBy } from '../support/select-box.ts';
import { installManualClock, type ManualClock } from '../support/manual-clock.ts';

beforeEach(() => {
  document.body.replaceChildren();
});

let clock: ManualClock | null = null;
afterEach(() => {
  clock?.restore();
  clock = null;
});

const SKILL = '/home/k/.claude/skills/pdf-tools/SKILL.md';
const SECOND = `cat_${'d'.repeat(22)}` as const;
const source = { kind: 'skill', skill: SKILL } as const;
const scope = { label: 'User', title: 'A skill of yours', tone: 'muted' } as const;
const NAMED = daemonConnection({
  daemonId: 'alpha',
  daemonName: 'kirin-box',
});
const UNNAMED = daemonConnection({ daemonId: 'alpha' });
const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const QUICK = '/v1/registry-items/quick-add';
const UNDO = '/v1/registry-items/quick-add/undo';
const BOTH = ['registries.items.1', 'registries.quick-add.1'];

function Row({
  host,
  overrides,
}: {
  readonly host: RegistryRowsHost;
  readonly overrides?: Partial<RegistryItemRowProps>;
}) {
  const read = useRegistryRows(host);
  return (
    <RegistryItemRow
      host={host}
      read={read}
      kind="skill"
      itemName="pdf-tools"
      label="/pdf-tools"
      source={source}
      scope={scope}
      {...overrides}
    />
  );
}

interface Setup {
  readonly registries?: ReturnType<typeof ownedRegistry>[];
  readonly defaultRegistryId?: string;
  readonly features?: string[] | null;
  readonly connection?: typeof NAMED;
  readonly more?: Parameters<typeof fakeClient>[0];
}

async function show(setup: Setup = {}) {
  const registries = setup.registries ?? [ownedRegistry({ role: 'default' })];
  const fake = fakeClient({
    'GET /v1/registry-installs': () => ({ installs: [] }),
    'GET /v1/registries': () => ({
      registries,
      ...(setup.defaultRegistryId === undefined ? {} : { defaultRegistryId: setup.defaultRegistryId }),
    }),
    'GET /v1/registry-members': () => ({ members: [memberView()] }),
    'GET /v1/health': () => {
      if (setup.features === null) throw new Error('offline');
      return healthOf('1.0.0', setup.features ?? BOTH);
    },
    ...setup.more,
  });
  const host = { connection: setup.connection ?? NAMED, createClient: fake.factory };
  const view = await mount(<Row host={host} />);
  await settle();
  return { fake, view };
}

/** Lets promise chains finish without a timer, which a manual clock would never fire. */
const flush = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
const advance = async (milliseconds: number): Promise<void> => {
  await interact(() => clock?.advance(milliseconds));
  await flush();
};
const step = async (): Promise<void> => {
  await (clock === null ? settle() : flush());
};
/** The one-tap Publish item, which the ⋯ menu shows while it is open. */
const publishItem = (): HTMLElement | null => document.querySelector<HTMLElement>('[data-menu-key="publish"]');
const openMore = async (): Promise<void> => {
  await click(q('[data-row-more]'));
  await step();
};
const tapAdd = async (): Promise<void> => {
  await openMore();
  await click(publishItem());
  await step();
};
const callsTo = (fake: Awaited<ReturnType<typeof show>>['fake'], path: string) =>
  fake.calls.filter(call => call.path === path);
const toastText = (): string => q('[data-registry-toast]')?.textContent ?? '';
const pickMenu = async (label: string): Promise<void> => {
  await click(q('[data-row-more]'));
  await click(byText(document, '[role="menuitem"]', label));
  await settle();
};

const added = { 'POST /v1/registry-items/quick-add': () => addedAnswer() };
const retracted = { registryId: REGISTRY, itemId: ITEM, mode: 'retracted', revision: 5, itemRemoved: false };

describe('the Publish item says where it goes', () => {
  const publishLabel = async (): Promise<string | null | undefined> => {
    await openMore();
    return publishItem()?.textContent;
  };

  it('names the default registry, or the one it will make from the machine name', async () => {
    const withDefault = await show();
    expect(await publishLabel()).toBe('Publish in Team skills');
    await withDefault.view.unmount();
    document.body.replaceChildren();
    const none = await show({ registries: [] });
    expect(await publishLabel()).toBe('Publish in a new registry, kirin-box’s skills');
    await none.view.unmount();
    document.body.replaceChildren();
    const anonymous = await show({ registries: [], connection: UNNAMED });
    expect(await publishLabel()).toBe('Publish in a new registry, My skills');
    await anonymous.view.unmount();
  });

  it('finds the default by the id the list names', async () => {
    const { view } = await show({ registries: [ownedRegistry()], defaultRegistryId: REGISTRY });
    expect(await publishLabel()).toBe('Publish in Team skills');
    await view.unmount();
  });
});

describe('one tap', () => {
  it('adds, says where, and offers Undo for ten seconds', async () => {
    const { fake, view } = await show({ more: added });
    clock = installManualClock();
    await tapAdd();
    expect(callsTo(fake, QUICK)[0]?.body).toEqual({ source });
    expect(toastText()).toContain('Published in Team skills');
    expect(q('[data-registry-toast-undo]')?.getAttribute('aria-label')).toBe('Undo: Published in Team skills');
    expect(q('[data-registry-toast-count]')?.textContent).toBe('10s');
    expect(q('[data-registry-sheet="add"]')).toBeNull();
    await advance(4000);
    expect(q('[data-registry-toast-count]')?.textContent).toBe('6s');
    await advance(6000);
    expect(q('[data-registry-toast]')).toBeNull();
    await view.unmount();
  });

  it('sends one request when Publish is picked again while the first is still going', async () => {
    let release: (() => void) | undefined;
    const { fake, view } = await show({
      more: {
        'POST /v1/registry-items/quick-add': async () => {
          await new Promise<void>(resolve => (release = resolve));
          return addedAnswer();
        },
      },
    });
    await tapAdd();
    await tapAdd();
    release?.();
    await settle();
    expect(callsTo(fake, QUICK)).toHaveLength(1);
    await view.unmount();
  });

  it('says it is already there, naming the registry, or "your default registry" for one it cannot name', async () => {
    const known = await show({
      more: {
        'POST /v1/registry-items/quick-add': () => ({
          outcome: 'already',
          registryId: REGISTRY,
          itemId: ITEM,
          itemVersion: 2,
        }),
      },
    });
    await tapAdd();
    expect(toastText()).toBe('Already in Team skills');
    expect(q('[data-registry-toast-undo]')).toBeNull();
    await known.view.unmount();
    document.body.replaceChildren();
    const unknown = await show({
      more: {
        'POST /v1/registry-items/quick-add': () => ({
          outcome: 'already',
          registryId: SECOND,
          itemId: ITEM,
          itemVersion: 2,
        }),
      },
    });
    await tapAdd();
    expect(toastText()).toBe('Already in your default registry');
    await unknown.view.unmount();
  });

  it('drops the "already" note after four seconds', async () => {
    const { view } = await show({
      more: {
        'POST /v1/registry-items/quick-add': () => ({
          outcome: 'already',
          registryId: REGISTRY,
          itemId: ITEM,
          itemVersion: 2,
        }),
      },
    });
    clock = installManualClock();
    await tapAdd();
    await advance(3900);
    expect(q('[data-registry-toast]')).not.toBeNull();
    await advance(200);
    expect(q('[data-registry-toast]')).toBeNull();
    await view.unmount();
  });

  it('opens the review with the default selected when the tap must stop for a person', async () => {
    const { registryId: _drop, ...preview } = itemPreview({
      warnings: [{ code: 'carries-scripts', text: 'It carries a script.' }],
    });
    const { fake, view } = await show({
      registries: [ownedRegistry({ id: SECOND, name: 'Other' }), ownedRegistry({ role: 'default' })],
      more: {
        'POST /v1/registry-items/quick-add': () => ({ outcome: 'review', reasons: ['warnings'], preview }),
        [`POST /v1/registries/${REGISTRY}/items`]: () => ({
          registryId: REGISTRY,
          itemId: ITEM,
          itemVersion: 3,
          digest: preview.digest,
          revision: 6,
          item: ownedRegistry().items[0],
        }),
      },
    });
    await tapAdd();
    expect(q('[data-registry-notice]')?.textContent).toBe('It has something to read first.');
    expect(q('[data-registry-preview-block]')?.textContent).toContain('It carries a script.');
    expect(shownBy(must(q('[data-registry-picker]'), 'the registry box'))).toStartWith('Team skills');
    expect(q('[data-registry-preview]')?.textContent).toBe('Read again');
    await click(q('[data-registry-add]'));
    expect(callsTo(fake, `/v1/registries/${REGISTRY}/items`)[0]?.body).toEqual({ source, digest: preview.digest });
    expect(q('[data-registry-landed]')?.textContent).toContain('Saved to Team skills');
    await view.unmount();
  });

  it('keeps the review when the person picks another registry', async () => {
    const { registryId: _drop, ...preview } = itemPreview();
    const { view } = await show({
      registries: [ownedRegistry({ role: 'default' }), ownedRegistry({ id: SECOND, name: 'Other' })],
      more: { 'POST /v1/registry-items/quick-add': () => ({ outcome: 'review', reasons: ['problems'], preview }) },
    });
    await tapAdd();
    await chooseOption(must(q('[data-registry-picker]'), 'the registry box'), 'Other · 1 item');
    expect(q('[data-registry-preview-block]')).not.toBeNull();
    expect(q('[data-registry-notice]')).toBeNull();
    await view.unmount();
  });

  it('offers a new registry named for the machine when there is no default, and makes it the default', async () => {
    const { registryId: _drop, ...preview } = itemPreview();
    const made = ownedRegistry({ name: 'kirin-box’s skills', items: [] });
    const { fake, view } = await show({
      registries: [],
      more: {
        'POST /v1/registry-items/quick-add': () => ({ outcome: 'review', reasons: ['needs-summary'], preview }),
        'POST /v1/registries': () => made,
        [`PATCH /v1/registries/${REGISTRY}`]: () => ownedRegistry({ role: 'default' }),
        [`POST /v1/registries/${REGISTRY}/items`]: () => ({
          registryId: REGISTRY,
          itemId: ITEM,
          itemVersion: 1,
          digest: preview.digest,
          revision: 1,
          item: ownedRegistry().items[0],
        }),
      },
    });
    await tapAdd();
    expect((q('[data-registry-new-name]') as HTMLInputElement).value).toBe('kirin-box’s skills');
    expect(q('[data-registry-notice]')?.textContent).toContain('one-line summary');
    await click(q('[data-registry-add]'));
    expect(callsTo(fake, '/v1/registries').filter(call => call.method === 'POST')[0]?.body).toEqual({
      name: 'kirin-box’s skills',
    });
    expect(callsTo(fake, `/v1/registries/${REGISTRY}`).find(call => call.method === 'PATCH')?.body).toEqual({
      role: 'default',
    });
    expect(q('[data-registry-landed]')).not.toBeNull();
    await view.unmount();
  });

  it('still lands the item when making the new registry the default fails', async () => {
    const { registryId: _drop, ...preview } = itemPreview();
    const { view } = await show({
      registries: [],
      more: {
        'POST /v1/registry-items/quick-add': () => ({ outcome: 'review', reasons: ['warnings'], preview }),
        'POST /v1/registries': () => ownedRegistry({ items: [] }),
        [`PATCH /v1/registries/${REGISTRY}`]: () => {
          throw new DaemonCallError(500, 'internal', 'no');
        },
        [`POST /v1/registries/${REGISTRY}/items`]: () => ({
          registryId: REGISTRY,
          itemId: ITEM,
          itemVersion: 1,
          digest: preview.digest,
          revision: 1,
          item: ownedRegistry().items[0],
        }),
      },
    });
    await tapAdd();
    await click(q('[data-registry-add]'));
    expect(q('[data-registry-landed]')).not.toBeNull();
    await view.unmount();
  });

  it('opens the plain sheet with the sentence when the review has nothing to show yet', async () => {
    const { view } = await show({
      more: { 'POST /v1/registry-items/quick-add': () => ({ outcome: 'review', reasons: ['warnings'] }) },
    });
    await tapAdd();
    expect(q('[data-registry-notice]')?.textContent).toBe('It has something to read first.');
    expect(q('[data-registry-preview-block]')).toBeNull();
    await view.unmount();
  });

  it('opens the sheet with the daemon’s sentence on any refusal, including more than one source', async () => {
    for (const [code, text] of [
      ['source_ambiguous', 'Pick a registry'],
      ['registries_full', '256'],
    ] as const) {
      const { view } = await show({
        more: {
          'POST /v1/registry-items/quick-add': () => {
            throw new DaemonCallError(409, code, 'refused');
          },
        },
      });
      await tapAdd();
      expect(q('[data-registry-notice]')?.textContent).toContain(text);
      expect(q('[data-registry-toast]')).toBeNull();
      await view.unmount();
      document.body.replaceChildren();
    }
  });
});

describe('Undo', () => {
  it('takes the add back and says it left no trace', async () => {
    const { fake, view } = await show({ more: { ...added, [`POST ${UNDO}`]: () => retracted } });
    await tapAdd();
    await click(q('[data-registry-toast-undo]'));
    await settle();
    expect(callsTo(fake, UNDO)[0]?.body).toEqual({ token: TOKEN });
    expect(toastText()).toBe('Taken back. It was never in Team skills for anyone.');
    expect(q('[data-registry-toast-undo]')).toBeNull();
    await view.unmount();
  });

  it('says a withdrawal shows as withdrawn', async () => {
    const { view } = await show({ more: { ...added, [`POST ${UNDO}`]: () => ({ ...retracted, mode: 'withdrawn' }) } });
    await tapAdd();
    await click(q('[data-registry-toast-undo]'));
    await settle();
    expect(toastText()).toContain('Withdrawn from Team skills.');
    await view.unmount();
  });

  it('says when Undo ran out of time', async () => {
    const { view } = await show({
      more: {
        ...added,
        [`POST ${UNDO}`]: () => {
          throw new DaemonCallError(409, 'undo_expired', 'late');
        },
      },
    });
    await tapAdd();
    await click(q('[data-registry-toast-undo]'));
    await settle();
    expect(toastText()).toContain('Undo ran out of time');
    await view.unmount();
  });

  it('turns Undo off while it is working', async () => {
    let release: (() => void) | undefined;
    const { view } = await show({
      more: {
        ...added,
        [`POST ${UNDO}`]: async () => {
          await new Promise<void>(resolve => (release = resolve));
          return retracted;
        },
      },
    });
    await tapAdd();
    await click(q('[data-registry-toast-undo]'));
    expect((q('[data-registry-toast-undo]') as HTMLButtonElement).disabled).toBe(true);
    release?.();
    await settle();
    expect(toastText()).toContain('Taken back');
    await view.unmount();
  });
});

describe('Publish in another registry…', () => {
  const second = ownedRegistry({ id: SECOND, name: 'Other', items: [] });
  const existingHandlers = (item = sharedItem()) => ({
    'GET /v1/registry-items': () => ({ publisher: `fy_daemon_${'q3Xk'.repeat(10)}Xkq`, items: [item] }),
  });
  const preview = itemPreview({ registryId: SECOND, version: 2 });
  const landed = {
    registryId: SECOND,
    itemId: ITEM,
    itemVersion: 2,
    digest: preview.digest,
    revision: 2,
    item: ownedRegistry().items[0],
  };

  it('reviews the frozen version, leaves out registries that already list it, and adds that version', async () => {
    const { fake, view } = await show({
      registries: [ownedRegistry({ role: 'default' }), second],
      more: {
        ...existingHandlers(),
        [`POST /v1/registries/${SECOND}/items/preview`]: () => preview,
        [`POST /v1/registries/${SECOND}/items`]: () => landed,
      },
    });
    await pickMenu('Publish in another registry…');
    expect(q('[data-registry-sheet="add"]')?.textContent).toContain('Add to another registry');
    expect(await labelsOf(must(q('[data-registry-picker]'), 'the registry box'))).toEqual([
      'Other · 0 items',
      'A new registry…',
    ]);
    expect(callsTo(fake, `/v1/registries/${SECOND}/items/preview`)[0]?.body).toEqual({ itemId: ITEM });
    expect(q('[data-registry-preview-block]')?.textContent).toContain('version 2');
    expect(q('[data-registry-preview]')?.textContent).toBe('Read again');
    await click(q('[data-registry-add]'));
    expect(callsTo(fake, `/v1/registries/${SECOND}/items`)[0]?.body).toEqual({ itemId: ITEM, version: 2 });
    expect(q('[data-registry-landed]')?.textContent).toContain('Saved to Other');
    await view.unmount();
  });

  it('shows what the item is now, with a sentence, when it moved on since it was read', async () => {
    let adds = 0;
    const { view } = await show({
      registries: [ownedRegistry({ role: 'default' }), second],
      more: {
        ...existingHandlers(),
        [`POST /v1/registries/${SECOND}/items/preview`]: () => ({ ...preview, version: 3 }),
        [`POST /v1/registries/${SECOND}/items`]: () => {
          adds += 1;
          throw new DaemonCallError(409, 'current_changed', 'moved');
        },
      },
    });
    await pickMenu('Publish in another registry…');
    await click(q('[data-registry-add]'));
    expect(adds).toBe(1);
    expect(q('[data-registry-notice]')?.textContent).toBeTruthy();
    expect(q('[data-registry-preview-block]')?.textContent).toContain('version 3');
    await view.unmount();
  });

  it('says so when the re-read fails too', async () => {
    let previews = 0;
    const { view } = await show({
      registries: [ownedRegistry({ role: 'default' }), second],
      more: {
        ...existingHandlers(),
        [`POST /v1/registries/${SECOND}/items/preview`]: () => {
          previews += 1;
          if (previews > 1) throw new DaemonCallError(404, 'item_not_found', 'gone');
          return preview;
        },
        [`POST /v1/registries/${SECOND}/items`]: () => {
          throw new DaemonCallError(409, 'current_changed', 'moved');
        },
      },
    });
    await pickMenu('Publish in another registry…');
    await click(q('[data-registry-add]'));
    expect(q('[data-registry-preview-block]')).toBeNull();
    expect(q('[data-registry-sheet="add"]')?.textContent).toContain('Preview');
    await view.unmount();
  });

  it('offers a new registry when every registry already lists it', async () => {
    const { view } = await show({
      registries: [ownedRegistry({ role: 'default' })],
      more: existingHandlers(),
    });
    await pickMenu('Publish in another registry…');
    expect(q('[data-registry-sheet="add"]')?.textContent).toContain('It is in all your registries already.');
    expect(q('[data-registry-picker]')).toBeNull();
    expect(q('[data-registry-new-name]')).not.toBeNull();
    await view.unmount();
  });

  it('opens the plain sheet when the machine does not know the item', async () => {
    const unknown = await show({
      more: existingHandlers(sharedItem({ source: { kind: 'skill', path: '/elsewhere/SKILL.md' }, name: 'other' })),
    });
    await pickMenu('Publish in another registry…');
    expect(q('[data-registry-sheet="add"]')?.textContent).toContain('Add to registry');
    expect(q('[data-registry-sheet="add"]')?.textContent).not.toContain('another');
    await unknown.view.unmount();
  });

  it('says why when the item table cannot be read', async () => {
    const { view } = await show({
      more: {
        'GET /v1/registry-items': () => {
          throw new DaemonCallError(409, 'items_full', 'no');
        },
      },
    });
    await pickMenu('Publish in another registry…');
    expect(q('[data-registry-sheet="add"]')).toBeNull();
    expect(document.body.textContent).toContain('shared items');
    await view.unmount();
  });
});
