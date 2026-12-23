import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { useRouter } from '@ferretry/app';
import { RouterProvider } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import type { ComponentType } from 'react';
import {
  addressOpenRequest,
  fileOfAddress,
  markAddressHandled,
  resetAddressOpens,
} from '../../../../app/features/files/address-file.ts';
import { resetFsProbes } from '../../../../app/features/files/files-api.ts';
import { resetFilesTabStates } from '../../../../app/features/files/files-tab-model.ts';
import { createFilesPanel } from '../../../../app/views/files.tsx';
import { interact, mount } from '../support/dom.ts';
import { type FsCall, type FsFixture, fsClient } from './support/fs-client.ts';

const ADDRESS = '/d/work/ferrets/zed';
const originalAddress = `${window.location.pathname}${window.location.search}`;

beforeEach(() => {
  resetAddressOpens();
  resetFilesTabStates();
  resetFsProbes();
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1_280 });
});

afterEach(() => {
  window.history.replaceState({}, '', originalAddress);
});

describe('fileOfAddress', () => {
  it('is the folder-relative path the address names', () => {
    expect(fileOfAddress('?file=src%2Fentry.ts')).toBe('src/entry.ts');
    expect(fileOfAddress('?file=.%2Fsrc%2Fentry-ts')).toBe('src/entry-ts');
  });

  it('is nothing for no file, an absolute path, a climb, a backslash or a control character', () => {
    for (const search of [
      '',
      '?file=',
      '?find=a',
      '?file=%2Fetc%2Fpasswd',
      '?file=..%2Fx',
      '?file=a%5Cb',
      '?file=a%00b',
    ])
      expect(fileOfAddress(search)).toBeNull();
  });
});

describe('addressOpenRequest with lines', () => {
  it('carries a line and a range the address names, and no selection for anything that is not a positive whole number', () => {
    expect(addressOpenRequest('e1', ADDRESS, '?file=a.ts&line=40&endLine=60')?.reference).toEqual({
      path: 'a.ts',
      line: 40,
      endLine: 60,
    });
    expect(addressOpenRequest('e2', ADDRESS, '?file=a.ts&line=7')?.reference).toEqual({ path: 'a.ts', line: 7 });
    for (const search of [
      '?file=a.ts&line=0',
      '?file=a.ts&line=-3',
      '?file=a.ts&line=x',
      '?file=a.ts&line=1.5',
      '?file=a.ts&endLine=9',
    ])
      expect(addressOpenRequest('e3', ADDRESS, search)?.reference).toEqual({ path: 'a.ts' });
  });
});

describe('addressOpenRequest', () => {
  it('is asked once per address in one navigation, below any request a panel makes', () => {
    const asked = addressOpenRequest('e1', ADDRESS, '?file=a.ts');
    expect(asked).toEqual({ sequence: 0, reference: { path: 'a.ts' } });
    expect(addressOpenRequest('e1', ADDRESS, '?file=a.ts')).toEqual(asked);
    markAddressHandled('e1', ADDRESS, '?file=a.ts');
    expect(addressOpenRequest('e1', ADDRESS, '?file=a.ts')).toBeNull();
    expect(addressOpenRequest('e1', ADDRESS, '?file=b.ts')?.reference.path).toBe('b.ts');
  });

  it('is asked again by a NEW navigation (history entry) to an address that was handled before', () => {
    markAddressHandled('e1', ADDRESS, '?file=a.ts');
    expect(addressOpenRequest('e1', ADDRESS, '?file=a.ts')).toBeNull();
    expect(addressOpenRequest('e3', ADDRESS, '?file=a.ts')).toEqual({ sequence: 0, reference: { path: 'a.ts' } });
  });

  it('remembers only the LAST applied navigation: a Back or Forward to an earlier entry is applied again', () => {
    markAddressHandled('e1', ADDRESS, '?file=a.ts');
    markAddressHandled('e3', ADDRESS, '?file=b.ts');
    expect(addressOpenRequest('e3', ADDRESS, '?file=b.ts'), 'a remount of the same entry opens nothing').toBeNull();
    expect(addressOpenRequest('e1', ADDRESS, '?file=a.ts')?.reference.path, 'Back to A').toBe('a.ts');
    markAddressHandled('e1', ADDRESS, '?file=a.ts');
    expect(addressOpenRequest('e3', ADDRESS, '?file=b.ts')?.reference.path, 'Forward to B').toBe('b.ts');
  });
});

describe('the Files panel', () => {
  it('opens the file an address names, through its own read, once', async () => {
    window.history.replaceState({}, '', `${ADDRESS}?file=src%2Fentry-ts`);
    const calls: FsCall[] = [];
    const fixture: FsFixture = {
      files: { 'src/entry-ts': { path: 'src/entry-ts', content: 'export const entry = 1;' } },
    };
    const Panel = createFilesPanel(fsClient(() => fixture, calls)) as ComponentType<PanelProps>;
    const view = await mount(<Panel subject="zed" />);
    await interact(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    try {
      expect(calls.filter(call => call.route.endsWith('/fs/file')).map(call => call.query.path)).toEqual([
        'src/entry-ts',
      ]);
      expect(view.container.textContent).toContain('export const entry = 1;');
    } finally {
      await view.unmount();
    }
  });

  it('lands a Markdown file on the line the address names: numbered source, the line marked, the way back to the formatted view', async () => {
    window.history.replaceState({}, '', `${ADDRESS}?file=doc.md&line=2&endLine=3`);
    const calls: FsCall[] = [];
    const fixture: FsFixture = {
      files: { 'doc.md': { path: 'doc.md', content: '# Title\n\nsecond\nthird\nfourth' } },
    };
    const Panel = createFilesPanel(fsClient(() => fixture, calls)) as ComponentType<PanelProps>;
    const view = await mount(<Panel subject="zed" />);
    await interact(async () => {
      for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
    });
    try {
      expect(view.container.querySelector('.kt-fs-md')).toBeNull();
      expect(view.container.querySelector('.kt-fs-band')).not.toBeNull();
      expect(view.container.textContent).toContain('# Title');
      const clear = view.container.querySelector('button[aria-label^="Clear line selection"]') as HTMLButtonElement;
      expect(clear).not.toBeNull();
      await interact(() => clear.click());
      expect(view.container.querySelector('.kt-fs-band')).toBeNull();
      expect(view.container.querySelector('.kt-fs-md')).not.toBeNull();
    } finally {
      await view.unmount();
    }
  });

  it('opens the chosen file on a REVISIT: entry.ts, back, entry-ts, back, entry.ts again shows entry.ts', async () => {
    window.history.replaceState({}, '', '/d/work/projects/p1');
    const calls: FsCall[] = [];
    const fixture: FsFixture = {
      files: {
        'src/entry.ts': { path: 'src/entry.ts', content: 'CONTENT-OF-DOT' },
        'src/entry-ts': { path: 'src/entry-ts', content: 'CONTENT-OF-DASH' },
      },
    };
    const Panel = createFilesPanel(fsClient(() => fixture, calls)) as ComponentType<PanelProps>;
    const Host = () => {
      const { navigate, back } = useRouter();
      const onFerret = window.location.pathname.startsWith('/d/work/ferrets/');
      return onFerret ? (
        <div>
          <button type="button" onClick={() => back('/d/work/projects/p1')}>
            Back to Projects
          </button>
          <Panel subject="zed" />
        </div>
      ) : (
        <div>
          <button type="button" onClick={() => navigate('/d/work/ferrets/zed?file=src%2Fentry.ts')}>
            Go dot
          </button>
          <button type="button" onClick={() => navigate('/d/work/ferrets/zed?file=src%2Fentry-ts')}>
            Go dash
          </button>
        </div>
      );
    };
    const view = await mount(
      <RouterProvider>
        <Host />
      </RouterProvider>,
    );
    const press = async (label: string): Promise<void> => {
      const button = [...view.container.querySelectorAll('button')].find(node => node.textContent === label);
      await interact(() => button?.click());
      await interact(async () => {
        for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setImmediate(resolve));
      });
    };
    try {
      await press('Go dot');
      expect(view.container.textContent).toContain('CONTENT-OF-DOT');
      await press('Back to Projects');
      expect(window.location.pathname).toBe('/d/work/projects/p1');
      await press('Go dash');
      expect(view.container.textContent).toContain('CONTENT-OF-DASH');
      await press('Back to Projects');
      await press('Go dot');
      expect(window.location.search).toBe('?file=src%2Fentry.ts');
      expect(view.container.textContent, 'the panel shows the file the address names').toContain('CONTENT-OF-DOT');
      expect(view.container.textContent).not.toContain('CONTENT-OF-DASH');
    } finally {
      await view.unmount();
    }
  });

  it('follows browser Back and Forward: A, Projects, B, Back twice shows A, Forward twice shows B', async () => {
    window.history.replaceState({}, '', '/d/work/projects/p1');
    const fixture: FsFixture = {
      files: {
        'src/entry.ts': { path: 'src/entry.ts', content: 'CONTENT-OF-DOT' },
        'src/entry-ts': { path: 'src/entry-ts', content: 'CONTENT-OF-DASH' },
      },
    };
    const Panel = createFilesPanel(fsClient(() => fixture, [])) as ComponentType<PanelProps>;
    const Host = () => {
      const { navigate } = useRouter();
      return window.location.pathname.startsWith('/d/work/ferrets/') ? (
        <div>
          <button type="button" onClick={() => navigate('/d/work/projects/p1')}>
            Open Projects
          </button>
          <Panel subject="zed" />
        </div>
      ) : (
        <div>
          <button type="button" onClick={() => navigate('/d/work/ferrets/zed?file=src%2Fentry.ts')}>
            Go dot
          </button>
          <button type="button" onClick={() => navigate('/d/work/ferrets/zed?file=src%2Fentry-ts')}>
            Go dash
          </button>
        </div>
      );
    };
    const view = await mount(
      <RouterProvider>
        <Host />
      </RouterProvider>,
    );
    const settle = () =>
      interact(async () => {
        for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setImmediate(resolve));
      });
    const press = async (label: string): Promise<void> => {
      const button = [...view.container.querySelectorAll('button')].find(node => node.textContent === label);
      await interact(() => button?.click());
      await settle();
    };
    const travel = async (delta: number): Promise<void> => {
      await interact(() => window.history.go(delta));
      await settle();
    };
    try {
      await press('Go dot');
      await press('Open Projects');
      await press('Go dash');
      expect(view.container.textContent).toContain('CONTENT-OF-DASH');
      await travel(-1);
      expect(window.location.pathname).toBe('/d/work/projects/p1');
      await travel(-1);
      expect(window.location.search).toBe('?file=src%2Fentry.ts');
      expect(view.container.textContent, 'Back twice: the panel shows A').toContain('CONTENT-OF-DOT');
      expect(view.container.textContent).not.toContain('CONTENT-OF-DASH');
      await travel(1);
      await travel(1);
      expect(window.location.search).toBe('?file=src%2Fentry-ts');
      expect(view.container.textContent, 'Forward twice: the panel shows B').toContain('CONTENT-OF-DASH');
      expect(view.container.textContent).not.toContain('CONTENT-OF-DOT');
    } finally {
      await view.unmount();
    }
  });

  it('opens nothing for an address with no file, or one that climbs out of the folder', async () => {
    for (const search of ['', '?file=..%2Fsecret']) {
      window.history.replaceState({}, '', `${ADDRESS}${search}`);
      const calls: FsCall[] = [];
      const Panel = createFilesPanel(fsClient(() => ({}), calls)) as ComponentType<PanelProps>;
      const view = await mount(<Panel subject="zed" />);
      await interact(async () => {
        for (let turn = 0; turn < 8; turn += 1) await Promise.resolve();
      });
      try {
        expect(calls.filter(call => call.route.endsWith('/fs/file'))).toEqual([]);
      } finally {
        await view.unmount();
      }
    }
  });
});

// The width set above replaces the window's own `innerWidth` (happy-dom's viewport getter): put that getter back after each
// test, so a later file in the same unit process that narrows the viewport to a phone is not run at 1,280.
const viewportWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
afterEach(() => {
  if (viewportWidth !== undefined) Object.defineProperty(window, 'innerWidth', viewportWidth);
});
