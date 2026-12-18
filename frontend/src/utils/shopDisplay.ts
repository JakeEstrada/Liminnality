export const SHOP_DISPLAY_VIEW_PATHS = [
  '/dashboard-view',
  '/pipeline-view',
  '/calendar-view',
  '/customers-view',
] as const;

export function isShopDisplayPath(pathname: string): boolean {
  const path = String(pathname || '');
  return SHOP_DISPLAY_VIEW_PATHS.some(
    (root) => path === root || path.startsWith(`${root}/`),
  );
}

/** The shop TV hides prices only when that screen is the shop display and the setting is off. */
export function shopDisplayHidesFinancials(showFinancials: boolean, onShopDisplay: boolean): boolean {
  return onShopDisplay && showFinancials === false;
}

export function shopDisplayCustomerPath(customerId: string): string {
  return `/customers-view?customerId=${encodeURIComponent(String(customerId))}`;
}

export function shopDisplayCalendarPath(): string {
  return '/calendar-view';
}
