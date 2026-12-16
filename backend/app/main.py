from __future__ import annotations

import asyncio
import csv
import io
import json
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from openai import OpenAI
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .config import BADCASE_CODE_TO_CN, BADCASE_TAXONOMY, DEMO_MODE, PROJECT_ROOT
from .database import (
    BadcaseAudit,
    Dataset,
    DatasetItem,
    EvalRun,
    EvalTrace,
    PromptTemplate,
    ProviderConfig,
    SessionLocal,
    get_db,
    init_db,
)
from .eval_runner import broker, start_eval_run_background
from .judge_service import judge_single_trace
from .schemas import (
    DatasetCreateJson,
    HumanAuditUpdate,
    JudgeBatchRequest,
    PromptCreate,
    PromptOut,
    PromptUpdate,
    ProviderCreate,
    ProviderOut,
    ProviderUpdate,
    RunCreate,
)
from .seed_data import ensure_seeded
from .stats_engine import (
    MCQ_LABELS,
    cohens_kappa_and_confusion,
    macro_f1,
    mcnemar_paired_test,
    option_bias_test,
    percentile,
    wilson_ci,
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    db = SessionLocal()
    try:
        ensure_seeded(db)
    finally:
        db.close()
    yield


app = FastAPI(
    title="PrismEval — LLM 评测与可观测平台",
    version="1.0.0",
    description="支持实时并发评测、Prompt 版本管理、McNemar 显著性检验、选项偏置审计与人机协同 Badcase 校准的开源评测平台。",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _require_writable_in_demo(detail: str = "公开演示模式下已锁定此操作以保护基准数据与服务安全") -> None:
    if DEMO_MODE:
        raise HTTPException(status_code=403, detail=detail)


def _mask_key(api_key: str) -> str:
    if not api_key:
        return ""
    if len(api_key) <= 8:
        return "****"
    return f"{api_key[:4]}••••{api_key[-4:]}"


def _serialize_provider(p: ProviderConfig) -> ProviderOut:
    return ProviderOut(
        id=p.id,
        name=p.name,
        provider_type=p.provider_type,
        base_url=p.base_url,
        has_api_key=bool(p.api_key),
        api_key_masked=_mask_key(p.api_key),
        default_model=p.default_model,
        judge_model=p.judge_model,
        is_default=p.is_default,
        created_at=p.created_at,
    )


def _compute_run_metrics(run: EvalRun, traces: list[EvalTrace]) -> dict[str, Any]:
    n = len(traces)
    correct = sum(1 for t in traces if t.is_correct)
    compliant = sum(1 for t in traces if t.format_compliant)
    acc = (correct / n) if n else 0.0
    ci_lo, ci_hi = wilson_ci(correct, n)

    y_true = [t.ground_truth for t in traces]
    y_pred = [t.predicted for t in traces]
    f1 = macro_f1(y_true, y_pred)
    bias = option_bias_test(y_true, y_pred)

    latencies = [t.latency_sec for t in traces if t.latency_sec is not None]
    avg_lat = (sum(latencies) / len(latencies)) if latencies else run.avg_latency_sec
    p50_lat = percentile(latencies, 50)
    p95_lat = percentile(latencies, 95)

    avg_prompt_tokens = round(sum(t.prompt_tokens for t in traces) / n, 1) if n else 0.0
    avg_comp_tokens = round(sum(t.completion_tokens for t in traces) / n, 1) if n else 0.0

    # Domain breakdown
    by_domain: dict[str, list[EvalTrace]] = defaultdict(list)
    for t in traces:
        by_domain[t.domain or "通用"].append(t)

    domain_metrics = []
    for dom, d_traces in sorted(by_domain.items()):
        dn = len(d_traces)
        dk = sum(1 for t in d_traces if t.is_correct)
        d_lo, d_hi = wilson_ci(dk, dn)
        domain_metrics.append(
            {
                "domain": dom,
                "total": dn,
                "correct": dk,
                "accuracy": round((dk / dn) * 100.0, 2) if dn else 0.0,
                "ci_low": round(d_lo * 100.0, 2),
                "ci_high": round(d_hi * 100.0, 2),
                "avg_latency_sec": round(sum(t.latency_sec for t in d_traces) / dn, 3) if dn else 0.0,
            }
        )

    return {
        "id": run.id,
        "name": run.name,
        "dataset_id": run.dataset_id,
        "dataset_name": run.dataset.name if run.dataset else "",
        "prompt_id": run.prompt_id,
        "prompt_name": f"{run.prompt.name} ({run.prompt.version})" if run.prompt else run.strategy,
        "provider_id": run.provider_id,
        "model_id": run.model_id,
        "strategy": run.strategy,
        "temperature": run.temperature,
        "max_tokens": run.max_tokens,
        "concurrency": run.concurrency,
        "sample_limit": run.sample_limit,
        "status": run.status,
        "total_items": run.total_items or n,
        "completed_items": run.completed_items or n,
        "correct_items": correct,
        "accuracy": round(acc * 100.0, 2),
        "ci_low": round(ci_lo * 100.0, 2),
        "ci_high": round(ci_hi * 100.0, 2),
        "macro_f1": round(f1 * 100.0, 2),
        "format_compliance": round((compliant / n) * 100.0, 2) if n else 0.0,
        "avg_latency_sec": round(avg_lat, 3),
        "p50_latency_sec": round(p50_lat, 3),
        "p95_latency_sec": round(p95_lat, 3),
        "avg_prompt_tokens": avg_prompt_tokens,
        "avg_completion_tokens": avg_comp_tokens,
        "total_tokens": sum(t.prompt_tokens + t.completion_tokens for t in traces),
        "option_bias": bias,
        "domain_metrics": domain_metrics,
        "error_message": run.error_message,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "finished_at": run.finished_at.isoformat() if run.finished_at else None,
    }


# ---------------------------------------------------------------------------
# Health & Metadata
# ---------------------------------------------------------------------------


@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    return {
        "status": "ok",
        "service": "PrismEval",
        "demo_mode": DEMO_MODE,
        "datasets": db.scalar(select(func.count(Dataset.id))) or 0,
        "runs": db.scalar(select(func.count(EvalRun.id))) or 0,
        "traces": db.scalar(select(func.count(EvalTrace.id))) or 0,
    }


@app.get("/api/meta/taxonomy")
def get_taxonomy():
    return {"taxonomy": BADCASE_TAXONOMY}


# ---------------------------------------------------------------------------
# Dashboard Overview
# ---------------------------------------------------------------------------


@app.get("/api/overview")
def get_overview(dataset_id: int | None = None, db: Session = Depends(get_db)):
    datasets = list(db.scalars(select(Dataset).order_by(Dataset.id.asc())).all())
    runs_stmt = select(EvalRun).order_by(EvalRun.created_at.desc())
    if dataset_id is not None:
        runs_stmt = runs_stmt.where(EvalRun.dataset_id == dataset_id)
    runs = list(db.scalars(runs_stmt).all())

    run_summaries = []
    all_domains: set[str] = set()
    for r in runs:
        traces = list(db.scalars(select(EvalTrace).where(EvalTrace.run_id == r.id)).all())
        m = _compute_run_metrics(r, traces)
        run_summaries.append(m)
        for dm in m["domain_metrics"]:
            all_domains.add(dm["domain"])

    total_traces = db.scalar(select(func.count(EvalTrace.id))) or 0
    total_badcases = db.scalar(select(func.count(EvalTrace.id)).where(EvalTrace.is_correct == False)) or 0  # noqa: E712
    total_audits = db.scalar(select(func.count(BadcaseAudit.id))) or 0
    human_audited = (
        db.scalar(select(func.count(BadcaseAudit.id)).where(BadcaseAudit.human_label != "")) or 0
    )

    completed_runs = [r for r in run_summaries if r["status"] == "completed" and r["completed_items"] > 0]
    best_run = max(completed_runs, key=lambda x: x["accuracy"]) if completed_runs else None

    # Build domain comparison table across runs (limit top 6 recent completed runs for chart clarity)
    chart_runs = completed_runs[:6]
    domain_comparison = []
    for dom in sorted(all_domains):
        row: dict[str, Any] = {"domain": dom}
        for cr in chart_runs:
            found = next((d for d in cr["domain_metrics"] if d["domain"] == dom), None)
            row[cr["name"]] = found["accuracy"] if found else None
        domain_comparison.append(row)

    # Global calibration snapshot
    all_audits = list(db.scalars(select(BadcaseAudit)).all())
    calib = cohens_kappa_and_confusion(
        [a.human_label for a in all_audits],
        [a.llm_judge_label for a in all_audits],
        [t["code"] for t in BADCASE_TAXONOMY],
    )

    return {
        "kpis": {
            "dataset_count": len(datasets),
            "run_count": len(runs),
            "completed_run_count": len(completed_runs),
            "total_traces": total_traces,
            "total_badcases": total_badcases,
            "total_audits": total_audits,
            "human_audited": human_audited,
            "best_accuracy": best_run["accuracy"] if best_run else 0.0,
            "best_run_name": best_run["name"] if best_run else "—",
            "cohens_kappa": calib["cohens_kappa"],
            "kappa_paired": calib["n_paired"],
        },
        "leaderboard": run_summaries,
        "domain_comparison": domain_comparison,
        "chart_run_names": [cr["name"] for cr in chart_runs],
    }


# ---------------------------------------------------------------------------
# Providers
# ---------------------------------------------------------------------------


@app.get("/api/providers", response_model=list[ProviderOut])
def list_providers(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(ProviderConfig).order_by(ProviderConfig.is_default.desc(), ProviderConfig.id.asc())).all())
    return [_serialize_provider(p) for p in rows]


@app.post("/api/providers", response_model=ProviderOut)
def create_provider(body: ProviderCreate, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止新增外部模型 API，请直接使用内置 Mock 引擎体验全流程")
    exists = db.scalar(select(ProviderConfig).where(ProviderConfig.name == body.name))
    if exists:
        raise HTTPException(status_code=400, detail="同名模型服务配置已存在")
    if body.is_default:
        for p in db.scalars(select(ProviderConfig)).all():
            p.is_default = False
    p = ProviderConfig(**body.model_dump())
    db.add(p)
    db.commit()
    db.refresh(p)
    return _serialize_provider(p)


@app.put("/api/providers/{provider_id}", response_model=ProviderOut)
def update_provider(provider_id: int, body: ProviderUpdate, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止修改外部模型 API 配置，以保障接口与密钥安全")
    p = db.get(ProviderConfig, provider_id)
    if not p:
        raise HTTPException(status_code=404, detail="未找到模型服务配置")
    data = body.model_dump(exclude_unset=True)
    if data.get("is_default"):
        for other in db.scalars(select(ProviderConfig)).all():
            other.is_default = False
    # If api_key is empty string on update, keep existing unless explicitly cleared via special token
    if "api_key" in data and data["api_key"] == "":
        data.pop("api_key")
    for k, v in data.items():
        setattr(p, k, v)
    db.commit()
    db.refresh(p)
    return _serialize_provider(p)


@app.delete("/api/providers/{provider_id}")
def delete_provider(provider_id: int, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止删除模型服务配置")
    p = db.get(ProviderConfig, provider_id)
    if not p:
        raise HTTPException(status_code=404, detail="未找到模型服务配置")
    db.delete(p)
    db.commit()
    return {"deleted": True, "id": provider_id}


@app.post("/api/providers/{provider_id}/test")
def test_provider(provider_id: int, db: Session = Depends(get_db)):
    p = db.get(ProviderConfig, provider_id)
    if not p:
        raise HTTPException(status_code=404, detail="未找到模型服务配置")
    if p.provider_type == "mock":
        return {"ok": True, "latency_ms": 12, "reply": "Mock 演示引擎就绪，无需 API Key，支持即时并发评测。"}
    if DEMO_MODE:
        return {"ok": False, "error": "公开演示模式下已禁用外部网络探活，请直接使用内置 Mock 引擎。"}
    if not p.api_key:
        return {"ok": False, "error": "尚未填写 API Key，请先配置 Key 后重试。"}
    try:
        client = OpenAI(api_key=p.api_key, base_url=p.base_url or "https://api.openai.com/v1", timeout=20.0)
        import time

        t0 = time.perf_counter()
        resp = client.chat.completions.create(
            model=p.default_model,
            messages=[{"role": "user", "content": "请回复 OK"}],
            max_tokens=8,
            temperature=0.0,
        )
        ms = round((time.perf_counter() - t0) * 1000)
        reply = (resp.choices[0].message.content or "").strip() if resp.choices else ""
        return {"ok": True, "latency_ms": ms, "reply": reply}
    except Exception as exc:
        return {"ok": False, "error": str(exc)}


# ---------------------------------------------------------------------------
# Datasets
# ---------------------------------------------------------------------------


@app.get("/api/datasets")
def list_datasets(db: Session = Depends(get_db)):
    datasets = list(db.scalars(select(Dataset).order_by(Dataset.id.asc())).all())
    result = []
    for ds in datasets:
        items = list(db.scalars(select(DatasetItem).where(DatasetItem.dataset_id == ds.id)).all())
        domains: dict[str, int] = defaultdict(int)
        gt_counts: dict[str, int] = defaultdict(int)
        for it in items:
            domains[it.domain or "通用"] += 1
            if it.ground_truth:
                gt_counts[it.ground_truth.strip().upper()] += 1
        run_cnt = db.scalar(select(func.count(EvalRun.id)).where(EvalRun.dataset_id == ds.id)) or 0
        # Label balance audit for MCQ
        gt_list = [it.ground_truth.strip().upper() for it in items if it.ground_truth in MCQ_LABELS]
        balance = None
        if gt_list:
            expected_even = [len(gt_list) / 4.0] * 4
            observed = [float(gt_counts.get(lbl, 0)) for lbl in MCQ_LABELS]
            from .stats_engine import chi2_goodness_of_fit

            stat, p_val = chi2_goodness_of_fit(observed, expected_even)
            balance = {
                "distribution": {lbl: round((gt_counts.get(lbl, 0) / len(gt_list)) * 100.0, 1) for lbl in MCQ_LABELS},
                "chi2_vs_uniform": round(stat, 3),
                "p_value": round(p_val, 4),
            }
        result.append(
            {
                "id": ds.id,
                "name": ds.name,
                "description": ds.description,
                "task_type": ds.task_type,
                "source": ds.source,
                "item_count": len(items),
                "run_count": run_cnt,
                "domains": dict(sorted(domains.items(), key=lambda x: -x[1])),
                "label_balance": balance,
                "created_at": ds.created_at.isoformat() if ds.created_at else None,
            }
        )
    return result


@app.get("/api/datasets/{dataset_id}/items")
def list_dataset_items(
    dataset_id: int,
    domain: str | None = None,
    q: str | None = None,
    offset: int = 0,
    limit: int = Query(50, ge=1, le=300),
    db: Session = Depends(get_db),
):
    ds = db.get(Dataset, dataset_id)
    if not ds:
        raise HTTPException(status_code=404, detail="未找到数据集")
    stmt = select(DatasetItem).where(DatasetItem.dataset_id == dataset_id)
    if domain:
        stmt = stmt.where(DatasetItem.domain == domain)
    if q:
        stmt = stmt.where(DatasetItem.question.contains(q) | DatasetItem.item_code.contains(q))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(DatasetItem.id.asc()).offset(offset).limit(limit)).all())
    return {
        "total": total,
        "items": [
            {
                "id": r.id,
                "item_code": r.item_code,
                "domain": r.domain,
                "question": r.question,
                "options": json.loads(r.options_json or "{}"),
                "ground_truth": r.ground_truth,
            }
            for r in rows
        ],
    }


@app.post("/api/datasets/json")
def create_dataset_json(body: DatasetCreateJson, db: Session = Depends(get_db)):
    exists = db.scalar(select(Dataset).where(Dataset.name == body.name))
    if exists:
        raise HTTPException(status_code=400, detail="同名数据集已存在")
    ds = Dataset(
        name=body.name,
        description=body.description,
        task_type=body.task_type,
        source="JSON API",
        item_count=len(body.items),
    )
    db.add(ds)
    db.flush()
    for idx, it in enumerate(body.items, start=1):
        db.add(
            DatasetItem(
                dataset_id=ds.id,
                item_code=it.item_code or f"ITEM_{idx:03d}",
                domain=it.domain or "通用",
                question=it.question,
                options_json=json.dumps(it.options, ensure_ascii=False),
                ground_truth=it.ground_truth.strip().upper(),
                metadata_json=json.dumps(it.metadata, ensure_ascii=False),
            )
        )
    db.commit()
    return {"id": ds.id, "name": ds.name, "item_count": len(body.items)}


@app.post("/api/datasets/upload")
async def upload_dataset(
    name: str = Form(...),
    description: str = Form(""),
    task_type: str = Form("mcq"),
    file: UploadFile = File(...),
    db: Session = Depends(get_db),
):
    exists = db.scalar(select(Dataset).where(Dataset.name == name.strip()))
    if exists:
        raise HTTPException(status_code=400, detail="同名数据集已存在，请换一个名称")

    raw_bytes = await file.read()
    try:
        text = raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw_bytes.decode("gbk", errors="replace")

    filename = (file.filename or "").lower()
    records: list[dict[str, Any]] = []

    if filename.endswith(".jsonl") or filename.endswith(".json"):
        stripped = text.strip()
        if stripped.startswith("["):
            records = json.loads(stripped)
        else:
            for line in stripped.splitlines():
                if line.strip():
                    records.append(json.loads(line))
    elif filename.endswith(".csv"):
        reader = csv.DictReader(io.StringIO(text))
        records = list(reader)
    else:
        raise HTTPException(status_code=400, detail="仅支持 .jsonl / .json / .csv 格式文件")

    if not records:
        raise HTTPException(status_code=400, detail="上传文件中未解析出有效样本")

    ds = Dataset(
        name=name.strip(),
        description=description.strip() or f"通过文件 {file.filename} 导入",
        task_type=task_type,
        source=f"Upload: {file.filename}",
        item_count=0,
    )
    db.add(ds)
    db.flush()

    added = 0
    for idx, row in enumerate(records, start=1):
        question = str(row.get("question") or row.get("prompt") or row.get("input") or "").strip()
        if not question:
            continue
        code = str(row.get("id") or row.get("item_code") or f"Q_{idx:04d}").strip()
        domain = str(row.get("domain") or row.get("domain_cn") or row.get("category") or "通用").strip()
        gt = str(row.get("ground_truth") or row.get("answer") or row.get("label") or "").strip().upper()

        options = row.get("options")
        if isinstance(options, dict):
            opts_dict = {str(k).upper(): str(v) for k, v in options.items()}
        else:
            opts_dict = {}
            for k, aliases in (
                ("A", ("option_a", "A", "a")),
                ("B", ("option_b", "B", "b")),
                ("C", ("option_c", "C", "c")),
                ("D", ("option_d", "D", "d")),
            ):
                for a in aliases:
                    if a in row and row[a] is not None and str(row[a]).strip():
                        opts_dict[k] = str(row[a]).strip()
                        break

        db.add(
            DatasetItem(
                dataset_id=ds.id,
                item_code=code,
                domain=domain,
                question=question,
                options_json=json.dumps(opts_dict, ensure_ascii=False),
                ground_truth=gt,
            )
        )
        added += 1

    if added == 0:
        db.rollback()
        raise HTTPException(status_code=400, detail="未找到包含 question 字段的有效题目行")

    ds.item_count = added
    db.commit()
    return {"id": ds.id, "name": ds.name, "item_count": added}


@app.delete("/api/datasets/{dataset_id}")
def delete_dataset(dataset_id: int, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止删除评测数据集")
    ds = db.get(Dataset, dataset_id)
    if not ds:
        raise HTTPException(status_code=404, detail="未找到数据集")
    db.delete(ds)
    db.commit()
    return {"deleted": True, "id": dataset_id}


# ---------------------------------------------------------------------------
# Prompt Templates
# ---------------------------------------------------------------------------


@app.get("/api/prompts", response_model=list[PromptOut])
def list_prompts(db: Session = Depends(get_db)):
    rows = list(db.scalars(select(PromptTemplate).order_by(PromptTemplate.id.asc())).all())
    return rows


@app.post("/api/prompts", response_model=PromptOut)
def create_prompt(body: PromptCreate, db: Session = Depends(get_db)):
    p = PromptTemplate(**body.model_dump())
    db.add(p)
    db.commit()
    db.refresh(p)
    return p


@app.put("/api/prompts/{prompt_id}", response_model=PromptOut)
def update_prompt(prompt_id: int, body: PromptUpdate, db: Session = Depends(get_db)):
    p = db.get(PromptTemplate, prompt_id)
    if not p:
        raise HTTPException(status_code=404, detail="未找到 Prompt 模板")
    for k, v in body.model_dump(exclude_unset=True).items():
        setattr(p, k, v)
    db.commit()
    db.refresh(p)
    return p


@app.delete("/api/prompts/{prompt_id}")
def delete_prompt(prompt_id: int, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止删除 Prompt 模板")
    p = db.get(PromptTemplate, prompt_id)
    if not p:
        raise HTTPException(status_code=404, detail="未找到 Prompt 模板")
    db.delete(p)
    db.commit()
    return {"deleted": True, "id": prompt_id}


# ---------------------------------------------------------------------------
# Evaluation Runs + Real-time SSE Stream
# ---------------------------------------------------------------------------


@app.get("/api/runs")
def list_runs(dataset_id: int | None = None, db: Session = Depends(get_db)):
    stmt = select(EvalRun).order_by(EvalRun.created_at.desc())
    if dataset_id is not None:
        stmt = stmt.where(EvalRun.dataset_id == dataset_id)
    runs = list(db.scalars(stmt).all())
    output = []
    for r in runs:
        traces = list(db.scalars(select(EvalTrace).where(EvalTrace.run_id == r.id)).all())
        output.append(_compute_run_metrics(r, traces))
    return output


@app.post("/api/runs")
def create_and_start_run(body: RunCreate, db: Session = Depends(get_db)):
    ds = db.get(Dataset, body.dataset_id)
    if not ds:
        raise HTTPException(status_code=404, detail="数据集不存在")
    prompt = db.get(PromptTemplate, body.prompt_id)
    if not prompt:
        raise HTTPException(status_code=404, detail="Prompt 模板不存在")
    provider = db.get(ProviderConfig, body.provider_id)
    if not provider:
        raise HTTPException(status_code=404, detail="模型服务配置不存在")

    effective_limit = body.sample_limit
    if DEMO_MODE:
        # Keep public demo fast and safe from abuse
        effective_limit = min(body.sample_limit or 30, 60)
        if provider.provider_type != "mock":
            mock_prov = db.scalar(select(ProviderConfig).where(ProviderConfig.provider_type == "mock"))
            if mock_prov:
                provider = mock_prov

    total_planned = min(ds.item_count, effective_limit) if effective_limit else ds.item_count
    run = EvalRun(
        name=body.name.strip(),
        dataset_id=ds.id,
        prompt_id=prompt.id,
        provider_id=provider.id,
        model_id=body.model_id.strip(),
        strategy=prompt.strategy,
        temperature=body.temperature,
        max_tokens=body.max_tokens,
        concurrency=min(body.concurrency, 6) if DEMO_MODE else body.concurrency,
        sample_limit=effective_limit,
        status="pending",
        total_items=total_planned,
    )
    db.add(run)
    db.commit()
    db.refresh(run)

    start_eval_run_background(run.id)
    return _compute_run_metrics(run, [])


@app.get("/api/runs/{run_id}")
def get_run_detail(run_id: int, db: Session = Depends(get_db)):
    run = db.get(EvalRun, run_id)
    if not run:
        raise HTTPException(status_code=404, detail="未找到实验记录")
    traces = list(db.scalars(select(EvalTrace).where(EvalTrace.run_id == run_id)).all())
    return _compute_run_metrics(run, traces)


@app.get("/api/runs/{run_id}/traces")
def get_run_traces(
    run_id: int,
    only_errors: bool = False,
    domain: str | None = None,
    q: str | None = None,
    offset: int = 0,
    limit: int = Query(50, ge=1, le=300),
    db: Session = Depends(get_db),
):
    run = db.get(EvalRun, run_id)
    if not run:
        raise HTTPException(status_code=404, detail="未找到实验记录")
    stmt = select(EvalTrace).where(EvalTrace.run_id == run_id)
    if only_errors:
        stmt = stmt.where(EvalTrace.is_correct == False)  # noqa: E712
    if domain:
        stmt = stmt.where(EvalTrace.domain == domain)
    if q:
        stmt = stmt.where(EvalTrace.item_code.contains(q) | EvalTrace.raw_output.contains(q))
    total = db.scalar(select(func.count()).select_from(stmt.subquery())) or 0
    rows = list(db.scalars(stmt.order_by(EvalTrace.id.asc()).offset(offset).limit(limit)).all())
    item_ids = [r.dataset_item_id for r in rows if r.dataset_item_id]
    items_map = {}
    if item_ids:
        for it in db.scalars(select(DatasetItem).where(DatasetItem.id.in_(item_ids))).all():
            items_map[it.id] = it
    return {
        "total": total,
        "traces": [
            {
                "id": r.id,
                "item_code": r.item_code,
                "domain": r.domain,
                "question": items_map[r.dataset_item_id].question if r.dataset_item_id in items_map else r.rendered_prompt,
                "options": json.loads(items_map[r.dataset_item_id].options_json or "{}")
                if r.dataset_item_id in items_map
                else {},
                "ground_truth": r.ground_truth,
                "predicted": r.predicted,
                "is_correct": r.is_correct,
                "format_compliant": r.format_compliant,
                "latency_sec": r.latency_sec,
                "prompt_tokens": r.prompt_tokens,
                "completion_tokens": r.completion_tokens,
                "raw_output": r.raw_output,
                "error": r.error,
            }
            for r in rows
        ],
    }


@app.post("/api/runs/{run_id}/cancel")
def cancel_run(run_id: int, db: Session = Depends(get_db)):
    run = db.get(EvalRun, run_id)
    if not run:
        raise HTTPException(status_code=404, detail="未找到实验记录")
    cancelled = broker.cancel(run_id)
    return {"run_id": run_id, "cancel_requested": cancelled, "status": run.status}


@app.delete("/api/runs/{run_id}")
def delete_run(run_id: int, db: Session = Depends(get_db)):
    _require_writable_in_demo("公开演示模式下禁止删除历史评测实验，保障基准对比始终可用")
    run = db.get(EvalRun, run_id)
    if not run:
        raise HTTPException(status_code=404, detail="未找到实验记录")
    broker.cancel(run_id)
    db.delete(run)
    db.commit()
    return {"deleted": True, "id": run_id}


@app.get("/api/runs/{run_id}/stream")
async def stream_run(run_id: int):
    loop = asyncio.get_running_loop()
    q = broker.subscribe(run_id, loop)

    async def event_gen():
        try:
            # Immediately push snapshot so client catches up even if already completed
            db = SessionLocal()
            try:
                run = db.get(EvalRun, run_id)
                if not run:
                    yield f"event: error\ndata: {json.dumps({'error': 'Run not found'})}\n\n"
                    return
                recent_rows = list(
                    db.scalars(
                        select(EvalTrace)
                        .where(EvalTrace.run_id == run_id)
                        .order_by(EvalTrace.id.desc())
                        .limit(60)
                    ).all()
                )
                snap = {
                    "run_id": run.id,
                    "status": run.status,
                    "completed_items": run.completed_items,
                    "total_items": run.total_items,
                    "correct_items": run.correct_items,
                    "accuracy": round((run.correct_items / run.completed_items) * 100.0, 2)
                    if run.completed_items
                    else 0.0,
                    "avg_latency_sec": run.avg_latency_sec,
                    "recent_traces": [
                        {
                            "trace_id": tr.id,
                            "item_code": tr.item_code,
                            "domain": tr.domain,
                            "ground_truth": tr.ground_truth,
                            "predicted": tr.predicted,
                            "is_correct": tr.is_correct,
                            "format_compliant": tr.format_compliant,
                            "latency_sec": tr.latency_sec,
                            "completion_tokens": tr.completion_tokens,
                        }
                        for tr in recent_rows
                    ],
                }
                yield f"event: snapshot\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n"
                if run.status in ("completed", "cancelled", "failed"):
                    yield f"event: done\ndata: {json.dumps(snap, ensure_ascii=False)}\n\n"
                    return
            finally:
                db.close()

            while True:
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"event: {msg['event']}\ndata: {json.dumps(msg['data'], ensure_ascii=False)}\n\n"
                    if msg["event"] in ("done", "error"):
                        break
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            broker.unsubscribe(run_id, q)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )


# ---------------------------------------------------------------------------
# A/B Experiment Comparison & McNemar Paired Significance Test
# ---------------------------------------------------------------------------


@app.get("/api/compare")
def compare_runs(
    run_a: int = Query(...),
    run_b: int = Query(...),
    diff_filter: str = Query("all"),
    domain: str | None = None,
    limit: int = Query(100, ge=1, le=300),
    db: Session = Depends(get_db),
):
    ra = db.get(EvalRun, run_a)
    rb = db.get(EvalRun, run_b)
    if not ra or not rb:
        raise HTTPException(status_code=404, detail="所选实验不存在")

    traces_a = list(db.scalars(select(EvalTrace).where(EvalTrace.run_id == run_a)).all())
    traces_b = list(db.scalars(select(EvalTrace).where(EvalTrace.run_id == run_b)).all())

    map_a = {t.item_code: t for t in traces_a}
    map_b = {t.item_code: t for t in traces_b}
    common_codes = sorted(set(map_a.keys()) & set(map_b.keys()))

    paired_a_ok = [map_a[c].is_correct for c in common_codes]
    paired_b_ok = [map_b[c].is_correct for c in common_codes]
    mcnemar_overall = mcnemar_paired_test(paired_a_ok, paired_b_ok)

    # Domain-level paired McNemar & delta
    domain_groups: dict[str, list[str]] = defaultdict(list)
    for c in common_codes:
        domain_groups[map_a[c].domain or "通用"].append(c)

    domain_deltas = []
    for dom, codes in sorted(domain_groups.items()):
        m = mcnemar_paired_test(
            [map_a[c].is_correct for c in codes],
            [map_b[c].is_correct for c in codes],
        )
        domain_deltas.append({"domain": dom, **m})

    # Load question details for diff rows
    item_ids = {map_a[c].dataset_item_id for c in common_codes if map_a[c].dataset_item_id}
    items_map = {}
    if item_ids:
        for it in db.scalars(select(DatasetItem).where(DatasetItem.id.in_(item_ids))).all():
            items_map[it.id] = it

    diff_rows = []
    for c in common_codes:
        ta = map_a[c]
        tb = map_b[c]
        if domain and ta.domain != domain:
            continue
        if ta.is_correct and not tb.is_correct:
            status = "regressed"
        elif not ta.is_correct and tb.is_correct:
            status = "improved"
        elif not ta.is_correct and not tb.is_correct:
            status = "both_wrong"
        else:
            status = "both_right"

        if diff_filter != "all" and status != diff_filter:
            continue

        ds_it = items_map.get(ta.dataset_item_id) if ta.dataset_item_id else None
        diff_rows.append(
            {
                "item_code": c,
                "domain": ta.domain,
                "status": status,
                "question": ds_it.question if ds_it else ta.rendered_prompt,
                "options": json.loads(ds_it.options_json or "{}") if ds_it else {},
                "ground_truth": ta.ground_truth,
                "run_a": {
                    "predicted": ta.predicted,
                    "is_correct": ta.is_correct,
                    "latency_sec": ta.latency_sec,
                    "completion_tokens": ta.completion_tokens,
                    "raw_output": ta.raw_output,
                },
                "run_b": {
                    "predicted": tb.predicted,
                    "is_correct": tb.is_correct,
                    "latency_sec": tb.latency_sec,
                    "completion_tokens": tb.completion_tokens,
                    "raw_output": tb.raw_output,
                },
            }
        )

    return {
        "run_a": _compute_run_metrics(ra, traces_a),
        "run_b": _compute_run_metrics(rb, traces_b),
        "mcnemar": mcnemar_overall,
        "domain_deltas": domain_deltas,
        "total_filtered_diffs": len(diff_rows),
        "diffs": diff_rows[:limit],
    }


# ---------------------------------------------------------------------------
# Badcase Attribution, LLM-as-a-Judge & Human Calibration Workbench
# ---------------------------------------------------------------------------


@app.get("/api/badcases")
def list_badcases(
    run_id: int | None = None,
    domain: str | None = None,
    audit_status: str = Query("all"),  # all | unjudged | judged | human_done | disagreement
    human_label: str | None = None,
    judge_label: str | None = None,
    offset: int = 0,
    limit: int = Query(100, ge=1, le=300),
    db: Session = Depends(get_db),
):
    stmt = select(EvalTrace).where(EvalTrace.is_correct == False)  # noqa: E712
    if run_id is not None:
        stmt = stmt.where(EvalTrace.run_id == run_id)
    if domain:
        stmt = stmt.where(EvalTrace.domain == domain)

    traces = list(db.scalars(stmt.order_by(EvalTrace.id.asc())).all())
    trace_ids = [t.id for t in traces]

    audits_map: dict[int, BadcaseAudit] = {}
    if trace_ids:
        for a in db.scalars(select(BadcaseAudit).where(BadcaseAudit.trace_id.in_(trace_ids))).all():
            audits_map[a.trace_id] = a

    item_ids = {t.dataset_item_id for t in traces if t.dataset_item_id}
    items_map: dict[int, DatasetItem] = {}
    if item_ids:
        for it in db.scalars(select(DatasetItem).where(DatasetItem.id.in_(item_ids))).all():
            items_map[it.id] = it

    run_ids = {t.run_id for t in traces}
    runs_map: dict[int, EvalRun] = {}
    if run_ids:
        for r in db.scalars(select(EvalRun).where(EvalRun.id.in_(run_ids))).all():
            runs_map[r.id] = r

    rows = []
    for t in traces:
        audit = audits_map.get(t.id)
        j_lbl = audit.llm_judge_label if audit else ""
        h_lbl = audit.human_label if audit else ""

        if audit_status == "unjudged" and j_lbl:
            continue
        if audit_status == "judged" and not j_lbl:
            continue
        if audit_status == "human_done" and not h_lbl:
            continue
        if audit_status == "disagreement" and not (j_lbl and h_lbl and j_lbl != h_lbl):
            continue
        if human_label and h_lbl != human_label:
            continue
        if judge_label and j_lbl != judge_label:
            continue

        ds_it = items_map.get(t.dataset_item_id) if t.dataset_item_id else None
        run_obj = runs_map.get(t.run_id)
        rows.append(
            {
                "trace_id": t.id,
                "audit_id": audit.id if audit else None,
                "run_id": t.run_id,
                "run_name": run_obj.name if run_obj else f"Run #{t.run_id}",
                "item_code": t.item_code,
                "domain": t.domain,
                "question": ds_it.question if ds_it else t.rendered_prompt,
                "options": json.loads(ds_it.options_json or "{}") if ds_it else {},
                "ground_truth": t.ground_truth,
                "predicted": t.predicted,
                "format_compliant": t.format_compliant,
                "latency_sec": t.latency_sec,
                "completion_tokens": t.completion_tokens,
                "raw_output": t.raw_output,
                "llm_judge_model": audit.llm_judge_model if audit else "",
                "llm_judge_label": j_lbl,
                "llm_judge_label_cn": BADCASE_CODE_TO_CN.get(j_lbl, ""),
                "llm_judge_reason": audit.llm_judge_reason if audit else "",
                "human_label": h_lbl,
                "human_label_cn": BADCASE_CODE_TO_CN.get(h_lbl, ""),
                "human_note": audit.human_note if audit else "",
                "is_disagreement": bool(j_lbl and h_lbl and j_lbl != h_lbl),
            }
        )

    return {
        "total": len(rows),
        "items": rows[offset : offset + limit],
    }


@app.post("/api/badcases/judge")
def run_batch_judge(body: JudgeBatchRequest, db: Session = Depends(get_db)):
    provider = db.get(ProviderConfig, body.provider_id) if body.provider_id else None
    if provider is None:
        provider = db.scalar(select(ProviderConfig).where(ProviderConfig.is_default == True))  # noqa: E712

    stmt = select(EvalTrace).where(EvalTrace.run_id == body.run_id, EvalTrace.is_correct == False)  # noqa: E712
    if body.trace_ids:
        stmt = stmt.where(EvalTrace.id.in_(body.trace_ids))
    traces = list(db.scalars(stmt.order_by(EvalTrace.id.asc())).all())

    judged_count = 0
    results = []
    for t in traces:
        if judged_count >= body.limit:
            break
        existing = db.scalar(select(BadcaseAudit).where(BadcaseAudit.trace_id == t.id))
        if existing and existing.llm_judge_label and not body.overwrite:
            continue
        item = db.get(DatasetItem, t.dataset_item_id) if t.dataset_item_id else None
        verdict = judge_single_trace(t, item, provider, body.judge_model)
        if existing:
            existing.llm_judge_model = verdict["judge_model"]
            existing.llm_judge_label = verdict["label"]
            existing.llm_judge_reason = verdict["reason"]
            audit = existing
        else:
            audit = BadcaseAudit(
                trace_id=t.id,
                run_id=t.run_id,
                item_code=t.item_code,
                domain=t.domain,
                llm_judge_model=verdict["judge_model"],
                llm_judge_label=verdict["label"],
                llm_judge_reason=verdict["reason"],
            )
            db.add(audit)
        db.commit()
        db.refresh(audit)
        judged_count += 1
        results.append(
            {
                "trace_id": t.id,
                "audit_id": audit.id,
                "item_code": t.item_code,
                "llm_judge_label": audit.llm_judge_label,
                "llm_judge_reason": audit.llm_judge_reason,
            }
        )

    return {"judged_count": judged_count, "results": results}


@app.put("/api/badcases/trace/{trace_id}/audit")
def save_human_audit(trace_id: int, body: HumanAuditUpdate, db: Session = Depends(get_db)):
    trace = db.get(EvalTrace, trace_id)
    if not trace:
        raise HTTPException(status_code=404, detail="未找到 Trace 记录")
    label = body.human_label.strip().upper()
    if label and label not in BADCASE_CODE_TO_CN:
        raise HTTPException(status_code=400, detail=f"非法标签：{label}")

    audit = db.scalar(select(BadcaseAudit).where(BadcaseAudit.trace_id == trace_id))
    if not audit:
        audit = BadcaseAudit(
            trace_id=trace.id,
            run_id=trace.run_id,
            item_code=trace.item_code,
            domain=trace.domain,
        )
        db.add(audit)
    audit.human_label = label
    audit.human_note = body.human_note.strip()
    audit.audited_at = datetime.now(timezone.utc) if label else None
    db.commit()
    db.refresh(audit)

    return {
        "audit_id": audit.id,
        "trace_id": trace.id,
        "human_label": audit.human_label,
        "human_label_cn": BADCASE_CODE_TO_CN.get(audit.human_label, ""),
        "human_note": audit.human_note,
        "is_disagreement": bool(audit.llm_judge_label and audit.human_label and audit.llm_judge_label != audit.human_label),
    }


@app.get("/api/badcases/calibration")
def get_calibration_stats(run_id: int | None = None, db: Session = Depends(get_db)):
    stmt = select(BadcaseAudit)
    if run_id is not None:
        stmt = stmt.where(BadcaseAudit.run_id == run_id)
    audits = list(db.scalars(stmt).all())

    cats = [t["code"] for t in BADCASE_TAXONOMY]
    calib = cohens_kappa_and_confusion(
        [a.human_label for a in audits],
        [a.llm_judge_label for a in audits],
        cats,
    )

    total_badcases_stmt = select(func.count(EvalTrace.id)).where(EvalTrace.is_correct == False)  # noqa: E712
    if run_id is not None:
        total_badcases_stmt = total_badcases_stmt.where(EvalTrace.run_id == run_id)
    total_badcases = db.scalar(total_badcases_stmt) or 0

    judged_total = sum(1 for a in audits if a.llm_judge_label)
    human_total = sum(1 for a in audits if a.human_label)

    # Actionable insight banner derived from live calibrated data
    insights = []
    if calib["n_paired"] > 0:
        top_human = max(calib["human_distribution"].items(), key=lambda x: x[1])
        top_judge = max(calib["judge_distribution"].items(), key=lambda x: x[1])
        if top_human[1] > 0:
            pct = round((top_human[1] / calib["n_paired"]) * 100.0, 1)
            insights.append(
                f"人工校准后第一大错因为【{BADCASE_CODE_TO_CN.get(top_human[0], top_human[0])}】（{pct}%），"
                + ("建议优先建设领域 RAG 知识库或 SFT 微调。" if top_human[0] == "KNOWLEDGE_GAP" else "建议定向迭代 Prompt 或工具调用。")
            )
        if top_human[0] != top_judge[0]:
            insights.append(
                f"警惕裁判偏置：LLM 自动裁判将首要错因误判为【{BADCASE_CODE_TO_CN.get(top_judge[0], top_judge[0])}】，与人工复核存在显著分歧（κ={calib['cohens_kappa']}）。"
            )

    return {
        "total_badcases": total_badcases,
        "judged_count": judged_total,
        "human_audited_count": human_total,
        "taxonomy": BADCASE_TAXONOMY,
        "calibration": calib,
        "insights": insights,
    }


@app.get("/api/badcases/export")
def export_badcases(
    run_id: int | None = None,
    fmt: str = Query("jsonl"),
    db: Session = Depends(get_db),
):
    data = list_badcases(run_id=run_id, audit_status="all", offset=0, limit=300, db=db)["items"]
    if fmt == "csv":
        buf = io.StringIO()
        writer = csv.DictWriter(
            buf,
            fieldnames=[
                "item_code",
                "run_name",
                "domain",
                "question",
                "ground_truth",
                "predicted",
                "llm_judge_label",
                "llm_judge_reason",
                "human_label",
                "human_note",
            ],
        )
        writer.writeheader()
        for row in data:
            writer.writerow({k: row.get(k, "") for k in writer.fieldnames})
        return PlainTextResponse(
            content="\ufeff" + buf.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": "attachment; filename=prismeval_badcases.csv"},
        )

    lines = [json.dumps(row, ensure_ascii=False) for row in data]
    return PlainTextResponse(
        content="\n".join(lines),
        media_type="application/x-ndjson; charset=utf-8",
        headers={"Content-Disposition": "attachment; filename=prismeval_badcases.jsonl"},
    )


# ---------------------------------------------------------------------------
# Optional Built Frontend Static Hosting (Single-Process Mode)
# ---------------------------------------------------------------------------

FRONTEND_DIST = PROJECT_ROOT / "frontend" / "dist"
if (FRONTEND_DIST / "assets").exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIST / "assets")), name="assets")


@app.get("/{full_path:path}", include_in_schema=False)
def serve_spa(full_path: str):
    if full_path.startswith("api/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")
    index_file = FRONTEND_DIST / "index.html"
    if index_file.exists():
        return FileResponse(str(index_file))
    return {
        "message": "PrismEval API is running. Start the Vite frontend dev server or build frontend/dist.",
        "docs": "/docs",
    }
