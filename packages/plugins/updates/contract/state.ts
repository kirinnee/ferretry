/**
 * Updates' declared files (§9.2): what the last check found, the report the last update left, the update's own log
 * and `config/updates.yaml`. The manifest declares them; the daemon half reads and writes them through the kernel.
 */
import { InstantSchema } from '@ferretry/std';
import { defineConfig, defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { type UpdateReport, UpdateCheckSchema, UpdateReportSchema } from './view.ts';
import { UpdatesConfigSchema, updatesLoosens } from './wire.ts';

/** Today's `state/update/latest.json`: the last answer GitHub gave, so a restart inside the six hours asks nothing. */
export const UPDATES_LATEST = defineState({
  name: 'latest',
  path: 'update/latest.json',
  store: 'json',
  format: 1,
  schema: UpdateCheckSchema,
});
/** Today's `state/update/report.json`: the one thing that crosses the restart, written by the update when it ends. */
export const UPDATES_REPORT = defineState({
  name: 'report',
  path: 'update/report.json',
  store: 'json',
  format: 1,
  schema: UpdateReportSchema,
});
/** The latest starts by the press on the preview: on disk, because every update restarts the daemon that would count them. */
export const UPDATES_PRESSES = defineState({
  name: 'presses',
  path: 'update/presses.json',
  store: 'json',
  format: 1,
  schema: z.strictObject({ starts: z.array(InstantSchema).max(16) }),
  maxBytes: 4 * 1024, // 16 times, at most ~500 bytes
});
/**
 * Where the update the `fy` CLI runs keeps its looks at how the data is stored (`update/forms.json`, beside the report). The
 * daemon declares and reads only the files above, so this one is a stranger to it and is neither read nor called damaged.
 * `UPDATES_STATE_ID` is the folder under `state/` that holds Updates' files: the manifest's `id`, which a test pins.
 */
export const UPDATES_STATE_ID = 'updates';
export const UPDATES_FORMS_FILE = 'update/forms.json';
/** The output of the update process the daemon started. */
export const UPDATES_LOG = defineState({ name: 'log', path: 'update.log', store: 'opaque', format: 1 });

export const UPDATES_CONFIG = defineConfig({
  file: 'updates.yaml',
  schema: UpdatesConfigSchema,
  axis: 'configure',
  loosens: updatesLoosens,
});

/** The on-disk transaction report consumed by the daemon through UPDATES_REPORT. */
export function serializeUpdateReport(report: UpdateReport): string {
  return `${JSON.stringify({ format: UPDATES_REPORT.format, ...UpdateReportSchema.parse(report) }, null, 2)}\n`;
}
