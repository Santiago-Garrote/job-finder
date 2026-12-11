export * from "./page.ts";
export * from "./reader.ts";

/** Two ways of writing a number are the same phone: compared on their last 10 digits (area code + number). */
export function samePhone(a: string, b: string): boolean {
  const x = a.replace(/\D/g, "");
  const y = b.replace(/\D/g, "");
  return x.length >= 8 && y.length >= 8 && x.slice(-10) === y.slice(-10);
}
