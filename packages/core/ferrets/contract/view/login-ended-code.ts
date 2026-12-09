/**
 * The error code a harness's transcript tail carries on a turn that failed because its sign-in ended (Codex writes it
 * after the turn boundary; its classifier is the codex plugin's). Spelled once, beside the `login-ended` dialog kind:
 * Ferrets reads it as a HINT only (`transcriptLoginEnded`), never a status.
 *
 * Its own file with no imports, because the session worker reads it and a worker must not carry zod
 * (`session-dialog.ts` imports zod; the worker-diet integration test refuses a worker that reaches it).
 */
export const LOGIN_ENDED_CODE = 'login-ended';
