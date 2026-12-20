import type { AcpLaunch, Harness, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { defineHook } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { KEBAB_NAME } from '@ferretry/std';

/** Installed, approved TypeScript supplies only the nonstandard pieces; registry data names a provider, never code. */
export interface AcpHarnessQuirk {
  readonly prepareHome?: Harness['prepareHome'];
  readonly config?: (spec: LaunchSpec) => AcpLaunch['config'];
  readonly discover?: Harness['discover'];
  readonly accepts?: Harness['accepts'];
  /** prepareHome owns linking these capabilities; a plain ACP entry never consumes one. */
  readonly fileCredentials?: true;
  readonly mcp?: (spec: LaunchSpec) => AcpLaunch['mcpServers'];
}

export const AcpHarnessQuirks = defineHook('acp.harness.quirks', {
  mode: 'provide',
  key: z.string().regex(KEBAB_NAME).max(40),
  value: z.custom<AcpHarnessQuirk>(),
});
