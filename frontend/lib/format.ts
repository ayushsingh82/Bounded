export const LOVELACE = 1_000_000n;

/** "2500000" -> "2.5" (ADA, trimmed). */
export function ada(lovelace: string | bigint | undefined): string {
  if (lovelace === undefined) return "–";
  const v = BigInt(lovelace);
  const whole = v / LOVELACE;
  const frac = (v % LOVELACE).toString().padStart(6, "0").replace(/0+$/, "");
  return frac ? `${whole.toLocaleString("en-US")}.${frac}` : whole.toLocaleString("en-US");
}

/** "2.5" -> 2500000n, or undefined when it isn't a plain decimal. */
export function toLovelace(text: string): bigint | undefined {
  const m = /^(\d{1,9})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!m) return undefined;
  return BigInt(m[1]!) * LOVELACE + BigInt((m[2] ?? "").padEnd(6, "0") || "0");
}

export const short = (s: string, head = 12, tail = 6) =>
  s.length > head + tail + 1 ? `${s.slice(0, head)}…${s.slice(-tail)}` : s;
