// Cases adapted from anomalyco/opencode@f4e363c:packages/opencode/test/tool/{grep,glob}.test.ts — MIT, Copyright (c) 2025 opencode.
// Every case runs on both engines. The declared JavaScript fallback runs here: it starts no process. The ripgrep engine is a
// real `rg` child, so its half is tests/integration/agent-tools/search.test.ts. One body serves both (tests/support/search.cases.ts).
import { afterEach } from 'bun:test';
import { searchCases } from '../../support/search.cases.ts';
import { cleanupRigs } from './support.ts';

afterEach(cleanupRigs);

searchCases({ name: 'fallback', ripgrep: false });
