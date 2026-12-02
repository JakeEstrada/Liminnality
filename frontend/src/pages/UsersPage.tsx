/**
 * UsersPage — Super-admin user management (roles, access, activity).
 * Route: /users (super admin only)
 * APIs: GET/POST/PATCH /users
 * Docs: ../../../docs/PAGES.md#userspagetsx
 */
import { useState, useEffect } from 'react';
import InfoTip from '../components/common/InfoTip';
import {
  Box,
  Typography,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Paper,
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  TextField,
  FormControl,
  InputLabel,
  Select,
  MenuItem,
  Chip,
  IconButton,
  Switch,
  FormControlLabel,
  useTheme,
  Tooltip,
  Tabs,
  Tab,
} from '@mui/material';
import {
  Add as AddIcon,
  Edit as EditIcon,
  Delete as DeleteIcon,
  Person as PersonIcon,
  CheckCircle as CheckCircleIcon,
  History as HistoryIcon,
} from '@mui/icons-material';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useAuth } from '../context/AuthContext';
import PhoneTextField from '../components/common/PhoneTextField';
import { formatNanpTyping, formatPhoneForDisplay } from '../utils/phoneFormat';
import UserActivityLogPanel from '../components/users/UserActivityLogPanel';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:4000';

function previousPhonesToText(arr) {
  if (!Array.isArray(arr) || !arr.length) return '';
  return arr.join('\n');
}

function textToPreviousPhones(text) {
  if (!text || typeof text !== 'string') return [];
  return text
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function UsersPage() {
  const theme = useTheme();
  const { user: currentUser, isSuperAdmin } = useAuth();
  const [users, setUsers] = useState([]);
  const [pendingUsers, setPendingUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [approveDialogOpen, setApproveDialogOpen] = useState(false);
  const [editingUser, setEditingUser] = useState(null);
  const [approvingUser, setApprovingUser] = useState(null);
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    password: '',
    role: 'employee',
    isActive: true,
    mobile: '',
    previousPhonesText: '',
  });
  const [approveFormData, setApproveFormData] = useState({
    role: 'employee',
  });
  const [directoryContacts, setDirectoryContacts] = useState([]);
  const [contactDialogOpen, setContactDialogOpen] = useState(false);
  const [editingContact, setEditingContact] = useState(null);
  const [contactForm, setContactForm] = useState({
    name: '',
    email: '',
    mobile: '',
    previousPhonesText: '',
  });
  const [pageTab, setPageTab] = useState<'team' | 'activity'>('team');
  const [activityUserId, setActivityUserId] = useState('');

  useEffect(() => {
    if (isSuperAdmin()) {
      fetchUsers();
      fetchDirectoryContacts();
    }
  }, [isSuperAdmin]);

  const fetchDirectoryContacts = async () => {
    try {
      const token = localStorage.getItem('accessToken');
      const response = await axios.get(`${API_URL}/employee-contacts`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      setDirectoryContacts(response.data.contacts || []);
    } catch (error) {
      console.error('Error loading roster contacts:', error);
      toast.error('Failed to load roster employees');
    }
  };

  const fetchUsers = async () => {
    try {
      setLoading(true);
      const token = localStorage.getItem('accessToken');
      const response = await axios.get(`${API_URL}/users`, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });
      setUsers(response.data.users || []);
      setPendingUsers(response.data.pendingUsers || []);
    } catch (error) {
      console.error('Error fetching users:', error);
      toast.error('Failed to load users');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenDialog = (user = null) => {
    if (user) {
      setEditingUser(user);
      setFormData({
        name: user.name,
        email: user.email,
        password: '',
        role: user.role,
        isActive: user.isActive,
        mobile: user.mobile ? formatNanpTyping(user.mobile) : '',
        previousPhonesText: previousPhonesToText(user.previousPhoneNumbers),
      });
    } else {
      setEditingUser(null);
      setFormData({
        name: '',
        email: '',
        password: '',
        role: 'employee',
        isActive: true,
        mobile: '',
        previousPhonesText: '',
      });
    }
    setDialogOpen(true);
  };

  const handleCloseDialog = () => {
    setDialogOpen(false);
    setEditingUser(null);
    setFormData({
      name: '',
      email: '',
      password: '',
      role: 'sales',
      isActive: true,
      mobile: '',
      previousPhonesText: '',
    });
  };

  const handleApproveUser = (user) => {
    setApprovingUser(user);
    setApproveFormData({ role: 'employee' });
    setApproveDialogOpen(true);
  };

  const handleApproveSubmit = async () => {
    try {
      const token = localStorage.getItem('accessToken');
      await axios.patch(`${API_URL}/users/${approvingUser._id}`, {
        approve: true,
        role: approveFormData.role,
        isActive: true,
      }, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });
      toast.success('User approved successfully');
      setApproveDialogOpen(false);
      setApprovingUser(null);
      fetchUsers();
    } catch (error) {
      console.error('Error approving user:', error);
      toast.error(error.response?.data?.error || 'Failed to approve user');
    }
  };

  const handleSubmit = async () => {
    try {
      if (!formData.name || !formData.email) {
        toast.error('Name and email are required');
        return;
      }

      if (!editingUser && !formData.password) {
        toast.error('Password is required for new users');
        return;
      }

      const token = localStorage.getItem('accessToken');
      const payload: Record<string, unknown> = {
        name: formData.name,
        email: formData.email,
        role: formData.role,
        isActive: formData.isActive,
        mobile: formData.mobile.trim(),
        previousPhoneNumbers: textToPreviousPhones(formData.previousPhonesText),
      };

      if (formData.password) {
        payload.password = formData.password;
      }

      if (editingUser) {
        await axios.patch(`${API_URL}/users/${editingUser._id}`, payload, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });
        toast.success('User updated successfully');
      } else {
        await axios.post(`${API_URL}/users`, payload, {
          headers: {
            Authorization: `Bearer ${token}`
          }
        });
        toast.success('User created successfully');
      }

      handleCloseDialog();
      fetchUsers();
    } catch (error) {
      console.error('Error saving user:', error);
      toast.error(error.response?.data?.error || 'Failed to save user');
    }
  };

  const handleDelete = async (userId) => {
    if (!window.confirm('Are you sure you want to delete this user?')) {
      return;
    }

    try {
      const token = localStorage.getItem('accessToken');
      await axios.delete(`${API_URL}/users/${userId}`, {
        headers: {
          Authorization: `Bearer ${token}`
        }
      });
      toast.success('User deleted successfully');
      fetchUsers();
    } catch (error) {
      console.error('Error deleting user:', error);
      toast.error(error.response?.data?.error || 'Failed to delete user');
    }
  };

  const handleOpenContactDialog = (contact = null) => {
    if (contact) {
      setEditingContact(contact);
      setContactForm({
        name: contact.name || '',
        email: contact.email || '',
        mobile: contact.mobile ? formatNanpTyping(contact.mobile) : '',
        previousPhonesText: previousPhonesToText(contact.previousPhoneNumbers),
      });
    } else {
      setEditingContact(null);
      setContactForm({
        name: '',
        email: '',
        mobile: '',
        previousPhonesText: '',
      });
    }
    setContactDialogOpen(true);
  };

  const handleCloseContactDialog = () => {
    setContactDialogOpen(false);
    setEditingContact(null);
  };

  const handleSaveContact = async () => {
    if (!contactForm.name.trim()) {
      toast.error('Name is required');
      return;
    }
    try {
      const token = localStorage.getItem('accessToken');
      const payload = {
        name: contactForm.name.trim(),
        email: contactForm.email.trim(),
        mobile: contactForm.mobile.trim(),
        previousPhoneNumbers: textToPreviousPhones(contactForm.previousPhonesText),
      };
      if (editingContact) {
        await axios.patch(`${API_URL}/employee-contacts/${editingContact._id}`, payload, {
          headers: { Authorization: `Bearer ${token}` },
        });
        toast.success('Roster employee updated');
      } else {
        await axios.post(`${API_URL}/employee-contacts`, payload, {
          headers: { Authorization: `Bearer ${token}` },
        });
        toast.success('Roster employee added');
      }
      handleCloseContactDialog();
      fetchDirectoryContacts();
    } catch (error) {
      console.error('Error saving roster employee:', error);
      toast.error(error.response?.data?.error || 'Failed to save');
    }
  };

  const handleDeleteContact = async (contactId) => {
    if (!window.confirm('Remove this person from the roster?')) return;
    try {
      const token = localStorage.getItem('accessToken');
      await axios.delete(`${API_URL}/employee-contacts/${contactId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      toast.success('Removed');
      fetchDirectoryContacts();
    } catch (error) {
      console.error('Error deleting roster employee:', error);
      toast.error(error.response?.data?.error || 'Failed to delete');
    }
  };

  const getRoleColor = (role) => {
    const colors = {
      super_admin: 'error',
      admin: 'warning',
      manager: 'info',
      sales: 'primary',
      installer: 'success',
      read_only: 'default',
      employee: 'secondary',
      shop_view: 'info',
    };
    return colors[role] || 'default';
  };

  const renderUserRow = (user) => {
    const prevList = Array.isArray(user.previousPhoneNumbers) ? user.previousPhoneNumbers : [];
    const prevJoined = prevList.join(', ');
    return (
    <TableRow key={user._id} hover>
      <TableCell>{user.name}</TableCell>
      <TableCell>{user.email}</TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        {user.mobile?.trim() ? formatPhoneForDisplay(user.mobile.trim()) : '—'}
      </TableCell>
      <TableCell sx={{ maxWidth: 220 }}>
        {prevList.length ? (
          <Tooltip title={prevJoined}>
            <Typography variant="body2" noWrap>
              {prevJoined}
            </Typography>
          </Tooltip>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell>
        <Chip
          label={user.role.replace('_', ' ').toUpperCase()}
          color={getRoleColor(user.role)}
          size="small"
        />
      </TableCell>
      <TableCell>
        <Chip
          label={user.isActive ? 'Active' : 'Inactive'}
          color={user.isActive ? 'success' : 'default'}
          size="small"
        />
      </TableCell>
      <TableCell sx={{ whiteSpace: 'nowrap' }}>
        {user.lastLoginAt
          ? new Date(user.lastLoginAt).toLocaleString()
          : '—'}
      </TableCell>
      <TableCell align="right">
        <IconButton
          size="small"
          onClick={() => {
            setActivityUserId(user._id);
            setPageTab('activity');
          }}
          color="primary"
          title="View activity"
        >
          <HistoryIcon />
        </IconButton>
        <IconButton
          size="small"
          onClick={() => handleOpenDialog(user)}
          color="primary"
          title="View/Edit User"
        >
          <EditIcon />
        </IconButton>
        {user._id !== currentUser?._id && (
          <IconButton
            size="small"
            onClick={() => handleDelete(user._id)}
            color="error"
            title="Delete User"
          >
            <DeleteIcon />
          </IconButton>
        )}
      </TableCell>
    </TableRow>
    );
  };

  if (!isSuperAdmin()) {
    return (
      <Box sx={{ p: 4, textAlign: 'center' }}>
        <Typography variant="h5" color="error">
          Access Denied
        </Typography>
        <Typography variant="body1" color="text.secondary" sx={{ mt: 2 }}>
          You need super admin privileges to access this page.
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ p: 4 }}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 4 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <PersonIcon sx={{ fontSize: 32, color: 'primary.main' }} />
          <Typography variant="h4" sx={{ fontWeight: 600 }}>
            User Management
          </Typography>
        </Box>
        {pageTab === 'team' ? (
          <Button
            variant="contained"
            startIcon={<AddIcon />}
            onClick={() => handleOpenDialog()}
            sx={{ textTransform: 'none' }}
          >
            Create User
          </Button>
        ) : null}
      </Box>

      <Tabs
        value={pageTab}
        onChange={(_, value: 'team' | 'activity') => setPageTab(value)}
        sx={{ mb: 3, borderBottom: 1, borderColor: 'divider' }}
      >
        <Tab value="team" label="Team" />
        <Tab value="activity" label="Activity" />
      </Tabs>

      {pageTab === 'activity' ? (
        <UserActivityLogPanel
          users={users}
          selectedUserId={activityUserId}
          onSelectedUserIdChange={setActivityUserId}
        />
      ) : (
      <>
      {pendingUsers.length > 0 && (
        <Box sx={{ mb: 4 }}>
          <Typography variant="h6" sx={{ mb: 2, fontWeight: 600, color: 'warning.main' }}>
            Pending Approval ({pendingUsers.length})
          </Typography>
          <TableContainer component={Paper} sx={{ mb: 3 }}>
            <Table>
              <TableHead>
                <TableRow sx={{ backgroundColor: theme.palette.mode === 'dark' ? 'rgba(245, 124, 0, 0.16)' : '#fff3e0' }}>
                  <TableCell sx={{ fontWeight: 700 }}>Name</TableCell>
                  <TableCell sx={{ fontWeight: 700 }}>Email</TableCell>
                  <TableCell sx={{ fontWeight: 700 }}>Mobile</TableCell>
                  <TableCell sx={{ fontWeight: 700 }}>Previous numbers</TableCell>
                  <TableCell sx={{ fontWeight: 700 }}>Registered</TableCell>
                  <TableCell sx={{ fontWeight: 700 }} align="right">Actions</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {pendingUsers.map((user) => (
                  <TableRow key={user._id} hover>
                    <TableCell>{user.name}</TableCell>
                    <TableCell>{user.email}</TableCell>
                    <TableCell>{user.mobile?.trim() ? formatPhoneForDisplay(user.mobile.trim()) : '—'}</TableCell>
                    <TableCell sx={{ maxWidth: 180 }}>
                      {Array.isArray(user.previousPhoneNumbers) && user.previousPhoneNumbers.length ? (
                        <Tooltip title={user.previousPhoneNumbers.join(', ')}>
                          <Typography variant="body2" noWrap>
                            {user.previousPhoneNumbers.join(', ')}
                          </Typography>
                        </Tooltip>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      {new Date(user.createdAt).toLocaleDateString()}
                    </TableCell>
                    <TableCell align="right">
                      <Button
                        variant="contained"
                        size="small"
                        startIcon={<CheckCircleIcon />}
                        onClick={() => handleApproveUser(user)}
                        sx={{ textTransform: 'none', mr: 1 }}
                      >
                        Approve
                      </Button>
                      <IconButton
                        size="small"
                        onClick={() => handleDelete(user._id)}
                        color="error"
                      >
                        <DeleteIcon />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
        </Box>
      )}

      {/* All active accounts = team employees with app login */}
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 2 }}>
        <Typography variant="h6" sx={{ fontWeight: 600 }}>
          Team — active accounts ({users.length})
        </Typography>
        <InfoTip title="Everyone here is an employee with a login. Twilio texts can be sent to anyone listed with a mobile number." />
      </Box>
      <TableContainer component={Paper} sx={{ mb: 4 }}>
        <Table>
          <TableHead>
            <TableRow sx={{ backgroundColor: theme.palette.mode === 'dark' ? '#2A2A2A' : '#f5f5f5' }}>
              <TableCell sx={{ fontWeight: 700 }}>Name</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Email</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Mobile</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Previous numbers</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Role</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Status</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Last sign in</TableCell>
              <TableCell sx={{ fontWeight: 700 }} align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loading ? (
              <TableRow>
                <TableCell colSpan={8} align="center">
                  <Typography>Loading...</Typography>
                </TableCell>
              </TableRow>
            ) : users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={8} align="center">
                  <Typography color="text.secondary">No active accounts</Typography>
                </TableCell>
              </TableRow>
            ) : (
              users.map((user) => renderUserRow(user))
            )}
          </TableBody>
        </Table>
      </TableContainer>

      {/* Roster-only: employees without a login */}
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 2, flexWrap: 'wrap', gap: 2 }}>
        <Box>
          <Typography variant="h6" sx={{ fontWeight: 600 }}>
            Employees without a login ({directoryContacts.length})
          </Typography>
          <Typography variant="body2" color="text.secondary">
            People on your team who do not need an app account (still reachable by SMS if mobile is set).
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Button
            variant="outlined"
            startIcon={<AddIcon />}
            onClick={() => handleOpenContactDialog(null)}
            sx={{ textTransform: 'none' }}
          >
            Add roster employee
          </Button>
          <Button
            variant="outlined"
            startIcon={<AddIcon />}
            onClick={() => {
              setEditingUser(null);
              setFormData({
                name: '',
                email: '',
                password: '',
                role: 'employee',
                isActive: true,
                mobile: '',
                previousPhonesText: '',
              });
              setDialogOpen(true);
            }}
            sx={{ textTransform: 'none' }}
          >
            Add employee account
          </Button>
        </Box>
      </Box>
      <TableContainer component={Paper}>
        <Table>
          <TableHead>
            <TableRow sx={{ backgroundColor: theme.palette.mode === 'dark' ? '#2A2A2A' : '#f5f5f5' }}>
              <TableCell sx={{ fontWeight: 700 }}>Name</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Email</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Mobile</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Previous numbers</TableCell>
              <TableCell sx={{ fontWeight: 700 }}>Account</TableCell>
              <TableCell sx={{ fontWeight: 700 }} align="right">Actions</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {directoryContacts.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} align="center">
                  <Typography color="text.secondary">No roster-only employees yet.</Typography>
                </TableCell>
              </TableRow>
            ) : (
              directoryContacts.map((c) => {
                const prevList = Array.isArray(c.previousPhoneNumbers) ? c.previousPhoneNumbers : [];
                const prevJoined = prevList.join(', ');
                return (
                  <TableRow key={c._id} hover>
                    <TableCell>{c.name}</TableCell>
                    <TableCell>{c.email || '—'}</TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {c.mobile?.trim() ? formatPhoneForDisplay(c.mobile.trim()) : '—'}
                    </TableCell>
                    <TableCell sx={{ maxWidth: 220 }}>
                      {prevList.length ? (
                        <Tooltip title={prevJoined}>
                          <Typography variant="body2" noWrap>
                            {prevJoined}
                          </Typography>
                        </Tooltip>
                      ) : (
                        '—'
                      )}
                    </TableCell>
                    <TableCell>
                      <Chip label="Roster only" size="small" variant="outlined" />
                    </TableCell>
                    <TableCell align="right">
                      <IconButton size="small" color="primary" onClick={() => handleOpenContactDialog(c)} title="Edit">
                        <EditIcon />
                      </IconButton>
                      <IconButton size="small" color="error" onClick={() => handleDeleteContact(c._id)} title="Remove">
                        <DeleteIcon />
                      </IconButton>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </TableContainer>
      </>
      )}

      {/* Create/Edit User Dialog */}
      <Dialog open={dialogOpen} onClose={handleCloseDialog} maxWidth="md" fullWidth>
        <DialogTitle>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <Typography variant="h6">
              {editingUser ? `Edit User: ${editingUser.name}` : 'Create New User'}
            </Typography>
            {editingUser && (
              <Chip
                label={editingUser.role.replace('_', ' ').toUpperCase()}
                color={getRoleColor(editingUser.role)}
                size="small"
              />
            )}
          </Box>
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, pt: 2 }}>
            {/* User Information Section */}
            <Box>
              <Typography variant="subtitle2" sx={{ mb: 2, fontWeight: 600, color: 'text.secondary' }}>
                User Information
              </Typography>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <TextField
                  label="Name"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  fullWidth
                  required
                />
                <TextField
                  label="Email"
                  type="email"
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  fullWidth
                  required
                  disabled={!!editingUser}
                  helperText={editingUser ? "Email cannot be changed" : ""}
                />
                <TextField
                  label={editingUser ? 'New Password (leave blank to keep current)' : 'Password'}
                  type="password"
                  value={formData.password}
                  onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                  fullWidth
                  required={!editingUser}
                  helperText={editingUser ? "Leave blank to keep current password. Passwords are securely hashed." : "Minimum 6 characters. Password will be securely hashed."}
                />
                <PhoneTextField
                  label="Mobile number"
                  value={formData.mobile}
                  onChange={(e) => setFormData({ ...formData, mobile: e.target.value })}
                  fullWidth
                  placeholder="(949) 555-1234"
                  helperText="US/Canada 10-digit number. Stored and shown formatted."
                />
                <TextField
                  label="Previous phone numbers"
                  value={formData.previousPhonesText}
                  onChange={(e) => setFormData({ ...formData, previousPhonesText: e.target.value })}
                  fullWidth
                  multiline
                  minRows={3}
                  placeholder={'One per line, or separate with commas.\nExample: old office line, previous mobile from another system.'}
                  helperText="Archive numbers from an old roster or before they changed phones. Stored as a list."
                />
              </Box>
            </Box>

            {/* Account Details Section */}
            {editingUser && (
              <Box>
                <Typography variant="subtitle2" sx={{ mb: 2, fontWeight: 600, color: 'text.secondary' }}>
                  Account Details
                </Typography>
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', py: 1, borderBottom: '1px solid #e0e0e0' }}>
                    <Typography variant="body2" color="text.secondary">User ID:</Typography>
                    <Typography variant="body2" sx={{ fontFamily: 'monospace' }}>{editingUser._id}</Typography>
                  </Box>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', py: 1, borderBottom: '1px solid #e0e0e0' }}>
                    <Typography variant="body2" color="text.secondary">Created:</Typography>
                    <Typography variant="body2">
                      {editingUser.createdAt ? new Date(editingUser.createdAt).toLocaleString() : 'N/A'}
                    </Typography>
                  </Box>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', py: 1, borderBottom: '1px solid #e0e0e0' }}>
                    <Typography variant="body2" color="text.secondary">Last Updated:</Typography>
                    <Typography variant="body2">
                      {editingUser.updatedAt ? new Date(editingUser.updatedAt).toLocaleString() : 'N/A'}
                    </Typography>
                  </Box>
                  <Box sx={{ display: 'flex', justifyContent: 'space-between', py: 1, borderBottom: '1px solid #e0e0e0' }}>
                    <Typography variant="body2" color="text.secondary">Pending Approval:</Typography>
                    <Chip
                      label={editingUser.isPending ? 'Yes' : 'No'}
                      color={editingUser.isPending ? 'warning' : 'default'}
                      size="small"
                    />
                  </Box>
                </Box>
              </Box>
            )}

            {/* Role & Status Section */}
            <Box>
              <Typography variant="subtitle2" sx={{ mb: 2, fontWeight: 600, color: 'text.secondary' }}>
                Role & Status
              </Typography>
              <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <FormControl fullWidth>
                  <InputLabel>Role</InputLabel>
                  <Select
                    value={formData.role}
                    onChange={(e) => setFormData({ ...formData, role: e.target.value })}
                    label="Role"
                    disabled={!isSuperAdmin() && (formData.role === 'admin' || editingUser?.role === 'admin')}
                  >
                    <MenuItem value="employee">Employee</MenuItem>
                    <MenuItem value="shop_view">Shop View</MenuItem>
                    <MenuItem value="sales">Sales</MenuItem>
                    <MenuItem value="manager">Manager</MenuItem>
                    <MenuItem value="installer">Installer</MenuItem>
                    <MenuItem value="read_only">Read Only</MenuItem>
                    {isSuperAdmin() && <MenuItem value="admin">Admin</MenuItem>}
                    {isSuperAdmin() && <MenuItem value="super_admin">Super Admin</MenuItem>}
                  </Select>
                </FormControl>
                <FormControlLabel
                  control={
                    <Switch
                      checked={formData.isActive}
                      onChange={(e) => setFormData({ ...formData, isActive: e.target.checked })}
                    />
                  }
                  label="Active Account"
                />
                {editingUser?.isPending && (
                  <FormControlLabel
                    control={
                      <Switch
                        checked={!editingUser.isPending}
                        onChange={async (e) => {
                          try {
                            const token = localStorage.getItem('accessToken');
                            await axios.patch(`${API_URL}/users/${editingUser._id}`, {
                              approve: true,
                            }, {
                              headers: {
                                Authorization: `Bearer ${token}`
                              }
                            });
                            toast.success('User approved');
                            fetchUsers();
                            handleOpenDialog(editingUser); // Refresh dialog
                          } catch (error) {
                            toast.error(error.response?.data?.error || 'Failed to approve user');
                          }
                        }}
                      />
                    }
                    label="Approve User (Remove Pending Status)"
                  />
                )}
              </Box>
            </Box>
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={handleCloseDialog}>Cancel</Button>
          <Button onClick={handleSubmit} variant="contained">
            {editingUser ? 'Save Changes' : 'Create User'}
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={contactDialogOpen} onClose={handleCloseContactDialog} maxWidth="sm" fullWidth>
        <DialogTitle>
          {editingContact ? `Edit roster employee: ${editingContact.name}` : 'Add roster employee'}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 2 }}>
            <Typography variant="body2" color="text.secondary">
              No login is created — used for SMS and internal roster only.
            </Typography>
            <TextField
              label="Name"
              required
              fullWidth
              value={contactForm.name}
              onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
            />
            <TextField
              label="Email (optional)"
              type="email"
              fullWidth
              value={contactForm.email}
              onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
            />
            <PhoneTextField
              label="Mobile number"
              fullWidth
              value={contactForm.mobile}
              onChange={(e) => setContactForm({ ...contactForm, mobile: e.target.value })}
              helperText="Required for SMS to this person. US/Canada format."
              placeholder="(949) 555-1234"
            />
            <TextField
              label="Previous phone numbers"
              multiline
              minRows={3}
              fullWidth
              value={contactForm.previousPhonesText}
              onChange={(e) => setContactForm({ ...contactForm, previousPhonesText: e.target.value })}
              placeholder={'One per line or comma-separated'}
            />
          </Box>
        </DialogContent>
        <DialogActions sx={{ px: 3, pb: 2 }}>
          <Button onClick={handleCloseContactDialog}>Cancel</Button>
          <Button variant="contained" onClick={handleSaveContact}>
            Save
          </Button>
        </DialogActions>
      </Dialog>

      {/* Approve User Dialog */}
      <Dialog open={approveDialogOpen} onClose={() => setApproveDialogOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          Approve User: {approvingUser?.name}
        </DialogTitle>
        <DialogContent>
          <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2, pt: 2 }}>
            <Typography variant="body2" color="text.secondary">
              Select the role for this user:
            </Typography>
            <FormControl fullWidth>
              <InputLabel>Role</InputLabel>
              <Select
                value={approveFormData.role}
                onChange={(e) => setApproveFormData({ role: e.target.value })}
                label="Role"
              >
                <MenuItem value="employee">Employee</MenuItem>
                <MenuItem value="shop_view">Shop View</MenuItem>
                <MenuItem value="sales">Sales</MenuItem>
                <MenuItem value="manager">Manager</MenuItem>
                <MenuItem value="installer">Installer</MenuItem>
                <MenuItem value="read_only">Read Only</MenuItem>
                {isSuperAdmin() && <MenuItem value="admin">Admin</MenuItem>}
              </Select>
            </FormControl>
            <Typography variant="caption" color="text.secondary">
              Employee: Can change own time, view calendar and pipeline (read-only)
              <br />
              Shop View: Pipeline and calendar view with sensitive financial/file data behind PIN.
              <br />
              Admin: Can view all employee times, change pipeline
              <br />
              Super Admin: Can create new users
            </Typography>
          </Box>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setApproveDialogOpen(false)}>Cancel</Button>
          <Button onClick={handleApproveSubmit} variant="contained">
            Approve User
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

export default UsersPage;

