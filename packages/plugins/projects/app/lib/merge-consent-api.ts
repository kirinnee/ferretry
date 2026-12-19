/** What the Projects screens read of Git accounts' merge consent: another plugin's route, called by key. A read; it raises nothing. */
import { MergeConsentAnswerSchema, type MergeConsentAnswer } from '../features/project-setup/merging-model.ts';
import type { ProjectsClient } from './client.ts';

const MERGE_CONSENT_ROUTE = 'GET /v1/git-accounts/merge-consent/:project';

export const readMergeConsent = async (client: ProjectsClient, projectId: string): Promise<MergeConsentAnswer> =>
  MergeConsentAnswerSchema.parse(await client.call(MERGE_CONSENT_ROUTE, { params: { project: projectId } }));
