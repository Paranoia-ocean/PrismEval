import { demoEngine, type StreamHandlers } from './demo/demoEngine';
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
} from './types';

export const IS_STATIC_DEMO = import.meta.env.VITE_STATIC_DEMO === 'true';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const err = await res.json();
      msg = err.detail || err.message || msg;
    } catch {
      // ignore parse failure
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

const serverApi = {
  getHealth: () =>
    request<{ status: string; service: string; demo_mode: boolean; datasets: number; runs: number; traces: number }>(
      '/api/health',
    ),
  getOverview: (datasetId?: number) =>
    request<OverviewResponse>(`/api/overview${datasetId ? `?dataset_id=${datasetId}` : ''}`),

  getTaxonomy: () => request<{ taxonomy: TaxonomyItem[] }>('/api/meta/taxonomy'),

  listProviders: () => request<ProviderConfig[]>('/api/providers'),
  createProvider: (body: Partial<ProviderConfig> & { api_key?: string }) =>
    request<ProviderConfig>('/api/providers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updateProvider: (id: number, body: Partial<ProviderConfig> & { api_key?: string }) =>
    request<ProviderConfig>(`/api/providers/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deleteProvider: (id: number) =>
    request<{ deleted: boolean }>(`/api/providers/${id}`, { method: 'DELETE' }),
  testProvider: (id: number) =>
    request<{ ok: boolean; latency_ms?: number; reply?: string; error?: string }>(
      `/api/providers/${id}/test`,
      { method: 'POST' },
    ),

  listDatasets: () => request<DatasetSummary[]>('/api/datasets'),
  listDatasetItems: (id: number, params?: { domain?: string; q?: string; offset?: number; limit?: number }) => {
    const sp = new URLSearchParams();
    if (params?.domain) sp.set('domain', params.domain);
    if (params?.q) sp.set('q', params.q);
    if (params?.offset !== undefined) sp.set('offset', String(params.offset));
    if (params?.limit !== undefined) sp.set('limit', String(params.limit));
    return request<{ total: number; items: DatasetItemRow[] }>(`/api/datasets/${id}/items?${sp.toString()}`);
  },
  uploadDataset: (formData: FormData) =>
    request<{ id: number; name: string; item_count: number }>('/api/datasets/upload', {
      method: 'POST',
      body: formData,
    }),
  deleteDataset: (id: number) =>
    request<{ deleted: boolean }>(`/api/datasets/${id}`, { method: 'DELETE' }),

  listPrompts: () => request<PromptTemplate[]>('/api/prompts'),
  createPrompt: (body: Omit<PromptTemplate, 'id' | 'created_at'>) =>
    request<PromptTemplate>('/api/prompts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  updatePrompt: (id: number, body: Partial<PromptTemplate>) =>
    request<PromptTemplate>(`/api/prompts/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  deletePrompt: (id: number) =>
    request<{ deleted: boolean }>(`/api/prompts/${id}`, { method: 'DELETE' }),

  listRuns: (datasetId?: number) =>
    request<RunSummary[]>(`/api/runs${datasetId ? `?dataset_id=${datasetId}` : ''}`),
  startRun: (body: {
    name: string;
    dataset_id: number;
    prompt_id: number;
    provider_id: number;
    model_id: string;
    temperature: number;
    max_tokens: number;
    concurrency: number;
    sample_limit: number | null;
  }) =>
    request<RunSummary>('/api/runs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  subscribeRunStream: (runId: number, handlers: StreamHandlers): (() => void) => {
    const es = new EventSource(`/api/runs/${runId}/stream`);
    es.addEventListener('snapshot', (ev) => handlers.onSnapshot?.(JSON.parse((ev as MessageEvent).data)));
    es.addEventListener('trace', (ev) => handlers.onTrace?.(JSON.parse((ev as MessageEvent).data)));
    es.addEventListener('done', (ev) => {
      handlers.onDone?.(JSON.parse((ev as MessageEvent).data));
      es.close();
    });
    es.addEventListener('error', () => es.close());
    return () => es.close();
  },
  cancelRun: (id: number) =>
    request<{ cancel_requested: boolean }>(`/api/runs/${id}/cancel`, { method: 'POST' }),
  deleteRun: (id: number) =>
    request<{ deleted: boolean }>(`/api/runs/${id}`, { method: 'DELETE' }),

  compareRuns: (runA: number, runB: number, diffFilter = 'all', domain = '') => {
    const sp = new URLSearchParams({ run_a: String(runA), run_b: String(runB), diff_filter: diffFilter });
    if (domain) sp.set('domain', domain);
    return request<CompareResponse>(`/api/compare?${sp.toString()}`);
  },

  listBadcases: (params: {
    run_id?: number;
    domain?: string;
    audit_status?: string;
    human_label?: string;
    judge_label?: string;
    limit?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params.run_id) sp.set('run_id', String(params.run_id));
    if (params.domain) sp.set('domain', params.domain);
    if (params.audit_status) sp.set('audit_status', params.audit_status);
    if (params.human_label) sp.set('human_label', params.human_label);
    if (params.judge_label) sp.set('judge_label', params.judge_label);
    if (params.limit) sp.set('limit', String(params.limit));
    return request<{ total: number; items: BadcaseRow[] }>(`/api/badcases?${sp.toString()}`);
  },
  runBatchJudge: (body: { run_id: number; provider_id?: number; judge_model?: string; limit?: number; overwrite?: boolean }) =>
    request<{ judged_count: number }>('/api/badcases/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  saveHumanAudit: (traceId: number, humanLabel: string, humanNote: string) =>
    request<{ audit_id: number; human_label: string; is_disagreement: boolean }>(
      `/api/badcases/trace/${traceId}/audit`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ human_label: humanLabel, human_note: humanNote }),
      },
    ),
  getCalibration: (runId?: number) =>
    request<CalibrationResponse>(`/api/badcases/calibration${runId ? `?run_id=${runId}` : ''}`),
  downloadBadcases: async (fmt: 'jsonl' | 'csv', runId?: number) => {
    window.location.href = `/api/badcases/export?fmt=${fmt}${runId ? `&run_id=${runId}` : ''}`;
  },
};

export const api = IS_STATIC_DEMO ? demoEngine : serverApi;
