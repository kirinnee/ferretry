import { describe, expect, it } from 'bun:test';
import type { CliContext, PluginClient, TerminalIo } from '@ferretry/kernel/manifest';
import cli from '../../../cli/index.ts';
import manifest from '../../../manifest.ts';

/** `fy secret set|rm|keep|ls` with a scope, through the real half over a recording client. */
const FAKE = 'fake-secret-000';
const AT = '2026-08-05T10:00:00.000Z';
const PROJECT = '11111111-1111-4111-8111-111111111111';

function rig(listing?: unknown) {
  const calls: { route: string; init: unknown }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      if (route === 'POST /v1/secrets') {
        const { name } = (init as { body: { name: string } }).body;
        return { name, createdAt: AT, updatedAt: AT };
      }
      if (route === 'GET /v1/secrets') return listing;
      return { name: 'API_KEY', removed: true };
    },
  } as unknown as PluginClient;
  const io: TerminalIo = { out: text => out.push(text), err: text => err.push(text), isTty: false };
  const ctx: CliContext<typeof manifest> = {
    manifest,
    client,
    io,
    readText: async () => `${FAKE}\n`,
  } as unknown as CliContext<typeof manifest>;
  const half = cli.build?.(ctx);
  const run = async (verb: string, args: readonly string[], options: Record<string, string | boolean> = {}) => {
    const handler = (half?.verbs as Record<string, (invocation: unknown) => Promise<number>> | undefined)?.[verb];
    if (handler === undefined) throw new Error(`no ${verb}`);
    return await handler({ args, options });
  };
  return { run, calls, out, err };
}

describe('fy secret with a scope', () => {
  it('set --project and --ferret send the target; the answer names the scope and never the value', async () => {
    const r = rig();
    expect(await r.run('secret set', ['API_KEY'], { project: PROJECT })).toBe(0);
    expect(await r.run('secret set', ['API_KEY'], { ferret: 'f1' })).toBe(0);
    expect(r.calls.map(call => (call.init as { body: unknown }).body)).toEqual([
      { name: 'API_KEY', value: FAKE, target: { scope: 'project', id: PROJECT } },
      { name: 'API_KEY', value: FAKE, target: { scope: 'ferret', id: 'f1' } },
    ]);
    expect(r.out.join('')).toContain(`API_KEY (project ${PROJECT}) stored`);
    expect([...r.out, ...r.err].join('')).not.toContain(FAKE);
  });

  it('rm names the scope in the key it deletes; keep is for a ferret and asks for the ferret', async () => {
    const r = rig();
    expect(await r.run('secret rm', ['API_KEY'], { ferret: 'f1' })).toBe(0);
    expect(await r.run('secret rm', ['API_KEY'])).toBe(0);
    expect(await r.run('secret keep', ['API_KEY'], { ferret: 'f1' })).toBe(0);
    expect(r.calls.map(call => [call.route, (call.init as { params: { name: string } }).params.name])).toEqual([
      ['DELETE /v1/secrets/:name', 'ferret:f1:API_KEY'],
      ['DELETE /v1/secrets/:name', 'API_KEY'],
      ['POST /v1/secrets/:name/keep', 'ferret:f1:API_KEY'],
    ]);
    expect(r.out.join('')).toContain('API_KEY (ferret f1) kept');
  });

  it('refuses both scopes at once, a bad id and keep without a ferret, before any call', async () => {
    const r = rig();
    expect(await r.run('secret set', ['API_KEY'], { project: PROJECT, ferret: 'f1' })).toBe(1);
    expect(await r.run('secret set', ['API_KEY'], { project: 'a:b' })).toBe(1);
    expect(await r.run('secret keep', ['API_KEY'])).toBe(1);
    expect(r.calls).toEqual([]);
  });

  it('ls shows each secret’s layer and what it hides', async () => {
    const row = { createdAt: AT, updatedAt: AT };
    const r = rig({
      v: 1,
      health: 'ready',
      references: [],
      secrets: [
        { name: 'API_KEY', ...row },
        { name: 'API_KEY', ...row, scope: 'project', scopeId: PROJECT, hides: ['machine'] },
        { name: 'API_KEY', ...row, scope: 'ferret', scopeId: 'f1', kept: true, hides: ['machine', 'project'] },
      ],
    });
    expect(await r.run('secret ls', [])).toBe(0);
    const text = r.out.join('');
    expect(text).toContain(`project ${PROJECT}  set ${AT}  — hides the machine value`);
    expect(text).toContain('ferret f1 (kept)  set');
    expect(text).toContain('hides the machine and project value');
  });
});
