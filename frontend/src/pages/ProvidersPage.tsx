import { useEffect, useState } from 'react';
import { CheckCircle2, KeyRound, Plus, Plug, Save, Trash2, XCircle } from 'lucide-react';
import { api } from '../api';
import type { ProviderConfig } from '../types';

export function ProvidersPage() {
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [editing, setEditing] = useState<(Partial<ProviderConfig> & { api_key?: string }) | null>(null);
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; msg: string }>>({});
  const [testingId, setTestingId] = useState<number | null>(null);

  const load = async () => {
    setProviders(await api.listProviders());
  };

  useEffect(() => {
    load();
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editing?.name) return;
    try {
      if (editing.id) {
        await api.updateProvider(editing.id, editing);
      } else {
        await api.createProvider({
          name: editing.name,
          provider_type: editing.provider_type || 'openai_compatible',
          base_url: editing.base_url || 'https://api.siliconflow.cn/v1',
          api_key: editing.api_key || '',
          default_model: editing.default_model || 'Qwen/Qwen2.5-7B-Instruct',
          judge_model: editing.judge_model || 'Qwen/Qwen2.5-32B-Instruct',
          is_default: Boolean(editing.is_default),
        });
      }
      setEditing(null);
      await load();
    } catch (err) {
      alert((err as Error).message);
    }
  };

  const handleTest = async (id: number) => {
    setTestingId(id);
    try {
      const res = await api.testProvider(id);
      setTestResults((prev) => ({
        ...prev,
        [id]: res.ok
          ? { ok: true, msg: `连通成功 (${res.latency_ms}ms) · 回复: ${res.reply}` }
          : { ok: false, msg: res.error || '连通性测试失败' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const handleDelete = async (p: ProviderConfig) => {
    if (!confirm(`确定删除服务配置 “${p.name}” 吗？`)) return;
    try {
      await api.deleteProvider(p.id);
      await load();
    } catch (err) {
      alert((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">模型与 API 服务设置</h1>
          <p className="mt-1 text-sm text-slate-400">
            统一管理任意 OpenAI 兼容推理接口（SiliconFlow / DeepSeek / OpenAI / Ollama），API Key 仅后端脱敏存储
          </p>
        </div>
        <button
          onClick={() =>
            setEditing({
              name: '',
              provider_type: 'openai_compatible',
              base_url: 'https://api.deepseek.com/v1',
              api_key: '',
              default_model: 'deepseek-chat',
              judge_model: 'deepseek-chat',
              is_default: false,
            })
          }
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
        >
          <Plus className="h-4 w-4" /> 添加模型服务
        </button>
      </div>

      {editing && (
        <form onSubmit={handleSave} className="space-y-4 rounded-xl border border-indigo-500/40 bg-slate-900 p-5">
          <div className="text-sm font-semibold text-white">
            {editing.id ? `编辑服务：${editing.name}` : '新增模型服务配置'}
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-400">配置名称</label>
              <input
                required
                value={editing.name || ''}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="例如：SiliconFlow 生产环境"
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">服务类型</label>
              <select
                value={editing.provider_type || 'openai_compatible'}
                onChange={(e) =>
                  setEditing({ ...editing, provider_type: e.target.value as 'openai_compatible' | 'mock' })
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              >
                <option value="openai_compatible">OpenAI 兼容 API</option>
                <option value="mock">本地演示模拟器 (Mock)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Base URL</label>
              <input
                value={editing.base_url || ''}
                onChange={(e) => setEditing({ ...editing, base_url: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">
                API Key {editing.id && editing.has_api_key ? '(留空则保持原 Key 不变)' : ''}
              </label>
              <input
                type="password"
                value={editing.api_key || ''}
                onChange={(e) => setEditing({ ...editing, api_key: e.target.value })}
                placeholder="sk-..."
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">默认被测模型 ID</label>
              <input
                value={editing.default_model || ''}
                onChange={(e) => setEditing({ ...editing, default_model: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">默认 LLM-as-a-Judge 裁判模型 ID</label>
              <input
                value={editing.judge_model || ''}
                onChange={(e) => setEditing({ ...editing, judge_model: e.target.value })}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={Boolean(editing.is_default)}
              onChange={(e) => setEditing({ ...editing, is_default: e.target.checked })}
            />
            设为默认推理与裁判服务
          </label>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(null)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              <Save className="h-3.5 w-3.5" /> 保存配置
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {providers.map((p) => {
          const test = testResults[p.id];
          return (
            <div key={p.id} className="rounded-xl border border-slate-800 bg-slate-900/80 p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-indigo-400" />
                    <h2 className="font-semibold text-white">{p.name}</h2>
                    {p.is_default && (
                      <span className="rounded-full bg-indigo-500/20 px-2 py-0.5 text-[10px] font-medium text-indigo-300">
                        默认
                      </span>
                    )}
                  </div>
                  <div className="mt-1 font-mono text-xs text-slate-400">{p.base_url}</div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => setEditing({ ...p, api_key: '' })}
                    className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300 hover:border-indigo-500"
                  >
                    编辑
                  </button>
                  <button
                    onClick={() => handleDelete(p)}
                    className="rounded-md border border-slate-700 p-1.5 text-slate-400 hover:text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-4 space-y-1.5 rounded-lg bg-slate-950/70 p-3 font-mono text-xs text-slate-300">
                <div>默认模型：{p.default_model}</div>
                <div>裁判模型：{p.judge_model}</div>
                <div>
                  API Key：
                  {p.provider_type === 'mock' ? (
                    <span className="text-emerald-400">无需 Key（本地零成本模拟）</span>
                  ) : p.has_api_key ? (
                    <span className="text-emerald-400">{p.api_key_masked}</span>
                  ) : (
                    <span className="text-amber-300">未配置（点击编辑填入）</span>
                  )}
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between gap-3">
                <button
                  onClick={() => handleTest(p.id)}
                  disabled={testingId === p.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-white hover:border-indigo-500 disabled:opacity-50"
                >
                  <Plug className="h-3.5 w-3.5" />
                  {testingId === p.id ? '测试中...' : '连通性测试'}
                </button>
                {test && (
                  <span
                    className={`inline-flex items-center gap-1 text-xs ${
                      test.ok ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {test.ok ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
                    <span className="max-w-xs truncate" title={test.msg}>
                      {test.msg}
                    </span>
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
