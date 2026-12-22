/**
 * The backup card on an account (owner Q6): off until a person turns it on, the refusal said in one sentence, turning it off
 * said to leave the repository alone, and a restore offered with the clone-first note for a folder that is not here.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AccountsSurface } from '../../../app/features/accounts/accounts-surface.tsx';
import { BACKUP_WORDS } from '../../../contract/index.ts';
import { buttonNamed, click, mount, q, settle } from '../../support/app-dom.ts';
import { NOW, octo, type ScriptOptions, scriptedGithub } from '../../support/scripted-github.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

async function open(options: ScriptOptions = {}) {
  const script = scriptedGithub({ accounts: [octo], ...options });
  const mounted = await mount(<AccountsSurface client={script.client} pollDelay={() => 5} now={() => NOW} />);
  mounts.push(mounted);
  await settle();
  return { ...script, root: mounted.container };
}

const SWITCH = 'input[role="switch"]';

describe('the backup switch', () => {
  it('is off by default and says what it does', async () => {
    const { root, calls } = await open();
    const toggle = q<HTMLInputElement>(root, SWITCH);
    expect(toggle.checked).toBe(false);
    expect(root.textContent).toContain('Back up these projects’ settings to a private repo');
    expect(root.textContent).toContain('octo-fake/ferretry-backup');
    expect(calls.some(call => call.route === 'PUT /v1/git-accounts/:id/backup/:owner')).toBe(false);
  });

  it('turning it on is a person’s press, and the answer is said', async () => {
    const { root, calls } = await open();
    await click(q(root, SWITCH));
    await settle();
    const put = calls.find(call => call.route === 'PUT /v1/git-accounts/:id/backup/:owner');
    expect(put?.init).toEqual({ params: { id: octo.id, owner: 'octo-fake' }, body: { enabled: true } });
    expect(q<HTMLInputElement>(root, SWITCH).checked).toBe(true);
    expect(root.textContent).toContain('Backup is on.');
  });

  it('shows what the press answered when the read after it fails', async () => {
    const failures: Record<string, unknown> = {};
    const { root } = await open({ failures });
    failures['GET /v1/git-accounts/:id/backup'] = new Error('away');
    await click(q(root, SWITCH));
    await settle();
    expect(root.textContent).toContain('Backup is on.');
    expect(q<HTMLInputElement>(root, SWITCH).checked).toBe(true);
  });

  it('GitHub refusing leaves it off, with the one sentence why', async () => {
    const { root } = await open({ refuseBackup: BACKUP_WORDS.creationRefused('acme') });
    await click(q(root, SWITCH));
    await settle();
    expect(q<HTMLInputElement>(root, SWITCH).checked).toBe(false);
    expect(root.textContent).toContain(BACKUP_WORDS.creationRefused('acme'));
  });

  it('turning it off says the repository on GitHub is left alone', async () => {
    const { root } = await open({
      backup: {
        account: octo.id,
        targets: [{ owner: 'octo-fake', kind: 'user', enabled: true, repo: 'octo-fake/ferretry-backup', projects: 2 }],
      },
    });
    expect(q<HTMLInputElement>(root, SWITCH).checked).toBe(true);
    await click(q(root, SWITCH));
    await settle();
    expect(root.textContent).toContain(BACKUP_WORDS.keptOnTurnOff);
  });

  it('a step-up refusal is said, and the switch stays where it was', async () => {
    const { root } = await open({
      failures: { 'PUT /v1/git-accounts/:id/backup/:owner': new Error('Unlock this machine first.') },
    });
    await click(q(root, SWITCH));
    await settle();
    expect(q<HTMLInputElement>(root, SWITCH).checked).toBe(false);
    expect(root.textContent).toContain('Unlock this machine first.');
  });
});

describe('the restore offer', () => {
  const offers = {
    account: octo.id,
    offers: [
      {
        owner: 'octo-fake',
        repo: 'octo-fake/ferretry-backup',
        projects: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Hello',
            folder: '~/work/hello',
            state: 'ready',
            remotes: [],
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            name: 'Gone',
            folder: '~/work/gone',
            state: 'folder-missing',
            remotes: ['https://github.com/octo-fake/gone'],
          },
        ],
      },
    ],
  } as const;

  it('offers “Restore N projects from your backup”, naming the folder that must be cloned first', async () => {
    const { root } = await open({ offers: structuredClone(offers) as never });
    expect(root.textContent).toContain('Restore 2 projects from your backup');
    expect(root.textContent).toContain('Gone · ~/work/gone · folder not on this machine — clone first');
  });

  it('restoring is a press, and lists what could not be brought back with the remote to clone', async () => {
    const { root, calls } = await open({
      offers: structuredClone(offers) as never,
      restored: {
        restored: [{ id: offers.offers[0].projects[0].id, name: 'Hello' }],
        skipped: [
          {
            id: offers.offers[0].projects[1].id,
            name: 'Gone',
            reason: 'folder not on this machine — clone first',
            remotes: ['https://github.com/octo-fake/gone'],
          },
        ],
      },
    });
    expect(calls.some(call => call.route === 'POST /v1/git-accounts/:id/backup/restore')).toBe(false);
    await click(buttonNamed(root, 'Restore 2 projects'));
    await settle();
    expect(calls.find(call => call.route === 'POST /v1/git-accounts/:id/backup/restore')?.init?.body).toEqual({
      owner: 'octo-fake',
      ids: offers.offers[0].projects.map(each => each.id),
    });
    expect(root.textContent).toContain('Restored: Hello.');
    expect(root.textContent).toContain(
      'Gone: folder not on this machine — clone first (https://github.com/octo-fake/gone)',
    );
  });

  it('no backup found draws no offer', async () => {
    const { root } = await open();
    expect(root.textContent).not.toContain('from your backup');
  });
});
