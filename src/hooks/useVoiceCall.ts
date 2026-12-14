import { useCallback, useEffect, useRef, useState } from 'react';
import { stripMarkdownForSpeech } from '../shared/textFormat.ts';
import {
  downsampleFloat32ToInt16,
  int16ToBase64,
} from '../utils/audioPcm.ts';
import {
  VOICE_CORRECTION_BUFFER_MS,
  applyManualPromptEdit,
  applyVoiceInterim,
  applyVoiceTranscript,
  createEmptyVoiceBuffer,
  getRemainingBufferSeconds,
  getVoiceBufferText,
  shouldStartCorrectionTimer,
} from '../utils/voiceBuffer.ts';

export type VoiceCallStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'speaking'
  | 'error';

export interface TtsResultMetadata {
  ttsModel?: string;
  ttsLatencyMs?: number;
  ttsError?: string;
}

interface SpeechQueueItem {
  text?: string;
  onSettled?: (meta: TtsResultMetadata) => void;
}

interface UseVoiceCallOptions {
  isStreaming: boolean;
  onTranscriptChange: (text: string) => void;
  onSpokenTurn: (text: string) => void;
}

const SILENT_PCM_16K_B64 = int16ToBase64(new Int16Array(1024));

export function useVoiceCall({
  isStreaming,
  onTranscriptChange,
  onSpokenTurn,
}: UseVoiceCallOptions) {
  const [callActive, setCallActive] = useState(false);
  const [callStatus, setCallStatus] = useState<VoiceCallStatus>('idle');
  const [isMuted, setIsMuted] = useState(false);
  const [hasVoiceBuffer, setHasVoiceBuffer] = useState(false);
  const [bufferSecondsLeft, setBufferSecondsLeft] = useState<number | null>(
    null,
  );
  const [bufferPaused, setBufferPaused] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  const callActiveRef = useRef(false);
  const isMutedRef = useRef(false);
  const isSpeakingRef = useRef(false);
  const isStreamingRef = useRef(isStreaming);
  const onTranscriptChangeRef = useRef(onTranscriptChange);
  const onSpokenTurnRef = useRef(onSpokenTurn);

  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputAudioCtxRef = useRef<AudioContext | null>(null);
  const outputAudioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const lastKeepaliveAtRef = useRef(0);

  const bufferRef = useRef(createEmptyVoiceBuffer());
  const bufferPausedRef = useRef(false);
  const flushTimerRef = useRef<number | null>(null);
  const countdownIntervalRef = useRef<number | null>(null);
  const deadlineMsRef = useRef<number | null>(null);

  const ttsQueueRef = useRef<SpeechQueueItem[]>([]);
  const isProcessingQueueRef = useRef(false);
  const activeFetchAbortRef = useRef<AbortController | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextPlayTimeRef = useRef(0);
  const speechGenerationRef = useRef(0);
  const turnStartAtRef = useRef<number | null>(null);
  const turnErrorRef = useRef<string | undefined>(undefined);

  useEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  useEffect(() => {
    onTranscriptChangeRef.current = onTranscriptChange;
  }, [onTranscriptChange]);

  useEffect(() => {
    onSpokenTurnRef.current = onSpokenTurn;
  }, [onSpokenTurn]);

  const clearFlushTimer = useCallback(() => {
    if (flushTimerRef.current !== null) {
      window.clearTimeout(flushTimerRef.current);
      flushTimerRef.current = null;
    }
    if (countdownIntervalRef.current !== null) {
      window.clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    deadlineMsRef.current = null;
    setBufferSecondsLeft(null);
  }, []);

  const ensureOutputAudioCtx = useCallback(async (): Promise<AudioContext> => {
    if (!outputAudioCtxRef.current || outputAudioCtxRef.current.state === 'closed') {
      try {
        outputAudioCtxRef.current = new AudioContext({ sampleRate: 24000 });
      } catch {
        outputAudioCtxRef.current = new AudioContext();
      }
    }
    if (outputAudioCtxRef.current.state === 'suspended') {
      await outputAudioCtxRef.current.resume();
    }
    return outputAudioCtxRef.current;
  }, []);

  const stopSpeaking = useCallback(() => {
    speechGenerationRef.current += 1;
    ttsQueueRef.current = [];
    turnStartAtRef.current = null;
    turnErrorRef.current = undefined;
    activeFetchAbortRef.current?.abort();
    activeFetchAbortRef.current = null;

    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
    isProcessingQueueRef.current = false;
    isSpeakingRef.current = false;

    if (callActiveRef.current) {
      setCallStatus('listening');
    }
  }, []);

  const cleanupAudioAndSocket = useCallback(() => {
    clearFlushTimer();
    bufferRef.current = createEmptyVoiceBuffer();
    bufferPausedRef.current = false;
    setHasVoiceBuffer(false);
    setBufferPaused(false);

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // ignore
      }
      processorRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      sourceNodeRef.current = null;
    }
    if (gainNodeRef.current) {
      try {
        gainNodeRef.current.disconnect();
      } catch {
        // ignore
      }
      gainNodeRef.current = null;
    }
    if (inputAudioCtxRef.current) {
      void inputAudioCtxRef.current.close().catch(() => {});
      inputAudioCtxRef.current = null;
    }
    if (outputAudioCtxRef.current) {
      void outputAudioCtxRef.current.close().catch(() => {});
      outputAudioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    if (wsRef.current) {
      try {
        if (
          wsRef.current.readyState === WebSocket.OPEN ||
          wsRef.current.readyState === WebSocket.CONNECTING
        ) {
          wsRef.current.close(1000, 'Call ended');
        }
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
  }, [clearFlushTimer]);

  const endCall = useCallback(() => {
    callActiveRef.current = false;
    isMutedRef.current = false;
    setIsMuted(false);
    setCallActive(false);
    setCallStatus('idle');
    stopSpeaking();
    cleanupAudioAndSocket();
  }, [cleanupAudioAndSocket, stopSpeaking]);

  const flushSpokenTurn = useCallback(() => {
    clearFlushTimer();
    const combined = getVoiceBufferText(bufferRef.current).trim();
    if (!combined || !callActiveRef.current || bufferPausedRef.current) return;

    if (isStreamingRef.current || isSpeakingRef.current) {
      flushTimerRef.current = window.setTimeout(() => {
        flushSpokenTurn();
      }, 250);
      return;
    }

    bufferRef.current = createEmptyVoiceBuffer();
    bufferPausedRef.current = false;
    setHasVoiceBuffer(false);
    setBufferPaused(false);
    onTranscriptChangeRef.current('');
    onSpokenTurnRef.current(combined);
  }, [clearFlushTimer]);

  const scheduleFlush = useCallback(
    (delayMs = VOICE_CORRECTION_BUFFER_MS) => {
      clearFlushTimer();
      if (!shouldStartCorrectionTimer(bufferRef.current, bufferPausedRef.current)) {
        return;
      }
      const deadline = Date.now() + delayMs;
      deadlineMsRef.current = deadline;
      setBufferSecondsLeft(getRemainingBufferSeconds(deadline, Date.now()));

      countdownIntervalRef.current = window.setInterval(() => {
        const secs = getRemainingBufferSeconds(deadlineMsRef.current, Date.now());
        setBufferSecondsLeft(secs && secs > 0 ? secs : null);
      }, 250);

      flushTimerRef.current = window.setTimeout(() => {
        flushSpokenTurn();
      }, delayMs);
    },
    [clearFlushTimer, flushSpokenTurn],
  );

  const notifyManualPromptChange = useCallback(
    (nextPrompt: string) => {
      const nextBuffer = applyManualPromptEdit(bufferRef.current, nextPrompt);
      bufferRef.current = nextBuffer;
      const active =
        nextBuffer.hasVoiceInput && getVoiceBufferText(nextBuffer).trim().length > 0;
      setHasVoiceBuffer(active);

      if (!nextPrompt.trim()) {
        bufferPausedRef.current = false;
        setBufferPaused(false);
        clearFlushTimer();
        return;
      }

      if (shouldStartCorrectionTimer(nextBuffer, bufferPausedRef.current)) {
        scheduleFlush(VOICE_CORRECTION_BUFFER_MS);
      } else {
        clearFlushTimer();
      }
    },
    [clearFlushTimer, scheduleFlush],
  );

  const toggleBufferPause = useCallback(() => {
    const nextPaused = !bufferPausedRef.current;
    bufferPausedRef.current = nextPaused;
    setBufferPaused(nextPaused);
    if (nextPaused) {
      clearFlushTimer();
    } else if (shouldStartCorrectionTimer(bufferRef.current, false)) {
      scheduleFlush(VOICE_CORRECTION_BUFFER_MS);
    }
  }, [clearFlushTimer, scheduleFlush]);

  const clearVoiceBuffer = useCallback(
    (clearPromptText = false) => {
      clearFlushTimer();
      bufferRef.current = createEmptyVoiceBuffer();
      bufferPausedRef.current = false;
      setHasVoiceBuffer(false);
      setBufferPaused(false);
      if (clearPromptText) {
        onTranscriptChangeRef.current('');
      }
    },
    [clearFlushTimer],
  );

  const schedulePcmChunk = useCallback(
    (ctx: AudioContext, pcmBytes: Uint8Array, generation: number) => {
      if (
        generation !== speechGenerationRef.current ||
        !callActiveRef.current ||
        pcmBytes.byteLength < 2
      ) {
        return;
      }

      const sampleCount = Math.floor(pcmBytes.byteLength / 2);
      const floatSamples = new Float32Array(sampleCount);
      const view = new DataView(
        pcmBytes.buffer,
        pcmBytes.byteOffset,
        sampleCount * 2,
      );
      for (let i = 0; i < sampleCount; i++) {
        floatSamples[i] = view.getInt16(i * 2, true) / 32768;
      }

      const buffer = ctx.createBuffer(1, sampleCount, 24000);
      buffer.copyToChannel(floatSamples, 0);

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);

      const startAt = Math.max(ctx.currentTime + 0.015, nextPlayTimeRef.current);
      nextPlayTimeRef.current = startAt + buffer.duration;

      activeSourcesRef.current.add(src);
      src.onended = () => {
        activeSourcesRef.current.delete(src);
        if (
          activeSourcesRef.current.size === 0 &&
          !isProcessingQueueRef.current &&
          ttsQueueRef.current.length === 0
        ) {
          isSpeakingRef.current = false;
          nextPlayTimeRef.current = 0;
          if (callActiveRef.current) {
            setCallStatus('listening');
          }
        }
      };

      src.start(startAt);
    },
    [],
  );

  const processSpeechQueue = useCallback(async () => {
    if (isProcessingQueueRef.current) return;
    isProcessingQueueRef.current = true;
    const generation = speechGenerationRef.current;

    try {
      while (
        ttsQueueRef.current.length > 0 &&
        callActiveRef.current &&
        generation === speechGenerationRef.current
      ) {
        const item = ttsQueueRef.current.shift();
        if (!item) continue;

        if (item.onSettled) {
          const latencyMs =
            turnStartAtRef.current !== null
              ? Date.now() - turnStartAtRef.current
              : undefined;
          item.onSettled(
            turnErrorRef.current
              ? { ttsError: turnErrorRef.current }
              : { ttsModel: 'gemini-3.8-flash-lite-tts', ttsLatencyMs: latencyMs },
          );
          turnStartAtRef.current = null;
          turnErrorRef.current = undefined;
          continue;
        }

        const speechText = item.text ? stripMarkdownForSpeech(item.text) : '';
        if (!speechText) continue;

        if (turnStartAtRef.current === null) {
          turnStartAtRef.current = Date.now();
        }

        isSpeakingRef.current = true;
        setCallStatus('speaking');

        const abortController = new AbortController();
        activeFetchAbortRef.current = abortController;

        try {
          const ctx = await ensureOutputAudioCtx();
          const resp = await fetch('/api/tts/stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: speechText }),
            signal: abortController.signal,
          });

          if (!resp.ok || !resp.body) {
            let errMsg = `TTS failed (${resp.status})`;
            try {
              const errJson = (await resp.json()) as { error?: string };
              if (errJson.error) errMsg = errJson.error;
            } catch {
              // ignore
            }
            throw new Error(errMsg);
          }

          const reader = resp.body.getReader();
          let carryByte: Uint8Array | null = null;

          while (true) {
            if (
              generation !== speechGenerationRef.current ||
              !callActiveRef.current
            ) {
              await reader.cancel();
              break;
            }
            const { value, done } = await reader.read();
            if (done) break;
            if (!value || value.byteLength === 0) continue;

            let combined = value;
            if (carryByte) {
              const merged = new Uint8Array(
                carryByte.byteLength + value.byteLength,
              );
              merged.set(carryByte, 0);
              merged.set(value, carryByte.byteLength);
              combined = merged;
              carryByte = null;
            }

            if (combined.byteLength % 2 === 1) {
              carryByte = combined.slice(combined.byteLength - 1);
              combined = combined.subarray(0, combined.byteLength - 1);
            }

            if (combined.byteLength >= 2) {
              schedulePcmChunk(ctx, combined, generation);
            }
          }
        } catch (err) {
          if ((err as Error).name !== 'AbortError') {
            const msg =
              err instanceof Error ? err.message : 'TTS playback failed.';
            turnErrorRef.current = msg;
            setCallError(msg);
          }
        } finally {
          if (activeFetchAbortRef.current === abortController) {
            activeFetchAbortRef.current = null;
          }
        }
      }
    } finally {
      isProcessingQueueRef.current = false;
      if (
        generation === speechGenerationRef.current &&
        activeSourcesRef.current.size === 0 &&
        ttsQueueRef.current.length === 0
      ) {
        isSpeakingRef.current = false;
        nextPlayTimeRef.current = 0;
        if (callActiveRef.current) {
          setCallStatus('listening');
        }
      }
    }
  }, [ensureOutputAudioCtx, schedulePcmChunk]);

  const enqueueSpeech = useCallback(
    (text: string) => {
      if (!callActiveRef.current) return;
      const clean = stripMarkdownForSpeech(text);
      if (!clean) return;
      ttsQueueRef.current.push({ text: clean });
      void processSpeechQueue();
    },
    [processSpeechQueue],
  );

  const finishSpeechTurn = useCallback(
    (onSettled?: (meta: TtsResultMetadata) => void) => {
      if (!callActiveRef.current) return;
      if (onSettled) {
        ttsQueueRef.current.push({ onSettled });
        void processSpeechQueue();
      }
    },
    [processSpeechQueue],
  );

  const startCall = useCallback(async () => {
    if (callActiveRef.current) return;

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setCallError('Microphone access is not supported in this browser.');
      setCallStatus('error');
      return;
    }

    setCallError(null);
    setCallStatus('connecting');
    callActiveRef.current = true;
    setCallActive(true);

    try {
      // Unlock 24kHz output AudioContext directly inside user click gesture
      void ensureOutputAudioCtx().catch(() => {});

      const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${wsProto}//${window.location.host}/ws/stt`);
      wsRef.current = ws;

      // Attach listeners immediately before any awaits so no initial frames are missed
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type?: string;
            text?: string;
            message?: string;
          };
          if (msg.type === 'ready') {
            if (callActiveRef.current && !isSpeakingRef.current) {
              setCallStatus('listening');
            }
          } else if (msg.type === 'speech_start') {
            clearFlushTimer();
          } else if (msg.type === 'interim' && typeof msg.text === 'string') {
            bufferRef.current = applyVoiceInterim(bufferRef.current, msg.text);
            const combined = getVoiceBufferText(bufferRef.current);
            setHasVoiceBuffer(
              bufferRef.current.hasVoiceInput && combined.trim().length > 0,
            );
            onTranscriptChangeRef.current(combined);
            scheduleFlush(VOICE_CORRECTION_BUFFER_MS);
          } else if (
            msg.type === 'transcript' &&
            typeof msg.text === 'string'
          ) {
            bufferRef.current = applyVoiceTranscript(bufferRef.current, msg.text);
            const combined = getVoiceBufferText(bufferRef.current);
            setHasVoiceBuffer(
              bufferRef.current.hasVoiceInput && combined.trim().length > 0,
            );
            onTranscriptChangeRef.current(combined);
            scheduleFlush(VOICE_CORRECTION_BUFFER_MS);
          } else if (msg.type === 'speech_end') {
            if (
              shouldStartCorrectionTimer(bufferRef.current, bufferPausedRef.current)
            ) {
              scheduleFlush(VOICE_CORRECTION_BUFFER_MS);
            }
          } else if (msg.type === 'error' && msg.message) {
            setCallError(msg.message);
          }
        } catch {
          // ignore malformed ws message
        }
      };

      ws.onerror = () => {
        if (callActiveRef.current) {
          setCallError('Live transcription WebSocket connection failed.');
        }
      };

      ws.onclose = () => {
        if (callActiveRef.current) {
          callActiveRef.current = false;
          setCallActive(false);
          setCallStatus('idle');
          stopSpeaking();
          cleanupAudioAndSocket();
        }
      };

      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (!callActiveRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      mediaStreamRef.current = stream;

      let inputCtx: AudioContext;
      try {
        inputCtx = new AudioContext({ sampleRate: 16000 });
      } catch {
        inputCtx = new AudioContext();
      }
      inputAudioCtxRef.current = inputCtx;
      if (inputCtx.state === 'suspended') {
        await inputCtx.resume();
      }

      const source = inputCtx.createMediaStreamSource(stream);
      sourceNodeRef.current = source;

      const processor = inputCtx.createScriptProcessor(2048, 1, 1);
      processorRef.current = processor;

      const silentGain = inputCtx.createGain();
      silentGain.gain.value = 0;
      gainNodeRef.current = silentGain;

      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(inputCtx.destination);

      processor.onaudioprocess = (event) => {
        if (!callActiveRef.current || ws.readyState !== WebSocket.OPEN) {
          return;
        }

        // Send sparse silent keepalive while muted or assistant is speaking
        if (isMutedRef.current || isSpeakingRef.current) {
          const now = Date.now();
          if (now - lastKeepaliveAtRef.current >= 900) {
            lastKeepaliveAtRef.current = now;
            ws.send(JSON.stringify({ type: 'audio', data: SILENT_PCM_16K_B64 }));
          }
          return;
        }

        const channelData = event.inputBuffer.getChannelData(0);
        const pcm16 = downsampleFloat32ToInt16(
          channelData,
          inputCtx.sampleRate,
          16000,
        );
        if (pcm16.length === 0) return;
        const base64 = int16ToBase64(pcm16);
        ws.send(JSON.stringify({ type: 'audio', data: base64 }));
      };
    } catch (err) {
      const rawMsg =
        err instanceof Error
          ? err.message
          : 'Could not start microphone for voice call.';
      const msg =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Microphone permission denied. Allow microphone access for this site and reload if needed.'
          : rawMsg;
      callActiveRef.current = false;
      setCallActive(false);
      setCallStatus('error');
      setCallError(msg);
      cleanupAudioAndSocket();
    }
  }, [
    cleanupAudioAndSocket,
    clearFlushTimer,
    ensureOutputAudioCtx,
    scheduleFlush,
    stopSpeaking,
  ]);

  const toggleMute = useCallback(() => {
    setIsMuted((prev) => {
      const next = !prev;
      isMutedRef.current = next;
      return next;
    });
  }, []);

  useEffect(() => {
    return () => {
      endCall();
    };
  }, [endCall]);

  return {
    callActive,
    callStatus,
    isMuted,
    hasVoiceBuffer,
    bufferSecondsLeft,
    bufferPaused,
    callError,
    startCall,
    endCall,
    toggleMute,
    notifyManualPromptChange,
    toggleBufferPause,
    clearVoiceBuffer,
    enqueueSpeech,
    finishSpeechTurn,
    stopSpeaking,
  };
}
