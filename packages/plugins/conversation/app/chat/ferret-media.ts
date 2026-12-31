import type { ReferenceMedia, ReferenceMediaFile } from '@ferretry/app';
import type { FyRenderWorkspaceRead, FyRenderWorkspaceReader } from '../render/fy-render.ts';

type Refusal = Extract<FyRenderWorkspaceRead, { readonly ok: false }>;

/** Why a file is not shown, in one short sentence: the reader stands before an empty place, and the ferret that wrote the file has to find out too. */
function refusedWords({ folder, path }: ReferenceMediaFile, { reason, rule }: Refusal): string {
  const where = folder === 'media' ? "this ferret's media folder" : "this ferret's folder";
  switch (reason) {
    case 'missing':
      return `${path} was not found in ${where}`;
    case 'denied':
      return `this device may not read ${where}`;
    case 'not-served':
      return `${path} is not served${rule === undefined ? '' : `: ${rule}`}`;
    case 'too-large':
      return `${path} is too large to show`;
    case 'unavailable':
      return `${where} could not be read just now`;
  }
}

/** What the chat lends for the files of its ferret (`ReferenceSurface.media`): its one reader, with a refusal as words. */
export const ferretMedia = (read: FyRenderWorkspaceReader): ReferenceMedia => ({
  read: async (file, signal) => {
    const answer = await read(file.path, signal, file.folder);
    return answer.ok ? { bytes: answer.bytes } : { refused: refusedWords(file, answer) };
  },
});
