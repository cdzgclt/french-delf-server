const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const { JWT_SECRET, authMiddleware } = require('../middleware/auth');

const router = express.Router();

/**
 * 工具函数：追加等级到 purchased_levels（去重、逗号分隔）
 * 支持向下兼容：高级自动包含初+中，中级自动包含初
 */
const LEVEL_HIERARCHY = { '初级': ['初级'], '中级': ['初级', '中级'], '高级': ['初级', '中级', '高级'] };

function appendLevel(current, newLevel) {
  const arr = current ? current.split(',').filter(Boolean) : [];
  // 向下兼容：购买某等级时，自动追加该等级及以下所有等级
  const levelsToAdd = LEVEL_HIERARCHY[newLevel] || [newLevel];
  for (const l of levelsToAdd) {
    if (!arr.includes(l)) arr.push(l);
  }
  return arr.join(',');
}

/**
 * 工具函数：检查用户是否拥有某等级的访问权限（向下兼容）
 */
function hasLevelAccess(purchasedLevels, targetLevel) {
  const arr = (purchasedLevels || '').split(',').filter(Boolean);
  // 如果用户直接拥有该等级
  if (arr.includes(targetLevel)) return true;
  // 如果用户拥有更高级别，也自动拥有低级权限
  const levelRank = { '初级': 1, '中级': 2, '高级': 3 };
  const userMaxRank = Math.max(...arr.map(l => levelRank[l] || 0));
  const targetRank = levelRank[targetLevel] || 0;
  return userMaxRank >= targetRank;
}

// POST /api/auth/register
router.post('/register', (req, res) => {
  const { username, password, nickname, email } = req.body;
  if (!username || !password) {
    return res.json({ code: 400, message: '用户名和密码不能为空' });
  }
  if (username.length < 3 || password.length < 6) {
    return res.json({ code: 400, message: '用户名至少3位，密码至少6位' });
  }

  const db = getDb();
  const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
  if (existing) {
    return res.json({ code: 400, message: '用户名已被注册' });
  }

  const hash = bcrypt.hashSync(password, 10);
  const result = db.prepare(
    'INSERT INTO users (username, password, nickname, email) VALUES (?, ?, ?, ?)'
  ).run(username, hash, nickname || username, email || '');

  const userId = result.lastInsertRowid;
  const token = jwt.sign({ userId, isAdmin: false }, JWT_SECRET, { expiresIn: '30d' });

  // 注册成功后将 token 写入 users.current_token
  db.prepare('UPDATE users SET current_token = ? WHERE id = ?').run(token, userId);

  // 更新最后活跃时间
  db.prepare("UPDATE users SET last_active_at = datetime('now') WHERE id = ?").run(userId);

  res.json({
    code: 200,
    message: '注册成功',
    data: {
      token,
      user: { id: userId, username, nickname: nickname || username, is_activated: 0, level: 'B2', purchased_levels: '' }
    }
  });
});

// POST /api/auth/login
router.post('/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.json({ code: 400, message: '请输入用户名和密码' });
  }

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  if (!user) {
    return res.json({ code: 401, message: '用户名或密码错误' });
  }

  const valid = bcrypt.compareSync(password, user.password);
  if (!valid) {
    return res.json({ code: 401, message: '用户名或密码错误' });
  }

  const token = jwt.sign({ userId: user.id, isAdmin: false }, JWT_SECRET, { expiresIn: '30d' });

  // 登录时更新 current_token 为新 token
  db.prepare('UPDATE users SET current_token = ? WHERE id = ?').run(token, user.id);

  // 更新最后活跃时间
  db.prepare("UPDATE users SET last_active_at = datetime('now') WHERE id = ?").run(user.id);

  res.json({
    code: 200,
    message: '登录成功',
    data: {
      token,
      user: {
        id: user.id,
        username: user.username,
        nickname: user.nickname,
        is_activated: user.is_activated,
        level: user.level,
        purchased_levels: user.purchased_levels || ''
      }
    }
  });
});

// GET /api/auth/me
router.get('/me', authMiddleware, (req, res) => {
  const db = getDb();
  const user = db.prepare('SELECT id, username, nickname, email, phone, is_activated, level, purchased_levels, created_at FROM users WHERE id = ?').get(req.userId);
  if (!user) {
    return res.json({ code: 404, message: '用户不存在' });
  }
  res.json({ code: 200, data: user });
});

// POST /api/auth/activate 激活码激活等级
router.post('/activate', authMiddleware, (req, res) => {
  const { code } = req.body;
  if (!code) return res.json({ code: 400, message: '请输入激活码' });

  const db = getDb();
  const activateCode = db.prepare('SELECT * FROM activation_codes WHERE code = ? AND is_used = 0').get(code);

  if (!activateCode) {
    return res.json({ code: 400, message: '激活码无效或已被使用' });
  }

  // 获取用户当前的 purchased_levels
  const user = db.prepare('SELECT purchased_levels FROM users WHERE id = ?').get(req.userId);
  const newPurchasedLevels = appendLevel(user.purchased_levels || '', activateCode.level);

  // 追加等级到 purchased_levels，同时更新 is_activated 和 level
  db.prepare("UPDATE users SET is_activated = 1, activated_at = datetime('now'), activated_code = ?, level = ?, purchased_levels = ? WHERE id = ?")
    .run(code, activateCode.level, newPurchasedLevels, req.userId);

  // 标记激活码已使用
  db.prepare("UPDATE activation_codes SET is_used = 1, used_by = ?, used_at = datetime('now') WHERE id = ?")
    .run(req.userId, activateCode.id);

  res.json({
    code: 200,
    message: '激活成功！您已解锁对应等级的学习内容',
    data: { level: activateCode.level, purchased_levels: newPurchasedLevels }
  });
});

// PUT /api/auth/password 修改密码
router.put('/password', authMiddleware, (req, res) => {
  const { old_password, new_password } = req.body;
  if (!old_password || !new_password) {
    return res.json({ code: 400, message: '请输入旧密码和新密码' });
  }
  if (new_password.length < 6) {
    return res.json({ code: 400, message: '新密码至少6位' });
  }

  const db = getDb();
  const user = db.prepare('SELECT password FROM users WHERE id = ?').get(req.userId);
  if (!user) {
    return res.json({ code: 404, message: '用户不存在' });
  }

  const valid = bcrypt.compareSync(old_password, user.password);
  if (!valid) {
    return res.json({ code: 400, message: '旧密码错误' });
  }

  const hash = bcrypt.hashSync(new_password, 10);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, req.userId);

  res.json({ code: 200, message: '密码修改成功' });
});

// POST /api/auth/logout
router.post('/logout', authMiddleware, (req, res) => {
  const db = getDb();
  // 登出时清空 current_token
  db.prepare("UPDATE users SET current_token = '' WHERE id = ?").run(req.userId);
  res.json({ code: 200, message: '已退出登录' });
});

module.exports = router;
