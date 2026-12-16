from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import (
    DEFAULT_API_KEY,
    DEFAULT_BASE_URL,
    DEFAULT_JUDGE_MODEL,
    DEFAULT_MODEL,
    PROJECT_ROOT,
    SEED_BUNDLE_DIR,
)
from .database import (
    BadcaseAudit,
    Dataset,
    DatasetItem,
    EvalRun,
    EvalTrace,
    PromptTemplate,
    ProviderConfig,
)

SIBLING_BENCHMARK_DIR = PROJECT_ROOT.parent / "FinLLM-Eval-Benchmark"

DEFAULT_PROMPTS = [
    {
        "name": "金融问答 Zero-Shot 简洁版",
        "version": "v1.0",
        "strategy": "zero_shot",
        "system_prompt": "你是一位严谨的金融与经管考试专家。请直接输出唯一正确的选项字母（A/B/C/D），不要输出任何额外解释。",
        "user_template": "【领域】{{domain}}\n【题目】{{question}}\n\n{{options}}\n\n请直接输出正确选项字母：",
        "answer_regex": r"^\s*([ABCD])(?:\s|[.,。]|$)|(?:最终答案|答案)\s*[:：]?\s*([ABCD])",
        "description": "极低延迟与极低 Token 消耗，适用于概念记忆与常规分类题。",
    },
    {
        "name": "金融问答 CoT 分步推理版",
        "version": "v1.0",
        "strategy": "cot",
        "system_prompt": "你是一位严谨的金融、精算与会计专家。请先分步推导并逐一核对 A/B/C/D 四个选项，最后另起一行严格按“最终答案：X”格式输出结论。",
        "user_template": "【领域】{{domain}}\n【题目】{{question}}\n\n{{options}}\n\n请先分步分析，再在末尾给出“最终答案：X”：",
        "answer_regex": r"(?:最终答案|答案|Answer)\s*[:：]?\s*\*{0,2}([ABCD])\*{0,2}",
        "description": "面向精算、会计等定量计算题的思维链策略，可显著消除选项位置偏置。",
    },
    {
        "name": "CoT 审题强化版（否定词高亮 + 防截断）",
        "version": "v2.0",
        "strategy": "cot_v2",
        "system_prompt": "你是资深金融合规与精算专家。解题规则：1) 先检查题干是否含“不正确/不属于/除外”等否定词；2) 简洁列出关键公式或条款依据（控制在180字内防止截断）；3) 末尾必须输出“最终答案：X”。",
        "user_template": "【领域】{{domain}}\n【题干】{{question}}\n\n【选项】\n{{options}}\n\n请按规则简洁推理，并以“最终答案：X”收尾：",
        "answer_regex": r"(?:最终答案|答案|Answer)\s*[:：]?\s*\*{0,2}([ABCD])\*{0,2}",
        "description": "基于 Badcase 归因分析迭代的 v2 Prompt，针对否定词误判与长推理截断定向优化。",
    },
]

FALLBACK_DEMO_ITEMS = [
    ("DEMO_001", "专业会计", "下列经济业务能引起资产与收入同时变动的是", {"A": "从银行借款存入银行", "B": "预付货款", "C": "赊销商品", "D": "从银行提取现金"}, "C"),
    ("DEMO_002", "专业会计", "填制记账凭证时，下列做法中不正确的是", {"A": "一个月内的记账凭证连续编号", "B": "编制多借一贷的会计分录", "C": "编制更正错误的记账凭证未附原始凭证", "D": "从银行提取现金，填制现金收款凭证"}, "D"),
    ("DEMO_003", "精算与概率统计", "某险种年度索赔次数服从均值 λ=2 的泊松分布，则全年零索赔的概率为", {"A": "e^-2", "B": "2e^-2", "C": "1 - e^-2", "D": "0.5"}, "A"),
    ("DEMO_004", "精算与概率统计", "若随机变量 X 与 Y 相互独立且方差均为 4，则 Var(2X - Y) 等于", {"A": "12", "B": "16", "C": "20", "D": "4"}, "C"),
    ("DEMO_005", "经济学", "在完全竞争市场长期均衡状态下，典型企业的经济利润为", {"A": "大于零", "B": "等于零", "C": "小于零", "D": "不确定"}, "B"),
    ("DEMO_006", "经济学", "当央行在公开市场卖出政府债券时，短期内通常会导致", {"A": "货币供给增加、利率下降", "B": "货币供给减少、利率上升", "C": "货币供给增加、利率上升", "D": "货币供给减少、利率下降"}, "B"),
    ("DEMO_007", "商业伦理与合规", "金融机构反洗钱客户尽职调查的核心原则不包括", {"A": "了解你的客户(KYC)", "B": "风险为本方法", "C": "优先追求短期佣金最大化", "D": "持续监控可疑交易"}, "C"),
    ("DEMO_008", "商业伦理与合规", "上市公司内幕信息知情人在信息公开前买卖股票，违反了", {"A": "信息公平披露与禁止内幕交易义务", "B": "广告宣传规范", "C": "劳动合同法", "D": "消费者权益保护法"}, "A"),
    ("DEMO_009", "市场营销与商业分析", "某商品进货成本 50 元，零售价 80 元，按零售价计算的加成率（毛利率）为", {"A": "60.0%", "B": "37.5%", "C": "62.5%", "D": "40.0%"}, "B"),
    ("DEMO_010", "市场营销与商业分析", "在用户留存漏斗分析中，衡量长期产品黏性最核心的指标通常是", {"A": "首日点击率", "B": "30日/90日队列留存率(Cohort Retention)", "C": "单次曝光成本", "D": "页面加载字数"}, "B"),
    ("DEMO_011", "专业会计", "按用途和结构分类，“在途物资”账户属于", {"A": "调整账户", "B": "资产账户", "C": "成本计算账户", "D": "盘存账户"}, "C"),
    ("DEMO_012", "精算与概率统计", "在假设检验中，显著性水平 α 表示", {"A": "原假设为真时拒绝原假设的概率", "B": "原假设为假时接受原假设的概率", "C": "统计功效", "D": "样本方差"}, "A"),
]


def _seed_providers_and_prompts(db: Session) -> tuple[dict[str, ProviderConfig], dict[str, PromptTemplate]]:
    providers_by_type: dict[str, ProviderConfig] = {}
    existing_providers = list(db.scalars(select(ProviderConfig)).all())
    if not existing_providers:
        mock_provider = ProviderConfig(
            name="PrismEval 本地演示引擎 (Mock)",
            provider_type="mock",
            base_url="mock://local-simulator",
            api_key="",
            default_model="Qwen/Qwen2.5-7B-Instruct",
            judge_model="Qwen/Qwen2.5-32B-Instruct",
            is_default=not bool(DEFAULT_API_KEY),
        )
        sf_provider = ProviderConfig(
            name="SiliconFlow (OpenAI 兼容)",
            provider_type="openai_compatible",
            base_url=DEFAULT_BASE_URL,
            api_key=DEFAULT_API_KEY,
            default_model=DEFAULT_MODEL,
            judge_model=DEFAULT_JUDGE_MODEL,
            is_default=bool(DEFAULT_API_KEY),
        )
        db.add_all([mock_provider, sf_provider])
        db.commit()
        existing_providers = [mock_provider, sf_provider]

    for p in existing_providers:
        providers_by_type[p.provider_type] = p

    prompts_by_strategy: dict[str, PromptTemplate] = {}
    existing_prompts = list(db.scalars(select(PromptTemplate)).all())
    if not existing_prompts:
        for cfg in DEFAULT_PROMPTS:
            tpl = PromptTemplate(**cfg)
            db.add(tpl)
        db.commit()
        existing_prompts = list(db.scalars(select(PromptTemplate)).all())

    for pt in existing_prompts:
        prompts_by_strategy[pt.strategy] = pt

    return providers_by_type, prompts_by_strategy


def _resolve_seed_paths() -> tuple[Path | None, Path | None]:
    """Locate benchmark seed files from self-contained seed_bundle/ first, then sibling repo."""
    bundled_ds = SEED_BUNDLE_DIR / "fin_eval_300.jsonl"
    if bundled_ds.exists():
        return (bundled_ds, SEED_BUNDLE_DIR)
    sibling_ds = SIBLING_BENCHMARK_DIR / "data" / "processed" / "fin_eval_300.jsonl"
    if sibling_ds.exists():
        return (sibling_ds, SIBLING_BENCHMARK_DIR / "results")
    return (None, None)


def _import_finllm_benchmark(
    db: Session,
    providers_by_type: dict[str, ProviderConfig],
    prompts_by_strategy: dict[str, PromptTemplate],
) -> bool:
    dataset_path, results_dir = _resolve_seed_paths()
    if not dataset_path or not results_dir:
        return False

    ds = Dataset(
        name="FinLLM-CMMLU-300 (金融/经管基准)",
        description="基于 CMMLU 等额分层抽样的 300 题中文金融/经管/精算多选评测集（5 个核心子领域 × 60 题），内置 4 组真实实验 Trace 与 49 条人机双标 Badcase。",
        task_type="mcq",
        source="CMMLU / FinLLM-Eval-Benchmark",
        item_count=0,
    )
    db.add(ds)
    db.flush()

    item_map: dict[str, DatasetItem] = {}
    with dataset_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            options = {
                "A": row.get("option_a", ""),
                "B": row.get("option_b", ""),
                "C": row.get("option_c", ""),
                "D": row.get("option_d", ""),
            }
            item = DatasetItem(
                dataset_id=ds.id,
                item_code=row["id"],
                domain=row.get("domain_cn") or row.get("domain_key") or "通用",
                question=row["question"],
                options_json=json.dumps(options, ensure_ascii=False),
                ground_truth=str(row.get("ground_truth", "")).strip().upper(),
                metadata_json=json.dumps({"domain_key": row.get("domain_key", "")}, ensure_ascii=False),
            )
            db.add(item)
            item_map[item.item_code] = item

    ds.item_count = len(item_map)
    db.flush()

    run_specs = [
        ("eval_qwen25_7b_zero_shot.jsonl", "Qwen2.5-7B · Zero-shot (Baseline)", "Qwen/Qwen2.5-7B-Instruct", "zero_shot", 64),
        ("eval_qwen25_7b_cot.jsonl", "Qwen2.5-7B · CoT 分步推理", "Qwen/Qwen2.5-7B-Instruct", "cot", 512),
        ("eval_glm4_9b_zero_shot.jsonl", "GLM-4-9B · Zero-shot", "THUDM/GLM-4-9B-0414", "zero_shot", 64),
        ("eval_glm4_9b_cot.jsonl", "GLM-4-9B · CoT 分步推理", "THUDM/GLM-4-9B-0414", "cot", 512),
    ]

    sf_provider = providers_by_type.get("openai_compatible") or providers_by_type.get("mock")
    qwen_cot_trace_map: dict[str, EvalTrace] = {}
    qwen_cot_run_id: int | None = None

    for filename, run_name, model_id, strategy, max_tok in run_specs:
        fp = results_dir / filename
        if not fp.exists():
            continue
        prompt_obj = prompts_by_strategy.get(strategy)
        run = EvalRun(
            name=run_name,
            dataset_id=ds.id,
            prompt_id=prompt_obj.id if prompt_obj else None,
            provider_id=sf_provider.id if sf_provider else None,
            model_id=model_id,
            strategy=strategy,
            temperature=0.0,
            max_tokens=max_tok,
            concurrency=6,
            sample_limit=None,
            status="completed",
            started_at=datetime.now(timezone.utc),
            finished_at=datetime.now(timezone.utc),
        )
        db.add(run)
        db.flush()

        total = 0
        correct = 0
        compliant = 0
        lat_sum = 0.0
        ptok_sum = 0
        ctok_sum = 0

        with fp.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                code = rec["id"]
                ds_item = item_map.get(code)
                is_ok = bool(rec.get("is_correct"))
                fmt_ok = bool(rec.get("format_compliant", True))
                lat = float(rec.get("latency_sec") or 0.0)
                ptok = int(rec.get("prompt_tokens") or 0)
                ctok = int(rec.get("completion_tokens") or 0)

                trace = EvalTrace(
                    run_id=run.id,
                    dataset_item_id=ds_item.id if ds_item else None,
                    item_code=code,
                    domain=rec.get("domain_cn") or (ds_item.domain if ds_item else "通用"),
                    ground_truth=str(rec.get("ground_truth", "")).strip().upper(),
                    predicted=str(rec.get("predicted") or "").strip().upper(),
                    is_correct=is_ok,
                    format_compliant=fmt_ok,
                    latency_sec=lat,
                    prompt_tokens=ptok,
                    completion_tokens=ctok,
                    rendered_prompt=ds_item.question if ds_item else "",
                    raw_output=rec.get("raw_output") or "",
                    error=rec.get("error"),
                )
                db.add(trace)
                total += 1
                if is_ok:
                    correct += 1
                if fmt_ok:
                    compliant += 1
                lat_sum += lat
                ptok_sum += ptok
                ctok_sum += ctok

                if filename == "eval_qwen25_7b_cot.jsonl":
                    qwen_cot_trace_map[code] = trace

        run.total_items = total
        run.completed_items = total
        run.correct_items = correct
        run.format_compliant_items = compliant
        run.avg_latency_sec = round(lat_sum / total, 3) if total else 0.0
        run.total_prompt_tokens = ptok_sum
        run.total_completion_tokens = ctok_sum
        if filename == "eval_qwen25_7b_cot.jsonl":
            qwen_cot_run_id = run.id
        db.flush()

    # Import 49 dual-annotated Badcase audits (LLM Judge + Human labels)
    if qwen_cot_run_id and qwen_cot_trace_map:
        bundled_audit_jsonl = results_dir / "badcase_human_audit.jsonl"
        xlsx_path = results_dir / "badcase_human_audit.xlsx"
        jsonl_path = results_dir / "badcase_llm_judged.jsonl"

        imported_codes: set[str] = set()
        if bundled_audit_jsonl.exists():
            with bundled_audit_jsonl.open("r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    rec = json.loads(line)
                    code = str(rec.get("id", "")).strip()
                    trace = qwen_cot_trace_map.get(code)
                    if not trace or code in imported_codes:
                        continue
                    h_label = str(rec.get("human_label", "")).strip()
                    audit = BadcaseAudit(
                        trace_id=trace.id,
                        run_id=qwen_cot_run_id,
                        item_code=code,
                        domain=trace.domain,
                        llm_judge_model="Qwen/Qwen2.5-32B-Instruct",
                        llm_judge_label=str(rec.get("llm_judge_label", "")).strip(),
                        llm_judge_reason=str(rec.get("llm_judge_reason", "")).strip(),
                        human_label=h_label,
                        human_note="来自 FinLLM 人工双轨复核基准" if h_label else "",
                        audited_at=datetime.now(timezone.utc) if h_label else None,
                    )
                    db.add(audit)
                    imported_codes.add(code)

        if not imported_codes and xlsx_path.exists():
            try:
                import openpyxl

                wb = openpyxl.load_workbook(xlsx_path, read_only=True)
                ws = wb.active
                rows = list(ws.iter_rows(values_only=True))
                if len(rows) > 1:
                    headers = [str(h or "").strip() for h in rows[0]]
                    idx = {h: i for i, h in enumerate(headers)}
                    for r in rows[1:]:
                        code = str(r[idx["id"]] or "").strip() if "id" in idx else ""
                        trace = qwen_cot_trace_map.get(code)
                        if not trace or code in imported_codes:
                            continue
                        j_label = str(r[idx.get("llm_judge_label", -1)] or "").strip() if "llm_judge_label" in idx else ""
                        j_reason = str(r[idx.get("llm_judge_reason", -1)] or "").strip() if "llm_judge_reason" in idx else ""
                        h_label = str(r[idx.get("human_label", -1)] or "").strip() if "human_label" in idx else ""
                        audit = BadcaseAudit(
                            trace_id=trace.id,
                            run_id=qwen_cot_run_id,
                            item_code=code,
                            domain=trace.domain,
                            llm_judge_model="Qwen/Qwen2.5-32B-Instruct",
                            llm_judge_label=j_label,
                            llm_judge_reason=j_reason,
                            human_label=h_label,
                            human_note="来自 FinLLM 人工双轨复核基准" if h_label else "",
                            audited_at=datetime.now(timezone.utc) if h_label else None,
                        )
                        db.add(audit)
                        imported_codes.add(code)
            except Exception:
                pass

        if not imported_codes and jsonl_path.exists():
            with jsonl_path.open("r", encoding="utf-8") as f:
                for line in f:
                    line = line.strip()
                    if not line:
                        continue
                    rec = json.loads(line)
                    code = rec.get("id", "")
                    trace = qwen_cot_trace_map.get(code)
                    if not trace or code in imported_codes:
                        continue
                    audit = BadcaseAudit(
                        trace_id=trace.id,
                        run_id=qwen_cot_run_id,
                        item_code=code,
                        domain=trace.domain,
                        llm_judge_model="Qwen/Qwen2.5-32B-Instruct",
                        llm_judge_label=rec.get("llm_judge_label", ""),
                        llm_judge_reason=rec.get("llm_judge_reason", ""),
                        human_label=rec.get("human_label", ""),
                    )
                    db.add(audit)
                    imported_codes.add(code)

    db.commit()
    return True


def _seed_fallback_demo(
    db: Session,
    providers_by_type: dict[str, ProviderConfig],
    prompts_by_strategy: dict[str, PromptTemplate],
) -> None:
    ds = Dataset(
        name="FinEval-Mini-12 (内置快速演示集)",
        description="12 道精选金融/精算/会计/合规多选题，适合零配置快速演示实时评测、McNemar 显著性检验与 Badcase 归因闭环。",
        task_type="mcq",
        source="PrismEval Built-in Demo",
        item_count=len(FALLBACK_DEMO_ITEMS),
    )
    db.add(ds)
    db.flush()

    for code, domain, q, opts, gt in FALLBACK_DEMO_ITEMS:
        db.add(
            DatasetItem(
                dataset_id=ds.id,
                item_code=code,
                domain=domain,
                question=q,
                options_json=json.dumps(opts, ensure_ascii=False),
                ground_truth=gt,
            )
        )
    db.commit()


def ensure_seeded(db: Session) -> dict[str, int]:
    providers_by_type, prompts_by_strategy = _seed_providers_and_prompts(db)
    existing_ds_count = db.scalar(select(func.count(Dataset.id))) or 0
    if existing_ds_count == 0:
        imported = _import_finllm_benchmark(db, providers_by_type, prompts_by_strategy)
        if not imported:
            _seed_fallback_demo(db, providers_by_type, prompts_by_strategy)
        else:
            # Also provide the 12-item quick smoke dataset for instant live runs
            _seed_fallback_demo(db, providers_by_type, prompts_by_strategy)

    return {
        "datasets": db.scalar(select(func.count(Dataset.id))) or 0,
        "runs": db.scalar(select(func.count(EvalRun.id))) or 0,
        "traces": db.scalar(select(func.count(EvalTrace.id))) or 0,
        "audits": db.scalar(select(func.count(BadcaseAudit.id))) or 0,
    }
