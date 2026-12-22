import { describe, expect, it } from 'bun:test';
import { readConfigText } from '@ferretry/std/yaml';
import type { SettingsProposal } from '../../../contract/index.ts';
import { proposedText } from '../../../app/lib/settings-copy.ts';
import {
  applyProposal,
  clearProposal,
  readCopyFiles,
  readCurrent,
  readProposal,
  sendCopy,
} from '../../../app/lib/settings-copy-api.ts';
import { type Call, refusal, scripted } from './support/client.ts';

const ID = '11111111-1111-4111-8111-111111111111';
const THEIRS = '22222222-2222-4222-8222-222222222222';
const READ = 'GET /v1/config/file';
const WRITE = 'PUT /v1/config/file';
const PROPOSAL: SettingsProposal = {
  from: 'laptop',
  receivedAt: '2026-12-18T10:00:00.000Z' as SettingsProposal['receivedAt'],
  revision: '11111111-1111-4111-8111-111111111111',
  files: [
    { collection: 'projects', text: 'consent:\n  merge: always\n' },
    { collection: 'loop-projects', text: 'review:\n  rounds: 2\n' },
  ],
};

describe('readCopyFiles', () => {
  it('reads both files by project id, an absent one as absent, and counts what the machine lists as wrong with it', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [READ]: (call: Call) =>
          call.query?.path === `projects/${ID}.yaml`
            ? { exists: true, text: 'consent: {merge: ask}\n', etag: 'e1', issues: [{}, {}] }
            : { exists: false, text: '', etag: 'absent' },
      },
      calls,
    );
    expect(await readCopyFiles(client, ID)).toEqual([
      { collection: 'projects', exists: true, text: 'consent: {merge: ask}\n', issues: 2 },
      { collection: 'loop-projects', exists: false, text: '', issues: 0 },
    ]);
    expect(calls.map(call => call.query?.path)).toEqual([`projects/${ID}.yaml`, `loop-projects/${ID}.yaml`]);
  });

  it('marks a refused or unreadable read as failed, never as an absent file', async () => {
    const refused = await readCopyFiles(scripted({ [READ]: refusal(403, 'no') }), ID);
    expect(refused.every(file => file.failed === true && !file.exists)).toBe(true);
    const odd = await readCopyFiles(scripted({ [READ]: { nonsense: true } }), ID);
    expect(odd.every(file => file.failed === true)).toBe(true);
  });
});

describe('sendCopy', () => {
  const SEND = 'PUT /v1/projects/:id/settings-proposal';

  it('puts the files on the other machine’s own project, and answers what it holds', async () => {
    const calls: Call[] = [];
    const client = scripted({ [SEND]: { proposal: PROPOSAL } }, calls);
    expect(await sendCopy(client, THEIRS, 'laptop', PROPOSAL.files)).toEqual(PROPOSAL);
    expect(calls.map(call => [call.route, call.params, call.body])).toEqual([
      [SEND, { id: THEIRS }, { from: 'laptop', files: PROPOSAL.files }],
    ]);
  });

  it('says so when the other machine answers it holds nothing, and quotes a refusal', async () => {
    await expect(sendCopy(scripted({ [SEND]: { proposal: null } }), THEIRS, 'laptop', PROPOSAL.files)).rejects.toThrow(
      'did not hold',
    );
    await expect(
      sendCopy(scripted({ [SEND]: refusal(422, 'projects: it may hold a credential') }), THEIRS, 'x', PROPOSAL.files),
    ).rejects.toThrow('may hold a credential');
  });
});

describe('the held proposal', () => {
  it('reads it, or none, and discards it', async () => {
    const GET = 'GET /v1/projects/:id/settings-proposal';
    expect(await readProposal(scripted({ [GET]: { proposal: PROPOSAL } }), ID)).toEqual(PROPOSAL);
    expect(await readProposal(scripted({ [GET]: { proposal: null } }), ID)).toBeNull();
    const calls: Call[] = [];
    expect(
      await clearProposal(
        scripted({ 'DELETE /v1/projects/:id/settings-proposal': { proposal: null } }, calls),
        ID,
        PROPOSAL.revision,
      ),
    ).toBeNull();
    // It names the revision that was reviewed, which is what the daemon matches before it drops anything.
    expect(calls.map(call => [call.route, call.params, call.query])).toEqual([
      ['DELETE /v1/projects/:id/settings-proposal', { id: ID }, { revision: PROPOSAL.revision }],
    ]);
  });

  it('reads this machine’s own text of each file the proposal names; an absent file is no text', async () => {
    const client = scripted({
      [READ]: (call: Call) =>
        call.query?.path === `projects/${ID}.yaml`
          ? { exists: true, text: 'consent:\n  merge: ask\n', etag: 'e1' }
          : { exists: false, text: 'ignored', etag: 'absent' },
    });
    expect(await readCurrent(client, ID, PROPOSAL)).toEqual({
      projects: { text: 'consent:\n  merge: ask\n', etag: 'e1', replacement: PROPOSAL.files[0]?.text },
      'loop-projects': { text: '', etag: 'absent', replacement: PROPOSAL.files[1]?.text },
    });
    expect(await readCurrent(client, ID, { ...PROPOSAL, files: [] })).toEqual({
      projects: { text: '', etag: '' },
      'loop-projects': { text: '', etag: '' },
    });
  });

  it('keeps a malformed target file separate while the other file has a checked replacement and etag', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [READ]: (call: Call) => ({
          exists: true,
          text: call.query?.path?.startsWith('projects/') ? 'setup: [unclosed' : 'review: {}\n',
          etag: 'reviewed',
        }),
        [WRITE]: { outcome: 'applied' },
      },
      calls,
    );
    const current = await readCurrent(client, ID, PROPOSAL);
    expect(current.projects.error).toContain('Read again');
    expect(current.projects.replacement).toBeUndefined();
    expect(current['loop-projects'].replacement).toBe(PROPOSAL.files[1]?.text);
    const results = await applyProposal(client, ID, PROPOSAL, current);
    expect(results.map(result => result.outcome)).toEqual(['refused', 'applied']);
    expect(calls.filter(call => call.route === WRITE).map(call => call.body)).toEqual([
      { path: `loop-projects/${ID}.yaml`, text: PROPOSAL.files[1]?.text, etag: 'reviewed' },
    ]);
  });

  it('marks refused reads, invalid responses and target issues per file without throwing away the proposal', async () => {
    for (const answer of [
      refusal(403, 'cannot read'),
      { nonsense: true },
      { exists: true, text: '{}\n', etag: 'e', issues: [{}] },
    ]) {
      const current = await readCurrent(scripted({ [READ]: answer }), ID, PROPOSAL);
      expect(current.projects.error).toContain('Read again');
      expect(current['loop-projects'].error).toContain('Read again');
    }
  });
});

const SEEN = {
  projects: { text: '', etag: `seen-projects/${ID}.yaml`, replacement: PROPOSAL.files[0]?.text },
  'loop-projects': { text: '', etag: `seen-loop-projects/${ID}.yaml`, replacement: PROPOSAL.files[1]?.text },
};

describe('applyProposal', () => {
  it('writes the copied runtime with the target’s own setup, and keeps an absent setup absent', async () => {
    const proposal: SettingsProposal = {
      ...PROPOSAL,
      files: [
        {
          collection: 'projects',
          text: 'defaults:\n  runtime: new\nsetup:\n  completedAt: 2026-12-01T10:00:00.000Z\n',
        },
      ],
    };
    for (const setup of ['setup:\n  completedAt: 2026-12-02T10:00:00.000Z\n', '']) {
      const calls: Call[] = [];
      const client = scripted({ [WRITE]: { outcome: 'applied' } }, calls);
      expect(
        await applyProposal(client, ID, proposal, {
          ...SEEN,
          projects: { text: setup, etag: 'seen', replacement: proposedText(proposal.files[0]!, setup) },
        }),
      ).toEqual([{ collection: 'projects', outcome: 'applied' }]);
      const body = calls[0]?.body as { text: string; etag: string };
      const read = readConfigText(body.text);
      expect(read.ok && read.read.value).toEqual({
        defaults: { runtime: 'new' },
        ...(setup === '' ? {} : { setup: { completedAt: '2026-12-02T10:00:00.000Z' } }),
      });
      expect(body.etag).toBe('seen');
    }
  });

  it('does not write when this machine’s setup cannot be read', async () => {
    const calls: Call[] = [];
    const result = await applyProposal(
      scripted({}, calls),
      ID,
      { ...PROPOSAL, files: [{ collection: 'projects', text: 'defaults:\n  runtime: new\n' }] },
      {
        ...SEEN,
        projects: { text: 'setup: [unclosed', etag: 'seen' },
      },
    );
    expect(result[0]?.outcome).toBe('refused');
    expect(calls).toEqual([]);
  });
  it('writes each file against the etag read when the diff was shown, and reads nothing again, and says which were applied and which held for the owner', async () => {
    const calls: Call[] = [];
    const client = scripted(
      {
        [READ]: () => ({ exists: true, text: 'changed since', etag: 'a-fresher-etag' }),
        [WRITE]: (call: Call) => ({
          outcome: (call.body as { path: string }).path.startsWith('projects/') ? 'pending' : 'applied',
        }),
      },
      calls,
    );
    expect(await applyProposal(client, ID, PROPOSAL, SEEN)).toEqual([
      { collection: 'projects', outcome: 'held' },
      { collection: 'loop-projects', outcome: 'applied' },
    ]);
    expect(calls.filter(call => call.route === READ)).toEqual([]);
    expect(calls.filter(call => call.route === WRITE).map(call => call.body)).toEqual([
      { path: `projects/${ID}.yaml`, text: PROPOSAL.files[0]?.text, etag: SEEN.projects.etag },
      { path: `loop-projects/${ID}.yaml`, text: PROPOSAL.files[1]?.text, etag: SEEN['loop-projects'].etag },
    ]);
  });

  it('answers a file the daemon refused with its own words and goes on to the next', async () => {
    const client = scripted({
      [READ]: { exists: false, text: '', etag: 'absent' },
      [WRITE]: (call: Call) => {
        if ((call.body as { path: string }).path.startsWith('projects/'))
          return refusal(409, 'the file changed since it was read');
        return { outcome: 'applied' };
      },
    });
    expect(await applyProposal(client, ID, PROPOSAL, SEEN)).toEqual([
      { collection: 'projects', outcome: 'refused', message: 'the file changed since it was read' },
      { collection: 'loop-projects', outcome: 'applied' },
    ]);
  });
});
