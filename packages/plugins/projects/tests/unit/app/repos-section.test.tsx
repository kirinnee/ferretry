import { describe, expect, it } from 'bun:test';
import { mount, settleUntil, interact } from '@ferretry/app/testing';
import { ProjectRefSchema } from '../../../contract/index.ts';
import { ReposSection } from '../../../app/features/project-setup/sections/repos-section.tsx';

const ANSWER = {
  repos: [{ path: 'zinc', remote: 'https://github.com/AtomiCloud/nitroso.zinc', provider: 'github' as const }],
  truncated: false,
};

describe('ReposSection', () => {
  it('shows the live count while it reads, then the rows and the older projects inside', async () => {
    let finish: () => void = () => {};
    const states: string[] = [];
    const read = (onProgress: (p: { foldersChecked: number; reposFound: number }) => void) =>
      new Promise<typeof ANSWER>(resolve => {
        onProgress({ foldersChecked: 312, reposFound: 3 });
        finish = () => resolve(ANSWER);
      });
    const mounted = await mount(
      <ReposSection
        read={read}
        contains={[ProjectRefSchema.parse({ id: '99999999-9999-4999-8999-999999999999', name: 'zinc' })]}
        onState={s => states.push(s)}
      />,
    );
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('312 folders checked · 3 repos found'),
      'the live count',
      interact,
    );
    expect(mounted.container.querySelector('[data-repos="scanning"]')).not.toBeNull();
    await interact(async () => finish());
    await settleUntil(() => mounted.container.querySelector('[data-repos="ready"]') !== null, 'the rows', interact);
    expect(mounted.container.querySelector('[data-repo-row]')?.textContent).toContain('AtomiCloud/nitroso.zinc');
    expect(mounted.container.querySelector('[data-repos-contains]')?.textContent).toContain(
      'zinc is also its own project',
    );
    expect(states).toEqual(['scanning', 'ready']);
    await mounted.unmount();
  });

  it('says so when there are no repos', async () => {
    const mounted = await mount(<ReposSection read={async () => ({ repos: [], truncated: false })} />);
    await settleUntil(
      () => (mounted.container.textContent ?? '').includes('No repos found'),
      'the empty line',
      interact,
    );
    await mounted.unmount();
  });
});
