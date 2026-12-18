const test = require('node:test');
const assert = require('node:assert/strict');
const { showShopFinancialsFromTenant } = require('../src/utils/shopDisplaySettings');

test('shop display shows financials until the setting is explicitly off', () => {
  assert.equal(showShopFinancialsFromTenant(null), true);
  assert.equal(showShopFinancialsFromTenant({}), true);
  assert.equal(showShopFinancialsFromTenant({ showShopFinancials: true }), true);
  assert.equal(showShopFinancialsFromTenant({ showShopFinancials: false }), false);
});
