const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { requireVehicleToken } = require('../middleware/vehicleAuth');
const { postTelemetry, getTelemetry } = require('../controllers/vehicleController');

const router = express.Router();

router.post('/', requireVehicleToken, postTelemetry);
router.get('/', requireAuth, getTelemetry);

module.exports = router;
