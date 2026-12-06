// Writes a CSV of made-up contacts for trying out imports and sends.
// Usage: pnpm exec tsx scripts/make-contacts-csv.ts 1000 > contacts.csv
const FIRST = ["Alex", "Mira", "Jonas", "Aoife", "Tomas", "Lena", "Omar", "Nika", "Sven", "Ida"];
const LAST = ["Berg", "Novak", "Kelly", "Ilic", "Moreau", "Sato", "Weber", "Rossi", "Lund", "Costa"];

export function makeContactsCsv(n: number): string {
  const rows = ["email,first_name,last_name,tags"];
  for (let i = 1; i <= n; i++) {
    rows.push(`buyer${i}@example.com,${FIRST[i % FIRST.length]},${LAST[(i * 7) % LAST.length]},${i % 5 === 0 ? "vip" : "newsletter"}`);
  }
  return rows.join("\n") + "\n";
}

if (process.argv[1]?.endsWith("make-contacts-csv.ts")) {
  const n = Number(process.argv[2]);
  if (!Number.isInteger(n) || n < 1 || n > 1_000_000) {
    console.error("Give a whole number of contacts between 1 and 1000000, for example: 1000");
    process.exit(1);
  }
  process.stdout.write(makeContactsCsv(n));
}
