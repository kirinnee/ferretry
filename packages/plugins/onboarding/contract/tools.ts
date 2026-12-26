/**
 * THE TOOLS PAGE'S WIRE SHAPE ("Tools before the start"). `GET /v1/onboarding/tools` says which tools this machine has, which it
 * lacks, how each missing one would be got and whether one press needs a password; `POST /v1/onboarding/tools/install` starts the ONE
 * install job for tool IDS the person ticked. A request names ids only: what runs comes from one fixed table in the daemon
 * (`daemon/lib/tool-recipes.ts`), so nothing a caller sends can become part of a command, and the command the page shows is the
 * command that runs.
 *
 * `GET /v1/onboarding/host-tools` (contract/host-tools.ts) is a different, older answer that `fy onboard --check`, the doctor and an
 * older page read strictly: it is untouched.
 */
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

/** The tools the page offers, in the order it lists them. `x11` is Xvfb + x11vnc together, `fonts` is any font at all (both Linux only). */
export const TOOL_IDS = ['tmux', 'git', 'chrome', 'x11', 'fonts', 'gh', 'jq', 'cloudflared'] as const;
export const ToolIdSchema = z.enum(TOOL_IDS);
export type ToolId = z.infer<typeof ToolIdSchema>;

/** `required`: no ferret can start without it. `recommended`: one feature is lost without it. `extra`: offered, never ticked. */
export const ToolNeedSchema = z.enum(['required', 'recommended', 'extra']);
export type ToolNeed = z.infer<typeof ToolNeedSchema>;

export const ToolStateSchema = z.enum(['present', 'missing', 'unknown']);
export type ToolState = z.infer<typeof ToolStateSchema>;

/** Which way a missing tool is got on this machine. `none`: no package manager the daemon knows. */
export const ToolManagerSchema = z.enum(['apt', 'dnf', 'brew', 'nix', 'none']);
export type ToolManager = z.infer<typeof ToolManagerSchema>;

/**
 * How a missing tool is got. `command`: Ferretry can run it (`from` names the package source in words the person can check: package
 * names, the address of a signing source). `byHand`: the one line to run in the person's own terminal; Ferretry runs nothing.
 */
export const ToolGetSchema = z.union([
  z.strictObject({ command: z.string().min(1), from: z.array(z.string().min(1)).min(1) }),
  z.strictObject({ byHand: z.string().min(1) }),
]);
export type ToolGet = z.infer<typeof ToolGetSchema>;

export const ToolRowSchema = z.strictObject({
  id: ToolIdSchema,
  label: z.string().min(1),
  /** What it is for, in a few words. */
  use: z.string().min(1),
  need: ToolNeedSchema,
  state: ToolStateSchema,
  /** Absent when the tool is present. */
  get: ToolGetSchema.optional(),
  /** The ONE line for the person's own terminal that gets this tool (present on every missing tool); the page joins the ticked ones. */
  hand: z.string().min(1).optional(),
});
export type ToolRow = z.infer<typeof ToolRowSchema>;

export const JobToolStateSchema = z.enum(['waiting', 'installing', 'here', 'failed']);
export type JobToolState = z.infer<typeof JobToolStateSchema>;

export const JobToolSchema = z.strictObject({
  id: ToolIdSchema,
  state: JobToolStateSchema,
  /** One plain sentence, only on `failed`. */
  why: z.string().min(1).optional(),
  /** The line for the person's own terminal, only on `failed`. */
  byHand: z.string().min(1).optional(),
});
export type JobTool = z.infer<typeof JobToolSchema>;

export const InstallJobSchema = z.strictObject({
  id: z.string().min(1),
  state: z.enum(['running', 'finished']),
  tools: z.array(JobToolSchema),
  /** The password sudo was given was not accepted (`wrong-password`), or the third wrong one started the pause (`paused`). */
  refused: z.enum(['wrong-password', 'paused']).optional(),
  /** With `wrong-password`: how many more tries before the pause. */
  triesLeft: z.number().int().min(0).optional(),
});
export type InstallJob = z.infer<typeof InstallJobSchema>;

export const ToolsViewSchema = z.strictObject({
  platform: z.enum(['linux', 'darwin', 'other']),
  manager: ToolManagerSchema,
  tools: z.array(ToolRowSchema),
  /** A line that goes before the tools' own lines when a person runs them by hand (`sudo apt-get update`); absent when none is needed. */
  handFirst: z.string().min(1).optional(),
  /**
   * The fixed lines Ferretry runs BEFORE the first ticked tool's own lines and AFTER the last one (the same lines the script holds, so
   * "What runs" shows the whole text). Empty when Ferretry runs nothing on this system (Nix, no manager).
   */
  prelude: z.array(z.string()),
  end: z.array(z.string()),
  /**
   * Present ONLY when sudo would ask for a password: the page then shows one field, with these words above it (the name of this
   * computer and the user the install runs as). `pausedUntil`: three wrong passwords were given, nothing is tried before then (the
   * daemon counts it). Absent: no field at all.
   */
  password: z
    .strictObject({
      computer: z.string().min(1),
      user: z.string().min(1).optional(),
      pausedUntil: InstantSchema.optional(),
    })
    .optional(),
  /** The running job, or the last one that finished (until the next press). Absent when none ran since the daemon started. */
  job: InstallJobSchema.optional(),
});
export type ToolsView = z.infer<typeof ToolsViewSchema>;

export const ToolsInstallRequestSchema = z.strictObject({
  tools: z.array(ToolIdSchema).min(1).max(TOOL_IDS.length),
  /**
   * The computer's password, only when `GET` said sudo asks. It goes into the stdin of ONE sudo and nowhere else: never trimmed
   * (no `.trim()`, no transform), never stored, logged, audited or answered back.
   */
  password: z
    .string()
    .min(1)
    .max(1024)
    // ONE guess per press: a line break would give sudo two or three tries in one request. The sentence names no value.
    .refine(value => !/[\n\r\0]/u.test(value), 'A password is one line.')
    .optional(),
});
export type ToolsInstallRequest = z.infer<typeof ToolsInstallRequestSchema>;

/**
 * ONE line for everything: the first line, then the hand line of each of these tools, joined by " ; " (sudo throws away what is pasted
 * after its question, so several lines would be lost). A tool with no hand line is left out. Empty when nothing is named.
 */
export const byHandAll = (view: ToolsView, ids: readonly ToolId[]): string => {
  const lines = view.tools.flatMap(row => (ids.includes(row.id) && row.hand !== undefined ? [row.hand] : []));
  return lines.length === 0 ? '' : [...(view.handFirst === undefined ? [] : [view.handFirst]), ...lines].join(' ; ');
};

/** The tools the page ticks by itself: every required and recommended one that is missing, never an extra. */
export const preTicked = (view: ToolsView): readonly ToolId[] =>
  view.tools
    .filter(row => row.state === 'missing' && row.need !== 'extra' && 'command' in (row.get ?? {}))
    .map(row => row.id);

/** Whether the page shows itself in the first run: a required or recommended tool is missing. */
export const needsToolsPage = (view: ToolsView): boolean =>
  view.tools.some(row => row.state === 'missing' && row.need !== 'extra');
