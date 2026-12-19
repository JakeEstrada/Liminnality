const express = require('express');
const router = express.Router();
const { requireAuth } = require('../middleware/auth');
const {
  listOverview,
  createProject,
  updateProject,
  deleteProject,
  getChat,
  updateChat,
  deleteChat,
  startChat,
  sendMessage,
  sendCustomerText,
} = require('../controllers/scheduleChatController');

router.use(requireAuth);
router.get('/', listOverview);
router.post('/projects', createProject);
router.patch('/projects/:id', updateProject);
router.delete('/projects/:id', deleteProject);
router.post('/chats', startChat);
router.get('/chats/:id', getChat);
router.patch('/chats/:id', updateChat);
router.delete('/chats/:id', deleteChat);
router.post('/chats/:id/messages', sendMessage);
router.post('/send-customer-text', sendCustomerText);

module.exports = router;
