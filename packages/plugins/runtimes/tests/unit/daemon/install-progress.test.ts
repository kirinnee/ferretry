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
