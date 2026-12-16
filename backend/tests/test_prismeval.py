from __future__ import annotations

import atexit
import os
import sys
import tempfile
import time
from pathlib import Path

# Point tests at an isolated temp database before importing app
_tmp_dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
os.environ["PRISMEVAL_DB_PATH"] = str(Path(_tmp_dir.name) / "test_prismeval.db")

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient

from app.database import engine
from app.main import app
from app.stats_engine import (
    cohens_kappa_and_confusion,
    macro_f1,
    mcnemar_paired_test,
    option_bias_test,
    wilson_ci,
)


@atexit.register
def _dispose_test_db():
    engine.dispose()
    _tmp_dir.cleanup()


def test_stats_engine_exact_math():
    # Wilson CI sanity
    lo, hi = wilson_ci(221, 300)
    assert abs(lo - 0.6841) < 0.002
    assert abs(hi - 0.7833) < 0.002

    # McNemar exact test: 43 vs 15 discordant pairs (n=300)
    a = [True] * 178 + [True] * 43 + [False] * 15 + [False] * 64
    b = [True] * 178 + [False] * 43 + [True] * 15 + [False] * 64
    res = mcnemar_paired_test(a, b)
    assert res["a_right_b_wrong"] == 43
    assert res["a_wrong_b_right"] == 15
    assert abs(res["p_value"] - 0.00031) < 0.0002
    assert res["significance"] == "***"

    # Macro-F1
    f1 = macro_f1(["A", "B", "C", "D"], ["A", "B", "C", "D"])
    assert abs(f1 - 1.0) < 1e-6

    # Option bias test
    y_true = ["A"] * 25 + ["B"] * 25 + ["C"] * 25 + ["D"] * 25
    y_pred_biased = ["A"] * 60 + ["B"] * 15 + ["C"] * 15 + ["D"] * 10
    bias = option_bias_test(y_true, y_pred_biased)
    assert bias["is_biased"] is True
    assert bias["p_value"] < 0.001

    # Cohen's Kappa on FinLLM 49-case confusion matrix (expected ~0.4997)
    human = (
        ["CALC_ERROR"] * 12
        + ["KNOWLEDGE_GAP"] * 22
        + ["LOGIC_MISREAD"] * 10
        + ["FORMAT_OR_CONTRADICTION"] * 5
    )
    judge = (
        ["CALC_ERROR"] * 10
        + ["LOGIC_MISREAD"] * 1
        + ["FORMAT_OR_CONTRADICTION"] * 1
        + ["KNOWLEDGE_GAP"] * 5
        + ["LOGIC_MISREAD"] * 17
        + ["LOGIC_MISREAD"] * 10
        + ["FORMAT_OR_CONTRADICTION"] * 5
    )
    calib = cohens_kappa_and_confusion(
        human,
        judge,
        ["KNOWLEDGE_GAP", "CALC_ERROR", "LOGIC_MISREAD", "FORMAT_OR_CONTRADICTION", "OTHER"],
    )
    assert calib["n_paired"] == 49
    assert abs(calib["raw_agreement"] - 61.22) < 0.1
    assert abs(calib["cohens_kappa"] - 0.4997) < 0.002


def test_end_to_end_api_lifecycle():
    with TestClient(app) as client:
        # 1. Health & Overview
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"

        ov = client.get("/api/overview").json()
        assert ov["kpis"]["dataset_count"] >= 1
        assert ov["kpis"]["total_traces"] >= 0

        # 2. Upload custom CSV dataset
        csv_content = (
            "id,domain,question,option_a,option_b,option_c,option_d,ground_truth\n"
            "T1,专业会计,赊销商品会同时增加什么,负债与费用,资产与收入,权益与成本,现金与负债,B\n"
            "T2,精算与概率统计,标准正态分布的均值是,1,0,2,-1,B\n"
            "T3,经济学,完全竞争长期经济利润为,正数,负数,零,无穷大,C\n"
            "T4,商业伦理与合规,反洗钱核心原则不包括,KYC,风险为本,隐瞒可疑交易,持续监控,C\n"
            "T5,市场营销与商业分析,毛利率分母通常是,成本,售价,税费,折扣,B\n"
            "T6,专业会计,活页账簿平时是否需要先装订,必须装订,不需要装订,随机决定,仅年末装订,B\n"
        )
        up = client.post(
            "/api/datasets/upload",
            data={"name": "Unit-Test-Dataset", "description": "pytest dataset", "task_type": "mcq"},
            files={"file": ("unit.csv", csv_content.encode("utf-8"), "text/csv")},
        )
        assert up.status_code == 200, up.text
        ds_id = up.json()["id"]
        assert up.json()["item_count"] == 6

        # 3. Fetch prompts & mock provider
        prompts = client.get("/api/prompts").json()
        providers = client.get("/api/providers").json()
        mock_provider = next(p for p in providers if p["provider_type"] == "mock")

        # 4. Launch two live runs (Zero-shot vs CoT) on custom dataset
        run_a = client.post(
            "/api/runs",
            json={
                "name": "Test Run A Zero-Shot",
                "dataset_id": ds_id,
                "prompt_id": prompts[0]["id"],
                "provider_id": mock_provider["id"],
                "model_id": "Qwen/Qwen2.5-7B-Instruct",
                "temperature": 0.0,
                "max_tokens": 64,
                "concurrency": 3,
                "sample_limit": 6,
            },
        ).json()
        run_b = client.post(
            "/api/runs",
            json={
                "name": "Test Run B CoT v2",
                "dataset_id": ds_id,
                "prompt_id": prompts[-1]["id"],
                "provider_id": mock_provider["id"],
                "model_id": "Qwen/Qwen2.5-32B-Instruct",
                "temperature": 0.0,
                "max_tokens": 512,
                "concurrency": 3,
                "sample_limit": 6,
            },
        ).json()

        # Wait up to 8s for both mock runs to finish
        for _ in range(40):
            sa = client.get(f"/api/runs/{run_a['id']}").json()
            sb = client.get(f"/api/runs/{run_b['id']}").json()
            if sa["status"] == "completed" and sb["status"] == "completed":
                break
            time.sleep(0.2)

        assert sa["status"] == "completed"
        assert sa["completed_items"] == 6
        assert sb["status"] == "completed"
        assert sb["completed_items"] == 6

        # 5. Compare Run A vs Run B
        cmp_res = client.get(f"/api/compare?run_a={run_a['id']}&run_b={run_b['id']}")
        assert cmp_res.status_code == 200
        cmp_data = cmp_res.json()
        assert cmp_data["mcnemar"]["n_paired"] == 6

        # 6. Batch LLM Judge + Human Audit + Calibration + Export
        badcases = client.get(f"/api/badcases?run_id={run_a['id']}").json()
        if badcases["total"] > 0:
            j_res = client.post(
                "/api/badcases/judge",
                json={"run_id": run_a["id"], "provider_id": mock_provider["id"], "limit": 10},
            )
            assert j_res.status_code == 200
            first_trace_id = badcases["items"][0]["trace_id"]
            h_res = client.put(
                f"/api/badcases/trace/{first_trace_id}/audit",
                json={"human_label": "KNOWLEDGE_GAP", "human_note": "单元测试人工复核"},
            )
            assert h_res.status_code == 200
            assert h_res.json()["human_label"] == "KNOWLEDGE_GAP"

        cal = client.get(f"/api/badcases/calibration?run_id={run_a['id']}").json()
        assert "calibration" in cal

        exp = client.get(f"/api/badcases/export?run_id={run_a['id']}&fmt=csv")
        assert exp.status_code == 200


def test_demo_mode_guards(monkeypatch):
    import app.main as main_mod

    monkeypatch.setattr(main_mod, "DEMO_MODE", True)
    with TestClient(app) as client:
        h = client.get("/api/health").json()
        assert h["demo_mode"] is True

        # Destructive deletes and custom external provider mutations must be blocked (403)
        runs = client.get("/api/runs").json()
        assert len(runs) >= 1
        del_resp = client.delete(f"/api/runs/{runs[0]['id']}")
        assert del_resp.status_code == 403

        prov_resp = client.post(
            "/api/providers",
            json={
                "name": "Malicious External",
                "provider_type": "openai_compatible",
                "base_url": "http://169.254.169.254/latest",
                "api_key": "sk-test",
            },
        )
        assert prov_resp.status_code == 403

