import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { type AddonLoader, loadAddon } from '../../../daemon/worker/native-addon.ts';

/**
 * A build made by Nix names the C++ library the voice engines' addon needs (`nix/ferretry.nix`): the worker opens it before
 * the addon. Every other build loads the addon alone, as before.
 */
const RUNTIME = '/nix/store/example-gcc-lib/lib/libstdc++.so.6';
const MISSING = 'libstdc++.so.6: cannot open shared object file: No such file or directory';

/** A loader as the system's: the addon opens only where the C++ library is open already, or the system finds one itself. */
function fakeLoader(options: { runtime?: string; opens?: boolean; systemHasIt?: boolean }) {
  const opened: string[] = [];
  const loader: AddonLoader = {
    runtime: options.runtime,
    openRuntime: path => {
      if (options.opens === false) throw new Error('it is not a library');
      opened.push(path);
      return {};
    },
    openAddon: (holder, path) => {
      if (options.systemHasIt !== true && !opened.includes(RUNTIME)) throw new Error(MISSING);
      opened.push(path);
      holder.exports = { version: '2.0.3', createOfflineTts: () => ({}), createOfflineRecognizer: () => ({}) };
    },
  };
  return { loader, opened };
}

describe('the native addon in a build that names its C++ library', () => {
  it('should open the C++ library first, so the addon loads where the system has none', () => {
    const { loader, opened } = fakeLoader({ runtime: RUNTIME });

    const addon = loadAddon('/models/named/sherpa-onnx.node', loader);

    expect(addon.version).toBe('2.0.3');
    expect(opened).toEqual([RUNTIME, '/models/named/sherpa-onnx.node']);
  });

  it('should open nothing but the addon in a build that names none', () => {
    const { loader, opened } = fakeLoader({ systemHasIt: true });

    loadAddon('/models/plain/sherpa-onnx.node', loader);

    expect(opened).toEqual(['/models/plain/sherpa-onnx.node']);
  });

  it('should say what the addon misses when the named library does not open', () => {
    const { loader } = fakeLoader({ runtime: '/nix/store/broken/libstdc++.so.6', opens: false });

    expect(() => loadAddon('/models/broken/sherpa-onnx.node', loader)).toThrow(MISSING);
  });

  it('should be named by the Nix build under the name the worker reads', async () => {
    const root = join(import.meta.dir, '../../../../../..');
    const nix = await Bun.file(join(root, 'nix/ferretry.nix')).text();
    const worker = await Bun.file(join(root, 'packages/plugins/voice/daemon/worker/native-addon.ts')).text();

    expect(nix).toContain(`--define '__FY_CXX_RUNTIME__=\\"\${pkgs.stdenv.cc.cc.lib}/lib/libstdc++.so.6\\"'`);
    expect(worker).toContain('declare const __FY_CXX_RUNTIME__');
  });
});
