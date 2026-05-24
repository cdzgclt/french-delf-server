const express = require('express');
const cors = require('cors');
const path = require('path');
const multer = require('multer');
const fs = require('fs');
const { initDb } = require('./db');

// 初始化数据库
initDb();

const app = express();
const PORT = process.env.PORT || 3000;

// 中间件
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件
app.use('/audio', express.static(path.join(__dirname, 'uploads/audio')));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/manage', express.static(path.join(__dirname, 'admin')));

// 音频上传配置
const audioDir = path.join(__dirname, 'uploads/audio');
if (!fs.existsSync(audioDir)) fs.mkdirSync(audioDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, audioDir),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname);
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`;
    cb(null, name);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 50 * 1024 * 1024 }, // 50MB
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('audio/') || ['.mp3', '.wav', '.ogg', '.m4a', '.aac'].includes(path.extname(file.originalname).toLowerCase())) {
      cb(null, true);
    } else {
      cb(new Error('仅支持音频文件: mp3, wav, ogg, m4a, aac'));
    }
  }
});

// POST /api/upload/audio 上传音频
app.post('/api/upload/audio', upload.single('audio'), (req, res) => {
  if (!req.file) return res.json({ code: 400, message: '未上传文件' });
  const audioUrl = `/audio/${req.file.filename}`;
  res.json({ code: 200, message: '上传成功', data: { url: audioUrl, filename: req.file.filename, size: req.file.size } });
});

// 路由
const authRoutes = require('./routes/auth');
const contentRoutes = require('./routes/content');
const adminRoutes = require('./routes/admin');
const orderRoutes = require('./routes/order');

app.use('/api/auth', authRoutes);
app.use('/api/contents', contentRoutes);
app.use('/api/admin', adminRoutes);
app.use('/api/orders', orderRoutes);

// 前台页面路由（单页应用）— SPA fallback：所有非API、非静态资源的GET请求返回 index.html
app.get('*', (req, res) => {
  // 如果请求路径以 /manage 开头，返回管理后台
  if (req.path.startsWith('/manage')) {
    return res.sendFile(path.join(__dirname, 'admin', 'index.html'));
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 全局错误处理
app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ code: 500, message: err.message || '服务器错误' });
});

app.listen(PORT, () => {
  console.log('');
  console.log('  ╔═══════════════════════════════════════════╗');
  console.log('  ║     法语通 · DELF 备考平台  服务已启动     ║');
  console.log(`  ║     访问地址: http://localhost:${PORT}        ║`);
  console.log('  ║     管理后台: http://localhost:' + PORT + '/manage   ║');
  console.log('  ╚═══════════════════════════════════════════╝');
  console.log('');
  console.log('  管理后台账号: admin / admin123');
  console.log('');
});
