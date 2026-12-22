/**
 * What a real `git diff --no-index a b` printed for each pair of files the redacted-diff unit test builds, recorded once.
 * The unit test reads it instead of starting git; `tests/integration/daemon/session/redacted-diff-git-shape.test.ts` runs
 * the real git over every pair and fails when this record no longer matches what git prints.
 */
export interface RecordedGitDiff {
  readonly before: string;
  readonly after: string;
  readonly raw: string;
}

export const RECORDED_GIT_DIFFS: readonly RecordedGitDiff[] = [
  {
    before: 'a=1\nKEY=fixture-heading-a-0010\nfixture-heading-b-0011\nfixture-heading-c-0012\nb=2\n',
    after: 'a=1\nKEY=fixture-heading-a-0010\nfixture-heading-b-0011\nfixture-heading-c-0012\nb=2\nc=3\n',
    raw: 'diff --git a/a b/b\nindex b11b18d..29036ec 100644\n--- a/a\n+++ b/b\n@@ -3,3 +3,4 @@ KEY=fixture-heading-a-0010\n fixture-heading-b-0011\n fixture-heading-c-0012\n b=2\n+c=3\n',
  },
  {
    before: 'a=1\r\nKEY=fixture-heading-a-0010\r\nfixture-heading-b-0011\r\nfixture-heading-c-0012\r\nb=2\r\n',
    after: 'a=1\r\nKEY=fixture-heading-a-0010\r\nfixture-heading-b-0011\r\nfixture-heading-c-0012\r\nb=2\r\nc=3\r\n',
    raw: 'diff --git a/a b/b\nindex fe43b49..5fe7873 100644\n--- a/a\n+++ b/b\n@@ -3,3 +3,4 @@ KEY=fixture-heading-a-0010\n fixture-heading-b-0011\r\n fixture-heading-c-0012\r\n b=2\r\n+c=3\r\n',
  },
  {
    before: 'a=1\nx2\nx3\nfixture-join-a-0030\nfixture-join-b-0031\nfixture-join-c-0032\nx7\nx8\nb=2\nx10\nx11\n',
    after: 'a=9\nx2\nx3\nfixture-join-a-0030\nfixture-join-b-0031\nfixture-join-c-0032\nx7\nx8\nb=9\nx10\nx11\n',
    raw: 'diff --git a/a b/b\nindex 45e3f2c..be67516 100644\n--- a/a\n+++ b/b\n@@ -1,4 +1,4 @@\n-a=1\n+a=9\n x2\n x3\n fixture-join-a-0030\n@@ -6,6 +6,6 @@ fixture-join-b-0031\n fixture-join-c-0032\n x7\n x8\n-b=2\n+b=9\n x10\n x11\n',
  },
  {
    before:
      'a=1\r\nx2\r\nx3\r\nfixture-join-a-0030\r\nfixture-join-b-0031\r\nfixture-join-c-0032\r\nx7\r\nx8\r\nb=2\r\nx10\r\nx11\r\n',
    after:
      'a=9\r\nx2\r\nx3\r\nfixture-join-a-0030\r\nfixture-join-b-0031\r\nfixture-join-c-0032\r\nx7\r\nx8\r\nb=9\r\nx10\r\nx11\r\n',
    raw: 'diff --git a/a b/b\nindex 14c5ddd..47f0be2 100644\n--- a/a\n+++ b/b\n@@ -1,4 +1,4 @@\n-a=1\r\n+a=9\r\n x2\r\n x3\r\n fixture-join-a-0030\r\n@@ -6,6 +6,6 @@ fixture-join-b-0031\n fixture-join-c-0032\r\n x7\r\n x8\r\n-b=2\r\n+b=9\r\n x10\r\n x11\r\n',
  },
  {
    before: 'a=1\nx2\nx3\nfixture-join-a-0030\nfixture-join-b-0031\n9hidden\nx7\nx8\nx9\nb=2\nx11\nx12\n',
    after: 'a=9\nx2\nx3\nfixture-join-a-0030\nfixture-join-b-0031\n9hidden\nx7\nx8\nx9\nb=9\nx11\nx12\n',
    raw: 'diff --git a/a b/b\nindex 92a394c..da1beb3 100644\n--- a/a\n+++ b/b\n@@ -1,4 +1,4 @@\n-a=1\n+a=9\n x2\n x3\n fixture-join-a-0030\n@@ -7,6 +7,6 @@ fixture-join-b-0031\n x7\n x8\n x9\n-b=2\n+b=9\n x11\n x12\n',
  },
  {
    before: 'a=1\nx2\nx3\nfixture-join-a-0030\n9fixture-join-b-0031\nfixture-join-c-0032\nx7\nx8\nb=2\nx10\nx11\n',
    after: 'a=9\nx2\nx3\nfixture-join-a-0030\n9fixture-join-b-0031\nfixture-join-c-0032\nx7\nx8\nb=9\nx10\nx11\n',
    raw: 'diff --git a/a b/b\nindex d33d08a..3f9273b 100644\n--- a/a\n+++ b/b\n@@ -1,4 +1,4 @@\n-a=1\n+a=9\n x2\n x3\n fixture-join-a-0030\n@@ -6,6 +6,6 @@ fixture-join-a-0030\n fixture-join-c-0032\n x7\n x8\n-b=2\n+b=9\n x10\n x11\n',
  },
];

/** The recorded diff of this pair; a pair nobody recorded is a test written without a record, so it throws. */
export const recordedGitDiff = (before: string, after: string): string => {
  const found = RECORDED_GIT_DIFFS.find(each => each.before === before && each.after === after);
  if (found === undefined)
    throw new Error('no recorded git diff for this pair: record it in redacted-diff-git-output.ts');
  return found.raw;
};
