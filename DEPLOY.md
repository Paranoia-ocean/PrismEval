# PrismEval 公网部署指南（适合写进简历，24 小时在线展示）

PrismEval 已内置**多阶段 `Dockerfile`**、**独立打包的 300 题金融评测基准与 1,200 条真实 Trace（`backend/seed_bundle/`）** 以及 **公开演示安全模式（`PRISMEVAL_DEMO_MODE=true`）**，推送到公网后无需配置任何 API Key，面试官打开链接即可直接体验全部交互功能（在线 Mock SSE 流式评测、McNemar 显著性检验、Badcase 混淆矩阵下钻与快捷键人工校准），同时自动锁定基准数据防误删、禁用外部 SSRF 探活。

---

## 推荐方式一：Render 免费部署（GitHub 一键上线，无需改任何文件）

适合已使用 GitHub 的同学，部署完会获得固定 HTTPS 域名（如 `https://prismeval.onrender.com`）：

1. 在本地初始化并推送 `PrismEval` 文件夹到你的 GitHub 仓库（公开或私有均可）：
   ```powershell
   cd "E:\Vibe Coding项目\Gemini\PrismEval"
   git init
   git add .
   git commit -m "feat: initial PrismEval platform with Docker & demo mode"
   git branch -M main
   git remote add origin https://github.com/<你的用户名>/PrismEval.git
   git push -u origin main
   ```
2. 打开 [Render 控制台](https://dashboard.render.com/)，使用 GitHub 登录。
3. 点击右上角 **New +** → 选择 **Blueprint**（或 **Web Service**）。
4. 选中你的 `PrismEval` 仓库，Render 会自动识别根目录的 `render.yaml` 和 `Dockerfile`（默认配置 Singapore 区域、Free 套餐、`PRISMEVAL_DEMO_MODE=true`）。
5. 点击 **Apply / Deploy**，等待约 3~5 分钟自动构建完成，即可拿到永久可分享的 `https://xxx.onrender.com` 链接。

> **提示**：Render 免费实例在 15 分钟无人访问后会休眠，下次打开需等待约 30 秒冷启动。

---

## 推荐方式二：Hugging Face Spaces 免费 Docker 部署（2 核 16G，免费不绑卡）

Hugging Face Spaces 免费提供 2 vCPU / 16GB RAM 容器，非常适合长期挂在简历上：

1. 注册/登录 [Hugging Face](https://huggingface.co/)，点击右上角头像 → **New Space**。
2. 填写 Space 名称（如 `PrismEval`），Space SDK 选择 **Docker** → 模板选 **Blank** → 硬件选 **CPU basic (Free)** → 点击 **Create Space**。
3. 把 `PrismEval` 推送到该 Space 仓库（或在页面 Files 中上传，也可以用 Git 推送）：
   ```powershell
   cd "E:\Vibe Coding项目\Gemini\PrismEval"
   git remote add hf https://huggingface.co/spaces/<你的HF用户名>/PrismEval
   git push hf main
   ```
4. 在 Hugging Face Space 的 `README.md` 最顶部添加以下 YAML 声明（让 HF 识别 `7860` 端口的 Docker 应用）：
   ```yaml
   ---
   title: PrismEval
   emoji: 🔬
   colorFrom: indigo
   colorTo: cyan
   sdk: docker
   app_port: 7860
   pinned: false
   ---
   ```
5. 保存后 HF 会自动执行 `Dockerfile` 构建，构建完毕即获得永久访问地址：`https://huggingface.co/spaces/<你的HF用户名>/PrismEval`（直连全屏地址：`https://<你的HF用户名>-prismeval.hf.space`）。

---

## 推荐方式三：国内云服务器 / VPS 部署（国内访问最快、零冷启动）

如果你有阿里云 / 腾讯云轻量应用服务器（安装好 Docker 与 Docker Compose）：

```bash
git clone https://github.com/<你的用户名>/PrismEval.git
cd PrismEval
docker compose up -d --build
```

启动后访问 `http://<服务器公网IP>:8000` 即可（记得在云厂商安全组放行 `8000` 端口；建议配合 Nginx / Caddy 配置 HTTPS 域名）。

---

## 环境变量说明

| 变量名 | 默认值（Docker 内） | 说明 |
| :--- | :--- | :--- |
| `PORT` | `7860` | 服务监听端口（Render / Railway 会自动注入覆盖） |
| `PRISMEVAL_DEMO_MODE` | `true` | `true` 时启用公开演示安全模式：锁定基准数据防删除、禁止修改外部 API、限制单次在线评测最多 60 题 |
| `PRISMEVAL_DB_PATH` | `/app/data/prismeval.db` | SQLite 持久化路径 |
| `PRISMEVAL_DEFAULT_BASE_URL` | `https://api.siliconflow.cn/v1` | 私有部署关闭 Demo 模式时的默认 OpenAI 兼容接口 |
| `PRISMEVAL_DEFAULT_API_KEY` | *(空)* | 私有部署时的默认 API Key（请勿提交到 Git） |
