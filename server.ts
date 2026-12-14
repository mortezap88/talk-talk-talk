import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import {
  MUSE_EMBER_MODEL,
  STT_MODEL,
  TTS_MODEL,
  getExecutionProfile,
  getModelOption,
  mergeTavilyResults,
  resolveSelectedModel,
} from './src/server/decisionLogic.ts';
import {
  resolveSearchQueries,
  runDecision1Routing,
  streamGeminiAnswer,
} from './src/server/gemini.ts';
import {
  isOpenRouterConfigured,
  streamOpenRouterAnswer,
} from './src/server/openrouter.ts';
import { isTavilyConfigured, searchTavily } from './src/server/tavily.ts';
import {
  attachSttWebSocketServer,
  streamSpeechWithGemini,
  synthesizeSpeechWithGemini,
} from './src/server/voice.ts';
import { stripMarkdownForSpeech } from './src/shared/textFormat.ts';
import type {
  ChatHistoryItem,
  DecisionTrace,
  ImageAttachmentPayload,
  PipelineStage,
  TavilyImage,
  TavilyResult,
} from './src/shared/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = 3000;

interface ChatRequestBody {
  prompt?: string;
  history?: ChatHistoryItem[];
  image?: ImageAttachmentPayload;
  model?: string;
  inputMode?: 'text' | 'voice';
  voiceCall?: boolean;
}

function sendSseEvent(
  res: express.Response,
  event: string,
  data: unknown,
): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function formatApiError(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message;
    if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      return 'Gemini API key error (400/403). Check GEMINI_API_KEY in Settings > Secrets.';
    }
    if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
      return 'Gemini API quota exceeded (429). Check your quota or billing in Settings > Secrets.';
    }
    return msg;
  }
  return 'Unexpected server error.';
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '20mb' }));

  app.get('/api/health', (_req, res) => {
    const geminiKey = process.env.GEMINI_API_KEY?.trim();
    const geminiConfigured = Boolean(geminiKey && geminiKey !== 'MY_GEMINI_API_KEY');
    res.json({
      ok: true,
      geminiConfigured,
      tavilyConfigured: isTavilyConfigured(),
      openrouterConfigured: isOpenRouterConfigured(),
    });
  });

  app.post('/api/tts/stream', async (req, res) => {
    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    try {
      const rawText =
        typeof (req.body as { text?: unknown } | undefined)?.text === 'string'
          ? (req.body as { text: string }).text
          : '';
      const voiceName =
        typeof (req.body as { voiceName?: unknown } | undefined)?.voiceName ===
        'string'
          ? (req.body as { voiceName: string }).voiceName
          : 'Kore';
      const cleanSpeech = stripMarkdownForSpeech(rawText);
      if (!cleanSpeech) {
        res.status(400).json({ error: 'No speakable text provided.' });
        return;
      }

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('X-Audio-Sample-Rate', '24000');
      res.setHeader('X-TTS-Model', TTS_MODEL);
      res.flushHeaders?.();

      for await (const pcmChunk of streamSpeechWithGemini(
        cleanSpeech,
        voiceName,
      )) {
        if (clientClosed || res.writableEnded) break;
        res.write(pcmChunk);
      }
      if (!res.writableEnded) {
        res.end();
      }
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({ error: formatApiError(err) });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  app.post('/api/tts', async (req, res) => {
    try {
      const rawText =
        typeof (req.body as { text?: unknown } | undefined)?.text === 'string'
          ? (req.body as { text: string }).text
          : '';
      const voiceName =
        typeof (req.body as { voiceName?: unknown } | undefined)?.voiceName ===
        'string'
          ? (req.body as { voiceName: string }).voiceName
          : 'Kore';
      const cleanSpeech = stripMarkdownForSpeech(rawText);
      if (!cleanSpeech) {
        res.status(400).json({ error: 'No speakable text provided.' });
        return;
      }
      const audio = await synthesizeSpeechWithGemini(cleanSpeech, voiceName);
      res.json(audio);
    } catch (err) {
      res.status(500).json({ error: formatApiError(err) });
    }
  });

  app.post('/api/chat', async (req, res) => {
    const body = (req.body ?? {}) as ChatRequestBody;
    const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
    const history = Array.isArray(body.history) ? body.history : [];
    const selectedModel = resolveSelectedModel(body.model);
    const modelOption = getModelOption(selectedModel);
    const inputMode: 'text' | 'voice' =
      body.inputMode === 'voice' ? 'voice' : 'text';
    const isVoiceCall = body.voiceCall === true || inputMode === 'voice';
    const image =
      body.image &&
      typeof body.image.data === 'string' &&
      typeof body.image.mimeType === 'string'
        ? body.image
        : undefined;

    if (!prompt && !image) {
      res.status(400).json({ error: 'Please enter a prompt or attach an image.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    const emitStage = (stage: PipelineStage) => {
      if (!closed) sendSseEvent(res, 'stage', { stage });
    };

    try {
      emitStage('evaluating_decisions');

      const { routing, latencyMs: decisionLatencyMs } = await runDecision1Routing({
        prompt,
        history,
        image,
      });

      const profile = getExecutionProfile(
        routing.thinkingBudget.choice,
        selectedModel,
      );

      const trace: DecisionTrace = {
        needsWeb: routing.needsWeb,
        needsImage: routing.needsImage,
        wantsWebImages: routing.wantsWebImages,
        thinkingBudget: routing.thinkingBudget,
        imageRouting: routing.imageRouting,
        decisionLatencyMs,
        tavily: {
          invoked: false,
          results: [],
          images: [],
        },
        llm: {
          model: selectedModel,
          provider: modelOption.provider,
          thinkingLevel: routing.thinkingBudget.choice,
          effectiveThinkingLevel: profile.effectiveThinkingLevel,
          intensityLabel: profile.intensityLabel,
        },
        voice:
          inputMode === 'voice'
            ? {
                inputMode: 'voice',
                sttModel: STT_MODEL,
              }
            : undefined,
      };

      if (!closed) sendSseEvent(res, 'decision', { trace });

      let tavilyResults: TavilyResult[] = [];
      let tavilyImages: TavilyImage[] = [];
      let resolvedQuerySummary: string | undefined;
      if (routing.needsWeb.decision) {
        emitStage('searching_web');
        const { queries, contextualized } = await resolveSearchQueries(
          prompt || 'visual query',
          history,
          routing.wantsWebImages.decision,
          profile.tavilyQueryCount,
        );
        resolvedQuerySummary = queries.join(' | ');
        const includeImages = routing.wantsWebImages.decision;

        try {
          const startedSearch = Date.now();
          const responses = await Promise.all(
            queries.map((q) =>
              searchTavily(
                q,
                profile.tavilyDepth,
                profile.tavilyMaxResults,
                includeImages,
                profile.tavilyChunksPerSource,
              ),
            ),
          );
          const totalSearchLatency = Date.now() - startedSearch;

          tavilyResults = mergeTavilyResults(
            responses.map((r) => r.results),
            profile.decisionTier === 'high' ? 16 : profile.tavilyMaxResults,
          );

          if (includeImages) {
            const seenImg = new Set<string>();
            for (const resp of responses) {
              for (const img of resp.images) {
                if (!seenImg.has(img.url)) {
                  seenImg.add(img.url);
                  tavilyImages.push(img);
                }
              }
            }
            tavilyImages = tavilyImages.slice(0, 6);
          }

          trace.tavily = {
            invoked: true,
            query: queries[0],
            queries,
            contextualizedFromHistory: contextualized,
            searchDepth: profile.tavilyDepth,
            latencyMs: totalSearchLatency,
            results: tavilyResults,
            images: tavilyImages,
          };
          if (!closed) sendSseEvent(res, 'search', { tavily: trace.tavily });
        } catch (tavilyErr) {
          const errMessage = formatApiError(tavilyErr);
          trace.tavily = {
            invoked: true,
            query: queries[0],
            queries,
            contextualizedFromHistory: contextualized,
            searchDepth: profile.tavilyDepth,
            results: [],
            images: [],
            error: errMessage,
          };
          if (!closed) {
            sendSseEvent(res, 'search', { tavily: trace.tavily });
            sendSseEvent(res, 'error', {
              message: errMessage,
              trace,
            });
          }
          res.end();
          return;
        }
      } else {
        if (!closed) sendSseEvent(res, 'search', { tavily: trace.tavily });
      }

      emitStage('generating_answer');

      const answerFn =
        selectedModel === MUSE_EMBER_MODEL
          ? streamOpenRouterAnswer
          : streamGeminiAnswer;

      const llmStats = await answerFn({
        prompt,
        history,
        image,
        imageRouting: routing.imageRouting,
        tavilyQuery: resolvedQuerySummary,
        tavilyResults,
        tavilyImages,
        usedWeb: routing.needsWeb.decision,
        thinkingLevel: routing.thinkingBudget.choice,
        voiceCall: isVoiceCall,
        onDelta: (textChunk) => {
          if (!closed) {
            sendSseEvent(res, 'delta', { text: textChunk });
          }
        },
      });

      trace.llm = {
        model: selectedModel,
        provider: modelOption.provider,
        thinkingLevel: routing.thinkingBudget.choice,
        effectiveThinkingLevel: profile.effectiveThinkingLevel,
        intensityLabel: profile.intensityLabel,
        latencyMs: llmStats.latencyMs,
        inputTokens: llmStats.inputTokens,
        outputTokens: llmStats.outputTokens,
        thoughtTokens: llmStats.thoughtTokens,
      };

      if (!closed) {
        sendSseEvent(res, 'done', { trace });
      }
      res.end();
    } catch (err) {
      const message = formatApiError(err);
      if (!closed) {
        sendSseEvent(res, 'error', { message });
      }
      res.end();
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distPath, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build not found.');
      }
    });
  }

  const httpServer = http.createServer(app);
  attachSttWebSocketServer(httpServer);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Decision Router server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
