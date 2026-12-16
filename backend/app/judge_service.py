from __future__ import annotations

import json
import re
from typing import Any

from openai import OpenAI

from .config import BADCASE_CODE_TO_CN
from .database import DatasetItem, EvalTrace, ProviderConfig

JUDGE_SYSTEM_PROMPT = """你是一位资深的 LLM 评测质量专家，负责对模型的错题（Bad Case）进行根因归类。
请严格从以下 5 个标准标签中选择唯一最准确的一项：
1. KNOWLEDGE_GAP（专业概念/法规幻觉）：模型缺乏该领域具体制度条款、准则或定义知识，哪怕题干包含“不正确/不属于”等否定词，只要错因是不了解具体条款内容，均归此类。
2. CALC_ERROR（数值计算/公式错误）：公式误用、分母混淆、算术或概率计算失误。
3. LOGIC_MISREAD（审题偏差/逻辑跳步）：知识本身无误，但明确看反题干要求、遗漏限定条件或推理跳步。
4. FORMAT_OR_CONTRADICTION（结论矛盾/格式截断）：推理过程得出了正确结论但最终选错选项，或输出被截断未给出有效答案。
5. OTHER（其他/题目争议）：接口异常、参考答案存疑或其他无法归类情况。

请仅返回 JSON 对象，格式严格如下：
{"label": "KNOWLEDGE_GAP", "reason": "一句话精炼归因说明（不超过45字）"}"""


def _heuristic_judge(trace: EvalTrace, item: DatasetItem | None) -> tuple[str, str]:
    """Deterministic fallback judge when running in Mock/offline mode."""
    raw = (trace.raw_output or "").strip()
    question = item.question if item else ""
    domain = trace.domain or ""

    if trace.error:
        return ("OTHER", f"推理接口调用失败：{trace.error[:35]}")
    if not trace.predicted or not trace.format_compliant:
        return ("FORMAT_OR_CONTRADICTION", "输出达到长度上限或格式未遵循，未能提取合法最终选项")
    if trace.ground_truth and trace.ground_truth in raw[-100:] and trace.predicted != trace.ground_truth:
        return ("FORMAT_OR_CONTRADICTION", "推理末尾提及正确选项但最终作答自相矛盾")
    if any(k in domain for k in ("精算", "概率", "统计", "计算")) or re.search(r"\d+%|\d+\.\d+|公式|比率|均值|方差", question):
        return ("CALC_ERROR", "定量公式或数值计算过程出现分母/代入偏差导致结果错误")
    if any(k in question for k in ("不正确", "不属于", "错误的是", "除外")):
        return ("KNOWLEDGE_GAP", "含否定词专业条款题，对特定制度细则存在概念盲区")
    if len(raw) < 12:
        return ("KNOWLEDGE_GAP", "Zero-shot 直接输出错误选项，反映领域专业知识储备不足")
    return ("LOGIC_MISREAD", "选项排除推理出现逻辑跳步或未能完整贴合题干约束条件")


def judge_single_trace(
    trace: EvalTrace,
    item: DatasetItem | None,
    provider: ProviderConfig | None,
    judge_model: str | None = None,
) -> dict[str, Any]:
    """Run LLM-as-a-Judge (or heuristic fallback in mock mode) on a failed trace."""
    use_mock = (provider is None) or (provider.provider_type == "mock") or (not provider.api_key)
    model_name = judge_model or (provider.judge_model if provider else "heuristic-judge-v1")

    if use_mock:
        label, reason = _heuristic_judge(trace, item)
        return {
            "judge_model": f"{model_name} (Sim)" if provider and provider.provider_type == "mock" else "PrismEval-Heuristic-Judge",
            "label": label,
            "reason": reason,
        }

    options_str = ""
    if item and item.options_json:
        try:
            opts = json.loads(item.options_json)
            options_str = " | ".join(f"{k}: {v}" for k, v in opts.items())
        except json.JSONDecodeError:
            options_str = item.options_json

    user_content = (
        f"领域：{trace.domain}\n"
        f"题干：{item.question if item else trace.item_code}\n"
        f"选项：{options_str}\n"
        f"标准答案：{trace.ground_truth}\n"
        f"模型预测：{trace.predicted or '(未提取到)'}\n"
        f"模型原始输出：\n{(trace.raw_output or '(空)')[:1200]}"
    )

    try:
        client = OpenAI(
            api_key=provider.api_key,
            base_url=provider.base_url or "https://api.openai.com/v1",
            timeout=45.0,
        )
        resp = client.chat.completions.create(
            model=model_name,
            messages=[
                {"role": "system", "content": JUDGE_SYSTEM_PROMPT},
                {"role": "user", "content": user_content},
            ],
            temperature=0.0,
            max_tokens=200,
        )
        text = (resp.choices[0].message.content or "").strip() if resp.choices else ""
        m = re.search(r"\{[\s\S]*\}", text)
        parsed = json.loads(m.group(0)) if m else json.loads(text)
        label = str(parsed.get("label", "OTHER")).strip().upper()
        if label not in BADCASE_CODE_TO_CN:
            label = "OTHER"
        reason = str(parsed.get("reason", "")).strip() or "自动裁判未给出详细理由"
        return {"judge_model": model_name, "label": label, "reason": reason}
    except Exception:
        label, reason = _heuristic_judge(trace, item)
        return {
            "judge_model": f"{model_name} (Fallback)",
            "label": label,
            "reason": f"[降级归因] {reason}",
        }
