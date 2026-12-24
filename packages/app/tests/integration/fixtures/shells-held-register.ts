/** THROWAWAY: the sweep scene with the Shells writes answered the way a HELD save is answered (invented names). */
import type { TransportAnswer, TransportRequest } from '../../../src/client/transport.ts';
import { json } from '../../unit/client/fixtures.ts';
import { shellLoosens } from '../../../../plugins/shells/contract/index.ts';
import { registerSettingsSweep } from './settings-sweep-register.ts';

const hash = (seed: string): string => `sha256-${seed.repeat(43).slice(0, 43)}=`;
const lock = (name: string) => ({
  format: 1,
  name,
  source: { kind: 'flake', ref: `github:example/shells/abc123#${name}`, rev: 'b'.repeat(40), narHash: hash('C') },
  resolvedAt: '2026-12-20T12:00:00Z',
  floating: false,
});
const summary = (name: string) => ({
  name,
  description: 'An invented shell.',
  kind: 'flake',
  locked: true,
  floating: false,
  narHash: hash('B'),
  build: 'built',
  usedBy: [],
});
const hashOf = (seed: string): string => hash(seed);

export const registerHeldShells = (): void => {
  registerSettingsSweep();
  const scene = (globalThis as { __FY_SCENE__?: { answer?: (r: TransportRequest) => Promise<TransportAnswer | undefined> } })
    .__FY_SCENE__;
  const before = scene?.answer;
  if (scene === undefined || before === undefined) throw new Error('no scene registration');
  scene.answer = async request => {
    const path = request.path.split('?')[0] ?? '';
    const named = /^\/v1\/shells\/([a-z][a-z0-9-]*)(\/relock)?$/u.exec(path);
    if (request.method === 'GET' && named !== null && named[2] === undefined && named[1] !== 'nix')
      return json({ name: named[1], item: { flake: `github:example/shells/abc123#${named[1]}`, floating: false }, summary: summary(named[1] as string) });
    if (request.method === 'POST' && path === '/v1/shells/preview') {
      const name = (request.body as { name: string }).name;
      return json({ name, lock: lock(name) });
    }
    if (request.method === 'POST' && named !== null && named[2] === '/relock')
      return json(
        named[1] === 'rust-lab'
          ? { name: 'rust-lab', lock: lock('rust-lab') }
          : {
              name: named[1],
              lock: lock(named[1] as string),
              // The REAL sentences: a changed source, new content and a switch to floating, three at once.
              held: shellLoosens(
                { flake: 'github:example/shells/abc123#web', floating: false, approvedHash: hashOf('A') },
                { flake: 'github:example/shells/def456#web', floating: true, approvedHash: hashOf('C') },
              ),
            },
      );
    if (request.method === 'POST' && path === '/v1/shells') {
      const body = request.body as { name: string; item: { packages?: string[]; flake?: string; floating: boolean } };
      return json({ name: body.name, lock: lock(body.name), held: shellLoosens(undefined, body.item) });
    }
    return await before(request);
  };
};
