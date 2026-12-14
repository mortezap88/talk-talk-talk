import type {
  ChatHistoryItem,
  DecisionTrace,
  ImageAttachmentPayload,
  PipelineStage,
  SelectableModelId,
  TavilyTrace,
} from '../shared/types.ts';

export interface StreamChatCallbacks {
  onStage: (stage: PipelineStage) => void;
  onDecision: (trace: DecisionTrace) => void;
  onSearch: (tavily: TavilyTrace) => void;
  onDelta: (text: string) => void;
  onDone: (trace: DecisionTrace) => void;
  onError: (message: string, trace?: DecisionTrace) => void;
}

export async function streamChatRequest(
  payload: {
    prompt: string;
    history: ChatHistoryItem[];
    image?: ImageAttachmentPayload;
    model?: SelectableModelId;
    inputMode?: 'text' | 'voice';
    voiceCall?: boolean;
  },
  callbacks: StreamChatCallbacks,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const errJson = (await response.json()) as { error?: string };
      if (errJson.error) message = errJson.error;
    } catch {
      // Ignore JSON parse failure
    }
    callbacks.onError(message);
    return;
  }

  if (!response.body) {
    callbacks.onError('Empty response stream from server.');
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchBlock = (block: string) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];

    for (const line of lines) {
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) return;
    const rawData = dataLines.join('\n');

    try {
      const parsed = JSON.parse(rawData) as Record<string, unknown>;
      switch (eventName) {
        case 'stage':
          callbacks.onStage(parsed.stage as PipelineStage);
          break;
        case 'decision':
          callbacks.onDecision(parsed.trace as DecisionTrace);
          break;
        case 'search':
          callbacks.onSearch(parsed.tavily as TavilyTrace);
          break;
        case 'delta':
          if (typeof parsed.text === 'string') {
            callbacks.onDelta(parsed.text);
          }
          break;
        case 'done':
          callbacks.onDone(parsed.trace as DecisionTrace);
          break;
        case 'error':
          callbacks.onError(
            typeof parsed.message === 'string'
              ? parsed.message
              : 'Upstream API error',
            parsed.trace as DecisionTrace | undefined,
          );
          break;
      }
    } catch {
      // Ignore malformed SSE JSON chunk
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let sepIdx = buffer.indexOf('\n\n');
    while (sepIdx !== -1) {
      const block = buffer.slice(0, sepIdx).trim();
      buffer = buffer.slice(sepIdx + 2);
      if (block) dispatchBlock(block);
      sepIdx = buffer.indexOf('\n\n');
    }
  }

  if (buffer.trim()) {
    dispatchBlock(buffer.trim());
  }
}
