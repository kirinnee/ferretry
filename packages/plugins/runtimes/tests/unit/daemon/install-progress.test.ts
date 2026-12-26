import { describe, expect, test } from 'bun:test';
import { InstallProgress } from '../../../daemon/lib/install-progress.ts';

describe('what a running tool install is doing', () => {
  test('says nothing until an install begins', () => {
    expect(new InstallProgress().view()).toEqual({ running: false, items: [] });
  });

  test('every tool waits, then follows its own steps, and a finished tool stays readable', () => {
    const progress = new InstallProgress();
    progress.begin([
      { harness: 'kiro', how: 'Download Kiro.' },
      { harness: 'opencode', how: 'Download OpenCode.' },
    ]);
    expect(progress.view()).toEqual({
      running: true,
      items: [
        { harness: 'kiro', how: 'Download Kiro.', stage: 'waiting' },
        { harness: 'opencode', how: 'Download OpenCode.', stage: 'waiting' },
      ],
    });
    progress.stage('kiro', 'installing');
    progress.stage('kiro', 'checking');
    progress.stage('kiro', 'done');
    progress.stage('opencode', 'installing');
    progress.stage('opencode', 'failed', 'It did not run on this machine.');
    progress.end();
    expect(progress.view()).toEqual({
      running: false,
      items: [
        { harness: 'kiro', how: 'Download Kiro.', stage: 'done' },
        {
          harness: 'opencode',
          how: 'Download OpenCode.',
          stage: 'failed',
          sentence: 'It did not run on this machine.',
        },
      ],
    });
  });

  test('a request that ends early marks what it did not finish as failed, never as still running', () => {
    const progress = new InstallProgress();
    progress.begin([
      { harness: 'a', how: 'x.' },
      { harness: 'b', how: 'y.' },
    ]);
    progress.stage('a', 'done');
    progress.end();
    expect(progress.view().items.map(item => [item.harness, item.stage])).toEqual([
      ['a', 'done'],
      ['b', 'failed'],
    ]);
  });

  test('a retry of one tool starts it over and keeps the others as they ended', () => {
    const progress = new InstallProgress();
    progress.begin([{ harness: 'a', how: 'x.' }]);
    progress.stage('a', 'failed', 'No.');
    progress.end();
    progress.begin([{ harness: 'b', how: 'y.' }]);
    expect(progress.view().items.map(item => [item.harness, item.stage])).toEqual([
      ['a', 'failed'],
      ['b', 'waiting'],
    ]);
    progress.begin([{ harness: 'a', how: 'x.' }]);
    expect(progress.view().items.find(item => item.harness === 'a')).toEqual({
      harness: 'a',
      how: 'x.',
      stage: 'waiting',
    });
  });
});

describe('the bytes of a pinned download', () => {
  const started = () => {
    const progress = new InstallProgress();
    progress.begin([{ harness: 'kiro', how: 'Download Kiro.' }]);
    return progress;
  };
  const item = (progress: InstallProgress) => progress.view().items[0];

  test('are kept only while the tool is installing, never before or after', () => {
    const progress = started();
    progress.bytes('kiro', 10, 100, 0);
    expect(item(progress)).toEqual({ harness: 'kiro', how: 'Download Kiro.', stage: 'waiting' });
    progress.stage('kiro', 'installing');
    progress.bytes('kiro', 10, 100, 1_000);
    expect(item(progress)).toMatchObject({ stage: 'installing', bytes: { received: 10, total: 100 } });
    progress.stage('kiro', 'checking');
    expect(item(progress)).toEqual({ harness: 'kiro', how: 'Download Kiro.', stage: 'checking' });
    progress.bytes('kiro', 100, 100, 2_000);
    expect(item(progress)).toEqual({ harness: 'kiro', how: 'Download Kiro.', stage: 'checking' });
  });

  test('are stored at most twice a second', () => {
    const progress = started();
    progress.stage('kiro', 'installing');
    progress.bytes('kiro', 1, 100, 10_000);
    progress.bytes('kiro', 2, 100, 10_100);
    progress.bytes('kiro', 3, 100, 10_499);
    expect(item(progress)).toMatchObject({ bytes: { received: 1, total: 100 } });
    progress.bytes('kiro', 4, 100, 10_500);
    expect(item(progress)).toMatchObject({ bytes: { received: 4, total: 100 } });
  });

  test('the last chunk (received = total) is always kept, inside the half second too: the bar never stands short while it unpacks', () => {
    const progress = started();
    progress.stage('kiro', 'installing');
    progress.bytes('kiro', 90, 100, 10_000);
    progress.bytes('kiro', 100, 100, 10_050);
    expect(item(progress)).toMatchObject({ bytes: { received: 100, total: 100 } });
  });

  test('that cannot be true (no total, past the total, fractions) are dropped, never shown', () => {
    const progress = started();
    progress.stage('kiro', 'installing');
    for (const [received, total] of [
      [5, 0],
      [101, 100],
      [-1, 100],
      [1.5, 100],
      [5, Number.NaN],
    ] as const)
      progress.bytes('kiro', received, total, 50_000 + received);
    expect(item(progress)).toEqual({ harness: 'kiro', how: 'Download Kiro.', stage: 'installing' });
  });

  test('a tool that installs again starts without the numbers of its last try', () => {
    const progress = started();
    progress.stage('kiro', 'installing');
    progress.bytes('kiro', 50, 100, 1_000);
    progress.begin([{ harness: 'kiro', how: 'Download Kiro.' }]);
    progress.stage('kiro', 'installing');
    expect(item(progress)).toEqual({ harness: 'kiro', how: 'Download Kiro.', stage: 'installing' });
    // and a count of the new try is stored at once (the throttle is per try)
    progress.bytes('kiro', 1, 100, 1_001);
    expect(item(progress)).toMatchObject({ bytes: { received: 1, total: 100 } });
  });
});
