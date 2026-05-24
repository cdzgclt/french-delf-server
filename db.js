const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, 'delf.db');

let db;

function getDb() {
  if (!db) {
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

/**
 * 数据库迁移：检测列是否存在，不存在则 ALTER TABLE ADD COLUMN
 */
function migrateDb(db) {
  // --- users 表新增列 ---
  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  const userColNames = userColumns.map(c => c.name);

  if (!userColNames.includes('purchased_levels')) {
    db.exec("ALTER TABLE users ADD COLUMN purchased_levels TEXT DEFAULT ''");
    console.log('✅ 迁移: users 表新增 purchased_levels 列');
  }
  if (!userColNames.includes('current_token')) {
    db.exec("ALTER TABLE users ADD COLUMN current_token TEXT DEFAULT ''");
    console.log('✅ 迁移: users 表新增 current_token 列');
  }

  // --- contents 表新增列 ---
  const contentColumns = db.prepare('PRAGMA table_info(contents)').all();
  const contentColNames = contentColumns.map(c => c.name);

  const contentNewCols = [
    { name: 'level', sql: "ALTER TABLE contents ADD COLUMN level TEXT DEFAULT '初级'" },
    { name: 'suite_number', sql: 'ALTER TABLE contents ADD COLUMN suite_number INTEGER DEFAULT 1' },
    { name: 'material_text', sql: "ALTER TABLE contents ADD COLUMN material_text TEXT DEFAULT ''" },
    { name: 'questions_json', sql: "ALTER TABLE contents ADD COLUMN questions_json TEXT DEFAULT ''" },
    { name: 'oral_ai_template', sql: "ALTER TABLE contents ADD COLUMN oral_ai_template TEXT DEFAULT ''" },
    { name: 'is_free', sql: 'ALTER TABLE contents ADD COLUMN is_free INTEGER DEFAULT 0' },
  ];

  for (const col of contentNewCols) {
    if (!contentColNames.includes(col.name)) {
      db.exec(col.sql);
      console.log(`✅ 迁移: contents 表新增 ${col.name} 列`);
    }
  }

  // --- activation_codes 表新增列 ---
  const codeColumns = db.prepare('PRAGMA table_info(activation_codes)').all();
  const codeColNames = codeColumns.map(c => c.name);

  if (!codeColNames.includes('created_by')) {
    db.exec('ALTER TABLE activation_codes ADD COLUMN created_by INTEGER NOT NULL DEFAULT 0');
    console.log('✅ 迁移: activation_codes 表新增 created_by 列');
  }

  // --- admins 表新增列 ---
  const adminColumns = db.prepare('PRAGMA table_info(admins)').all();
  const adminColNames = adminColumns.map(c => c.name);

  if (!adminColNames.includes('role')) {
    db.exec("ALTER TABLE admins ADD COLUMN role TEXT NOT NULL DEFAULT 'admin'");
    console.log('✅ 迁移: admins 表新增 role 列');
  }
  if (!adminColNames.includes('is_active')) {
    db.exec('ALTER TABLE admins ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1');
    console.log('✅ 迁移: admins 表新增 is_active 列');
  }
  if (!adminColNames.includes('nickname')) {
    db.exec("ALTER TABLE admins ADD COLUMN nickname TEXT NOT NULL DEFAULT ''");
    console.log('✅ 迁移: admins 表新增 nickname 列');
  }
}

function initDb() {
  const db = getDb();

  // 用户表
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL DEFAULT '',
      nickname TEXT NOT NULL DEFAULT '',
      email TEXT DEFAULT '',
      phone TEXT DEFAULT '',
      is_activated INTEGER DEFAULT 0,
      activated_at TEXT,
      activated_code TEXT,
      level TEXT DEFAULT 'B2',
      created_at TEXT DEFAULT (datetime('now')),
      last_active_at TEXT DEFAULT (datetime('now')),
      purchased_levels TEXT DEFAULT '',
      current_token TEXT DEFAULT ''
    )
  `);

  // 题目内容表
  db.exec(`
    CREATE TABLE IF NOT EXISTS contents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      module TEXT NOT NULL,
      title TEXT NOT NULL,
      difficulty TEXT DEFAULT 'medium',
      content_type TEXT DEFAULT 'reading',
      body TEXT DEFAULT '',
      question TEXT DEFAULT '',
      answer TEXT DEFAULT '',
      audio_url TEXT DEFAULT '',
      audio_filename TEXT DEFAULT '',
      duration INTEGER DEFAULT 0,
      keywords TEXT DEFAULT '',
      tags TEXT DEFAULT '',
      hint TEXT DEFAULT '',
      is_published INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now')),
      level TEXT DEFAULT '初级',
      suite_number INTEGER DEFAULT 1,
      material_text TEXT DEFAULT '',
      questions_json TEXT DEFAULT '',
      oral_ai_template TEXT DEFAULT '',
      is_free INTEGER DEFAULT 0
    )
  `);

  // 做题记录表
  db.exec(`
    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      content_id INTEGER NOT NULL,
      module TEXT NOT NULL,
      user_answer TEXT DEFAULT '',
      score INTEGER DEFAULT 0,
      time_spent INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (content_id) REFERENCES contents(id)
    )
  `);

  // 激活码表（永久有效，一次性使用，记录生成者）
  db.exec(`
    CREATE TABLE IF NOT EXISTS activation_codes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT UNIQUE NOT NULL,
      level TEXT NOT NULL,
      is_used INTEGER DEFAULT 0,
      used_by INTEGER,
      used_at TEXT,
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (used_by) REFERENCES users(id),
      FOREIGN KEY (created_by) REFERENCES admins(id)
    )
  `);

  // 订单表
  db.exec(`
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL,
      level TEXT NOT NULL,
      amount REAL NOT NULL,
      status TEXT DEFAULT 'pending',
      pay_url TEXT DEFAULT '',
      pay_qr TEXT DEFAULT '',
      paid_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id)
    )
  `);

  // 管理员表
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      nickname TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'admin',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    )
  `);

  // 操作日志表
  db.exec(`
    CREATE TABLE IF NOT EXISTS admin_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id INTEGER NOT NULL,
      admin_username TEXT NOT NULL,
      action TEXT NOT NULL,
      target_type TEXT DEFAULT '',
      target_id TEXT DEFAULT '',
      detail TEXT DEFAULT '',
      ip TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (admin_id) REFERENCES admins(id)
    )
  `);

  // 系统设置表
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )
  `);

  // 执行迁移（为已有数据库补充新列）
  migrateDb(db);

  // 初始化管理员账号
  const adminExists = db.prepare('SELECT COUNT(*) as cnt FROM admins WHERE username = ?').get('admin');
  if (adminExists.cnt === 0) {
    const bcrypt = require('bcryptjs');
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare('INSERT INTO admins (username, password, nickname, role) VALUES (?, ?, ?, ?)').run('admin', hash, '超级管理员', 'superadmin');
    console.log('✅ 管理员账号已创建: admin / admin123');
  } else {
    // 已有admin账号，确保其role为superadmin
    const adminRow = db.prepare('SELECT role FROM admins WHERE username = ?').get('admin');
    if (adminRow && adminRow.role !== 'superadmin') {
      db.prepare("UPDATE admins SET role = 'superadmin' WHERE username = ?").run('admin');
      console.log('✅ 已将 admin 账号升级为 superadmin');
    }
  }

  // 初始化默认激活码（演示用）
  const codesExist = db.prepare('SELECT COUNT(*) as cnt FROM activation_codes').get();
  if (codesExist.cnt === 0) {
    const defaultCodes = [
      { code: 'DELF2026初级', level: '初级' },
      { code: 'DELF2026中级', level: '中级' },
      { code: 'DELF2026高级', level: '高级' },
    ];
    const insertCode = db.prepare('INSERT INTO activation_codes (code, level, created_by) VALUES (?, ?, ?)');
    for (const c of defaultCodes) insertCode.run(c.code, c.level, 1);
    console.log('✅ 默认激活码已创建');
  }

  // 初始化系统设置
  const settingsExist = db.prepare('SELECT COUNT(*) as cnt FROM settings').get();
  if (settingsExist.cnt === 0) {
    const defaultSettings = {
      platform_name: '法语通 · DELF 备考平台',
      price_初级: '99',
      price_中级: '149',
      price_高级: '199',
      currency: 'CNY',
    };
    const insertSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    for (const [k, v] of Object.entries(defaultSettings)) insertSetting.run(k, v);
    console.log('✅ 系统设置已初始化');
  }

  // 插入演示题目数据（如果表为空）
  const contentCount = db.prepare('SELECT COUNT(*) as cnt FROM contents').get();
  if (contentCount.cnt === 0) {
    insertDemoContent(db);
  }

  console.log('✅ 数据库初始化完成');
}

function insertDemoContent(db) {
  const demoContents = [
    // 听力
    {
      module: 'listening', title: '听力理解 ①：日常对话',
      difficulty: 'medium', content_type: 'listening',
      body: '你将听到一段关于预约医生的对话。请根据录音选择正确答案。',
      question: '1. 医生建议患者什么时候来就诊？\nA. 周二上午\nB. 周三下午\nC. 周四上午\n\n2. 患者需要准备什么？\nA. 以前的检查报告\nB. 身份证件\nC. 保险卡',
      answer: '1.C\n2.A',
      keywords: 'rendez-vous,médecin,consultation',
      sort_order: 1,
      level: '初级',
      suite_number: 1,
      is_free: 1,
    },
    {
      module: 'listening', title: '听力理解 ②：新闻报道',
      difficulty: 'hard', content_type: 'listening',
      body: '你将听到一段法国国际广播的新闻报道。请仔细聆听并回答问题。',
      question: '1. 新闻报道的主题是什么？\nA. 经济\nB. 文化\nC. 环境\n\n2. 提到的关键数据是什么？\nA. 5%\nB. 12%\nC. 20%',
      answer: '1.C\n2.B',
      keywords: 'écologie,climat,émission',
      sort_order: 2,
      level: '初级',
      suite_number: 2,
      is_free: 0,
    },
    {
      module: 'listening', title: '听力理解 ③：电话留言',
      difficulty: 'easy', content_type: 'listening',
      body: '你将听到一段电话留言。请根据录音判断下列句子是否正确。',
      question: '1. 来电者是女士。\n2. 对方要求回电话。\n3. 约定时间是周五下午。',
      answer: '1.Faux\n2.Vrai\n3.Faux',
      keywords: 'téléphone,message,rappeler',
      sort_order: 3,
      level: '初级',
      suite_number: 3,
      is_free: 0,
    },
    // 口语
    {
      module: 'speaking', title: '口语表达 ①：自我介绍',
      difficulty: 'easy', content_type: 'speaking',
      body: '请用约2分钟时间做一个自我介绍，包括：\n- 你的职业或学习背景\n- 学习法语的原因\n- 对DELF考试的期望',
      question: '评分标准：\n① 发音清晰度\n② 词汇丰富度\n③ 语法准确性\n④ 表达的连贯性\n\n请自行录音练习，并对照参考答案进行自我评估。',
      answer: '【参考答案】\nBonjour, je m\'appelle... Je suis étudiant en économie à l\'Université de Paris. J\'apprends le français depuis deux ans parce que je souhaite travailler dans une entreprise française après mes études. Je passe le DELF B2 pour valider mon niveau de français. J\'espère obtenir ce diplôme avant la fin de l\'année.',
      keywords: '自我介绍,parler,expression orale',
      sort_order: 1,
      level: '初级',
      suite_number: 4,
      is_free: 0,
    },
    {
      module: 'speaking', title: '口语表达 ②：观点陈述',
      difficulty: 'medium', content_type: 'speaking',
      body: '请阅读以下话题，准备2分钟后进行1分30秒的观点陈述。\n\n话题：Les réseaux sociaux ont-ils amélioré la communication entre les gens ?',
      question: '评分标准：\n① 论点清晰度\n② 论据相关性\n③ 表达流畅度\n④ 词汇与语法',
      answer: '【参考答案思路】\n我认为社交网络总体上改善了人们的沟通方式。\n\n论点1：打破了地理限制，可以随时与远方的亲友联系。\n论点2：为共同兴趣的人提供了交流平台。\n然而，也要承认过度使用带来了一些负面影响。\n\n结论：关键在于合理使用。',
      keywords: '观点陈述,argumenter,débattre',
      sort_order: 2,
      level: '初级',
      suite_number: 5,
      is_free: 0,
    },
    // 阅读
    {
      module: 'reading', title: '阅读理解 ①：议论文',
      difficulty: 'medium', content_type: 'reading',
      body: '以下文章节选自法国报刊。请仔细阅读并回答问题。\n\nL\'intelligence artificielle transforme profondément notre vie quotidienne. Dans le domaine de la santé, elle permet des diagnostics plus précoces et plus précis. Dans l\'éducation, elle offre des possibilités d\'apprentissage personnalisées. Cependant, cette révolution technologique soulève aussi des questions éthiques importantes : la protection des données personnelles, l\'emploi et l\'inégalité d\'accès à ces nouvelles technologies.',
      question: '1. 文章主要讨论什么主题？\nA. 人工智能在医学领域的应用\nB. 人工智能对社会的影响\nC. 人工智能的教育功能\n\n2. 文章对人工智能持什么态度？\nA. 完全肯定\nB. 完全否定\nC. 客观中立，指出利弊\n\n3. 文章提到的伦理问题包括：\nA. 数据保护、就业、获取不平等\nB. 隐私、技术成本、法律责任\nC. 教育公平、资源分配、就业',
      answer: '1.B\n2.C\n3.A',
      keywords: 'intelligence artificielle,société,éthique',
      sort_order: 1,
      level: '初级',
      suite_number: 6,
      is_free: 0,
    },
    {
      module: 'reading', title: '阅读理解 ②：广告与通知',
      difficulty: 'easy', content_type: 'reading',
      body: '以下是一则法国文化中心的活动通知。\n\n---公告---\nLe Centre Culturel Français organise une soirée cinéma le 15 juin à 19h00.\nFilm : "La Vie en Rose"\nLieu : Salle de spectacle, 25 avenue des Champs-Élysées, Paris\nEntrée libre sur réservation.\nRéservation : cinema@ccfparis.fr\nTéléphone : 01 23 45 67 89',
      question: '1. 这是一个什么活动？\nA. 音乐会\nB. 电影晚会\nC. 展览\n\n2. 门票价格是多少？\nA. 10欧元\nB. 免费\nC. 未提及\n\n3. 如何预约？\nA. 电话预约\nB. 邮件预约\nC. 现场预约',
      answer: '1.B\n2.B\n3.B',
      keywords: 'événement,culture,cinema',
      sort_order: 2,
      level: '初级',
      suite_number: 7,
      is_free: 0,
    },
    // 写作
    {
      module: 'writing', title: '写作训练 ①：邮件写作',
      difficulty: 'medium', content_type: 'writing',
      body: '任务：你是法国一家公司的实习生，需要给上司写一封邮件。\n\n情况：原定于本周五的部门会议因故取消，你需要通知团队成员会议改期。\n\n要求：\n- 使用正式的法语邮件格式\n- 说明会议取消的原因\n- 提供新的会议时间\n- 字数：80-100词',
      question: '邮件要素：\n① 称呼（Madame / Monsieur）\n② 说明会议取消\n③ 解释原因\n④ 提供新时间\n⑤ 结束语与署名',
      answer: '【参考答案】\n\nObjet : Changement de date de la réunion de département\n\nMadame, Monsieur,\n\nJe vous informe que la réunion de département prévue ce vendredi 15 juin est annulée. En effet, M. Dupont sera en déplacement professionnel à Lyon.\n\nLa nouvelle réunion est reprogrammée au mardi 18 juin à 14h00 dans la même salle de conférence.\n\nJe vous prie de bien vouloir confirmer votre présence.\n\nCordialement,\n[Votre nom]\nStage - Département Marketing',
      keywords: '邮件,formal,lettre professionnelle',
      sort_order: 1,
      level: '初级',
      suite_number: 8,
      is_free: 0,
    },
    {
      module: 'writing', title: '写作训练 ②：议论文',
      difficulty: 'hard', content_type: 'writing',
      body: '任务：写一篇关于以下话题的议论文。\n\n话题：Dans quelle mesure les avantages du télétravail compensent-ils ses inconvénients ?\n（远程工作的优势在多大程度上弥补了其缺点？）\n\n要求：\n- 引入话题，提出你的立场\n- 提供至少2个论据支持你的观点\n- 适当反驳对立观点\n- 字数：120-150词',
      question: '结构提示：\n① 开篇（介绍背景，提出立场）\n② 正文（论据1、论据2）\n③ 反论与反驳\n④ 结论',
      answer: '【参考答案】\n\nIntroduction :\nLe télétravail s\'est considérablement développé ces dernières années. À mon avis, ses avantages surpassent nettement ses inconvénients, même si algunos défis persistent.\n\nDéveloppement :\nTout d\'abord, le télétravail permet une meilleure gestion du temps. Les employés n\'ont plus besoin de perdre des heures dans les transports en commun. Cela réduit le stress et améliore la qualité de vie.\n\nEnsuite, il offre une plus grande flexibilité. Les salariés peuvent organiser leur journée de travail selon leurs besoins personnels, ce qui augmente la productivité.\n\nCependant, le travail à distance présente aussi des inconvénients. La solitude et le manque d\'interaction sociale peuvent affecter le bien-être des employés.\n\nConclusion :\nEn définitive, je pense que les avantages du télétravail l\'emportent sur ses inconvénients, à condition que l\'entreprise mette en place des mesures pour maintenir le lien social entre collègues.',
      keywords: '议论文,télétravail,avantages,inconvénients',
      sort_order: 2,
      level: '初级',
      suite_number: 9,
      is_free: 0,
    },
  ];

  const insert = db.prepare(`
    INSERT INTO contents (module, title, difficulty, content_type, body, question, answer, keywords, sort_order, level, suite_number, is_free)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const c of demoContents) {
    insert.run(c.module, c.title, c.difficulty, c.content_type, c.body, c.question, c.answer, c.keywords, c.sort_order, c.level, c.suite_number, c.is_free);
  }

  console.log(`✅ 已插入 ${demoContents.length} 道演示题目`);
}

module.exports = { getDb, initDb };
