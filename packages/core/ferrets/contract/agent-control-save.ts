import { z } from 'zod';
import { type AgentControl, AgentControlSchema } from './state/limits.state.ts';

/**
 * `PATCH /v1/ferrets/agent-control` (docs/config-files.md, rule 3): ONE switch, or a few, of "what agents may control",
 * saved as the person's own change. The route names the switches it was given and nothing else: it never takes a text, a
 * file name or any other key of `limits.yaml`, so a change that waits in the same file (a ferret's `files: true`, say)
 * is neither put into effect nor discarded by it unless it is the SAME switch.
 */
const SWITCHES = AgentControlSchema.shape;

export const AgentControlSaveSchema = z
  .strictObject({
    terminals: SWITCHES.terminals.optional(),
    browsers: SWITCHES.browsers.optional(),
    files: SWITCHES.files.optional(),
    ferretrySettings: SWITCHES.ferretrySettings.optional(),
    pageScripts: SWITCHES.pageScripts.optional(),
    /** The etag of `limits.yaml` on disk the form read (`GET /v1/config/file`): a file that moved since is a `409`. */
    etag: z.string().min(1).max(200).optional(),
  })
  .refine(body => Object.keys(body).some(key => key !== 'etag'), { message: 'name at least one switch' });
export type AgentControlSave = z.infer<typeof AgentControlSaveSchema>;

/**
 * What the save came to. `agentControl` is the version IN EFFECT afterwards (every switch stated), never the text on disk.
 * `problem` says the file has a problem, so a save never reads as "all is well" over a file nothing newer of is in effect.
 * `waiting` is what still waits in `limits.yaml` for the owner (sentences, no values: this save's own change when it
 * loosened and was held, or somebody else's that it left alone); `replaced` is what this save took out of the waiting
 * change because it named the same switch (the person's newer word wins).
 */
export const AgentControlSaveAnswerSchema = z.strictObject({
  outcome: z.enum(['applied', 'pending']),
  etag: z.string(),
  agentControl: AgentControlSchema,
  waiting: z.array(z.string()),
  replaced: z.array(z.string()),
  /** `limits.yaml` does not check after this save: its last good version is in effect and nothing newer is (no text, no value). */
  problem: z.boolean(),
});
export type AgentControlSaveAnswer = z.infer<typeof AgentControlSaveAnswerSchema>;

export type { AgentControl };
