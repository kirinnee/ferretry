/**
 * A sealed vault field holds a 16-character base64 `iv` (96-bit AES-GCM) and a `ciphertext`. The IV is shorter than the
 * 32-character unnamed-run rule and no credential word names it, so a component that carries one (text or settings)
 * must be cut by the NAME `iv` / `ciphertext`. An unrelated 16-character value under another name stays readable.
 * Every value here is fake.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { componentCatalog } from '../../../daemon/lib/service/catalog.ts';
import { parseAccountModel } from '../../../daemon/lib/account/schema.ts';
import { REAL_KITS } from '../../support/real-kits.ts';
import { resolvedEntries } from '../../../daemon/lib/service/resolved-view.ts';
import { modelWith, resolved } from '../../support/resolved-view-support.ts';
import { HIDDEN, shownFor } from './redact-support.ts';

const SEALED_IV = 'Eyo3RFFea3iFkp+s';
const SEALED_CIPHERTEXT = 'aZ9kL2mN8pQ4rS6tU0vW';
const UNRELATED = 'Qw3rTy7uIo9pAs1d';

const MODEL = parseAccountModel({
  version: 1,
  components: { settings: { 'cl-settings': { harness: 'claude', file: 'components/settings/cl-settings.json' } } },
});

const settingsShown = (body: Record<string, unknown>): unknown => {
  const catalog = componentCatalog(MODEL, {
    format: 'present',
    machineName: 'box',
    tools: { claude: undefined, codex: undefined },
    runningSessions: 0,
    userHome: '/home/person',
    acceptsAutoPermissionMode: true,
    kits: REAL_KITS,
    settingsBodies: { 'cl-settings': body },
  });
  return catalog.kinds.flatMap(group => group.components).find(entry => entry.reference === 'settings/cl-settings')
    ?.content;
};

describe('a sealed field is masked by the name of its iv and ciphertext', () => {
  it.each([
    ['iv', SEALED_IV],
    ['ciphertext', SEALED_CIPHERTEXT],
    ['sealed.iv', SEALED_IV],
    ['IV', SEALED_IV],
  ])('should hide the value of %s in component text', (name, value) => {
    // Act
    const actual = shownFor(`${name}: ${value}\n`);

    // Assert
    should(actual.text).not.containEql(value);
    should(actual).eql({ text: `${name}: ${HIDDEN}\n`, redacted: true });
  });

  it('should hide a sealed iv and ciphertext in settings entries', () => {
    // Act
    const actual = settingsShown({ iv: SEALED_IV, vault: { ciphertext: SEALED_CIPHERTEXT } });

    // Assert
    should(actual).eql({
      form: 'entries',
      entries: [
        { key: 'iv', hidden: true },
        { key: 'vault.ciphertext', hidden: true },
      ],
    });
  });

  it('should leave an unrelated 16-character value alone, in text and in settings', () => {
    // Act
    const text = shownFor(`label: ${UNRELATED}\nnote: ${SEALED_IV}\n`);
    const entries = settingsShown({ label: UNRELATED });

    // Assert
    should(text).eql({ text: `label: ${UNRELATED}\nnote: ${SEALED_IV}\n`, redacted: false });
    should(entries).eql({ form: 'entries', entries: [{ key: 'label', value: UNRELATED }] });
  });

  it('should leave a short non-base64 value under an iv name alone', () => {
    // Act
    const actual = shownFor('iv: 12\nciphertext: none yet\n');

    // Assert
    should(actual).eql({ text: 'iv: 12\nciphertext: none yet\n', redacted: false });
  });
});

describe('the same masking applies to a value nested in a list', () => {
  it('should hide a value nested in a list in settings entries', () => {
    // Act
    const actual = settingsShown({ vault: [{ iv: SEALED_IV, label: UNRELATED }] });

    // Assert
    should(actual).eql({ form: 'entries', entries: [{ key: 'vault', hidden: true }] });
  });

  it('should hide a value nested in a list in the resolved view, and keep a list that holds none', () => {
    // Arrange
    const model = modelWith(
      { settings: { base: { harness: 'claude', file: 'base.json' } } },
      { p: { layers: ['settings/base'] } },
    );

    // Act
    const actual = resolvedEntries(
      resolved({
        model,
        profile: 'p',
        harness: 'claude',
        settingsBodies: { base: { vault: [{ iv: SEALED_IV }], plain: [{ label: UNRELATED }] } },
      }),
    );

    // Assert
    const value = (key: string) => actual.find(entry => entry.field === 'settings' && entry.key === key);
    should(value('vault')).containDeep({ value: HIDDEN, hidden: true });
    should(value('plain')).containDeep({ value: JSON.stringify([{ label: UNRELATED }]) });
    should(JSON.stringify(actual)).not.containEql(SEALED_IV);
  });
});

describe('the resolved view hides a sealed field too', () => {
  it('should hide a settings iv and keep an unrelated 16-character value', () => {
    // Arrange
    const model = modelWith(
      { settings: { base: { harness: 'claude', file: 'base.json' } } },
      { p: { layers: ['settings/base'] } },
    );

    // Act
    const actual = resolvedEntries(
      resolved({
        model,
        profile: 'p',
        harness: 'claude',
        settingsBodies: { base: { iv: SEALED_IV, label: UNRELATED } },
      }),
    );

    // Assert
    const value = (key: string) => actual.find(entry => entry.field === 'settings' && entry.key === key);
    should(value('iv')).containDeep({ value: HIDDEN, hidden: true });
    should(value('label')).containDeep({ value: UNRELATED });
    should(JSON.stringify(actual)).not.containEql(SEALED_IV);
  });
});
