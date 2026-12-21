/**
 * "COPY SETTINGS TO…", THE CALLS. The phone is the courier: it reads this machine's two settings files for a project
 * through the config routes the daemon already serves, puts them on the other machine as a held proposal, and, on that
 * machine, applies one through the same config-file write every edit goes through. No machine talks to another.
 */
import { z } from 'zod';
import {
  COPYABLE_SETTINGS,
  type CopyableSetting,
  copyableSettingPath,
  type SettingsCopyFile,
  type SettingsProposal,
  SettingsProposalAnswerSchema,
} from '../../contract/index.ts';
import { type ProjectsClient, reasonOf } from './client.ts';
import { proposedText, type ReadCopyFile } from './settings-copy.ts';

const FileViewSchema = z.looseObject({
  exists: z.boolean(),
  text: z.string(),
  etag: z.string().min(1),
  issues: z.array(z.unknown()).optional(),
});
const PutResultSchema = z.looseObject({ outcome: z.enum(['applied', 'pending']) });

/** The project's settings files as they are now. A file that cannot be read is marked so, never taken for an absent one. */
export const readCopyFiles = async (client: ProjectsClient, projectId: string): Promise<readonly ReadCopyFile[]> =>
  await Promise.all(
    COPYABLE_SETTINGS.map(async (collection): Promise<ReadCopyFile> => {
      try {
        const view = FileViewSchema.parse(
          await client.call('GET /v1/config/file', { query: { path: copyableSettingPath(collection, projectId) } }),
        );
        return { collection, exists: view.exists, text: view.text, issues: view.issues?.length ?? 0 };
      } catch {
        return { collection, exists: false, text: '', issues: 0, failed: true };
      }
    }),
  );

/** Puts `files` on the other machine, held for its owner. Answers what is held there now. */
export const sendCopy = async (
  target: ProjectsClient,
  targetProjectId: string,
  from: string,
  files: readonly SettingsCopyFile[],
): Promise<SettingsProposal> => {
  const answer = SettingsProposalAnswerSchema.parse(
    await target.call('PUT /v1/projects/:id/settings-proposal', {
      params: { id: targetProjectId },
      body: { from, files },
    }),
  );
  if (answer.proposal === null) throw new Error('the other machine did not hold the settings');
  return answer.proposal;
};

/** What this machine holds from another one for the project, or `null`. */
export const readProposal = async (client: ProjectsClient, projectId: string): Promise<SettingsProposal | null> =>
  SettingsProposalAnswerSchema.parse(
    await client.call('GET /v1/projects/:id/settings-proposal', { params: { id: projectId } }),
  ).proposal;

/**
 * Discards the proposal the owner reviewed (also what follows a full apply): the daemon drops it only if it is still the one
 * received at `reviewedAt`, and answers what it holds now, so a newer proposal that arrived meanwhile is kept and returned.
 */
export const clearProposal = async (
  client: ProjectsClient,
  projectId: string,
  reviewedAt: SettingsProposal['receivedAt'],
): Promise<SettingsProposal | null> =>
  SettingsProposalAnswerSchema.parse(
    await client.call('DELETE /v1/projects/:id/settings-proposal', {
      params: { id: projectId },
      query: { receivedAt: reviewedAt },
    }),
  ).proposal;

/** This machine's own file as it was read: its text (none when absent) and the etag a write against it must carry. */
export interface CurrentFile {
  readonly text: string;
  readonly etag: string;
  /** The checked replacement shown in the diff. Apply sends these exact bytes. */
  readonly replacement?: string;
  /** This file cannot be applied; the other files remain reviewable. */
  readonly error?: string;
}

/**
 * This machine's own current text of each file the proposal names, for the diff, with the etag it was read at. An absent
 * file reads as no text. The apply writes against these etags: it is the very text the owner looked at that is replaced.
 */
export const readCurrent = async (
  client: ProjectsClient,
  projectId: string,
  proposal: SettingsProposal,
): Promise<Readonly<Record<CopyableSetting, CurrentFile>>> => {
  // A file the proposal does not name is not read and never written: its entry is empty and nothing looks at it.
  const held: Record<CopyableSetting, CurrentFile> = {
    projects: { text: '', etag: '' },
    'loop-projects': { text: '', etag: '' },
  };
  for (const file of proposal.files) {
    try {
      const view = FileViewSchema.parse(
        await client.call('GET /v1/config/file', { query: { path: copyableSettingPath(file.collection, projectId) } }),
      );
      const text = view.exists ? view.text : '';
      held[file.collection] = { text, etag: view.etag };
      if ((view.issues?.length ?? 0) > 0)
        throw new Error('This machine’s settings have a problem. Read again before applying.');
      held[file.collection] = { text, etag: view.etag, replacement: proposedText(file, text) };
    } catch {
      held[file.collection] = {
        ...held[file.collection],
        error: 'This machine’s settings could not be read safely. Read again before applying.',
      };
    }
  }
  return held;
};

/** How one file's write ended: in effect, held for this machine's owner (it widens something), or refused with the daemon's words. */
export type AppliedFile =
  | { readonly collection: CopyableSetting; readonly outcome: 'applied' }
  | { readonly collection: CopyableSetting; readonly outcome: 'held' }
  | { readonly collection: CopyableSetting; readonly outcome: 'refused'; readonly message: string };

/**
 * Writes each file through `PUT /v1/config/file`, against the etag it was read at when the diff was shown (`current`), so a
 * file that moved since the owner looked is refused rather than overwritten, and a loosening is held as it always is.
 * Never throws: each file answers for itself.
 */
export const applyProposal = async (
  client: ProjectsClient,
  projectId: string,
  proposal: SettingsProposal,
  current: Readonly<Record<CopyableSetting, CurrentFile>>,
): Promise<readonly AppliedFile[]> => {
  const done: AppliedFile[] = [];
  for (const file of proposal.files) {
    const path = copyableSettingPath(file.collection, projectId);
    try {
      const seen = current[file.collection];
      if (seen.error !== undefined || seen.replacement === undefined || seen.etag === '')
        throw new Error(seen.error ?? 'Read this file again before applying.');
      const put = PutResultSchema.parse(
        await client.call('PUT /v1/config/file', {
          body: { path, text: seen.replacement, etag: seen.etag },
        }),
      );
      done.push({ collection: file.collection, outcome: put.outcome === 'pending' ? 'held' : 'applied' });
    } catch (cause) {
      done.push({ collection: file.collection, outcome: 'refused', message: reasonOf(cause) });
    }
  }
  return done;
};
