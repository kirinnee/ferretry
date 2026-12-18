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
import type { ReadCopyFile } from './settings-copy.ts';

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

/** Discards what is held (also what follows a full apply). */
export const clearProposal = async (client: ProjectsClient, projectId: string): Promise<void> => {
  await client.call('DELETE /v1/projects/:id/settings-proposal', { params: { id: projectId } });
};

/** This machine's own current text of each file the proposal names, for the diff. An absent file reads as no text. */
export const readCurrent = async (
  client: ProjectsClient,
  projectId: string,
  proposal: SettingsProposal,
): Promise<Readonly<Record<CopyableSetting, string>>> => {
  const held: Record<CopyableSetting, string> = { projects: '', 'loop-projects': '' };
  for (const file of proposal.files) {
    const view = FileViewSchema.parse(
      await client.call('GET /v1/config/file', { query: { path: copyableSettingPath(file.collection, projectId) } }),
    );
    held[file.collection] = view.exists ? view.text : '';
  }
  return held;
};

/** How one file's write ended: in effect, held for this machine's owner (it widens something), or refused with the daemon's words. */
export type AppliedFile =
  | { readonly collection: CopyableSetting; readonly outcome: 'applied' }
  | { readonly collection: CopyableSetting; readonly outcome: 'held' }
  | { readonly collection: CopyableSetting; readonly outcome: 'refused'; readonly message: string };

/**
 * Writes each file through `PUT /v1/config/file`, against the etag it was read at, so a file that moved meanwhile is
 * refused rather than overwritten, and a loosening is held as it always is. Never throws: each file answers for itself.
 */
export const applyProposal = async (
  client: ProjectsClient,
  projectId: string,
  proposal: SettingsProposal,
): Promise<readonly AppliedFile[]> => {
  const done: AppliedFile[] = [];
  for (const file of proposal.files) {
    const path = copyableSettingPath(file.collection, projectId);
    try {
      const view = FileViewSchema.parse(await client.call('GET /v1/config/file', { query: { path } }));
      const put = PutResultSchema.parse(
        await client.call('PUT /v1/config/file', { body: { path, text: file.text, etag: view.etag } }),
      );
      done.push({ collection: file.collection, outcome: put.outcome === 'pending' ? 'held' : 'applied' });
    } catch (cause) {
      done.push({ collection: file.collection, outcome: 'refused', message: reasonOf(cause) });
    }
  }
  return done;
};
