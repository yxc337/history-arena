# 部署上线说明（关机也能被其他设备访问）

## 为什么必须上云
本机隧道（localtunnel / cloudflared 等）只在本机开机、进程在线时有效；电脑关机或断网，链接立即失效。
要得到一台 24 小时在线、固定不变的公网网址，必须把后端部署到云服务器或托管平台。

本项目后端为 **FastAPI + WebSocket + SQLite**，前端 Three.js / 视频全部本地托管：
- ✅ 可放在支持 Python 长连接和 WebSocket 的托管平台 / VPS
- ❌ 不能放纯静态托管（Vercel、Netlify、GitHub Pages），也不适合 PythonAnywhere（无持久 WebSocket，PK 联机不可用）

## 可选方案对照

| 方案 | 在线方式 | WebSocket | 费用 | 说明 |
|---|---|---|---|---|
| Render 免费 Web Service | 空闲 15 分钟休眠，访问后冷启动约几十秒 | 支持 | 免费（每月 750 小时） | 固定 `xxx.onrender.com` 子域名；SQLite 为临时盘，重部署/重启后清库 |
| Koyeb 免费实例 | 常驻 1 个免费服务 | 支持 | 免费 | 免费档资源有限，适合演示；SQLite 临时盘 |
| Railway | 常驻 | 支持 | 试用额度，超出计费 | 不适合长期免费 |
| Fly.io | 常驻 | 支持 | 需绑卡，免费额度小 | 有部署门槛 |
| 轻量云服务器（阿里云 / 腾讯云 / 华为云学生机） | 24 小时在线，最稳定 | 支持 | 学生机约几十元/年 | 需 SSH，系统自带 systemd 常驻；数据持久化 |

> 免费托管的 SQLite 是临时磁盘：重新部署、实例重启后本地进度会重置；课程内容、题库、3D 资源都在代码包里，不受影响。需要持久保存学生成绩时，再接外部数据库或用云服务器。

## 已备好的部署文件
- `Dockerfile`：Python 3.12 镜像，启动 `uvicorn app.main:app --host 0.0.0.0 --port $PORT`
- `Procfile`：Heroku / Railway 类平台源码启动命令
- `.dockerignore`：排除 `data/ logs/ tools/ __pycache__/ .env`

## 部署步骤（以 Render / Koyeb 为例）
1. 把本项目代码推到一个 Git 仓库（GitHub / Gitee），或在平台选择「直接上传源码 / 打包文件」。
2. 新建 Web Service / 服务，连接仓库：
   - 运行环境：Docker（自动识别 `Dockerfile`）；或 Python，启动命令填：
     ```
     uvicorn app.main:app --host 0.0.0.0 --port $PORT
     ```
   - 构建命令留空；端口由平台注入 `$PORT`，不要写死 8000。
3. 环境变量（可选）：
   - `AI_TUTOR_BASE_URL` / `AI_TUTOR_MODEL` / `AI_TUTOR_API_KEY`：不填则 AI 导师走离线课程引擎，其余功能不受影响。
   - `ARENA_DB`：自定义 SQLite 路径，留空默认 `/app/data/arena.db`。
4. 部署完成后平台分配固定公网域名（如 `https://xxx.onrender.com`），直接在其他设备浏览器打开即可。

## 本地自检（上线前）
```bash
pip install -r requirements.txt
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
# 健康检查 http://127.0.0.1:8000/api/health
python scripts/smoke_test.py
```

## 云服务器（VPS）方式
1. 安装 Python 3.11+，上传代码，`pip install -r requirements.txt`。
2. 用 systemd 常驻：`ExecStart=uvicorn app.main:app --host 0.0.0.0 --port 8000`，前面用 Nginx 反代 80/443。
3. 安全组放行 80 / 443；域名解析到服务器公网 IP。
