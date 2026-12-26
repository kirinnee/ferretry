/**
 * The credential NAME test, owned once and kept a leaf (it imports nothing), so the key-beside-its-word rule and the word
 * cutter can both ask it without importing each other.
 */

/**
 * The longest credential word {@link CREDENTIAL_KEY} ends in (`credentials`), with room to spare: the pattern is
 * anchored at the END of the key, so only this much of the key is ever shown to it.
 */
const CREDENTIAL_KEY_TAIL = 16;

/**
 * A key whose value is a credential by its name. Linear: anchored at the end, every alternative a fixed word, and only
 * the key's last {@link CREDENTIAL_KEY_TAIL} characters are ever tested.
 */
const CREDENTIAL_KEY = /(?:(?:key|token|secret|password|passwd)s?|credentials?)$/iu;

/** Whether a key ends in a credential word (`key`, `tokens`, `apitoken`, `credentials`): the write rule's tail test. */
export const endsInCredentialWord = (key: string): boolean => CREDENTIAL_KEY.test(key.slice(-CREDENTIAL_KEY_TAIL));

/**
 * Whether a flag or a key is named for a credential by the END of its name, dashes stripped (`--ssh-key`, `--apitoken`,
 * `SIGNING_KEY`). THE one name tail test: the write rule (W, `findFlagSecrets`) and the read mask both ask it, so a name
 * W refuses is a name the mask cuts. It is wider than `secretNamed`'s word test on purpose; the mask over-hides.
 */
export const namesCredential = (name: string): boolean => endsInCredentialWord(name.replaceAll('-', ''));
