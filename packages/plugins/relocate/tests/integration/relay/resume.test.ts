import { expect, test } from 'bun:test';
import { randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { carry, review, type Progress } from '../../../app/lib/move.ts';
import { carrierLeaks } from '../../../../connections/tests/support/rendezvous-bridge.ts';
import { CONVERSATION, FERRET, SESSION_FILES } from '../../support/fake-ferrets.ts';
import { relayMachine } from '../../support/relay-machine.ts';
import { targetWorld } from '../../support/target.ts';
import { world } from '../../support/world.ts';
import {
  BeginRequestSchema,
  ChunkUploadSchema,
  CompleteRequestSchema,
  ExportRequestSchema,
  ImportRequestSchema,
  PreflightRequestSchema,
  TargetPreflightRequestSchema,
} from '../../../contract/index.ts';

for (const dropAt of ['chunk', 'import'] as const)
  test(`Move resumes after a real rendezvous session drops during ${dropAt}`, async () => {
    const a = await world();
    a.now = Date.now();
    const bytes = randomBytes(2_500_000);
    writeFileSync(join(a.fixture.folder, 'big.bin'), bytes);
    const b = await targetWorld({ nowMs: a.now }, a.fixture.remote);
    let starts = 0;
    const source = await relayMachine(a.sourceIdentity, 'A', async (request, body, holder) => {
      const path = request.path;
      if (path.endsWith('/preflight'))
        return await a.relocation.preflight(FERRET, PreflightRequestSchema.parse(body).offer);
      if (path.endsWith('/export'))
        return await a.relocation.export(FERRET, ExportRequestSchema.parse(body).offer, holder);
      if (path.includes('/chunks/'))
        return a.relocation.chunk(path.split('/').at(-3) ?? '', Number(path.split('/').at(-1)), holder);
      if (path.endsWith('/complete'))
        return await a.relocation.complete(path.split('/').at(-2) ?? '', CompleteRequestSchema.parse(body), holder);
      throw new Error('unexpected source route');
    });
    const target = await relayMachine(b.identity, 'B', async (request, body, holder) => {
      const path = request.path;
      const id = path.split('/')[4] ?? '';
      if (path.endsWith('/offers')) return await b.offers.open(holder);
      if (path.endsWith('/preflight'))
        return await b.importer.preflight(id, TargetPreflightRequestSchema.parse(body), holder);
      if (path.endsWith('/begin')) return await b.importer.begin(id, BeginRequestSchema.parse(body), holder);
      if (request.method === 'GET' && path.endsWith('/chunks')) return b.importer.status(id, holder);
      if (path.includes('/chunks/')) {
        await b.importer.receive(
          id,
          Number(path.split('/').at(-1)),
          Buffer.from(ChunkUploadSchema.parse(body).chunk, 'base64url'),
          holder,
        );
        return {};
      }
      if (path.endsWith('/import')) return await b.importer.import(id, ImportRequestSchema.parse(body), holder);
      if (path.endsWith('/outcome')) return b.importer.outcome(id, holder);
      if (path.endsWith('/cancel')) return b.importer.cancel(id, holder) ?? {};
      if (path.endsWith('/start')) {
        expect(a.movedLedger.size).toBe(1); // B cannot run before A's fence is confirmed.
        starts += 1;
        return {};
      }
      throw new Error('unexpected target route');
    });
    let lost = false;
    target.after(async request => {
      if (lost) return;
      if (
        (dropAt === 'chunk' && request.path.endsWith('/chunks/1')) ||
        (dropAt === 'import' && request.path.endsWith('/import'))
      ) {
        lost = true;
        await target.drop(dropAt === 'chunk' ? 'bulk' : 'request');
      }
    });
    const reviewed = await review(FERRET, source.machine, target.machine);
    const progress: Progress[] = [];
    const moved = await carry(FERRET, source.machine, target.machine, reviewed, {
      onProgress: item => progress.push(item),
      resume: { attempts: 10, wait: async () => await new Promise(done => setTimeout(done, 10)) },
    });
    expect(lost).toBe(true);
    expect(moved.stub).toBe('marked');
    expect(starts).toBe(1);
    expect(b.started).toHaveLength(1);
    expect(b.started[0]?.relocated?.pending).toBe(true);
    expect(a.ferrets.calls).not.toContain('resume');
    expect(readFileSync(join(moved.received.folder, 'big.bin'))).toEqual(bytes);
    expect(readFileSync(join(a.fixture.folder, 'big.bin'))).toEqual(bytes);
    expect(b.started[0]?.relocated?.bytes).toEqual(new TextEncoder().encode(CONVERSATION.text));
    for (const [path, text] of Object.entries(SESSION_FILES))
      expect(b.restored.find(file => file.path === path)?.bytes).toEqual(new TextEncoder().encode(text));
    expect(target.bridge.dialled.length).toBeGreaterThanOrEqual(2);
    if (dropAt === 'chunk') {
      expect(target.requests.filter(request => request.path.endsWith('/chunks/1'))).toHaveLength(1);
      expect(target.requests.some(request => request.method === 'GET' && request.path.endsWith('/chunks'))).toBe(true);
    } else {
      expect(target.requests.filter(request => request.path.endsWith('/import'))).toHaveLength(1);
      expect(target.requests.some(request => request.path.endsWith('/outcome'))).toBe(true);
    }
    expect(progress.some(item => item.resuming !== undefined)).toBe(true);
    for (const relay of [source, target]) {
      expect(
        relay.requests.every(request => request.arrival.kind === 'carried' && request.arrival.carrier === 'relay'),
      ).toBe(true);
      expect(relay.requests.every(request => request.principal?.kind === 'device')).toBe(true);
      expect(carrierLeaks(relay.bridge, { route: '/v1/relocate', transcript: CONVERSATION.text })).toEqual([]);
    }
  }, 60_000);
