/**
 * The SPEED half of the alias block of `../../unit/host-config/agent-config.test.ts`: a file at the size limit is checked
 * in one pass, whatever its aliases do. The answers (refused, last good stays) are held here at the size limit and in unit at a small size.
 */
import { describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS, timeCalls } from '@ferretry/std/testing/gaps';
import { z } from 'zod';
import {
  AGENT_CONFIG_TEXT_MAX_BYTES,
  AgentConfigCallSchema,
  type AgentConfigCall,
} from '../../../contract/agent-config.ts';
import { defineConfig } from '../../../contract/index.ts';
import { agentConfig } from '../../../host/config/agent.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { aliasShapes } from '../../unit/host-config/alias-shapes.ts';
import { captureLog, HOME, manualClock } from '../../unit/host-config/support.ts';

const UPDATES = `${HOME}/config/voice.yaml`;
const voiceDef = defineConfig({
  file: 'voice.yaml',
  schema: z.strictObject({
    limit: z.number().int().default(10),
    note: z.string().optional(),
    apiKey: z.string().optional(),
  }),
  axis: 'configure',
  loosens: () => [],
});
const ferretStanding = { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: 'wren' } };
const call = (body: Record<string, unknown>): AgentConfigCall => AgentConfigCallSchema.parse(body);

function world() {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'voice', def: voiceDef }],
  });
  const agent = agentConfig({
    writer: () => files.writer(),
    control: () => ({ allows: async () => true }),
    status: () => files.status(),
    home: HOME,
    binary: 'fy',
    now: () => '2026-01-01T00:00:00.000Z',
  });
  return { fs, files, agent };
}

describe('a file at the size limit is checked in one pass, whatever its aliases do (R5 critical)', () => {
  /** A hard bound per call, far above one linear pass; the quadratic reads this guards took minutes at this size. */
  const BOUND_MS = 1500;
  /** Calls per series: each call checks a file at the size limit (tens of ms and up), so 11, judged by the p90. */
  const CALLS = P90_CALLS;
  for (const [label, text] of aliasShapes(AGENT_CONFIG_TEXT_MAX_BYTES)) {
    test(`T-0033 T-0034 ${label}: validate and write each answer in under ${BOUND_MS} ms`, async () => {
      const { agent, fs, files } = world();
      fs.seed(UPDATES, 'limit: 7\n');
      await files.reload();
      for (const tool of ['config.validate', 'config.write'] as const) {
        // A refused answer changes nothing, so every call is the same cold check of the same text.
        const { durations, last: answer } = await timeCalls(
          async () => await agent.run(call({ tool, path: 'voice.yaml', text }), ferretStanding),
          CALLS,
        );
        console.info(`${label} ${tool}: ${describeCalls(durations, BOUND_MS)}`);
        expect(callProblems(durations, BOUND_MS)).toEqual([]);
        expect(answer.issues?.length).toBeGreaterThan(0);
      }
      expect(await fs.readText(UPDATES)).toBe('limit: 7\n');
      expect(files.port('voice').file(voiceDef)?.limit).toBe(7);
    });

    test(`T-0032 ${label}, hand-written: the reload answers in under ${BOUND_MS} ms`, async () => {
      // A reload of text it has already judged is answered from memory, so every call is the COLD one: a fresh world, its
      // good file seeded and loaded, then the text seeded as a change. Only the reload is timed.
      const durations: number[] = [];
      let last = world();
      for (let attempt = 0; attempt < CALLS; attempt += 1) {
        last = world();
        last.fs.seed(UPDATES, 'limit: 7\n');
        await last.files.reload();
        last.fs.seed(UPDATES, text);
        const started = performance.now();
        await last.files.reload();
        durations.push(performance.now() - started);
      }
      const { files } = last;
      console.info(`${label} reload: ${describeCalls(durations, BOUND_MS)}`);
      expect(callProblems(durations, BOUND_MS)).toEqual([]);
      expect(files.status().files.find(file => file.path === 'voice.yaml')?.state).toBe('invalid');
      expect(files.port('voice').file(voiceDef)?.limit).toBe(7);
    });
  }
});
