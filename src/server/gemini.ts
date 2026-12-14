import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { Content } from '@google/genai';
import {
  ANSWERING_MODEL,
  DECISION_MODEL,
  buildAnswerSystemInstruction,
  buildTavilyContextBlock,
  buildTavilySearchQuery,
  evaluateDecisionAnswers,
  formatHistoryForQueryRewrite,
  getExecutionProfile,
  shouldContextualizeSearchQuery,
} from './decisionLogic.ts';
import type { RawDecisionAnswersMap, EvaluatedRouting } from './decisionLogic.ts';
import type {
  ChatHistoryItem,
  ImageAttachmentPayload,
  ImageRoutingStatus,
  TavilyImage,
  TavilyResult,
  ThinkingBudgetChoice,
} from '../shared/types.ts';

function getApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Select or add a Gemini API key in Settings > Secrets.',
    );
  }
  return key;
}

function createDecisionsClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getApiKey(),
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function createContentClient(): GoogleGenAI {
  return new GoogleGenAI({
    apiKey: getApiKey(),
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function mapThinkingLevel(choice: ThinkingBudgetChoice): ThinkingLevel {
  const profile = getExecutionProfile(choice);
  return profile.effectiveThinkingLevel === 'MINIMAL'
    ? ThinkingLevel.MINIMAL
    : ThinkingLevel.HIGH;
}

export async function runDecision1Routing(params: {
  prompt: string;
  history: ChatHistoryItem[];
  image?: ImageAttachmentPayload;
}): Promise<{ routing: EvaluatedRouting; latencyMs: number }> {
  const decisionsAi = createDecisionsClient();
  const startedAt = Date.now();

  const recentHistory = params.history.slice(-6);
  const historySummary =
    recentHistory.length > 0
      ? recentHistory
          .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.text}`)
          .join('\n')
      : '';

  const contextLines = [
    `Current date: ${new Date().toISOString().slice(0, 10)}`,
    `Image attached with this turn: ${params.image ? 'yes' : 'no'}`,
    historySummary ? `Recent conversation:\n${historySummary}` : '',
    `Current user prompt:\n${params.prompt || '(no text, image only)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  const input: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; data: string; mime_type: string; resolution: 'low' }
  > = [{ type: 'text', text: contextLines + '\n' }];

  if (params.image) {
    input.push({
      type: 'image',
      data: params.image.data,
      mime_type: params.image.mimeType,
      resolution: 'low',
    });
  }

  const result = await decisionsAi.decisions.create({
    model: DECISION_MODEL,
    input: input as Parameters<typeof decisionsAi.decisions.create>[0]['input'],
    questions: {
      needs_web: {
        type: 'noul',
        instructions:
          'Does answering the current user prompt require searching the web via Tavily—either because the user asks to search/browse/look something up online, asks to find/show real pictures, photos, or links from the web, or needs up-to-date facts, current events, recent releases, prices, weather, or external sources?',
        criteria: {
          true_description:
            'Requires Tavily web search: (1) user explicitly asks to search the web, browse, look it up, google it, or check online; (2) user asks to find or show real pictures, photos, images, or website links from the web; (3) current events, recent news, prices, weather, post-cutoff releases, live docs, or niche external facts.',
          false_description:
            'Does NOT require web search: simple greetings ("hi", "hello", "thanks"), casual small talk with no lookup request, timeless general knowledge, pure coding/math/logic, creative writing, or questions answered solely by an attached image.',
        },
      },
      needs_image: {
        type: 'noul',
        instructions:
          'Does answering the current user prompt require inspecting an image attachment uploaded by the user (either attached now or missing and needed from the user)?',
        criteria: {
          true_description:
            'User-uploaded image inspection is needed: the prompt asks to analyze, debug, read, or describe a user-provided photo, screenshot, diagram, or chart.',
          false_description:
            'No user image attachment inspection is needed: the prompt is text-based, or asks the assistant to search/show pictures from the web rather than inspect a user upload.',
        },
      },
      wants_web_images: {
        type: 'noul',
        instructions:
          'Is the user asking to see, find, or retrieve pictures, photos, or images from the web?',
        criteria: {
          true_description:
            'User wants to see photos/pictures/images (e.g., "show me a picture of it", "find photos of...", or "search the web" immediately after asking for a picture).',
          false_description:
            'User is asking for text information, links, code, conversation, or analysis of their own uploaded image rather than web photos.',
        },
      },
      thinking_budget: {
        type: 'choice',
        instructions:
          'Which reasoning tier should Gemini 3.5 Flash Lite use for this prompt?',
        criteria: {
          low: 'Minimal reasoning: simple greetings ("hi", "thanks"), trivial one-line facts, or quick lookups.',
          medium:
            'High reasoning: standard explanations, summarizing web search results, everyday coding help, comparisons, or image descriptions.',
          high: 'Intense deep reasoning: complex multi-step synthesis across sources, thorough research, deep debugging, math/logic proofs, architecture tradeoffs, or intricate visual plus web analysis.',
        },
      },
    },
  });

  const latencyMs = Date.now() - startedAt;

  if (!result.answers) {
    const reason = result.prompt_feedback?.block_reason
      ? `Blocked by Decision 1 safety filter (${result.prompt_feedback.block_reason}).`
      : 'Decision 1 did not return any decision answers.';
    throw new Error(reason);
  }

  const routing = evaluateDecisionAnswers(
    result.answers as unknown as RawDecisionAnswersMap,
    Boolean(params.image),
  );

  return { routing, latencyMs };
}

export async function resolveSearchQueries(
  prompt: string,
  history: ChatHistoryItem[],
  wantsWebImages: boolean,
  queryCount: 1 | 2,
): Promise<{ queries: string[]; contextualized: boolean }> {
  const fallback = buildTavilySearchQuery(prompt || 'visual query');
  const hasHistory = history.length > 0;
  const needsRewrite =
    shouldContextualizeSearchQuery(prompt, hasHistory) || queryCount === 2;

  if (!needsRewrite) {
    return { queries: [fallback], contextualized: false };
  }

  try {
    const ai = createContentClient();
    const recent = hasHistory
      ? formatHistoryForQueryRewrite(history, 8, 500)
      : '(none)';
    const today = new Date().toISOString().slice(0, 10);

    const instruction =
      queryCount === 2
        ? 'You formulate 2 distinct, complementary Tavily web search queries (one per line) to thoroughly research the user’s question using any conversation context. Each query must be 3 to 10 words, concrete, free of vague pronouns ("it", "ones", "what else"), and include the current year when asking for latest/recent info. Line 1: primary topic query. Line 2: benchmarks, comparisons, official docs, or deeper angle. Output ONLY the 2 lines.'
        : 'You formulate 1 standalone web search query for Tavily from a multi-turn conversation. Identify the exact subject, product category, technology, or entity being discussed in the conversation history and combine it with the user’s latest question. Never emit vague words like "ones", "it", "what else", or "on the market" without the concrete subject. Include the current year when asking for latest/newest items. Output ONLY a crisp 3 to 10 word search query with no quotes or punctuation.';

    const response = await ai.models.generateContent({
      model: ANSWERING_MODEL,
      contents: `Current date: ${today}\n\nConversation history:\n${recent}\n\nLatest user message: "${prompt}"\nNeeds web images: ${wantsWebImages ? 'yes' : 'no'}`,
      config: {
        systemInstruction: instruction,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    });

    const lines = (response.text ?? '')
      .split('\n')
      .map((line) => line.replace(/^\d+[.)]\s*/, '').replace(/["']/g, '').trim())
      .filter((line) => line.length >= 2)
      .map((line) => buildTavilySearchQuery(line));

    const unique = Array.from(new Set(lines)).slice(0, queryCount);
    if (unique.length > 0) {
      return {
        queries: unique,
        contextualized: hasHistory,
      };
    }
  } catch {
    // Fall back to raw query if rewrite fails
  }

  return { queries: [fallback], contextualized: false };
}

export async function streamGeminiAnswer(params: {
  prompt: string;
  history: ChatHistoryItem[];
  image?: ImageAttachmentPayload;
  imageRouting: ImageRoutingStatus;
  tavilyQuery?: string;
  tavilyResults: TavilyResult[];
  tavilyImages?: TavilyImage[];
  usedWeb: boolean;
  thinkingLevel: ThinkingBudgetChoice;
  voiceCall?: boolean;
  onDelta: (textChunk: string) => void;
}): Promise<{
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
  thoughtTokens?: number;
}> {
  const ai = createContentClient();
  const startedAt = Date.now();

  const contents: Content[] = params.history.slice(-10).map((item) => ({
    role: item.role === 'user' ? 'user' : 'model',
    parts: [{ text: item.text }],
  }));

  const currentParts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [];

  if (params.image && params.imageRouting === 'send_to_llm') {
    currentParts.push({
      inlineData: {
        mimeType: params.image.mimeType,
        data: params.image.data,
      },
    });
  }

  const tavilyContext = params.usedWeb
    ? buildTavilyContextBlock(params.tavilyResults, params.tavilyImages ?? [])
    : '';

  const userMessageText = tavilyContext
    ? `User query: ${params.prompt}\n\nTavily search query used: ${params.tavilyQuery || params.prompt}\n\nTavily live web search results:\n${tavilyContext}`
    : params.prompt || 'Please examine the attached image.';

  currentParts.push({ text: userMessageText });
  contents.push({ role: 'user', parts: currentParts });

  const systemInstruction = buildAnswerSystemInstruction({
    usedWeb: params.usedWeb,
    hasWebImages: Boolean(params.tavilyImages && params.tavilyImages.length > 0),
    imageRouting: params.imageRouting,
    thinkingLevel: params.thinkingLevel,
    voiceCall: params.voiceCall,
  });

  const stream = await ai.models.generateContentStream({
    model: ANSWERING_MODEL,
    contents,
    config: {
      systemInstruction,
      thinkingConfig: {
        thinkingLevel: mapThinkingLevel(params.thinkingLevel),
      },
    },
  });

  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let thoughtTokens: number | undefined;

  for await (const chunk of stream) {
    if (chunk.text) {
      params.onDelta(chunk.text);
    }
    const usage = chunk.usageMetadata as
      | {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
        }
      | undefined;
    if (usage) {
      if (typeof usage.promptTokenCount === 'number') {
        inputTokens = usage.promptTokenCount;
      }
      if (typeof usage.candidatesTokenCount === 'number') {
        outputTokens = usage.candidatesTokenCount;
      }
      if (typeof usage.thoughtsTokenCount === 'number') {
        thoughtTokens = usage.thoughtsTokenCount;
      }
    }
  }

  return {
    latencyMs: Date.now() - startedAt,
    inputTokens,
    outputTokens,
    thoughtTokens,
  };
}
