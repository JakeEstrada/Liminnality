const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const uploadTenantLogo = require('../middleware/uploadTenantLogo');
const {
  uploadTenantLogo: uploadTenantLogoHandler,
  uploadTenantLogoLight,
  uploadTenantLogoDark,
  getTenantBrandingLogo,
  getTenantPipelineSettings,
  updateTenantPipelineSettings,
  getTenantEstimateDocumentSettings,
  updateTenantEstimateDocumentSettings,
  uploadEstimateDocumentLogo,
  getTenantEstimateDocumentLogo,
  getTenantPaymentNotificationSettings,
  updateTenantPaymentNotificationSettings,
  getTenantPipelineSmsTemplates,
  updateTenantPipelineSmsTemplates,
  getTenantCannedSmsTemplates,
  updateTenantCannedSmsTemplates,
  getShopDisplaySettings,
  updateShopDisplaySettings,
} = require('../controllers/tenantController');

// Public branding image (no auth — used on login page with tenant id)
router.get('/branding/:tenantId/logo', getTenantBrandingLogo);
router.get('/branding/:tenantId/estimate-logo', getTenantEstimateDocumentLogo);

router.post('/logo', requireAuth, uploadTenantLogo.single('logo'), uploadTenantLogoHandler);
router.post('/logo/light', requireAuth, uploadTenantLogo.single('logo'), uploadTenantLogoLight);
router.post('/logo/dark', requireAuth, uploadTenantLogo.single('logo'), uploadTenantLogoDark);

router.get('/pipeline-settings', requireAuth, getTenantPipelineSettings);
router.patch('/pipeline-settings', requireAuth, updateTenantPipelineSettings);

router.get('/estimate-document-settings', requireAuth, getTenantEstimateDocumentSettings);
router.patch('/estimate-document-settings', requireAuth, updateTenantEstimateDocumentSettings);
router.get('/payment-notification-settings', requireAuth, getTenantPaymentNotificationSettings);
router.patch('/payment-notification-settings', requireAuth, updateTenantPaymentNotificationSettings);
router.get('/pipeline-sms-templates', requireAuth, getTenantPipelineSmsTemplates);
router.put('/pipeline-sms-templates', requireAuth, updateTenantPipelineSmsTemplates);
router.get('/shop-display-settings', requireAuth, getShopDisplaySettings);
router.patch('/shop-display-settings', requireAuth, updateShopDisplaySettings);
router.get('/canned-sms-templates', requireAuth, getTenantCannedSmsTemplates);
router.put('/canned-sms-templates', requireAuth, updateTenantCannedSmsTemplates);
router.post(
  '/estimate-document-logo',
  requireAuth,
  uploadTenantLogo.single('logo'),
  uploadEstimateDocumentLogo
);

module.exports = router;
