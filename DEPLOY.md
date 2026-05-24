# 法语通 · DELF B2+ 专项备考平台 - 部署指南

## 文件清单

```
french_delf_server/
├── server.js            主入口（Express服务器）
├── package.json         依赖配置
├── db.js                数据库初始化+迁移（首次运行自动建表）
├── DEPLOY.md            本文件
├── routes/
│   ├── auth.js          用户认证（注册/登录/激活码/修改密码）
│   ├── content.js       题目接口（列表/详情/答案/提交/评分）
│   ├── admin.js         管理后台（题目CRUD/用户管理/激活码/订单/日志/管理员管理）
│   └── order.js         订单接口（下单/支付/价格查询）
├── middleware/
│   └── auth.js          JWT验证+单设备挤退+管理员权限
├── public/              学生端页面（Vue3构建产物）
├── admin/               管理后台页面（Vue3构建产物）
└── uploads/audio/       音频存储目录
```

> 注意：`delf.db` 数据库文件在首次运行时自动创建，无需手动创建。

## 腾讯云 Linux 部署步骤

### 1. 安装 Node.js 20+

```bash
# Ubuntu/Debian
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# CentOS
curl -fsSL https://rpm.nodesource.com/setup_20.x | sudo bash -
sudo yum install -y nodejs

# 验证
node -v   # 应显示 v20.x.x
npm -v
```

### 2. 上传并解压

```bash
# 将 french_delf_server.tar.gz 上传到服务器
# 方式1: scp
scp french_delf_server.tar.gz ubuntu@你的服务器IP:/home/ubuntu/

# 方式2: 在服务器上用宝塔面板上传

# 解压
cd /home/ubuntu/
tar -xzf french_delf_server.tar.gz
cd french_delf_server

# 安装依赖（better-sqlite3 需要编译环境）
sudo apt-get install -y build-essential python3
npm install --production
```

### 3. 启动服务

```bash
# 测试启动
node server.js
# 看到 "服务器运行在端口 3000" 即成功，Ctrl+C 停止

# 后台运行（推荐用 PM2）
npm install -g pm2
pm2 start server.js --name delf-app
pm2 save
pm2 startup   # 设置开机自启

# 常用 PM2 命令
pm2 status           # 查看运行状态
pm2 logs delf-app    # 查看日志
pm2 restart delf-app # 重启
pm2 stop delf-app    # 停止
```

### 4. 开放端口

在腾讯云控制台 → 安全组 → 添加入站规则：
- 端口：3000
- 来源：0.0.0.0/0

### 5. 访问地址

- 学生端：`http://你的服务器IP:3000/`
- 管理后台：`http://你的服务器IP:3000/manage/`

### 6. 配置 Nginx 反向代理（可选，推荐绑定域名时使用）

```nginx
server {
    listen 80;
    server_name your-domain.com;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    }

    # 音频文件直接由Nginx处理，性能更好
    location /audio/ {
        alias /home/ubuntu/french_delf_server/uploads/audio/;
        expires 30d;
    }
}
```

### 7. HTTPS 配置（推荐）

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```

## 初始账号

| 角色 | 用户名 | 密码 | 角色 |
|------|--------|------|------|
| 超级管理员 | admin | admin123 | superadmin |

> 首次登录后请立即修改密码！

## 演示激活码

| 激活码 | 适用等级 |
|--------|----------|
| DELF2026初级 | 初级（¥99） |
| DELF2026中级 | 中级（¥149） |
| DELF2026高级 | 高级（¥199） |

## 等级体系

- **初级**（¥99）：初级题目
- **中级**（¥149）：初级+中级题目
- **高级**（¥199）：初级+中级+高级全部题目（推荐）

> 等级向下兼容：开通高级自动拥有初+中+高所有题目

## 功能说明

### 学生端
- 注册/登录（JWT + 单设备挤退）
- 题目练习：选择题（逐题显示）、判断题、问答题
- 付费流程：下单→模拟支付→激活账号
- 激活码兑换
- 修改密码

### 管理后台
- 数据看板（DAU图表/用户统计/收入统计）
- 题目管理（粘贴模式/JSON模式，支持选择题/判断题/问答题）
- 用户管理
- 激活码管理（批量生成/永久有效/一次性使用/追踪生成者和使用者）
- 订单管理
- 管理员管理（创建/禁用/启用/重置密码，superadmin和admin角色）
- 操作日志（记录所有管理员操作）
- 系统设置

## 音频上传

1. 登录管理后台 → 题目管理 → 编辑题目时上传音频
2. 音频文件存储在 `uploads/audio/` 目录
3. 确保目录有写权限：`chmod -R 755 uploads/`

## 数据库

- 类型：SQLite（delf.db，首次运行自动创建）
- 位置：`/home/ubuntu/french_delf_server/delf.db`
- 自动迁移：新增字段会在启动时自动检测并添加，无需手动操作

## 数据备份

```bash
# 备份数据库
cp delf.db delf.db.bak.$(date +%Y%m%d)

# 定时备份（crontab -e）
0 2 * * * cp /home/ubuntu/french_delf_server/delf.db /home/ubuntu/backup/delf.db.$(date +\%Y\%m\%d)
```

## 常见问题

**Q: npm install 报错 better-sqlite3 编译失败？**
```bash
sudo apt-get install -y build-essential python3 make g++
npm install --production
```

**Q: 端口被占用？**
```bash
lsof -i :3000
kill -9 <PID>
```

**Q: 数据库迁移？**
重启服务即可，db.js 会自动检测并添加缺失的字段。
