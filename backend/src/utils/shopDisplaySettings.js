/** Missing or any value other than false means the shop TV still shows dollar amounts. */
function showShopFinancialsFromTenant(tenant) {
  return tenant?.showShopFinancials !== false;
}

module.exports = {
  showShopFinancialsFromTenant,
};
