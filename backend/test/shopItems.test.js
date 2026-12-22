const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseShopActions,
  deriveShopItems,
  boardShopItems,
} = require('../src/utils/shopItems');

test('opening notes mark balusters and epoxy as need', () => {
  assert.deepEqual(parseShopActions('Order Balusters - Need to order balusters for Lucy Vees'), [
    { key: 'balusters', label: 'Balusters', status: 'need' },
  ]);
  assert.deepEqual(parseShopActions('This is a waterfall type job. we need the epoxy'), [
    { key: 'epoxy', label: 'Epoxy', status: 'need' },
  ]);
});

test('completion notes mark balusters ordered', () => {
  assert.deepEqual(parseShopActions('Baluster order complete Lucy vees'), [
    { key: 'balusters', label: 'Balusters', status: 'ordered' },
  ]);
  assert.deepEqual(parseShopActions('Ordered the balusters'), [
    { key: 'balusters', label: 'Balusters', status: 'ordered' },
  ]);
});

test('note history opens then closes an item', () => {
  const items = deriveShopItems([
    { content: 'Order Balusters - Need to order balusters for Lucy Vees', createdAt: '2026-12-01' },
    { content: 'stage updated', isStageChange: true, createdAt: '2026-12-02' },
    { content: 'Baluster order complete Lucy vees', createdAt: '2026-12-10' },
  ]);
  assert.deepEqual(items.map((item) => ({ key: item.key, status: item.status })), [
    { key: 'balusters', status: 'ordered' },
  ]);
});

test('board rows list open needs first', () => {
  const rows = boardShopItems([
    { key: 'epoxy', label: 'Epoxy', status: 'need' },
    { key: 'balusters', label: 'Balusters', status: 'ordered' },
  ]);
  assert.equal(rows[0].status, 'need');
  assert.equal(rows[0].item, 'Epoxy');
});
