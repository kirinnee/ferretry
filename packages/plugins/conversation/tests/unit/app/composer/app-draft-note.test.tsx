import { describe, it } from 'bun:test';
import should from 'should';
import { useState } from 'react';
import { useAppDraftNote } from '../../../../app/composer/app-draft-note.tsx';
import { interact, mount } from '@ferretry/app/testing';

/** A box that holds a draft, the hook beside it, and the one `replaceDraft` a composer would register. */
type Deliver = (next: string, options?: { focus?: boolean; note?: string }) => void;
const Scene = ({
  onReady,
  normal,
}: {
  onReady: (deliver: Deliver, edit: (text: string) => void) => void;
  normal: (next: string) => void;
}) => {
  const [draft, setDraft] = useState('');
  const note = useAppDraftNote(draft, setDraft);
  onReady(note.around(normal), setDraft);
  return <div data-draft={draft}>{note.element}</div>;
};

const setup = async () => {
  const calls: string[] = [];
  let deliver: Deliver = () => undefined;
  let edit: (text: string) => void = () => undefined;
  const view = await mount(
    <Scene
      normal={next => calls.push(next)}
      onReady={(d, e) => {
        deliver = d;
        edit = e;
      }}
    />,
  );
  const note = () => view.container.querySelector('[data-composer-app-note]')?.textContent ?? null;
  return {
    calls,
    deliver: (...args: Parameters<Deliver>) => interact(() => deliver(...args)),
    edit: (text: string) => interact(() => edit(text)),
    note,
  };
};

describe('the note on words an app put in the box', () => {
  it('should set the draft and show the note for a no-focus delivery, without calling the composer’s own delivery', async () => {
    const box = await setup();

    await box.deliver('From chart: hi', { focus: false, note: 'Text from chart added.' });

    should(box.note()).equal('Text from chart added.');
    should(box.calls).eql([]);
  });

  it('should drop the note as soon as the person edits the words', async () => {
    const box = await setup();
    await box.deliver('From chart: hi', { focus: false, note: 'Text from chart added.' });

    await box.edit('From chart: hi!');

    should(box.note()).equal(null);
  });

  it('should show no note for a no-focus delivery that names none', async () => {
    const box = await setup();

    await box.deliver('From chart: hi', { focus: false });

    should(box.note()).equal(null);
  });

  it('should clear the note and hand any other delivery to the composer’s own', async () => {
    const box = await setup();
    await box.deliver('From chart: hi', { focus: false, note: 'Text from chart added.' });

    await box.deliver('a quote');

    should(box.note()).equal(null);
    should(box.calls).eql(['a quote']);
  });
});
