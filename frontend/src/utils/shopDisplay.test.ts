import { shopDisplayHidesFinancials } from './shopDisplay';

describe('shop display financials', () => {
  it('hides dollar amounts on the shop TV only when the setting is off', () => {
    expect(shopDisplayHidesFinancials(false, true)).toBe(true);
    expect(shopDisplayHidesFinancials(true, true)).toBe(false);
    expect(shopDisplayHidesFinancials(false, false)).toBe(false);
  });
});
