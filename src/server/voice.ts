import http from 'http';
import { GoogleGenAI, Modality } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';
import WebSocket, { WebSocketServer } from 'ws';
import {
  STT_ALLOWED_LANGUAGES,
  STT_MODEL,
  TTS_MODEL,
} from './decisionLogic.ts';

function getApiKey(): string {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured. Select or add a Gemini API key in Settings > Secrets.',
    );
  }
  return key;
}

let cachedLiveAi: GoogleGenAI | null = null;
function getLiveAi(): GoogleGenAI {
  if (!cachedLiveAi) {
    cachedLiveAi = new GoogleGenAI({
      apiKey: getApiKey(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedLiveAi;
}

let cachedTtsAi: GoogleGenAI | null = null;
function getTtsAi(): GoogleGenAI {
  if (!cachedTtsAi) {
    cachedTtsAi = new GoogleGenAI({
      apiKey: getApiKey(),
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsAi;
}

function sendJson(ws: WebSocket, payload: unknown): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

export function attachSttWebSocketServer(
  httpServer: http.Server,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    try {
      const urlPath = (req.url ?? '').split('?')[0];
      if (urlPath !== '/ws/stt') {
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on('connection', async (clientWs) => {
    let closedByClient = false;
    let session: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null =
      null;
    const pendingAudioChunks: string[] = [];

    // Register immediately so early audio frames sent while live.connect() is handshaking are buffered instead of dropped
    clientWs.on('message', (raw) => {
      if (closedByClient) return;
      try {
        const parsed = JSON.parse(raw.toString()) as {
          type?: string;
          data?: string;
          audio?: string;
        };
        const pcmBase64 = parsed.data ?? parsed.audio;
        if (pcmBase64 && (parsed.type === 'audio' || !parsed.type)) {
          if (session) {
            session.sendRealtimeInput({
              audio: {
                data: pcmBase64,
                mimeType: 'audio/pcm;rate=16000',
              },
            });
          } else if (pendingAudioChunks.length < 25) {
            pendingAudioChunks.push(pcmBase64);
          }
        }
      } catch {
        // Ignore malformed audio frames
      }
    });

    clientWs.on('close', () => {
      closedByClient = true;
      pendingAudioChunks.length = 0;
      try {
        session?.close();
      } catch {
        // ignore close errors
      }
    });

    try {
      const liveAi = getLiveAi();
      session = await liveAi.live.connect({
        model: STT_MODEL,
        config: {
          responseModalities: [Modality.TEXT],
          inputAudioTranscription: {
            languageCodes: [...STT_ALLOWED_LANGUAGES],
          },
        },
        callbacks: {
          onopen: () => {
            sendJson(clientWs, { type: 'ready', model: STT_MODEL });
          },
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent as
              | {
                  interimInputTranscription?: { text?: string };
                  inputTranscription?: { text?: string };
                  turnComplete?: boolean;
                  generationComplete?: boolean;
                }
              | undefined;
            const voiceActivityType = (
              message as { voiceActivity?: { type?: string } }
            ).voiceActivity?.type;

            if (voiceActivityType === 'ACTIVITY_START') {
              sendJson(clientWs, { type: 'speech_start' });
            }

            if (content?.interimInputTranscription?.text) {
              sendJson(clientWs, {
                type: 'interim',
                text: content.interimInputTranscription.text,
              });
            }

            if (content?.inputTranscription?.text) {
              sendJson(clientWs, {
                type: 'transcript',
                text: content.inputTranscription.text,
              });
            }

            if (
              content?.generationComplete ||
              content?.turnComplete ||
              voiceActivityType === 'ACTIVITY_END'
            ) {
              sendJson(clientWs, { type: 'speech_end' });
            }
          },
          onerror: (err: unknown) => {
            const msg =
              err instanceof Error
                ? err.message
                : 'Gemini Live transcription connection error.';
            sendJson(clientWs, { type: 'error', message: msg });
          },
          onclose: () => {
            if (!closedByClient && clientWs.readyState === WebSocket.OPEN) {
              clientWs.close(1000, 'Live transcription session ended');
            }
          },
        },
      });

      if (closedByClient) {
        session.close();
        return;
      }

      while (pendingAudioChunks.length > 0 && !closedByClient) {
        const chunk = pendingAudioChunks.shift();
        if (chunk) {
          session.sendRealtimeInput({
            audio: {
              data: chunk,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        }
      }

      sendJson(clientWs, { type: 'ready', model: STT_MODEL });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to connect to Gemini Live transcription.';
      sendJson(clientWs, { type: 'error', message: msg });
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.close(1011, 'STT session initialization failed');
      }
    }
  });

  return wss;
}

export async function* streamSpeechWithGemini(
  text: string,
  voiceName = 'Kore',
): AsyncGenerator<Buffer> {
  const ttsAi = getTtsAi();

  const responseStream = await ttsAi.models.generateContentStream({
    model: TTS_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text,
            speechMetadata: {
              style: 'Clear, natural, conversational assistant',
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  for await (const chunk of responseStream) {
    const parts = chunk.candidates?.[0]?.content?.parts ?? [];
    for (const part of parts) {
      const data = part.inlineData?.data;
      if (data) {
        yield Buffer.from(data, 'base64');
      }
    }
  }
}

export async function synthesizeSpeechWithGemini(
  text: string,
  voiceName = 'Kore',
): Promise<{
  audioBase64: string;
  mimeType: string;
  model: string;
  latencyMs: number;
}> {
  const ttsAi = getTtsAi();
  const startedAt = Date.now();

  const response = await ttsAi.models.generateContent({
    model: TTS_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text,
            speechMetadata: {
              style: 'Clear, natural, conversational assistant',
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);
  const audioBase64 = audioPart?.inlineData?.data;

  if (!audioBase64) {
    throw new Error('TTS model returned no audio output.');
  }

  return {
    audioBase64,
    mimeType: audioPart?.inlineData?.mimeType || 'audio/wav',
    model: TTS_MODEL,
    latencyMs: Date.now() - startedAt,
  };
}
