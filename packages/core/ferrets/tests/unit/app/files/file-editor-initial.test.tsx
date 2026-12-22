import { describe, expect, it } from 'bun:test';
import { EditorView } from '@codemirror/view';
import FileEditor from '../../../../app/features/files/file-editor.tsx';
import { interact, mount, must } from '../support/dom.ts';

describe('the editor reads its first text when it is created, not when it is rendered', () => {
  it('a change that reached the draft between the two is what the editor starts from', async () => {
    let draft = 'before the change\n';
    const Parent = () => {
      // The element is made here with the draft as it is now; the change lands before the editor's own effect runs.
      const element = (
        <FileEditor
          path="a.ts"
          initial={() => draft}
          autoFocus={false}
          onChange={() => undefined}
          onSave={() => undefined}
        />
      );
      draft = 'after the change\n';
      return element;
    };
    const mounted = await mount(<Parent />);
    try {
      await interact(() => new Promise(resolve => setTimeout(resolve, 50)));
      const view = must(
        EditorView.findFromDOM(must(mounted.container.querySelector<HTMLElement>('.cm-editor'), 'the editor')),
        'its view',
      );
      expect(view.state.doc.toString()).toBe('after the change\n');
    } finally {
      await mounted.unmount();
    }
  });
});
