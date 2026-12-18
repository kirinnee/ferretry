/** What the Projects screens read of Browsers' profiles: another plugin's route, called by key. A read; it raises nothing. */
import { ProfileListSchema } from '../features/project-setup/home-profile-model.ts';
import type { ProjectsClient } from './client.ts';

const PROFILES_ROUTE = 'GET /v1/browser/identities';

/** The names of the profiles this machine's browser has, in the order it lists them. */
export const readBrowserProfiles = async (client: ProjectsClient): Promise<readonly string[]> =>
  ProfileListSchema.parse(await client.call(PROFILES_ROUTE)).identities.map(row => row.identity);
