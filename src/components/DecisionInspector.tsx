import {
  AlertTriangle,
  Check,
  ExternalLink,
  Minus,
  Monitor,
  Moon,
  Plus,
  Sun,
  X,
} from 'lucide-react';
import type {
  DecisionTrace,
  ImageRoutingStatus,
  PipelineStage,
  ThinkingBudgetChoice,
} from '../shared/types.ts';
import type { ThemePreference } from '../utils/theme.ts';

interface DecisionInspectorProps {
  trace: DecisionTrace | null;
  stage?: PipelineStage;
  turnLabel?: string;
  themePreference: ThemePreference;
  onThemeChange: (pref: ThemePreference) => void;
  onNewChat: () => void;
  hasMessages: boolean;
  onCloseMobile?: () => void;
}

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: typeof Sun;
}> = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'Auto', icon: Monitor },
];

function formatPct(val: number): string {
  return `${Math.round(val * 100)}%`;
}

function describeImageRouting(
  status: ImageRoutingStatus,
  model?: string,
): string {
  const modelLabel =
    model === 'meta/muse-ember-1.1:free'
      ? 'Meta: Muse Ember 1.1'
      : 'Gemini 3.5 Flash Lite';
  switch (status) {
    case 'send_to_llm':
      return `Attached image sent to ${modelLabel}`;
    case 'skipped_not_needed':
      return 'Image attached, skipped by router (not needed)';
    case 'missing_recommended':
      return 'No image attached — visual input recommended';
    case 'none':
      return 'No image attached or needed';
  }
}

const THINKING_LEVELS: ThinkingBudgetChoice[] = ['low', 'medium', 'high'];

export function DecisionInspector({
  trace,
  stage,
  turnLabel,
  themePreference,
  onThemeChange,
  onNewChat,
  hasMessages,
  onCloseMobile,
}: DecisionInspectorProps) {
  return (
    <div className="h-full flex flex-col bg-zinc-50/70 dark:bg-zinc-900/40 text-zinc-900 dark:text-zinc-100">
      <div className="shrink-0 px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">
            Decision 1 Inspector
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
            {trace
              ? `${turnLabel || 'Trace'} · ${trace.llm.model}`
              : 'gemini-3.5-flash-lite · Dev routing telemetry'}
          </p>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <div
            role="group"
            aria-label="Color theme"
            className="flex items-center gap-0.5 p-0.5 rounded-lg bg-zinc-200/60 dark:bg-zinc-800/80 border border-zinc-200 dark:border-zinc-700/70"
          >
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              const active = themePreference === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onThemeChange(opt.value)}
                  aria-pressed={active}
                  aria-label={`Use ${opt.label} theme`}
                  title={`${opt.label} theme`}
                  className={`p-1.5 rounded-md transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
                    active
                      ? 'bg-white dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 shadow-xs'
                      : 'text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-200'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onNewChat}
            disabled={!hasMessages}
            aria-label="New chat"
            title="New chat"
            className="p-1.5 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
          </button>

          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close decision inspector"
              className="lg:hidden p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {!trace ? (
        <div className="flex-1 p-5 flex flex-col justify-center">
          <div className="space-y-4 text-sm text-zinc-600 dark:text-zinc-400">
            <p className="font-medium text-zinc-900 dark:text-zinc-100">
              Waiting for a prompt
            </p>
            <p className="leading-relaxed text-xs">
              Send any message or pick a scenario to inspect calibrated probabilities
              from <span className="font-mono">gemini-decision-1</span> before{' '}
              <span className="font-mono">gemini-3.5-flash-lite</span> or{' '}
              <span className="font-mono">meta/muse-ember-1.1:free</span> generates a
              response.
            </p>
            <div className="pt-2 border-t border-zinc-200 dark:border-zinc-800 space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-zinc-500 dark:text-zinc-400">Gate 1</span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  needs_web (noul)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-500 dark:text-zinc-400">Gate 2</span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  needs_image (noul)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-zinc-500 dark:text-zinc-400">Gate 3</span>
                <span className="font-mono text-zinc-800 dark:text-zinc-200">
                  thinking_budget (choice)
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Gate 1: Web Search */}
          <section aria-label="Web search decision gate" className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                01. Web Search Gate
              </span>
              <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                noul · P={formatPct(trace.needsWeb.probability)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {trace.needsWeb.decision ? (
                <Check
                  className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <Minus
                  className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {trace.needsWeb.decision
                  ? 'Invoke Tavily Web Search'
                  : 'Skip Web Search (General Knowledge)'}
              </span>
            </div>

            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className={`h-full transition-all ${
                  trace.needsWeb.decision
                    ? 'bg-emerald-600 dark:bg-emerald-400'
                    : 'bg-zinc-500 dark:bg-zinc-400'
                }`}
                style={{ width: `${Math.round(trace.needsWeb.probability * 100)}%` }}
              />
            </div>

            {trace.tavily.invoked && (
              <div className="pt-1 space-y-1.5 text-xs text-zinc-600 dark:text-zinc-400">
                {(trace.tavily.queries?.length
                  ? trace.tavily.queries
                  : trace.tavily.query
                    ? [trace.tavily.query]
                    : []
                ).map((q, idx) => (
                  <p
                    key={`${q}-${idx}`}
                    className="font-mono text-[11px] text-zinc-700 dark:text-zinc-300 break-words"
                  >
                    Query{trace.tavily.queries && trace.tavily.queries.length > 1 ? ` ${idx + 1}` : ''}: “{q}”
                    {idx === 0 && trace.tavily.contextualizedFromHistory
                      ? ' (contextualized)'
                      : ''}
                  </p>
                ))}
                {trace.tavily.error ? (
                  <div className="flex items-start gap-1.5 text-red-600 dark:text-red-400">
                    <AlertTriangle
                      className="w-3.5 h-3.5 mt-0.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span>{trace.tavily.error}</span>
                  </div>
                ) : (
                  <p className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                    Depth: {trace.tavily.searchDepth ?? 'basic'} ·{' '}
                    {trace.tavily.results.length} results
                    {typeof trace.tavily.latencyMs === 'number'
                      ? ` · ${trace.tavily.latencyMs}ms`
                      : ''}
                  </p>
                )}
              </div>
            )}
          </section>

          <hr className="border-zinc-200 dark:border-zinc-800" />

          {/* Gate 2: Image Attachment */}
          <section
            aria-label="Image attachment decision gate"
            className="space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                02. Image Attachment Gate
              </span>
              <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                noul · P={formatPct(trace.needsImage.probability)}
              </span>
            </div>

            <div className="flex items-center gap-2">
              {trace.imageRouting === 'missing_recommended' ? (
                <AlertTriangle
                  className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0"
                  aria-hidden="true"
                />
              ) : trace.needsImage.decision ? (
                <Check
                  className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0"
                  aria-hidden="true"
                />
              ) : (
                <Minus
                  className="w-4 h-4 text-zinc-400 dark:text-zinc-500 shrink-0"
                  aria-hidden="true"
                />
              )}
              <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                {describeImageRouting(trace.imageRouting, trace.llm.model)}
              </span>
            </div>

            <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
              <div
                className={`h-full transition-all ${
                  trace.imageRouting === 'missing_recommended'
                    ? 'bg-amber-600 dark:bg-amber-400'
                    : trace.needsImage.decision
                      ? 'bg-emerald-600 dark:bg-emerald-400'
                      : 'bg-zinc-500 dark:bg-zinc-400'
                }`}
                style={{ width: `${Math.round(trace.needsImage.probability * 100)}%` }}
              />
            </div>
          </section>

          <hr className="border-zinc-200 dark:border-zinc-800" />

          {/* Gate 3: Thinking Budget */}
          <section aria-label="Thinking budget decision gate" className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                03. Thinking Budget Gate
              </span>
              <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                choice · {trace.thinkingBudget.choice.toUpperCase()} (
                {formatPct(trace.thinkingBudget.confidence)})
              </span>
            </div>

            <div className="space-y-2">
              {THINKING_LEVELS.map((level) => {
                const prob = trace.thinkingBudget.probabilities[level] ?? 0;
                const isChosen = trace.thinkingBudget.choice === level;
                const label = level.charAt(0).toUpperCase() + level.slice(1);
                return (
                  <div key={level} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span
                        className={
                          isChosen
                            ? 'font-semibold text-zinc-900 dark:text-zinc-100'
                            : 'text-zinc-500 dark:text-zinc-400'
                        }
                      >
                        {label}
                        {isChosen ? ' (selected)' : ''}
                      </span>
                      <span className="font-mono tabular-nums text-zinc-600 dark:text-zinc-300">
                        {formatPct(prob)}
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          isChosen
                            ? 'bg-zinc-900 dark:bg-zinc-100'
                            : 'bg-zinc-400 dark:bg-zinc-600'
                        }`}
                        style={{ width: `${Math.round(prob * 100)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          <hr className="border-zinc-200 dark:border-zinc-800" />

          {/* Execution Ledger */}
          <section aria-label="Execution telemetry" className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                04. Execution Ledger
              </span>
              {stage && stage !== 'complete' && (
                <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                  {stage}
                </span>
              )}
            </div>

            <dl className="space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">Router model</dt>
                <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                  gemini-decision-1 · {trace.decisionLatencyMs}ms
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">
                  Router output tokens
                </dt>
                <dd className="font-mono text-zinc-800 dark:text-zinc-200">0</dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">Web search</dt>
                <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                  {trace.tavily.invoked
                    ? `tavily (${trace.tavily.searchDepth ?? 'basic'}) · ${trace.tavily.latencyMs ?? 0}ms`
                    : 'skipped'}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">Answer model</dt>
                <dd className="font-mono text-zinc-800 dark:text-zinc-200 text-right">
                  {trace.llm.model}
                </dd>
              </div>
              {trace.llm.provider && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">Provider</dt>
                  <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                    {trace.llm.provider}
                  </dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-2">
                <dt className="text-zinc-500 dark:text-zinc-400">Thinking mode</dt>
                <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                  {trace.llm.intensityLabel
                    ? `${trace.llm.intensityLabel} (${trace.llm.effectiveThinkingLevel})`
                    : trace.llm.thinkingLevel}
                </dd>
              </div>
              {typeof trace.llm.latencyMs === 'number' && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">Answer latency</dt>
                  <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                    {trace.llm.latencyMs}ms
                  </dd>
                </div>
              )}
              {(typeof trace.llm.inputTokens === 'number' ||
                typeof trace.llm.outputTokens === 'number') && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">Tokens</dt>
                  <dd className="font-mono text-zinc-800 dark:text-zinc-200">
                    {trace.llm.inputTokens ?? 0} in / {trace.llm.outputTokens ?? 0}{' '}
                    out
                    {typeof trace.llm.thoughtTokens === 'number' &&
                    trace.llm.thoughtTokens > 0
                      ? ` / ${trace.llm.thoughtTokens} think`
                      : ''}
                  </dd>
                </div>
              )}
              {trace.voice?.sttModel && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">STT model</dt>
                  <dd className="font-mono text-zinc-800 dark:text-zinc-200 text-right">
                    {trace.voice.sttModel}
                  </dd>
                </div>
              )}
              {trace.voice?.ttsModel && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">TTS model</dt>
                  <dd className="font-mono text-zinc-800 dark:text-zinc-200 text-right">
                    {trace.voice.ttsModel}
                    {typeof trace.voice.ttsLatencyMs === 'number'
                      ? ` · ${trace.voice.ttsLatencyMs}ms`
                      : ''}
                  </dd>
                </div>
              )}
              {trace.voice?.ttsError && (
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-zinc-500 dark:text-zinc-400">TTS status</dt>
                  <dd className="font-mono text-red-600 dark:text-red-400 text-right">
                    {trace.voice.ttsError}
                  </dd>
                </div>
              )}
            </dl>
          </section>

          {trace.tavily.results.length > 0 && (
            <>
              <hr className="border-zinc-200 dark:border-zinc-800" />
              <section aria-label="Retrieved web snippets" className="space-y-2.5">
                <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                  05. Tavily Sources & Snippets ({trace.tavily.results.length})
                </span>
                <div className="space-y-3">
                  {trace.tavily.results.map((item, idx) => (
                    <div key={`${item.url}-${idx}`} className="space-y-1 text-xs">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-zinc-900 dark:text-zinc-100 hover:underline"
                      >
                        <span>
                          [{idx + 1}] {item.title}
                        </span>
                        <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
                      </a>
                      <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed line-clamp-3">
                        {item.content}
                      </p>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </div>
  );
}
