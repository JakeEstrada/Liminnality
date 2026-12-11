import { describe, expect, it } from 'vitest';
import { formatReceiptMoney, parseReceiptAmount, sanitizeReceiptAmount } from './receiptAmount';

describe('receipt amounts', () => {
  it('keeps a leading minus so a receipt can come off the check', () => {
    expect(sanitizeReceiptAmount('-12.50')).toBe('-12.50');
    expect(sanitizeReceiptAmount('-')).toBe('-');
    expect(sanitizeReceiptAmount('-$12.5')).toBe('-12.5');
    expect(sanitizeReceiptAmount('12.50')).toBe('12.50');
    expect(sanitizeReceiptAmount('12.5.0')).toBe('12.50');
    expect(sanitizeReceiptAmount('abc')).toBe('');
  });

  it('parses a negative amount and leaves a bare minus at zero', () => {
    expect(parseReceiptAmount('-12.50')).toBe(-12.5);
    expect(parseReceiptAmount('-')).toBe(0);
    expect(parseReceiptAmount('')).toBe(0);
  });

  it('formats a negative receipt as -$12.50', () => {
    expect(formatReceiptMoney(-12.5)).toBe('-$12.50');
    expect(formatReceiptMoney(12.5)).toBe('$12.50');
  });
});
