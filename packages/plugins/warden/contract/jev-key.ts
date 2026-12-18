/**
 * The ONE spelling a Jev key reference takes in `warden.yaml`: a reference to the secret the manifest declares, never a
 * value (a raw key is refused by the kernel's writer, and adding the reference is the owner's alone, so an agent's write
 * that adds it is held). `jev.key` and `decisionApi.key` both take it: it is one key, one secret, one network grant.
 */
export const WARDEN_JEV_KEY_REFERENCE = '${secret:JEV_API_KEY}';
