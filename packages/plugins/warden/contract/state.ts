import { defineConfig, defineState } from '@ferretry/kernel/contract';
export { LadderNudgeSchema, LadderRetrySchema, LadderRestartCountsSchema, type LadderNudge } from './ladder-state.ts';
import { StopChainsFileSchema, StopsFileSchema } from './stops-state.ts';
import {
  effectiveWardenConfig,
  EpisodeKeyFileSchema,
  JevChecksFileSchema,
  RememberedFileSchema,
  WardenFileSchema,
  WardenStateFileSchema,
  wardenLoosens,
  wardenNotes,
} from './wire.ts';
import { OnePressPlanFileSchema } from './one-press.ts';
import { WardenSetupAnswerFileSchema } from './setup-answer.ts';

/** `state/warden/state.json`: sweep memory, blessings, the move ledger, daily statistics. */
export const WARDEN_STATE = defineState({
  name: 'state',
  path: 'state.json',
  store: 'json',
  format: 1,
  schema: WardenStateFileSchema,
});
/**
 * The secret the command prompts' episodes are keyed with (see `EpisodeKeyFileSchema`). `0600`. A damaged file does NOT stop the
 * Warden (the narrower reading below): only the command prompts fail closed, because the key cannot be had (nothing is pressed,
 * every prompt goes to the notice path), and the file is never regenerated behind the owner's back: `update` answers the damage
 * (never `undefined`) while it stands, the kernel journals the damage, and the next look finds the file again once it is repaired
 * or moved aside.
 */
export const WARDEN_EPISODE_KEY = defineState({
  name: 'episode-key',
  path: 'episode-key.json',
  store: 'json',
  format: 1,
  schema: EpisodeKeyFileSchema,
  maxBytes: 1024,
  mode: 0o600,
  onDamaged: {
    narrower: 'the sweeps and the notices go on; command prompts are never approved, and each goes to the notice path',
  },
});
/**
 * `state/warden/stops.json`: the open points of "every stop needs somebody who takes it over". Written BEFORE the act each is about.
 * A damaged file reads as no open point (the narrower reading: nothing new is asked), and the Warden then asks before an act and does
 * not stop (`StopLadderService.report` throws while the store cannot be written).
 */
export const WARDEN_STOPS = defineState({
  name: 'stops',
  path: 'stops.json',
  store: 'json',
  format: 1,
  schema: StopsFileSchema,
  maxBytes: 1_048_576,
  onDamaged: {
    narrower: 'reads as no open stop: nothing new is asked, and the Warden asks before an act and does not stop',
  },
});
/**
 * `state/warden/stop-chains.json`: the two chain facts of a stop (`tellLeads`, `ownerHasItem`) by stop key, beside `stops.json` so that file
 * keeps its shape. Damaged: the stops are opened all the same, with no chain line and no knowledge that the owner has an item.
 */
export const WARDEN_STOP_CHAINS = defineState({
  name: 'stop-chains',
  path: 'stop-chains.json',
  store: 'json',
  format: 1,
  schema: StopChainsFileSchema,
  maxBytes: 1_048_576,
  onDamaged: {
    narrower: 'reads as no chain fact: no line to the leads above, and the owner may hear of a stop once more',
  },
});
/** Investigation reports, one markdown file each (and its provenance sidecar). Read through the guarded `report` route only. */
export const WARDEN_REPORTS = defineState({ name: 'reports', path: 'reports/*', store: 'opaque', format: 1 });
/** Jev's checks, one file per UTC day. */
export const WARDEN_JEV_CHECKS = defineState({
  name: 'jev-checks',
  path: 'jev-checks/*.json',
  store: 'json',
  format: 1,
  schema: JevChecksFileSchema,
});
/**
 * Blessings ("leave it alone"). A blessing only ever makes the warden hold back, so a damaged file reading as none is
 * the narrower reading the contract allows: the warden judges every ferret again. It grants nothing.
 */
export const WARDEN_REMEMBERED = defineState({
  name: 'remembered',
  path: 'remembered.json',
  store: 'json',
  format: 1,
  schema: RememberedFileSchema,
  onDamaged: { narrower: 'reads as no blessings: the warden judges every ferret again' },
});

/**
 * `state/warden/one-press.json`: the plan of the last one-press save (settings and login marks in one save), so a daemon that
 * ended part-way can say which files are in effect. Its own small file (a new fact, no format step). Damaged: no report, nothing else stops.
 */
export const WARDEN_ONE_PRESS = defineState({
  name: 'one-press',
  path: 'one-press.json',
  store: 'json',
  format: 1,
  schema: OnePressPlanFileSchema,
  maxBytes: 32768,
  onDamaged: { narrower: 'a save that did not finish is not reported; every file stays as it is' },
});

/** `config/warden.yaml`: loosening edits (a bigger cap, a new act it may take alone, a layer on) wait for the owner. */
export const WARDEN_CONFIG = defineConfig({
  file: 'warden.yaml',
  names: {
    'layers.jev': 'Jev judges what looks stuck',
    'layers.llm': 'A model looks into what is stuck',
    'caps.jevUsdPerDay': 'Most Jev may spend in a day, in dollars',
    'caps.investigationUsdPerDay': 'Most looks into a problem may cost in a day, in dollars',
    'caps.maxInvestigationsPerHour': 'Looks into a problem in an hour',
    'autoMove.enabled': 'Move a ferret whose login has run out',
    'autoMove.maxMovesPerHour': 'Moves of a ferret in an hour',
    'autoMove.waitMinutes': 'Minutes to wait for jobs before a move',
    'autoMove.minHeadroomPercent': 'Room a login must have left, in percent',
    'revive.enabled': 'Start ferrets again after a restart',
    intervalMinutes: 'Minutes between two rounds of the Warden',
    unattendedMinutes: 'Minutes without a word before a ferret counts as left alone',
    maxAssignedWardens: 'Wardens at once',
  },
  inForce: written => effectiveWardenConfig(written ?? {}),
  schema: WardenFileSchema,
  axis: 'configure',
  loosens: wardenLoosens,
  notes: wardenNotes,
});

/**
 * `state/warden/setup-answer.json`: whether a PERSON answered the Warden's setup (`saved`, `skipped` or `declined`) and when. It is the ONLY
 * thing that tells a person's answer from the default's, so a machine without it has had no answer, whatever `warden.yaml` says. Damaged
 * reads as no answer: the one quiet offer may be shown once more, and the next answer made repairs the file.
 */
export const WARDEN_SETUP_ANSWER = defineState({
  name: 'setup-answer',
  path: 'setup-answer.json',
  store: 'json',
  format: 1,
  schema: WardenSetupAnswerFileSchema,
  maxBytes: 512,
  onDamaged: { narrower: 'reads as no answer: the one quiet offer may be shown once more' },
});
