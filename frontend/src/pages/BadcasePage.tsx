import { useEffect, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  Download,
  Filter,
  Sparkles,
  UserCheck,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import type { BadcaseRow, CalibrationResponse, ProviderConfig, RunSummary } from '../types';

export function BadcasePage({ initialRunId }: { initialRunId?: number }) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<number | undefined>(initialRunId);
  const [auditStatus, setAuditStatus] = useState<string>('all');
  const [matrixFilter, setMatrixFilter] = useState<{ human?: string; judge?: string }>({});

  const [calib, setCalib] = useState<CalibrationResponse | null>(null);
  const [items, setItems] = useState<BadcaseRow[]>([]);
  const [total, setTotal] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);

  const [noteDraft, setNoteDraft] = useState('');
  const [saving, setSaving] = useState(false);
  const [autoNext, setAutoNext] = useState(true);
  const [judging, setJudging] = useState(false);
  const [judgeMsg, setJudgeMsg] = useState('');

  useEffect(() => {
    Promise.all([api.listRuns(), api.listProviders()]).then(([rList, pList]) => {
      setRuns(rList);
      setProviders(pList);
      if (!selectedRunId && rList.length > 0) {
        // Default to the run with existing audits (typically Qwen2.5-7B CoT) or first completed run
        const cotRun = rList.find((r) => r.name.includes('Qwen2.5-7B') && r.strategy === 'cot') || rList[0];
        setSelectedRunId(cotRun.id);
      }
    });
  }, []);

  const refresh = async (runId?: number) => {
    const [cRes, bRes] = await Promise.all([
      api.getCalibration(runId),
      api.listBadcases({
        run_id: runId,
        audit_status: auditStatus,
        human_label: matrixFilter.human,
        judge_label: matrixFilter.judge,
        limit: 150,
      }),
    ]);
    setCalib(cRes);
    setItems(bRes.items);
    setTotal(bRes.total);
    setActiveIdx((prev) => (prev < bRes.items.length ? prev : 0));
  };

  useEffect(() => {
    if (selectedRunId !== undefined) {
      refresh(selectedRunId);
    }
  }, [selectedRunId, auditStatus, matrixFilter]);

  const activeCase = items[activeIdx] || null;

  useEffect(() => {
    setNoteDraft(activeCase?.human_note || '');
  }, [activeCase?.trace_id]);

  const handleAssignHumanLabel = async (code: string) => {
    if (!activeCase || saving) return;
    setSaving(true);
    try {
      await api.saveHumanAudit(activeCase.trace_id, code, noteDraft);
      await refresh(selectedRunId);
      if (autoNext && activeIdx + 1 < items.length) {
        setActiveIdx((i) => i + 1);
      }
    } finally {
      setSaving(false);
    }
  };

  // Keyboard shortcuts 1-5 for rapid human triage
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!calib || !activeCase) return;
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < calib.taxonomy.length) {
        e.preventDefault();
        handleAssignHumanLabel(calib.taxonomy[idx].code);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [calib, activeCase, noteDraft, activeIdx, items.length, autoNext]);

  const handleBatchJudge = async () => {
    if (!selectedRunId) return;
    setJudging(true);
    setJudgeMsg('');
    try {
      const defProv = providers.find((p) => p.is_default) || providers[0];
      const res = await api.runBatchJudge({
        run_id: selectedRunId,
        provider_id: defProv?.id,
        limit: 20,
        overwrite: false,
      });
      setJudgeMsg(`已完成 ${res.judged_count} 条未归因 Badcase 的 LLM-as-a-Judge 自动裁判`);
      await refresh(selectedRunId);
    } finally {
      setJudging(false);
    }
  };

  const taxonomy = calib?.taxonomy || [];
  const labelMap = Object.fromEntries(taxonomy.map((t) => [t.code, t]));

  const distChartData = calib
    ? taxonomy.map((t) => ({
        name: t.label_cn.split('/')[0],
        code: t.code,
        'LLM 裁判初判': calib.calibration.judge_distribution[t.code] || 0,
        人工校准后: calib.calibration.human_distribution[t.code] || 0,
      }))
    : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">Badcase 归因与人机校准工作台</h1>
          <p className="mt-1 text-sm text-slate-400">
            结合 LLM-as-a-Judge 自动归因 + 人工快速复核（快捷键 1-5），实时计算 Cohen&apos;s κ 与混淆矩阵，识别裁判偏置并导出微调数据
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedRunId ?? ''}
            onChange={(e) => {
              setSelectedRunId(e.target.value ? Number(e.target.value) : undefined);
              setMatrixFilter({});
            }}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} ({r.completed_items - r.correct_items} 错题)
              </option>
            ))}
          </select>

          <button
            onClick={handleBatchJudge}
            disabled={judging || !selectedRunId}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-indigo-500 disabled:opacity-50"
          >
            <Bot className="h-4 w-4" />
            {judging ? '正在自动归因...' : '一键 LLM-as-a-Judge (最多20条)'}
          </button>

          <a
            href={`/api/badcases/export?fmt=jsonl${selectedRunId ? `&run_id=${selectedRunId}` : ''}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-indigo-500"
          >
            <Download className="h-3.5 w-3.5" /> 导出 JSONL
          </a>
          <a
            href={`/api/badcases/export?fmt=csv${selectedRunId ? `&run_id=${selectedRunId}` : ''}`}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-medium text-slate-200 hover:border-indigo-500"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </a>
        </div>
      </div>

      {judgeMsg && (
        <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {judgeMsg}
        </div>
      )}

      {/* Calibration Insights Banner */}
      {calib && calib.insights.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4">
          <div className="flex items-start gap-2.5">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div className="space-y-1 text-xs leading-relaxed text-amber-100">
              {calib.insights.map((msg, i) => (
                <div key={i}>{msg}</div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Calibration Analytics Row */}
      {calib && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* Kappa + Interactive Confusion Matrix */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">人机一致率 & 交互式混淆矩阵（点击单元格下钻）</h2>
                <p className="text-xs text-slate-400">
                  行 = 人工标注（真值），列 = LLM 自动裁判 · 双标样本 n={calib.calibration.n_paired} · 原始一致率{' '}
                  <b className="text-white">{calib.calibration.raw_agreement}%</b>
                </p>
              </div>
              <div className="flex items-center gap-2 rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1.5">
                <span className="text-xs text-cyan-200">Cohen&apos;s κ</span>
                <span className="tabular-nums text-lg font-bold text-cyan-300">
                  {calib.calibration.cohens_kappa.toFixed(4)}
                </span>
                <span className="text-[11px] text-cyan-200/80">{calib.calibration.interpretation}</span>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="text-slate-400">
                    <th className="border border-slate-800 bg-slate-950 px-2.5 py-2 text-left">人工 \ 裁判</th>
                    {taxonomy.slice(0, 4).map((col) => (
                      <th key={col.code} className="border border-slate-800 bg-slate-950 px-2 py-2 text-center">
                        {col.label_cn.split('/')[0]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {taxonomy.slice(0, 4).map((row) => (
                    <tr key={row.code}>
                      <td className="border border-slate-800 bg-slate-950/70 px-2.5 py-2 font-medium text-slate-200">
                        {row.label_cn.split('/')[0]}
                      </td>
                      {taxonomy.slice(0, 4).map((col) => {
                        const val = calib.calibration.confusion_matrix[row.code]?.[col.code] || 0;
                        const isDiag = row.code === col.code;
                        const isSelected = matrixFilter.human === row.code && matrixFilter.judge === col.code;
                        return (
                          <td key={col.code} className="border border-slate-800 p-1 text-center">
                            <button
                              disabled={val === 0}
                              onClick={() =>
                                setMatrixFilter(
                                  isSelected ? {} : { human: row.code, judge: col.code },
                                )
                              }
                              className={`w-full rounded py-2 tabular-nums font-semibold transition ${
                                isSelected
                                  ? 'ring-2 ring-indigo-400'
                                  : ''
                              } ${
                                val === 0
                                  ? 'text-slate-700'
                                  : isDiag
                                    ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                                    : 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/35'
                              }`}
                            >
                              {val}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {(matrixFilter.human || matrixFilter.judge) && (
              <div className="mt-2.5 flex items-center justify-between rounded-lg bg-indigo-500/10 px-3 py-1.5 text-xs text-indigo-200">
                <span>
                  已下钻过滤：人工={labelMap[matrixFilter.human || '']?.label_cn} × 裁判=
                  {labelMap[matrixFilter.judge || '']?.label_cn}
                </span>
                <button onClick={() => setMatrixFilter({})} className="underline hover:text-white">
                  清除下钻
                </button>
              </div>
            )}
          </div>

          {/* Calibrated vs Raw Distribution */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-5">
            <h2 className="text-sm font-semibold text-white">校准前后错因分布对比（LLM 裁判 vs 人工复核）</h2>
            <p className="mb-3 text-xs text-slate-400">
              直观展示人工校准如何修正裁判的误判并改变业务优化优先级
            </p>
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={distChartData} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis dataKey="name" tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: 8, fontSize: 12 }}
                  />
                  <Legend wrapperStyle={{ fontSize: 11 }} />
                  <Bar dataKey="LLM 裁判初判" fill="#8b5cf6" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="人工校准后" fill="#f43f5e" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </div>
      )}

      {/* Dual-Pane Human Triage Workbench */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Filter className="h-3.5 w-3.5 text-slate-400" />
            {[
              { id: 'all', label: '全部错题' },
              { id: 'disagreement', label: '人机分歧案例' },
              { id: 'human_done', label: '已人工复核' },
              { id: 'judged', label: '已自动裁判' },
              { id: 'unjudged', label: '待自动裁判' },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => {
                  setAuditStatus(tab.id);
                  setMatrixFilter({});
                }}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                  auditStatus === tab.id
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-400">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={autoNext}
                onChange={(e) => setAutoNext(e.target.checked)}
                className="rounded border-slate-600 bg-slate-900"
              />
              标注后自动跳转下一题
            </label>
            <span>共 {total} 条</span>
          </div>
        </div>

        <div className="grid grid-cols-1 divide-y divide-slate-800 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
          {/* Left Queue */}
          <div className="max-h-[540px] divide-y divide-slate-800/70 overflow-y-auto lg:col-span-4">
            {items.map((row, idx) => (
              <button
                key={row.trace_id}
                onClick={() => setActiveIdx(idx)}
                className={`w-full px-4 py-3 text-left transition ${
                  idx === activeIdx ? 'bg-indigo-500/10' : 'hover:bg-slate-800/40'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-xs font-semibold text-white">{row.item_code}</span>
                  <div className="flex items-center gap-1.5">
                    {row.is_disagreement && (
                      <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                        分歧
                      </span>
                    )}
                    {row.human_label ? (
                      <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] text-emerald-300">
                        已复核
                      </span>
                    ) : row.llm_judge_label ? (
                      <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] text-violet-300">
                        待复核
                      </span>
                    ) : (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        未归因
                      </span>
                    )}
                  </div>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-slate-400">{row.question}</p>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-slate-500">
                  <span>{row.domain}</span>
                  <span className="font-mono">
                    GT:{row.ground_truth} / Pred:{row.predicted || '∅'}
                  </span>
                </div>
              </button>
            ))}
            {items.length === 0 && (
              <div className="p-10 text-center text-xs text-slate-500">当前筛选条件下无 Badcase</div>
            )}
          </div>

          {/* Right Inspector & Annotator */}
          <div className="p-5 lg:col-span-8">
            {activeCase ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <span className="font-mono text-sm font-bold text-indigo-300">{activeCase.item_code}</span>
                    <span>·</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-200">{activeCase.domain}</span>
                    <span>·</span>
                    <span>
                      标准答案 <b className="text-emerald-400">{activeCase.ground_truth}</b> vs 模型预测{' '}
                      <b className="text-rose-400">{activeCase.predicted || '未提取'}</b>
                    </span>
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    第 {activeIdx + 1} / {items.length} 条
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-950 p-4">
                  <p className="text-sm font-medium leading-relaxed text-white">{activeCase.question}</p>
                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {Object.entries(activeCase.options).map(([k, v]) => {
                      const isGt = k === activeCase.ground_truth;
                      const isPred = k === activeCase.predicted;
                      return (
                        <div
                          key={k}
                          className={`rounded-lg border px-3 py-2 text-xs ${
                            isGt
                              ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-200'
                              : isPred
                                ? 'border-rose-500/60 bg-rose-500/10 text-rose-200'
                                : 'border-slate-800 bg-slate-900/60 text-slate-300'
                          }`}
                        >
                          <b className="mr-1.5 font-mono">{k}.</b>
                          {v}
                          {isGt && <span className="ml-1.5 text-[10px] font-semibold text-emerald-400">[正确答案]</span>}
                          {isPred && !isGt && (
                            <span className="ml-1.5 text-[10px] font-semibold text-rose-400">[模型误选]</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Model Output + LLM Judge Side by Side */}
                <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
                  <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5 md:col-span-7">
                    <div className="mb-2 flex items-center justify-between text-xs text-slate-400">
                      <span className="font-semibold text-slate-200">被测模型完整输出 (Trace)</span>
                      <span className="tabular-nums">
                        {activeCase.latency_sec}s · {activeCase.completion_tokens} tok
                      </span>
                    </div>
                    <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-300">
                      {activeCase.raw_output || '(空输出)'}
                    </pre>
                  </div>

                  <div className="rounded-xl border border-violet-500/30 bg-violet-500/5 p-3.5 md:col-span-5">
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-violet-300">
                      <Bot className="h-3.5 w-3.5" />
                      LLM-as-a-Judge 裁判结论
                    </div>
                    {activeCase.llm_judge_label ? (
                      <div className="space-y-2">
                        <div className="inline-flex items-center gap-1.5 rounded-md bg-violet-500/20 px-2.5 py-1 text-xs font-semibold text-violet-200">
                          {activeCase.llm_judge_label_cn} ({activeCase.llm_judge_label})
                        </div>
                        <p className="text-xs leading-relaxed text-slate-300">{activeCase.llm_judge_reason}</p>
                        <div className="text-[11px] text-slate-500">裁判模型：{activeCase.llm_judge_model}</div>
                      </div>
                    ) : (
                      <div className="flex h-24 items-center gap-2 text-xs text-slate-400">
                        <AlertCircle className="h-4 w-4 text-slate-500" />
                        尚未运行自动裁判，可点击右上角按钮批量归因或直接人工标注。
                      </div>
                    )}
                  </div>
                </div>

                {/* Human Rapid Labeling Bar */}
                <div className="rounded-xl border border-indigo-500/30 bg-indigo-500/5 p-4">
                  <div className="mb-2.5 flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-200">
                      <UserCheck className="h-4 w-4 text-indigo-400" />
                      人工校准标签（支持键盘数字键 1-5 极速标注）
                    </div>
                    {activeCase.human_label && (
                      <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
                        <Check className="h-3.5 w-3.5" /> 当前已标：{activeCase.human_label_cn}
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-5">
                    {taxonomy.map((t, idx) => {
                      const selected = activeCase.human_label === t.code;
                      return (
                        <button
                          key={t.code}
                          disabled={saving}
                          onClick={() => handleAssignHumanLabel(t.code)}
                          className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition ${
                            selected
                              ? 'border-indigo-400 bg-indigo-600 text-white shadow-lg shadow-indigo-600/20'
                              : 'border-slate-700 bg-slate-900 text-slate-200 hover:border-indigo-400/60 hover:bg-slate-800'
                          }`}
                        >
                          <span className="flex w-full items-center justify-between text-[11px] font-semibold">
                            <span>{t.label_cn.split('/')[0]}</span>
                            <kbd className="rounded bg-black/30 px-1.5 py-0.5 font-mono text-[10px]">
                              {idx + 1}
                            </kbd>
                          </span>
                          <span className={`mt-0.5 font-mono text-[10px] ${selected ? 'text-indigo-100' : 'text-slate-500'}`}>
                            {t.code}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3 flex gap-2">
                    <input
                      type="text"
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder="可选：补充人工复核备注（如：否定词导致裁判误判、缺少具体准则知识...）"
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500"
                    />
                    {activeCase.human_label && (
                      <button
                        onClick={() => handleAssignHumanLabel(activeCase.human_label)}
                        disabled={saving}
                        className="rounded-lg border border-indigo-500/50 bg-indigo-500/20 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-500/30"
                      >
                        保存备注
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm text-slate-500">
                请从左侧选择一条错题开始归因复核
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
