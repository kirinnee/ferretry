import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { ACP_RECORDS, FERRETRY_ACP_RECORDS } from '../contract/index.ts';
import { createAcpTranslator } from './lib/translator.ts';

/** The `tail` half for the runner's record file, whatever harness ran the agent: found by the format a harness names. */
export const acpTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'acp',
  format: ACP_RECORDS,
  translator: createAcpTranslator({ own: false }),
  channels: ['acp'],
};

/** The same file when Ferretry's own agent wrote it: its MCP Apps and compactions are rows too. */
export const ferretryAcpTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'acp',
  format: FERRETRY_ACP_RECORDS,
  translator: createAcpTranslator({ own: true }),
  channels: ['acp'],
};
