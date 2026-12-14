export type ThinkingBudgetChoice = 'low' | 'medium' | 'high';

export type SelectableModelId =
  | 'gemini-3.5-flash-lite'
  | 'meta/muse-ember-1.1:free';

export type ModelProvider = 'google' | 'openrouter';

export type ImageRoutingStatus =
  | 'send_to_llm'
  | 'skipped_not_needed'
  | 'missing_recommended'
  | 'none';

export type PipelineStage =
  | 'evaluating_decisions'
  | 'searching_web'
  | 'generating_answer'
  | 'complete'
  | 'error';

export interface DecisionGateNoul {
  decision: boolean;
  probability: number;
  confidence: number;
}

export interface DecisionGateChoice {
  choice: ThinkingBudgetChoice;
  confidence: number;
  probabilities: Record<ThinkingBudgetChoice, number>;
}

export interface TavilyResult {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export interface TavilyImage {
  url: string;
  description?: string;
}

export interface TavilyTrace {
  invoked: boolean;
  query?: string;
  queries?: string[];
  contextualizedFromHistory?: boolean;
  searchDepth?: 'basic' | 'advanced';
  latencyMs?: number;
  results: TavilyResult[];
  images?: TavilyImage[];
  error?: string;
}

export interface LlmExecutionTrace {
  model: string;
  provider?: ModelProvider;
  thinkingLevel: ThinkingBudgetChoice;
  effectiveThinkingLevel?: 'MINIMAL' | 'LOW' | 'HIGH';
  intensityLabel?: string;
  latencyMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}

export interface VoiceExecutionTrace {
  inputMode: 'text' | 'voice';
  sttModel?: string;
  ttsModel?: string;
  ttsLatencyMs?: number;
  ttsError?: string;
}

export interface DecisionTrace {
  needsWeb: DecisionGateNoul;
  needsImage: DecisionGateNoul;
  wantsWebImages?: DecisionGateNoul;
  thinkingBudget: DecisionGateChoice;
  imageRouting: ImageRoutingStatus;
  decisionLatencyMs: number;
  tavily: TavilyTrace;
  llm: LlmExecutionTrace;
  voice?: VoiceExecutionTrace;
}

export interface ImageAttachmentPayload {
  data: string;
  mimeType: string;
  name?: string;
}

export interface ChatHistoryItem {
  role: 'user' | 'assistant';
  text: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  imagePreviewUrl?: string;
  imageName?: string;
  createdAt: number;
  trace?: DecisionTrace;
  error?: string;
  stage?: PipelineStage;
}

export interface QuickScenario {
  id: string;
  label: string;
  prompt: string;
  expectedSummary: string;
}
