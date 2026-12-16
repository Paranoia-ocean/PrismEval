"""Export self-contained PrismEval benchmark data to frontend/public/demo-seed.json for GitHub Pages static demo."""
from __future__ import annotations

import json
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
sys.path.insert(0, str(BACKEND_DIR))

from app.config import BADCASE_TAXONOMY, SEED_BUNDLE_DIR
from app.seed_data import DEFAULT_PROMPTS, FALLBACK_DEMO_ITEMS


def build_demo_seed() -> dict:
    # 1. Datasets & Items
    datasets = []
    items = []
    item_id = 1
    item_code_to_id: dict[str, int] = {}

    fin_path = SEED_BUNDLE_DIR / "fin_eval_300.jsonl"
    fin_items = []
    with fin_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            row = json.loads(line)
            opts = {
                "A": row.get("option_a", ""),
                "B": row.get("option_b", ""),
                "C": row.get("option_c", ""),
                "D": row.get("option_d", ""),
            }
            rec = {
                "id": item_id,
                "dataset_id": 1,
                "item_code": row["id"],
                "domain": row.get("domain_cn") or row.get("domain_key") or "通用",
                "question": row["question"],
                "options": opts,
                "ground_truth": str(row.get("ground_truth", "")).strip().upper(),
            }
            fin_items.append(rec)
            item_code_to_id[row["id"]] = item_id
            item_id += 1

    datasets.append(
        {
            "id": 1,
            "name": "FinLLM-CMMLU-300 (金融/经管基准)",
            "description": "基于 CMMLU 等额分层抽样的 300 题中文金融/经管/精算多选评测集（5 个核心子领域 × 60 题），内置 4 组真实实验 Trace 与 49 条人机双标 Badcase。",
            "task_type": "mcq",
            "source": "CMMLU / FinLLM-Eval-Benchmark",
            "created_at": "2026-12-16T12:00:00Z",
        }
    )
    items.extend(fin_items)

    datasets.append(
        {
            "id": 2,
            "name": "FinEval-Mini-12 (内置快速演示集)",
            "description": "12 道精选金融/精算/会计/合规多选题，适合零配置快速演示实时评测、McNemar 显著性检验与 Badcase 归因闭环。",
            "task_type": "mcq",
            "source": "PrismEval Built-in Demo",
            "created_at": "2026-12-16T12:01:00Z",
        }
    )
    for code, dom, q, opts, gt in FALLBACK_DEMO_ITEMS:
        items.append(
            {
                "id": item_id,
                "dataset_id": 2,
                "item_code": code,
                "domain": dom,
                "question": q,
                "options": opts,
                "ground_truth": gt,
            }
        )
        item_id += 1

    # 2. Prompts & Providers
    prompts = [
        {"id": i, **cfg, "created_at": "2026-12-16T12:00:00Z"}
        for i, cfg in enumerate(DEFAULT_PROMPTS, start=1)
    ]
    strategy_to_prompt_id = {p["strategy"]: p["id"] for p in prompts}

    providers = [
        {
            "id": 1,
            "name": "PrismEval 本地演示引擎 (Mock)",
            "provider_type": "mock",
            "base_url": "mock://browser-demo-engine",
            "has_api_key": False,
            "api_key_masked": "",
            "default_model": "Qwen/Qwen2.5-7B-Instruct",
            "judge_model": "Qwen/Qwen2.5-32B-Instruct",
            "is_default": True,
            "created_at": "2026-12-16T12:00:00Z",
        },
        {
            "id": 2,
            "name": "SiliconFlow (OpenAI 兼容 · 需本地/自部署后端)",
            "provider_type": "openai_compatible",
            "base_url": "https://api.siliconflow.cn/v1",
            "has_api_key": False,
            "api_key_masked": "",
            "default_model": "Qwen/Qwen2.5-7B-Instruct",
            "judge_model": "Qwen/Qwen2.5-32B-Instruct",
            "is_default": False,
            "created_at": "2026-12-16T12:00:00Z",
        },
    ]

    # 3. 4 Real Benchmark Runs + 1,200 Traces
    run_specs = [
        ("eval_qwen25_7b_zero_shot.jsonl", "Qwen2.5-7B · Zero-shot (Baseline)", "Qwen/Qwen2.5-7B-Instruct", "zero_shot", 64),
        ("eval_qwen25_7b_cot.jsonl", "Qwen2.5-7B · CoT 分步推理", "Qwen/Qwen2.5-7B-Instruct", "cot", 512),
        ("eval_glm4_9b_zero_shot.jsonl", "GLM-4-9B · Zero-shot", "THUDM/GLM-4-9B-0414", "zero_shot", 64),
        ("eval_glm4_9b_cot.jsonl", "GLM-4-9B · CoT 分步推理", "THUDM/GLM-4-9B-0414", "cot", 512),
    ]

    runs = []
    traces = []
    trace_id = 1
    qwen_cot_code_to_trace_id: dict[str, int] = {}

    for run_id, (filename, run_name, model_id, strategy, max_tok) in enumerate(run_specs, start=1):
        fp = SEED_BUNDLE_DIR / filename
        run_traces = []
        with fp.open("r", encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rec = json.loads(line)
                code = rec["id"]
                tr = {
                    "id": trace_id,
                    "run_id": run_id,
                    "dataset_item_id": item_code_to_id.get(code),
                    "item_code": code,
                    "domain": rec.get("domain_cn") or "通用",
                    "ground_truth": str(rec.get("ground_truth", "")).strip().upper(),
                    "predicted": str(rec.get("predicted") or "").strip().upper(),
                    "is_correct": bool(rec.get("is_correct")),
                    "format_compliant": bool(rec.get("format_compliant", True)),
                    "latency_sec": float(rec.get("latency_sec") or 0.0),
                    "prompt_tokens": int(rec.get("prompt_tokens") or 0),
                    "completion_tokens": int(rec.get("completion_tokens") or 0),
                    "raw_output": rec.get("raw_output") or "",
                    "error": rec.get("error"),
                }
                run_traces.append(tr)
                if filename == "eval_qwen25_7b_cot.jsonl":
                    qwen_cot_code_to_trace_id[code] = trace_id
                trace_id += 1

        traces.extend(run_traces)
        runs.append(
            {
                "id": run_id,
                "name": run_name,
                "dataset_id": 1,
                "prompt_id": strategy_to_prompt_id.get(strategy),
                "provider_id": 2,
                "model_id": model_id,
                "strategy": strategy,
                "temperature": 0.0,
                "max_tokens": max_tok,
                "concurrency": 6,
                "sample_limit": None,
                "status": "completed",
                "total_items": len(run_traces),
                "error_message": None,
                "created_at": f"2026-12-16T12:1{run_id}:00Z",
                "finished_at": f"2026-12-16T12:1{run_id}:30Z",
            }
        )

    # 4. 49 Real Dual-Annotated Badcases
    audits = []
    audit_id = 1
    audit_path = SEED_BUNDLE_DIR / "badcase_human_audit.jsonl"
    with audit_path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line:
                continue
            rec = json.loads(line)
            code = rec["id"]
            tid = qwen_cot_code_to_trace_id.get(code)
            if not tid:
                continue
            h_label = rec.get("human_label", "")
            audits.append(
                {
                    "id": audit_id,
                    "trace_id": tid,
                    "run_id": 2,
                    "item_code": code,
                    "llm_judge_model": "Qwen/Qwen2.5-32B-Instruct",
                    "llm_judge_label": rec.get("llm_judge_label", ""),
                    "llm_judge_reason": rec.get("llm_judge_reason", ""),
                    "human_label": h_label,
                    "human_note": "来自 FinLLM 人工双轨复核基准" if h_label else "",
                }
            )
            audit_id += 1

    return {
        "taxonomy": BADCASE_TAXONOMY,
        "datasets": datasets,
        "items": items,
        "prompts": prompts,
        "providers": providers,
        "runs": runs,
        "traces": traces,
        "audits": audits,
    }


def main() -> None:
    out_path = PROJECT_ROOT / "frontend" / "public" / "demo-seed.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = build_demo_seed()
    out_path.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    size_kb = out_path.stat().st_size / 1024
    print(
        f"Exported {out_path} ({size_kb:.1f} KB): "
        f"{len(payload['datasets'])} datasets, {len(payload['items'])} items, "
        f"{len(payload['runs'])} runs, {len(payload['traces'])} traces, {len(payload['audits'])} audits"
    )


if __name__ == "__main__":
    main()
