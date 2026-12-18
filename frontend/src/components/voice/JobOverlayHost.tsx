import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import JobDetailModal from '../jobs/JobDetailModal';
import { useAuth } from '../../context/AuthContext';
import { useFinancialPinLockContext } from '../../context/FinancialPinLockContext';
import { useShopDisplaySettings } from '../../context/ShopDisplaySettingsContext';
import { useShopViewSensitive } from '../../hooks/useShopViewSensitive';
import api from '../../utils/axios';
import { isShopDisplayPath } from '../../utils/shopDisplay';
import { subscribeJobOverlay, type JobOverlayCommand } from '../../voice/jobOverlayBus';

export default function JobOverlayHost() {
  const [overlay, setOverlay] = useState<JobOverlayCommand | null>(null);
  const location = useLocation();
  const { user } = useAuth();
  const { hideSensitive: shopHideSensitive } = useShopViewSensitive(user?.role);
  const financialPin = useFinancialPinLockContext();
  const { hideShopFinancials } = useShopDisplaySettings();
  const hideShopDollars = isShopDisplayPath(location.pathname) && hideShopFinancials;
  const hideSensitive = shopHideSensitive || financialPin.hideFinancials || hideShopDollars;

  useEffect(() => subscribeJobOverlay(setOverlay), []);

  if (!overlay?.jobId) return null;

  return (
    <JobDetailModal
      key={overlay.jobId}
      jobId={overlay.jobId}
      open
      initialTab={overlay.tab || 'files'}
      onClose={() => setOverlay(null)}
      onJobUpdate={async (id, updates) => {
        await api.patch(`/jobs/${id}`, updates);
      }}
      onJobDelete={() => setOverlay(null)}
      onJobArchive={() => setOverlay(null)}
      hideSensitive={hideSensitive}
      onRequestSensitiveUnlock={hideShopDollars ? undefined : financialPin.openUnlockDialog}
    />
  );
}
