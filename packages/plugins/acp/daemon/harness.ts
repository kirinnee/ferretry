import type { KernelPorts } from '@ferretry/kernel/contract';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { acpHarnessReaders, type AcpApi } from '../contract/index.ts';
import { AcpHarnessEntrySchema, type AcpHarnessCommands, type AcpHarnessEntry } from '../contract/harness-entry.ts';
import { registryAcpHomes } from './adapters/harness-home.ts';
import { registryAcpProgram } from './adapters/harness-program.ts';
import { acpHarness, type AcpHarnessQuirk } from './lib/harness.ts';
import { registryAcpCommand } from './lib/harness-command.ts';
import { registryAcpMcp } from './lib/harness-mcp.ts';

/** Composition used by the registry's approved harness-part provider. No registry approval is bypassed here. */
export function createAcpHarness(
  input: AcpHarnessEntry,
  kernel: Pick<KernelPorts, 'roots' | 'paths' | 'redaction' | 'clock'>,
  acp: () => AcpApi | undefined,
  commands: AcpHarnessCommands,
  approved: (spec: LaunchSpec) => boolean | Promise<boolean>,
  quirks: ReadonlyMap<string, AcpHarnessQuirk> = new Map(),
) {
  const entry = AcpHarnessEntrySchema.parse(input);
  return acpHarness(entry, {
    ...registryAcpHomes(kernel, entry.key),
    ...acpHarnessReaders(kernel, acp),
    acp,
    approved,
    commands,
    quirks,
    command: registryAcpCommand,
    locate: program => registryAcpProgram(kernel.paths, program),
    mcp: registryAcpMcp,
  });
}

export type { AcpHarnessQuirk } from './lib/harness.ts';
