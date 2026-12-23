/**
 * The three Trusted Types policies: what each accepts, what each refuses, and that a browser without
 * Trusted Types gets the same strings by the same rules.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  createTrustedTypes,
  fragmentParsingPolicy,
  isDurianWorkerScriptUrl,
  isHighlightMarkup,
  isWorkerScriptUrl,
  type TrustedTypePolicyFactoryLike,
  trustedHighlight,
  trustedTypes,
  trustedWorkerUrl,
} from '../../../src/security/trusted-types.ts';

/**
 * Where `vite` serves a speech worker in local development: Voice's workers live in its plugin folder, outside the app's
 * root, so the dev server names them by absolute file path under `/@fs` (measured against a running dev server).
 */
const DEV = (engine: string, checkout = '/home/dev/ferretry'): string =>
  `/@fs${checkout}/packages/plugins/voice/app/worker/${engine}-worker.ts?worker_file&type=module`;

/** Where `vite` serves Conversation's Durian worker in local development: the same `/@fs` shape, its own folder and file. */
const DEV_DURIAN = (checkout = '/home/dev/ferretry'): string =>
  `/@fs${checkout}/packages/plugins/conversation/app/hypermedia/durian-worker.ts?worker_file&type=module`;

/** A factory that wraps each made value, so a test can tell a policy's value from a plain string. */
const factory = () => {
  const created: string[] = [];
  const value: TrustedTypePolicyFactoryLike = {
    createPolicy: (name, rules) => {
      created.push(name);
      return {
        ...(rules.createHTML === undefined
          ? {}
          : { createHTML: (input: string) => ({ trusted: 'html', value: rules.createHTML?.(input) }) }),
        ...(rules.createScriptURL === undefined
          ? {}
          : { createScriptURL: (input: string) => ({ trusted: 'url', value: rules.createScriptURL?.(input) }) }),
      };
    },
  };
  return { value, created };
};

describe('the policy names', () => {
  it('are exactly the ones public/_headers allows', () => {
    const headers = readFileSync(join(import.meta.dir, '../../../public/_headers'), 'utf8');
    expect(headers).toContain("require-trusted-types-for 'script'");

    const made = factory();
    createTrustedTypes(made.value);
    fragmentParsingPolicy(made.value);
    const directive = /(?:^|[\s;])trusted-types\s+([^;\n]+)/u.exec(headers)?.[1] ?? '';
    expect(directive.trim().split(/\s+/u).sort()).toEqual([...made.created].sort());
    expect([...made.created].sort()).toEqual(['fy-fragment', 'fy-highlight', 'fy-worker']);
  });
});

describe('isHighlightMarkup', () => {
  it('accepts highlight.js spans and escaped text, and nothing else', () => {
    expect(isHighlightMarkup('<span class="hljs-keyword">const</span> a = 1 &lt; 2;')).toBe(true);
    expect(isHighlightMarkup('<span class="hljs-title function_">f</span><span class="language-xml"></span>')).toBe(
      true,
    );
    expect(isHighlightMarkup('plain')).toBe(true);
    for (const markup of [
      '<img src=x onerror=alert(1)>',
      '<span class="x" onclick="alert(1)">x</span>',
      '<span class="a"><script>alert(1)</script></span>',
      '<span class="a">x</span >',
      'a > b',
    ]) {
      expect(isHighlightMarkup(markup)).toBe(false);
    }
  });
});

describe('isWorkerScriptUrl', () => {
  // Bun reads `import.meta.env` from the process environment; Vite's dev server sets DEV the same way for the page.
  beforeEach(() => {
    process.env.DEV = 'true';
    process.env.FY_DURIAN_DEV_WORKER_URL = DEV_DURIAN();
  });
  afterEach(() => {
    delete process.env.DEV;
    delete process.env.FY_DURIAN_DEV_WORKER_URL;
  });

  it('accepts the speech worker the build emits, and its dev-server address', () => {
    expect(isWorkerScriptUrl('/assets/sherpa-worker-D-Ue--TH.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('sherpa'))).toBe(true);
    expect(isWorkerScriptUrl('/assets/google-worker-CgpPCptw.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('google'))).toBe(true);
    expect(isWorkerScriptUrl('/assets/sherpa-worker-BxnMm6wE.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('sherpa'))).toBe(true);
    for (const url of [
      '/assets/sherpa-worker-.js',
      '/assets/sherpa-worker-abc.js?x=1',
      'https://evil.test/assets/sherpa-worker-abc.js',
      '/app/assets/sherpa-worker-abc.js',
      '/assets/other-worker-abc.js',
      DEV('sherpa').replace('?worker_file&type=module', ''),
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('accepts the dev server\u2019s address of Voice\u2019s workers wherever the checkout is, and no other file or path', () => {
    expect(isWorkerScriptUrl(DEV('sherpa', '/Users/jo-1/My Code/ferretry.worktrees/g22'))).toBe(true);
    expect(isWorkerScriptUrl(DEV('google', '/home/dev/a.b_c-d'))).toBe(true);
    // A URL parser writes a space as %20; any other escape is refused.
    expect(isWorkerScriptUrl(DEV('google', '/home/dev/My%20Code'))).toBe(true);
    // The shape measured from a running dev server in a worktree (a dot-led folder name).
    expect(isWorkerScriptUrl(DEV('google', '/home/dev/Workspace/ferretry/.worktrees/g22'))).toBe(true);
    for (const url of [
      DEV('evil'),
      DEV('sherpa', '/home/dev/../../etc'),
      DEV('sherpa', '/home/dev/./x'),
      DEV('sherpa', '/..'),
      DEV('sherpa', '/home/dev/%2e%2e'),
      DEV('sherpa', '/home/dev/a%2Fb'),
      DEV('sherpa', '/home/dev//x'),
      DEV('sherpa').replace('/@fs', '/@fsx'),
      DEV('sherpa').replace('/plugins/voice/', '/plugins/other/'),
      DEV('sherpa').replace('/app/worker/', '/app/lib/worker/'),
      `https://evil.test${DEV('sherpa')}`,
      `${DEV('sherpa')}&x=1`,
      DEV('sherpa').replace('/@fs/', '/@fs/%2e%2e/'),
      '/src/worker/sherpa-worker.ts?worker_file&type=module',
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('refuses the dev server address outside development mode (a release)', () => {
    delete process.env.DEV;
    expect(isWorkerScriptUrl(DEV('sherpa'))).toBe(false);
    expect(() => trustedWorkerUrl(DEV('sherpa'))).toThrow(TypeError);
  });

  it('accepts the Durian worker chunk the build emits, and nothing near it', () => {
    expect(isWorkerScriptUrl('/assets/durian-worker-DonRcPBX.js')).toBe(true);
    expect(isDurianWorkerScriptUrl('/assets/durian-worker-a_b-9.js')).toBe(true);
    expect(isDurianWorkerScriptUrl('/assets/sherpa-worker-abc.js')).toBe(false);
    for (const url of [
      '/assets/durian-worker-.js',
      '/assets/durian-worker-abc.js?x=1',
      '/assets/durian-worker-abc.js#x',
      'https://evil.test/assets/durian-worker-abc.js',
      '//evil.test/assets/durian-worker-abc.js',
      '/app/assets/durian-worker-abc.js',
      '/assets/sub/durian-worker-abc.js',
      '/assets/durian-worker-abc.mjs',
      '/assets/durian-worker-a/b.js',
      '/assets/durian-worker-abc.js\n',
      '/assets/durian-worker.js',
      '/src/hypermedia/durian-worker.ts?worker_file&type=module',
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it("accepts the Durian worker's dev-server address under the dev flag, and nothing near it", () => {
    expect(isWorkerScriptUrl(DEV_DURIAN())).toBe(true);
    expect(isDurianWorkerScriptUrl(DEV_DURIAN())).toBe(true);
    expect(isWorkerScriptUrl(DEV_DURIAN('/home/dev/Workspace/ferretry/.worktrees/vb16'))).toBe(false);
    expect(() => trustedWorkerUrl(DEV_DURIAN('/home/dev/Workspace/ferretry/.worktrees/vb16'))).toThrow(TypeError);
    expect(trustedWorkerUrl(DEV_DURIAN())).toBe(DEV_DURIAN());
    for (const url of [
      DEV_DURIAN('/home/dev/../../etc'),
      DEV_DURIAN('/home/dev//x'),
      DEV_DURIAN('/home/dev/%2e%2e'),
      DEV_DURIAN().replace('/@fs', '/@fsx'),
      DEV_DURIAN().replace('/plugins/conversation/', '/plugins/other/'),
      DEV_DURIAN().replace('/app/hypermedia/', '/app/lib/'),
      DEV_DURIAN().replace('durian-worker.ts', 'other-worker.ts'),
      `https://evil.test${DEV_DURIAN()}`,
      `${DEV_DURIAN()}&x=1`,
      DEV_DURIAN().replace('?worker_file&type=module', ''),
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('refuses the Durian worker dev address when the dev flag is off', () => {
    delete process.env.DEV;
    expect(isWorkerScriptUrl(DEV_DURIAN())).toBe(false);
    expect(() => trustedWorkerUrl(DEV_DURIAN())).toThrow(TypeError);
  });

  it('accepts the Google transcriber worker the build emits, and its dev-server address', () => {
    expect(isWorkerScriptUrl('/assets/google-worker-BTR2B3u1.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('google'))).toBe(true);
    for (const url of [
      '/assets/google-worker-.js',
      '/assets/google-worker-abc.js?x=1',
      'https://evil.test/assets/google-worker-abc.js',
      '/assets/google-abc.js',
      DEV('google').replace('?worker_file&type=module', ''),
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('refuses the speech workers this build no longer emits', () => {
    for (const removed of ['parakeet', 'vosk', 'whisper']) {
      expect(isWorkerScriptUrl(`/assets/${removed}-worker-DonRcPBX.js`)).toBe(false);
      expect(isWorkerScriptUrl(DEV(removed))).toBe(false);
    }
  });

  it('accepts the Opus speech-stream worker the build emits (V-2), and its dev-server address', () => {
    expect(isWorkerScriptUrl('/assets/opus-worker-Bq2x9Lk_.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('opus'))).toBe(true);
    for (const url of [
      '/assets/opus-worker-.js',
      '/assets/opus-worker-abc.js?x=1',
      'https://evil.test/assets/opus-worker-abc.js',
      '/assets/opus-abc.js',
      DEV('opus').replace('?worker_file&type=module', ''),
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('accepts the microphone worklet the build emits, and its dev-server address, and nothing near them', () => {
    expect(isWorkerScriptUrl('/assets/mic-worklet-Bq2x9Lk_.js')).toBe(true);
    expect(isWorkerScriptUrl(DEV('mic').replace('mic-worker.ts', 'mic-worklet.ts'))).toBe(true);
    for (const url of [
      '/assets/mic-worklet-.js',
      '/assets/mic-worklet-abc.js?x=1',
      '/assets/mic-worklet-abc.js#x',
      '/assets/mic-worklet-a/b.js',
      '/assets/mic-worker-abc.js',
      '/assets/mic-abc.js',
      'https://evil.test/assets/mic-worklet-abc.js',
      '//evil.test/assets/mic-worklet-abc.js',
      '/other/assets/mic-worklet-abc.js',
      DEV('mic').replace('mic-worker.ts', 'mic-worklet.ts').replace('?worker_file&type=module', ''),
      DEV('mic').replace('mic-worker.ts', 'mic-worklet.ts').replace('/voice/', '/../voice/'),
      DEV('mic').replace('mic-worker.ts', 'mic-worklet.ts').replace('/worker/', '/worker/x/'),
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });

  it('accepts only the app’s own worker, under its base path, with a machine label at most', () => {
    expect(isWorkerScriptUrl('/sw.verified.js')).toBe(true);
    expect(isWorkerScriptUrl('/app/sw.verified.js')).toBe(true);
    expect(isWorkerScriptUrl('/sw.verified.js?machine=Work%20laptop')).toBe(true);
    for (const url of [
      '/assets/sw.evil.js',
      '/sw.r1.js',
      'https://evil.test/sw.verified.js',
      '//evil.test/sw.verified.js',
      '/evil.js',
      '/sw.verified.js?machine=a&importScripts=x',
      '/sw.verified.js#x',
      'data:text/javascript,alert(1)',
    ]) {
      expect(isWorkerScriptUrl(url)).toBe(false);
    }
  });
});

describe('createTrustedTypes', () => {
  it('makes highlighter markup through fy-highlight, escaping anything that is not highlighter-shaped', () => {
    const made = factory();
    const types = createTrustedTypes(made.value);

    expect(made.created).toEqual(['fy-highlight', 'fy-worker']);
    expect(types.html('<span class="hljs-string">"a"</span>')).toEqual({
      trusted: 'html',
      value: '<span class="hljs-string">"a"</span>',
    });
    expect(types.html('<img src=x onerror=alert(1)>')).toEqual({
      trusted: 'html',
      value: '&lt;img src=x onerror=alert(1)&gt;',
    });
  });

  it('makes the worker URL through fy-worker, and the policy itself refuses any other script', () => {
    const made = factory();
    const types = createTrustedTypes(made.value);

    expect(types.scriptUrl('/sw.verified.js?machine=Home')).toEqual({
      trusted: 'url',
      value: '/sw.verified.js?machine=Home',
    } as unknown as string);
    expect(() => types.scriptUrl('https://evil.test/sw.js')).toThrow(/not the app's own/u);
  });

  it('keeps the policy’s own check even for a caller that skips the helper', () => {
    let rules: Parameters<TrustedTypePolicyFactoryLike['createPolicy']>[1] = {};
    createTrustedTypes({
      createPolicy: (name, given) => {
        if (name === 'fy-highlight') rules = given;
        return {};
      },
    });
    expect(() => rules.createHTML?.('<b>x</b>')).toThrow(/not highlighter output/u);
    expect(rules.createHTML?.('<span class="hljs-number">1</span>')).toBe('<span class="hljs-number">1</span>');
  });

  it('gives the same strings by the same rules where the browser has no Trusted Types', () => {
    const plain = createTrustedTypes(undefined);
    expect(plain.html('<span class="hljs-number">1</span>')).toBe('<span class="hljs-number">1</span>');
    expect(plain.html('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(plain.scriptUrl('/sw.verified.js')).toBe('/sw.verified.js');
    expect(() => plain.scriptUrl('/evil.js')).toThrow(TypeError);
  });

  it('falls back to the plain rules when a policy comes back without the method', () => {
    const bare = createTrustedTypes({ createPolicy: () => ({}) });
    expect(bare.html('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');
    expect(bare.scriptUrl('/sw.verified.js')).toBe('/sw.verified.js');
  });
});

describe('the page’s shared policies', () => {
  it('are created once and serve both helpers', () => {
    expect(trustedTypes()).toBe(trustedTypes());
    expect(trustedHighlight('<span class="hljs-keyword">if</span>')).toBe('<span class="hljs-keyword">if</span>');
    expect(trustedWorkerUrl('/sw.verified.js')).toBe('/sw.verified.js');
  });
});

describe('fragmentParsingPolicy', () => {
  it('makes one fy-fragment policy per factory, passing markup through for the sanitizer to judge', () => {
    // Arrange
    const created: string[] = [];
    let rules: { createHTML?: (input: string) => string; createScriptURL?: (input: string) => string } = {};
    const fake: TrustedTypePolicyFactoryLike = {
      createPolicy: (name, given) => {
        created.push(name);
        rules = given;
        return given;
      },
    };

    // Act
    const first = fragmentParsingPolicy(fake);
    const second = fragmentParsingPolicy(fake);

    // Assert — the policy does not judge markup (DOMPurify does) and never makes a script URL.
    expect(created).toEqual(['fy-fragment']);
    expect(second).toBe(first);
    expect(rules.createHTML?.('<p onclick="x">a</p>')).toBe('<p onclick="x">a</p>');
    expect(() => rules.createScriptURL?.('/x.js')).toThrow(/script URL inside an html fragment/u);
  });

  it('is absent where the browser has no Trusted Types', () => {
    expect(fragmentParsingPolicy(undefined)).toBeNull();
  });
});
