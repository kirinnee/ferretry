import { setDefaultTimeout } from 'bun:test';
import { beforeTheLimitRows } from '../support/before-the-limit-rows.ts';

setDefaultTimeout(240_000);

// The rows of something open to the owner and of every login being full are walked every night (`config/full-tests.txt`); the unit rows of the
// Warden hold them in every round.
beforeTheLimitRows('claude-code', { whole: process.env.FY_TEST_FULL === '1' });
