import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  DOCKER_SIGN_IN_WORDS,
  PutDockerSignInRequestSchema,
  dockerSignInDifferences,
  dockerSignInState,
} from '../../contract/docker-sign-in.ts';
import { AccountsConfigSchema } from '../../contract/wire.ts';

const state = (over: Partial<Parameters<typeof dockerSignInState>[0]> = {}) =>
  dockerSignInState({ platform: 'linux', fileState: 'valid', file: { dockerSignIn: true }, ...over });

describe('the state in effect', () => {
  test('is off by default: no file, no line, or a line that says false', () => {
    expect(state({ fileState: 'absent', file: undefined })).toBe('off');
    expect(state({ file: {} })).toBe('off');
    expect(state({ file: { dockerSignIn: false } })).toBe('off');
  });
  test('is on only for a valid (or held-beside) file that says true on Linux', () => {
    expect(state()).toBe('on');
    expect(state({ fileState: 'held' })).toBe('on');
  });
  test('a broken file is off, even though the last good lines stay in effect', () => {
    expect(state({ fileState: 'invalid' })).toBe('off');
  });
  test('anywhere but Linux it is linux-only, whatever the file says', () => {
    expect(state({ platform: 'darwin' })).toBe('linux-only');
    expect(state({ platform: 'win32', file: {} })).toBe('linux-only');
  });
});

describe('turning it on is the loosening', () => {
  test('off to on is held; on to off, on to on and off to off never are', () => {
    expect(dockerSignInDifferences({}, { dockerSignIn: true })).toEqual([
      'turns docker sign-in on (another program running as your user could catch the login while docker signs in)',
    ]);
    // The held sentence carries the limit itself, in the words of the screen's line, so an owner who never saw the switch reads it first.
    expect(DOCKER_SIGN_IN_WORDS.allowing.toLowerCase()).toContain(
      DOCKER_SIGN_IN_WORDS.limit.toLowerCase().replace(/\.$/u, ''),
    );
    expect(dockerSignInDifferences({ dockerSignIn: false }, { dockerSignIn: true })).toHaveLength(1);
    expect(dockerSignInDifferences({ dockerSignIn: true }, { dockerSignIn: false })).toEqual([]);
    expect(dockerSignInDifferences({ dockerSignIn: true }, {})).toEqual([]);
    expect(dockerSignInDifferences({ dockerSignIn: true }, { dockerSignIn: true })).toEqual([]);
    expect(dockerSignInDifferences({}, {})).toEqual([]);
    expect(dockerSignInDifferences({}, undefined)).toEqual([]);
  });
});

describe('the file line and the words', () => {
  test('accounts.yaml accepts a boolean and nothing else', () => {
    expect(AccountsConfigSchema.safeParse({ dockerSignIn: true }).success).toBe(true);
    expect(AccountsConfigSchema.safeParse({ dockerSignIn: 'yes' }).success).toBe(false);
    expect(PutDockerSignInRequestSchema.safeParse({ enabled: false }).success).toBe(true);
    expect(PutDockerSignInRequestSchema.safeParse({ enabled: 1 }).success).toBe(false);
    expect(PutDockerSignInRequestSchema.safeParse({ enabled: true, x: 1 }).success).toBe(false);
  });
  test('the limit line names the real risk, in the owner’s words', () => {
    expect(DOCKER_SIGN_IN_WORDS.limit).toBe(
      'Another program running as your user could catch the login while docker signs in.',
    );
    expect(DOCKER_SIGN_IN_WORDS.linuxOnly).toContain('Linux only for now');
    expect(DOCKER_SIGN_IN_WORDS.usedLabel).toBe('Docker used');
    expect(DOCKER_SIGN_IN_WORDS.stopsAfter).toBe('A push or pull is stopped after 4 minutes.');
    expect(DOCKER_SIGN_IN_WORDS.noDocker).toBe('No docker was found in a trusted place on this machine.');
    expect(DOCKER_SIGN_IN_WORDS.addsSettings).toBe(
      'Some dockers add settings of their own (the Nix package does). Ferretry gives those no login.',
    );
    expect(DOCKER_SIGN_IN_WORDS.refusedAddsSettings).toBe(
      "Ferretry gave this docker no login: it adds settings of its own when it starts (the Nix package of docker does). Install your system's docker client package (on Ubuntu: docker.io) and put it first on Ferretry’s path, or sign in with docker's own login in a terminal on this machine.",
    );
    expect(DOCKER_SIGN_IN_WORDS.linuxOnly).toContain('on a Mac'.replace('on', 'On'));
  });
});

describe('the docs say what the screen says', () => {
  const repo = resolve(import.meta.dir, '../../../../..');
  const docs = (name: string) => readFileSync(join(repo, name), 'utf8').replace(/\s+/g, ' ');
  test('docs/secrets.md: off by default, the screen’s limit line word for word, Linux only, and the /proc limit it stands for', () => {
    const secrets = docs('docs/secrets.md');
    expect(secrets).toContain('**Off by default.**');
    expect(secrets).toContain(`'${DOCKER_SIGN_IN_WORDS.limit}'`);
    expect(secrets).toContain('Linux only for now');
    expect(secrets).toContain('/proc/<pid>/fd');
    expect(secrets).toContain('Not proved with a real Docker Engine');
    expect(secrets).toContain(DOCKER_SIGN_IN_WORDS.stopsAfter);
    expect(secrets).toContain('240 seconds');
    expect(secrets).toContain('nothing of this is run on macOS');
    expect(secrets).not.toContain('kernel-darwin` step.');
    expect(secrets).toContain('the last count the kernel told');
    expect(secrets).not.toMatch(/`executable`, `loader`/u);
    expect(secrets).toContain(DOCKER_SIGN_IN_WORDS.addsSettings);
    expect(secrets).toContain(DOCKER_SIGN_IN_WORDS.refusedAddsSettings);
  });
  test('docs/config-files.md names the dockerSignIn line and its default', () => {
    const config = docs('docs/config-files.md');
    expect(config).toContain('dockerSignIn');
    expect(config).toMatch(/dockerSignIn[^|]*off/i);
  });
  test('docs/security/known-gaps.md: the ptrace and run-folder rows describe the held program, the sealed memfd and the declared names', () => {
    const gaps = docs('docs/security/known-gaps.md');
    expect(gaps).toContain('/proc/<pid>/fd');
    expect(gaps).toContain('adds settings of its own');
    expect(gaps).toContain('The Nix package of docker');
    expect(gaps).toContain('the request the owner allows');
    expect(gaps).toContain('4 minutes');
    expect(gaps).toContain('libexec/docker/docker');
    expect(gaps).toContain('no fallback');
    expect(gaps).toContain('docker.io');
    expect(gaps).toContain('sealed memory file');
    expect(gaps).toContain('exact value for every environment name');
    expect(gaps).toContain("channel's read-only descriptor of the bound program");
    expect(gaps).not.toContain('re-reading/hashing it right before spawn');
  });
});
