import { useEffect, useMemo, useRef, useState } from 'react';
import { ChatThread } from './components/ChatThread.tsx';
import { Composer } from './components/Composer.tsx';
import type { AttachedImageState } from './components/Composer.tsx';
import { DecisionInspector } from './components/DecisionInspector.tsx';
import type {
  ChatHistoryItem,
  ChatMessage,
  QuickScenario,
  SelectableModelId,
} from './shared/types.ts';
import { streamChatRequest } from './utils/sseClient.ts';
import { useVoiceCall } from './hooks/useVoiceCall.ts';
import {
  applyThemePreference,
  getStoredThemePreference,
} from './utils/theme.ts';
import type { ThemePreference } from './utils/theme.ts';

const QUICK_SCENARIOS: QuickScenario[] = [
  {
    id: 'greeting',
    label: 'Simple Greeting',
    prompt: "Hey there! How's it going?",
    expectedSummary: 'Skip Web · No Image · Minimal Thinking',
  },
  {
    id: 'general',
    label: 'General Knowledge',
    prompt:
      'Explain why async/await improves readability over nested callbacks with a short TypeScript example.',
    expectedSummary: 'Skip Web · No Image · High Thinking',
  },
  {
    id: 'web',
    label: 'Live Web Lookup',
    prompt:
      'What are the latest major AI model releases or tech news headlines from this week?',
    expectedSummary: 'Tavily Web · No Image · High/Intense Thinking',
  },
  {
    id: 'visual',
    label: 'Visual Gate Check',
    prompt:
      'Look at this screenshot and tell me which build error is causing the failure.',
    expectedSummary: 'Image Recommended · Intense Thinking',
  },
];

function createId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export default function App() {
  const [themePref, setThemePref] = useState<ThemePreference>(() =>
    getStoredThemePreference(),
  );
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [prompt, setPrompt] = useState('');
  const [attachedImage, setAttachedImage] = useState<AttachedImageState | null>(
    null,
  );
  const [isStreaming, setIsStreaming] = useState(false);
  const [selectedModel, setSelectedModel] = useState<SelectableModelId>(
    'gemini-3.5-flash-lite',
  );
  const [selectedMessageId, setSelectedMessageId] = useState<string | null>(
    null,
  );
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  const submitQueryRef = useRef<
    (
      overridePrompt?: string,
      overrideImage?: AttachedImageState | null,
      inputMode?: 'text' | 'voice',
    ) => Promise<void>
  >(async () => {});

  const voiceCall = useVoiceCall({
    isStreaming,
    onTranscriptChange: (nextText) => {
      setPrompt(nextText);
    },
    onSpokenTurn: (spokenText) => {
      void submitQueryRef.current(spokenText, null, 'voice');
    },
  });

  const callActiveRef = useRef(voiceCall.callActive);
  useEffect(() => {
    callActiveRef.current = voiceCall.callActive;
  }, [voiceCall.callActive]);

  useEffect(() => {
    applyThemePreference(themePref);
    if (themePref !== 'system' || typeof window === 'undefined') return;

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const listener = () => {
      applyThemePreference('system');
    };
    media.addEventListener('change', listener);
    return () => media.removeEventListener('change', listener);
  }, [themePref]);

  const handleThemeChange = (pref: ThemePreference) => {
    setThemePref(pref);
    applyThemePreference(pref);
  };

  const handleNewChat = () => {
    abortControllerRef.current?.abort();
    voiceCall.stopSpeaking();
    voiceCall.clearVoiceBuffer(true);
    setIsStreaming(false);
    setMessages([]);
    setPrompt('');
    setAttachedImage(null);
    setSelectedMessageId(null);
  };

  const submitQuery = async (
    overridePrompt?: string,
    overrideImage?: AttachedImageState | null,
    inputMode: 'text' | 'voice' = 'text',
  ) => {
    const cleanPrompt = (overridePrompt ?? prompt).trim();
    const imageToSend =
      overrideImage !== undefined ? overrideImage : attachedImage;

    if (!cleanPrompt && !imageToSend) return;
    if (isStreaming) return;

    const effectiveInputMode: 'text' | 'voice' =
      inputMode === 'voice' || (overridePrompt === undefined && voiceCall.hasVoiceBuffer)
        ? 'voice'
        : 'text';

    voiceCall.stopSpeaking();
    if (overridePrompt === undefined) {
      voiceCall.clearVoiceBuffer(false);
    }

    const history: ChatHistoryItem[] = messages
      .filter((m) => m.text && !m.error)
      .map((m) => ({
        role: m.role,
        text: m.text,
      }));

    const userMessage: ChatMessage = {
      id: createId(),
      role: 'user',
      text: cleanPrompt,
      imagePreviewUrl: imageToSend?.previewUrl,
      imageName: imageToSend?.payload.name,
      createdAt: Date.now(),
    };

    const assistantId = createId();
    const assistantMessage: ChatMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      createdAt: Date.now(),
      stage: 'evaluating_decisions',
    };

    setMessages((prev) => [...prev, userMessage, assistantMessage]);
    setSelectedMessageId(assistantId);
    if (overridePrompt === undefined) setPrompt('');
    if (overrideImage === undefined) setAttachedImage(null);
    setIsStreaming(true);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let accumulatedText = '';
    const startedInCall = callActiveRef.current;

    try {
      await streamChatRequest(
        {
          prompt: cleanPrompt,
          history,
          image: imageToSend?.payload,
          model: selectedModel,
          inputMode: effectiveInputMode,
          voiceCall: startedInCall,
        },
        {
          onStage: (stage) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, stage } : m)),
            );
          },
          onDecision: (trace) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantId ? { ...m, trace } : m)),
            );
          },
          onSearch: (tavily) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId && m.trace
                  ? { ...m, trace: { ...m.trace, tavily } }
                  : m,
              ),
            );
          },
          onDelta: (chunk) => {
            accumulatedText += chunk;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId ? { ...m, text: m.text + chunk } : m,
              ),
            );
          },
          onDone: (trace) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? { ...m, trace, stage: 'complete' }
                  : m,
              ),
            );

            if (callActiveRef.current && accumulatedText.trim()) {
              voiceCall.enqueueSpeech(accumulatedText);
              voiceCall.finishSpeechTurn((ttsMeta) => {
                setMessages((prev) =>
                  prev.map((m) =>
                    m.id === assistantId && m.trace
                      ? {
                          ...m,
                          trace: {
                            ...m.trace,
                            voice: {
                              inputMode: effectiveInputMode,
                              ...(m.trace.voice ?? {}),
                              ...ttsMeta,
                            },
                          },
                        }
                      : m,
                  ),
                );
              });
            }
          },
          onError: (message, trace) => {
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      error: message,
                      trace: trace ?? m.trace,
                      stage: 'error',
                    }
                  : m,
              ),
            );
          },
        },
        controller.signal,
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const msg =
          err instanceof Error ? err.message : 'Network connection error.';
        setMessages((prev) =>
          prev.map((m) =>
            m.id === assistantId
              ? { ...m, error: msg, stage: 'error' }
              : m,
          ),
        );
      }
    } finally {
      setIsStreaming(false);
      abortControllerRef.current = null;
    }
  };

  submitQueryRef.current = submitQuery;

  const assistantMessages = useMemo(
    () => messages.filter((m) => m.role === 'assistant'),
    [messages],
  );

  const activeInspectedMessage = useMemo(() => {
    if (selectedMessageId) {
      const found = assistantMessages.find((m) => m.id === selectedMessageId);
      if (found) return found;
    }
    return assistantMessages[assistantMessages.length - 1] ?? null;
  }, [assistantMessages, selectedMessageId]);

  const activeTurnIndex = activeInspectedMessage
    ? assistantMessages.findIndex((m) => m.id === activeInspectedMessage.id) + 1
    : 0;

  return (
    <div className="h-screen flex flex-col bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      <div className="flex-1 min-h-0 flex">
        <main className="flex-1 min-w-0 flex flex-col">
          <ChatThread
            messages={messages}
            selectedMessageId={activeInspectedMessage?.id ?? null}
            onSelectMessage={(id) => {
              setSelectedMessageId(id);
              setMobileInspectorOpen(true);
            }}
            scenarios={QUICK_SCENARIOS}
            onRunScenario={(scenario) => {
              void submitQuery(scenario.prompt, null);
            }}
          />

          <Composer
            prompt={prompt}
            onPromptChange={(value) => {
              setPrompt(value);
              voiceCall.notifyManualPromptChange(value);
            }}
            attachedImage={attachedImage}
            onAttachImage={setAttachedImage}
            selectedModel={selectedModel}
            onModelChange={setSelectedModel}
            onSubmit={() => void submitQuery(undefined, undefined, 'text')}
            onStop={() => {
              abortControllerRef.current?.abort();
              voiceCall.stopSpeaking();
              setIsStreaming(false);
            }}
            isStreaming={isStreaming}
            callActive={voiceCall.callActive}
            callStatus={voiceCall.callStatus}
            isMuted={voiceCall.isMuted}
            hasVoiceBuffer={voiceCall.hasVoiceBuffer}
            bufferSecondsLeft={voiceCall.bufferSecondsLeft}
            bufferPaused={voiceCall.bufferPaused}
            callError={voiceCall.callError}
            onToggleCall={() => {
              if (voiceCall.callActive) {
                voiceCall.endCall();
              } else {
                void voiceCall.startCall();
              }
            }}
            onToggleMute={voiceCall.toggleMute}
            onStopSpeaking={voiceCall.stopSpeaking}
            onToggleBufferPause={voiceCall.toggleBufferPause}
            onClearVoiceBuffer={() => voiceCall.clearVoiceBuffer(true)}
          />
        </main>

        <aside
          aria-label="Decision 1 Inspector"
          className="hidden lg:block w-[380px] shrink-0 border-l border-zinc-200 dark:border-zinc-800"
        >
          <DecisionInspector
            trace={activeInspectedMessage?.trace ?? null}
            stage={activeInspectedMessage?.stage}
            turnLabel={
              activeTurnIndex > 0 ? `Turn ${activeTurnIndex} trace` : undefined
            }
            themePreference={themePref}
            onThemeChange={handleThemeChange}
            onNewChat={handleNewChat}
            hasMessages={messages.length > 0}
          />
        </aside>
      </div>

      {mobileInspectorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Decision 1 Inspector"
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/40"
        >
          <div className="w-full max-w-sm h-full bg-white dark:bg-zinc-950 border-l border-zinc-200 dark:border-zinc-800 shadow-xl">
            <DecisionInspector
              trace={activeInspectedMessage?.trace ?? null}
              stage={activeInspectedMessage?.stage}
              turnLabel={
                activeTurnIndex > 0 ? `Turn ${activeTurnIndex} trace` : undefined
              }
              themePreference={themePref}
              onThemeChange={handleThemeChange}
              onNewChat={handleNewChat}
              hasMessages={messages.length > 0}
              onCloseMobile={() => setMobileInspectorOpen(false)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
