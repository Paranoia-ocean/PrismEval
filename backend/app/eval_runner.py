from __future__ import annotations

import asyncio
import hashlib
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any

from openai import OpenAI
from sqlalchemy import select

from .database import DatasetItem, EvalRun, EvalTrace, PromptTemplate, ProviderConfig, SessionLocal

DEFAULT_ANSWER_REGEX = r"(?:最终答案|答案|Answer)\s*[:：]?\s*\*{0,2}([ABCD])\*{0,2}"


def format_options_text(options: dict[str, str]) -> str:
    lines: list[str] = []
    for key in ("A", "B", "C", "D"):
        if key in options and str(options[key]).strip():
            lines.append(f"{key}. {options[key]}")
    for key, val in options.items():
        if key not in ("A", "B", "C", "D") and str(val).strip():
            lines.append(f"{key}. {val}")
    return "\n".join(lines)


def render_user_prompt(template: str, item: DatasetItem) -> str:
    try:
        options = json.loads(item.options_json or "{}")
    except json.JSONDecodeError:
        options = {}
    options_text = format_options_text(options)
    rendered = template.replace("{{question}}", item.question)
    rendered = rendered.replace("{{options}}", options_text)
    rendered = rendered.replace("{{domain}}", item.domain or "")
    rendered = rendered.replace("{{option_a}}", str(options.get("A", "")))
    rendered = rendered.replace("{{option_b}}", str(options.get("B", "")))
    rendered = rendered.replace("{{option_c}}", str(options.get("C", "")))
    rendered = rendered.replace("{{option_d}}", str(options.get("D", "")))
    return rendered


def extract_mcq_answer(raw_output: str, custom_regex: str | None = None) -> tuple[str, bool]:
    """Extract A/B/C/D answer and determine whether the output followed formatting."""
    text = (raw_output or "").strip()
    if not text:
        return ("", False)

    if len(text) <= 4:
        m_exact = re.match(r"^\s*([ABCD])[\.\s。]*$", text.upper())
        if m_exact:
            return (m_exact.group(1), True)

    patterns = []
    if custom_regex:
        patterns.append(custom_regex)
    patterns.extend(
        [
            DEFAULT_ANSWER_REGEX,
            r"(?:因此|综上|所以|故)[^\n]{0,20}(?:选|为|是)\s*\*{0,2}([ABCD])\*{0,2}",
            r"^\s*([ABCD])(?:\s|[.,。]|$)",
        ]
    )

    for idx, pat in enumerate(patterns):
        try:
            matches = list(re.finditer(pat, text, flags=re.IGNORECASE | re.MULTILINE))
        except re.error:
            continue
        if matches:
            last = matches[-1]
            for grp in last.groups():
                if grp and grp.upper() in ("A", "B", "C", "D"):
                    return (grp.upper(), idx <= 1)

    # Fallback: last standalone A/B/C/D letter in the final 120 chars
    tail = text[-120:]
    fallback = re.findall(r"(?<![A-Za-z])([ABCD])(?![A-Za-z])", tail)
    if fallback:
        return (fallback[-1].upper(), False)

    return ("", False)


class RunEventBroker:
    """Thread-safe pub/sub broker for streaming run progress over SSE."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: dict[int, list[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = {}
        self._cancel_flags: dict[int, threading.Event] = {}

    def register_cancel(self, run_id: int) -> threading.Event:
        with self._lock:
            ev = threading.Event()
            self._cancel_flags[run_id] = ev
            return ev

    def cancel(self, run_id: int) -> bool:
        with self._lock:
            ev = self._cancel_flags.get(run_id)
            if ev is not None:
                ev.set()
                return True
            return False

    def clear_cancel(self, run_id: int) -> None:
        with self._lock:
            self._cancel_flags.pop(run_id, None)

    def subscribe(self, run_id: int, loop: asyncio.AbstractEventLoop) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=256)
        with self._lock:
            self._subscribers.setdefault(run_id, []).append((loop, q))
        return q

    def unsubscribe(self, run_id: int, q: asyncio.Queue) -> None:
        with self._lock:
            subs = self._subscribers.get(run_id, [])
            self._subscribers[run_id] = [(lp, item) for lp, item in subs if item is not q]
            if not self._subscribers[run_id]:
                self._subscribers.pop(run_id, None)

    def publish(self, run_id: int, event_type: str, payload: dict[str, Any]) -> None:
        with self._lock:
            subs = list(self._subscribers.get(run_id, []))
        message = {"event": event_type, "data": payload}
        for loop, q in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(self._safe_put, q, message)

    @staticmethod
    def _safe_put(q: asyncio.Queue, message: dict[str, Any]) -> None:
        try:
            q.put_nowait(message)
        except asyncio.QueueFull:
            try:
                q.get_nowait()
                q.put_nowait(message)
            except asyncio.QueueEmpty:
                pass


broker = RunEventBroker()


def _simulate_llm_call(
    item: DatasetItem,
    model_id: str,
    strategy: str,
    rendered_prompt: str,
) -> dict[str, Any]:
    """Deterministic realistic LLM simulator for zero-cost live demos and tests."""
    seed_str = f"{model_id}|{strategy}|{item.item_code}|{item.question[:40]}"
    digest = int(hashlib.sha256(seed_str.encode("utf-8")).hexdigest()[:8], 16)
    roll = (digest % 1000) / 1000.0

    is_cot = "cot" in strategy.lower() or "step" in strategy.lower()
    is_enhanced = "v2" in strategy.lower() or "enhanced" in strategy.lower() or "neg" in rendered_prompt.lower()
    is_quant = any(k in (item.domain or "") for k in ("精算", "概率", "统计", "会计", "计算", "数学"))

    base_acc = 0.72
    if "32b" in model_id.lower() or "72b" in model_id.lower() or "pro" in model_id.lower():
        base_acc += 0.11
    elif "glm" in model_id.lower():
        base_acc -= 0.04
    if is_cot and is_quant:
        base_acc += 0.09
    elif is_cot and not is_quant:
        base_acc -= 0.01
    if is_enhanced:
        base_acc += 0.05

    latency = (0.14 + (digest % 120) / 1000.0) if is_cot else (0.06 + (digest % 60) / 1000.0)
    time.sleep(latency)

    gt = (item.ground_truth or "A").strip().upper()
    choices = ["A", "B", "C", "D"]
    if roll < base_acc:
        pred = gt
    else:
        wrongs = [c for c in choices if c != gt]
        # Mild option bias on zero-shot
        if not is_cot and "A" in wrongs and (digest % 10) < 4:
            pred = "A"
        else:
            pred = wrongs[digest % len(wrongs)]

    prompt_tokens = max(48, len(rendered_prompt) // 2)
    if is_cot:
        truncated = (roll > 0.96)
        if truncated:
            raw = (
                f"【分步解析】针对“{item.domain}”领域问题，我们先梳理核心概念并逐步排除干扰选项。\n"
                f"步骤1：识别题干关键约束与定义。\n"
                f"步骤2：代入选项 A/B/C/D 逐一核对计算过程，中间推导较长导致输出达到 max_tokens 上限..."
            )
            completion_tokens = 256
        else:
            verdict = "符合题意" if pred == gt else "经推导最贴近该表述"
            raw = (
                f"【审题与推理】\n"
                f"1. 领域定位：{item.domain}。\n"
                f"2. 逐项分析：对照题干条件核对 A、B、C、D 四个选项，排除明显不符项后，选项 {pred} {verdict}。\n\n"
                f"最终答案：{pred}"
            )
            completion_tokens = 110 + (digest % 90)
    else:
        raw = pred
        completion_tokens = 2

    return {
        "raw_output": raw,
        "latency_sec": round(latency, 3),
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "error": None,
    }


def _call_openai_compatible(
    provider: ProviderConfig,
    model_id: str,
    system_prompt: str,
    user_prompt: str,
    temperature: float,
    max_tokens: int,
) -> dict[str, Any]:
    client = OpenAI(
        api_key=provider.api_key or "EMPTY",
        base_url=provider.base_url or "https://api.openai.com/v1",
        timeout=60.0,
    )
    messages = []
    if system_prompt.strip():
        messages.append({"role": "system", "content": system_prompt.strip()})
    messages.append({"role": "user", "content": user_prompt})

    last_err = None
    for attempt in range(3):
        t0 = time.perf_counter()
        try:
            resp = client.chat.completions.create(
                model=model_id,
                messages=messages,
                temperature=temperature,
                max_tokens=max_tokens,
            )
            elapsed = round(time.perf_counter() - t0, 3)
            raw = (resp.choices[0].message.content or "").strip() if resp.choices else ""
            usage = getattr(resp, "usage", None)
            p_tok = int(getattr(usage, "prompt_tokens", 0) or 0)
            c_tok = int(getattr(usage, "completion_tokens", 0) or 0)
            return {
                "raw_output": raw,
                "latency_sec": elapsed,
                "prompt_tokens": p_tok,
                "completion_tokens": c_tok,
                "error": None,
            }
        except Exception as exc:
            last_err = str(exc)
            if attempt < 2:
                time.sleep(1.5 * (2**attempt))

    return {
        "raw_output": "",
        "latency_sec": 0.0,
        "prompt_tokens": 0,
        "completion_tokens": 0,
        "error": last_err or "Unknown API error",
    }


def _execute_run_worker(run_id: int) -> None:
    cancel_event = broker.register_cancel(run_id)
    db = SessionLocal()
    try:
        run = db.get(EvalRun, run_id)
        if not run:
            return
        prompt = db.get(PromptTemplate, run.prompt_id) if run.prompt_id else None
        provider = db.get(ProviderConfig, run.provider_id) if run.provider_id else None

        stmt = select(DatasetItem).where(DatasetItem.dataset_id == run.dataset_id).order_by(DatasetItem.id.asc())
        items = list(db.scalars(stmt).all())
        if run.sample_limit and run.sample_limit < len(items):
            items = items[: run.sample_limit]

        run.status = "running"
        run.total_items = len(items)
        run.started_at = datetime.now(timezone.utc)
        db.commit()

        broker.publish(
            run_id,
            "status",
            {
                "run_id": run_id,
                "status": "running",
                "total_items": len(items),
                "completed_items": 0,
            },
        )

        # Snapshot immutable fields before concurrent threads run
        system_prompt = prompt.system_prompt if prompt else ""
        user_template = prompt.user_template if prompt else "题目：{{question}}\n\n选项：\n{{options}}\n\n请给出最终答案："
        answer_regex = prompt.answer_regex if prompt else DEFAULT_ANSWER_REGEX
        strategy = run.strategy
        model_id = run.model_id
        temperature = run.temperature
        max_tokens = run.max_tokens
        use_mock = (provider is None) or (provider.provider_type == "mock") or (not provider.api_key)

        item_payloads = [
            {
                "id": it.id,
                "item_code": it.item_code,
                "domain": it.domain,
                "question": it.question,
                "options_json": it.options_json,
                "ground_truth": it.ground_truth,
                "rendered_prompt": render_user_prompt(user_template, it),
            }
            for it in items
        ]

        def eval_one(payload: dict[str, Any]) -> dict[str, Any]:
            if cancel_event.is_set():
                return {"cancelled": True}
            if use_mock:
                fake_item = DatasetItem(
                    item_code=payload["item_code"],
                    domain=payload["domain"],
                    question=payload["question"],
                    options_json=payload["options_json"],
                    ground_truth=payload["ground_truth"],
                )
                result = _simulate_llm_call(fake_item, model_id, strategy, payload["rendered_prompt"])
            else:
                result = _call_openai_compatible(
                    provider=provider,  # type: ignore[arg-type]
                    model_id=model_id,
                    system_prompt=system_prompt,
                    user_prompt=payload["rendered_prompt"],
                    temperature=temperature,
                    max_tokens=max_tokens,
                )

            predicted, compliant = extract_mcq_answer(result["raw_output"], answer_regex)
            gt = (payload["ground_truth"] or "").strip().upper()
            is_correct = bool(predicted and gt and predicted == gt)
            return {
                "cancelled": False,
                "dataset_item_id": payload["id"],
                "item_code": payload["item_code"],
                "domain": payload["domain"],
                "ground_truth": gt,
                "predicted": predicted,
                "is_correct": is_correct,
                "format_compliant": compliant and (result["error"] is None),
                "latency_sec": result["latency_sec"],
                "prompt_tokens": result["prompt_tokens"],
                "completion_tokens": result["completion_tokens"],
                "rendered_prompt": payload["rendered_prompt"],
                "raw_output": result["raw_output"],
                "error": result["error"],
            }

        completed = 0
        correct = 0
        compliant_cnt = 0
        sum_latency = 0.0
        sum_ptok = 0
        sum_ctok = 0

        workers = max(1, min(run.concurrency or 4, 16))
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(eval_one, p) for p in item_payloads]
            for fut in as_completed(futures):
                res = fut.result()
                if res.get("cancelled"):
                    continue

                trace = EvalTrace(
                    run_id=run_id,
                    dataset_item_id=res["dataset_item_id"],
                    item_code=res["item_code"],
                    domain=res["domain"],
                    ground_truth=res["ground_truth"],
                    predicted=res["predicted"],
                    is_correct=res["is_correct"],
                    format_compliant=res["format_compliant"],
                    latency_sec=res["latency_sec"],
                    prompt_tokens=res["prompt_tokens"],
                    completion_tokens=res["completion_tokens"],
                    rendered_prompt=res["rendered_prompt"],
                    raw_output=res["raw_output"],
                    error=res["error"],
                )
                db.add(trace)

                completed += 1
                if res["is_correct"]:
                    correct += 1
                if res["format_compliant"]:
                    compliant_cnt += 1
                sum_latency += float(res["latency_sec"] or 0.0)
                sum_ptok += int(res["prompt_tokens"] or 0)
                sum_ctok += int(res["completion_tokens"] or 0)

                run.completed_items = completed
                run.correct_items = correct
                run.format_compliant_items = compliant_cnt
                run.avg_latency_sec = round(sum_latency / completed, 3) if completed else 0.0
                run.total_prompt_tokens = sum_ptok
                run.total_completion_tokens = sum_ctok
                db.commit()

                broker.publish(
                    run_id,
                    "trace",
                    {
                        "run_id": run_id,
                        "trace_id": trace.id,
                        "item_code": trace.item_code,
                        "domain": trace.domain,
                        "ground_truth": trace.ground_truth,
                        "predicted": trace.predicted,
                        "is_correct": trace.is_correct,
                        "format_compliant": trace.format_compliant,
                        "latency_sec": trace.latency_sec,
                        "completion_tokens": trace.completion_tokens,
                        "completed_items": completed,
                        "total_items": run.total_items,
                        "accuracy": round((correct / completed) * 100.0, 2) if completed else 0.0,
                        "avg_latency_sec": run.avg_latency_sec,
                    },
                )

        run.status = "cancelled" if cancel_event.is_set() else "completed"
        run.finished_at = datetime.now(timezone.utc)
        db.commit()

        broker.publish(
            run_id,
            "done",
            {
                "run_id": run_id,
                "status": run.status,
                "completed_items": run.completed_items,
                "total_items": run.total_items,
                "correct_items": run.correct_items,
                "accuracy": round((run.correct_items / run.completed_items) * 100.0, 2)
                if run.completed_items
                else 0.0,
            },
        )
    except Exception as exc:
        run = db.get(EvalRun, run_id)
        if run:
            run.status = "failed"
            run.error_message = str(exc)
            run.finished_at = datetime.now(timezone.utc)
            db.commit()
        broker.publish(run_id, "error", {"run_id": run_id, "error": str(exc)})
    finally:
        broker.clear_cancel(run_id)
        db.close()


def start_eval_run_background(run_id: int) -> None:
    t = threading.Thread(target=_execute_run_worker, args=(run_id,), daemon=True)
    t.start()
