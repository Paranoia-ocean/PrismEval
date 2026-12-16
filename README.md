---
title: PrismEval
emoji: 🔬
colorFrom: indigo
colorTo: cyan
sdk: docker
app_port: 7860
pinned: false
---

# PrismEval — LLM 评测与可观测平台

> **在线互动演示（GitHub Pages，免登录秒开）**：https://paranoia-ocean.github.io/PrismEval/

**PrismEval** 是一个面向大模型应用落地与评测工程的全栈式 **LLM 评测、实验对比与 Badcase 人机校准平台**（FastAPI + SQLite + SSE + React + TypeScript + Tailwind CSS + Recharts）。

它不仅能够在线发起多线程并发评测、流式追踪每一条模型 Trace，还内置了纯 Python 精确统计引擎（Wilson 95% 置信区间、McNemar 精确配对检验、卡方选项位置偏置审计、Cohen's $\kappa$ 与交互式混淆矩阵），完整打通 **「数据集导入 → Prompt 版本实验 → 实时流式评测 → A/B 统计检验 → LLM-as-a-Judge 自动归因 → 人工复核校准 → 导出 SFT/RAG 数据」** 的工程闭环。

---

## 核心功能模块

1. **总览观测台（Overview Observatory）**
   - 实时聚合全平台实验排行榜（准确率 + 95% Wilson CI、Macro-F1、指令遵循率、P50/P95 延迟、输出 Token 成本与选项偏置 $\chi^2$ 徽章）。
   - 分领域准确率分组柱状图 + **精度 vs 延迟-Token 帕累托前沿散点图**。
2. **在线评测运行器 & Prompt 工坊（Live Runner & Prompt Studio）**
   - 支持版本化管理 System/User Prompt 模板（`{{question}}`、`{{options}}`、`{{domain}}` 变量插值 + 自定义答案提取正则）。
   - 后台 `ThreadPoolExecutor` 并发评测 + 指数退避重试 + SQLite 逐条落盘断点持久化 + **SSE（Server-Sent Events）实时流式推送**每条 Trace 与实时准确率，支持运行中一键中止。
   - 内置**零成本确定性本地模拟器（Mock Engine）**，无 API Key 亦可秒级演示完整评测与 SSE 推送；同时完整兼容任意 OpenAI 协议接口（SiliconFlow / DeepSeek / OpenAI / Ollama）。
3. **A/B 实验对比与统计显著性检验（Compare & Diff）**
   - 任选两次实验执行精确双侧 **McNemar 配对检验**（统计 `A对B错` 退化数、`A错B对` 提升数、净变化 $\Delta$ 与精确 $p$-value）。
   - **选项位置偏置审计（$\chi^2$ 拟合优度检验）** 对比 A/B/C/D 预测分布与真实标签分布。
   - **Side-by-Side 逐题 Diff 检查器**：支持按「仅看提升」「仅看退化」「双错」及领域筛选，并排核查两次实验的完整思维链（CoT）推理过程、延迟与 Token 消耗。
4. **Badcase 归因与人机校准工作台（Badcase Studio）**
   - 一键批量调用 **LLM-as-a-Judge** 对错题进行 5 类标准错因归类（`KNOWLEDGE_GAP` / `CALC_ERROR` / `LOGIC_MISREAD` / `FORMAT_OR_CONTRADICTION` / `OTHER`）。
   - 支持键盘快捷键 **`1`–`5`** 极速人工复核与自动跳转下一题。
   - 实时计算 **Cohen's Kappa ($\kappa$)**、原始一致率与**可下钻点击的人机混淆矩阵**（点击任意单元格直接过滤对应分歧案例，例如一键定位裁判把“含否定词知识盲区”误判为“审题偏差”的案例）。
   - 支持导出 `JSONL` / `CSV` 校准结果，直接反哺 RAG 知识库建设或 SFT 微调集。
5. **评测数据集中心 & 模型服务配置（Datasets & Providers）**
   - 支持上传自定义 `.csv` / `.jsonl` / `.json` 题库，自动执行标准答案均匀性 $\chi^2$ 审计，提供题库搜索与分领域浏览。
   - 首次启动自动导入内置真实基准数据（`FinLLM-CMMLU-300` 4 组真实实验 1,200 条 Trace + 49 条人机双标 Badcase，外加 12 题快速演示集）。
   - API Key 仅后端落库并脱敏展示，支持一键连通性测试。

---

## 系统架构

```text
PrismEval/
├── start.bat                      # Windows 一键启动脚本（单进程托管前后端）
├── data/
│   └── prismeval.db               # SQLite (WAL 模式) 持久化存储
├── backend/
│   ├── app/
│   │   ├── main.py                # FastAPI REST + SSE 路由 & 静态 SPA 托管
│   │   ├── database.py            # SQLAlchemy 2.0 ORM（7 张核心业务表）
│   │   ├── eval_runner.py         # 多线程并发评测引擎 + SSE RunEventBroker
│   │   ├── judge_service.py       # LLM-as-a-Judge 自动归因与降级引擎
│   │   ├── stats_engine.py        # 纯 Python 精确统计引擎（Wilson/McNemar/Chi2/Kappa）
│   │   ├── seed_data.py           # 基准数据自动导入器与独立演示集
│   │   └── schemas.py             # Pydantic v2 请求/响应契约
│   └── tests/
│       └── test_prismeval.py      # 统计引擎单测 + 全链路 API 集成测试
└── frontend/
    └── src/
        ├── App.tsx                # 左侧导航观测台主框架
        ├── api.ts                 # 强类型 REST API 客户端
        └── pages/
            ├── OverviewPage.tsx   # 总览观测台与排行榜
            ├── RunnerPage.tsx     # 在线并发评测 SSE 控制台 & Prompt 工坊
            ├── ComparePage.tsx    # McNemar 检验 & Side-by-Side Diff
            ├── BadcasePage.tsx    # 交互式混淆矩阵 & 快捷键人工标注台
            ├── DatasetsPage.tsx   # 数据集上传与分布审计
            └── ProvidersPage.tsx  # OpenAI 兼容模型与连通性测试
```

---

## 快速启动

### 方式一：一键启动（推荐）
直接双击根目录的 `start.bat`，浏览器会自动打开 `http://127.0.0.1:8000`（FastAPI 单进程同时提供 API 与已构建的 React 前端页面）。

### 方式二：命令行启动
```powershell
# 启动后端（含已编译前端静态页）
cd backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000

# （可选）如需前端热更新开发模式
cd frontend
npm.cmd run dev
```

### 运行自动化测试
```powershell
cd backend
.\.venv\Scripts\pytest.exe -v
```

### 公网部署（Docker / Render / Hugging Face Spaces / 云服务器）
本项目已内置多阶段 `Dockerfile`、独立评测数据快照（`backend/seed_bundle/`）与公开演示安全模式（`PRISMEVAL_DEMO_MODE=true`），详细一键部署步骤请见 [DEPLOY.md](DEPLOY.md)。

