import { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Database,
  LayoutDashboard,
  PlayCircle,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { api } from './api';
import { BadcasePage } from './pages/BadcasePage';
import { ComparePage } from './pages/ComparePage';
import { DatasetsPage } from './pages/DatasetsPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProvidersPage } from './pages/ProvidersPage';
import { RunnerPage } from './pages/RunnerPage';

type TabKey = 'overview' | 'runner' | 'compare' | 'badcases' | 'datasets' | 'providers';

const NAV_ITEMS: Array<{ id: TabKey; label: string; desc: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: '总览观测台', desc: '排行榜 · Wilson CI · 帕累托', icon: LayoutDashboard },
  { id: 'runner', label: '在线评测与 Prompt', desc: 'SSE 实时流 · 模板版本库', icon: PlayCircle },
  { id: 'compare', label: 'A/B 对比与检验', desc: 'McNemar · 偏置 · Diff', icon: ArrowRightLeft },
  { id: 'badcases', label: 'Badcase 校准台', desc: 'LLM Judge · 人工复核 · κ', icon: ShieldAlert },
  { id: 'datasets', label: '评测数据集', desc: '导入 CSV/JSONL · 分布审计', icon: Database },
  { id: 'providers', label: '模型与 API 设置', desc: 'OpenAI 兼容 · 连通测试', icon: Settings },
];

export default function App() {
  const [tab, setTab] = useState<TabKey>('overview');
  const [demoMode, setDemoMode] = useState<boolean>(false);
  const [comparePreset, setComparePreset] = useState<{ runA?: number; runB?: number }>({});
  const [badcaseRunId, setBadcaseRunId] = useState<number | undefined>(undefined);

  useEffect(() => {
    api
      .getHealth()
      .then((h) => setDemoMode(Boolean(h.demo_mode)))
      .catch(() => {});
  }, []);

  const handleNavigate = (
    nextTab: string,
    payload?: { runA?: number; runB?: number; badcaseRunId?: number },
  ) => {
    if (payload?.runA || payload?.runB) {
      setComparePreset({ runA: payload.runA, runB: payload.runB });
    }
    if (payload?.badcaseRunId) {
      setBadcaseRunId(payload.badcaseRunId);
    }
    setTab(nextTab as TabKey);
  };

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      {/* Sidebar */}
      <aside className="sticky top-0 flex h-screen w-64 shrink-0 flex-col border-r border-slate-800/80 bg-slate-950/95">
        <div className="flex items-center gap-2.5 border-b border-slate-800/80 px-5 py-4">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-cyan-500 shadow-lg shadow-indigo-500/20">
            <Sparkles className="h-5 w-5 text-white" />
          </div>
          <div>
            <div className="text-base font-bold tracking-tight text-white">PrismEval</div>
            <div className="text-[11px] text-slate-400">LLM 评测与可观测平台</div>
          </div>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                  active
                    ? 'bg-indigo-600/15 text-indigo-300 ring-1 ring-inset ring-indigo-500/30'
                    : 'text-slate-400 hover:bg-slate-900 hover:text-slate-200'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-indigo-400' : 'text-slate-500'}`} />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium">{item.label}</div>
                  <div className="truncate text-[10px] text-slate-500">{item.desc}</div>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-800/80 p-4">
          {demoMode ? (
            <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 p-3 text-[11px] text-indigo-200">
              <div className="flex items-center gap-1.5 font-medium text-indigo-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                公开演示模式 (Demo Mode)
              </div>
              <div className="mt-1 text-indigo-200/75">
                可自由体验在线 Mock 评测、A/B 检验与人工校准；基准数据与外部 API 已安全锁定。
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-[11px] text-slate-400">
              <div className="flex items-center gap-1.5 font-medium text-emerald-400">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                SQLite + FastAPI 引擎就绪
              </div>
              <div className="mt-1 text-slate-500">支持 SSE 实时流 · 精确统计检验 · 人机双标校准</div>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 flex-1 overflow-y-auto px-6 py-6 lg:px-8">
        <div className="mx-auto max-w-7xl">
          {tab === 'overview' && <OverviewPage onNavigate={handleNavigate} />}
          {tab === 'runner' && <RunnerPage />}
          {tab === 'compare' && (
            <ComparePage initialRunA={comparePreset.runA} initialRunB={comparePreset.runB} />
          )}
          {tab === 'badcases' && <BadcasePage initialRunId={badcaseRunId} />}
          {tab === 'datasets' && <DatasetsPage />}
          {tab === 'providers' && <ProvidersPage />}
        </div>
      </main>
    </div>
  );
}
