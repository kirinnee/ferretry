// Ported from microsoft/FreeHand@ca0f28cb7691ce4b66a9777f1a4c14bb0c9e1d72:src/freehand/runtime/agent.py (load_prompt) and providers.py (image_part) — MIT, Copyright (c) Microsoft Corporation. Changes: TypeScript; one image name for every wire (the transcript holds the contract's messages).
/**
 * What an image is called in `transcript.json`: it fills `{image_part}` in the prompt. One name for every wire, because the
 * transcript holds Ferretry's own messages (the contract's image part) and the provider adapter turns them into the wire's.
 */
export const IMAGE_PART =
  'an image part, {"type": "image", "mediaType": "image/png", "data": "<base64, no prefix>"}, in the content list of a user message';

/** The system prompt for a session: the verbatim text with the two placeholders filled (by function, so `$&` in a path stays literal). */
export function fillPrompt(raw: string, transcriptPath: string): string {
  return raw.replaceAll('{transcript_path}', () => transcriptPath).replaceAll('{image_part}', () => IMAGE_PART);
}
