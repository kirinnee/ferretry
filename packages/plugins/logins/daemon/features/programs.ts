import type { HarnessKind } from '../lib/shared/harness.ts';

/** A harness's wrapper is a program the manifest declared in `permissions.spawn`; the kernel resolves the name. */
export const PROGRAMS: Readonly<Record<HarnessKind, string>> = { claude: 'claude', codex: 'codex' };
