import {
  MUSE_EMBER_MODEL,
  buildAnswerSystemInstruction,
  buildTavilyContextBlock,
} from './decisionLogic.ts';
import type {
  ChatHistoryItem,
  ImageAttachmentPayload,
  ImageRoutingStatus,
  TavilyImage,
  TavilyResult,
  ThinkingBudgetChoice,
} from '../shared/types.ts';

const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

function getOpenRouterApiKey(): string {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  if (!key || key === 'MY_OPENROUTER_API_KEY') {
    throw new Error(
      'OPENROUTER_API_KEY is not configured. Add your OpenRouter API key in Settings > Secrets to use Meta: Muse Ember 1.1 (free).',
    );
  }
  return key;
}

export function isOpenRouterConfigured(): boolean {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  return Boolean(key && key !== 'MY_OPENROUTER_API_KEY');
}

function mapReasoningEffort(
  choice: ThinkingBudgetChoice,
): 'low' | 'high' {
  return choice === 'low' ? 'low' : 'high';
}

type OpenRouterMessageContent =
  | string
  | Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    >;

interface OpenRouterStreamChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: {
      reasoning_tokens?: number;
    };
  };
  error?: {
    message?: string;
    code?: number | string;
  };
}

export async function streamOpenRouterAnswer(params: {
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
  const apiKey = getOpenRouterApiKey();
  const startedAt = Date.now();

  const systemInstruction = buildAnswerSystemInstruction({
    usedWeb: params.usedWeb,
    hasWebImages: Boolean(params.tavilyImages && params.tavilyImages.length > 0),
    imageRouting: params.imageRouting,
    thinkingLevel: params.thinkingLevel,
    model: MUSE_EMBER_MODEL,
    voiceCall: params.voiceCall,
  });

  const tavilyContext = params.usedWeb
    ? buildTavilyContextBlock(params.tavilyResults, params.tavilyImages ?? [])
    : '';

  const userMessageText = tavilyContext
    ? `User query: ${params.prompt}\n\nTavily search query used: ${params.tavilyQuery || params.prompt}\n\nTavily live web search results:\n${tavilyContext}`
    : params.prompt || 'Please examine the attached image.';

  let currentContent: OpenRouterMessageContent;
  if (params.image && params.imageRouting === 'send_to_llm') {
    currentContent = [
      { type: 'text', text: userMessageText },
      {
        type: 'image_url',
        image_url: {
          url: `data:${params.image.mimeType};base64,${params.image.data}`,
        },
      },
    ];
  } else {
    currentContent = userMessageText;
  }

  const messages: Array<{
    role: 'system' | 'user' | 'assistant';
    content: OpenRouterMessageContent;
  }> = [
    { role: 'system', content: systemInstruction },
    ...params.history.slice(-10).map((item) => ({
      role: item.role,
      content: item.text,
    })),
    { role: 'user', content: currentContent },
  ];

  const response = await fetch(OPENROUTER_CHAT_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-Title': 'Decision Router',
      'HTTP-Referer': process.env.APP_URL || 'http://localhost:3000',
    },
    body: JSON.stringify({
      model: MUSE_EMBER_MODEL,
      messages,
      stream: true,
      reasoning: {
        effort: mapReasoningEffort(params.thinkingLevel),
        exclude: true,
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    let parsedMsg = '';
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string } };
      parsedMsg = parsed.error?.message || '';
    } catch {
      // ignore non-JSON body
    }
    throw new Error(
      parsedMsg
        ? `OpenRouter API error (${response.status}): ${parsedMsg}`
        : `OpenRouter API error (${response.status}): ${errText || response.statusText}`,
    );
  }

  if (!response.body) {
    throw new Error('OpenRouter returned an empty response stream.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let thoughtTokens: number | undefined;

  const processLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === '[DONE]') return;

    let chunk: OpenRouterStreamChunk;
    try {
      chunk = JSON.parse(payload) as OpenRouterStreamChunk;
    } catch {
      return;
    }

    if (chunk.error?.message) {
      throw new Error(`OpenRouter error: ${chunk.error.message}`);
    }

    const deltaText = chunk.choices?.[0]?.delta?.content;
    if (typeof deltaText === 'string' && deltaText.length > 0) {
      params.onDelta(deltaText);
    }

    if (chunk.usage) {
      if (typeof chunk.usage.prompt_tokens === 'number') {
        inputTokens = chunk.usage.prompt_tokens;
      }
      if (typeof chunk.usage.completion_tokens === 'number') {
        outputTokens = chunk.usage.completion_tokens;
      }
      if (typeof chunk.usage.completion_tokens_details?.reasoning_tokens === 'number') {
        thoughtTokens = chunk.usage.completion_tokens_details.reasoning_tokens;
      }
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newlineIdx = buffer.indexOf('\n');
    while (newlineIdx !== -1) {
      const line = buffer.slice(0, newlineIdx);
      buffer = buffer.slice(newlineIdx + 1);
      processLine(line);
      newlineIdx = buffer.indexOf('\n');
    }
  }

  if (buffer.trim()) {
    processLine(buffer);
  }

  return {
    latencyMs: Date.now() - startedAt,
    inputTokens,
    outputTokens,
    thoughtTokens,
  };
}
