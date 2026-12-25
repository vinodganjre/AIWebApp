export function parsePriceToCents(priceText: string): number {
  const match = priceText.match(/\$?([\d,]+\.\d{2})/);
  if (!match) {
    throw new Error(`Unable to parse price from "${priceText}"`);
  }

  return Math.round(Number(match[1].replace(/,/g, '')) * 100);
}

export function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
