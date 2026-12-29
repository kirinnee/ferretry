import { describe, expect, test } from 'bun:test';
import { hiddenValue, rawTextHoldsSecret } from '@ferretry/std/credential-words';
import routes from '../../../../../scripts/validate/route-security.json';
import {
  CAPABILITY_NAMES,
  DEFAULT_GATE_CONFIG,
  type GateConfig,
  gateConfigLoosens,
  looseningKeyOf,
} from '../../contract/index.ts';

const AXES = ['use', 'configure'] as const;
const rights = CAPABILITY_NAMES.flatMap(name => AXES.map(axis => ({ name, axis, key: `grants.${name}.${axis}` })));

/** What one edit says: every right off before, and only what is named moves. */
const said = (after: (from: GateConfig) => GateConfig, from: GateConfig = nothingOn()): readonly string[] =>
  gateConfigLoosens(from, after(from));
const nothingOn = (): GateConfig => ({
  ...DEFAULT_GATE_CONFIG,
  grants: Object.fromEntries(
    CAPABILITY_NAMES.map(name => [name, { use: false, configure: false }]),
  ) as GateConfig['grants'],
});
const turnedOn = (name: (typeof CAPABILITY_NAMES)[number], axis: (typeof AXES)[number]): readonly string[] =>
  said(from => ({ ...from, grants: { ...from.grants, [name]: { ...from.grants[name], [axis]: true } } }));

/** Each number that can be raised, over its whole range in the file: the lowest and the highest one, and one step. */
const NUMBERS = {
  unlockValidityHours: [1, 2, 168],
  stepUpWindowMinutes: [0, 1, 60],
  deviceKeyRotationDays: [7, 8, 90],
  idleExpiryDays: [1, 2, 90],
  memberUnlockDays: [1, 2, 90],
} as const;
const everySentence = (): readonly { key: string; sentence: string }[] => [
  ...rights.flatMap(({ name, axis, key }) => turnedOn(name, axis).map(sentence => ({ key, sentence }))),
  ...(['unlockOnOpen', 'stepUpOnActions'] as const).flatMap(field =>
    said(from => ({ ...from, security: { ...from.security, [field]: false } }), {
      ...nothingOn(),
      security: { ...DEFAULT_GATE_CONFIG.security, unlockOnOpen: true, stepUpOnActions: true },
    }).map(sentence => ({ key: `security.${field}`, sentence })),
  ),
  ...Object.entries(NUMBERS).flatMap(([field, [low, next, high]]) =>
    [
      [low, next],
      [low, high],
      [next, high],
    ].flatMap(([from, to]) =>
      said(before => ({ ...before, security: { ...before.security, [field]: to } }), {
        ...nothingOn(),
        security: { ...DEFAULT_GATE_CONFIG.security, [field]: from },
      }).map(sentence => ({ key: `security.${field}`, sentence })),
    ),
  ),
  ...said(from => ({ ...from, warden: { remote: true } })).map(sentence => ({ key: 'warden.remote', sentence })),
];

describe('what a loosening of gate.yaml says to the owner', () => {
  test('every right and every setting has its own sentence, and each is found again by its key alone', () => {
    const all = everySentence();
    expect(all).toHaveLength(rights.length + 2 + 3 * Object.keys(NUMBERS).length + 1);
    expect(new Set(all.map(each => each.sentence)).size).toBe(all.length);
    for (const { key, sentence } of all) {
      expect([sentence, looseningKeyOf(sentence)]).toEqual([sentence, key as never]);
      // Only the whole sentence is that one: neither its start nor one that goes on.
      expect(looseningKeyOf(sentence.slice(0, -1))).toBeUndefined();
      expect(looseningKeyOf(`${sentence} and more`)).toBeUndefined();
      expect(looseningKeyOf(` ${sentence}`)).toBeUndefined();
    }
  });

  test('the words of a version before stand for nothing: a yes never comes from them', () => {
    for (const old of [
      'grants terminal.use turned on',
      'security unlockOnOpen loosened from true to false',
      'security idleExpiryDays loosened from 30 to 60',
      'a remote warden is now honoured',
      '',
    ])
      expect(looseningKeyOf(old)).toBeUndefined();
  });

  test('each is one plain line that the request shows whole above its button, and none looks like a secret', () => {
    for (const { sentence } of everySentence()) {
      // 160 is what the request's first lines hold, its full stop included.
      expect([sentence, sentence.length < 160]).toEqual([sentence, true]);
      expect(sentence.replace('GitHub', '')).not.toMatch(/[\n.]|[a-z][A-Z]/u);
      expect([sentence, rawTextHoldsSecret(sentence), hiddenValue('', sentence, 'words')]).toEqual([
        sentence,
        false,
        false,
      ]);
    }
  });

  /**
   * The strongest things each sentence names, by a route that opens them. A route that asks for another right now makes this red: then the sentence says
   * something the right no longer gives. It does NOT find a new, stronger route no sentence names.
   */
  const OPENS: Readonly<Record<string, readonly string[]>> = {
    'fleet.use': [
      'POST /v1/ferrets/:id/send',
      'POST /v1/ferrets/:id/stop',
      'POST /v1/ferrets/:id/resume',
      'POST /v1/board/cards',
    ],
    'fleet.configure': [
      'POST /v1/ferrets',
      'POST /v1/loops',
      'POST /v1/accounts/export',
      'POST /v1/tools/installs',
      'POST /v1/plugins/added',
      'POST /v1/daemon/update',
    ],
    'terminal.use': [
      'POST /v1/ferrets/:id/terminals',
      'POST /v1/ferrets/:id/permission',
      'POST /v1/ferrets/:id/answer',
      'POST /v1/ferrets/:id/dialog',
    ],
    'terminal.configure': ['POST /v1/copy-rules'],
    'browser.use': ['POST /v1/ferrets/:id/browser'],
    'browser.configure': ['POST /v1/browser/proxy/test'],
    'filesystem.use': ['GET /v1/ferrets/:id/fs/file', 'GET /v1/ferrets/:id/fs/changes'],
    'filesystem.configure': [
      'POST /v1/projects',
      'DELETE /v1/projects/:id',
      'POST /v1/worktrees/remove',
      'PUT /v1/ferrets/:id/fs/file',
      'POST /v1/ferrets/:id/mcp/servers/approve',
    ],
    'warden.use': ['GET /v1/warden/report', 'POST /v1/warden/run'],
    'warden.configure': ['PATCH /v1/warden/config', 'POST /v1/warden/command-overrule'],
    'pairing.use': ['POST /v1/pair/code', 'DELETE /v1/pair/devices/:id', 'PATCH /v1/pair/devices/:id/grants'],
    'pairing.configure': ['PATCH /v1/security', 'PUT /v1/tunnel', 'POST /v1/connector/requests/:id/approve'],
    'secrets.use': ['POST /v1/secrets/use', 'POST /v1/sign-in-grants/:id/answer', 'POST /v1/pulls/:id/:id/:id/comment'],
    'secrets.configure': [
      'POST /v1/secrets/reveal',
      'DELETE /v1/secrets/:id',
      'POST /v1/secrets/exports/:id',
      'DELETE /v1/accounts/:id',
      'POST /v1/pulls/:id/:id/:id/merge',
    ],
    'sharing.use': ['POST /v1/registries', 'POST /v1/registry-shares'],
    'sharing.configure': ['PUT /v1/registries/:id/visibility'],
    'voice.use': ['POST /v1/voice/warm'],
    'voice.configure': ['POST /v1/voice/engine/install', 'DELETE /v1/voice/engine'],
    'device.use': ['POST /v1/devices/:id/:id/control', 'GET /v1/devices/:id/:id/stream'],
    'device.configure': ['POST /v1/devices/:id/:id/open', 'POST /v1/devices/:id/:id/close'],
  };
  test('what a sentence names is really opened by its right', () => {
    const rows = (routes as { rows: readonly { key?: string; capability?: { capability: string; axis: string } }[] })
      .rows;
    const opened = new Set(
      rows.map(
        row => `${row.capability?.capability}.${row.capability?.axis} ${row.key?.replace(/:[a-zA-Z]+/gu, ':id')}`,
      ),
    );
    expect(Object.keys(OPENS).sort()).toEqual(rights.map(({ name, axis }) => `${name}.${axis}`).sort());
    const missing = Object.entries(OPENS).flatMap(([right, keys]) =>
      keys.map(key => `${right} ${key}`).filter(each => !opened.has(each)),
    );
    expect(missing).toEqual([]);
  });
});
