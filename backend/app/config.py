from __future__ import annotations

import os
from pathlib import Path
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
PROJECT_ROOT = BACKEND_DIR.parent
SEED_BUNDLE_DIR = BACKEND_DIR / "seed_bundle"

load_dotenv(BACKEND_DIR / ".env")
load_dotenv(PROJECT_ROOT / ".env")

DEMO_MODE = os.getenv("PRISMEVAL_DEMO_MODE", "false").strip().lower() in ("1", "true", "yes", "on")

DEFAULT_DB_PATH = PROJECT_ROOT / "data" / "prismeval.db"
DB_PATH = Path(os.getenv("PRISMEVAL_DB_PATH", str(DEFAULT_DB_PATH)))
if not DB_PATH.is_absolute():
    DB_PATH = (BACKEND_DIR / DB_PATH).resolve()
DB_PATH.parent.mkdir(parents=True, exist_ok=True)

DEFAULT_BASE_URL = os.getenv("PRISMEVAL_DEFAULT_BASE_URL", "https://api.siliconflow.cn/v1")
DEFAULT_API_KEY = os.getenv("PRISMEVAL_DEFAULT_API_KEY", "")
DEFAULT_MODEL = os.getenv("PRISMEVAL_DEFAULT_MODEL", "Qwen/Qwen2.5-7B-Instruct")
DEFAULT_JUDGE_MODEL = os.getenv("PRISMEVAL_JUDGE_MODEL", "Qwen/Qwen2.5-32B-Instruct")

BADCASE_TAXONOMY = [
    {
        "code": "KNOWLEDGE_GAP",
        "label_cn": "专业概念/法规幻觉",
        "color": "#f43f5e",
        "description": "缺少领域专业知识、法规条文记忆错误或虚构概念定义",
    },
    {
        "code": "CALC_ERROR",
        "label_cn": "数值计算/公式错误",
        "color": "#f59e0b",
        "description": "公式选择错误、代入失误、分母混淆或算术计算偏差",
    },
    {
        "code": "LOGIC_MISREAD",
        "label_cn": "审题偏差/逻辑跳步",
        "color": "#8b5cf6",
        "description": "忽略否定词、遗漏题干约束条件或推理链条逻辑断裂",
    },
    {
        "code": "FORMAT_OR_CONTRADICTION",
        "label_cn": "结论矛盾/格式截断",
        "color": "#06b6d4",
        "description": "分析过程正确但最终选项自相矛盾，或输出超长被截断",
    },
    {
        "code": "OTHER",
        "label_cn": "其他/题目争议",
        "color": "#64748b",
        "description": "参考答案存疑、多选歧义或接口异常导致失败",
    },
]

BADCASE_CODE_TO_CN = {item["code"]: item["label_cn"] for item in BADCASE_TAXONOMY}
