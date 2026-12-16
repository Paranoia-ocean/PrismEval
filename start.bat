@echo off
chcp 65001 >nul
echo ============================================================
echo   PrismEval - LLM 评测与可观测平台 (http://127.0.0.1:8000)
echo ============================================================
cd /d "%~dp0backend"
if not exist ".venv\Scripts\python.exe" (
    echo [错误] 未检测到虚拟环境 backend\.venv，请先运行安装步骤。
    pause
    exit /b 1
)
start "" "http://127.0.0.1:8000"
".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000
pause
