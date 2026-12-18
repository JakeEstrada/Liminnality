/**
 * Shop display financials — one switch for every shop TV in the organization.
 * The office screens do not use hideShopFinancials.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { useSocketSubscription } from '../hooks/useSocketSubscription';
import { getTenantRoom } from '../services/socket';
import api from '../utils/axios';
import { isShopDisplayPath, shopDisplayHidesFinancials } from '../utils/shopDisplay';

const STORAGE_KEY = 'shopDisplayShowFinancialsV1';

type ShopDisplaySettings = {
  showFinancials: boolean;
  saving: boolean;
  setShowFinancials: (next: boolean) => Promise<void>;
  /** True on the shop TV when dollar amounts are turned off. */
  hideShopFinancials: boolean;
};

const ShopDisplaySettingsContext = createContext<ShopDisplaySettings | null>(null);

function readCachedShowFinancials() {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === '0') return false;
    if (value === '1') return true;
  } catch {
    // Ignore browser storage failures.
  }
  return true;
}

function writeCachedShowFinancials(showFinancials: boolean) {
  try {
    localStorage.setItem(STORAGE_KEY, showFinancials ? '1' : '0');
  } catch {
    // Ignore browser storage failures.
  }
}

export function ShopDisplaySettingsProvider({ children }: { children: ReactNode }) {
  const { user, tenantIdForBranding } = useAuth();
  const location = useLocation();
  const userId = typeof user?._id === 'string' ? user._id : '';
  const [showFinancials, setShowFinancialsState] = useState(readCachedShowFinancials);
  const [saving, setSaving] = useState(false);
  const showFinancialsRef = useRef(showFinancials);
  showFinancialsRef.current = showFinancials;

  const apply = useCallback((next: boolean) => {
    showFinancialsRef.current = next;
    setShowFinancialsState(next);
    writeCachedShowFinancials(next);
  }, []);

  useEffect(() => {
    if (!userId) return undefined;
    let cancelled = false;
    const load = async () => {
      try {
        const { data } = await api.get('/tenants/shop-display-settings');
        if (!cancelled) apply(data?.showFinancials !== false);
      } catch {
        // Keep the last value the TV already had.
      }
    };
    void load();
    const timer = window.setInterval(() => {
      void load();
    }, 30000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [userId, apply]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY) return;
      if (event.newValue === '0' || event.newValue === '1') apply(event.newValue === '1');
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [apply]);

  const onRemote = useCallback((payload: unknown) => {
    const next = (payload as { showFinancials?: unknown } | null)?.showFinancials;
    if (typeof next === 'boolean') apply(next);
  }, [apply]);

  useSocketSubscription(
    userId ? getTenantRoom(tenantIdForBranding) : null,
    'shop.display.updated',
    onRemote,
  );

  const setShowFinancials = useCallback(async (next: boolean) => {
    const previous = showFinancialsRef.current;
    apply(next);
    setSaving(true);
    try {
      const { data } = await api.patch('/tenants/shop-display-settings', { showFinancials: next });
      apply(data?.showFinancials !== false);
    } catch (error) {
      apply(previous);
      throw error;
    } finally {
      setSaving(false);
    }
  }, [apply]);

  const value = useMemo<ShopDisplaySettings>(() => ({
    showFinancials,
    saving,
    setShowFinancials,
    hideShopFinancials: shopDisplayHidesFinancials(showFinancials, isShopDisplayPath(location.pathname)),
  }), [showFinancials, saving, setShowFinancials, location.pathname]);

  return (
    <ShopDisplaySettingsContext.Provider value={value}>
      {children}
    </ShopDisplaySettingsContext.Provider>
  );
}

export function useShopDisplaySettings() {
  const context = useContext(ShopDisplaySettingsContext);
  if (!context) {
    throw new Error('useShopDisplaySettings must be used within ShopDisplaySettingsProvider');
  }
  return context;
}
