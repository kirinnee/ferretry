import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom } from '@ferretry/app/testing';
import { useState } from 'react';
import { emptyNewFerretDraft, type NewFerretDraft } from '../../../../app/features/new-ferret/new-ferret-draft.ts';
import { openForm, useKeptForm } from '../../../../app/features/new-ferret/use-kept-form.ts';
import { scripted } from '../support/client.ts';
import { render, run } from '../support/react.ts';

const HERE = 'daemon/draws';

beforeEach(() => {
  ensureDom();
  localStorage.clear();
});
afterEach(() => localStorage.clear());

describe('the kept form while somebody types', () => {
  it('draws its page once per key, never a second time to say the same thing again', () => {
    let draws = 0;
    let setWords: (words: string) => void = () => undefined;
    const client = scripted({}) as never;
    function Probe(): null {
      draws += 1;
      const [opened] = useState(() => openForm(HERE, {}));
      const [draft, setDraft] = useState<NewFerretDraft>({
        ...emptyNewFerretDraft,
        folder: '/work/garden',
        runtime: 'claude-default',
      });
      setWords = words => setDraft(current => ({ ...current, prompt: words }));
      useKeptForm({ daemon: HERE, client, opened, draft, picked: null, onStartedBefore: () => undefined });
      return null;
    }
    const mounted = render(<Probe />);
    const before = draws;
    let text = '';
    for (let key = 0; key < 60; key += 1) {
      text += 'x';
      const typed = text;
      run(() => setWords(typed));
    }
    mounted.unmount();
    // One drawing for the key itself; a few more are allowed for the form's own first write, but never one extra per key.
    expect(draws - before).toBeLessThanOrEqual(60 + 5);
  });
});
