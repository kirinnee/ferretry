import type { FerretTailImplementation } from '@ferretry/core-ferrets/contract';
import { OPENCODE_TAIL_FORMAT } from '../contract/index.ts';
import { opencodeChannels } from './channel.ts';
import { opencodeRowsHalf } from './lib/rows-half.ts';
import { createOpenCodeTranslator } from './lib/translator.ts';

export { createOpenCodeTranslator } from './lib/translator.ts';
export { readPlan, type ReadPlan } from './lib/cursor.ts';
export type { OpenCodeRow } from './lib/rows.ts';
export { OPENCODE_ROWS } from './lib/rows-half.ts';

/** OpenCode's `tail` half: its translator, the rows it reads from the database, and the channels a send can take. */
export const opencodeTailImplementation: FerretTailImplementation = {
  half: 'tail',
  plugin: 'opencode',
  translator: createOpenCodeTranslator(),
  channels: opencodeChannels,
  format: OPENCODE_TAIL_FORMAT,
  rows: opencodeRowsHalf,
};
