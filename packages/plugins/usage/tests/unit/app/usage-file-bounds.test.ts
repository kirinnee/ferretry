import { describe, expect, test } from 'bun:test';
import { readLoginBudget, readMachineTimeZone } from '../../../app/lib/usage-file.ts';
import { HOSTILE_TEXTS } from '../../support/hostile-usage-yaml.ts';

// The budget editor runs in the person's own browser on the `usage.yaml` text the daemon serves (only to SAY what waits: a
// save sends one login's entry, never this text), and the daemon serves a file the kernel itself refused. The editor reads
// through the shared bounded reader (`@ferretry/std/yaml`), so a planted file answers "does not parse" (null). One hostile
// text of each shape, through THIS half's own entry points. How fast it answers is tests/perf/app/usage-file-bounds.test.ts.

describe('usage app: the budget editor reads a hostile usage.yaml as one that does not parse', () => {
  for (const [shape, text] of Object.entries(HOSTILE_TEXTS)) {
    test(`usage app readMachineTimeZone, ${shape}`, () => {
      expect(readMachineTimeZone(text())).toBeNull();
    });

    test(`usage app readLoginBudget, ${shape}`, () => {
      expect(readLoginBudget(text(), 'login-1')).toBeNull();
    });
  }
});
