/**
 * A sentence the daemon wrote about an upload, meant to be read as it is ("This file needs 12 GB. Only 9 GB are free, and
 * Ferretry keeps 5 GB free."). It carries no path and no id: the daemon writes these in plain words for the person, so the
 * chip shows them whole instead of the generic copy `attachmentErrorMessage` picks for opaque faults.
 */
export class UploadSentence extends Error {
  override readonly name = 'UploadSentence';
}
