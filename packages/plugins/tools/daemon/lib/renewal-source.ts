import {
  parseSecondsLeft,
  type ToolRenewalInstall,
  type ToolRenewalList,
  type ToolRenewalSource,
  type ToolTimeLeftAnswer,
  type ToolTimeLeftRun,
} from '@ferretry/plugin-logins/contract';
import { everyMs, type ToolCommand, type ToolCommandResult, type ToolListAnswer } from '../../contract/index.ts';

/**
 * WHAT TOOLS FILLS IN LOGINS' RENEWAL SLOT (`logins.tool-renewals`, W1-20 part B).
 *
 * Logins' refresher renews what is about to expire, tools included, but Tools needs Logins, so the direction is Tools → Logins:
 * Logins declares the slot and Tools hands it this one source. It exposes exactly what the refresher used: the installed tools
 * with their time-left rule, and ONE time-left command run through Tools' own shared runner (`ToolsApi.runCommand`).
 *
 * What leaves is plain data: names, ids, instants, the rule and a number of seconds. The command's output is read HERE (strictly,
 * with Logins' `parseSecondsLeft`) and never leaves; neither does a secret or a refusal's sentence. The checks that a run still
 * names the project's selected revision, its rule and its time-left command, and that it fits its deadline, stay inside
 * `runCommand` (`run-command.ts`): the refresher only hands back what it was shown.
 */
export interface RenewalSourceDeps {
  /** Every install of every tool (`ToolsApi.list`). */
  readonly list: () => Promise<ToolListAnswer>;
  /** The shared runner (`ToolsApi.runCommand`). */
  readonly run: (command: ToolCommand) => Promise<ToolCommandResult>;
  readonly nowMs: () => number;
}

const installOf = (row: ToolListAnswer['installs'][number]): ToolRenewalInstall => {
  const signedInAt = row.signedInAt === undefined ? Number.NaN : Date.parse(row.signedInAt);
  const life = row.expiry === 'never' ? undefined : everyMs(row.expiry.every);
  return {
    project: row.project.id,
    tool: row.tool,
    install: row.install,
    label: row.label,
    ...(row.packageRevision === undefined ? {} : { packageRevision: row.packageRevision }),
    signIn: row.signIn,
    ...(Number.isFinite(signedInAt) && signedInAt >= 0 ? { signedInAt } : {}),
    expiry:
      row.expiry === 'never' ? 'never' : { every: row.expiry.every, ...(life === undefined ? {} : { everyMs: life }) },
    selfMaintaining: row.selfMaintaining,
    ...(row.timeLeft === undefined ? {} : { timeLeft: [...row.timeLeft.command] }),
  };
};

/** The run's own shape: the install as it was listed. What it echoes is checked again by `runCommand`, never believed. */
const commandOf = (run: ToolTimeLeftRun): ToolCommand | undefined => {
  const { install } = run;
  if (install.timeLeft === undefined) return undefined;
  return {
    project: install.project,
    tool: install.tool,
    install: install.install,
    argv: install.timeLeft,
    timeoutMs: run.timeoutMs,
    quiet: true,
    renewal: {
      deadlineMs: run.deadlineMs,
      ...(install.packageRevision === undefined ? {} : { packageRevision: install.packageRevision }),
      expiry: install.expiry === 'never' ? 'never' : { every: install.expiry.every },
      selfMaintaining: install.selfMaintaining,
    },
  };
};

export function toolRenewalSource(deps: RenewalSourceDeps): ToolRenewalSource {
  return {
    list: async (): Promise<ToolRenewalList> => ({ installs: (await deps.list()).installs.map(installOf) }),
    timeLeft: async (run): Promise<ToolTimeLeftAnswer> => {
      const command = commandOf(run);
      if (command === undefined) return {};
      // A refusal, a failed run or a throw is "nothing read": never "fine".
      const ran = await deps
        .run(command)
        .catch((): ToolCommandResult => ({ ran: false, refused: 'the run could not be made' }));
      const secondsLeft =
        deps.nowMs() < run.deadlineMs && ran.ran && ran.exitCode === 0 && !ran.truncated
          ? parseSecondsLeft(ran.stdout)
          : undefined;
      return secondsLeft === undefined ? {} : { secondsLeft };
    },
  };
}
