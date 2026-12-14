import type {
  DecisionGateChoice,
  DecisionGateNoul,
  ImageRoutingStatus,
  ModelProvider,
  SelectableModelId,
  TavilyImage,
  TavilyResult,
  ThinkingBudgetChoice,
} from '../shared/types.ts';

export const DECISION_THRESHOLDS = {
  web: 0.5,
  image: 0.5,
  webImages: 0.5,
} as const;

export const ANSWERING_MODEL: SelectableModelId = 'gemini-3.5-flash-lite';
export const MUSE_EMBER_MODEL: SelectableModelId = 'meta/muse-ember-1.1:free';
export const DECISION_MODEL = 'gemini-decision-1';
export const STT_MODEL = 'gemini-3.5-transcribe-live';
export const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
export const STT_ALLOWED_LANGUAGES = ['en-US', 'fa-IR'] as const;
export const CONVERSATIONAL_TTS_MAX_CHARS = 550;

export interface SelectableModelOption {
  id: SelectableModelId;
  label: string;
  shortLabel: string;
  provider: ModelProvider;
}

export const SELECTABLE_MODELS: readonly SelectableModelOption[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    shortLabel: 'Gemini 3.5',
    provider: 'google',
  },
  {
    id: 'meta/muse-ember-1.1:free',
    label: 'Meta: Muse Ember 1.1 (free)',
    shortLabel: 'Muse Ember 1.1',
    provider: 'openrouter',
  },
] as const;

export function resolveSelectedModel(requested?: unknown): SelectableModelId {
  if (requested === MUSE_EMBER_MODEL) return MUSE_EMBER_MODEL;
  return ANSWERING_MODEL;
}

export function getModelOption(id: SelectableModelId): SelectableModelOption {
  return (
    SELECTABLE_MODELS.find((m) => m.id === id) ?? SELECTABLE_MODELS[0]
  );
}

export interface RawNoulAnswer {
  type: 'noul';
  noul: number;
  confidence: number;
}

export interface RawChoiceAnswer {
  type: 'choice';
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

export type RawDecisionAnswer =
  | RawNoulAnswer
  | RawChoiceAnswer
  | { type: 'score'; [key: string]: unknown };

function isNoulAnswer(ans: RawDecisionAnswer | undefined): ans is RawNoulAnswer {
  return Boolean(
    ans && ans.type === 'noul' && typeof (ans as RawNoulAnswer).noul === 'number',
  );
}

function isChoiceAnswer(
  ans: RawDecisionAnswer | undefined,
): ans is RawChoiceAnswer {
  return Boolean(
    ans &&
      ans.type === 'choice' &&
      typeof (ans as RawChoiceAnswer).choice === 'string' &&
      typeof (ans as RawChoiceAnswer).probabilities === 'object',
  );
}

export interface RawDecisionAnswersMap {
  needs_web?: RawDecisionAnswer;
  needs_image?: RawDecisionAnswer;
  wants_web_images?: RawDecisionAnswer;
  thinking_budget?: RawDecisionAnswer;
  [key: string]: RawDecisionAnswer | undefined;
}

export interface EvaluatedRouting {
  needsWeb: DecisionGateNoul;
  needsImage: DecisionGateNoul;
  wantsWebImages: DecisionGateNoul;
  thinkingBudget: DecisionGateChoice;
  imageRouting: ImageRoutingStatus;
}

function clampProbability(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(0.99, Math.max(0.01, value));
}

function isThinkingBudgetChoice(value: string): value is ThinkingBudgetChoice {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function resolveImageRouting(
  hasAttachedImage: boolean,
  needsImage: boolean,
): ImageRoutingStatus {
  if (hasAttachedImage && needsImage) return 'send_to_llm';
  if (hasAttachedImage && !needsImage) return 'skipped_not_needed';
  if (!hasAttachedImage && needsImage) return 'missing_recommended';
  return 'none';
}

export function evaluateDecisionAnswers(
  answers: RawDecisionAnswersMap | undefined,
  hasAttachedImage: boolean,
): EvaluatedRouting {
  if (!answers) {
    throw new Error('Decision model returned no answers.');
  }

  const rawWeb = answers.needs_web;
  if (!isNoulAnswer(rawWeb)) {
    throw new Error('Decision model omitted valid needs_web noul answer.');
  }

  const rawImage = answers.needs_image;
  if (!isNoulAnswer(rawImage)) {
    throw new Error('Decision model omitted valid needs_image noul answer.');
  }

  const rawThinking = answers.thinking_budget;
  if (!isChoiceAnswer(rawThinking)) {
    throw new Error('Decision model omitted valid thinking_budget choice answer.');
  }

  const webProb = clampProbability(rawWeb.noul);
  const needsWeb: DecisionGateNoul = {
    decision: webProb >= DECISION_THRESHOLDS.web,
    probability: webProb,
    confidence: rawWeb.confidence,
  };

  const imageProb = clampProbability(rawImage.noul);
  const needsImage: DecisionGateNoul = {
    decision: imageProb >= DECISION_THRESHOLDS.image,
    probability: imageProb,
    confidence: rawImage.confidence,
  };

  const rawWebImages = answers.wants_web_images;
  const webImagesProb = isNoulAnswer(rawWebImages)
    ? clampProbability(rawWebImages.noul)
    : 0.01;
  const wantsWebImages: DecisionGateNoul = {
    decision: webImagesProb >= DECISION_THRESHOLDS.webImages,
    probability: webImagesProb,
    confidence: isNoulAnswer(rawWebImages) ? rawWebImages.confidence : 0.99,
  };

  const chosenLevel = isThinkingBudgetChoice(rawThinking.choice)
    ? rawThinking.choice
    : 'medium';

  const probabilities: Record<ThinkingBudgetChoice, number> = {
    low: rawThinking.probabilities.low ?? 0,
    medium: rawThinking.probabilities.medium ?? 0,
    high: rawThinking.probabilities.high ?? 0,
  };

  const thinkingBudget: DecisionGateChoice = {
    choice: chosenLevel,
    confidence: rawThinking.confidence,
    probabilities,
  };

  const imageRouting = resolveImageRouting(hasAttachedImage, needsImage.decision);

  return {
    needsWeb,
    needsImage,
    wantsWebImages,
    thinkingBudget,
    imageRouting,
  };
}

export function shouldContextualizeSearchQuery(
  prompt: string,
  hasHistory: boolean,
): boolean {
  if (!hasHistory) return false;
  return Boolean(prompt.trim() || hasHistory);
}

export function formatHistoryForQueryRewrite(
  history: Array<{ role: 'user' | 'assistant'; text: string }>,
  maxTurns = 8,
  maxCharsPerTurn = 500,
): string {
  return history
    .slice(-maxTurns)
    .map((m) => {
      const compact = m.text.replace(/\s+/g, ' ').trim();
      const clipped =
        compact.length > maxCharsPerTurn
          ? `${compact.slice(0, maxCharsPerTurn)}...`
          : compact;
      return `${m.role === 'user' ? 'User' : 'Assistant'}: ${clipped}`;
    })
    .join('\n');
}

export function buildTavilySearchQuery(prompt: string): string {
  const cleaned = prompt.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= 380) return cleaned;
  return cleaned.slice(0, 380).trim();
}

export function buildTavilyContextBlock(
  results: TavilyResult[],
  images: TavilyImage[] = [],
): string {
  const parts: string[] = [];

  if (results.length > 0) {
    parts.push(
      results
        .map((item, idx) => {
          const snippet = item.content.replace(/\s+/g, ' ').trim();
          return `Source ${idx + 1}: ${item.title}\nURL: ${item.url}\nExcerpt: ${snippet}`;
        })
        .join('\n\n'),
    );
  }

  if (images.length > 0) {
    const imgLines = images
      .slice(0, 2)
      .map(
        (img, idx) =>
          `Image ${idx + 1}: ${img.description || 'Web image'} (${img.url})`,
      )
      .join('\n');
    parts.push(`Web images found by Tavily (up to 2 displayed visually in the chat UI):\n${imgLines}`);
  }

  return parts.join('\n\n');
}

export interface ExecutionProfile {
  decisionTier: ThinkingBudgetChoice;
  effectiveThinkingLevel: 'MINIMAL' | 'LOW' | 'HIGH';
  intensityLabel: string;
  tavilyDepth: 'basic' | 'advanced';
  tavilyMaxResults: number;
  tavilyChunksPerSource: number;
  tavilyQueryCount: 1 | 2;
}

export function getExecutionProfile(
  choice: ThinkingBudgetChoice,
  model: SelectableModelId = ANSWERING_MODEL,
): ExecutionProfile {
  const isOpenRouter = model === MUSE_EMBER_MODEL;

  switch (choice) {
    case 'low':
      return {
        decisionTier: 'low',
        effectiveThinkingLevel: isOpenRouter ? 'LOW' : 'MINIMAL',
        intensityLabel: isOpenRouter ? 'Low' : 'Minimal',
        tavilyDepth: 'basic',
        tavilyMaxResults: 5,
        tavilyChunksPerSource: 1,
        tavilyQueryCount: 1,
      };
    case 'medium':
      return {
        decisionTier: 'medium',
        effectiveThinkingLevel: 'HIGH',
        intensityLabel: 'High',
        tavilyDepth: 'advanced',
        tavilyMaxResults: 8,
        tavilyChunksPerSource: 3,
        tavilyQueryCount: 1,
      };
    case 'high':
      return {
        decisionTier: 'high',
        effectiveThinkingLevel: 'HIGH',
        intensityLabel: 'Intense',
        tavilyDepth: 'advanced',
        tavilyMaxResults: 8,
        tavilyChunksPerSource: 3,
        tavilyQueryCount: 2,
      };
  }
}

export function mergeTavilyResults(
  batches: TavilyResult[][],
  limit = 14,
): TavilyResult[] {
  const seen = new Set<string>();
  const merged: TavilyResult[] = [];

  for (const batch of batches) {
    for (const item of batch) {
      const normalizedUrl = item.url.trim().toLowerCase();
      if (!normalizedUrl || seen.has(normalizedUrl)) continue;
      seen.add(normalizedUrl);
      merged.push(item);
      if (merged.length >= limit) return merged;
    }
  }

  return merged;
}

export function buildAnswerSystemInstruction(params: {
  usedWeb: boolean;
  hasWebImages?: boolean;
  imageRouting: ImageRoutingStatus;
  thinkingLevel: ThinkingBudgetChoice;
  model?: SelectableModelId;
  voiceCall?: boolean;
}): string {
  const modelLabel = getModelOption(params.model ?? ANSWERING_MODEL).label;
  const rules: string[] = [
    `You are a helpful, accurate assistant powered by ${modelLabel} inside an app that supports Tavily live web search and image lookup.`,
    'Never claim you lack the ability to search the web or display web pictures.',
    'Answer clearly and directly in clean Markdown without raw HTML tags (never emit <br> inside Markdown tables).',
  ];

  if (params.usedWeb) {
    rules.push(
      'Live Tavily web search results are provided with the user message. Ground factual and timely claims in those sources and synthesize them naturally in plain prose—never include bracketed citation numbers (such as [1], [2], or [Image 1]) or reference lists in your response. If the sources do not cover a detail, say so plainly.',
    );
    if (params.hasWebImages) {
      rules.push(
        'Tavily also returned matching web images that are displayed directly below your response in the UI. Refer to them helpfully without claiming you cannot show pictures.',
      );
    }
  } else {
    rules.push(
      'The router chose to answer from general knowledge and conversation context without calling web search for this turn. Answer directly without claiming you performed a web search.',
    );
  }

  if (params.imageRouting === 'missing_recommended') {
    rules.push(
      'The router detected that this request likely depends on a user-uploaded image, but no image was attached. Explain clearly what image or visual detail you need the user to attach rather than guessing visual contents.',
    );
  } else if (params.imageRouting === 'skipped_not_needed') {
    rules.push(
      'An image was attached by the user, but the router determined this question does not require inspecting it.',
    );
  }

  if (params.voiceCall) {
    rules.push(
      'Language restriction: Respond ONLY in English or Persian (Farsi), matching the language used by the user (use English for English prompts, Persian for Persian prompts; never reply in any other language).',
    );
    rules.push(
      'Conversational talking length limit: Keep your answer concise, natural, and suitable for speaking aloud—aim for 1 to 3 short conversational sentences (around 35 to 75 words max), avoiding long bullet lists, tables, or walls of text unless the user explicitly asks for full details.',
    );
  } else if (params.thinkingLevel === 'low' && !params.usedWeb) {
    rules.push('Keep the response brief, direct, and lightweight for a simple prompt.');
  } else if (params.thinkingLevel === 'high') {
    rules.push(
      'Use thorough, exhaustive reasoning: synthesize details across all available sources, examine edge cases, trade-offs, and nuances carefully, and deliver a well-structured, comprehensive answer.',
    );
  }

  return rules.join(' ');
}
