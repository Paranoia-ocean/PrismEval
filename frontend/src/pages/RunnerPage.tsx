import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Code2,
  Cpu,
  Play,
  Plus,
  Radio,
  Save,
  Square,
  XCircle,
} from 'lucide-react';
import { api } from '../api';
import type { DatasetSummary, PromptTemplate, ProviderConfig, RunSummary } from '../types';

interface LiveTraceEvent {
  trace_id: number;
  item_code: string;
  domain: string;
  ground_truth: string;
  predicted: string;
  is_correct: boolean;
  format_compliant: boolean;
  latency_sec: number;
  completion_tokens: number;
}

export function RunnerPage({ onRunFinished }: { onRunFinished?: () => void }) {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [prompts, setPrompts] = useState<PromptTemplate[]>([]);
  const [providers, setProviders] = useState<ProviderConfig[]>([]);

  // Form state
  const [runName, setRunName] = useState('');
  const [datasetId, setDatasetId] = useState<number>(0);
  const [promptId, setPromptId] = useState<number>(0);
  const [providerId, setProviderId] = useState<number>(0);
  const [modelId, setModelId] = useState('Qwen/Qwen2.5-7B-Instruct');
  const [sampleLimit, setSampleLimit] = useState<number>(20);
  const [concurrency, setConcurrency] = useState<number>(4);
  const [temperature, setTemperature] = useState<number>(0);
  const [maxTokens, setMaxTokens] = useState<number>(512);
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState('');

  // Live SSE console state
  const [activeRun, setActiveRun] = useState<RunSummary | null>(null);
  const [liveStatus, setLiveStatus] = useState<string>('idle');
  const [liveProgress, setLiveProgress] = useState({ completed: 0, total: 0, accuracy: 0, avgLatency: 0 });
  const [liveTraces, setLiveTraces] = useState<LiveTraceEvent[]>([]);
  const esRef = useRef<EventSource | null>(null);

  // Prompt editor state
  const [editingPrompt, setEditingPrompt] = useState<Partial<PromptTemplate> | null>(null);
  const [savingPrompt, setSavingPrompt] = useState(false);

  const loadAll = async () => {
    const [ds, ps, prs] = await Promise.all([
      api.listDatasets(),
      api.listPrompts(),
      api.listProviders(),
    ]);
    setDatasets(ds);
    setPrompts(ps);
    setProviders(prs);
    if (ds.length && !datasetId) setDatasetId(ds[0].id);
    if (ps.length && !promptId) setPromptId(ps[ps.length - 1].id);
    if (prs.length && !providerId) {
      const def = prs.find((x) => x.is_default) || prs[0];
      setProviderId(def.id);
      setModelId(def.default_model);
    }
  };

  useEffect(() => {
    loadAll();
    return () => {
      esRef.current?.close();
    };
  }, []);

  const selectedPrompt = prompts.find((p) => p.id === promptId);
  const selectedProvider = providers.find((p) => p.id === providerId);
  const selectedDataset = datasets.find((d) => d.id === datasetId);

  const attachStream = (run: RunSummary) => {
    esRef.current?.close();
    setActiveRun(run);
    setLiveStatus('running');
    setLiveTraces([]);
    setLiveProgress({ completed: 0, total: run.total_items, accuracy: 0, avgLatency: 0 });

    const es = new EventSource(`/api/runs/${run.id}/stream`);
    esRef.current = es;

    es.addEventListener('snapshot', (ev) => {
      const d = JSON.parse((ev as MessageEvent).data);
      setLiveStatus(d.status);
      setLiveProgress({
        completed: d.completed_items,
        total: d.total_items,
        accuracy: d.accuracy,
        avgLatency: d.avg_latency_sec || 0,
      });
      if (Array.isArray(d.recent_traces) && d.recent_traces.length > 0) {
        setLiveTraces((prev) => {
          const seen = new Set(prev.map((x) => x.trace_id));
          const merged = [...prev];
          for (const tr of d.recent_traces as LiveTraceEvent[]) {
            if (!seen.has(tr.trace_id)) {
              merged.push(tr);
              seen.add(tr.trace_id);
            }
          }
          return merged.slice(0, 60);
        });
      }
    });

    es.addEventListener('trace', (ev) => {
      const d = JSON.parse((ev as MessageEvent).data);
      setLiveProgress({
        completed: d.completed_items,
        total: d.total_items,
        accuracy: d.accuracy,
        avgLatency: d.avg_latency_sec,
      });
      setLiveTraces((prev) => {
        if (prev.some((x) => x.trace_id === d.trace_id)) return prev;
        return [d, ...prev].slice(0, 60);
      });
    });

    es.addEventListener('done', (ev) => {
      const d = JSON.parse((ev as MessageEvent).data);
      setLiveStatus(d.status);
      setLiveProgress((prev) => ({
        ...prev,
        completed: d.completed_items,
        total: d.total_items,
        accuracy: d.accuracy,
      }));
      es.close();
      onRunFinished?.();
    });

    es.addEventListener('error', () => {
      es.close();
    });
  };

  const handleStartRun = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLaunching(true);
    try {
      const autoName =
        runName.trim() ||
        `${modelId.split('/').pop()} · ${selectedPrompt?.strategy || 'eval'} (${new Date().toLocaleTimeString('zh-CN', { hour12: false })})`;
      const created = await api.startRun({
        name: autoName,
        dataset_id: datasetId,
        prompt_id: promptId,
        provider_id: providerId,
        model_id: modelId,
        temperature,
        max_tokens: maxTokens,
        concurrency,
        sample_limit: sampleLimit > 0 ? sampleLimit : null,
      });
      setRunName('');
      attachStream(created);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLaunching(false);
    }
  };

  const handleCancel = async () => {
    if (!activeRun) return;
    await api.cancelRun(activeRun.id);
  };

  const handleSavePrompt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPrompt?.name || !editingPrompt.user_template) return;
    setSavingPrompt(true);
    try {
      if (editingPrompt.id) {
        await api.updatePrompt(editingPrompt.id, editingPrompt);
      } else {
        const created = await api.createPrompt({
          name: editingPrompt.name,
          version: editingPrompt.version || 'v1.0',
          strategy: editingPrompt.strategy || 'cot',
          system_prompt: editingPrompt.system_prompt || '',
          user_template: editingPrompt.user_template,
          answer_regex:
            editingPrompt.answer_regex ||
            '(?:最终答案|答案|Answer)\\s*[:：]?\\s*\\*{0,2}([ABCD])\\*{0,2}',
          description: editingPrompt.description || '',
        });
        setPromptId(created.id);
      }
      setEditingPrompt(null);
      await loadAll();
    } finally {
      setSavingPrompt(false);
    }
  };

  const pct = liveProgress.total > 0 ? Math.round((liveProgress.completed / liveProgress.total) * 100) : 0;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-white">在线评测运行器 & Prompt 工坊</h1>
        <p className="mt-1 text-sm text-slate-400">
          配置模型、数据集与 Prompt 版本，通过多线程并发 + SSE 实时流式观测每一条 Trace 的生成、耗时与准确率
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Launch Form */}
        <form
          onSubmit={handleStartRun}
          className="space-y-4 rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-5"
        >
          <div className="flex items-center gap-2 border-b border-slate-800 pb-3">
            <Cpu className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">新建实时评测任务</h2>
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-400">实验名称（留空自动生成）</label>
            <input
              type="text"
              value={runName}
              onChange={(e) => setRunName(e.target.value)}
              placeholder="例如：Qwen2.5-7B · CoT v2 审题强化验证"
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">评测数据集</label>
              <select
                value={datasetId}
                onChange={(e) => setDatasetId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                {datasets.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.item_count}题)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">Prompt 模板版本</label>
              <select
                value={promptId}
                onChange={(e) => setPromptId(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                {prompts.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.version})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">模型推理服务</label>
              <select
                value={providerId}
                onChange={(e) => {
                  const id = Number(e.target.value);
                  setProviderId(id);
                  const found = providers.find((x) => x.id === id);
                  if (found) setModelId(found.default_model);
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-400">模型 ID</label>
              <input
                type="text"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          {selectedProvider && selectedProvider.provider_type === 'openai_compatible' && !selectedProvider.has_api_key && (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
              提示：当前所选 OpenAI 兼容服务尚未配置 API Key，启动后将自动安全降级至本地演示模拟器。如需调用真实模型，请前往左侧“模型与 API 设置”。
            </div>
          )}

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <label className="mb-1 block text-xs text-slate-400">
                抽样题数 {selectedDataset ? `(共${selectedDataset.item_count})` : ''}
              </label>
              <input
                type="number"
                min={1}
                max={selectedDataset?.item_count || 500}
                value={sampleLimit}
                onChange={(e) => setSampleLimit(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 tabular-nums text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">并发线程</label>
              <input
                type="number"
                min={1}
                max={16}
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 tabular-nums text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Temperature</label>
              <input
                type="number"
                step={0.1}
                min={0}
                max={1.5}
                value={temperature}
                onChange={(e) => setTemperature(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 tabular-nums text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Max Tokens</label>
              <input
                type="number"
                min={32}
                max={4096}
                step={32}
                value={maxTokens}
                onChange={(e) => setMaxTokens(Number(e.target.value))}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 tabular-nums text-sm text-white"
              />
            </div>
          </div>

          {selectedPrompt && (
            <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Prompt 预览 · {selectedPrompt.strategy}</span>
                <span>{selectedPrompt.version}</span>
              </div>
              <p className="mt-1.5 line-clamp-3 whitespace-pre-wrap font-mono text-[11px] text-slate-300">
                {selectedPrompt.system_prompt}
              </p>
            </div>
          )}

          <button
            type="submit"
            disabled={launching || liveStatus === 'running'}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-medium text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Play className="h-4 w-4" />
            {launching ? '正在创建实验...' : liveStatus === 'running' ? '评测流运行中...' : '启动实时并发评测'}
          </button>
        </form>

        {/* Right: Live SSE Execution Monitor */}
        <div className="flex flex-col rounded-xl border border-slate-800 bg-slate-900/80 p-5 xl:col-span-7">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Radio
                className={`h-4 w-4 ${liveStatus === 'running' ? 'animate-pulse text-emerald-400' : 'text-slate-400'}`}
              />
              <h2 className="text-sm font-semibold text-white">
                实时 SSE 评测流控制台 {activeRun ? `· ${activeRun.name}` : ''}
              </h2>
            </div>
            {liveStatus === 'running' && (
              <button
                onClick={handleCancel}
                className="inline-flex items-center gap-1.5 rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/20"
              >
                <Square className="h-3 w-3" /> 中止实验
              </button>
            )}
          </div>

          {/* Live Progress Bar & Metrics */}
          <div className="mt-4 space-y-3">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-xs text-slate-400">完成进度</div>
                <div className="mt-1 tabular-nums text-xl font-bold text-white">
                  {liveProgress.completed} / {liveProgress.total}
                  <span className="ml-1.5 text-xs font-normal text-indigo-400">{pct}%</span>
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-xs text-slate-400">实时准确率</div>
                <div className="mt-1 tabular-nums text-xl font-bold text-emerald-400">
                  {liveProgress.accuracy.toFixed(2)}%
                </div>
              </div>
              <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-3">
                <div className="text-xs text-slate-400">平均延迟</div>
                <div className="mt-1 tabular-nums text-xl font-bold text-cyan-400">
                  {liveProgress.avgLatency.toFixed(2)}s
                </div>
              </div>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full transition-all duration-300 ${
                  liveStatus === 'completed'
                    ? 'bg-emerald-500'
                    : liveStatus === 'cancelled'
                      ? 'bg-amber-500'
                      : 'bg-indigo-500'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>

          {/* Live Trace Feed */}
          <div className="mt-4 flex-1 overflow-hidden rounded-lg border border-slate-800 bg-slate-950">
            <div className="flex items-center justify-between border-b border-slate-800 px-3 py-2 text-xs text-slate-400">
              <span>实时 Trace 事件流（按完成顺序推送）</span>
              <span className="font-mono uppercase">{liveStatus}</span>
            </div>
            <div className="h-64 divide-y divide-slate-800/70 overflow-y-auto font-mono text-xs">
              {liveTraces.map((tr) => (
                <div key={tr.trace_id} className="flex items-center justify-between px-3 py-2 hover:bg-slate-900/70">
                  <div className="flex items-center gap-2.5">
                    {tr.is_correct ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-rose-400" />
                    )}
                    <span className="font-semibold text-slate-200">{tr.item_code}</span>
                    <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                      {tr.domain}
                    </span>
                  </div>
                  <div className="flex items-center gap-4 tabular-nums text-slate-400">
                    <span>
                      GT:<b className="ml-0.5 text-slate-200">{tr.ground_truth}</b> → Pred:
                      <b className={`ml-0.5 ${tr.is_correct ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {tr.predicted || '∅'}
                      </b>
                    </span>
                    <span>{tr.latency_sec.toFixed(2)}s</span>
                    <span>{tr.completion_tokens} tok</span>
                  </div>
                </div>
              ))}
              {liveTraces.length === 0 && (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-slate-500">
                  <span>等待发起实验...</span>
                  <span className="text-[11px]">支持在 Mock 模拟器下 2 秒跑完 20 题演示完整 SSE 流</span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Prompt Studio Section */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
        <div className="mb-4 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-indigo-400" />
            <h2 className="text-sm font-semibold text-white">Prompt 模板版本库（支持变量插值与正则提取器）</h2>
          </div>
          <button
            onClick={() =>
              setEditingPrompt({
                name: '',
                version: 'v1.0',
                strategy: 'cot_custom',
                system_prompt: '你是一位严谨的金融评测专家。请分步推理并在最后输出“最终答案：X”。',
                user_template: '【领域】{{domain}}\n【题目】{{question}}\n\n{{options}}\n\n请给出推理与最终答案：',
                answer_regex: '(?:最终答案|答案|Answer)\\s*[:：]?\\s*\\*{0,2}([ABCD])\\*{0,2}',
                description: '',
              })
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 px-3 py-1.5 text-xs font-medium text-indigo-300 hover:bg-indigo-500/20"
          >
            <Plus className="h-3.5 w-3.5" /> 新建 Prompt 版本
          </button>
        </div>

        {editingPrompt && (
          <form onSubmit={handleSavePrompt} className="mb-5 space-y-3 rounded-lg border border-indigo-500/40 bg-slate-950 p-4">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <input
                required
                placeholder="模板名称"
                value={editingPrompt.name || ''}
                onChange={(e) => setEditingPrompt({ ...editingPrompt, name: e.target.value })}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
              <input
                placeholder="版本号 (如 v2.1)"
                value={editingPrompt.version || ''}
                onChange={(e) => setEditingPrompt({ ...editingPrompt, version: e.target.value })}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
              <input
                placeholder="策略标识 (zero_shot / cot / cot_v2)"
                value={editingPrompt.strategy || ''}
                onChange={(e) => setEditingPrompt({ ...editingPrompt, strategy: e.target.value })}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-sm text-white"
              />
            </div>
            <textarea
              rows={2}
              placeholder="System Prompt"
              value={editingPrompt.system_prompt || ''}
              onChange={(e) => setEditingPrompt({ ...editingPrompt, system_prompt: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200"
            />
            <textarea
              rows={3}
              required
              placeholder="User Prompt 模板，支持 {{question}}、{{options}}、{{domain}}"
              value={editingPrompt.user_template || ''}
              onChange={(e) => setEditingPrompt({ ...editingPrompt, user_template: e.target.value })}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-slate-200"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingPrompt(null)}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={savingPrompt}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
              >
                <Save className="h-3.5 w-3.5" /> 保存模板
              </button>
            </div>
          </form>
        )}

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          {prompts.map((p) => (
            <div
              key={p.id}
              className={`flex flex-col justify-between rounded-xl border p-4 transition ${
                p.id === promptId
                  ? 'border-indigo-500/70 bg-indigo-500/5'
                  : 'border-slate-800 bg-slate-950/60 hover:border-slate-700'
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-white">{p.name}</span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] text-indigo-300">
                    {p.version}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">{p.description}</p>
                <pre className="mt-3 max-h-24 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-900 p-2.5 font-mono text-[11px] text-slate-300">
                  {p.system_prompt}
                </pre>
              </div>
              <div className="mt-3 flex items-center justify-between pt-2 text-xs">
                <button
                  onClick={() => setEditingPrompt(p)}
                  className="text-slate-400 hover:text-white"
                >
                  编辑模板
                </button>
                <button
                  onClick={() => setPromptId(p.id)}
                  className="font-medium text-indigo-400 hover:text-indigo-300"
                >
                  {p.id === promptId ? '✓ 已选中用于评测' : '选用此模板'}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
