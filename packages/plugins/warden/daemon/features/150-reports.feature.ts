import { posix } from 'node:path';
import { type WardenContext, REPORTS_DIRECTORY } from './shared.ts';
import type { WardenFeature } from './types.ts';
import type { WardenApi } from '../subsystem-types.ts';

function register({ reader }: Pick<WardenContext, 'reader'>) {
  const port: Partial<WardenApi> = {
    verdicts: async scope => await reader.readVerdicts(undefined, scope),

    report: async reportPath => await reader.readReportAt(posix.join(REPORTS_DIRECTORY, posix.basename(reportPath))),
  };
  return { bindings: {}, port };
}

export default {
  id: 'reports',
  register: context => {
    const { bindings, ...served } = register(context);
    Object.assign(context.late, bindings);
    return served;
  },
} satisfies WardenFeature;
