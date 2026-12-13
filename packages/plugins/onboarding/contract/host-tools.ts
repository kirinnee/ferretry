/**
 * THE HOST TOOLS CARD'S WIRE SHAPE. Ferretry runs on the tools a machine already has: tmux (every Claude Code and Codex ferret),
 * git (projects and the board), Chrome (browser pages), Xvfb + x11vnc (a real sign-in window, Linux), cloudflared (the tunnel
 * carrier). Each row says whether the machine has one, in one plain sentence, and what to run when it does not. The daemon
 * answers it (`GET /v1/onboarding/host-tools`); the setup page, `fy onboard --check` and `fyd --check` read the same rows, so
 * a sentence is written once. A row never carries a path outside this machine's own tool locations and never a secret.
 */
import { z } from 'zod';

/** The tools the card names, in the order it lists them. */
export const HOST_TOOL_IDS = ['tmux', 'git', 'chrome', 'x11', 'cloudflared'] as const;
export const HostToolIdSchema = z.enum(HOST_TOOL_IDS);
export type HostToolId = z.infer<typeof HostToolIdSchema>;

/** `present` the machine has it; `missing` it does not; `unknown` the check could not tell (nothing is claimed either way). */
export const HostToolStateSchema = z.enum(['present', 'missing', 'unknown']);
export type HostToolState = z.infer<typeof HostToolStateSchema>;

/** The systems a fix line is written for. Anything else is `other`: the row says what is needed and names no command. */
export const HostPlatformSchema = z.enum(['linux', 'darwin', 'other']);
export type HostPlatform = z.infer<typeof HostPlatformSchema>;

export const HostToolRowSchema = z.strictObject({
  id: HostToolIdSchema,
  label: z.string().min(1),
  state: HostToolStateSchema,
  /** `required`: without it a core feature cannot start (tmux). `optional`: one feature is lost and the rest works. */
  needed: z.enum(['required', 'optional']),
  /** The sentence a person reads: what the tool is for when it is here, what is lost when it is not. */
  line: z.string().min(1),
  /** What to run (or do) to get it. Absent when the tool is present. */
  fix: z.string().min(1).optional(),
  /** Where it was found: a command path on this machine. Absent when it is not here. */
  found: z.string().min(1).optional(),
});
export type HostToolRow = z.infer<typeof HostToolRowSchema>;

export const HostToolsViewSchema = z.strictObject({
  platform: HostPlatformSchema,
  /** Only the tools that apply here (Xvfb and x11vnc are Linux's: a Mac has no row for them). */
  tools: z.array(HostToolRowSchema),
});
export type HostToolsView = z.infer<typeof HostToolsViewSchema>;

/** Whether a missing tool leaves the machine unable to run one of its main jobs. */
export const hasRequiredGap = (view: HostToolsView): boolean =>
  view.tools.some(row => row.needed === 'required' && row.state === 'missing');

/** Every row that is not simply there: what the setup page lists and `fy onboard --check` prints. */
export const gapsOf = (view: HostToolsView): readonly HostToolRow[] =>
  view.tools.filter(row => row.state !== 'present');

export const HOST_TOOLS_ROUTE = 'GET /v1/onboarding/host-tools' as const;
