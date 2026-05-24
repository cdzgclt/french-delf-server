const jwt = require('jsonwebtoken');
const { getDb } = require('../db');

const JWT_SECRET = process.env.JWT_SECRET || 'delf-b2-secret-key-2026';

function authMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ code: 401, message: '请先登录' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.userId = decoded.userId;
    req.isAdmin = decoded.isAdmin || false;

    // 校验 current_token：如果 DB 中记录的 token 与请求携带 token 不一致，说明已在其他设备登录
    const db = getDb();
    const user = db.prepare('SELECT current_token FROM users WHERE id = ?').get(decoded.userId);
    if (user && user.current_token && user.current_token !== token) {
      return res.status(401).json({ code: 401, message: '账号已在其他设备登录' });
    }

    next();
  } catch (err) {
    return res.status(401).json({ code: 401, message: '登录已过期，请重新登录' });
  }
}

function adminAuthMiddleware(req, res, next) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ code: 401, message: '请先登录' });
  }
  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    if (!decoded.isAdmin) {
      return res.status(403).json({ code: 403, message: '权限不足' });
    }
    req.adminId = decoded.userId;
    req.adminRole = decoded.role || 'admin';
    req.isAdmin = true;

    // 查询管理员用户名和状态
    const db = getDb();
    const admin = db.prepare('SELECT username, is_active FROM admins WHERE id = ?').get(decoded.userId);
    if (!admin) {
      return res.status(401).json({ code: 401, message: '管理员账号不存在' });
    }
    if (!admin.is_active) {
      return res.status(403).json({ code: 403, message: '账号已被禁用' });
    }
    req.adminUsername = admin.username;

    next();
  } catch (err) {
    return res.status(401).json({ code: 401, message: '登录已过期' });
  }
}

module.exports = { JWT_SECRET, authMiddleware, adminAuthMiddleware };
