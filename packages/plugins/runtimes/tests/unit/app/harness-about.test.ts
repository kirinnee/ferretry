import { describe, expect, it } from 'bun:test';
import { harnessAbout } from '../../../app/lib/harness-about.ts';

describe('what is said of a harness', () => {
  it('says what differs between Ferretry’s own two, and nothing of a harness it does not know', () => {
    expect(['ferretry-strict', 'ferretry-free', 'fourth'].map(harnessAbout)).toEqual([
      'Has its own tools for files and search, and keeps long work on track. Good for every model.',
      'Works through the shell only and plans long work itself. Sends less text to the model.',
      undefined,
    ]);
  });
});
