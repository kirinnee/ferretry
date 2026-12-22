import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { SharedWithMe } from '../../../../app/features/shared/shared-with-me.tsx';
import type { ChooseInstall } from '../../../../app/features/shared/shared-item-sheet.tsx';
import {
  INSTALL,
  LEAVE_NOTE,
  LEFT_SENTENCE,
  NOTHING_SHARED,
  ONLINE_ONLY,
  PINNED_NOTE,
  REFUSED_SENTENCE,
  REFUSED_TITLE,
  STILL_REFUSED_SENTENCE,
  UNLOCK_NOTE,
} from '../../../../app/features/shared/shared-model.ts';
import { NAME_NOT_SAVED, NAME_PROBLEM, NOT_PAIRED_NOTE } from '../../../../app/features/shared/shared-screens-model.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fingerprintHead, type MemberSubscription } from '../../../../app/lib/member-keys.ts';
import { installRecord } from '../support/registry-views.ts';
import { testSubscription } from '../support/member-keys.ts';
import { byText, click, settle, typeInto } from '../support/dom-form.ts';
import { installManualClock, interact, type ManualClock, mount } from '@ferretry/app/testing';
import {
  deferred,
  failedAttempt,
  fakeMembers,
  type Members,
  okAttempt,
  refusedAttempt,
  type SharedItemFixture,
  sharedItemFixture,
} from '../support/shared-screens.ts';

let clock: ManualClock | undefined;
afterEach(() => {
  clock?.restore();
  clock = undefined;
});

/** Earlier files in the same run can leave screens behind, and the queries here read the whole document. */
beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const all = (selector: string): HTMLElement[] => [...document.querySelectorAll<HTMLElement>(selector)];
const text = (): string => document.body.textContent ?? '';

const studioId = `fy_daemon_${'q'.repeat(43)}`;
const loftId = `fy_daemon_${'r'.repeat(43)}`;

let shared: SharedItemFixture;
let studio: MemberSubscription;
let loft: MemberSubscription;
beforeAll(async () => {
  shared = await sharedItemFixture();
  studio = await testSubscription(studioId, { ownLabel: 'Studio' });
  loft = await testSubscription(loftId, { ownLabel: 'Loft', daemonName: 'loft-box' });
});

const alpha = daemonConnection({ daemonId: 'alpha' });

async function open(
  handlers: Parameters<typeof fakeMembers>[0],
  options: { machines?: boolean; chooseInstall?: ChooseInstall } = {},
) {
  const fake = fakeMembers(handlers);
  let homes = 0;
  const view = await mount(
    <SharedWithMe
      members={fake.members}
      machines={options.machines === true ? [{ connection: alpha, name: 'Studio laptop' }] : []}
      {...(options.chooseInstall === undefined ? {} : { chooseInstall: options.chooseInstall })}
      onHome={() => {
        homes += 1;
      }}
    />,
  );
  await settle();
  return { ...fake, view, homes: () => homes };
}

const browseOk = async () => okAttempt(shared.browse);
const two = (): Partial<Members> => ({ list: async () => [studio, loft], browse: browseOk });

describe('nothing shared yet', () => {
  it('says so, with the way to start, and goes back', async () => {
    const { view, homes } = await open({ list: async () => [] });
    expect(q('h1')?.textContent).toBe('Subscriptions');
    expect(q('[data-shared-empty]')?.textContent).toBe(NOTHING_SHARED);
    await click(q('[data-shared-home]'));
    expect(homes()).toBe(1);
    await view.unmount();
  });

  it('says it is reading while the list has not come', async () => {
    const gate = deferred<readonly MemberSubscription[]>();
    const { view } = await open({ list: async () => await gate.promise });
    expect(text()).toContain('Reading what is shared with you');
    gate.resolve([]);
    await settle();
    await view.unmount();
  });
});

describe('inside another page', () => {
  it('has no heading of its own and no way home when embedded', async () => {
    const fake = fakeMembers({ list: async () => [] });
    const view = await mount(<SharedWithMe embedded members={fake.members} machines={[]} onHome={() => undefined} />);
    await settle();
    expect(q('h1')).toBeNull();
    expect(q('h2')?.textContent).toBe('Subscriptions');
    expect(q('[data-shared-home]')).toBeNull();
    await view.unmount();
  });

  it('shows no way home when nobody gave it one', async () => {
    const fake = fakeMembers({ list: async () => [] });
    const view = await mount(<SharedWithMe members={fake.members} machines={[]} />);
    await settle();
    expect(q('h1')?.textContent).toBe('Subscriptions');
    expect(q('[data-shared-home]')).toBeNull();
    await view.unmount();
  });
});

describe('two publishers', () => {
  it('shows each with the person’s own name and the head of the fingerprint, and what each shares', async () => {
    const { view, calls } = await open(two());
    const cards = all('[data-shared-publisher]');
    expect(cards.map(card => card.querySelector('[data-publisher-label]')?.textContent)).toEqual(['Studio', 'Loft']);
    expect(cards[0]?.querySelector('[data-fingerprint]')?.textContent).toBe(`${fingerprintHead(studioId)}…`);
    expect(cards[1]?.querySelector('[data-fingerprint]')?.textContent).toBe(`${fingerprintHead(loftId)}…`);
    expect(text()).not.toContain('loft-box');
    expect(calls.filter(call => call === 'browse')).toHaveLength(2);
    const item = cards[0]?.querySelector('[data-shared-item]');
    expect(item?.textContent).toContain('pdf-tools · Skill');
    expect(item?.textContent).not.toContain('version');
    expect(cards[0]?.querySelector('[data-shared-item-version]')?.textContent).toBe('v1');
    expect(item?.textContent).toContain('Split, merge and OCR PDFs');
    expect(cards[0]?.querySelector('[data-shared-registry]')?.textContent).toContain("Kirin's registry");
    await view.unmount();
  });

  it('shows only the sentence for a registry that did not verify', async () => {
    const problem = {
      ...shared.browse,
      registries: [
        { registryId: shared.view.registryId, name: 'Broken', revision: 1, problem: 'This registry was not shown.' },
      ],
    };
    const { view } = await open({ list: async () => [studio], browse: async () => okAttempt(problem) });
    expect(q('[data-shared-registry-problem]')?.textContent).toBe('This registry was not shown.');
    expect(q('[data-shared-item]')).toBeNull();
    await view.unmount();
  });

  it('says a registry with no items has none', async () => {
    const empty = {
      ...shared.browse,
      registries: [{ ...shared.view, manifest: { ...shared.view.manifest, items: [] } }],
    } as unknown as typeof shared.browse;
    const { view } = await open({ list: async () => [studio], browse: async () => okAttempt(empty) });
    expect(text()).toContain('This registry has no items yet.');
    await view.unmount();
  });
});

describe('a key that is locked', () => {
  it('asks for the passkey, unlocks, and then shows what is shared', async () => {
    let browses = 0;
    const { view, calls } = await open({
      list: async () => [studio],
      browse: async () => {
        browses += 1;
        return browses === 1 ? failedAttempt('locked', 'Unlock with your passkey first.') : okAttempt(shared.browse);
      },
      unlock: async () => okAttempt('unlocked'),
    });
    expect(q('[data-shared-locked]')?.textContent).toContain(UNLOCK_NOTE);
    expect(q('[data-publisher-unlock]')?.textContent).toBe('Unlock with passkey');
    await click(q('[data-publisher-unlock]'));
    expect(q('[data-shared-locked]')).toBeNull();
    expect(q('[data-shared-item]')).not.toBeNull();
    expect(calls).toEqual(['list', 'browse', 'unlock', 'browse']);
    await view.unmount();
  });

  it('keeps the unlock with its sentence when the passkey fails, and shows Working… on the way', async () => {
    const gate = deferred<ReturnType<typeof failedAttempt<string>>>();
    const { view } = await open({
      list: async () => [studio],
      browse: async () => failedAttempt('locked', 'Unlock with your passkey first.'),
      unlock: async () => await gate.promise,
    });
    await click(q('[data-publisher-unlock]'));
    expect(q('[data-publisher-unlock]')?.textContent).toBe('Working…');
    gate.resolve(failedAttempt('ceremony', 'Use the same device.'));
    await settle();
    expect(text()).toContain('Use the same device.');
    await view.unmount();
  });

  it('is refused from an unlock', async () => {
    const { view } = await open({
      list: async () => [studio],
      browse: async () => failedAttempt('locked', 'Unlock with your passkey first.'),
      unlock: async () => refusedAttempt(),
    });
    await click(q('[data-publisher-unlock]'));
    expect(q('[data-access-refused]')).not.toBeNull();
    await view.unmount();
  });
});

describe('being offline', () => {
  it('says it needs a connection, keeps nothing, and tries again on request', async () => {
    let browses = 0;
    const { view } = await open({
      list: async () => [studio],
      browse: async () => {
        browses += 1;
        return browses === 1
          ? failedAttempt('unreachable', 'Could not reach the publisher.')
          : okAttempt(shared.browse);
      },
    });
    expect(q('[data-shared-offline]')?.textContent).toContain(ONLINE_ONLY);
    expect(q('[data-shared-item]')).toBeNull();
    await click(q('[data-publisher-again]'));
    expect(q('[data-shared-offline]')).toBeNull();
    expect(q('[data-shared-item]')).not.toBeNull();
    await view.unmount();
  });

  it('says any other failure in its own sentence with Try again', async () => {
    const { view } = await open({
      list: async () => [studio],
      browse: async () => failedAttempt('other', 'That did not work. Try again in a moment.'),
    });
    expect(q('[data-registry-failure]')?.textContent).toContain('That did not work.');
    await view.unmount();
  });
});

describe('Access refused', () => {
  const refusedList = async () => [await testSubscription(studioId, { ownLabel: 'Studio', status: 'refused' })];

  it('asks the publisher nothing, shows the refusal, and offers no Leave', async () => {
    const { view, calls } = await open({ list: refusedList });
    expect(q('[data-access-refused] h3')?.textContent).toBe(REFUSED_TITLE);
    expect(text()).toContain(REFUSED_SENTENCE);
    expect(q('[data-publisher-leave]')).toBeNull();
    expect(calls).toEqual(['list']);
    await view.unmount();
  });

  it('says the publisher ended access for what a paired machine installed from it, and offers Remove', async () => {
    const record = installRecord('skill', 'pdf-tools');
    const calls: string[] = [];
    const client = {
      request: async (_path: string, _schema: unknown, init?: { method?: string }) => {
        calls.push(init?.method ?? 'GET');
        return {
          installs: [{ ...record, provenance: { ...record.provenance, publisher: studioId, itemId: 'item_one' } }],
        };
      },
    };
    const fake = fakeMembers({ list: refusedList });
    const view = await mount(
      <SharedWithMe
        members={fake.members}
        machines={[{ connection: alpha, name: 'Studio laptop' }]}
        installHost={{ createClient: async () => client as never }}
        onHome={() => undefined}
      />,
    );
    await settle();
    const row = q('[data-ended-access-install="item_one"]');
    expect(row?.textContent).toContain('pdf-tools: The publisher ended your access. No more updates.');
    expect(q('[data-withdrawn-remove]')).not.toBeNull();
    // It keeps working until the person removes it, and nothing was removed by showing the line.
    expect(calls).not.toContain('DELETE');
    await view.unmount();
  });

  it('shows no ended-access line when nothing was installed from that publisher', async () => {
    const { view } = await open({ list: refusedList }, { machines: true });
    expect(q('[data-ended-access-install]')).toBeNull();
    await view.unmount();
  });

  it('tries again with the kept key, and reads the list again when the publisher answers', async () => {
    let answered = false;
    const { view, calls } = await open({
      list: async () => [
        await testSubscription(studioId, { ownLabel: 'Studio', status: answered ? 'active' : 'refused' }),
      ],
      browse: browseOk,
      tryAgain: async () => {
        answered = true;
        return okAttempt(undefined);
      },
    });
    await click(q('[data-refused-try-again]'));
    await settle();
    expect(calls).toContain('tryAgain');
    expect(q('[data-access-refused]')).toBeNull();
    expect(calls).toContain('browse');
    await view.unmount();
  });

  it('falls back to the locked card with its Unlock button when Try again finds the key accepted but locked', async () => {
    let accepted = false;
    const { view } = await open({
      list: async () => [
        await testSubscription(studioId, { ownLabel: 'Studio', status: accepted ? 'active' : 'refused' }),
      ],
      browse: async () => failedAttempt('locked', 'Unlock with your passkey first.'),
      tryAgain: async () => {
        accepted = true;
        return okAttempt(undefined);
      },
    });
    await click(q('[data-refused-try-again]'));
    await settle();
    expect(q('[data-access-refused]')).toBeNull();
    expect(q('[data-publisher-unlock]')?.textContent).toBe('Unlock with passkey');
    await view.unmount();
  });

  it('stays refused, with the refusal said again, when the publisher still refuses', async () => {
    const { view } = await open({ list: refusedList, tryAgain: async () => refusedAttempt() });
    await click(q('[data-refused-try-again]'));
    await settle();
    expect(q('[data-access-refused]')?.textContent).toContain(STILL_REFUSED_SENTENCE);
    await view.unmount();
  });

  it('forgets only when the person confirms, then the list is read again', async () => {
    let gone = false;
    const { view, calls } = await open({
      list: async () => (gone ? [] : await refusedList()),
      forget: async () => {
        gone = true;
      },
    });
    await click(q('[data-refused-forget]'));
    expect(calls).not.toContain('forget');
    await click(q('[data-refused-keep]'));
    expect(calls).not.toContain('forget');
    await click(q('[data-refused-forget]'));
    await click(q('[data-refused-forget-yes]'));
    await settle();
    expect(calls).toContain('forget');
    expect(q('[data-shared-empty]')).not.toBeNull();
    await view.unmount();
  });

  it('shows it when a browse finds the key refused', async () => {
    const { view } = await open({ list: async () => [studio], browse: async () => refusedAttempt() });
    expect(q('[data-access-refused]')).not.toBeNull();
    await view.unmount();
  });
});

describe('renaming a publisher', () => {
  it('saves the person’s own name and reads the list again', async () => {
    let label = 'Studio';
    const renames: string[][] = [];
    const { view } = await open({
      list: async () => [{ ...studio, ownLabel: label }],
      browse: browseOk,
      rename: async (daemonId, next) => {
        renames.push([daemonId, next]);
        label = next;
        return true;
      },
    });
    await click(q('[data-publisher-rename]'));
    await typeInto(q('[data-publisher-rename-input]'), '  Work  ');
    await click(q('[data-publisher-rename-save]'));
    await settle();
    expect(renames).toEqual([[studioId, 'Work']]);
    expect(q('[data-publisher-label]')?.textContent).toBe('Work');
    expect(q('[data-publisher-rename-form]')).toBeNull();
    await view.unmount();
  });

  it('refuses an empty name and a name that is too long without asking anyone', async () => {
    const { view, calls } = await open({ list: async () => [studio], browse: browseOk });
    await click(q('[data-publisher-rename]'));
    await typeInto(q('[data-publisher-rename-input]'), '   ');
    await click(q('[data-publisher-rename-save]'));
    expect(q('[data-publisher-rename-form] [role="alert"]')?.textContent).toBe(NAME_PROBLEM);
    await typeInto(q('[data-publisher-rename-input]'), 'x'.repeat(61));
    await click(q('[data-publisher-rename-save]'));
    expect(q('[data-publisher-rename-form] [role="alert"]')?.textContent).toBe(NAME_PROBLEM);
    expect(calls).not.toContain('rename');
    await click(q('[data-publisher-rename-cancel]'));
    expect(q('[data-publisher-rename-form]')).toBeNull();
    expect(q('[data-publisher-label]')?.textContent).toBe('Studio');
    await view.unmount();
  });

  it('says a name that was not saved was not saved', async () => {
    const { view } = await open({ list: async () => [studio], browse: browseOk, rename: async () => false });
    await click(q('[data-publisher-rename]'));
    await typeInto(q('[data-publisher-rename-input]'), 'Work');
    await click(q('[data-publisher-rename-save]'));
    expect(q('[data-publisher-rename-form] [role="alert"]')?.textContent).toBe(NAME_NOT_SAVED);
    await view.unmount();
  });
});

describe('leaving a publisher', () => {
  it('asks first, keeps everything on Keep it, and says LEFT_SENTENCE after Yes', async () => {
    let left = false;
    const { view, calls } = await open({
      list: async () => (left ? [loft] : [studio, loft]),
      browse: browseOk,
      leave: async () => {
        left = true;
        return okAttempt(undefined);
      },
    });
    const first = () => q(`[data-shared-publisher="${studioId}"]`) as HTMLElement;
    await click(first().querySelector('[data-publisher-leave]'));
    expect(first().textContent).toContain(LEAVE_NOTE);
    expect(calls).not.toContain('leave');
    await click(first().querySelector('[data-publisher-leave-keep]'));
    expect(first().querySelector('[data-publisher-leave-yes]')).toBeNull();
    expect(calls).not.toContain('leave');
    await click(first().querySelector('[data-publisher-leave]'));
    await click(first().querySelector('[data-publisher-leave-yes]'));
    await settle();
    expect(q('[data-shared-left]')?.textContent).toBe(LEFT_SENTENCE);
    expect(q(`[data-shared-publisher="${studioId}"]`)).toBeNull();
    expect(q(`[data-shared-publisher="${loftId}"]`)).not.toBeNull();
    await view.unmount();
  });

  it('says why it could not leave', async () => {
    const { view } = await open({
      list: async () => [studio],
      browse: browseOk,
      leave: async () => failedAttempt('unreachable', 'Could not reach the publisher.'),
    });
    await click(q('[data-publisher-leave]'));
    await click(q('[data-publisher-leave-yes]'));
    expect(text()).toContain('Could not reach the publisher.');
    expect(q('[data-shared-left]')).toBeNull();
    expect(q('[data-publisher-leave]')).not.toBeNull();
    await view.unmount();
  });

  it('shows Access refused when the key was refused', async () => {
    const { view } = await open({ list: async () => [studio], browse: browseOk, leave: async () => refusedAttempt() });
    await click(q('[data-publisher-leave]'));
    await click(q('[data-publisher-leave-yes]'));
    expect(q('[data-access-refused]')).not.toBeNull();
    await view.unmount();
  });
});

describe('withdrawn items', () => {
  const withdrawnBrowse = (itemIds: readonly string[]) => {
    const manifest = shared.view.manifest;
    if (manifest === undefined) throw new Error('no manifest');
    const view = {
      ...shared.view,
      manifest: { ...manifest, withdrawn: itemIds.map(itemId => ({ itemId, at: '2026-10-20T10:00:00.000Z' })) },
    };
    return async () => okAttempt({ ...shared.browse, registries: [view] });
  };
  const GONE = `item_${'w'.repeat(22)}`;
  const GONE_TOO = `item_${'x'.repeat(22)}`;

  it('says how many were withdrawn, and offers none of them', async () => {
    const { view } = await open({ list: async () => [studio], browse: withdrawnBrowse([GONE, GONE_TOO]) });
    expect(q('[data-shared-withdrawn]')?.textContent).toContain('2 items were withdrawn by the publisher.');
    expect(all('[data-shared-item]').map(item => item.getAttribute('data-shared-item'))).not.toContain(GONE);
    await view.unmount();
  });

  it('shows nothing about withdrawals when there are none', async () => {
    const { view } = await open({ list: async () => [studio], browse: browseOk });
    expect(q('[data-shared-withdrawn]')).toBeNull();
    await view.unmount();
  });

  it('names a withdrawn item a paired machine installed, from that machine’s own record', async () => {
    const record = installRecord('skill', 'pdf-tools');
    const client = {
      request: async () => ({
        installs: [{ ...record, provenance: { ...record.provenance, publisher: studioId, itemId: GONE } }],
      }),
    };
    const fake = fakeMembers({ list: async () => [studio], browse: withdrawnBrowse([GONE, GONE_TOO]) });
    const view = await mount(
      <SharedWithMe
        members={fake.members}
        machines={[{ connection: alpha, name: 'Studio laptop' }]}
        installHost={{ createClient: async () => client as never }}
        onHome={() => undefined}
      />,
    );
    await settle();
    expect(q(`[data-shared-withdrawn-installed="${GONE}"]`)?.textContent).toBe(
      "pdf-tools was withdrawn by the publisher. If you installed it, it keeps working but gets no updates; it can't be installed again.",
    );
    expect(q('[data-shared-withdrawn]')?.textContent).toContain('1 more item was withdrawn by the publisher.');
    await view.unmount();
  });
});

describe('opening an item', () => {
  const opened = async () => {
    const entry = shared.entries.find(candidate => candidate.itemId === shared.skill.itemId);
    if (entry === undefined) throw new Error('no entry');
    return okAttempt({ item: shared.skill, opened: shared.opened, entry });
  };

  it('shows the full review of what the publisher signed, and closes it', async () => {
    const { view, calls } = await open({ list: async () => [studio], browse: browseOk, openItem: opened });
    await click(q('[data-shared-item]'));
    expect(calls.at(-1)).toBe('openItem');
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    expect(q('[data-review-file="SKILL.md"]')).not.toBeNull();
    expect(text()).toContain(NOT_PAIRED_NOTE);
    await click(q('button[aria-label="Close pdf-tools"]'));
    expect(q('[data-registry-sheet="shared-item"]')).toBeNull();
    await view.unmount();
  });

  it('offers Install on a machine when a machine is paired', async () => {
    const { view } = await open({ list: async () => [studio], browse: browseOk, openItem: opened }, { machines: true });
    await click(q('[data-shared-item]'));
    expect(q('[data-shared-install-button]')?.textContent).toBe('Install on a machine');
    await view.unmount();
  });

  it('says Opening… while it fetches', async () => {
    const gate = deferred<Awaited<ReturnType<typeof opened>>>();
    const { view } = await open({
      list: async () => [studio],
      browse: browseOk,
      openItem: async () => await gate.promise,
    });
    await click(q('[data-shared-item]'));
    expect(q('[data-shared-item]')?.textContent).toContain('Opening…');
    gate.resolve(await opened());
    await settle();
    await view.unmount();
  });

  it('says why an item could not be opened, and never shows it', async () => {
    const { view } = await open({
      list: async () => [studio],
      browse: browseOk,
      openItem: async () => failedAttempt('gone', 'The publisher took this item out. It cannot be opened.'),
    });
    await click(q('[data-shared-item]'));
    expect(text()).toContain('The publisher took this item out.');
    expect(q('[data-registry-sheet="shared-item"]')).toBeNull();
    await view.unmount();
  });

  it('shows Access refused when the key was refused', async () => {
    const { view } = await open({
      list: async () => [studio],
      browse: browseOk,
      openItem: async () => refusedAttempt(),
    });
    await click(q('[data-shared-item]'));
    expect(q('[data-access-refused]')).not.toBeNull();
    await view.unmount();
  });
});

describe('S10 Install on a screen with no machine of its own asks the person which machine', () => {
  const opened = async () => {
    const entry = shared.entries.find(candidate => candidate.itemId === shared.skill.itemId);
    if (entry === undefined) throw new Error('no entry');
    return okAttempt({ item: shared.skill, opened: shared.opened, entry });
  };
  const chosen =
    (installs: string[]): ChooseInstall =>
    async () => {
      installs.push('asked');
      return {
        machine: { connection: daemonConnection({ daemonId: 'beta', daemonName: 'Desk' }), name: 'Desk' },
        host: {
          createClient: async () => {
            installs.push('client');
            throw new Error('stop here');
          },
          readProjects: async () => [],
        },
      };
    };

  it('shows Install on a row with no machine listed, and asks only when the person presses the sheet’s button', async () => {
    const asked: string[] = [];
    const { view } = await open(
      { list: async () => [studio], browse: browseOk, openItem: opened },
      { chooseInstall: chosen(asked) },
    );
    expect(q('[data-shared-item-install]')).not.toBeNull();
    await click(q('[data-shared-item]'));
    // Opening the item asks nothing: the question is the Install button's.
    expect(asked).toEqual([]);
    expect(text()).not.toContain(NOT_PAIRED_NOTE);
    await click(q('[data-shared-install-button]'));
    expect(asked[0]).toBe('asked');
    expect(q('[data-registry-sheet="install"]')).not.toBeNull();
    await view.unmount();
  });

  it('a cancelled question installs nothing and leaves the item open', async () => {
    const { view } = await open(
      { list: async () => [studio], browse: browseOk, openItem: opened },
      { chooseInstall: async () => undefined },
    );
    await click(q('[data-shared-item]'));
    await click(q('[data-shared-install-button]'));
    expect(q('[data-registry-sheet="install"]')).toBeNull();
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    await view.unmount();
  });

  it('closing the install sheet forgets the chosen machine: the next Install asks again', async () => {
    const asked: string[] = [];
    const { view } = await open(
      { list: async () => [studio], browse: browseOk, openItem: opened },
      { chooseInstall: chosen(asked) },
    );
    await click(q('[data-shared-item]'));
    await click(q('[data-shared-install-button]'));
    await click(q('button[aria-label^="Close"][aria-label*="Install"]') ?? q('[data-registry-sheet="install"] button'));
    await click(q('[data-shared-install-button]'));
    expect(asked.filter(entry => entry === 'asked')).toHaveLength(2);
    await view.unmount();
  });
});

describe('the store page', () => {
  const firstItem = (): string => {
    const entry = shared.entries[0];
    if (entry === undefined) throw new Error('no item in the fixture');
    return entry.itemId;
  };

  it('says nothing installs or updates by itself, and shows each item’s version', async () => {
    const { view } = await open({ list: async () => [studio], browse: browseOk });
    expect(q('[data-shared-pinned]')?.textContent).toBe(PINNED_NOTE);
    expect(q(`[data-shared-item-row="${firstItem()}"] [data-shared-item-version]`)?.textContent).toMatch(/^v\d+$/u);
    await view.unmount();
  });

  it('offers Install only when a machine is paired to install on, and Install opens the item', async () => {
    const without = await open({ list: async () => [studio], browse: browseOk });
    expect(q('[data-shared-item-install]')).toBeNull();
    await without.view.unmount();
    document.body.replaceChildren();
    let opened = 0;
    const { view } = await open(
      {
        list: async () => [studio],
        browse: browseOk,
        openItem: async () => {
          opened += 1;
          return { kind: 'failed', problem: { sentence: 'Not this time.' } } as never;
        },
      },
      { machines: true },
    );
    const install = q(`[data-shared-item-row="${firstItem()}"] [data-shared-item-install]`);
    expect(install?.textContent).toBe(INSTALL);
    await click(install);
    await settle();
    expect(opened).toBe(1);
    await view.unmount();
  });

  it('says Installed, with no Install, for an item a paired machine already holds', async () => {
    const record = installRecord('skill', 'pdf-tools');
    const client = {
      request: async () => ({
        installs: [{ ...record, provenance: { ...record.provenance, publisher: studioId, itemId: firstItem() } }],
      }),
    };
    const fake = fakeMembers({ list: async () => [studio], browse: browseOk });
    const view = await mount(
      <SharedWithMe
        members={fake.members}
        machines={[{ connection: alpha, name: 'Studio laptop' }]}
        installHost={{ createClient: async () => client as never }}
        onHome={() => undefined}
      />,
    );
    await settle();
    const row = q(`[data-shared-item-row="${firstItem()}"]`);
    expect(row?.querySelector('[data-shared-item-installed]')?.textContent).toBe('v1 installed');
    expect(row?.querySelector('[data-shared-item-version]')).toBeNull();
    expect(row?.querySelector('[data-shared-item-install]')).toBeNull();
    await view.unmount();
  });
});

describe('waiting actions show a spinner (B5-24)', () => {
  beforeEach(() => {
    clock = installManualClock();
  });
  /** A spinner draws only after 150 ms, so an action that answers at once never flickers one. */
  const pastSpinnerDelay = async (): Promise<void> => {
    await interact(() => clock?.advance(200));
  };
  const opened = async () => {
    const entry = shared.entries.find(candidate => candidate.itemId === shared.skill.itemId);
    if (entry === undefined) throw new Error('no entry');
    return okAttempt({ item: shared.skill, opened: shared.opened, entry });
  };

  it('Leave spins on the confirm only, sends once, and stops with the reason when it fails', async () => {
    const gate = deferred<ReturnType<typeof failedAttempt<void>>>();
    const { view, calls } = await open({ ...two(), leave: async () => await gate.promise });
    await click(all('[data-publisher-leave]')[0] ?? null);
    await click(q('[data-publisher-leave-yes]'));
    await click(q('[data-publisher-leave-yes]'));
    expect(q('[data-publisher-leave-yes]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-publisher-leave-yes]')?.textContent).toContain('Working…');
    expect(q('[data-publisher-leave-keep]')?.getAttribute('aria-busy')).toBeNull();
    expect(calls.filter(call => call === 'leave')).toHaveLength(1);
    gate.resolve(failedAttempt('unreachable', 'Could not reach Studio.'));
    await settle();
    expect(q('[aria-busy="true"]')).toBeNull();
    expect(text()).toContain('Could not reach Studio.');
    await view.unmount();
  });

  it('Save name spins while it saves, saves once, and stops when the save is refused', async () => {
    const gate = deferred<void>();
    const { view, calls } = await open({
      ...two(),
      rename: async () => {
        await gate.promise;
        throw new Error('The machine said no.');
      },
    });
    gate.promise.catch(() => undefined);
    await click(q('[data-publisher-rename]'));
    await typeInto(q('[data-publisher-rename-input]'), 'Work');
    await click(q('[data-publisher-rename-save]'));
    await click(q('[data-publisher-rename-save]'));
    expect(q('[data-publisher-rename-save]')?.hasAttribute('disabled')).toBe(true);
    await pastSpinnerDelay();
    expect(q('[data-publisher-rename-save]')?.getAttribute('aria-busy')).toBe('true');
    expect(calls.filter(call => call === 'rename')).toHaveLength(1);
    gate.resolve();
    await settle();
    expect(q('[data-publisher-rename-save]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-publisher-rename-save]')?.hasAttribute('disabled')).toBe(false);
    expect(q('[data-publisher-rename-form] [role="alert"]')?.textContent).toBe('The machine said no.');
    await view.unmount();
  });

  it('opening an item spins on the row and its Install button, and reads it once', async () => {
    const gate = deferred<Awaited<ReturnType<typeof opened>>>();
    const { view, calls } = await open(
      { list: async () => [studio], browse: browseOk, openItem: async () => await gate.promise },
      { machines: true },
    );
    await click(q('[data-shared-item]'));
    await click(q('[data-shared-item-install]'));
    await pastSpinnerDelay();
    expect(q('[data-shared-item]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-shared-item-install]')?.getAttribute('aria-busy')).toBe('true');
    expect(calls.filter(call => call === 'openItem')).toHaveLength(1);
    gate.resolve(await opened());
    await settle();
    expect(q('[data-shared-item]')?.getAttribute('aria-busy')).toBeNull();
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    await view.unmount();
  });

  it('the sheet’s Install button spins while the machine question is open, and asks once', async () => {
    const gate = deferred<undefined>();
    let asked = 0;
    const { view } = await open(
      { list: async () => [studio], browse: browseOk, openItem: opened },
      {
        chooseInstall: async () => {
          asked += 1;
          return await gate.promise;
        },
      },
    );
    await click(q('[data-shared-item]'));
    await click(q('[data-shared-install-button]'));
    await click(q('[data-shared-install-button]'));
    await pastSpinnerDelay();
    expect(q('[data-shared-install-button]')?.getAttribute('aria-busy')).toBe('true');
    expect(asked).toBe(1);
    gate.resolve(undefined);
    await settle();
    expect(q('[data-shared-install-button]')?.getAttribute('aria-busy')).toBeNull();
    await view.unmount();
  });

  it('Forget spins, sends once, and a refusal shows its reason instead of vanishing', async () => {
    const gate = deferred<void>();
    gate.promise.catch(() => undefined);
    const { view, calls } = await open({
      list: async () => [await testSubscription(studioId, { ownLabel: 'Studio', status: 'refused' })],
      forget: async () => await gate.promise,
    });
    await click(q('[data-refused-forget]'));
    await click(q('[data-refused-forget-yes]'));
    await click(q('[data-refused-forget-yes]'));
    expect(q('[data-refused-forget-yes]')?.getAttribute('aria-busy')).toBe('true');
    expect(q('[data-refused-keep]')?.hasAttribute('disabled')).toBe(true);
    expect(calls.filter(call => call === 'forget')).toHaveLength(1);
    gate.reject(new Error('The machine is offline.'));
    await settle();
    expect(q('[aria-busy="true"]')).toBeNull();
    expect(q('[data-access-refused] [data-registry-failure]')).not.toBeNull();
    await view.unmount();
  });
});

describe('pulled items on a publisher card', () => {
  const GONE = `item_${'w'.repeat(22)}`;
  const withdrawnBrowse = (itemIds: readonly string[]) => {
    const manifest = shared.view.manifest;
    if (manifest === undefined) throw new Error('no manifest');
    const view = {
      ...shared.view,
      manifest: { ...manifest, withdrawn: itemIds.map(itemId => ({ itemId, at: '2026-10-20T10:00:00.000Z' })) },
    };
    return async () => okAttempt({ ...shared.browse, registries: [view] });
  };
  const record = () => {
    const base = installRecord('skill', 'pdf-tools');
    return { ...base, provenance: { ...base.provenance, publisher: studioId, itemId: GONE } };
  };
  const show = async (
    handlers: Record<string, (body: unknown) => unknown>,
    browse: Parameters<typeof fakeMembers>[0]['browse'] = browseOk,
  ) => {
    const calls: string[] = [];
    const client = {
      request: async (path: string, _schema: unknown, init?: RequestInit) => {
        const key = `${init?.method ?? 'GET'} ${path}`;
        calls.push(key);
        const handler = handlers[key];
        if (handler === undefined) throw new Error(`unexpected request ${key}`);
        return await handler(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined);
      },
    };
    const fake = fakeMembers({ list: async () => [studio], browse });
    const view = await mount(
      <SharedWithMe
        members={fake.members}
        machines={[{ connection: alpha, name: 'Studio laptop' }]}
        installHost={{ createClient: async () => client as never }}
      />,
    );
    await settle();
    return { calls, view };
  };

  it('hands each machine the list the publisher just signed, and reads the records again when one was withdrawn', async () => {
    let reads = 0;
    const { calls, view } = await show(
      {
        'GET /v1/registry-installs': () => {
          reads += 1;
          return { installs: [{ ...record(), withdrawn: true }] };
        },
        'GET /v1/registry-pulls': () => ({ blocked: [] }),
        'POST /v1/registry-pulls/withdrawn': () => ({
          withdrawn: [{ installId: record().installId, itemId: GONE }],
          parked: 0,
        }),
      },
      withdrawnBrowse([GONE]),
    );
    expect(calls.filter(call => call === 'POST /v1/registry-pulls/withdrawn')).toHaveLength(1);
    expect(reads).toBeGreaterThan(1);
    await view.unmount();
  });

  it('is quiet when a machine says nothing of the list', async () => {
    const { calls, view } = await show({
      'GET /v1/registry-installs': () => ({ installs: [] }),
      'GET /v1/registry-pulls': () => ({ blocked: [] }),
      'POST /v1/registry-pulls/withdrawn': () => {
        throw new Error('offline');
      },
    });
    expect(calls).toContain('POST /v1/registry-pulls/withdrawn');
    expect(q('[data-publisher-pulls]')).not.toBeNull();
    await view.unmount();
  });

  it('puts Remove on a withdrawn item you installed, and removes it with one confirm', async () => {
    const { calls, view } = await show(
      {
        'GET /v1/registry-installs': () => ({ installs: [record()] }),
        'GET /v1/registry-pulls': () => ({ blocked: [] }),
        'POST /v1/registry-pulls/withdrawn': () => ({ withdrawn: [], parked: 0 }),
        [`DELETE /v1/registry-installs/runtime/${record().installId}`]: () => ({
          installId: record().installId,
          provenance: record().provenance,
          destination: record().destination,
        }),
      },
      withdrawnBrowse([GONE]),
    );
    expect(q(`[data-shared-withdrawn-installed="${GONE}"]`)?.textContent).toContain('was withdrawn by the publisher');
    await click(q('[data-withdrawn-remove]'));
    expect(text()).toContain('Uninstall pdf-tools from');
    await click(q('[data-withdrawn-remove-yes]'));
    await settle();
    expect(calls.some(call => call.startsWith('DELETE /v1/registry-installs/runtime/'))).toBe(true);
    await view.unmount();
  });

  it('keeps the item when the person says keep, and says why a removal failed', async () => {
    const { view } = await show(
      {
        'GET /v1/registry-installs': () => ({ installs: [record()] }),
        'GET /v1/registry-pulls': () => ({ blocked: [] }),
        'POST /v1/registry-pulls/withdrawn': () => ({ withdrawn: [], parked: 0 }),
        [`DELETE /v1/registry-installs/runtime/${record().installId}`]: () => {
          throw new Error('offline');
        },
      },
      withdrawnBrowse([GONE]),
    );
    await click(q('[data-withdrawn-remove]'));
    await click(byText(document, 'button', 'Keep it'));
    expect(q('[data-withdrawn-remove]')).not.toBeNull();
    await click(q('[data-withdrawn-remove]'));
    await click(q('[data-withdrawn-remove-yes]'));
    await settle();
    expect(q('[data-registry-failure]')).not.toBeNull();
    await view.unmount();
  });

  it('lists what the publisher gave you under Remove everything from it', async () => {
    const { view } = await show({
      'GET /v1/registry-installs': () => ({ installs: [record()] }),
      'GET /v1/registry-pulls': () => ({ blocked: [] }),
      'POST /v1/registry-pulls/withdrawn': () => ({ withdrawn: [], parked: 0 }),
    });
    await click(q('[data-publisher-remove-all]'));
    expect(all('[data-publisher-remove-all-item]').map(node => node.textContent)).toEqual([
      'pdf-tools · Skill on this machine',
    ]);
    await view.unmount();
  });

  it('says a publisher that stopped answering has not, and that your copies keep working', async () => {
    const { view } = await show(
      {
        'GET /v1/registry-installs': () => ({ installs: [record()] }),
        'GET /v1/registry-pulls': () => ({ blocked: [] }),
      },
      async () => failedAttempt('unreachable', 'Could not reach the publisher.'),
    );
    expect(q('[data-shared-stopped]')?.textContent).toBe('Studio is not answering. Your copies keep working.');
    await view.unmount();
  });
});
