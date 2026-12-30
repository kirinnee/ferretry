import { setDefaultTimeout } from 'bun:test';
import { beforeTheLimitRows } from '../support/before-the-limit-rows.ts';

setDefaultTimeout(240_000);

beforeTheLimitRows('claude-code');
