import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Database,
  Play,
  ShieldAlert,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
  ZAxis,
} from 'recharts';
import { api } from '../api';
import type { DatasetSummary, OverviewResponse, RunSummary } from '../types';

const SERIES_COLORS = ['#6366f1', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#8b5cf6'];

interface Props {
  onNavigate: (tab: string, payload?: { runA?: number; runB?: number; badcaseRunId?: number }) => void;
}

export function OverviewPage({ onNavigate }: Props) {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedDataset, setSelectedDataset] = useState<number | undefined>(undefined);
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async (dsId?: number) => {
    setLoading(true);
    try {
      const [ov, ds] = await Promise.all([api.getOverview(dsId), api.listDatasets()]);
      setData(ov);
      setDatasets(ds);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(selectedDataset);
  }, [selectedDataset]);

  const handleDeleteRun = async (run: RunSummary) => {
    if (!confirm(`确定删除实验 “${run.name}” 及其全部 Trace 记录吗？`)) return;
    try {
      await api.deleteRun(run.id);
      load(selectedDataset);
    } catch (err) {
      alert((err as Error).message);
    }
  };

  if (loading && !data) {
    return (
      <div className="flex h-64 items-center justify-center text-slate-400">
        正在加载观测台指标与实验数据...
      </div>
    );
  }
  if (!data) return null;

  const { kpis, leaderboard, domain_comparison, chart_run_names } = data;
  const completedRuns = leaderboard.filter((r) => r.status === 'completed' && r.completed_items > 0);
  const scatterData = completedRuns.map((r, i) => ({
    name: r.name,
    latency: r.avg_latency_sec,
    accuracy: r.accuracy,
    tokens: Math.max(10, Math.round(r.avg_completion_tokens)),
    color: SERIES_COLORS[i % SERIES_COLORS.length],
  }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">总览观测台</h1>
          <p className="mt-1 text-sm text-slate-400">
            实时追踪模型评测准确率（95% Wilson CI）、选项位置偏置、延迟成本权衡与人机裁判校准一致性
          </p>
        </div>
        <div className="flex items-center gap-3">
          <select
            value={selectedDataset ?? ''}
            onChange={(e) => setSelectedDataset(e.target.value ? Number(e.target.value) : undefined)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="">全部评测数据集</option>
            {datasets.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name} ({d.item_count}题)
              </option>
            ))}
          </select>
          <button
            onClick={() => onNavigate('runner')}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500"
          >
            <Play className="h-4 w-4" />
            发起实时评测
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>累计评测 Traces</span>
            <Activity className="h-4 w-4 text-indigo-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="tabular-nums text-3xl font-bold text-white">{kpis.total_traces.toLocaleString()}</span>
            <span className="text-xs text-slate-400">{kpis.run_count} 次实验 · {kpis.dataset_count} 个数据集</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>最高准确率实验</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="tabular-nums text-3xl font-bold text-emerald-400">{kpis.best_accuracy.toFixed(2)}%</span>
          </div>
          <p className="mt-1 truncate text-xs text-slate-400" title={kpis.best_run_name}>
            {kpis.best_run_name}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>人机裁判一致率 (Cohen&apos;s κ)</span>
            <Sparkles className="h-4 w-4 text-cyan-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="tabular-nums text-3xl font-bold text-cyan-400">{kpis.cohens_kappa.toFixed(4)}</span>
            <span className="text-xs text-slate-400">n={kpis.kappa_paired} 双标样本</span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            {kpis.cohens_kappa < 0.65 && kpis.kappa_paired > 0
              ? '存在裁判系统性偏置，建议进入校准台复核'
              : '人机归因一致性状态正常'}
          </p>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
          <div className="flex items-center justify-between text-xs font-medium text-slate-400">
            <span>Badcase 人工复核进度</span>
            <ShieldAlert className="h-4 w-4 text-rose-400" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="tabular-nums text-3xl font-bold text-white">{kpis.human_audited}</span>
            <span className="text-xs text-slate-400">/ {kpis.total_badcases} 错题（已自动裁判 {kpis.total_audits}）</span>
          </div>
          <button
            onClick={() => onNavigate('badcases')}
            className="mt-1.5 text-xs font-medium text-indigo-400 hover:text-indigo-300"
          >
            前往 Badcase 归因校准台 →
          </button>
        </div>
      </div>

      {/* Charts Row */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-7">
          <div className="mb-4 flex items-center justify-between">
            <div>
              <h2 className="text-sm font-semibold text-white">分领域准确率横向对比 (%)</h2>
              <p className="text-xs text-slate-400">直观洞察不同模型与 CoT 策略在定量计算 vs 概念理解领域的异质性</p>
            </div>
          </div>
          <div className="h-72">
            {domain_comparison.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={domain_comparison} margin={{ top: 8, right: 12, left: -12, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis
                    dataKey="domain"
                    interval={0}
                    tick={{ fill: '#94a3b8', fontSize: 10 }}
                    tickFormatter={(v: string) => (v.length > 6 ? `${v.slice(0, 6)}…` : v)}
                  />
                  <YAxis domain={[0, 100]} tick={{ fill: '#94a3b8', fontSize: 11 }} unit="%" />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#0f172a',
                      border: '1px solid #334155',
                      borderRadius: '0.5rem',
                      fontSize: '12px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  {chart_run_names.slice(0, 4).map((name, idx) => (
                    <Bar
                      key={name}
                      dataKey={name}
                      fill={SERIES_COLORS[idx % SERIES_COLORS.length]}
                      radius={[4, 4, 0, 0]}
                    />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">
                暂无已完成实验数据
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-white">精度 vs 延迟-Token 帕累托前沿</h2>
            <p className="text-xs text-slate-400">横轴平均延迟(s)，纵轴准确率(%)，气泡大小代表平均输出 Token</p>
          </div>
          <div className="h-72">
            {scatterData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <ScatterChart margin={{ top: 12, right: 16, bottom: 8, left: -8 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#1e293b" />
                  <XAxis
                    type="number"
                    dataKey="latency"
                    name="平均延迟"
                    unit="s"
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                  />
                  <YAxis
                    type="number"
                    dataKey="accuracy"
                    name="准确率"
                    unit="%"
                    domain={['auto', 'auto']}
                    tick={{ fill: '#94a3b8', fontSize: 11 }}
                  />
                  <ZAxis type="number" dataKey="tokens" range={[80, 460]} name="平均输出Tokens" />
                  <Tooltip
                    cursor={{ strokeDasharray: '3 3' }}
                    content={({ payload }) => {
                      if (!payload || !payload.length) return null;
                      const pt = payload[0].payload;
                      return (
                        <div className="rounded-lg border border-slate-700 bg-slate-900 p-2.5 text-xs shadow-xl">
                          <div className="font-semibold text-white">{pt.name}</div>
                          <div className="mt-1 space-y-0.5 text-slate-300 tabular-nums">
                            <div>准确率：{pt.accuracy}%</div>
                            <div>平均延迟：{pt.latency}s</div>
                            <div>平均输出：{pt.tokens} tokens</div>
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Scatter data={scatterData} fill="#6366f1" />
                </ScatterChart>
              </ResponsiveContainer>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-slate-500">
                暂无帕累托数据
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Leaderboard Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">实验排行榜与统计审计（含 Wilson 95% CI & 选项偏置检验）</h2>
          </div>
          <span className="text-xs text-slate-400">共 {leaderboard.length} 条实验</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-800/80 text-xs uppercase text-slate-400">
                <th className="px-5 py-3 font-medium">实验名称 / 模型</th>
                <th className="px-3 py-3 font-medium">策略</th>
                <th className="px-3 py-3 font-medium">准确率 (95% Wilson CI)</th>
                <th className="px-3 py-3 font-medium">Macro-F1</th>
                <th className="px-3 py-3 font-medium">指令遵循</th>
                <th className="px-3 py-3 font-medium">延迟 (均值 / P95)</th>
                <th className="px-3 py-3 font-medium">输出 Token</th>
                <th className="px-3 py-3 font-medium">选项偏置 (χ²)</th>
                <th className="px-5 py-3 text-right font-medium">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {leaderboard.map((run) => (
                <tr key={run.id} className="transition hover:bg-slate-800/40">
                  <td className="px-5 py-3.5">
                    <div className="font-medium text-white">{run.name}</div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-slate-400">
                      <span className="font-mono text-slate-300">{run.model_id}</span>
                      <span>·</span>
                      <span>{run.completed_items}/{run.total_items} 题</span>
                      {run.status !== 'completed' && (
                        <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                          {run.status}
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-3.5">
                    <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-200">
                      {run.strategy}
                    </span>
                  </td>
                  <td className="px-3 py-3.5 tabular-nums">
                    <div className="font-semibold text-white">{run.accuracy.toFixed(2)}%</div>
                    <div className="text-[11px] text-slate-400">
                      [{run.ci_low.toFixed(1)}%, {run.ci_high.toFixed(1)}%]
                    </div>
                  </td>
                  <td className="px-3 py-3.5 tabular-nums text-slate-200">{run.macro_f1.toFixed(2)}%</td>
                  <td className="px-3 py-3.5 tabular-nums">
                    <span className={run.format_compliance >= 98 ? 'text-emerald-400' : 'text-amber-300'}>
                      {run.format_compliance.toFixed(1)}%
                    </span>
                  </td>
                  <td className="px-3 py-3.5 tabular-nums text-slate-300">
                    {run.avg_latency_sec.toFixed(2)}s{' '}
                    <span className="text-xs text-slate-500">/ {run.p95_latency_sec.toFixed(2)}s</span>
                  </td>
                  <td className="px-3 py-3.5 tabular-nums text-slate-300">
                    {run.avg_completion_tokens.toFixed(1)}
                  </td>
                  <td className="px-3 py-3.5">
                    {run.option_bias.is_biased ? (
                      <span
                        title={`χ²=${run.option_bias.chi2}, p=${run.option_bias.p_value}`}
                        className="inline-flex items-center gap-1 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-300"
                      >
                        <AlertTriangle className="h-3 w-3" />
                        偏置 p={run.option_bias.p_value.toFixed(3)}
                      </span>
                    ) : (
                      <span
                        title={`χ²=${run.option_bias.chi2}, p=${run.option_bias.p_value}`}
                        className="inline-flex items-center rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-medium text-emerald-300"
                      >
                        均衡 p={run.option_bias.p_value.toFixed(2)}
                      </span>
                    )}
                  </td>
                  <td className="px-5 py-3.5 text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() =>
                          onNavigate('compare', {
                            runA: run.id,
                            runB: leaderboard.find((x) => x.id !== run.id && x.dataset_id === run.dataset_id)?.id,
                          })
                        }
                        title="发起 A/B 显著性对比"
                        className="rounded-md border border-slate-700 p-1.5 text-slate-300 transition hover:border-indigo-500 hover:text-indigo-300"
                      >
                        <ArrowRightLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => onNavigate('badcases', { badcaseRunId: run.id })}
                        title="查看该实验的 Badcase 归因"
                        className="rounded-md border border-slate-700 p-1.5 text-slate-300 transition hover:border-rose-500 hover:text-rose-300"
                      >
                        <ShieldAlert className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => handleDeleteRun(run)}
                        title="删除实验"
                        className="rounded-md border border-slate-700 p-1.5 text-slate-400 transition hover:border-rose-500 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {leaderboard.length === 0 && (
                <tr>
                  <td colSpan={9} className="px-5 py-10 text-center text-slate-500">
                    暂无评测实验，点击右上角“发起实时评测”立即开始！
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
