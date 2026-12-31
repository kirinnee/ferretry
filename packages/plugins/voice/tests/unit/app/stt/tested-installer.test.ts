/**
 * Proves an install that ends with a test: the model counts as installed only when the test passes; a test that fails takes the
 * whole install back (the inner Remove) and ends in an `integrity` failure that names the engine and the reason; a download that
 * fails or is cancelled is not tested at all; and status, size and Remove are the inner install's own.
 */

import { describe, it } from 'bun:test';
import should from 'should';
import { TestedInstaller } from '../../../../app/lib/stt/bundle-set.ts';
import {
  ModelInstallError,
  type ModelInstaller,
  type ModelInstallOptions,
  type ModelStoreStatus,
} from '../../../../app/lib/stt/model-store.ts';

class Inner implements ModelInstaller {
  readonly totalBytes = 2_048;
  state: ModelStoreStatus = { state: 'absent' };
  installs = 0;
  removes = 0;
  failWith: Error | null = null;
  removeFails = false;

  status(): Promise<ModelStoreStatus> {
    return Promise.resolve(this.state);
  }
  async install(options?: ModelInstallOptions): Promise<void> {
    this.installs += 1;
    options?.onProgress?.({ label: 'Speech model', downloadedBytes: 1, totalBytes: 2 });
    if (this.failWith !== null) throw this.failWith;
    this.state = { state: 'installed', version: 'v1', bytes: 2_048, installedAt: '2026-12-30T00:00:00.000Z' };
  }
  remove(): Promise<void> {
    this.removes += 1;
    this.state = { state: 'absent' };
    return this.removeFails ? Promise.reject(new Error('storage busy')) : Promise.resolve();
  }
}

const rejection = async (promise: Promise<unknown>): Promise<ModelInstallError> => {
  try {
    await promise;
  } catch (error) {
    return error as ModelInstallError;
  }
  throw new Error('it did not reject');
};

describe('TestedInstaller', () => {
  it('installs, runs the test once, and leaves the model installed when it passes', async () => {
    const inner = new Inner();
    let tests = 0;
    const progress: string[] = [];
    const store = new TestedInstaller(inner, 'TinyASR', () => {
      tests += 1;
      return Promise.resolve();
    });
    await store.install({ onProgress: report => progress.push(report.label) });
    should(tests).equal(1);
    should(inner.removes).equal(0);
    should(progress).eql(['Speech model']);
    should((await store.status()).state).equal('installed');
    should(store.totalBytes).equal(2_048);
  });

  it('takes the install back when the test fails, and says which engine and why', async () => {
    const inner = new Inner();
    const store = new TestedInstaller(inner, 'TinyASR', () => Promise.reject(new Error('out of memory')));
    const error = await rejection(store.install());
    should(error).be.instanceOf(ModelInstallError);
    should(error.code).equal('integrity');
    should(error.message).equal('TinyASR did not pass its test on this device, so it was removed (out of memory).');
    should(inner.removes).equal(1);
    should((await store.status()).state).equal('absent');
  });

  it('still reports the failed test when taking the install back fails too', async () => {
    const inner = new Inner();
    inner.removeFails = true;
    const store = new TestedInstaller(inner, 'TinyASR', () => Promise.reject(new Error('')));
    const error = await rejection(store.install());
    should(error.code).equal('integrity');
    should(error.message).equal('TinyASR did not pass its test on this device, so it was removed.');
    should(inner.removes).equal(1);
  });

  it('says "stopped", not "did not pass", when the test was broken off because the page unloaded the model', async () => {
    const inner = new Inner();
    const store = new TestedInstaller(inner, 'TinyASR', () =>
      Promise.reject(Object.assign(new Error('The speech model was unloaded.'), { code: 'cancelled' })),
    );
    const error = await rejection(store.install());
    should(error).be.instanceOf(ModelInstallError);
    should(error.code).equal('cancelled');
    should(error.message).equal('TinyASR’s test was stopped before it ended, so it was removed. Install it again.');
    should(inner.removes).equal(1);
  });

  it('does not test a download that failed or was cancelled, and keeps its error', async () => {
    const inner = new Inner();
    inner.failWith = new ModelInstallError('network', 'The download stopped.');
    let tests = 0;
    const store = new TestedInstaller(inner, 'TinyASR', () => {
      tests += 1;
      return Promise.resolve();
    });
    const error = await rejection(store.install());
    should(error.code).equal('network');
    should(tests).equal(0);
    should(inner.removes).equal(0);
  });

  it('removes through the inner install', async () => {
    const inner = new Inner();
    const store = new TestedInstaller(inner, 'TinyASR', () => Promise.resolve());
    await store.install();
    await store.remove();
    should(inner.removes).equal(1);
  });

  it('ends a test that never answers at its time limit: the install is taken back and the test is told to stop', async () => {
    const inner = new Inner();
    let told = false;
    const store = new TestedInstaller(
      inner,
      'TinyASR',
      signal => {
        signal.addEventListener('abort', () => {
          told = true;
        });
        return new Promise<void>(() => undefined);
      },
      { limitMs: 20 },
    );
    const error = await rejection(store.install());
    should(error.code).equal('integrity');
    should(error.message).equal(
      'TinyASR did not pass its test on this device, so it was removed (it did not answer within 0 s).',
    );
    should(told).equal(true);
    should(inner.removes).equal(1);
    should((await store.status()).state).equal('absent');
  });

  it('ends a test that ignores its signal when the person presses Cancel, and takes the install back at once', async () => {
    const inner = new Inner();
    const cancel = new AbortController();
    const store = new TestedInstaller(inner, 'TinyASR', () => new Promise<void>(() => undefined), { limitMs: 60_000 });
    const running = rejection(store.install({ signal: cancel.signal }));
    await new Promise(resolve => setTimeout(resolve, 5));
    cancel.abort();
    const error = await running;
    should(error.code).equal('cancelled');
    should(inner.removes).equal(1);
  });

  it('is already ended when Cancel was pressed before the test began', async () => {
    const inner = new Inner();
    const cancel = new AbortController();
    cancel.abort();
    const store = new TestedInstaller(inner, 'TinyASR', () => new Promise<void>(() => undefined));
    const error = await rejection(store.install({ signal: cancel.signal }));
    should(error.code).equal('cancelled');
    should(inner.removes).equal(1);
  });

  describe('with a mark of its own that the test passed', () => {
    class Mark {
      set_ = false;
      has(): Promise<boolean> {
        return Promise.resolve(this.set_);
      }
      set(): Promise<void> {
        this.set_ = true;
        return Promise.resolve();
      }
      clear(): Promise<void> {
        this.set_ = false;
        return Promise.resolve();
      }
    }

    it('reads "installed" only after the test passed', async () => {
      const inner = new Inner();
      const mark = new Mark();
      const store = new TestedInstaller(inner, 'TinyASR', () => Promise.resolve(), { mark });
      await store.install();
      should((await store.status()).state).equal('installed');
    });

    it('reads a reload in the middle of the test as not finished, never as installed', async () => {
      const inner = new Inner();
      const mark = new Mark();
      // The files all arrived; the page went away before the test answered, so the mark was never set.
      inner.state = { state: 'installed', version: 'v1', bytes: 2_048, installedAt: '2026-12-30T00:00:00.000Z' };
      const store = new TestedInstaller(inner, 'TinyASR', () => Promise.resolve(), { mark });
      should(await store.status()).eql({ state: 'partial', downloadedBytes: 2_048 });
      await store.install();
      should((await store.status()).state).equal('installed');
    });

    it('clears the mark when a test fails and when Remove runs', async () => {
      const inner = new Inner();
      const mark = new Mark();
      const failing = new TestedInstaller(inner, 'TinyASR', () => Promise.reject(new Error('out of memory')), { mark });
      await rejection(failing.install());
      should(mark.set_).equal(false);
      const passing = new TestedInstaller(inner, 'TinyASR', () => Promise.resolve(), { mark });
      await passing.install();
      should(mark.set_).equal(true);
      await passing.remove();
      should(mark.set_).equal(false);
    });
  });
});
