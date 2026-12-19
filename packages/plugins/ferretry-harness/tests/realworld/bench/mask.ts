// Hides credential VALUES from any text the benchmark prints or records (a child's stderr, a judge's output tail).
// Only values of 8+ characters are masked: a shorter one would also eat ordinary words.
const MIN_SECRET_LENGTH = 8;

export function maskValues(text: string, values: readonly string[]): string {
  return values
    .filter(value => value.length >= MIN_SECRET_LENGTH)
    .reduce((out, value) => out.split(value).join('[redacted]'), text);
}
