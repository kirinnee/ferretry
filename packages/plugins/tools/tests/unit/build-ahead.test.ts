import { describe, expect, test } from 'bun:test';
import type { ProjectToolsFile } from '../../contract/index.ts';
import { buildAhead } from '../../daemon/lib/build-ahead.ts';
import { ID_A, ID_B, LOCK, manifest } from './support.ts';

const install = { secrets: {}, signIn: 'ok' as const, addedAt: '2026-12-17T12:00:00.000Z' as never };

describe('build ahead: every installed flake is started once, and nothing waits', () => {
  test('a tool two projects install, and a tool with no install left, start one build between them; a stored flake is the one prepared', async () => {
    const prepared: string[] = [];
    const commands: string[] = [];
    const warned: string[] = [];
    await buildAhead({
      installs: {
        all: () =>
          new Map<string, ProjectToolsFile>([
            [ID_A, { tools: { aws: { default: 'a', installs: { a: install } }, ghost: { installs: {} } } }],
            [
              ID_B,
              {
                tools: {
                  aws: { default: 'b', installs: { b: install } },
                  jq: { default: 'j', installs: { j: install } },
                },
              },
            ],
          ]),
      },
      packages: {
        read: async tool =>
          tool === 'jq'
            ? undefined
            : { package: manifest({ flake: { ref: `github:example/${tool}`, lock: LOCK } }), skillFiles: 1 },
      },
      programs: {
        prepare: (flake, name) => {
          prepared.push(flake.ref);
          commands.push(name);
        },
      },
      warn: line => void warned.push(line),
    });
    expect(prepared).toEqual(['github:example/aws']);
    expect(commands).toEqual(['aws']);
    expect(warned).toEqual([]);
  });

  test('a package that cannot be read is said by name and does not stop the others', async () => {
    const prepared: string[] = [];
    const commands: string[] = [];
    const warned: string[] = [];
    await buildAhead({
      installs: {
        all: () =>
          new Map<string, ProjectToolsFile>([
            [
              ID_A,
              {
                tools: {
                  aws: { default: 'a', installs: { a: install } },
                  jq: { default: 'j', installs: { j: install } },
                },
              },
            ],
          ]),
      },
      packages: {
        read: async tool => {
          if (tool === 'aws') throw new Error('disk');
          return {
            package: manifest({ bin: 'jq-cli', flake: { ref: 'github:example/jq', lock: LOCK } }),
            skillFiles: 1,
          };
        },
      },
      programs: {
        prepare: (flake, name) => {
          prepared.push(flake.ref);
          commands.push(name);
        },
      },
      warn: line => void warned.push(line),
    });
    expect(prepared).toEqual(['github:example/jq']);
    expect(commands).toEqual(['jq-cli']);
    expect(warned).toEqual(['Tools: could not read aws to build it ahead']);
  });
});
