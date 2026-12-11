/** Keep a leading minus and a single decimal point. Everything else is dropped. */
export function sanitizeReceiptAmount(raw: string): string {
  const text = String(raw ?? '');
  const negative = text.trimStart().startsWith('-');
  const unsigned = text.replace(/-/g, '').replace(/[^\d.]/g, '');
  const dot = unsigned.indexOf('.');
  const body =
    dot === -1
      ? unsigned
      : `${unsigned.slice(0, dot)}.${unsigned.slice(dot + 1).replace(/\./g, '')}`;
  if (!body) return negative ? '-' : '';
  return `${negative ? '-' : ''}${body}`;
}

export function parseReceiptAmount(raw: string): number {
  const n = parseFloat(String(raw ?? ''));
  return Number.isFinite(n) ? n : 0;
}

/** $12.50, or -$12.50 when the amount comes off the check. */
export function formatReceiptMoney(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  const formatted = Math.abs(n).toFixed(2);
  return n < 0 ? `-$${formatted}` : `$${formatted}`;
}
