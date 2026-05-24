const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { getDb } = require('../db');
const { authMiddleware } = require('../middleware/auth');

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

// 价格配置（中文等级）
// 定价策略：分开通比直接买高级贵，引导用户直接开高级
// 初级¥99 + 中级¥149 = ¥248 > 高级¥199
// 初级¥99 + 中级¥149 + 高级¥199 = ¥447，但直接开高级=全部=¥199
const PRICE_MAP = {
  '初级': 99,
  '中级': 149,
  '高级': 199
};

// GET /api/orders/price 获取价格列表
router.get('/price', (req, res) => {
  const db = getDb();
  const settings = {};
  db.prepare('SELECT * FROM settings').all().forEach(r => settings[r.key] = r.value);

  const primary = parseFloat(settings['price_初级'] || PRICE_MAP['初级']);
  const intermediate = parseFloat(settings['price_中级'] || PRICE_MAP['中级']);
  const advanced = parseFloat(settings['price_高级'] || PRICE_MAP['高级']);

  res.json({
    code: 200,
    data: {
      '初级': primary,
      '中级': intermediate,
      '高级': advanced,
      currency: settings.currency || 'CNY',
      // 定价引导提示
      tips: {
        best_value: '高级',
        best_value_price: advanced,
        best_value_saving: (primary + intermediate - advanced),
        message: `直接开通高级¥${advanced}即享全部内容，比分别开通初级+中级省¥${primary + intermediate - advanced}`
      }
    }
  });
});

// POST /api/orders/create 创建订单
router.post('/create', authMiddleware, (req, res) => {
  const { level } = req.body;
  if (!level) return res.json({ code: 400, message: '请选择学习等级' });

  // level 只接受 初级/中级/高级
  if (!PRICE_MAP[level]) {
    return res.json({ code: 400, message: '无效的等级，请选择 初级/中级/高级' });
  }

  const db = getDb();
  const settings = {};
  db.prepare('SELECT * FROM settings').all().forEach(r => settings[r.key] = r.value);

  const amount = parseFloat(settings[`price_${level}`] || PRICE_MAP[level]);
  const orderNo = `DELF${Date.now()}${uuidv4().slice(0, 4).toUpperCase()}`;

  const result = db.prepare(
    'INSERT INTO orders (order_no, user_id, level, amount, status) VALUES (?, ?, ?, ?, ?)'
  ).run(orderNo, req.userId, level, amount, 'pending');

  res.json({
    code: 200,
    data: {
      orderId: result.lastInsertRowid,
      orderNo,
      level,
      amount,
      status: 'pending'
    }
  });
});

// GET /api/orders/list 获取我的订单
router.get('/list', authMiddleware, (req, res) => {
  const db = getDb();
  const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC').all(req.userId);
  res.json({ code: 200, data: orders });
});

// 模拟支付回调（演示用，生产环境替换为真实支付网关）
// POST /api/orders/mock-pay
router.post('/mock-pay', authMiddleware, (req, res) => {
  const { orderNo } = req.body;
  const db = getDb();
  const order = db.prepare('SELECT * FROM orders WHERE order_no = ? AND user_id = ?').get(orderNo, req.userId);
  if (!order) return res.json({ code: 404, message: '订单不存在' });
  if (order.status === 'paid') return res.json({ code: 400, message: '订单已支付' });

  // 模拟支付成功
  db.prepare("UPDATE orders SET status = 'paid', paid_at = datetime('now') WHERE id = ?").run(order.id);

  // 追加 purchased_levels（用 appendLevel 函数，去重逗号分隔）
  const user = db.prepare('SELECT purchased_levels FROM users WHERE id = ?').get(req.userId);
  const newPurchasedLevels = appendLevel(user.purchased_levels || '', order.level);

  db.prepare('UPDATE users SET is_activated = 1, purchased_levels = ?, activated_at = datetime(\'now\') WHERE id = ?')
    .run(newPurchasedLevels, req.userId);

  res.json({
    code: 200,
    message: '支付成功！您已解锁对应等级',
    data: { status: 'paid', level: order.level, purchased_levels: newPurchasedLevels }
  });
});

module.exports = router;
