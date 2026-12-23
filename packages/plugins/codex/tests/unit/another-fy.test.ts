import { describe, expect, test } from 'bun:test';
import { milliseconds } from '@ferretry/std';
import { AnotherFy } from '../../daemon/adapters/another-fy.ts';
import { realClock } from '../support/ports.ts';

/** A machine of files: `real` maps a path to the file it reaches; only the paths listed there are runnable. */
const machine = (input: { own?: string; home?: string; real: Record<string, string>; fail?: boolean }) => {
  const host = {
    resolve: async (name: string) => (name === 'fy' ? input.own : undefined),
    environment: async () => input.home,
    runnable: async (path: string) => {
      if (input.fail) throw new Error('no look');
      return path in input.real;
    },
    realpath: async (path: string) => input.real[path] ?? path,
  };
  return { subject: new AnotherFy(host, 'fy', realClock()) };
};

describe('another fy in a usual place', () => {
  test('a different file in a usual place is another fy, and the place is said', async () => {
    const { subject } = machine({
      own: '/pane/bin/fy',
      home: '/home/p',
      real: { '/pane/bin/fy': '/real/fy5', '/home/p/.local/bin/fy': '/real/fy4' },
    });
    expect(await subject.where()).toBe('~/.local/bin');
  });

  test("the pane's own fy, reached through a usual place by a link, is not another", async () => {
    const { subject } = machine({
      own: '/pane/bin/fy',
      home: '/home/p',
      real: { '/pane/bin/fy': '/real/fy5', '/home/p/bin/fy': '/real/fy5', '/usr/local/bin/fy': '/real/fy5' },
    });
    expect(await subject.where()).toBeUndefined();
  });

  test('a second fy outside the usual places is not looked for', async () => {
    const { subject } = machine({
      own: '/pane/bin/fy',
      home: '/home/p',
      real: { '/pane/bin/fy': '/real/fy5', '/elsewhere/fy': '/real/fy4' },
    });
    expect(await subject.where()).toBeUndefined();
  });

  test('every doubt is a no: no own fy, no home for a ~ place, a failed look', async () => {
    expect(await machine({ home: '/home/p', real: { '/usr/local/bin/fy': '/x' } }).subject.where()).toBeUndefined();
    expect(
      await machine({ own: '/pane/bin/fy', real: { '/pane/bin/fy': '/a', '/home/p/bin/fy': '/b' } }).subject.where(),
    ).toBeUndefined();
    expect(
      await machine({
        own: '/pane/bin/fy',
        home: '/home/p',
        real: { '/usr/local/bin/fy': '/b' },
        fail: true,
      }).subject.where(),
    ).toBeUndefined();
  });

  test('a look that does not answer within the one limit is a no', async () => {
    const host = {
      resolve: async () => '/pane/bin/fy',
      environment: async () => '/home/p',
      runnable: () => new Promise<boolean>(() => undefined),
      realpath: async (path: string) => path,
    };
    expect(await new AnotherFy(host, 'fy', realClock(), milliseconds(30)).where()).toBeUndefined();
  });

  test('a place that holds no home-relative name still counts without a home', async () => {
    const { subject } = machine({
      own: '/pane/bin/fy',
      real: { '/pane/bin/fy': '/real/fy5', '/usr/local/bin/fy': '/real/fy4' },
    });
    expect(await subject.where()).toBe('/usr/local/bin');
  });
});
