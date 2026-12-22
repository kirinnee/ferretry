import { endpoint, endpoints } from '@ferretry/kernel/contract';
import {
  FerretSkillsSchema,
  FerretSkillsInventorySchema,
  MachineSkillsInventorySchema,
  SkillFileSchema,
} from './wire.ts';

/** Skills' four JSON reads, shared by the daemon and app. */
export const SkillsEndpoints = endpoints({
  forComposer: endpoint('GET /v1/ferrets/:ferretId/skills', { response: FerretSkillsSchema }),
  ferretInventory: endpoint('GET /v1/ferrets/:ferretId/skills/inventory', { response: FerretSkillsInventorySchema }),
  inventory: endpoint('GET /v1/skills', { response: MachineSkillsInventorySchema }),
  file: endpoint('GET /v1/skills/file', { response: SkillFileSchema }),
});
