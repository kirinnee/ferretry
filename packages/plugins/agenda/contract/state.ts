import { type ConfigDef, defineConfig, defineState, neverLoosens } from '@ferretry/kernel/contract';
import {
  AgendaConfigSchema,
  BuzzRecordSchema,
  ModesFileSchema,
  NoticesFileSchema,
  NudgesFileSchema,
  RestNudgesFileSchema,
  SeenFileSchema,
} from './wire.ts';

/** `state/agenda/seen.json`: when the owner last saw each ask, so an unread badge can clear. */
export const SEEN = defineState({ name: 'seen', path: 'seen.json', store: 'json', format: 1, schema: SeenFileSchema });
/** The buzz ledger: one line per moment the phone was buzzed, so a restart never buzzes twice. */
export const BUZZES = defineState({
  name: 'buzzes',
  path: 'buzzes.jsonl',
  store: 'jsonl',
  format: 1,
  schema: BuzzRecordSchema,
});
/** Each ferret's own recorded agenda mode; a recorded value always wins over the machine default. */
export const MODES = defineState({
  name: 'modes',
  path: 'modes.json',
  store: 'json',
  format: 1,
  schema: ModesFileSchema,
});

/** The turn-end nudge each ferret holds until another sender reaches it, so a restart never lets a nudge repeat. */
export const NUDGES = defineState({
  name: 'nudges',
  path: 'nudges.json',
  store: 'json',
  format: 1,
  schema: NudgesFileSchema,
});

/** The rest nudge's counters per ferret and item: what keeps a silent ferret from being nudged past its cap, across a restart. */
export const REST_NUDGES = defineState({
  name: 'rest-nudges',
  path: 'rest-nudges.json',
  store: 'json',
  format: 1,
  schema: RestNudgesFileSchema,
});

/** Since when a notice counts, and which told ones the owner has seen (`daemon/lib/notices.ts`). */
export const NOTICES = defineState({
  name: 'notices',
  path: 'notices.json',
  store: 'json',
  format: 1,
  schema: NoticesFileSchema,
  // At most 500 marks (`SEEN_KEPT`), each under 130 bytes even with the longest id and version a number can write: 65 kB, so twice that is room.
  maxBytes: 128 * 1024,
});

/** `config/agenda.yaml`: nothing here widens authority or spend. */
export const AGENDA_CONFIG = defineConfig({
  file: 'agenda.yaml',
  names: {
    agendaMode: 'Agenda for new ferrets',
    agendaNudge: 'Remind a ferret that asks without the agenda',
    deadlineWarnHours: 'Warn before a deadline, in hours',
  },
  schema: AgendaConfigSchema,
  axis: 'configure',
  loosens: neverLoosens,
}) as ConfigDef;
