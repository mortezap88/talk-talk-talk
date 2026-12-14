import { appendTranscriptChunk } from './audioPcm.ts';

export const VOICE_CORRECTION_BUFFER_MS = 4000;

export interface VoiceTranscriptBuffer {
  baseText: string;
  committedSpeech: string;
  interimSpeech: string;
  hasVoiceInput: boolean;
}

export function createEmptyVoiceBuffer(): VoiceTranscriptBuffer {
  return {
    baseText: '',
    committedSpeech: '',
    interimSpeech: '',
    hasVoiceInput: false,
  };
}

export function combineBaseAndSpeech(baseText: string, speech: string): string {
  const cleanSpeech = speech.trim();
  if (!cleanSpeech) return baseText;
  if (!baseText) return cleanSpeech;
  if (/\s$/.test(baseText)) {
    return `${baseText}${cleanSpeech}`;
  }
  return appendTranscriptChunk(baseText, cleanSpeech);
}

export function getVoiceBufferText(buf: VoiceTranscriptBuffer): string {
  const speech = appendTranscriptChunk(buf.committedSpeech, buf.interimSpeech);
  return combineBaseAndSpeech(buf.baseText, speech);
}

export function applyVoiceInterim(
  buf: VoiceTranscriptBuffer,
  interimText: string,
): VoiceTranscriptBuffer {
  return {
    ...buf,
    interimSpeech: interimText,
    hasVoiceInput: buf.hasVoiceInput || interimText.trim().length > 0,
  };
}

export function applyVoiceTranscript(
  buf: VoiceTranscriptBuffer,
  finalText: string,
): VoiceTranscriptBuffer {
  const nextCommitted = appendTranscriptChunk(buf.committedSpeech, finalText);
  return {
    ...buf,
    committedSpeech: nextCommitted,
    interimSpeech: '',
    hasVoiceInput:
      buf.hasVoiceInput ||
      finalText.trim().length > 0 ||
      nextCommitted.trim().length > 0,
  };
}

export function applyManualPromptEdit(
  buf: VoiceTranscriptBuffer,
  nextPrompt: string,
): VoiceTranscriptBuffer {
  const hasText = nextPrompt.trim().length > 0;
  return {
    baseText: nextPrompt,
    committedSpeech: '',
    interimSpeech: '',
    hasVoiceInput: hasText ? buf.hasVoiceInput : false,
  };
}

export function shouldStartCorrectionTimer(
  buf: VoiceTranscriptBuffer,
  isPaused: boolean,
): boolean {
  return (
    buf.hasVoiceInput &&
    !isPaused &&
    getVoiceBufferText(buf).trim().length > 0
  );
}

export function getRemainingBufferSeconds(
  deadlineMs: number | null,
  nowMs: number,
): number | null {
  if (deadlineMs === null) return null;
  const remaining = deadlineMs - nowMs;
  if (remaining <= 0) return 0;
  return Math.max(1, Math.ceil(remaining / 1000));
}
