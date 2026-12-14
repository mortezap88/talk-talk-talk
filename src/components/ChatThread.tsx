import { useEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUpRight, Loader2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type {
  ChatMessage,
  DecisionTrace,
  PipelineStage,
  QuickScenario,
  TavilyImage,
} from '../shared/types.ts';
import { formatAssistantMarkdown } from '../shared/textFormat.ts';

interface ChatThreadProps {
  messages: ChatMessage[];
  selectedMessageId: string | null;
  onSelectMessage: (id: string) => void;
  scenarios: QuickScenario[];
  onRunScenario: (scenario: QuickScenario) => void;
}

function formatStageLabel(
  stage: PipelineStage | undefined,
  trace?: DecisionTrace,
): string {
  switch (stage) {
    case 'evaluating_decisions':
      return 'Evaluating routing gates with Gemini Decision 1...';
    case 'searching_web':
      return 'Querying Tavily web search...';
    case 'generating_answer': {
      const modelLabel =
        trace?.llm.model === 'meta/muse-ember-1.1:free'
          ? 'Meta: Muse Ember 1.1'
          : 'Gemini 3.5 Flash Lite';
      return `Generating answer with ${modelLabel}...`;
    }
    default:
      return 'Processing...';
  }
}

function WebImageGallery({ images }: { images: TavilyImage[] }) {
  const [brokenUrls, setBrokenUrls] = useState<Record<string, boolean>>({});

  const visibleImages = images
    .filter((img) => !brokenUrls[img.url])
    .slice(0, 2);
  if (visibleImages.length === 0) {
    return null;
  }

  return (
    <div
      className={
        visibleImages.length === 1
          ? 'pt-1 max-w-xs'
          : 'pt-1 grid grid-cols-2 gap-2 max-w-lg'
      }
    >
      {visibleImages.map((img, idx) => (
        <a
          key={`${img.url}-${idx}`}
          href={img.url}
          target="_blank"
          rel="noopener noreferrer"
          className="group block overflow-hidden rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900"
        >
          <img
            src={img.url}
            alt={img.description || `Web image ${idx + 1}`}
            referrerPolicy="no-referrer"
            onError={() => {
              setBrokenUrls((prev) =>
                prev[img.url] ? prev : { ...prev, [img.url]: true },
              );
            }}
            className="w-full h-36 object-cover group-hover:opacity-90 transition-opacity"
          />
        </a>
      ))}
    </div>
  );
}

export function ChatThread({
  messages,
  selectedMessageId,
  onSelectMessage,
  scenarios,
  onRunScenario,
}: ChatThreadProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastMsg = messages[messages.length - 1];

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, lastMsg?.text, lastMsg?.stage, lastMsg?.error]);

  if (messages.length === 0) {
    return (
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-10 flex items-center justify-center">
        <div className="w-full max-w-2xl">
          <div className="mb-8">
            <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 text-balance">
              Adaptive routing before every answer
            </h1>
            <p className="mt-2.5 text-[15px] leading-relaxed text-zinc-600 dark:text-zinc-400 max-w-xl">
              Gemini Decision 1 evaluates whether each prompt needs Tavily web search,
              an image attachment, and low, medium, or high thinking before Gemini 3.5
              Flash Lite (or Meta: Muse Ember 1.1) responds.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {scenarios.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onRunScenario(item)}
                className="group text-left p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:bg-zinc-50 dark:hover:bg-zinc-900/70 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {item.label}
                  </span>
                  <ArrowUpRight
                    className="w-3.5 h-3.5 text-zinc-400 group-hover:text-zinc-700 dark:group-hover:text-zinc-200 transition-colors shrink-0"
                    aria-hidden="true"
                  />
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400 line-clamp-2">
                  {item.prompt}
                </p>
                <p className="mt-2.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-500">
                  {item.expectedSummary}
                </p>
              </button>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6">
      <div className="max-w-3xl mx-auto space-y-8">
        {messages.map((msg) => {
          if (msg.role === 'user') {
            return (
              <div key={msg.id} className="flex justify-end">
                <div className="max-w-[85%] space-y-2">
                  {msg.imagePreviewUrl && (
                    <div className="flex justify-end">
                      <img
                        src={msg.imagePreviewUrl}
                        alt={msg.imageName || 'User uploaded image'}
                        className="max-h-48 rounded-lg border border-zinc-200 dark:border-zinc-800 object-contain bg-zinc-50 dark:bg-zinc-900"
                      />
                    </div>
                  )}
                  {msg.text && (
                    <div className="px-4 py-2.5 rounded-xl bg-zinc-100 dark:bg-zinc-900 text-zinc-900 dark:text-zinc-100 text-[15px] leading-relaxed">
                      {msg.text}
                    </div>
                  )}
                </div>
              </div>
            );
          }

          const isSelected = selectedMessageId === msg.id;
          const isRunning =
            msg.stage === 'evaluating_decisions' ||
            msg.stage === 'searching_web' ||
            msg.stage === 'generating_answer';

          return (
            <article
              key={msg.id}
              className="group/turn space-y-3 pb-5 border-b border-zinc-100 dark:border-zinc-900 last:border-b-0"
            >
              {isRunning && !msg.text && (
                <div className="flex items-center gap-2 text-sm text-zinc-500 dark:text-zinc-400 py-1">
                  <Loader2
                    className="w-4 h-4 animate-spin shrink-0"
                    aria-hidden="true"
                  />
                  <span>{formatStageLabel(msg.stage, msg.trace)}</span>
                </div>
              )}

              {msg.text && (
                <div className="markdown-prose text-[15px] text-zinc-900 dark:text-zinc-100 [&_pre]:bg-zinc-100 dark:[&_pre]:bg-zinc-900 [&_pre]:border [&_pre]:border-zinc-200 dark:[&_pre]:border-zinc-800 [&_code]:bg-zinc-100 dark:[&_code]:bg-zinc-900 [&_table]:border-zinc-200 dark:[&_table]:border-zinc-800 [&_th]:bg-zinc-50 dark:[&_th]:bg-zinc-900/70 [&_th]:border-zinc-200 dark:[&_th]:border-zinc-800 [&_td]:border-zinc-200 dark:[&_td]:border-zinc-800 [&_hr]:border-zinc-200 dark:[&_hr]:border-zinc-800">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {formatAssistantMarkdown(msg.text)}
                  </ReactMarkdown>
                </div>
              )}

              {msg.error && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 p-3.5 rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/30 text-sm text-red-700 dark:text-red-300"
                >
                  <AlertCircle
                    className="w-4 h-4 mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span>{msg.error}</span>
                </div>
              )}

              {msg.trace?.tavily.images && msg.trace.tavily.images.length > 0 && (
                <WebImageGallery images={msg.trace.tavily.images} />
              )}

              {msg.trace && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => onSelectMessage(msg.id)}
                    aria-pressed={isSelected}
                    className={`px-2 py-0.5 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      isSelected
                        ? 'text-zinc-900 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-900'
                        : 'text-zinc-400 dark:text-zinc-500 hover:text-zinc-700 dark:hover:text-zinc-300'
                    }`}
                  >
                    {isSelected ? 'Inspecting' : 'Inspect'}
                  </button>
                </div>
              )}
            </article>
          );
        })}
        <div ref={bottomRef} />
      </div>
    </div>
  );
}
