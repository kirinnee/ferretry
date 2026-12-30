import { setDefaultTimeout } from 'bun:test';
import { beforeTheLimitRows } from '../support/before-the-limit-rows.ts';
import { skipCodex } from '../support/scripted-harness.ts';

setDefaultTimeout(240_000);

// Four minutes, most of it the 30 s between two reads of Codex's own log: walked every night (`config/full-tests.txt`), not in every round.
beforeTheLimitRows('codex', { skip: skipCodex || process.env.FY_TEST_FULL !== '1', whole: true });
