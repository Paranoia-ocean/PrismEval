from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field


class ProviderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    provider_type: Literal["openai_compatible", "mock"] = "openai_compatible"
    base_url: str = ""
    api_key: str = ""
    default_model: str = "Qwen/Qwen2.5-7B-Instruct"
    judge_model: str = "Qwen/Qwen2.5-32B-Instruct"
    is_default: bool = False


class ProviderUpdate(BaseModel):
    name: str | None = None
    provider_type: Literal["openai_compatible", "mock"] | None = None
    base_url: str | None = None
    api_key: str | None = None
    default_model: str | None = None
    judge_model: str | None = None
    is_default: bool | None = None


class ProviderOut(BaseModel):
    id: int
    name: str
    provider_type: str
    base_url: str
    has_api_key: bool
    api_key_masked: str
    default_model: str
    judge_model: str
    is_default: bool
    created_at: datetime


class PromptCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    version: str = "v1.0"
    strategy: str = "zero_shot"
    system_prompt: str = ""
    user_template: str = Field(..., min_length=1)
    answer_regex: str = r"(?:最终答案|答案|Answer)\s*[:：]?\s*([ABCD])|^\s*([ABCD])(?:\s|[.,。]|$)"
    description: str = ""


class PromptUpdate(BaseModel):
    name: str | None = None
    version: str | None = None
    strategy: str | None = None
    system_prompt: str | None = None
    user_template: str | None = None
    answer_regex: str | None = None
    description: str | None = None


class PromptOut(BaseModel):
    id: int
    name: str
    version: str
    strategy: str
    system_prompt: str
    user_template: str
    answer_regex: str
    description: str
    created_at: datetime


class RunCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    dataset_id: int
    prompt_id: int
    provider_id: int
    model_id: str = Field(..., min_length=1, max_length=200)
    temperature: float = Field(0.0, ge=0.0, le=2.0)
    max_tokens: int = Field(512, ge=16, le=8192)
    concurrency: int = Field(4, ge=1, le=20)
    sample_limit: int | None = Field(default=20, ge=1, le=5000)


class JudgeBatchRequest(BaseModel):
    run_id: int
    provider_id: int | None = None
    judge_model: str | None = None
    trace_ids: list[int] | None = None
    limit: int = Field(20, ge=1, le=200)
    overwrite: bool = False


class HumanAuditUpdate(BaseModel):
    human_label: str = Field(..., max_length=64)
    human_note: str = ""


class DatasetItemInput(BaseModel):
    item_code: str = ""
    domain: str = "通用"
    question: str
    options: dict[str, str] = Field(default_factory=dict)
    ground_truth: str = ""
    metadata: dict[str, Any] = Field(default_factory=dict)


class DatasetCreateJson(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    description: str = ""
    task_type: Literal["mcq", "open_qa"] = "mcq"
    items: list[DatasetItemInput] = Field(..., min_length=1)
