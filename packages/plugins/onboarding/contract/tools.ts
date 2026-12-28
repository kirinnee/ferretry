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

/**
 * THE WAY a press gets its tools (Nix first): `nix` = Ferretry's own Nix profile for what Nix carries, the system manager for the
 * rest; `system` = apt, dnf or Homebrew only. A request names the way and tool ids, never a command.
 */
export const ToolWaySchema = z.enum(['nix', 'system']);
export type ToolWay = z.infer<typeof ToolWaySchema>;

/** Where a program comes from, in a word the page can show: Nix, Google (Chrome's own signed source), Cloudflare (its release file) or the system's own manager. */
export const ToolSourceSchema = z.enum(['nix', 'google', 'cloudflare', 'apt', 'dnf', 'brew']);
export type ToolSource = z.infer<typeof ToolSourceSchema>;

/** Where one program would come from under each way; a way with no key means that way does not carry it. */
export const ToolFromSchema = z.strictObject({
  nix: ToolSourceSchema.optional(),
  system: ToolSourceSchema.optional(),
});
export type ToolFrom = z.infer<typeof ToolFromSchema>;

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
  /**
   * How this program is got in the way `nix`: the fixed command, where it comes from, and whether that needs root (and so a password).
   * Present on every missing tool when the read has a `nix` look; the page decides what runs and whether to ask from THIS, never from `get`
   * (which is the system way).
   */
  nixGet: z
    .strictObject({ command: z.string().min(1), from: z.array(z.string().min(1)).min(1), root: z.boolean() })
    .optional(),
  /** Where this program comes from under each way (Nix first). Present on every missing tool. */
  from: ToolFromSchema.optional(),
  /** Megabytes the program needs under each way, for the words ("about 2 GB"). Absent where not known. */
  sizeMb: z
    .strictObject({ nix: z.number().int().min(0).optional(), system: z.number().int().min(0).optional() })
    .optional(),
  /**
   * Ferretry loads this program itself, as the person: one release file with a fixed address, size and checksum, into a folder of its own.
   * No command, no root, no password, whatever the way. On a tool that is `present` it is a newer release of the copy Ferretry installed.
   */
  load: z
    .strictObject({ version: z.string().min(1), url: z.string().min(1), sizeMb: z.number().int().min(0) })
    .optional(),
  /** One plain sentence about this tool on this computer, shown under the list. */
  note: z.string().min(1).optional(),
  /** True when the only way is OFFERED, never ticked by itself (Chromium from Nix where Google has no Chrome). */
  offered: z.literal(true).optional(),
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

/**
 * What this computer says about Nix, read by looking (never from a note alone). `there`: it answers as the person. `ours`: our own
 * note says Ferretry installed it. `half`: a /nix without a working Nix; `began` says our note shows we began one. `fits`: Nix can
 * be installed here, or `reason` is the one sentence why not. `way`: what an ordinary press would use.
 */
export const NixLookSchema = z.strictObject({
  there: z.boolean(),
  ours: z.boolean(),
  version: z.string().min(1).optional(),
  half: z.strictObject({ began: z.boolean() }).optional(),
  fits: z.boolean(),
  reason: z.string().min(1).optional(),
  /**
   * The fixed lines of the ROOT part of the way `nix`, for "What runs": the lines before the tools' own lines (lock, own look, copy,
   * checksum, installer, clean-up) and after them. BOTH EMPTY when Nix is there already: nothing then runs as root for it.
   */
  prelude: z.array(z.string()),
  end: z.array(z.string()),
  /** What Ferretry would install: the pinned version and about how many megabytes (Nix itself plus its programs). */
  install: z.strictObject({ version: z.string().min(1), sizeMb: z.number().int().min(0) }),
  /** The way a press uses unless the person changes it: `nix` where Nix is there already, or fits on Linux; `system` otherwise (a Mac too, until the person chooses `nix`). */
  way: ToolWaySchema,
  /** The person's own choice (the tick box), kept on this computer; absent until made. */
  chosen: ToolWaySchema.optional(),
  /**
   * The REAL folders of this computer, said by the daemon (the page prints them and guesses none): where Nix itself is (the whole
   * computer's `/nix`) and where Ferretry's own programs through Nix go. `programs` is absent where this home cannot hold them.
   */
  folder: z.strictObject({ nix: z.string().min(1), programs: z.string().min(1).optional() }).optional(),
});
export type NixLook = z.infer<typeof NixLookSchema>;

/** Where the Nix part of a job stands, for the line at the foot and the two rows in the list. */
export const JobNixSchema = z.strictObject({
  state: z.enum(['waiting', 'installing', 'ready', 'left-out']),
  /** One plain sentence, only on `left-out`: why apt, dnf or Homebrew took over. */
  why: z.string().min(1).optional(),
});
export type JobNix = z.infer<typeof JobNixSchema>;

export const InstallJobSchema = z.strictObject({
  id: z.string().min(1),
  state: z.enum(['running', 'finished']),
  tools: z.array(JobToolSchema),
  /** The password sudo was given was not accepted (`wrong-password`), or the third wrong one started the pause (`paused`). */
  refused: z.enum(['wrong-password', 'paused']).optional(),
  /** With `wrong-password`: how many more tries before the pause. */
  triesLeft: z.number().int().min(0).optional(),
  /** The way this job runs. Absent on a job of the system manager alone. */
  way: ToolWaySchema.optional(),
  /** The Nix part of this job; absent when the job has none. */
  nix: JobNixSchema.optional(),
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
  /** What this computer says about Nix. Absent where Nix has no part (no system the daemon knows). */
  nix: NixLookSchema.optional(),
  /** The running job, or the last one that finished (until the next press). Absent when none ran since the daemon started. */
  job: InstallJobSchema.optional(),
});
export type ToolsView = z.infer<typeof ToolsViewSchema>;

export const ToolsInstallRequestSchema = z.strictObject({
  /** Which way to get the tools. Absent = the read's `nix.way`. Never more than this word: no command, no address. */
  way: ToolWaySchema.optional(),
  tools: z.array(ToolIdSchema).min(1).max(TOOL_IDS.length),
  /**
   * `nix`: the first of the two presses: only what needs the computer's password (Nix itself and the programs the system's manager
   * carries); the programs Nix carries come with the next press, which asks for no password. Absent: one press for all, as before.
   * Meaningful only where Nix has to be installed; anywhere else it is as if absent.
   */
  step: z.enum(['nix']).optional(),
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

/** The tools the page ticks by itself: every required and recommended one that is missing, never an extra and never one that is only OFFERED. */
export const preTicked = (view: ToolsView): readonly ToolId[] =>
  view.tools
    .filter(
      row => row.state === 'missing' && row.need !== 'extra' && row.offered !== true && 'command' in (row.get ?? {}),
    )
    .map(row => row.id);

/** Whether the page shows itself in the first run: a required or recommended tool is missing. */
export const needsToolsPage = (view: ToolsView): boolean =>
  view.tools.some(row => row.state === 'missing' && row.need !== 'extra');
