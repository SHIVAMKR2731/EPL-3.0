const express = require('express');
const router = express.Router();
const settingsController = require('../controllers/settingsController');
const { authenticateAdmin } = require('../middleware/auth');

router.get('/', settingsController.getSettings);
router.post('/admin/update', authenticateAdmin, settingsController.updateSettings);
router.get('/admin/db-status', authenticateAdmin, settingsController.getDbStatus);
router.get('/admin/export-backup', authenticateAdmin, settingsController.exportBackup);
router.post('/admin/import-backup', authenticateAdmin, settingsController.importBackup);

module.exports = router;
