import { describe, expect, it } from 'bun:test';
import { interact, mount, settleUntil } from '@ferretry/app/testing';
import type { ProjectInfo } from '../../../contract/index.ts';
import { useMissingFolders } from '../../../app/features/move-folder/use-missing-folders.ts';
import type { ProjectsClient } from '../../../app/lib/client.ts';
import { type Call, scripted } from './support/client.ts';

const FOLDER = 'GET /v1/projects/:id/folder';
type Row = Pick<ProjectInfo, 'id' | 'path'>;
const row = (letter: string): Row => ({
  id: `00000000-0000-4000-8000-00000000000${letter}` as ProjectInfo['id'],
  path: `/work/${letter}`,
});
const A = row('a');
const B = row('b');
const C = row('c');

function Missing({
  client,
  projects,
}: {
  readonly client: ProjectsClient | undefined;
  readonly projects: readonly Row[];
}) {
  const missing = useMissingFolders(client, projects);
  return <output>{[...missing].sort().join(',') || 'none'}</output>;
}

describe('useMissingFolders', () => {
  it('marks only the projects whose folder the daemon says is not there; a read that fails marks nothing', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [FOLDER]: (call: Call) => {
          if (call.params?.id === A.id) return { present: false };
          if (call.params?.id === B.id) return { present: true };
          return new Error('the daemon did not answer');
        },
      },
      calls,
    );
    const { container, unmount } = await mount(<Missing client={client} projects={[A, B, C]} />);
    await settleUntil(() => container.textContent === A.id, 'the missing folder', interact);
    expect(calls.map(call => call.params?.id).sort()).toEqual([A.id, B.id, C.id]);
    await unmount();
  });

  it('reads again when a project’s folder changes, not when the same projects come in a new array', async () => {
    const calls: Call[] = [];
    const client = scripted({ [FOLDER]: (call: Call) => ({ present: call.params?.id !== A.id }) }, calls);
    const { container, render, unmount } = await mount(<Missing client={client} projects={[A]} />);
    await settleUntil(() => container.textContent === A.id, 'the missing folder', interact);
    await render(<Missing client={client} projects={[{ ...A }]} />);
    expect(calls).toHaveLength(1);
    await render(<Missing client={client} projects={[{ ...A, path: '/work/moved' }]} />);
    await settleUntil(() => calls.length === 2, 'the read after the move', interact);
    await unmount();
  });

  it('a folder that came back unmarks its project, and with no client nothing is read or marked', async () => {
    let present = false;
    const client = scripted({ [FOLDER]: () => ({ present }) });
    const { container, render, unmount } = await mount(<Missing client={client} projects={[A]} />);
    await settleUntil(() => container.textContent === A.id, 'the missing folder', interact);
    present = true;
    await render(<Missing client={client} projects={[{ ...A, path: '/work/back' }]} />);
    await settleUntil(() => container.textContent === 'none', 'the folder back', interact);
    await render(<Missing client={undefined} projects={[A]} />);
    expect(container.textContent).toBe('none');
    await unmount();
  });

  it('a read that answers after the list moved on is dropped', async () => {
    let release: (answer: { present: boolean }) => void = () => undefined;
    const slow = new Promise<{ present: boolean }>(resolve => {
      release = resolve;
    });
    const client = scripted({ [FOLDER]: () => slow });
    const { container, unmount } = await mount(<Missing client={client} projects={[A]} />);
    await unmount();
    release({ present: false });
    expect(container.textContent ?? '').toBe('');
  });
});
