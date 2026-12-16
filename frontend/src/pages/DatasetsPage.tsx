import { useEffect, useState } from 'react';
import { Database, Search, Trash2, Upload } from 'lucide-react';
import { api } from '../api';
import type { DatasetItemRow, DatasetSummary } from '../types';

export function DatasetsPage() {
  const [datasets, setDatasets] = useState<DatasetSummary[]>([]);
  const [selectedId, setSelectedId] = useState<number>(0);
  const [items, setItems] = useState<DatasetItemRow[]>([]);
  const [totalItems, setTotalItems] = useState(0);
  const [domainFilter, setDomainFilter] = useState('');
  const [searchQ, setSearchQ] = useState('');

  // Upload form
  const [showUpload, setShowUpload] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadDesc, setUploadDesc] = useState('');
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState('');

  const loadDatasets = async () => {
    const list = await api.listDatasets();
    setDatasets(list);
    if (list.length > 0 && !selectedId) {
      setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    loadDatasets();
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    api
      .listDatasetItems(selectedId, {
        domain: domainFilter || undefined,
        q: searchQ || undefined,
        limit: 80,
      })
      .then((res) => {
        setItems(res.items);
        setTotalItems(res.total);
      });
  }, [selectedId, domainFilter, searchQ]);

  const activeDs = datasets.find((d) => d.id === selectedId) || null;

  const handleUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile || !uploadName.trim()) return;
    setUploading(true);
    setUploadErr('');
    try {
      const fd = new FormData();
      fd.append('name', uploadName.trim());
      fd.append('description', uploadDesc.trim());
      fd.append('task_type', 'mcq');
      fd.append('file', uploadFile);
      const created = await api.uploadDataset(fd);
      setShowUpload(false);
      setUploadName('');
      setUploadDesc('');
      setUploadFile(null);
      await loadDatasets();
      setSelectedId(created.id);
    } catch (err) {
      setUploadErr((err as Error).message);
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (ds: DatasetSummary) => {
    if (!confirm(`确定删除数据集 “${ds.name}” 及关联实验吗？`)) return;
    try {
      await api.deleteDataset(ds.id);
      setSelectedId(0);
      await loadDatasets();
    } catch (err) {
      alert((err as Error).message);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-white">评测数据集中心</h1>
          <p className="mt-1 text-sm text-slate-400">
            管理多领域评测基准集，自动执行标准答案分布均衡性审计（χ² 拟合优度检验），支持上传自定义 CSV / JSONL 题库
          </p>
        </div>
        <button
          onClick={() => setShowUpload((v) => !v)}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
        >
          <Upload className="h-4 w-4" />
          导入自定义数据集 (CSV / JSONL)
        </button>
      </div>

      {showUpload && (
        <form
          onSubmit={handleUpload}
          className="space-y-3 rounded-xl border border-indigo-500/40 bg-slate-900 p-5"
        >
          <div className="text-sm font-semibold text-white">上传评测集文件</div>
          <p className="text-xs text-slate-400">
            支持包含 <code className="text-indigo-300">question</code>、<code className="text-indigo-300">option_a..d</code>、
            <code className="text-indigo-300">ground_truth</code>、<code className="text-indigo-300">domain</code> 字段的 CSV 或 JSONL 文件。
          </p>
          {uploadErr && <div className="text-xs text-rose-400">{uploadErr}</div>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <input
              required
              placeholder="数据集名称"
              value={uploadName}
              onChange={(e) => setUploadName(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <input
              placeholder="简要描述（可选）"
              value={uploadDesc}
              onChange={(e) => setUploadDesc(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
            <input
              required
              type="file"
              accept=".csv,.jsonl,.json"
              onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-300"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowUpload(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={uploading}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-medium text-white hover:bg-indigo-500"
            >
              {uploading ? '正在导入...' : '确认导入'}
            </button>
          </div>
        </form>
      )}

      {/* Dataset Cards */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {datasets.map((ds) => (
          <div
            key={ds.id}
            onClick={() => {
              setSelectedId(ds.id);
              setDomainFilter('');
            }}
            className={`cursor-pointer rounded-xl border p-5 transition ${
              ds.id === selectedId
                ? 'border-indigo-500 bg-indigo-500/5'
                : 'border-slate-800 bg-slate-900/80 hover:border-slate-700'
            }`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Database className="h-4 w-4 text-indigo-400" />
                  <h2 className="font-semibold text-white">{ds.name}</h2>
                </div>
                <p className="mt-1 text-xs text-slate-400">{ds.description}</p>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleDelete(ds);
                }}
                className="rounded p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                title="删除数据集"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 flex flex-wrap gap-1.5">
              {Object.entries(ds.domains).map(([dom, cnt]) => (
                <span key={dom} className="rounded-md bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                  {dom} · {cnt}
                </span>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-3 text-xs text-slate-400">
              <span>
                共 <b className="text-white">{ds.item_count}</b> 题 · 已关联 <b className="text-white">{ds.run_count}</b> 次实验
              </span>
              {ds.label_balance && (
                <span className="font-mono text-[11px]">
                  GT 分布 A:{ds.label_balance.distribution.A}% B:{ds.label_balance.distribution.B}% C:
                  {ds.label_balance.distribution.C}% D:{ds.label_balance.distribution.D}% (χ² p=
                  {ds.label_balance.p_value})
                </span>
              )}
            </div>
          </div>
        ))}
      </div>

      {/* Item Explorer */}
      {activeDs && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/80">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
            <div className="text-sm font-semibold text-white">
              样本明细浏览 · {activeDs.name}（匹配 {totalItems} 题）
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-500" />
                <input
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="搜索题干或编号..."
                  className="rounded-lg border border-slate-700 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-white"
                />
              </div>
              <select
                value={domainFilter}
                onChange={(e) => setDomainFilter(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-white"
              >
                <option value="">全部领域</option>
                {Object.keys(activeDs.domains).map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="max-h-[460px] divide-y divide-slate-800/70 overflow-y-auto">
            {items.map((it) => (
              <div key={it.id} className="px-5 py-3.5 hover:bg-slate-800/30">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-indigo-300">{it.item_code}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">{it.domain}</span>
                  </div>
                  <span className="rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                    答案：{it.ground_truth}
                  </span>
                </div>
                <p className="mt-1.5 text-sm text-slate-200">{it.question}</p>
                <div className="mt-2 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {Object.entries(it.options).map(([k, v]) => (
                    <div key={k} className="text-xs text-slate-400">
                      <b className="mr-1 font-mono text-slate-300">{k}.</b>
                      {v}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
