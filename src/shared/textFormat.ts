const CITATION_BRACKET =
  '\\[(?:(?:images?|sources?|refs?|citations?)\\s+)?[1-9]\\d?(?:\\s*[-–,]\\s*[1-9]\\d?)*\\]';

const CITATION_SEQUENCE = `${CITATION_BRACKET}(?:[ \\t]*${CITATION_BRACKET})*`;
const PAREN_CITATION = `\\([ \\t]*${CITATION_BRACKET}(?:[ \\t]*[,;]?[ \\t]*${CITATION_BRACKET})*[ \\t]*\\)`;

const TOKEN_RE = new RegExp(
  [
    '(```[\\s\\S]*?```|~~~[\\s\\S]*?~~~|`[^`\\n]+`)',
    `(^|\\n)[ \\t]*(?:${PAREN_CITATION}|${CITATION_SEQUENCE})(?!\\s*\\()[ \\t]+`,
    `([ \\t]*)(${PAREN_CITATION}|${CITATION_SEQUENCE})(?!\\s*\\()`,
  ].join('|'),
  'gi',
);

export function stripInlineCitations(text: string): string {
  if (!text || !text.includes('[')) return text;

  return text.replace(
    TOKEN_RE,
    (
      match,
      codeSegment: string | undefined,
      lineStartPrefix: string | undefined,
      leadingSpace: string | undefined,
      _citationBody: string | undefined,
      offset: number,
      full: string,
    ) => {
      if (codeSegment !== undefined) {
        return codeSegment;
      }

      if (lineStartPrefix !== undefined) {
        return lineStartPrefix;
      }

      const lead = leadingSpace ?? '';
      const after = full.slice(offset + match.length);
      const nextChar = after[0] ?? '';
      const prevChar = offset > 0 ? full[offset - 1] : '';

      // Avoid mangling bracket indexing in un-fenced code expressions like arr[1] = 2 or foo[1].bar
      if (
        !lead &&
        /[a-zA-Z0-9_$]/.test(prevChar) &&
        /^[=.[(\]]/.test(nextChar) &&
        !/^\.[ \t\r\n.,;:!?)]*$/.test(after.slice(0, 2))
      ) {
        return match;
      }

      if (
        nextChar === '' ||
        nextChar === '\n' ||
        nextChar === '\r' ||
        /[.,;:!?)\]\s]/.test(nextChar)
      ) {
        return '';
      }

      return lead;
    },
  );
}

export function formatAssistantMarkdown(text: string): string {
  return stripInlineCitations(text).replace(/<br\s*\/?>/gi, '; ');
}

export function stripMarkdownForSpeech(markdown: string, maxChars = 550): string {
  let text = formatAssistantMarkdown(markdown);
  // Replace fenced code blocks with brief spoken placeholder
  text = text.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, ' Code snippet omitted. ');
  // Remove inline code backticks while keeping identifier
  text = text.replace(/`([^`\n]+)`/g, '$1');
  // Markdown images -> alt text or omit; links -> label
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  // Drop markdown table separator lines
  text = text.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*$/gm, '');
  // Convert table pipe delimiters to natural commas/pauses
  text = text.replace(/\|/g, ', ');
  // Strip headings, blockquotes, list markers, emphasis, and horizontal rules
  text = text.replace(/^[ \t]*(?:#{1,6}|>+)[ \t]*/gm, '');
  text = text.replace(/^[ \t]*[-*+][ \t]+/gm, '');
  text = text.replace(/^[ \t]*\d+\.[ \t]+/gm, '');
  text = text.replace(/^[ \t]*([-*_])\1{2,}[ \t]*$/gm, '');
  text = text.replace(/(\*\*|__|\*|_|~~)/g, '');
  // Strip raw URLs
  text = text.replace(/https?:\/\/\S+/gi, '');
  // Normalize whitespace & repeated punctuation
  text = text
    .replace(/\s*,\s*,+/g, ',')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\s+([.,;:!?])/g, '$1')
    .trim();

  if (text.length > maxChars) {
    const sliced = text.slice(0, maxChars);
    const lastPeriod = Math.max(
      sliced.lastIndexOf('. '),
      sliced.lastIndexOf('! '),
      sliced.lastIndexOf('? '),
    );
    text = (lastPeriod > maxChars * 0.5 ? sliced.slice(0, lastPeriod + 1) : sliced).trim();
  }

  return text;
}

export function extractReadySpeechSentences(buffer: string): {
  sentences: string[];
  remainder: string;
} {
  if (!buffer) return { sentences: [], remainder: '' };

  // Avoid splitting inside an unclosed fenced code block
  const fenceMatches = buffer.match(/```|~~~/g);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    return { sentences: [], remainder: buffer };
  }

  const sentences: string[] = [];
  let cursor = 0;

  // Match sentence endings (. ! ? followed by whitespace/newline) or paragraph breaks (\n\n)
  const boundaryRe = /(?:[.!?](?=\s|\n|$)|\n{2,})/g;
  let match: RegExpExecArray | null;

  while ((match = boundaryRe.exec(buffer)) !== null) {
    const endIdx = match.index + match[0].length;
    const rawSlice = buffer.slice(cursor, endIdx);

    // Do not split tiny fragments like "1." or "Dr."
    const candidateSpeech = stripMarkdownForSpeech(rawSlice);
    if (candidateSpeech.length < 18 && !match[0].includes('\n\n')) {
      continue;
    }

    if (candidateSpeech) {
      sentences.push(candidateSpeech);
    }
    cursor = endIdx;
  }

  return {
    sentences,
    remainder: buffer.slice(cursor),
  };
}
