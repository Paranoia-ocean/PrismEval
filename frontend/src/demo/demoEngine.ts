import type {
  BadcaseRow,
  CalibrationResponse,
  CompareResponse,
  DatasetItemRow,
  DatasetSummary,
  OverviewResponse,
  PromptTemplate,
  ProviderConfig,
  RunSummary,
  TaxonomyItem,
} from '../types';
import {
  MCQ_LABELS,
  chi2GoodnessOfFit,
  cohensKappaAndConfusion,
  macroF1,
  mcnemarPairedTest,
  optionBiasTest,
  percentile,
  wilsonCI,
} from './stats';

interface RawDataset {
  id: number;
  name: string;
  description: string;
  task_type: string;
  source: string;
  created_at: string;
}

interface RawItem {
  id: number;
  dataset_id: number;
  item_code: string;
  domain: string;
  question: string;
  options: Record<string, string>;
  ground_truth: string;
}

interface RawRun {
  id: number;
  name: string;
  dataset_id: number;
  prompt_id: number | null;
  provider_id: number | null;
  model_id: string;
  strategy: string;
  temperature: number;
  max_tokens: number;
  concurrency: number;
  sample_limit: number | null;
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  total_items: number;
  error_message: string | null;
  created_at: string | null;
  finished_at: string | null;
}

interface RawTrace {
  id: number;
  run_id: number;
  dataset_item_id: number | null;
  item_code: string;
  domain: string;
  ground_truth: string;
  predicted: string;
  is_correct: boolean;
  format_compliant: boolean;
  latency_sec: number;
  prompt_tokens: number;
  completion_tokens: number;
  raw_output: string;
  error: string | null;
}

interface RawAudit {
  id: number;
  trace_id: number;
  run_id: number;
  item_code: string;
  llm_judge_model: string;
  llm_judge_label: string;
  llm_judge_reason: string;
  human_label: string;
  human_note: string;
}

interface DemoStore {
  taxonomy: TaxonomyItem[];
  datasets: RawDataset[];
  items: RawItem[];
  prompts: PromptTemplate[];
  providers: ProviderConfig[];
  runs: RawRun[];
  traces: RawTrace[];
  audits: RawAudit[];
}

export interface StreamHandlers {
  onSnapshot?: (data: {
    run_id: number;
    status: string;
    completed_items: number;
    total_items: number;
    accuracy: number;
    avg_latency_sec: number;
    recent_traces?: Array<{
      trace_id: number;
      item_code: string;
      domain: string;
      ground_truth: string;
      predicted: string;
      is_correct: boolean;
      format_compliant: boolean;
      latency_sec: number;
      completion_tokens: number;
    }>;
  }) => void;
  onTrace?: (data: {
    trace_id: number;
    item_code: string;
    domain: string;
    ground_truth: string;
    predicted: string;
    is_correct: boolean;
    format_compliant: boolean;
    latency_sec: number;
    completion_tokens: number;
    completed_items: number;
    total_items: number;
    accuracy: number;
    avg_latency_sec: number;
  }) => void;
  onDone?: (data: {
    run_id: number;
    status: string;
    completed_items: number;
    total_items: number;
    accuracy: number;
  }) => void;
}

const AUDIT_STORAGE_KEY = 'prismeval_static_audits_v1';

let storePromise: Promise<DemoStore> | null = null;
const activeCancels = new Map<number, boolean>();
const runSubscribers = new Map<number, Set<StreamHandlers>>();

async function getStore(): Promise<DemoStore> {
  if (!storePromise) {
    storePromise = (async () => {
      const url = `${import.meta.env.BASE_URL}demo-seed.json`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`加载演示基准数据失败 (${res.status})`);
      const seed = (await res.json()) as DemoStore;
      // Restore any user-edited audits from localStorage
      try {
        const saved = localStorage.getItem(AUDIT_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved) as Record<string, Partial<RawAudit>>;
          for (const [tidStr, patch] of Object.entries(parsed)) {
            const tid = Number(tidStr);
            const existing = seed.audits.find((a) => a.trace_id === tid);
            if (existing) {
              Object.assign(existing, patch);
            } else if (patch.trace_id && patch.run_id) {
              seed.audits.push({
                id: Math.max(0, ...seed.audits.map((a) => a.id)) + 1,
                trace_id: tid,
                run_id: patch.run_id,
                item_code: patch.item_code || '',
                llm_judge_model: patch.llm_judge_model || '',
                llm_judge_label: patch.llm_judge_label || '',
                llm_judge_reason: patch.llm_judge_reason || '',
                human_label: patch.human_label || '',
                human_note: patch.human_note || '',
              });
            }
          }
        }
      } catch {
        // ignore storage errors
      }
      return seed;
    })();
  }
  return storePromise;
}

function persistAuditPatch(audit: RawAudit) {
  try {
    const raw = localStorage.getItem(AUDIT_STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, Partial<RawAudit>>) : {};
    map[String(audit.trace_id)] = audit;
    localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage errors
  }
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function computeRunSummary(store: DemoStore, run: RawRun): RunSummary {
  const ds = store.datasets.find((d) => d.id === run.dataset_id);
  const prompt = store.prompts.find((p) => p.id === run.prompt_id);
  const traces = store.traces.filter((t) => t.run_id === run.id);
  const n = traces.length;
  const correct = traces.filter((t) => t.is_correct).length;
  const compliant = traces.filter((t) => t.format_compliant).length;
  const acc = n ? correct / n : 0;
  const [ciLo, ciHi] = wilsonCI(correct, n);

  const yTrue = traces.map((t) => t.ground_truth);
  const yPred = traces.map((t) => t.predicted);
  const f1 = macroF1(yTrue, yPred);
  const bias = optionBiasTest(yTrue, yPred);

  const latencies = traces.map((t) => t.latency_sec);
  const avgLat = latencies.length ? latencies.reduce((a, b) => a + b, 0) / latencies.length : 0;
  const p50 = percentile(latencies, 50);
  const p95 = percentile(latencies, 95);

  const avgPTok = n ? Number((traces.reduce((a, t) => a + t.prompt_tokens, 0) / n).toFixed(1)) : 0;
  const avgCTok = n ? Number((traces.reduce((a, t) => a + t.completion_tokens, 0) / n).toFixed(1)) : 0;
  const totalTokens = traces.reduce((a, t) => a + t.prompt_tokens + t.completion_tokens, 0);

  const byDom = new Map<string, RawTrace[]>();
  for (const t of traces) {
    const dom = t.domain || '通用';
    if (!byDom.has(dom)) byDom.set(dom, []);
    byDom.get(dom)!.push(t);
  }
  const domainMetrics = Array.from(byDom.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dom, list]) => {
      const dn = list.length;
      const dk = list.filter((x) => x.is_correct).length;
      const [dLo, dHi] = wilsonCI(dk, dn);
      return {
        domain: dom,
        total: dn,
        correct: dk,
        accuracy: dn ? Number(((dk / dn) * 100).toFixed(2)) : 0,
        ci_low: Number((dLo * 100).toFixed(2)),
        ci_high: Number((dHi * 100).toFixed(2)),
        avg_latency_sec: dn ? Number((list.reduce((a, x) => a + x.latency_sec, 0) / dn).toFixed(3)) : 0,
      };
    });

  return {
    id: run.id,
    name: run.name,
    dataset_id: run.dataset_id,
    dataset_name: ds?.name || '',
    prompt_id: run.prompt_id,
    prompt_name: prompt ? `${prompt.name} (${prompt.version})` : run.strategy,
    provider_id: run.provider_id,
    model_id: run.model_id,
    strategy: run.strategy,
    temperature: run.temperature,
    max_tokens: run.max_tokens,
    concurrency: run.concurrency,
    sample_limit: run.sample_limit,
    status: run.status,
    total_items: run.total_items || n,
    completed_items: n,
    correct_items: correct,
    accuracy: Number((acc * 100).toFixed(2)),
    ci_low: Number((ciLo * 100).toFixed(2)),
    ci_high: Number((ciHi * 100).toFixed(2)),
    macro_f1: Number((f1 * 100).toFixed(2)),
    format_compliance: n ? Number(((compliant / n) * 100).toFixed(2)) : 0,
    avg_latency_sec: Number(avgLat.toFixed(3)),
    p50_latency_sec: Number(p50.toFixed(3)),
    p95_latency_sec: Number(p95.toFixed(3)),
    avg_prompt_tokens: avgPTok,
    avg_completion_tokens: avgCTok,
    total_tokens: totalTokens,
    option_bias: bias,
    domain_metrics: domainMetrics,
    error_message: run.error_message,
    created_at: run.created_at,
    finished_at: run.finished_at,
  };
}

function heuristicJudge(trace: RawTrace, item?: RawItem): { label: string; reason: string } {
  const raw = (trace.raw_output || '').trim();
  const q = item?.question || '';
  const dom = trace.domain || '';
  if (trace.error) return { label: 'OTHER', reason: `推理异常：${trace.error.slice(0, 35)}` };
  if (!trace.predicted || !trace.format_compliant) {
    return { label: 'FORMAT_OR_CONTRADICTION', reason: '输出达到长度上限或格式未遵循，未能提取合法最终选项' };
  }
  if (/(精算|概率|统计|计算)/.test(dom) || /\d+%|\d+\.\d+|公式|比率|均值|方差/.test(q)) {
    return { label: 'CALC_ERROR', reason: '定量公式或数值计算过程出现分母/代入偏差导致结果错误' };
  }
  if (/(不正确|不属于|错误的是|除外)/.test(q)) {
    return { label: 'KNOWLEDGE_GAP', reason: '含否定词专业条款题，对特定制度细则存在概念盲区' };
  }
  if (raw.length < 12) {
    return { label: 'KNOWLEDGE_GAP', reason: 'Zero-shot 直接输出错误选项，反映领域专业知识储备不足' };
  }
  return { label: 'LOGIC_MISREAD', reason: '选项排除推理出现逻辑跳步或未能完整贴合题干约束条件' };
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

export const demoEngine = {
  async getHealth() {
    const s = await getStore();
    return {
      status: 'ok',
      service: 'PrismEval (Browser Static Demo)',
      demo_mode: true,
      datasets: s.datasets.length,
      runs: s.runs.length,
      traces: s.traces.length,
    };
  },

  async getTaxonomy() {
    const s = await getStore();
    return { taxonomy: s.taxonomy };
  },

  async getOverview(datasetId?: number): Promise<OverviewResponse> {
    const s = await getStore();
    const filteredRuns = (datasetId ? s.runs.filter((r) => r.dataset_id === datasetId) : s.runs)
      .slice()
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    const leaderboard = filteredRuns.map((r) => computeRunSummary(s, r));
    const completedRuns = leaderboard.filter((r) => r.status === 'completed' && r.completed_items > 0);
    const bestRun = completedRuns.reduce<RunSummary | null>(
      (best, cur) => (!best || cur.accuracy > best.accuracy ? cur : best),
      null,
    );

    const allDomains = new Set<string>();
    for (const r of leaderboard) {
      for (const dm of r.domain_metrics) allDomains.add(dm.domain);
    }
    const chartRuns = completedRuns.slice(0, 6);
    const domainComparison = Array.from(allDomains)
      .sort()
      .map((dom) => {
        const row: Record<string, string | number | null> = { domain: dom };
        for (const cr of chartRuns) {
          const found = cr.domain_metrics.find((d) => d.domain === dom);
          row[cr.name] = found ? found.accuracy : null;
        }
        return row;
      });

    const calib = cohensKappaAndConfusion(
      s.audits.map((a) => a.human_label),
      s.audits.map((a) => a.llm_judge_label),
      s.taxonomy.map((t) => t.code),
    );

    return {
      kpis: {
        dataset_count: s.datasets.length,
        run_count: filteredRuns.length,
        completed_run_count: completedRuns.length,
        total_traces: s.traces.length,
        total_badcases: s.traces.filter((t) => !t.is_correct).length,
        total_audits: s.audits.length,
        human_audited: s.audits.filter((a) => Boolean(a.human_label)).length,
        best_accuracy: bestRun?.accuracy || 0,
        best_run_name: bestRun?.name || '—',
        cohens_kappa: calib.cohens_kappa,
        kappa_paired: calib.n_paired,
      },
      leaderboard,
      domain_comparison: domainComparison,
      chart_run_names: chartRuns.map((r) => r.name),
    };
  },

  async listProviders() {
    const s = await getStore();
    return s.providers;
  },

  async createProvider() {
    throw new Error('公开演示模式下禁止新增外部模型 API，请直接使用内置 Mock 引擎体验全流程');
  },

  async updateProvider() {
    throw new Error('公开演示模式下禁止修改外部模型 API 配置，以保障接口与密钥安全');
  },

  async deleteProvider() {
    throw new Error('公开演示模式下禁止删除模型服务配置');
  },

  async testProvider(id: number) {
    const s = await getStore();
    const p = s.providers.find((x) => x.id === id);
    if (!p) return { ok: false, error: '未找到服务配置' };
    if (p.provider_type === 'mock') {
      return { ok: true, latency_ms: 8, reply: '浏览器内置演示引擎就绪，无需 API Key，支持即时并发评测。' };
    }
    return { ok: false, error: '静态公网演示模式下已禁用外部 API 探活；本地或 Docker 部署后即可直连任意 OpenAI 兼容接口。' };
  },

  async listDatasets(): Promise<DatasetSummary[]> {
    const s = await getStore();
    return s.datasets.map((ds) => {
      const items = s.items.filter((it) => it.dataset_id === ds.id);
      const domains: Record<string, number> = {};
      const gtCounts: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
      let validGt = 0;
      for (const it of items) {
        domains[it.domain] = (domains[it.domain] || 0) + 1;
        if (MCQ_LABELS.includes(it.ground_truth as (typeof MCQ_LABELS)[number])) {
          gtCounts[it.ground_truth]++;
          validGt++;
        }
      }
      let balance: DatasetSummary['label_balance'] = null;
      if (validGt > 0) {
        const expected = [validGt / 4, validGt / 4, validGt / 4, validGt / 4];
        const observed = MCQ_LABELS.map((l) => gtCounts[l]);
        const [stat, pVal] = chi2GoodnessOfFit(observed, expected);
        balance = {
          distribution: Object.fromEntries(
            MCQ_LABELS.map((l) => [l, Number(((gtCounts[l] / validGt) * 100).toFixed(1))]),
          ),
          chi2_vs_uniform: Number(stat.toFixed(3)),
          p_value: Number(pVal.toFixed(4)),
        };
      }
      return {
        id: ds.id,
        name: ds.name,
        description: ds.description,
        task_type: ds.task_type,
        source: ds.source,
        item_count: items.length,
        run_count: s.runs.filter((r) => r.dataset_id === ds.id).length,
        domains,
        label_balance: balance,
        created_at: ds.created_at,
      };
    });
  },

  async listDatasetItems(
    id: number,
    params?: { domain?: string; q?: string; offset?: number; limit?: number },
  ): Promise<{ total: number; items: DatasetItemRow[] }> {
    const s = await getStore();
    let list = s.items.filter((it) => it.dataset_id === id);
    if (params?.domain) list = list.filter((it) => it.domain === params.domain);
    if (params?.q) {
      const q = params.q.toLowerCase();
      list = list.filter(
        (it) => it.question.toLowerCase().includes(q) || it.item_code.toLowerCase().includes(q),
      );
    }
    const offset = params?.offset || 0;
    const limit = params?.limit || 80;
    return {
      total: list.length,
      items: list.slice(offset, offset + limit).map((it) => ({
        id: it.id,
        item_code: it.item_code,
        domain: it.domain,
        question: it.question,
        options: it.options,
        ground_truth: it.ground_truth,
      })),
    };
  },

  async uploadDataset(formData: FormData) {
    const s = await getStore();
    const name = String(formData.get('name') || '').trim();
    const description = String(formData.get('description') || '').trim();
    const file = formData.get('file') as File | null;
    if (!name || !file) throw new Error('请填写名称并选择文件');
    if (s.datasets.some((d) => d.name === name)) throw new Error('同名数据集已存在');

    const text = (await file.text()).replace(/^\uFEFF/, '');
    const fname = file.name.toLowerCase();
    let records: Array<Record<string, unknown>> = [];

    if (fname.endsWith('.json') || fname.endsWith('.jsonl')) {
      const trimmed = text.trim();
      if (trimmed.startsWith('[')) {
        records = JSON.parse(trimmed);
      } else {
        records = trimmed
          .split(/\r?\n/)
          .filter((l) => l.trim())
          .map((l) => JSON.parse(l));
      }
    } else if (fname.endsWith('.csv')) {
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      if (lines.length < 2) throw new Error('CSV 文件缺少数据行');
      const headers = parseCsvLine(lines[0]).map((h) => h.trim());
      records = lines.slice(1).map((line) => {
        const vals = parseCsvLine(line);
        const obj: Record<string, string> = {};
        headers.forEach((h, i) => {
          obj[h] = (vals[i] || '').trim();
        });
        return obj;
      });
    } else {
      throw new Error('仅支持 .csv / .jsonl / .json 格式');
    }

    const newDsId = Math.max(0, ...s.datasets.map((d) => d.id)) + 1;
    let nextItemId = Math.max(0, ...s.items.map((i) => i.id)) + 1;
    const newItems: RawItem[] = [];

    for (let idx = 0; idx < Math.min(records.length, 200); idx++) {
      const row = records[idx];
      const question = String(row.question || row.prompt || row.input || '').trim();
      if (!question) continue;
      const options: Record<string, string> =
        row.options && typeof row.options === 'object'
          ? Object.fromEntries(
              Object.entries(row.options as Record<string, unknown>).map(([k, v]) => [k.toUpperCase(), String(v)]),
            )
          : {
              ...(row.option_a || row.A ? { A: String(row.option_a || row.A) } : {}),
              ...(row.option_b || row.B ? { B: String(row.option_b || row.B) } : {}),
              ...(row.option_c || row.C ? { C: String(row.option_c || row.C) } : {}),
              ...(row.option_d || row.D ? { D: String(row.option_d || row.D) } : {}),
            };
      newItems.push({
        id: nextItemId++,
        dataset_id: newDsId,
        item_code: String(row.id || row.item_code || `UP_${String(idx + 1).padStart(3, '0')}`),
        domain: String(row.domain || row.domain_cn || row.category || '通用'),
        question,
        options,
        ground_truth: String(row.ground_truth || row.answer || row.label || '').trim().toUpperCase(),
      });
    }
    if (!newItems.length) throw new Error('未解析出包含 question 字段的有效题目');

    s.datasets.push({
      id: newDsId,
      name,
      description: description || `通过浏览器导入：${file.name}`,
      task_type: 'mcq',
      source: `Browser Upload: ${file.name}`,
      created_at: new Date().toISOString(),
    });
    s.items.push(...newItems);
    return { id: newDsId, name, item_count: newItems.length };
  },

  async deleteDataset() {
    throw new Error('公开演示模式下禁止删除评测数据集');
  },

  async listPrompts() {
    const s = await getStore();
    return s.prompts;
  },

  async createPrompt(body: Omit<PromptTemplate, 'id' | 'created_at'>) {
    const s = await getStore();
    const created: PromptTemplate = {
      ...body,
      id: Math.max(0, ...s.prompts.map((p) => p.id)) + 1,
      created_at: new Date().toISOString(),
    };
    s.prompts.push(created);
    return created;
  },

  async updatePrompt(id: number, body: Partial<PromptTemplate>) {
    const s = await getStore();
    const found = s.prompts.find((p) => p.id === id);
    if (!found) throw new Error('未找到 Prompt 模板');
    Object.assign(found, body);
    return found;
  },

  async deletePrompt() {
    throw new Error('公开演示模式下禁止删除 Prompt 模板');
  },

  async listRuns(datasetId?: number) {
    const s = await getStore();
    const list = (datasetId ? s.runs.filter((r) => r.dataset_id === datasetId) : s.runs)
      .slice()
      .sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
    return list.map((r) => computeRunSummary(s, r));
  },

  async startRun(body: {
    name: string;
    dataset_id: number;
    prompt_id: number;
    provider_id: number;
    model_id: string;
    temperature: number;
    max_tokens: number;
    concurrency: number;
    sample_limit: number | null;
  }) {
    const s = await getStore();
    const prompt = s.prompts.find((p) => p.id === body.prompt_id);
    const dsItems = s.items.filter((i) => i.dataset_id === body.dataset_id);
    const limit = Math.min(body.sample_limit || 20, 60, dsItems.length);
    const selectedItems = dsItems.slice(0, limit);

    const newRunId = Math.max(0, ...s.runs.map((r) => r.id)) + 1;
    const strategy = prompt?.strategy || 'cot';
    const newRun: RawRun = {
      id: newRunId,
      name: body.name.trim(),
      dataset_id: body.dataset_id,
      prompt_id: body.prompt_id,
      provider_id: 1,
      model_id: body.model_id.trim(),
      strategy,
      temperature: body.temperature,
      max_tokens: body.max_tokens,
      concurrency: body.concurrency,
      sample_limit: limit,
      status: 'running',
      total_items: selectedItems.length,
      error_message: null,
      created_at: new Date().toISOString(),
      finished_at: null,
    };
    s.runs.push(newRun);
    activeCancels.set(newRunId, false);

    // Run live simulated async stream in browser
    (async () => {
      let completed = 0;
      let correct = 0;
      let latSum = 0;
      let nextTraceId = Math.max(0, ...s.traces.map((t) => t.id)) + 1;

      for (const it of selectedItems) {
        if (activeCancels.get(newRunId)) break;
        const seed = hashStr(`${newRun.model_id}|${strategy}|${it.item_code}|${it.question.slice(0, 30)}`);
        const roll = (seed % 1000) / 1000;
        const isCot = strategy.toLowerCase().includes('cot');
        const isV2 = strategy.toLowerCase().includes('v2');
        const isQuant = /(精算|概率|统计|会计|计算)/.test(it.domain);

        let baseAcc = 0.72;
        if (/(32b|72b|pro)/i.test(newRun.model_id)) baseAcc += 0.11;
        else if (/glm/i.test(newRun.model_id)) baseAcc -= 0.04;
        if (isCot && isQuant) baseAcc += 0.09;
        if (isV2) baseAcc += 0.06;

        const delayMs = isCot ? 120 + (seed % 90) : 65 + (seed % 50);
        await new Promise((r) => setTimeout(r, delayMs));
        if (activeCancels.get(newRunId)) break;

        const gt = it.ground_truth || 'A';
        let pred = gt;
        if (roll >= baseAcc) {
          const wrongs = MCQ_LABELS.filter((c) => c !== gt);
          pred = wrongs[seed % wrongs.length];
        }
        const isCorrect = pred === gt;
        const truncated = isCot && roll > 0.96;
        const rawOutput = isCot
          ? truncated
            ? `【分步解析】针对“${it.domain}”领域问题，逐步核对公式与约束条件，推导超长达到 max_tokens 上限...`
            : `【审题与推理】\n1. 领域定位：${it.domain}。\n2. 逐项排查 A/B/C/D 选项后，选项 ${pred} 最符合题意。\n\n最终答案：${pred}`
          : pred;

        const latSec = Number((delayMs / 1000).toFixed(3));
        const compTokens = isCot ? (truncated ? 256 : 110 + (seed % 85)) : 2;
        const tr: RawTrace = {
          id: nextTraceId++,
          run_id: newRunId,
          dataset_item_id: it.id,
          item_code: it.item_code,
          domain: it.domain,
          ground_truth: gt,
          predicted: truncated ? '' : pred,
          is_correct: !truncated && isCorrect,
          format_compliant: !truncated,
          latency_sec: latSec,
          prompt_tokens: Math.max(55, Math.round(it.question.length * 1.4)),
          completion_tokens: compTokens,
          raw_output: rawOutput,
          error: null,
        };
        s.traces.push(tr);

        completed++;
        if (tr.is_correct) correct++;
        latSum += latSec;

        const subs = runSubscribers.get(newRunId);
        if (subs) {
          for (const h of subs) {
            h.onTrace?.({
              trace_id: tr.id,
              item_code: tr.item_code,
              domain: tr.domain,
              ground_truth: tr.ground_truth,
              predicted: tr.predicted,
              is_correct: tr.is_correct,
              format_compliant: tr.format_compliant,
              latency_sec: tr.latency_sec,
              completion_tokens: tr.completion_tokens,
              completed_items: completed,
              total_items: selectedItems.length,
              accuracy: Number(((correct / completed) * 100).toFixed(2)),
              avg_latency_sec: Number((latSum / completed).toFixed(3)),
            });
          }
        }
      }

      newRun.status = activeCancels.get(newRunId) ? 'cancelled' : 'completed';
      newRun.finished_at = new Date().toISOString();
      const subs = runSubscribers.get(newRunId);
      if (subs) {
        for (const h of subs) {
          h.onDone?.({
            run_id: newRunId,
            status: newRun.status,
            completed_items: completed,
            total_items: selectedItems.length,
            accuracy: completed ? Number(((correct / completed) * 100).toFixed(2)) : 0,
          });
        }
      }
      activeCancels.delete(newRunId);
    })();

    return computeRunSummary(s, newRun);
  },

  subscribeRunStream(runId: number, handlers: StreamHandlers): () => void {
    if (!runSubscribers.has(runId)) runSubscribers.set(runId, new Set());
    runSubscribers.get(runId)!.add(handlers);

    getStore().then((s) => {
      const run = s.runs.find((r) => r.id === runId);
      if (!run) return;
      const summary = computeRunSummary(s, run);
      const recent = s.traces
        .filter((t) => t.run_id === runId)
        .slice(-60)
        .reverse()
        .map((t) => ({
          trace_id: t.id,
          item_code: t.item_code,
          domain: t.domain,
          ground_truth: t.ground_truth,
          predicted: t.predicted,
          is_correct: t.is_correct,
          format_compliant: t.format_compliant,
          latency_sec: t.latency_sec,
          completion_tokens: t.completion_tokens,
        }));
      handlers.onSnapshot?.({
        run_id: run.id,
        status: run.status,
        completed_items: summary.completed_items,
        total_items: summary.total_items,
        accuracy: summary.accuracy,
        avg_latency_sec: summary.avg_latency_sec,
        recent_traces: recent,
      });
      if (run.status === 'completed' || run.status === 'cancelled' || run.status === 'failed') {
        handlers.onDone?.({
          run_id: run.id,
          status: run.status,
          completed_items: summary.completed_items,
          total_items: summary.total_items,
          accuracy: summary.accuracy,
        });
      }
    });

    return () => {
      runSubscribers.get(runId)?.delete(handlers);
    };
  },

  async cancelRun(id: number) {
    activeCancels.set(id, true);
    return { cancel_requested: true };
  },

  async deleteRun() {
    throw new Error('公开演示模式下禁止删除历史评测实验，保障基准对比始终可用');
  },

  async compareRuns(runAId: number, runBId: number, diffFilter = 'all', domain = ''): Promise<CompareResponse> {
    const s = await getStore();
    const ra = s.runs.find((r) => r.id === runAId);
    const rb = s.runs.find((r) => r.id === runBId);
    if (!ra || !rb) throw new Error('所选实验不存在');

    const tracesA = s.traces.filter((t) => t.run_id === runAId);
    const tracesB = s.traces.filter((t) => t.run_id === runBId);
    const mapA = new Map(tracesA.map((t) => [t.item_code, t]));
    const mapB = new Map(tracesB.map((t) => [t.item_code, t]));
    const commonCodes = Array.from(mapA.keys())
      .filter((c) => mapB.has(c))
      .sort();

    const mcnemar = mcnemarPairedTest(
      commonCodes.map((c) => mapA.get(c)!.is_correct),
      commonCodes.map((c) => mapB.get(c)!.is_correct),
    );

    const domGroups = new Map<string, string[]>();
    for (const c of commonCodes) {
      const d = mapA.get(c)!.domain || '通用';
      if (!domGroups.has(d)) domGroups.set(d, []);
      domGroups.get(d)!.push(c);
    }
    const domainDeltas = Array.from(domGroups.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dom, codes]) => ({
        domain: dom,
        ...mcnemarPairedTest(
          codes.map((c) => mapA.get(c)!.is_correct),
          codes.map((c) => mapB.get(c)!.is_correct),
        ),
      }));

    const itemById = new Map(s.items.map((it) => [it.id, it]));
    const diffs = [];
    for (const c of commonCodes) {
      const ta = mapA.get(c)!;
      const tb = mapB.get(c)!;
      if (domain && ta.domain !== domain) continue;
      const status: 'regressed' | 'improved' | 'both_wrong' | 'both_right' =
        ta.is_correct && !tb.is_correct
          ? 'regressed'
          : !ta.is_correct && tb.is_correct
            ? 'improved'
            : !ta.is_correct && !tb.is_correct
              ? 'both_wrong'
              : 'both_right';
      if (diffFilter !== 'all' && status !== diffFilter) continue;
      const dsIt = ta.dataset_item_id ? itemById.get(ta.dataset_item_id) : undefined;
      diffs.push({
        item_code: c,
        domain: ta.domain,
        status,
        question: dsIt?.question || c,
        options: dsIt?.options || {},
        ground_truth: ta.ground_truth,
        run_a: {
          predicted: ta.predicted,
          is_correct: ta.is_correct,
          latency_sec: ta.latency_sec,
          completion_tokens: ta.completion_tokens,
          raw_output: ta.raw_output,
        },
        run_b: {
          predicted: tb.predicted,
          is_correct: tb.is_correct,
          latency_sec: tb.latency_sec,
          completion_tokens: tb.completion_tokens,
          raw_output: tb.raw_output,
        },
      });
    }

    return {
      run_a: computeRunSummary(s, ra),
      run_b: computeRunSummary(s, rb),
      mcnemar,
      domain_deltas: domainDeltas,
      total_filtered_diffs: diffs.length,
      diffs: diffs.slice(0, 100),
    };
  },

  async listBadcases(params: {
    run_id?: number;
    domain?: string;
    audit_status?: string;
    human_label?: string;
    judge_label?: string;
    limit?: number;
  }): Promise<{ total: number; items: BadcaseRow[] }> {
    const s = await getStore();
    const labelToCn = Object.fromEntries(s.taxonomy.map((t) => [t.code, t.label_cn]));
    const auditByTrace = new Map(s.audits.map((a) => [a.trace_id, a]));
    const itemById = new Map(s.items.map((it) => [it.id, it]));
    const runById = new Map(s.runs.map((r) => [r.id, r]));

    const rows: BadcaseRow[] = [];
    for (const t of s.traces) {
      if (t.is_correct) continue;
      if (params.run_id && t.run_id !== params.run_id) continue;
      if (params.domain && t.domain !== params.domain) continue;

      const audit = auditByTrace.get(t.id);
      const jLbl = audit?.llm_judge_label || '';
      const hLbl = audit?.human_label || '';
      const st = params.audit_status || 'all';
      if (st === 'unjudged' && jLbl) continue;
      if (st === 'judged' && !jLbl) continue;
      if (st === 'human_done' && !hLbl) continue;
      if (st === 'disagreement' && !(jLbl && hLbl && jLbl !== hLbl)) continue;
      if (params.human_label && hLbl !== params.human_label) continue;
      if (params.judge_label && jLbl !== params.judge_label) continue;

      const dsIt = t.dataset_item_id ? itemById.get(t.dataset_item_id) : undefined;
      const runObj = runById.get(t.run_id);
      rows.push({
        trace_id: t.id,
        audit_id: audit?.id ?? null,
        run_id: t.run_id,
        run_name: runObj?.name || `Run #${t.run_id}`,
        item_code: t.item_code,
        domain: t.domain,
        question: dsIt?.question || t.item_code,
        options: dsIt?.options || {},
        ground_truth: t.ground_truth,
        predicted: t.predicted,
        format_compliant: t.format_compliant,
        latency_sec: t.latency_sec,
        completion_tokens: t.completion_tokens,
        raw_output: t.raw_output,
        llm_judge_model: audit?.llm_judge_model || '',
        llm_judge_label: jLbl,
        llm_judge_label_cn: labelToCn[jLbl] || '',
        llm_judge_reason: audit?.llm_judge_reason || '',
        human_label: hLbl,
        human_label_cn: labelToCn[hLbl] || '',
        human_note: audit?.human_note || '',
        is_disagreement: Boolean(jLbl && hLbl && jLbl !== hLbl),
      });
    }
    return { total: rows.length, items: rows.slice(0, params.limit || 150) };
  },

  async runBatchJudge(body: { run_id: number; limit?: number; overwrite?: boolean }) {
    const s = await getStore();
    const itemById = new Map(s.items.map((it) => [it.id, it]));
    const traces = s.traces.filter((t) => t.run_id === body.run_id && !t.is_correct);
    const maxCount = body.limit || 20;
    let judged = 0;

    for (const t of traces) {
      if (judged >= maxCount) break;
      let existing = s.audits.find((a) => a.trace_id === t.id);
      if (existing?.llm_judge_label && !body.overwrite) continue;
      const verdict = heuristicJudge(t, t.dataset_item_id ? itemById.get(t.dataset_item_id) : undefined);
      if (existing) {
        existing.llm_judge_model = 'Qwen/Qwen2.5-32B-Instruct (Sim)';
        existing.llm_judge_label = verdict.label;
        existing.llm_judge_reason = verdict.reason;
      } else {
        existing = {
          id: Math.max(0, ...s.audits.map((a) => a.id)) + 1,
          trace_id: t.id,
          run_id: t.run_id,
          item_code: t.item_code,
          llm_judge_model: 'Qwen/Qwen2.5-32B-Instruct (Sim)',
          llm_judge_label: verdict.label,
          llm_judge_reason: verdict.reason,
          human_label: '',
          human_note: '',
        };
        s.audits.push(existing);
      }
      persistAuditPatch(existing);
      judged++;
    }
    return { judged_count: judged };
  },

  async saveHumanAudit(traceId: number, humanLabel: string, humanNote: string) {
    const s = await getStore();
    const tr = s.traces.find((t) => t.id === traceId);
    if (!tr) throw new Error('未找到 Trace 记录');
    let audit = s.audits.find((a) => a.trace_id === traceId);
    if (!audit) {
      audit = {
        id: Math.max(0, ...s.audits.map((a) => a.id)) + 1,
        trace_id: tr.id,
        run_id: tr.run_id,
        item_code: tr.item_code,
        llm_judge_model: '',
        llm_judge_label: '',
        llm_judge_reason: '',
        human_label: humanLabel,
        human_note: humanNote,
      };
      s.audits.push(audit);
    } else {
      audit.human_label = humanLabel;
      audit.human_note = humanNote;
    }
    persistAuditPatch(audit);
    return {
      audit_id: audit.id,
      human_label: audit.human_label,
      is_disagreement: Boolean(audit.llm_judge_label && audit.human_label && audit.llm_judge_label !== audit.human_label),
    };
  },

  async getCalibration(runId?: number): Promise<CalibrationResponse> {
    const s = await getStore();
    const audits = runId ? s.audits.filter((a) => a.run_id === runId) : s.audits;
    const cats = s.taxonomy.map((t) => t.code);
    const labelToCn = Object.fromEntries(s.taxonomy.map((t) => [t.code, t.label_cn]));
    const calib = cohensKappaAndConfusion(
      audits.map((a) => a.human_label),
      audits.map((a) => a.llm_judge_label),
      cats,
    );
    const totalBadcases = s.traces.filter((t) => !t.is_correct && (!runId || t.run_id === runId)).length;

    const insights: string[] = [];
    if (calib.n_paired > 0) {
      const topH = Object.entries(calib.human_distribution).sort((a, b) => b[1] - a[1])[0];
      const topJ = Object.entries(calib.judge_distribution).sort((a, b) => b[1] - a[1])[0];
      if (topH && topH[1] > 0) {
        const pct = ((topH[1] / calib.n_paired) * 100).toFixed(1);
        insights.push(
          `人工校准后第一大错因为【${labelToCn[topH[0]] || topH[0]}】（${pct}%），` +
            (topH[0] === 'KNOWLEDGE_GAP'
              ? '建议优先建设领域 RAG 知识库或 SFT 微调。'
              : '建议定向迭代 Prompt 或工具调用。'),
        );
      }
      if (topH && topJ && topH[0] !== topJ[0]) {
        insights.push(
          `警惕裁判偏置：LLM 自动裁判将首要错因误判为【${labelToCn[topJ[0]] || topJ[0]}】，与人工复核存在显著分歧（κ=${calib.cohens_kappa}）。`,
        );
      }
    }

    return {
      total_badcases: totalBadcases,
      judged_count: audits.filter((a) => Boolean(a.llm_judge_label)).length,
      human_audited_count: audits.filter((a) => Boolean(a.human_label)).length,
      taxonomy: s.taxonomy,
      calibration: calib,
      insights,
    };
  },

  async downloadBadcases(fmt: 'jsonl' | 'csv', runId?: number) {
    const res = await this.listBadcases({ run_id: runId, limit: 300 });
    let content = '';
    let mime = 'application/x-ndjson;charset=utf-8';
    let ext = 'jsonl';
    if (fmt === 'csv') {
      const cols = [
        'item_code',
        'run_name',
        'domain',
        'question',
        'ground_truth',
        'predicted',
        'llm_judge_label',
        'llm_judge_reason',
        'human_label',
        'human_note',
      ] as const;
      const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      content =
        '\uFEFF' +
        [cols.join(','), ...res.items.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n');
      mime = 'text/csv;charset=utf-8';
      ext = 'csv';
    } else {
      content = res.items.map((r) => JSON.stringify(r)).join('\n');
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `prismeval_badcases.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};
