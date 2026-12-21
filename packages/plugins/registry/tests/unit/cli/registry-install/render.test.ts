import { describe, it } from 'bun:test';
import should from 'should';
import { renderInstalls, renderPreview } from '../../../../cli/lib/registry-install/render.ts';
import { installOf, previewOf } from './support.ts';

describe('registry install rendering', () => {
  it('reads an older signed preview without optional publisher details', () => {
    const text = renderPreview({ ...previewOf(), publisher: undefined });
    should(text).containEql('pdf-tools');
    should(text).not.containEql('Published by');
  });
  it('prints the full public GitHub pin in both the review and the installed list without naming a publisher', () => {
    const commit = 'a'.repeat(40);
    const origin = {
      source: 'public' as const,
      url: `https://github.com/example/project/tree/${commit}/example`,
      namespace: 'example/project',
      revision: commit,
      signedByPerson: false as const,
      sourceKey: 'github:example/project/example',
      kind: 'skill' as const,
      name: 'example',
      digest: `sha256:${'b'.repeat(64)}`,
    };
    const line = `From github.com/example/project at ${commit}. Nobody signed this.`;
    should(renderPreview({ ...previewOf(), provenance: origin, publisher: undefined })).containEql(line);
    should(renderPreview({ ...previewOf(), provenance: origin, publisher: undefined })).not.containEql('Published by');
    should(renderInstalls([{ ...installOf(), provenance: origin }])).containEql(line);
  });
  it('should say a first install pins the publisher, and show every part of an item', () => {
    const text = renderPreview(
      previewOf({
        publisher: { ...previewOf().publisher, firstSeen: true },
        secrets: [{ placeholder: 'TOKEN', held: false }],
      }),
    );
    should(text).containEql('first time you install from them');
    should(text).containEql('Secrets it asks for:\n  TOKEN');
    should(text).not.containEql('Warnings:');
    should(text).not.containEql('Replaces');
  });

  it('should list no installs plainly', () => {
    should(renderInstalls([])).equal('No registry items are installed.');
    should(renderInstalls([installOf()])).not.containEql('secrets:');
  });

  it('should say a withdrawn install keeps working, and how to remove it', () => {
    should(renderInstalls([{ ...installOf(), withdrawn: true }])).containEql(
      'withdrawn by the publisher: it keeps working but gets no updates. Remove it with `fy registry uninstall`.',
    );
    should(renderInstalls([installOf()])).not.containEql('withdrawn');
  });
});
