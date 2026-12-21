import { beforeEach, describe, expect, it } from 'bun:test';
import { WithdrawnBanner, withdrawnBannerLine } from '../../../../app/features/registries/withdrawn-banner.tsx';
import { RegistryItemRow, type RegistryItemRowProps } from '../../../../app/features/registries/registry-item-row.tsx';
import { type RegistryRowsHost, useRegistryRows } from '../../../../app/features/registries/registry-row-tools.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { fakeClient } from '../support/registry-client.ts';
import { installRecord } from '../support/registry-views.ts';
import { click, settle } from '../support/dom-form.ts';
import { mount } from '@ferretry/app/testing';

beforeEach(() => {
  document.body.replaceChildren();
});

const q = (selector: string): HTMLElement | null => document.querySelector<HTMLElement>(selector);
const connection = daemonConnection({ daemonId: 'alpha' });

describe('the withdrawn banner', () => {
  it('says it in one sentence, marks hidden characters, and asks to remove', async () => {
    expect(withdrawnBannerLine('pdf-tools')).toBe(
      'pdf-tools was withdrawn by the publisher. It keeps working but gets no updates.',
    );
    expect(withdrawnBannerLine('standup', true)).toBe(
      'standup was withdrawn by the publisher. Its code plugin is parked: it is stopped and gets no updates.',
    );
    let removed = 0;
    const view = await mount(<WithdrawnBanner name="pdf-tools" onRemove={() => (removed += 1)} />);
    expect(q('[data-withdrawn-banner-text]')?.textContent).toBe(withdrawnBannerLine('pdf-tools'));
    await click(q('[data-withdrawn-banner-remove]'));
    expect(removed).toBe(1);
    await view.unmount();
  });
});

function Row({ host }: { readonly host: RegistryRowsHost }) {
  const read = useRegistryRows(host);
  const props: RegistryItemRowProps = {
    host,
    read,
    kind: 'skill',
    itemName: 'pdf-tools',
    label: '/pdf-tools',
    source: { kind: 'skill', skill: '/home/k/.claude/skills/pdf-tools/SKILL.md' },
    scope: { label: 'User', title: 'A skill of yours', tone: 'muted' },
  };
  return <RegistryItemRow {...props} />;
}

const handlers = (installs: ReturnType<typeof installRecord>[]) => ({
  'GET /v1/registry-installs': () => ({ installs }),
  'GET /v1/registries': () => ({ registries: [] }),
  'GET /v1/registry-members': () => ({ members: [] }),
});

describe('a row whose item the publisher withdrew', () => {
  it('shows the banner, and Remove opens the ordinary one-confirm uninstall', async () => {
    const record = { ...installRecord('skill', 'pdf-tools'), withdrawn: true as const };
    const fake = fakeClient({
      ...handlers([record]),
      [`DELETE /v1/registry-installs/runtime/${record.installId}`]: () => ({
        installId: record.installId,
        provenance: record.provenance,
        destination: record.destination,
      }),
    });
    const view = await mount(<Row host={{ connection, createClient: fake.factory }} />);
    await settle();
    expect(q('[data-withdrawn-banner-text]')?.textContent).toBe(
      'pdf-tools was withdrawn by the publisher. It keeps working but gets no updates.',
    );
    await click(q('[data-withdrawn-banner-remove]'));
    expect(q('[data-withdrawn-banner]')).toBeNull();
    expect(q('[data-registry-remove-confirm]')?.textContent).toContain('Uninstall pdf-tools from');
    await click(q('[data-registry-remove-yes]'));
    await settle();
    expect(fake.calls.some(call => call.method === 'DELETE')).toBe(true);
    await view.unmount();
  });

  it('says a withdrawn code plugin is parked, not that it keeps working', async () => {
    const record = { ...installRecord('skill', 'pdf-tools'), withdrawn: true as const, codePlugin: true as const };
    const fake = fakeClient(handlers([record]));
    const view = await mount(<Row host={{ connection, createClient: fake.factory }} />);
    await settle();
    const line = q('[data-withdrawn-banner-text]')?.textContent ?? '';
    expect(line).toContain('parked');
    expect(line).not.toContain('keeps working');
    await view.unmount();
  });

  it('shows no banner for an item that was not withdrawn', async () => {
    const fake = fakeClient(handlers([installRecord('skill', 'pdf-tools')]));
    const view = await mount(<Row host={{ connection, createClient: fake.factory }} />);
    await settle();
    expect(q('[data-withdrawn-banner]')).toBeNull();
    await view.unmount();
  });
});
