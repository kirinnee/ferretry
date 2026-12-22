import { ApiError, queryValue } from '@ferretry/kernel/contract';
import { serveEndpoints } from '@ferretry/kernel/manifest';
import { SkillsEndpoints, type SkillsApi } from '../contract/index.ts';

/** The four reads of the skills inventory. File reads remain limited to a listed path. */
export function inventoryRoutes(skills: SkillsApi) {
  return serveEndpoints(SkillsEndpoints, {
    forComposer: async ({ params: { ferretId } }) => {
      const listed = await skills.forComposer(ferretId);
      if (listed === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
      return listed;
    },
    ferretInventory: async ({ params: { ferretId } }) => {
      const listed = await skills.ferretInventory(ferretId);
      if (listed === undefined) throw new ApiError(404, `no ferret ${ferretId}`, 'not-found');
      return listed;
    },
    inventory: async () => await skills.inventory(),
    file: async ({ call }) => {
      const path = queryValue(call.request, 'path');
      if (path === undefined || path === '')
        throw new ApiError(400, 'query parameter "path" is required', 'invalid_path');
      const owner = queryValue(call.request, 'ferretId');
      const ferret = owner === undefined || owner === '' ? undefined : owner;
      if (ferret !== undefined && (await skills.ferretInventory(ferret)) === undefined)
        throw new ApiError(404, `no ferret ${ferret}`, 'not-found');
      const content = await skills.file(path, ferret);
      if (content === undefined) throw new ApiError(404, 'no listed skill has that path', 'not-found');
      return SkillsEndpoints.file.response.parse({ path, content });
    },
  });
}
