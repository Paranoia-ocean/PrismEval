export interface TaxonomyItem {
  code: string;
  label_cn: string;
  color: string;
  description: string;
}

export interface ProviderConfig {
  id: number;
  name: string;
  provider_type: 'openai_compatible' | 'mock';
  base_url: string;
  has_api_key: boolean;
  api_key_masked: string;
  default_model: string;
  judge_model: string;
  is_default: boolean;
  created_at: string;
}

export interface DatasetSummary {
  id: number;
  name: string;
  description: string;
  task_type: string;
  source: string;
  item_count: number;
  run_count: number;
  domains: Record<string, number>;
  label_balance: {
    distribution: Record<string, number>;
    chi2_vs_uniform: number;
    p_value: number;
  } | null;
  created_at: string;
}

export interface DatasetItemRow {
  id: number;
  item_code: string;
  domain: string;
  question: string;
  options: Record<string, string>;
  ground_truth: string;
}

export interface PromptTemplate {
  id: number;
  name: string;
  version: string;
  strategy: string;
  system_prompt: string;
  user_template: string;
  answer_regex: string;
  description: string;
  created_at: string;
}

export interface OptionBiasResult {
  valid_predictions: number;
  gt_distribution: Record<string, number>;
  pred_distribution: Record<string, number>;
  chi2: number;
  p_value: number;
  is_biased: boolean;
}

export interface DomainMetric {
  domain: string;
  total: number;
  correct: number;
  accuracy: number;
  ci_low: number;
  ci_high: number;
  avg_latency_sec: number;
}

export interface RunSummary {
  id: number;
  name: string;
  dataset_id: number;
  dataset_name: string;
  prompt_id: number | null;
  prompt_name: string;
  provider_id: number | null;
  model_id: string;
  strategy: string;
  temperature: number;
  max_tokens: number;
  concurrency: number;
  sample_limit: number | null;
  status: 'pending' | 'running' | 'completed' | 'cancelled' | 'failed';
  total_items: number;
  completed_items: number;
  correct_items: number;
  accuracy: number;
  ci_low: number;
  ci_high: number;
  macro_f1: number;
  format_compliance: number;
  avg_latency_sec: number;
  p50_latency_sec: number;
  p95_latency_sec: number;
  avg_prompt_tokens: number;
  avg_completion_tokens: number;
  total_tokens: number;
  option_bias: OptionBiasResult;
  domain_metrics: DomainMetric[];
  error_message: string | null;
  created_at: string | null;
  finished_at: string | null;
}

export interface OverviewResponse {
  kpis: {
    dataset_count: number;
    run_count: number;
    completed_run_count: number;
    total_traces: number;
    total_badcases: number;
    total_audits: number;
    human_audited: number;
    best_accuracy: number;
    best_run_name: string;
    cohens_kappa: number;
    kappa_paired: number;
  };
  leaderboard: RunSummary[];
  domain_comparison: Array<Record<string, string | number | null>>;
  chart_run_names: string[];
}

export interface McNemarResult {
  n_paired: number;
  both_correct: number;
  both_wrong: number;
  a_right_b_wrong: number;
  a_wrong_b_right: number;
  acc_a: number;
  acc_b: number;
  delta_b_minus_a: number;
  chi2_cc: number;
  p_value: number;
  significance: string;
}

export interface DiffRow {
  item_code: string;
  domain: string;
  status: 'regressed' | 'improved' | 'both_wrong' | 'both_right';
  question: string;
  options: Record<string, string>;
  ground_truth: string;
  run_a: {
    predicted: string;
    is_correct: boolean;
    latency_sec: number;
    completion_tokens: number;
    raw_output: string;
  };
  run_b: {
    predicted: string;
    is_correct: boolean;
    latency_sec: number;
    completion_tokens: number;
    raw_output: string;
  };
}

export interface CompareResponse {
  run_a: RunSummary;
  run_b: RunSummary;
  mcnemar: McNemarResult;
  domain_deltas: Array<McNemarResult & { domain: string }>;
  total_filtered_diffs: number;
  diffs: DiffRow[];
}

export interface BadcaseRow {
  trace_id: number;
  audit_id: number | null;
  run_id: number;
  run_name: string;
  item_code: string;
  domain: string;
  question: string;
  options: Record<string, string>;
  ground_truth: string;
  predicted: string;
  format_compliant: boolean;
  latency_sec: number;
  completion_tokens: number;
  raw_output: string;
  llm_judge_model: string;
  llm_judge_label: string;
  llm_judge_label_cn: string;
  llm_judge_reason: string;
  human_label: string;
  human_label_cn: string;
  human_note: string;
  is_disagreement: boolean;
}

export interface CalibrationResponse {
  total_badcases: number;
  judged_count: number;
  human_audited_count: number;
  taxonomy: TaxonomyItem[];
  calibration: {
    n_paired: number;
    raw_agreement: number;
    cohens_kappa: number;
    interpretation: string;
    categories: string[];
    confusion_matrix: Record<string, Record<string, number>>;
    human_distribution: Record<string, number>;
    judge_distribution: Record<string, number>;
    per_category_recall: Record<string, number | null>;
  };
  insights: string[];
}
