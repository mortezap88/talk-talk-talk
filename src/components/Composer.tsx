import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, KeyboardEvent } from 'react';
import {
  ArrowUp,
  ImagePlus,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Square,
  VolumeX,
  X,
} from 'lucide-react';
import type { VoiceCallStatus } from '../hooks/useVoiceCall.ts';
import type {
  ImageAttachmentPayload,
  SelectableModelId,
} from '../shared/types.ts';

export interface AttachedImageState {
  payload: ImageAttachmentPayload;
  previewUrl: string;
}

interface ComposerProps {
  prompt: string;
  onPromptChange: (value: string) => void;
  attachedImage: AttachedImageState | null;
  onAttachImage: (image: AttachedImageState | null) => void;
  selectedModel: SelectableModelId;
  onModelChange: (model: SelectableModelId) => void;
  onSubmit: () => void;
  onStop: () => void;
  isStreaming: boolean;
  callActive: boolean;
  callStatus: VoiceCallStatus;
  isMuted: boolean;
  hasVoiceBuffer: boolean;
  bufferSecondsLeft: number | null;
  bufferPaused: boolean;
  callError: string | null;
  onToggleCall: () => void;
  onToggleMute: () => void;
  onStopSpeaking: () => void;
  onToggleBufferPause: () => void;
  onClearVoiceBuffer: () => void;
}

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function readFileAsAttachment(file: File): Promise<AttachedImageState> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Only image files are supported.'));
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      reject(new Error('Image size must be 10 MB or smaller.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Could not read image file.'));
        return;
      }
      const base64 = result.slice(commaIdx + 1);
      resolve({
        previewUrl: result,
        payload: {
          data: base64,
          mimeType: file.type,
          name: file.name,
        },
      });
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

export function Composer({
  prompt,
  onPromptChange,
  attachedImage,
  onAttachImage,
  selectedModel,
  onModelChange,
  onSubmit,
  onStop,
  isStreaming,
  callActive,
  callStatus,
  isMuted,
  hasVoiceBuffer,
  bufferSecondsLeft,
  bufferPaused,
  callError,
  onToggleCall,
  onToggleMute,
  onStopSpeaking,
  onToggleBufferPause,
  onClearVoiceBuffer,
}: ComposerProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [dragActive, setDragActive] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    const syncHeight = () => {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
    };
    syncHeight();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      syncHeight();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [prompt]);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setFileError(null);
    try {
      const parsed = await readFileAsAttachment(file);
      onAttachImage(parsed);
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Invalid image file.');
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    void handleFile(file);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLFormElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    void handleFile(file);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (!isStreaming && (prompt.trim() || attachedImage)) {
        onSubmit();
      }
    }
  };

  const canSend = !isStreaming && Boolean(prompt.trim() || attachedImage);

  return (
    <div className="shrink-0 bg-white dark:bg-zinc-950 px-4 sm:px-6 pb-3 pt-1.5">
      <div className="max-w-3xl mx-auto">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (canSend) onSubmit();
          }}
          onDragOver={(e) => {
            e.preventDefault();
            setDragActive(true);
          }}
          onDragLeave={() => setDragActive(false)}
          onDrop={handleDrop}
          className={`rounded-xl border transition-colors bg-zinc-50/70 dark:bg-zinc-900/70 px-2.5 py-1.5 ${
            dragActive
              ? 'border-zinc-900 dark:border-zinc-300'
              : 'border-zinc-200 dark:border-zinc-800 focus-within:border-zinc-400 dark:focus-within:border-zinc-600'
          }`}
        >
          {callActive && (
            <div className="pb-1.5 mb-1.5 border-b border-zinc-200/70 dark:border-zinc-800/80 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    callStatus === 'speaking'
                      ? 'bg-emerald-500 animate-pulse'
                      : isMuted
                        ? 'bg-zinc-400'
                        : callStatus === 'connecting'
                          ? 'bg-amber-500 animate-pulse'
                          : 'bg-emerald-500 animate-pulse'
                  }`}
                  aria-hidden="true"
                />
                <span className="font-medium text-zinc-800 dark:text-zinc-200 shrink-0">
                  {callStatus === 'connecting'
                    ? 'Connecting call…'
                    : callStatus === 'speaking'
                      ? 'Speaking'
                      : isMuted
                        ? 'Call muted'
                        : 'Call live'}
                </span>
                {hasVoiceBuffer && (
                  <span
                    className={`truncate tabular-nums ${
                      bufferPaused
                        ? 'font-medium text-amber-600 dark:text-amber-400'
                        : 'text-zinc-500 dark:text-zinc-400'
                    }`}
                  >
                    {bufferPaused
                      ? 'Paused to edit'
                      : bufferSecondsLeft !== null
                        ? `Sending in ${bufferSecondsLeft}s`
                        : '4s buffer'}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1 shrink-0">
                {hasVoiceBuffer && (
                  <>
                    <button
                      type="button"
                      onClick={onToggleBufferPause}
                      aria-label={
                        bufferPaused
                          ? 'Resume 4-second auto-send'
                          : 'Pause 4-second auto-send'
                      }
                      title={
                        bufferPaused
                          ? 'Resume auto-send countdown'
                          : 'Pause auto-send to edit text'
                      }
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                        bufferPaused
                          ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                          : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span>{bufferPaused ? 'Resume' : 'Pause'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={onClearVoiceBuffer}
                      aria-label="Clear buffered transcript"
                      title="Clear text"
                      className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3" aria-hidden="true" />
                    </button>
                  </>
                )}
                {callStatus === 'speaking' && (
                  <button
                    type="button"
                    onClick={onStopSpeaking}
                    aria-label="Stop voice playback"
                    title="Stop speaking"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200/70 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                  >
                    <VolumeX className="w-3 h-3" aria-hidden="true" />
                    <span>Silence</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onToggleMute}
                  aria-label={isMuted ? 'Unmute microphone' : 'Mute microphone'}
                  aria-pressed={isMuted}
                  title={isMuted ? 'Unmute mic' : 'Mute mic'}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                    isMuted
                      ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800'
                  }`}
                >
                  {isMuted ? (
                    <MicOff className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <Mic className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>{isMuted ? 'Muted' : 'Mute'}</span>
                </button>
              </div>
            </div>
          )}

          {attachedImage && (
            <div className="pb-1.5 flex items-center gap-2">
              <div className="relative inline-flex items-center gap-2 pr-1.5 py-0.5 pl-0.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950">
                <img
                  src={attachedImage.previewUrl}
                  alt={attachedImage.payload.name || 'Attached image preview'}
                  className="w-7 h-7 rounded object-cover"
                />
                <span className="text-xs text-zinc-700 dark:text-zinc-300 max-w-[180px] truncate">
                  {attachedImage.payload.name || 'Attached image'}
                </span>
                <button
                  type="button"
                  onClick={() => onAttachImage(null)}
                  aria-label="Remove attached image"
                  className="p-1 rounded text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100 hover:bg-zinc-100 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
                >
                  <X className="w-3 h-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          )}

          <div className="flex items-end gap-1.5 sm:gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="sr-only"
              aria-label="Attach image file"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach image"
              title="Attach image"
              className="p-2 rounded-lg text-zinc-500 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
            >
              <ImagePlus className="w-4 h-4" aria-hidden="true" />
            </button>

            <label htmlFor="prompt-input" className="sr-only">
              Ask a question or paste a prompt
            </label>
            <textarea
              ref={textareaRef}
              id="prompt-input"
              dir="auto"
              rows={1}
              value={prompt}
              onChange={(e) => onPromptChange(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                callActive
                  ? hasVoiceBuffer
                    ? 'Edit or finalize text before sending…'
                    : 'Call active — speak or type…'
                  : 'Ask anything...'
              }
              className="min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[14.5px] leading-snug text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none max-h-32 overflow-y-auto"
            />

            <select
              aria-label="Answer model"
              value={selectedModel}
              disabled={isStreaming}
              onChange={(e) =>
                onModelChange(e.target.value as SelectableModelId)
              }
              title="Select answering model"
              className="h-8 max-w-[104px] sm:max-w-none rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 px-1.5 sm:px-2 text-xs font-medium text-zinc-700 dark:text-zinc-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 disabled:opacity-50 cursor-pointer shrink-0"
            >
              <option value="gemini-3.5-flash-lite">Gemini 3.5</option>
              <option value="meta/muse-ember-1.1:free">Muse Ember 1.1</option>
            </select>

            <button
              type="button"
              onClick={onToggleCall}
              aria-label={callActive ? 'End voice call' : 'Start voice call'}
              aria-pressed={callActive}
              title={
                callActive
                  ? 'End call'
                  : 'Call (Gemini Transcribe Live + Flash Lite TTS)'
              }
              className={`inline-flex items-center justify-center gap-1.5 h-8 px-2 sm:px-2.5 rounded-lg text-xs font-medium transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 ${
                callActive
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800'
              }`}
            >
              {callActive ? (
                <>
                  <PhoneOff className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">End</span>
                </>
              ) : (
                <>
                  <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                  <span className="hidden sm:inline">Call</span>
                </>
              )}
            </button>

            {isStreaming ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop generation"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg bg-zinc-200 dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 hover:bg-zinc-300 dark:hover:bg-zinc-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSend}
                aria-label="Send prompt"
                className="inline-flex items-center justify-center p-2 rounded-lg bg-zinc-900 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-35 disabled:cursor-not-allowed transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400"
              >
                <ArrowUp className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>
        </form>

        {(fileError || callError) && (
          <p role="alert" className="mt-1.5 text-xs text-red-600 dark:text-red-400">
            {fileError || callError}
          </p>
        )}
      </div>
    </div>
  );
}
