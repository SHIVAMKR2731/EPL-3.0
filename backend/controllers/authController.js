const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');
const { JWT_SECRET } = require('../middleware/auth');
const { logAudit } = require('../utils/auditLogger');

const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '30d';

function signAdminToken(admin) {
  return jwt.sign(
    { id: admin.id, username: admin.username, name: admin.name, role: admin.role },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN }
  );
}

async function login(req, res) {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ success: false, message: 'Username and password are required' });
    }

    const admin = await db.get('SELECT * FROM admins WHERE username = ?', [username.trim()]);
    if (!admin) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }

    const isMatch = await bcrypt.compare(password, admin.password_hash);
    if (!isMatch) {
      return res.status(401).json({ success: false, message: 'Invalid username or password' });
    }

    const token = signAdminToken(admin);

    await logAudit(admin.username, 'ADMIN_LOGIN', 'Successful admin login');

    res.json({
      success: true,
      message: 'Login successful',
      token,
      admin: {
        id: admin.id,
        username: admin.username,
        name: admin.name,
        role: admin.role
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ success: false, message: 'Server error during login' });
  }
}

async function refreshToken(req, res) {
  try {
    const admin = await db.get('SELECT id, username, name, role FROM admins WHERE id = ?', [req.admin.id]);
    if (!admin) {
      return res.status(404).json({ success: false, message: 'Admin not found' });
    }

    const token = signAdminToken(admin);
    res.json({
      success: true,
      message: 'Token refreshed',
      token,
      admin
    });
  } catch (err) {
    console.error('Token refresh error:', err);
    res.status(500).json({ success: false, message: 'Server error refreshing token' });
  }
}

async function getMe(req, res) {
  try {
    const admin = await db.get('SELECT id, username, name, role FROM admins WHERE id = ?', [req.admin.id]);
    if (!admin) {
      return res.status(404).json({ success: false, message: 'Admin not found' });
    }
    res.json({ success: true, admin });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Server error fetching user profile' });
  }
}

module.exports = {
  login,
  refreshToken,
  getMe
};
