const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const { JWT_SECRET, adminAuthMiddleware } = require('../middleware/auth');

const router = express.Router();

/**
 * 追加等级到 purchased_levels（去重、逗号分隔）
 * 支持向下兼容：高级自动包含初+中，中级自动包含初
 */
const LEVEL_HIERARCHY = { '初级': ['初级'], '中级': ['初级', '中级'], '高级': ['初级', '中级', '高级'] };

function appendLevel(current, newLevel) {
  const arr = current ? current.split(',').filter(Boolean) : [];
  const levelsToAdd = LEVEL_HIERARCHY[newLevel] || [newLevel];
  for (const l of levelsToAdd) {
    if (!arr.includes(l)) arr.push(l);
  }
  return arr.join(',');
}

/**
 * 操作日志记录工具函数
 */
function logAction(adminId, adminUsername, action, targetType = '', targetId = '', detail = '', ip = '') {
  try {
    const db = getDb();
    db.prepare(
      'INSERT INTO admin_logs (admin_id, admin_username, action, target_type, target_id, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(adminId, adminUsername, action, targetType, String(targetId), detail, ip);
  } catch (err) {
    console.error('写入操作日志失败:', err.message);
  }
}

// POST /api/admin/login
router.post('/login', (req, res) => {
  const { username, password } = req.body;
  const db = getDb();
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
  if (!admin) return res.json({ code: 401, message: '用户名或密码错误' });
  if (!admin.is_active) return res.json({ code: 403, message: '账号已被禁用' });
  if (!bcrypt.compareSync(password, admin.password)) {
    return res.json({ code: 401, message: '用户名或密码错误' });
  }
  const token = jwt.sign({ userId: admin.id, isAdmin: true, role: admin.role }, JWT_SECRET, { expiresIn: '7d' });

  // 记录登录日志
  logAction(admin.id, admin.username, 'LOGIN', 'admin', admin.id, '管理员登录', req.ip);

  res.json({ code: 200, data: { token, username: admin.username, nickname: admin.nickname, role: admin.role } });
});

// GET /api/admin/dashboard
router.get('/dashboard', adminAuthMiddleware, (req, res) => {
  const db = getDb();

  const totalUsers = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
  const todayActive = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE date(last_active_at) = date('now')").get();
  const activatedUsers = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE is_activated = 1').get();
  const todaySubmissions = db.prepare("SELECT COUNT(*) as cnt FROM submissions WHERE date(created_at) = date('now')").get();

  // 7日DAU
  const sevenDayDAU = [];
  for (let i = 6; i >= 0; i--) {
    const dateRow = db.prepare(`
      SELECT COUNT(DISTINCT user_id) as cnt
      FROM submissions
      WHERE date(created_at) = date('now', '-${i} days')
    `).get();
    const dateStr = db.prepare(`SELECT strftime('%m-%d', date('now', '-${i} days')) as dt`).get().dt;
    sevenDayDAU.push({ date: dateStr, count: dateRow.cnt });
  }

  // 各模块题目数量
  const contentByModule = db.prepare(`
    SELECT module, COUNT(*) as cnt FROM contents WHERE is_published = 1 GROUP BY module
  `).all();

  // 总订单数
  const totalOrders = db.prepare('SELECT COUNT(*) as cnt FROM orders').get();
  const paidOrders = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE status = 'paid'").get();
  const totalRevenue = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM orders WHERE status = 'paid'").get();

  // 最近注册用户
  const recentUsers = db.prepare('SELECT id, username, nickname, is_activated, level, purchased_levels, created_at FROM users ORDER BY created_at DESC LIMIT 10').all();

  res.json({
    code: 200,
    data: {
      totalUsers: totalUsers.cnt,
      todayActive: todayActive.cnt,
      activatedUsers: activatedUsers.cnt,
      todaySubmissions: todaySubmissions.cnt,
      sevenDayDAU,
      contentByModule,
      totalOrders: totalOrders.cnt,
      paidOrders: paidOrders.cnt,
      totalRevenue: totalRevenue.total,
      recentUsers
    }
  });
});

// ============ 题目管理 ============

// GET /api/admin/contents
router.get('/contents', adminAuthMiddleware, (req, res) => {
  const { module, keyword, page = 1, pageSize = 20 } = req.query;
  const db = getDb();
  let query = 'SELECT * FROM contents WHERE 1=1';
  const params = [];
  if (module && module !== 'all') { query += ' AND module = ?'; params.push(module); }
  if (keyword) { query += ' AND (title LIKE ? OR body LIKE ?)'; params.push(`%${keyword}%`, `%${keyword}%`); }
  query += ' ORDER BY id DESC';
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  const rows = db.prepare(`${query} LIMIT ${parseInt(pageSize)} OFFSET ${offset}`).all(...params);
  const total = db.prepare(query.replace('SELECT *', 'SELECT COUNT(*) as cnt')).get(...params);
  res.json({ code: 200, data: { list: rows, total: total.cnt, page: parseInt(page), pageSize: parseInt(pageSize) } });
});

// POST /api/admin/contents
router.post('/contents', adminAuthMiddleware, (req, res) => {
  const {
    module, title, difficulty, content_type, body, question, answer,
    keywords, tags, hint, is_published, sort_order,
    level, suite_number, material_text, questions_json, oral_ai_template, is_free
  } = req.body;
  if (!module || !title) return res.json({ code: 400, message: '模块和标题不能为空' });
  const db = getDb();
  const result = db.prepare(`
    INSERT INTO contents (module, title, difficulty, content_type, body, question, answer, keywords, tags, hint, is_published, sort_order, level, suite_number, material_text, questions_json, oral_ai_template, is_free)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    module, title,
    difficulty || 'medium', content_type || 'reading',
    body || '', question || '', answer || '',
    keywords || '', tags || '', hint || '',
    is_published !== undefined ? (is_published ? 1 : 0) : 1,
    sort_order || 0,
    level || '初级',
    suite_number || 1,
    material_text || '',
    questions_json || '',
    oral_ai_template || '',
    is_free !== undefined ? (is_free ? 1 : 0) : 0
  );

  logAction(req.adminId, req.adminUsername, 'CREATE_CONTENT', 'content', result.lastInsertRowid, `创建题目: ${title}`, req.ip);

  res.json({ code: 200, message: '创建成功', data: { id: result.lastInsertRowid } });
});

// PUT /api/admin/contents/:id
router.put('/contents/:id', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM contents WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ code: 404, message: '题目不存在' });

  const merge = (field, fallback) => {
    if (req.body[field] !== undefined) {
      // 布尔值转0/1
      const val = req.body[field];
      if (typeof val === 'boolean') return val ? 1 : 0;
      return val;
    }
    return fallback !== undefined ? fallback : existing[field];
  };

  db.prepare(`
    UPDATE contents SET module=?, title=?, difficulty=?, content_type=?, body=?, question=?, answer=?, keywords=?, tags=?, hint=?, is_published=?, sort_order=?, level=?, suite_number=?, material_text=?, questions_json=?, oral_ai_template=?, is_free=?, updated_at=datetime('now')
    WHERE id=?
  `).run(
    merge('module'), merge('title'), merge('difficulty', 'medium'), merge('content_type', 'reading'),
    merge('body', ''), merge('question', ''), merge('answer', ''),
    merge('keywords', ''), merge('tags', ''), merge('hint', ''),
    merge('is_published', 1), merge('sort_order', 0),
    merge('level', '初级'), merge('suite_number', 1),
    merge('material_text', ''), merge('questions_json', ''), merge('oral_ai_template', ''),
    merge('is_free', 0),
    req.params.id
  );

  logAction(req.adminId, req.adminUsername, 'UPDATE_CONTENT', 'content', req.params.id, `更新题目: ${merge('title')}`, req.ip);

  res.json({ code: 200, message: '更新成功' });
});

// DELETE /api/admin/contents/:id
router.delete('/contents/:id', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const existing = db.prepare('SELECT title FROM contents WHERE id = ?').get(req.params.id);
  db.prepare('DELETE FROM submissions WHERE content_id = ?').run(req.params.id);
  db.prepare('DELETE FROM contents WHERE id = ?').run(req.params.id);

  logAction(req.adminId, req.adminUsername, 'DELETE_CONTENT', 'content', req.params.id, `删除题目: ${existing?.title || req.params.id}`, req.ip);

  res.json({ code: 200, message: '删除成功' });
});

// ============ 音频管理 ============

// GET /api/admin/audio
router.get('/audio', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const audios = db.prepare("SELECT id, title, audio_url, audio_filename, duration, module, created_at FROM contents WHERE module='listening' AND audio_url != '' ORDER BY id DESC").all();
  res.json({ code: 200, data: audios });
});

// ============ 用户管理 ============

// GET /api/admin/users
router.get('/users', adminAuthMiddleware, (req, res) => {
  const { keyword, page = 1, pageSize = 20 } = req.query;
  const db = getDb();
  let query = 'SELECT id, username, nickname, email, phone, is_activated, level, purchased_levels, created_at, last_active_at FROM users WHERE 1=1';
  const params = [];
  if (keyword) { query += ' AND (username LIKE ? OR nickname LIKE ?)'; params.push(`%${keyword}%`, `%${keyword}%`); }
  query += ' ORDER BY created_at DESC';
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  const rows = db.prepare(`${query} LIMIT ${parseInt(pageSize)} OFFSET ${offset}`).all(...params);
  const total = db.prepare(query.replace('SELECT id, username, nickname, email, phone, is_activated, level, purchased_levels, created_at, last_active_at', 'SELECT COUNT(*) as cnt')).get(...params);

  // 统计
  const totalUsers = db.prepare('SELECT COUNT(*) as cnt FROM users').get();
  const activatedUsers = db.prepare('SELECT COUNT(*) as cnt FROM users WHERE is_activated = 1').get();
  const retention7d = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE date(created_at) <= date('now', '-7 days') AND date(last_active_at) >= date('now', '-7 days')").get();
  const total7d = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE date(created_at) <= date('now', '-7 days')").get();

  res.json({
    code: 200,
    data: {
      list: rows,
      total: total.cnt,
      stats: {
        totalUsers: totalUsers.cnt,
        activatedUsers: activatedUsers.cnt,
        conversionRate: totalUsers.cnt > 0 ? Math.round((activatedUsers.cnt / totalUsers.cnt) * 100) : 0,
        retention7d: total7d.cnt > 0 ? Math.round((retention7d.cnt / total7d.cnt) * 100) : 0
      }
    }
  });
});

// PUT /api/admin/users/:id
router.put('/users/:id', adminAuthMiddleware, (req, res) => {
  const { is_activated, level, purchased_levels } = req.body;
  const db = getDb();

  // 支持手动修改 purchased_levels
  if (purchased_levels !== undefined) {
    db.prepare('UPDATE users SET is_activated = ?, level = ?, purchased_levels = ? WHERE id = ?')
      .run(is_activated ? 1 : 0, level || 'B2', purchased_levels, req.params.id);
  } else {
    db.prepare('UPDATE users SET is_activated = ?, level = ? WHERE id = ?')
      .run(is_activated ? 1 : 0, level || 'B2', req.params.id);
  }

  logAction(req.adminId, req.adminUsername, 'UPDATE_USER', 'user', req.params.id, `修改用户信息: activated=${is_activated}, level=${level}`, req.ip);

  res.json({ code: 200, message: '更新成功' });
});

// ============ 订单管理 ============

// GET /api/admin/orders
router.get('/orders', adminAuthMiddleware, (req, res) => {
  const { status, keyword, page = 1, pageSize = 20 } = req.query;
  const db = getDb();
  let query = 'SELECT o.*, u.username, u.nickname FROM orders o LEFT JOIN users u ON o.user_id = u.id WHERE 1=1';
  const params = [];
  if (status && status !== 'all') { query += " AND o.status = ?"; params.push(status); }
  if (keyword) { query += " AND (o.order_no LIKE ? OR u.username LIKE ?)"; params.push(`%${keyword}%`, `%${keyword}%`); }
  query += ' ORDER BY o.created_at DESC';
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  const rows = db.prepare(`${query} LIMIT ${parseInt(pageSize)} OFFSET ${offset}`).all(...params);
  const total = db.prepare(query.replace('SELECT o.*, u.username, u.nickname', 'SELECT COUNT(*) as cnt')).get(...params);

  const totalRevenue = db.prepare("SELECT COALESCE(SUM(amount), 0) as total FROM orders WHERE status = 'paid'").get();
  const paidCount = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE status = 'paid'").get();
  const pendingCount = db.prepare("SELECT COUNT(*) as cnt FROM orders WHERE status = 'pending'").get();

  res.json({
    code: 200,
    data: {
      list: rows, total: total.cnt,
      stats: { totalRevenue: totalRevenue.total, paidCount: paidCount.cnt, pendingCount: pendingCount.cnt }
    }
  });
});

// PUT /api/admin/orders/:id
router.put('/orders/:id', adminAuthMiddleware, (req, res) => {
  const { status } = req.body;
  const db = getDb();
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.json({ code: 404, message: '订单不存在' });

  if (status === 'paid' && order.status !== 'paid') {
    db.prepare("UPDATE orders SET status = 'paid', paid_at = datetime('now') WHERE id = ?").run(req.params.id);

    // 手动标记 paid 时追加 purchased_levels
    const user = db.prepare('SELECT purchased_levels FROM users WHERE id = ?').get(order.user_id);
    const newPurchasedLevels = appendLevel(user.purchased_levels || '', order.level);

    db.prepare('UPDATE users SET is_activated = 1, purchased_levels = ?, activated_at = datetime(\'now\') WHERE id = ?')
      .run(newPurchasedLevels, order.user_id);
  } else {
    db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, req.params.id);
  }

  logAction(req.adminId, req.adminUsername, 'UPDATE_ORDER', 'order', req.params.id, `修改订单状态: ${order.order_no} -> ${status}`, req.ip);

  res.json({ code: 200, message: '更新成功' });
});

// ============ 激活码管理 ============

// GET /api/admin/codes
router.get('/codes', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const codes = db.prepare(`
    SELECT c.*,
      u.username as used_by_username,
      a.username as created_by_username
    FROM activation_codes c
    LEFT JOIN users u ON c.used_by = u.id
    LEFT JOIN admins a ON c.created_by = a.id
    ORDER BY c.id DESC
  `).all();
  res.json({ code: 200, data: codes });
});

// POST /api/admin/codes — 统一批量生成（自动生成UUID激活码，无需手动输入code）
router.post('/codes', adminAuthMiddleware, (req, res) => {
  const { level, count } = req.body;
  if (!level) return res.json({ code: 400, message: '等级不能为空' });

  const db = getDb();
  const num = Math.min(parseInt(count) || 1, 100); // 1-100个

  const insertCode = db.prepare('INSERT INTO activation_codes (code, level, created_by) VALUES (?, ?, ?)');
  const generated = [];
  for (let i = 0; i < num; i++) {
    const newCode = 'DELF-' + uuidv4().toUpperCase().replace(/-/g, '').substring(0, 12);
    insertCode.run(newCode, level, req.adminId);
    generated.push(newCode);
  }

  logAction(req.adminId, req.adminUsername, 'GENERATE_CODES', 'activation_code', '', `批量生成${num}个${level}激活码`, req.ip);

  res.json({ code: 200, message: `已生成 ${num} 个激活码`, data: { codes: generated, count: num } });
});

// DELETE /api/admin/codes/:id
router.delete('/codes/:id', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  db.prepare('DELETE FROM activation_codes WHERE id = ? AND is_used = 0').run(req.params.id);

  logAction(req.adminId, req.adminUsername, 'DELETE_CODE', 'activation_code', req.params.id, '删除未使用激活码', req.ip);

  res.json({ code: 200, message: '删除成功' });
});

// ============ 管理员管理 ============

// GET /api/admin/admins — 获取管理员列表（仅superadmin可操作）
router.get('/admins', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const admins = db.prepare('SELECT id, username, nickname, role, is_active, created_at FROM admins ORDER BY id').all();
  res.json({ code: 200, data: admins });
});

// POST /api/admin/admins — 创建管理员（仅superadmin）
router.post('/admins', adminAuthMiddleware, (req, res) => {
  if (req.adminRole !== 'superadmin') {
    return res.json({ code: 403, message: '仅超级管理员可创建管理员' });
  }
  const { username, password, nickname, role } = req.body;
  if (!username || !password) return res.json({ code: 400, message: '用户名和密码不能为空' });
  if (password.length < 6) return res.json({ code: 400, message: '密码至少6位' });

  const db = getDb();
  const existing = db.prepare('SELECT id FROM admins WHERE username = ?').get(username);
  if (existing) return res.json({ code: 400, message: '用户名已存在' });

  const hash = bcrypt.hashSync(password, 10);
  const result = db.prepare('INSERT INTO admins (username, password, nickname, role) VALUES (?, ?, ?, ?)')
    .run(username, hash, nickname || username, role || 'admin');

  logAction(req.adminId, req.adminUsername, 'CREATE_ADMIN', 'admin', result.lastInsertRowid, `创建管理员: ${username}`, req.ip);

  res.json({ code: 200, message: '管理员创建成功', data: { id: result.lastInsertRowid } });
});

// PUT /api/admin/admins/:id — 更新管理员（仅superadmin）
router.put('/admins/:id', adminAuthMiddleware, (req, res) => {
  if (req.adminRole !== 'superadmin') {
    return res.json({ code: 403, message: '仅超级管理员可修改管理员' });
  }
  const { nickname, role, is_active, new_password } = req.body;
  const db = getDb();
  const admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.params.id);
  if (!admin) return res.json({ code: 404, message: '管理员不存在' });

  // 不能禁用自己
  if (parseInt(req.params.id) === req.adminId && is_active === 0) {
    return res.json({ code: 400, message: '不能禁用自己的账号' });
  }

  const updates = [];
  const values = [];
  if (nickname !== undefined) { updates.push('nickname = ?'); values.push(nickname); }
  if (role !== undefined) { updates.push('role = ?'); values.push(role); }
  if (is_active !== undefined) { updates.push('is_active = ?'); values.push(is_active ? 1 : 0); }
  if (new_password) {
    if (new_password.length < 6) return res.json({ code: 400, message: '密码至少6位' });
    updates.push('password = ?');
    values.push(bcrypt.hashSync(new_password, 10));
  }

  if (updates.length === 0) return res.json({ code: 400, message: '无更新内容' });
  values.push(req.params.id);
  db.prepare(`UPDATE admins SET ${updates.join(', ')} WHERE id = ?`).run(...values);

  logAction(req.adminId, req.adminUsername, 'UPDATE_ADMIN', 'admin', req.params.id, `修改管理员: ${admin.username}`, req.ip);

  res.json({ code: 200, message: '更新成功' });
});

// DELETE /api/admin/admins/:id — 删除管理员（仅superadmin，不能删自己）
router.delete('/admins/:id', adminAuthMiddleware, (req, res) => {
  if (req.adminRole !== 'superadmin') {
    return res.json({ code: 403, message: '仅超级管理员可删除管理员' });
  }
  if (parseInt(req.params.id) === req.adminId) {
    return res.json({ code: 400, message: '不能删除自己的账号' });
  }
  const db = getDb();
  const admin = db.prepare('SELECT username FROM admins WHERE id = ?').get(req.params.id);
  if (!admin) return res.json({ code: 404, message: '管理员不存在' });

  db.prepare('DELETE FROM admins WHERE id = ?').run(req.params.id);

  logAction(req.adminId, req.adminUsername, 'DELETE_ADMIN', 'admin', req.params.id, `删除管理员: ${admin.username}`, req.ip);

  res.json({ code: 200, message: '删除成功' });
});

// ============ 操作日志 ============

// GET /api/admin/logs — 查询操作日志
router.get('/logs', adminAuthMiddleware, (req, res) => {
  const { action, admin_username, page = 1, pageSize = 20 } = req.query;
  const db = getDb();
  let query = 'SELECT * FROM admin_logs WHERE 1=1';
  const params = [];
  if (action) { query += ' AND action = ?'; params.push(action); }
  if (admin_username) { query += ' AND admin_username LIKE ?'; params.push(`%${admin_username}%`); }
  query += ' ORDER BY id DESC';
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  const rows = db.prepare(`${query} LIMIT ${parseInt(pageSize)} OFFSET ${offset}`).all(...params);
  const total = db.prepare(query.replace('SELECT *', 'SELECT COUNT(*) as cnt')).get(...params);

  res.json({ code: 200, data: { list: rows, total: total.cnt, page: parseInt(page), pageSize: parseInt(pageSize) } });
});

// ============ 系统设置 ============

// GET /api/admin/settings
router.get('/settings', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM settings').all();
  const settings = {};
  for (const r of rows) settings[r.key] = r.value;
  res.json({ code: 200, data: settings });
});

// PUT /api/admin/settings
router.put('/settings', adminAuthMiddleware, (req, res) => {
  const db = getDb();
  const entries = Object.entries(req.body);
  const upsert = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of entries) upsert.run(k, String(v));

  logAction(req.adminId, req.adminUsername, 'UPDATE_SETTINGS', 'settings', '', '更新系统设置', req.ip);

  res.json({ code: 200, message: '设置已保存' });
});

// PUT /api/admin/password
router.put('/password', adminAuthMiddleware, (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const db = getDb();
  const admin = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.adminId);
  if (!bcrypt.compareSync(oldPassword, admin.password)) {
    return res.json({ code: 400, message: '原密码错误' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE admins SET password = ? WHERE id = ?').run(hash, req.adminId);

  logAction(req.adminId, req.adminUsername, 'CHANGE_PASSWORD', 'admin', req.adminId, '修改密码', req.ip);

  res.json({ code: 200, message: '密码修改成功' });
});

module.exports = router;
