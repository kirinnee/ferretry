import { setDefaultTimeout } from 'bun:test';
import { beforeTheLimitRows } from '../support/before-the-limit-rows.ts';
import { skipCodex } from '../support/scripted-harness.ts';

setDefaultTimeout(240_000);

beforeTheLimitRows('codex', skipCodex);
