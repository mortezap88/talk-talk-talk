import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ANSWERING_MODEL,
  CONVERSATIONAL_TTS_MAX_CHARS,
  MUSE_EMBER_MODEL,
  STT_ALLOWED_LANGUAGES,
  STT_MODEL,
  TTS_MODEL,
  buildAnswerSystemInstruction,
  buildTavilyContextBlock,
  buildTavilySearchQuery,
  evaluateDecisionAnswers,
  formatHistoryForQueryRewrite,
  getExecutionProfile,
  mergeTavilyResults,
  resolveImageRouting,
  resolveSelectedModel,
  shouldContextualizeSearchQuery,
} from './decisionLogic.ts';
import {
  extractReadySpeechSentences,
  formatAssistantMarkdown,
  stripInlineCitations,
  stripMarkdownForSpeech,
} from '../shared/textFormat.ts';
import {
  appendTranscriptChunk,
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

test('routes simple greeting to no web, no image, low thinking', () => {
  const result = evaluateDecisionAnswers(
    {
      needs_web: { type: 'noul', noul: 0.02, confidence: 0.98 },
      needs_image: { type: 'noul', noul: 0.01, confidence: 0.99 },
      wants_web_images: { type: 'noul', noul: 0.01, confidence: 0.99 },
      thinking_budget: {
        type: 'choice',
        choice: 'low',
        confidence: 0.95,
        probabilities: { low: 0.95, medium: 0.04, high: 0.01 },
      },
    },
    false,
  );

  assert.equal(result.needsWeb.decision, false);
  assert.equal(result.needsImage.decision, false);
  assert.equal(result.wantsWebImages.decision, false);
  assert.equal(result.thinkingBudget.choice, 'low');
  assert.equal(result.imageRouting, 'none');
});

test('routes live query with attached image to Tavily web + send_to_llm + high thinking', () => {
  const result = evaluateDecisionAnswers(
    {
      needs_web: { type: 'noul', noul: 0.91, confidence: 0.91 },
      needs_image: { type: 'noul', noul: 0.88, confidence: 0.88 },
      wants_web_images: { type: 'noul', noul: 0.05, confidence: 0.95 },
      thinking_budget: {
        type: 'choice',
        choice: 'high',
        confidence: 0.78,
        probabilities: { low: 0.04, medium: 0.18, high: 0.78 },
      },
    },
    true,
  );

  assert.equal(result.needsWeb.decision, true);
  assert.equal(result.needsImage.decision, true);
  assert.equal(result.thinkingBudget.choice, 'high');
  assert.equal(result.imageRouting, 'send_to_llm');
});

test('maps low->MINIMAL, medium->HIGH+advanced, high->HIGH(Intense)+dual-query', () => {
  const low = getExecutionProfile('low');
  assert.equal(low.effectiveThinkingLevel, 'MINIMAL');
  assert.equal(low.tavilyDepth, 'basic');
  assert.equal(low.tavilyQueryCount, 1);

  const med = getExecutionProfile('medium');
  assert.equal(med.effectiveThinkingLevel, 'HIGH');
  assert.equal(med.intensityLabel, 'High');
  assert.equal(med.tavilyDepth, 'advanced');
  assert.equal(med.tavilyQueryCount, 1);

  const high = getExecutionProfile('high');
  assert.equal(high.effectiveThinkingLevel, 'HIGH');
  assert.equal(high.intensityLabel, 'Intense');
  assert.equal(high.tavilyDepth, 'advanced');
  assert.equal(high.tavilyQueryCount, 2);

  const merged = mergeTavilyResults([
    [
      { title: 'A', url: 'https://a.com', content: '1' },
      { title: 'B', url: 'https://b.com', content: '2' },
    ],
    [
      { title: 'A dup', url: 'https://a.com ', content: 'dup' },
      { title: 'C', url: 'https://c.com', content: '3' },
    ],
  ]);
  assert.equal(merged.length, 3);
  assert.deepEqual(
    merged.map((m) => m.title),
    ['A', 'B', 'C'],
  );
});

test('detects skipped attached image and missing recommended image accurately', () => {
  assert.equal(resolveImageRouting(true, false), 'skipped_not_needed');
  assert.equal(resolveImageRouting(false, true), 'missing_recommended');
  assert.equal(resolveImageRouting(true, true), 'send_to_llm');
  assert.equal(resolveImageRouting(false, false), 'none');
});

test('contextualizes all multi-turn follow-up queries including longer vague prompts', () => {
  assert.equal(shouldContextualizeSearchQuery('search the web', true), true);
  assert.equal(
    shouldContextualizeSearchQuery(
      'what else do we have on the market? the latest ones?',
      true,
    ),
    true,
  );
  assert.equal(shouldContextualizeSearchQuery('search the web', false), false);

  const formatted = formatHistoryForQueryRewrite([
    { role: 'user', text: 'Tell me about Gemma 4 and Llama 3.2 1B' },
    { role: 'assistant', text: 'Gemma 4 E2B/1B tiers   are ultra-small local models.' },
  ]);
  assert.match(formatted, /User: Tell me about Gemma 4/);
  assert.match(formatted, /Assistant: Gemma 4 E2B\/1B tiers are ultra-small/);
});

test('throws when Decision 1 answers are missing or malformed', () => {
  assert.throws(() => evaluateDecisionAnswers(undefined, false), /no answers/i);
  assert.throws(
    () =>
      evaluateDecisionAnswers(
        {
          needs_web: { type: 'noul', noul: 0.2, confidence: 0.8 },
        },
        false,
      ),
    /needs_image/i,
  );
});

test('builds clean Tavily query and context block', () => {
  const query = buildTavilySearchQuery('   What is   the latest   release? \n ');
  assert.equal(query, 'What is the latest release?');

  const context = buildTavilyContextBlock(
    [
      {
        title: 'Release Notes',
        url: 'https://example.com/notes',
        content: 'Version 4.2   launched today.',
      },
    ],
    [{ url: 'https://example.com/cow.jpg', description: 'Cute cow' }],
  );
  assert.match(context, /Source 1: Release Notes/);
  assert.match(context, /URL: https:\/\/example\.com\/notes/);
  assert.match(context, /Version 4\.2 launched today\./);
  assert.match(context, /Image 1: Cute cow/);
});

test('system instruction forbids citation numbers and reflects web images, intense reasoning, and missing image guidance', () => {
  const withWeb = buildAnswerSystemInstruction({
    usedWeb: true,
    hasWebImages: true,
    imageRouting: 'none',
    thinkingLevel: 'high',
  });
  assert.match(withWeb, /Live Tavily web search results/);
  assert.match(withWeb, /never include bracketed citation numbers/i);
  assert.match(withWeb, /matching web images/i);
  assert.match(withWeb, /exhaustive reasoning/i);

  const missingImg = buildAnswerSystemInstruction({
    usedWeb: false,
    imageRouting: 'missing_recommended',
    thinkingLevel: 'medium',
  });
  assert.match(missingImg, /no user-uploaded image|no image was attached/i);
});

test('resolves manual model selection between Gemini 3.5 Flash Lite and Muse Ember 1.1', () => {
  assert.equal(resolveSelectedModel(undefined), ANSWERING_MODEL);
  assert.equal(resolveSelectedModel('unknown-model'), ANSWERING_MODEL);
  assert.equal(resolveSelectedModel('gemini-4-hydrogen'), ANSWERING_MODEL);
  assert.equal(resolveSelectedModel(MUSE_EMBER_MODEL), MUSE_EMBER_MODEL);

  const museLow = getExecutionProfile('low', MUSE_EMBER_MODEL);
  assert.equal(museLow.effectiveThinkingLevel, 'LOW');
  assert.equal(museLow.intensityLabel, 'Low');
});

test('strips inline bracketed citation numbers while preserving code and Markdown links', () => {
  assert.equal(
    stripInlineCitations('in a stable" [1] and sleeping on straw" [2].'),
    'in a stable" and sleeping on straw".',
  );
  assert.equal(
    stripInlineCitations('Details vary [1, 2][3] and see [Image 1] and ([Source 2]).'),
    'Details vary and see and.',
  );
  assert.equal(
    stripInlineCitations('Read [this guide](https://example.com) and `items[1]` here [4].'),
    'Read [this guide](https://example.com) and `items[1]` here.',
  );
  assert.equal(
    stripInlineCitations('```ts\nconst x = arr[1];\n```\nOutside [1].'),
    '```ts\nconst x = arr[1];\n```\nOutside.',
  );
  assert.equal(
    formatAssistantMarkdown('Line 1<br>Line 2 [1].'),
    'Line 1; Line 2.',
  );
});

test('configures Gemini Transcribe Live STT and Flash Lite TTS and cleans markdown for speech', () => {
  assert.equal(STT_MODEL, 'gemini-3.5-transcribe-live');
  assert.equal(TTS_MODEL, 'gemini-3.8-flash-lite-tts');

  const spoken = stripMarkdownForSpeech(
    '## Summary\nA **baby sheep** is called a *lamb* [1]. See [this link](https://example.com) and `lamb`.\n```ts\nconst x = 1;\n```',
  );
  assert.equal(
    spoken,
    'Summary A baby sheep is called a lamb. See this link and lamb. Code snippet omitted.',
  );

  const downsampled = downsampleFloat32ToInt16(
    new Float32Array([0, 0.5, -0.5, 1, -1, 0.25]),
    48000,
    16000,
  );
  assert.equal(downsampled.length, 2);
  assert.ok(int16ToBase64(downsampled).length > 0);

  assert.equal(appendTranscriptChunk('Hello', 'world'), 'Hello world');
  assert.equal(appendTranscriptChunk('Hello world', 'Hello world!'), 'Hello world!');
  assert.equal(appendTranscriptChunk('Hello', ', how are you?'), 'Hello, how are you?');

  const split1 = extractReadySpeechSentences(
    'A baby sheep is called a lamb. They keep this name until',
  );
  assert.deepEqual(split1.sentences, ['A baby sheep is called a lamb.']);
  assert.equal(split1.remainder, ' They keep this name until');

  const splitCode = extractReadySpeechSentences(
    'Here is code:\n```ts\nconst a = 1;\nconst b = 2.',
  );
  assert.deepEqual(splitCode.sentences, []);

  assert.deepEqual([...STT_ALLOWED_LANGUAGES], ['en-US', 'fa-IR']);
  assert.equal(CONVERSATIONAL_TTS_MAX_CHARS, 550);

  const voiceSys = buildAnswerSystemInstruction({
    usedWeb: false,
    imageRouting: 'none',
    thinkingLevel: 'high',
    voiceCall: true,
  });
  assert.match(voiceSys, /ONLY in English or Persian \(Farsi\)/i);
  assert.match(voiceSys, /1 to 3 short conversational sentences/i);

  const longSpeech = 'Sentence one is clear. '.repeat(40);
  const capped = stripMarkdownForSpeech(longSpeech);
  assert.ok(capped.length <= CONVERSATIONAL_TTS_MAX_CHARS);
});

test('manages 4-second voice correction buffer, manual edits, and Persian punctuation', () => {
  assert.equal(VOICE_CORRECTION_BUFFER_MS, 4000);
  assert.equal(appendTranscriptChunk('Hello.', 'How are you?'), 'Hello. How are you?');
  assert.equal(appendTranscriptChunk('سلام،', 'خوبی؟'), 'سلام، خوبی؟');
  assert.equal(appendTranscriptChunk('خوبی', '؟'), 'خوبی؟');

  let buf = createEmptyVoiceBuffer();
  assert.equal(shouldStartCorrectionTimer(buf, false), false);

  // Manual typing alone without voice input must not auto-start the 4s send timer
  buf = applyManualPromptEdit(buf, 'Typed draft ');
  assert.equal(getVoiceBufferText(buf), 'Typed draft ');
  assert.equal(shouldStartCorrectionTimer(buf, false), false);

  // Spoken chunks append after any manual prefix and start the 4s correction timer
  buf = applyVoiceInterim(buf, 'capital of');
  assert.equal(getVoiceBufferText(buf), 'Typed draft capital of');
  assert.equal(shouldStartCorrectionTimer(buf, false), true);

  buf = applyVoiceTranscript(buf, 'capital of Iraq');
  assert.equal(getVoiceBufferText(buf), 'Typed draft capital of Iraq');
  assert.equal(shouldStartCorrectionTimer(buf, true), false);

  // User edits the buffered text directly during the 4s window
  buf = applyManualPromptEdit(buf, 'Typed draft capital of Iran');
  assert.equal(getVoiceBufferText(buf), 'Typed draft capital of Iran');
  assert.equal(shouldStartCorrectionTimer(buf, false), true);

  // Follow-up spoken words append to the corrected text instead of overwriting it
  buf = applyVoiceTranscript(buf, 'please');
  assert.equal(getVoiceBufferText(buf), 'Typed draft capital of Iran please');

  // Clearing the box cancels any pending voice buffer auto-send
  buf = applyManualPromptEdit(buf, '   ');
  assert.equal(shouldStartCorrectionTimer(buf, false), false);

  assert.equal(getRemainingBufferSeconds(10_000, 6_000), 4);
  assert.equal(getRemainingBufferSeconds(10_000, 7_500), 3);
  assert.equal(getRemainingBufferSeconds(10_000, 10_000), 0);
  assert.equal(getRemainingBufferSeconds(null, 10_000), null);
});
