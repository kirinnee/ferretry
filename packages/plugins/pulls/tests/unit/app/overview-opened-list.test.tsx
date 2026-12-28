/** The whole list of repositories, once opened, is there again after Back and after a reload; a new visit starts short. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ScreenHrefProvider, useRouter } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, RouterProvider, settleUntil } from '@ferretry/app/testing';
import { OverviewRepositories } from '../../../app/features/overview/overview-parts.tsx';
import type { PullsClient } from '../../../app/lib/client.ts';
import { overview, PROJECT, view } from '../../fixtures/pulls-list-views.ts';

ensureDom();
const startAddress = window.location.href;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  window.history.replaceState(null, '', startAddress);
});

const NAMES = Array.from({ length: 12 }, (_, at) => `repo-${String(at + 1).padStart(2, '0')}`);
const watched = overview(
  view({
    repos: NAMES.map(name => ({
      repo: { provider: 'github', owner: 'octo', name },
      account: 'github-1',
      login: 'me',
      checkedAt: '2026-02-03T11:59:00Z',
      pulls: [],
    })),
  }),
);
/** Nothing read from GitHub: the same list from the project's own folders. */
const unread = overview(view({ watch: false, watchedBy: 'default', repos: [] }));
const record = [{ id: PROJECT, name: 'harbor', path: '/work/harbor', repos: NAMES.map(path => ({ path })) }];

const clientOf = (answer: unknown): PullsClient =>
  ({
    call: async (route: string) => (route === 'GET /v1/pulls/watch' ? answer : record),
  }) as unknown as PullsClient;

/** The Overview and one page a repository opens, told apart by the address as in the app. */
function Pages({ client }: { readonly client: PullsClient }) {
  const { navigate } = useRouter();
  if (!window.location.search.includes('tab=overview')) return <p data-away="">another tab</p>;
  return (
    <>
      <OverviewRepositories
        client={client}
        daemon="box"
        layout="narrow"
        onNavigate={() => undefined}
        project={PROJECT}
      />
      <button data-leave="" onClick={() => navigate('/d/box/projects/one?tab=prs')} type="button">
        leave
      </button>
    </>
  );
}
const app = (answer: unknown) => (
  <RouterProvider>
    <ScreenHrefProvider href={(_daemon, _plugin, screen) => `/d/box/${screen}`}>
      <Pages client={clientOf(answer)} />
    </ScreenHrefProvider>
  </RouterProvider>
);

const seen = (what: string): number => mounted?.container.querySelectorAll(what).length ?? 0;
const until = async (what: string): Promise<void> => await settleUntil(() => seen(what) > 0, what, interact);
const press = async (what: string): Promise<void> => {
  await until(what);
  await interact(() => must(mounted?.container.querySelector<HTMLElement>(what), what).click());
};

describe('the opened list of repositories', () => {
  it.each([
    ['read from GitHub', watched, '[data-repo-card]', 'repositories', 5],
    ['of the project’s own folders', unread, '[data-overview-local]', 'local', 8],
  ] as const)(
    '%s: whole again after Back and a reload, short on a new visit',
    async (_, answer, row, button, short) => {
      window.history.replaceState(null, '', '/d/box/projects/one?tab=overview');
      mounted = await mount(app(answer));
      await until(row);
      expect(seen(row)).toBe(short);
      await press(`[data-overview-all="${button}"]`);
      expect(seen(row)).toBe(12);
      await press('[data-leave]');
      await until('[data-away]');
      await interact(() => window.history.back());
      await until(row);
      expect(seen(row)).toBe(12);

      await mounted.unmount();
      mounted = await mount(app(answer));
      await until(row);
      expect(seen(row)).toBe(12);

      await mounted.unmount();
      window.history.pushState(null, '', '/d/box/projects/one?tab=overview');
      mounted = await mount(app(answer));
      await until(row);
      expect(seen(row)).toBe(short);
    },
  );

  it('is short on the same entry for another project', async () => {
    window.history.replaceState({ fyOverviewAll: 'another-project' }, '', '/d/box/projects/one?tab=overview');
    mounted = await mount(app(watched));
    await until('[data-repo-card]');
    expect(seen('[data-repo-card]')).toBe(5);
  });
});
