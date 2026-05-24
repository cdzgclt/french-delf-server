const express = require('express');
const { getDb } = require('../db');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

/**
 * 权限校验中间件：非免费题须已购买对应等级才能访问（向下兼容：高级包含低级）
 */
const LEVEL_RANK = { '初级': 1, '中级': 2, '高级': 3 };

function contentAccessMiddleware(req, res, next) {
  const db = getDb();
  const contentId = parseInt(req.params.id);
  if (!contentId) return next();

  const content = db.prepare('SELECT is_free, level FROM contents WHERE id = ?').get(contentId);
  if (!content) return next(); // 后续处理404

  // 免费题直接放行
  if (content.is_free === 1) return next();

  // 非免费题：检查用户是否已购买对应等级（向下兼容）
  const user = db.prepare('SELECT purchased_levels FROM users WHERE id = ?').get(req.userId);
  if (!user) return res.json({ code: 401, message: '用户不存在' });

  const purchasedArr = (user.purchased_levels || '').split(',').filter(Boolean);
  const userMaxRank = Math.max(...purchasedArr.map(l => LEVEL_RANK[l] || 0));
  const contentRank = LEVEL_RANK[content.level] || 0;

  if (userMaxRank < contentRank) {
    return res.json({ code: 403, message: `请先购买「${content.level}」等级解锁此内容` });
  }

  next();
}

/**
 * 从题目对象中移除敏感字段（answer 和 oral_ai_template）
 */
function stripSensitiveFields(row) {
  const { answer, oral_ai_template, ...safe } = row;
  return safe;
}

/**
 * 处理 questions_json：删除 correctKey 字段后返回
 */
function safeQuestionsJson(questionsJsonStr) {
  if (!questionsJsonStr) return '';
  try {
    const questions = JSON.parse(questionsJsonStr);
    // 删除每道题中的 correctKey 字段
    const safeQuestions = questions.map(q => {
      const { correctKey, ...safe } = q;
      return safe;
    });
    return safeQuestions;
  } catch (e) {
    return questionsJsonStr;
  }
}

// GET /api/contents/list 获取题目列表（按模块 + level + suite_number 筛选）
router.get('/list', authMiddleware, (req, res) => {
  const { module, level, suite_number, page = 1, pageSize = 20 } = req.query;
  const db = getDb();

  let query = 'SELECT * FROM contents WHERE is_published = 1';
  let countQuery = 'SELECT COUNT(*) as total FROM contents WHERE is_published = 1';
  const params = [];
  const countParams = [];

  if (module && module !== 'all') {
    query += ' AND module = ?';
    countQuery += ' AND module = ?';
    params.push(module);
    countParams.push(module);
  }

  if (level && level !== 'all') {
    query += ' AND level = ?';
    countQuery += ' AND level = ?';
    params.push(level);
    countParams.push(level);
  }

  if (suite_number) {
    query += ' AND suite_number = ?';
    countQuery += ' AND suite_number = ?';
    params.push(parseInt(suite_number));
    countParams.push(parseInt(suite_number));
  }

  query += ' ORDER BY sort_order ASC, id ASC';
  const offset = (parseInt(page) - 1) * parseInt(pageSize);
  query += ` LIMIT ${parseInt(pageSize)} OFFSET ${offset}`;

  const rows = db.prepare(query).all(...params);
  const { total } = db.prepare(countQuery).get(...countParams);

  // 去除敏感字段（answer 和 oral_ai_template 不返回给前端）
  const safeRows = rows.map(r => {
    const safe = stripSensitiveFields(r);
    // 处理 questions_json：删除 correctKey
    if (safe.questions_json) {
      safe.questions_json = safeQuestionsJson(safe.questions_json);
    }
    return safe;
  });

  res.json({
    code: 200,
    data: {
      list: safeRows,
      total,
      page: parseInt(page),
      pageSize: parseInt(pageSize)
    }
  });
});

// GET /api/contents/random 随机返回一道匹配的题目
router.get('/random', authMiddleware, (req, res) => {
  const { level, module } = req.query;
  const db = getDb();

  let query = 'SELECT * FROM contents WHERE is_published = 1';
  const params = [];

  if (level) {
    query += ' AND level = ?';
    params.push(level);
  }
  if (module) {
    query += ' AND module = ?';
    params.push(module);
  }

  query += ' ORDER BY RANDOM() LIMIT 1';

  const row = db.prepare(query).get(...params);
  if (!row) {
    return res.json({ code: 404, message: '没有找到匹配的题目' });
  }

  // 去除敏感字段
  const safe = stripSensitiveFields(row);
  if (safe.questions_json) {
    safe.questions_json = safeQuestionsJson(safe.questions_json);
  }

  res.json({ code: 200, data: safe });
});

// GET /api/contents/stats 获取用户做题统计
router.get('/stats/my', authMiddleware, (req, res) => {
  const db = getDb();
  const userId = req.userId;

  const totalDone = db.prepare('SELECT COUNT(*) as cnt FROM submissions WHERE user_id = ?').get(userId);
  const avgScore = db.prepare('SELECT AVG(score) as avg FROM submissions WHERE user_id = ?').get(userId);
  const byModule = db.prepare(`
    SELECT module, COUNT(*) as count, AVG(score) as avg_score
    FROM submissions WHERE user_id = ?
    GROUP BY module
  `).all(userId);

  const recentSubmissions = db.prepare(`
    SELECT s.*, c.title, c.module
    FROM submissions s
    JOIN contents c ON s.content_id = c.id
    WHERE s.user_id = ?
    ORDER BY s.created_at DESC
    LIMIT 10
  `).all(userId);

  res.json({
    code: 200,
    data: {
      totalDone: totalDone.cnt,
      avgScore: avgScore.avg ? Math.round(avgScore.avg) : 0,
      byModule,
      recentSubmissions
    }
  });
});

// GET /api/contents/:id 获取单题详情
router.get('/:id', authMiddleware, contentAccessMiddleware, (req, res) => {
  const db = getDb();
  const content = db.prepare('SELECT * FROM contents WHERE id = ? AND is_published = 1').get(req.params.id);
  if (!content) {
    return res.json({ code: 404, message: '题目不存在' });
  }

  // 不返回 answer 和 oral_ai_template
  const safe = stripSensitiveFields(content);
  // 处理 questions_json
  if (safe.questions_json) {
    safe.questions_json = safeQuestionsJson(safe.questions_json);
  }

  res.json({ code: 200, data: safe });
});

// GET /api/contents/:id/answer 获取答案（需权限校验）
router.get('/:id/answer', authMiddleware, (req, res) => {
  const db = getDb();
  const content = db.prepare('SELECT id, answer, oral_ai_template, hint, is_free, level FROM contents WHERE id = ?').get(req.params.id);
  if (!content) {
    return res.json({ code: 404, message: '题目不存在' });
  }

  // 权限校验：免费题或已购买对应等级
  if (content.is_free !== 1) {
    const user = db.prepare('SELECT purchased_levels FROM users WHERE id = ?').get(req.userId);
    const purchasedArr = (user.purchased_levels || '').split(',').filter(Boolean);
    if (!purchasedArr.includes(content.level)) {
      return res.json({ code: 403, message: `请先购买「${content.level}」等级解锁此答案` });
    }
  }

  res.json({
    code: 200,
    data: {
      answer: content.answer,
      oral_ai_template: content.oral_ai_template,
      hint: content.hint
    }
  });
});

// POST /api/contents/:id/submit 提交答案
router.post('/:id/submit', authMiddleware, contentAccessMiddleware, (req, res) => {
  const { userAnswer, answers, timeSpent = 0 } = req.body;
  const contentId = parseInt(req.params.id);
  const db = getDb();

  const content = db.prepare('SELECT * FROM contents WHERE id = ?').get(contentId);
  if (!content) {
    return res.json({ code: 404, message: '题目不存在' });
  }

  let score = 0;

  // 新模式：逐题 answers 对象（从 questions_json + correctKey 计分）
  if (answers && typeof answers === 'object' && Object.keys(answers).length > 0) {
    try {
      const qjson = typeof content.questions_json === 'string'
        ? JSON.parse(content.questions_json)
        : content.questions_json;

      if (qjson && qjson.questions && Array.isArray(qjson.questions)) {
        let correctCount = 0;
        let totalCount = qjson.questions.length;

        for (const q of qjson.questions) {
          if (q.correctKey) {
            const userAns = String(answers[q.id] || '').trim();
            const correctAns = String(q.correctKey).trim();
            if (userAns.toLowerCase() === correctAns.toLowerCase()) {
              correctCount++;
            }
          }
          // 没有正确答案的题（open类型）不计入正确/错误
          if (!q.correctKey) {
            totalCount--; // 不纳入计分
          }
        }

        score = totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0;
      }
    } catch (e) {
      console.error('Score calculation error:', e.message);
      score = 0;
    }
  } else if (content.answer) {
    // 兼容旧模式：简单对比 answer 文本
    const correctAnswers = content.answer.split('\n').map(a => a.trim().toLowerCase());
    const userAnswers = (userAnswer || '').split('\n').map(a => a.trim().toLowerCase());

    let correctCount = 0;
    for (const ca of correctAnswers) {
      if (userAnswers.some(ua => ua === ca || ua.includes(ca.replace(/[0-9\.\)]/g, '')))) {
        correctCount++;
      }
    }
    score = Math.round((correctCount / correctAnswers.length) * 100);
  }

  // 记录提交
  db.prepare(
    'INSERT INTO submissions (user_id, content_id, module, user_answer, score, time_spent) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(req.userId, contentId, content.module, JSON.stringify(answers || userAnswer || ''), score, timeSpent);

  // 更新用户活跃时间
  db.prepare("UPDATE users SET last_active_at = datetime('now') WHERE id = ?").run(req.userId);

  // 提交响应不返回 correctAnswer
  res.json({
    code: 200,
    data: {
      score,
      analysis: content.hint
    }
  });
});

module.exports = router;
