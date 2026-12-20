import { beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import type { TargetDraft } from '../../../../app/features/registries/registry-install-model.ts';
import { type InstallMachine, SharedItemSheet } from '../../../../app/features/shared/shared-item-sheet.tsx';
import { NOT_PAIRED_NOTE } from '../../../../app/features/shared/shared-screens-model.ts';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { crypto } from '../support/registry-files.ts';
import { installPreview, installRecord } from '../support/registry-views.ts';
import { click, settle } from '../support/dom-form.ts';
import { mount, must } from '@ferretry/app/testing';
import { choose as chooseOption, labelsOf, shownBy } from '../support/select-box.ts';
import { type SharedItemFixture, sharedItemFixture } from '../support/shared-screens.ts';

/** Earlier files in the same run can leave screens behind, and the queries here read the whole document. */
beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const text = (): string => document.body.textContent ?? '';

const alpha = daemonConnection({ daemonId: 'alpha' });
const beta = daemonConnection({ daemonId: 'beta' });
const machines = (...which: (typeof alpha)[]): InstallMachine[] =>
  which.map(connection => ({ connection, name: connection.daemonId === 'alpha' ? 'Studio laptop' : 'Build box' }));

let shared: SharedItemFixture;
beforeAll(async () => {
  shared = await sharedItemFixture();
});

const shown = (which: 'skill' | 'mcp') => {
  const item = which === 'skill' ? shared.skill : shared.mcp;
  const entry = shared.entries.find(candidate => candidate.itemId === item.itemId);
  if (entry === undefined) throw new Error('no entry');
  return { item, opened: shared.opened, entry };
};

/** The machine's review of the same item the publisher signed, as the daemon would answer it. */
const agreeingPreview = (which: 'skill' | 'mcp' = 'mcp') => {
  const { entry } = shown(which);
  const base = installPreview();
  return installPreview({
    provenance: {
      ...base.provenance,
      publisher: shared.identity.daemonId,
      registryName: "Kirin's registry",
      itemId: entry.itemId,
      kind: entry.kind,
      name: entry.name,
      version: entry.version,
      digest: entry.digest,
    },
    publisher: { ...base.publisher, daemonId: shared.identity.daemonId },
  });
};

async function sheet(
  which: 'skill' | 'mcp',
  list: InstallMachine[],
  handlers: Parameters<typeof fakeClient>[0] = {},
  preferredTarget?: TargetDraft,
) {
  const asked: string[] = [];
  const closed: string[] = [];
  const fake = fakeClient({
    'GET /v1/secrets': () => ({
      v: 1,
      health: 'ready',
      secrets: [{ name: 'ACME_TOKEN', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }],
      references: [],
    }),
    ...handlers,
  });
  const view = await mount(
    <SharedItemSheet
      shown={shown(which)}
      publisherLabel="Studio"
      machines={list}
      {...(preferredTarget === undefined ? {} : { preferredTarget })}
      installHost={{
        createClient: async connection => {
          asked.push(connection.daemonId);
          return fake.client as never;
        },
        crypto,
        projects: [],
        runtimes: [{ runtime: 'box', profiles: ['default'] }],
      }}
      onClose={() => closed.push('closed')}
    />,
  );
  await settle();
  return { view, asked, closed, fake };
}

describe('reading a shared item', () => {
  it('shows the item, who shared it, and every file in full', async () => {
    const { view, closed } = await sheet('skill', machines(alpha));
    expect(q('[data-registry-sheet="shared-item"] h3')?.textContent).toBe('pdf-tools');
    expect(text()).toContain('Skill · version 1 · from Studio');
    expect(text()).toContain('Split, merge and OCR PDFs');
    expect(q('[data-review-body]')).not.toBeNull();
    expect(q('[data-review-file="SKILL.md"]')?.textContent).toContain('# pdf tools');
    await click(q('button[aria-label="Close pdf-tools"]'));
    expect(closed).toEqual(['closed']);
    await view.unmount();
  });

  it('shows the command an MCP server starts, as the installer sees it', async () => {
    const { view } = await sheet('mcp', machines(alpha));
    expect(q('[data-review-body]')?.textContent).toContain('acme-mcp');
    await view.unmount();
  });

  it('says a machine must be paired first, and offers no install', async () => {
    const { view } = await sheet('skill', []);
    expect(q('[data-shared-not-paired]')?.textContent).toBe(NOT_PAIRED_NOTE);
    expect(q('[data-shared-install-button]')).toBeNull();
    await view.unmount();
  });
});

/** Opens the select box inside `selector`, picks the option that says `label`. */
const choose = async (selector: string, label: string): Promise<void> => {
  await chooseOption(must(q(selector), selector), label);
  await settle();
};

describe('Install on a machine', () => {
  it('hands the verified item to the one paired machine and goes back when closed', async () => {
    const { view, asked } = await sheet('mcp', machines(alpha), {
      'POST /v1/registry-installs/runtime/preview': () => agreeingPreview(),
      'POST /v1/registry-installs/runtime': () => ({ install: installRecord('mcp', 'acme-mcp'), notes: [] }),
    });
    expect(q('[data-shared-machine]')).toBeNull();
    await click(q('[data-shared-install-button]'));
    expect(q('[data-registry-sheet="install"] h3')?.textContent).toBe('Install on a machine');
    expect(q('[data-registry-shared-by]')?.textContent).toBe('You call this publisher: Studio');
    expect(q('[data-registry-file-input]')).toBeNull();
    expect(document.querySelectorAll('[data-registry-file-item]')).toHaveLength(1);
    expect(
      q('[data-registry-file-item] input')?.hasAttribute('checked') ||
        (q('[data-registry-file-item] input') as HTMLInputElement).checked,
    ).toBe(true);

    await choose('[data-registry-scope]', 'A runtime');
    await choose('[data-registry-runtime]', 'box · default');
    await click(q('[data-registry-preview]'));
    await settle();
    expect(q('[data-registry-confirm]')).not.toBeNull();
    expect(q('[data-registry-confirm]')?.textContent).toContain('acme-mcp --stdio');
    expect(asked.every(id => id === 'alpha')).toBe(true);
    await view.unmount();
  });

  it('lets the person pick which machine, and uses that machine’s own client', async () => {
    const { view, asked } = await sheet('skill', machines(alpha, beta));
    const select = must(q('[data-shared-machine]'), 'the machine box');
    expect(await labelsOf(select)).toEqual(['Studio laptop', 'Build box']);
    await chooseOption(select, 'Build box');
    await click(q('[data-shared-install-button]'));
    await settle();
    await choose('[data-registry-scope]', 'A runtime');
    await choose('[data-registry-runtime]', 'box · default');
    await click(q('[data-registry-preview]'));
    await settle();
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(['beta']));
    await view.unmount();
  });

  it('returns to the review when the install sheet is closed', async () => {
    const { view } = await sheet('skill', machines(alpha));
    await click(q('[data-shared-install-button]'));
    expect(q('[data-registry-sheet="shared-item"]')).toBeNull();
    await click(q('button[aria-label="Close Install on a machine"]'));
    expect(q('[data-registry-sheet="shared-item"]')).not.toBeNull();
    await view.unmount();
  });

  it('hands the preferred place to the install sheet as its first choice', async () => {
    const { view } = await sheet(
      'skill',
      machines(alpha),
      {},
      { scope: 'runtime', runtime: 'box', profile: 'default' },
    );
    await click(q('[data-shared-install-button]'));
    await settle();
    expect(shownBy(must(q('[data-registry-scope]'), 'the scope box'))).toBe('A runtime');
    expect(shownBy(must(q('[data-registry-runtime]'), 'the runtime box'))).toBe('box · default');
    await view.unmount();
  });
});
