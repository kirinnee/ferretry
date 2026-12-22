import { afterEach, expect, test } from 'bun:test';
import { ensureDom, interact, mount, type Mounted } from '@ferretry/app/testing';
import { useFerretPull } from '../../../app/features/ferret-pr/use-ferret-pull.ts';
import { useIssues } from '../../../app/features/issues/use-issues.ts';
import { useReleases } from '../../../app/features/releases/use-releases.ts';
import type { PullsClient } from '../../../app/lib/client.ts';

ensureDom();
let mounted: Mounted | undefined;
const show = async (state: DocumentVisibilityState) =>
  await interact(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    document.dispatchEvent(new Event('visibilitychange'));
  });
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  Reflect.deleteProperty(document, 'visibilityState');
});

const readers: readonly [string, (client: PullsClient) => unknown, readsOnEvent: number][] = [
  ['Releases', client => useReleases(client, 'p1'), 1],
  ['the ferret PR strip', client => useFerretPull(client, 'f1'), 1],
  ['Issues', client => useIssues(client, 'p1'), 0],
];

test.each(readers)(
  '%s asks nothing while the tab is hidden, and once when it is shown again',
  async (_, use, onEvent) => {
    let reads = 0;
    const listeners = new Set<(change: { project: string }) => void>();
    const client = {
      call: async () => {
        reads += 1;
        throw new Error('offline');
      },
      subscribe: (_event: unknown, listener: (change: { project: string }) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    } as unknown as PullsClient;
    const changed = async () =>
      await interact(() => {
        for (const listener of listeners) listener({ project: 'p1' });
      });
    const Reader = () => (use(client), null);
    mounted = await mount(<Reader />);
    expect(reads).toBe(1);
    await changed();
    expect(reads).toBe(1 + onEvent);
    await show('hidden');
    await changed();
    expect(reads).toBe(1 + onEvent);
    await show('visible');
    expect(reads).toBe(2 + onEvent);
  },
);
