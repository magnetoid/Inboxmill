// Money formatting with no database import, so browser code can use it too.

export const money = (cents: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en-IE", { style: "currency", currency }).format(cents / 100);
  } catch {
    return `${(cents / 100).toFixed(2)} ${currency}`;
  }
};

/** Short form for chart scales: €1.2k, €30k. Whole units, no cents. */
export const moneyShort = (cents: number, currency: string) => {
  try {
    return new Intl.NumberFormat("en-IE", { style: "currency", currency, notation: "compact", maximumFractionDigits: 1 }).format(cents / 100);
  } catch {
    return `${Math.round(cents / 100)} ${currency}`;
  }
};
