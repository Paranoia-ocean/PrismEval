import { useEffect, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Scale, TrendingDown, TrendingUp, XCircle } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { api } from '../api';
import type { CompareResponse, RunSummary } from '../types';

interface Props {
  initialRunA?: number;
  initialRunB?: number;
}

export function ComparePage({ initialRunA, initialRunB }: Props) {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [runA, setRunA] = useState<number>(initialRunA || 0);
  const [runB, setRunB] = useState<number>(initialRunB || 0);
  const [diffFilter, setDiffFilter] = useState<string>('all');
  const [domainFilter, setDomainFilter] = useState<string>('');
  const [data, setData] = useState<CompareResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState<number>(0);

  useEffect(() => {
    api.listRuns().then((list) => {
      const completed = list.filter((r) => r.completed_items > 0);
      setRuns(completed);
      if (completed.length >= 2) {
        setRunA((prev) => prev || initialRunA || completed[0].id);
        setRunB((prev) => prev || initialRunB || completed[1].id);
      }
    });
  }, [initialRunA, initialRunB]);

  useEffect(() => {
    if (!runA || !runB || runA === runB) return;
    setLoading(true);
    api
      .compareRuns(runA, runB, diffFilter, domainFilter)
      .then((res) => {
        setData(res);
        setSelectedIdx(0);
      })
      .finally(() => setLoading(false));
  }, [runA, runB, diffFilter, domainFilter]);

  const biasChartData = data
    ? ['A', 'B', 'C', 'D'].map((opt) => ({
        option: opt,
        真实分布: data.run_a.option_bias.gt_distribution[opt] ?? 0,
        'Run A 预测': data.run_a.option_bias.pred_distribution[opt] ?? 0,
        'Run B 预测': data.run_b.option_bias.pred_distribution[opt] ?? 0,
      }))
    : [];

  const activeDiff = data?.diffs[selectedIdx] ?? null;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">A/B 实验对比与 McNemar 显著性检验</h1>
        <p className="mt-1 text-sm text-slate-400">
          严格配对检验两次实验（跨模型或跨 Prompt）的统计显著性差异、选项位置偏置消除效果，以及逐题 Side-by-Side 推理 Diff
        </p>
      </div>

      {/* Selector Bar */}
      <div className="grid grid-cols-1 items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/80 p-4 lg:grid-cols-11">
        <div className="lg:col-span-5">
          <label className="mb-1 block text-xs font-medium text-indigo-300">Run A (基准对照 Baseline)</label>
          <select
            value={runA}
            onChange={(e) => setRunA(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.accuracy.toFixed(1)}% ({r.completed_items}题)
              </option>
            ))}
          </select>
        </div>

        <div className="flex justify-center pt-4 lg:col-span-1">
          <button
            onClick={() => {
              const a = runA;
              setRunA(runB);
              setRunB(a);
            }}
            title="交换 A / B"
            className="rounded-lg border border-slate-700 bg-slate-800 p-2 text-slate-300 hover:border-indigo-500 hover:text-white"
          >
            <ArrowRightLeft className="h-4 w-4" />
          </button>
        </div>

        <div className="lg:col-span-5">
          <label className="mb-1 block text-xs font-medium text-cyan-300">Run B (实验候选 Candidate)</label>
          <select
            value={runB}
            onChange={(e) => setRunB(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
          >
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.accuracy.toFixed(1)}% ({r.completed_items}题)
              </option>
            ))}
          </select>
        </div>
      </div>

      {runA === runB && runA > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-4 text-sm text-amber-200">
          请选择两个不同的实验进行配对对比。
        </div>
      )}

      {loading && <div className="py-12 text-center text-sm text-slate-400">正在计算 McNemar 配对检验与分领域增益...</div>}

      {data && !loading && (
        <>
          {/* McNemar KPI Strip */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>配对净变化 (B - A)</span>
                {data.mcnemar.delta_b_minus_a >= 0 ? (
                  <TrendingUp className="h-4 w-4 text-emerald-400" />
                ) : (
                  <TrendingDown className="h-4 w-4 text-rose-400" />
                )}
              </div>
              <div
                className={`mt-2 tabular-nums text-3xl font-bold ${
                  data.mcnemar.delta_b_minus_a > 0
                    ? 'text-emerald-400'
                    : data.mcnemar.delta_b_minus_a < 0
                      ? 'text-rose-400'
                      : 'text-slate-200'
                }`}
              >
                {data.mcnemar.delta_b_minus_a >= 0 ? '+' : ''}
                {data.mcnemar.delta_b_minus_a.toFixed(2)}%
              </div>
              <div className="mt-1 text-xs text-slate-400 tabular-nums">
                A: {data.mcnemar.acc_a}% → B: {data.mcnemar.acc_b}% (n={data.mcnemar.n_paired})
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>McNemar 精确 p-value</span>
                <Scale className="h-4 w-4 text-indigo-400" />
              </div>
              <div className="mt-2 flex flex-wrap items-baseline gap-2">
                <span className="tabular-nums text-2xl font-bold text-white xl:text-3xl">
                  {data.mcnemar.p_value.toFixed(4)}
                </span>
                <span
                  className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${
                    data.mcnemar.p_value < 0.05
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : data.mcnemar.p_value < 0.1
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-slate-800 text-slate-400'
                  }`}
                >
                  {data.mcnemar.significance}
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400">
                {data.mcnemar.p_value < 0.05 ? '差异具有统计显著性 (α=0.05)' : '未达 0.05 统计显著性阈值'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-xs text-slate-400">提升 (A错 B对) vs 退化 (A对 B错)</div>
              <div className="mt-2 flex items-baseline gap-3 tabular-nums">
                <span className="text-2xl font-bold text-emerald-400">+{data.mcnemar.a_wrong_b_right}</span>
                <span className="text-slate-600">/</span>
                <span className="text-2xl font-bold text-rose-400">-{data.mcnemar.a_right_b_wrong}</span>
              </div>
              <div className="mt-1 text-xs text-slate-400 tabular-nums">
                双对 {data.mcnemar.both_correct} · 双错 {data.mcnemar.both_wrong}
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-4">
              <div className="text-xs text-slate-400">延迟与 Token 成本变化</div>
              <div className="mt-2 tabular-nums text-lg font-semibold text-white">
                {data.run_a.avg_latency_sec.toFixed(2)}s → {data.run_b.avg_latency_sec.toFixed(2)}s
              </div>
              <div className="mt-1 text-xs text-slate-400 tabular-nums">
                输出 Token：{data.run_a.avg_completion_tokens.toFixed(0)} → {data.run_b.avg_completion_tokens.toFixed(0)}
              </div>
            </div>
          </div>

          {/* Domain Delta & Option Bias Charts */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-6">
              <h2 className="text-sm font-semibold text-white">分领域准确率净增益 (Run B - Run A, 百分点)</h2>
              <p className="mb-3 text-xs text-slate-400">识别策略在哪些领域带来正向提升、在哪些领域发生“过度思考”回退</p>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.domain_deltas} margin={{ top: 8, right: 12, left: -10, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis
                      dataKey="domain"
                      interval={0}
                      tick={{ fill: '#94a3b8', fontSize: 10 }}
                      tickFormatter={(v: string) => (v.length > 6 ? `${v.slice(0, 6)}…` : v)}
                    />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} unit="%" />
                    <ReferenceLine y={0} stroke="#475569" />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: 8, fontSize: 12 }}
                    />
                    <Bar dataKey="delta_b_minus_a" name="净变化 (%)" radius={[4, 4, 0, 0]}>
                      {data.domain_deltas.map((entry) => (
                        <Cell
                          key={entry.domain}
                          fill={entry.delta_b_minus_a >= 0 ? '#10b981' : '#f43f5e'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-6">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">选项位置偏置审计 (A/B/C/D 分布 vs 真实标签)</h2>
                  <p className="text-xs text-slate-400">
                    Run A χ²={data.run_a.option_bias.chi2} (p={data.run_a.option_bias.p_value}) · Run B χ²=
                    {data.run_b.option_bias.chi2} (p={data.run_b.option_bias.p_value})
                  </p>
                </div>
              </div>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={biasChartData} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                    <XAxis dataKey="option" tick={{ fill: '#94a3b8', fontSize: 12 }} />
                    <YAxis tick={{ fill: '#94a3b8', fontSize: 11 }} unit="%" />
                    <Tooltip
                      contentStyle={{ backgroundColor: '#0f172a', border: '1px solid #334155', borderRadius: 8, fontSize: 12 }}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} />
                    <Bar dataKey="真实分布" fill="#64748b" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Run A 预测" fill="#6366f1" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Run B 预测" fill="#06b6d4" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Side-by-side Trace Diff Viewer */}
          <div className="rounded-xl border border-slate-800 bg-slate-900/80">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2">
                {[
                  { id: 'all', label: `全部 (${data.mcnemar.n_paired})` },
                  { id: 'improved', label: `仅看提升 A错B对 (${data.mcnemar.a_wrong_b_right})` },
                  { id: 'regressed', label: `仅看退化 A对B错 (${data.mcnemar.a_right_b_wrong})` },
                  { id: 'both_wrong', label: `双错 (${data.mcnemar.both_wrong})` },
                ].map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setDiffFilter(f.id)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                      diffFilter === f.id
                        ? 'bg-indigo-600 text-white'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <select
                value={domainFilter}
                onChange={(e) => setDomainFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="">全部领域</option>
                {data.domain_deltas.map((d) => (
                  <option key={d.domain} value={d.domain}>
                    {d.domain}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 divide-y divide-slate-800 lg:grid-cols-12 lg:divide-x lg:divide-y-0">
              {/* Left list */}
              <div className="max-h-[500px] divide-y divide-slate-800/70 overflow-y-auto lg:col-span-4">
                {data.diffs.map((row, idx) => (
                  <button
                    key={row.item_code}
                    onClick={() => setSelectedIdx(idx)}
                    className={`w-full px-4 py-3 text-left transition ${
                      idx === selectedIdx ? 'bg-indigo-500/10' : 'hover:bg-slate-800/50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-xs font-semibold text-white">{row.item_code}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          row.status === 'improved'
                            ? 'bg-emerald-500/20 text-emerald-300'
                            : row.status === 'regressed'
                              ? 'bg-rose-500/20 text-rose-300'
                              : row.status === 'both_wrong'
                                ? 'bg-amber-500/20 text-amber-300'
                                : 'bg-slate-800 text-slate-400'
                        }`}
                      >
                        {row.status === 'improved'
                          ? '↑ 提升'
                          : row.status === 'regressed'
                            ? '↓ 退化'
                            : row.status === 'both_wrong'
                              ? '双错'
                              : '双对'}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-xs text-slate-400">{row.question}</p>
                    <div className="mt-1.5 flex items-center gap-3 font-mono text-[11px] text-slate-500">
                      <span>{row.domain}</span>
                      <span>GT:{row.ground_truth}</span>
                      <span>A:{row.run_a.predicted || '∅'}</span>
                      <span>B:{row.run_b.predicted || '∅'}</span>
                    </div>
                  </button>
                ))}
                {data.diffs.length === 0 && (
                  <div className="p-8 text-center text-xs text-slate-500">当前筛选条件下无样本</div>
                )}
              </div>

              {/* Right Side-by-Side Inspector */}
              <div className="p-5 lg:col-span-8">
                {activeDiff ? (
                  <div className="space-y-4">
                    <div>
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span className="font-mono font-semibold text-indigo-300">{activeDiff.item_code}</span>
                        <span>·</span>
                        <span>{activeDiff.domain}</span>
                        <span>·</span>
                        <span>
                          标准答案：<b className="text-emerald-400">{activeDiff.ground_truth}</b>
                        </span>
                      </div>
                      <h3 className="mt-2 text-sm font-medium leading-relaxed text-white">{activeDiff.question}</h3>
                      <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {Object.entries(activeDiff.options).map(([k, v]) => (
                          <div
                            key={k}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs ${
                              k === activeDiff.ground_truth
                                ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-200'
                                : 'border-slate-800 bg-slate-950/70 text-slate-300'
                            }`}
                          >
                            <b className="mr-1.5 font-mono">{k}.</b>
                            {v}
                          </div>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                      {/* Run A */}
                      <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                          <span className="truncate text-xs font-semibold text-indigo-300">{data.run_a.name}</span>
                          <span className="inline-flex items-center gap-1 font-mono text-xs">
                            {activeDiff.run_a.is_correct ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-rose-400" />
                            )}
                            {activeDiff.run_a.predicted || '未解析'}
                          </span>
                        </div>
                        <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                          延迟 {activeDiff.run_a.latency_sec}s · 输出 {activeDiff.run_a.completion_tokens} tokens
                        </div>
                        <pre className="mt-2.5 max-h-60 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-300">
                          {activeDiff.run_a.raw_output || '(无输出)'}
                        </pre>
                      </div>

                      {/* Run B */}
                      <div className="rounded-xl border border-slate-800 bg-slate-950 p-3.5">
                        <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                          <span className="truncate text-xs font-semibold text-cyan-300">{data.run_b.name}</span>
                          <span className="inline-flex items-center gap-1 font-mono text-xs">
                            {activeDiff.run_b.is_correct ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                            ) : (
                              <XCircle className="h-3.5 w-3.5 text-rose-400" />
                            )}
                            {activeDiff.run_b.predicted || '未解析'}
                          </span>
                        </div>
                        <div className="mt-1.5 text-[11px] text-slate-500 tabular-nums">
                          延迟 {activeDiff.run_b.latency_sec}s · 输出 {activeDiff.run_b.completion_tokens} tokens
                        </div>
                        <pre className="mt-2.5 max-h-60 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-slate-300">
                          {activeDiff.run_b.raw_output || '(无输出)'}
                        </pre>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="flex h-64 items-center justify-center text-sm text-slate-500">
                    请从左侧选择一条样本查看 Side-by-Side 推理对比
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
