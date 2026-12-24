import { describe, expect, it } from 'bun:test';
import { mount } from '@ferretry/app/testing';
import { SavedCopyInfo } from '../../../../app/features/shared/saved-copy-info.tsx';
import { COPY_PRIVACY, COPY_REMOVE_NOTE } from '../../../../app/lib/saved-copies.ts';
import { sharedItemFixture } from '../support/shared-screens.ts';
import { click, settle } from '../support/dom-form.ts';

const now = (): Date => new Date('2026-12-20T12:00:00.000Z');
const savedView = async () => {
  const shared = await sharedItemFixture();
  return {
    ...shared.view,
    offline: true,
    saved: {
      signed: shared.opened.file.signedManifest,
      size: 2048,
      itemIds: [shared.skill.itemId],
      checkedAt: '2026-12-20T09:00:00.000Z',
      savedAt: '2026-12-20T09:00:00.000Z',
    },
  };
};

describe('saved-copy management', () => {
  it('names the offline publisher, own list date, saved date, size and the local privacy limit', async () => {
    const view = await savedView();
    let refreshed = 0;
    const screen = await mount(
      <SavedCopyInfo
        view={view}
        publisherLabel="studio-box"
        now={now}
        onRemoved={() => undefined}
        onAgain={() => {
          refreshed += 1;
        }}
      />,
    );
    expect(screen.container.textContent).toContain('studio-box last answered 3 hours ago.');
    expect(screen.container.textContent).toContain('2.0 KB');
    expect(screen.container.textContent).toContain(COPY_PRIVACY);
    expect([...screen.container.querySelectorAll('time')].map(time => time.dateTime)).toEqual([
      view.saved.signed.manifest.issuedAt,
      view.saved.savedAt,
    ]);
    await click(screen.container.querySelector('button'));
    expect(refreshed).toBe(1);
    await screen.unmount();
  });

  it('removes only after the explanatory sentence and explicit Remove, with Keep available', async () => {
    let removed = 0;
    let changed = 0;
    const screen = await mount(
      <SavedCopyInfo
        view={await savedView()}
        publisherLabel="studio-box"
        now={now}
        remove={async () => {
          removed += 1;
          return undefined;
        }}
        onRemoved={() => {
          changed += 1;
        }}
      />,
    );
    const pressRemove = async (): Promise<void> => {
      await click(screen.container.querySelector('[data-saved-copy-remove]'));
    };
    await pressRemove();
    expect(screen.container.textContent).toContain(COPY_REMOVE_NOTE);
    expect(removed).toBe(0);
    const keep = [...screen.container.querySelectorAll('button')].find(
      button => button.textContent === 'Keep saved copy',
    );
    await click(keep ?? null);
    expect(screen.container.querySelector('[data-saved-copy-confirm]')).toBeNull();
    await pressRemove();
    await click(screen.container.querySelector('[data-saved-copy-remove-yes]'));
    await settle();
    expect(removed).toBe(1);
    expect(changed).toBe(1);
    await screen.unmount();
  });

  it('a refused deletion keeps the copy shown and says why', async () => {
    let changed = false;
    const screen = await mount(
      <SavedCopyInfo
        view={await savedView()}
        publisherLabel="studio-box"
        now={now}
        privacy={false}
        remove={async () => 'This browser refused the removal.'}
        onRemoved={() => {
          changed = true;
        }}
      />,
    );
    await click(screen.container.querySelector('[data-saved-copy-remove]'));
    await click(screen.container.querySelector('[data-saved-copy-remove-yes]'));
    await settle();
    expect(changed).toBe(false);
    expect(screen.container.textContent).toContain('This browser refused the removal.');
    expect(screen.container.textContent).not.toContain(COPY_PRIVACY);
    await screen.unmount();
  });

  it('storage refusal is a sentence alongside live content', async () => {
    const shared = await sharedItemFixture();
    const screen = await mount(
      <SavedCopyInfo
        view={{ ...shared.view, notice: 'This browser could not save the copy.' }}
        publisherLabel="studio-box"
        onRemoved={() => undefined}
      />,
    );
    expect(screen.container.textContent).toBe('This browser could not save the copy.');
    await screen.unmount();
  });

  it('Add skills has only a thin saved-copy line and Refresh', async () => {
    const screen = await mount(
      <SavedCopyInfo
        compact
        view={await savedView()}
        publisherLabel="studio-box"
        now={now}
        onAgain={() => undefined}
        onRemoved={() => undefined}
        remove={async () => undefined}
      />,
    );
    expect(screen.container.textContent).toContain(
      'studio-box last answered 3 hours ago. Showing the copy saved Dec 20.',
    );
    expect(screen.container.textContent).not.toContain(COPY_PRIVACY);
    expect(screen.container.querySelector('[data-saved-copy-remove]')).toBeNull();
    expect(screen.container.querySelector('[data-saved-copy-details]')).toBeNull();
    await screen.unmount();
  });
});

describe('a publisher that stopped answering', () => {
  it('says since when, and that what you installed keeps working', async () => {
    const screen = await mount(
      <SavedCopyInfo
        view={await savedView()}
        publisherLabel="studio-box"
        now={now}
        copiesKeepWorking
        onRemoved={() => undefined}
      />,
    );
    expect(screen.container.querySelector('[data-saved-copy-status]')?.textContent).toMatch(
      /^studio-box has not answered since .+\. Your copies keep working\.$/u,
    );
    await screen.unmount();
  });

  it('says it the short way in the compact line too', async () => {
    const screen = await mount(
      <SavedCopyInfo
        view={await savedView()}
        publisherLabel="studio-box"
        now={now}
        compact
        onRemoved={() => undefined}
      />,
    );
    expect(screen.container.textContent).toContain('studio-box last answered 3 hours ago.');
    await screen.unmount();
  });
});
