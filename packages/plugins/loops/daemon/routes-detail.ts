import type { CallContext } from '@ferretry/kernel/contract';
import { RoundDetailSchema } from '../contract/index.ts';
import type { RoundDetailService } from './lib/rounds/detail-service.ts';
import { answer, param } from './routes.ts';

export const detailRoutes = (service: RoundDetailService) => ({
  'GET /v1/rounds/:task/detail': async (call: CallContext) =>
    await answer(async () => RoundDetailSchema.parse(await service.show(param(call, 'task')))),
});
