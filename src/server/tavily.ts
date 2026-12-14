import type { TavilyImage, TavilyResult } from '../shared/types.ts';

export interface TavilySearchResponse {
  results: TavilyResult[];
  images: TavilyImage[];
  latencyMs: number;
  searchDepth: 'basic' | 'advanced';
}

export function isTavilyConfigured(): boolean {
  const key = process.env.TAVILY_API_KEY?.trim();
  return Boolean(key && key !== 'MY_TAVILY_API_KEY');
}

export async function searchTavily(
  query: string,
  searchDepth: 'basic' | 'advanced' = 'advanced',
  maxResults = 8,
  includeImages = false,
  chunksPerSource = 3,
): Promise<TavilySearchResponse> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_TAVILY_API_KEY') {
    throw new Error(
      'TAVILY_API_KEY is not configured. Add TAVILY_API_KEY in Settings > Secrets to run live web searches.',
    );
  }

  const startedAt = Date.now();
  const payload: Record<string, unknown> = {
    api_key: apiKey,
    query,
    search_depth: searchDepth,
    max_results: maxResults,
    include_answer: false,
    include_raw_content: false,
    include_images: includeImages,
    include_image_descriptions: includeImages,
  };

  if (searchDepth === 'advanced') {
    payload.chunks_per_source = Math.min(3, Math.max(1, chunksPerSource));
  }

  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  const latencyMs = Date.now() - startedAt;

  if (!response.ok) {
    let detail = '';
    try {
      const body = (await response.json()) as {
        detail?: string;
        error?: string;
        message?: string;
      };
      detail = body.detail || body.error || body.message || '';
    } catch {
      detail = await response.text().catch(() => '');
    }
    throw new Error(
      `Tavily search failed (${response.status})${detail ? `: ${detail}` : ''}`,
    );
  }

  const data = (await response.json()) as {
    results?: Array<{
      title?: string;
      url?: string;
      content?: string;
      score?: number;
    }>;
    images?: Array<string | { url?: string; description?: string }>;
  };

  const results: TavilyResult[] = (data.results ?? [])
    .filter((item) => item.url && item.title)
    .map((item) => ({
      title: item.title ?? 'Untitled source',
      url: item.url ?? '',
      content: item.content ?? '',
      score: typeof item.score === 'number' ? item.score : undefined,
    }));

  const images: TavilyImage[] = (data.images ?? [])
    .map((img) => {
      if (typeof img === 'string') {
        return { url: img };
      }
      if (img && typeof img.url === 'string') {
        return { url: img.url, description: img.description };
      }
      return null;
    })
    .filter((img): img is TavilyImage => Boolean(img && img.url))
    .slice(0, 6);

  return {
    results,
    images,
    latencyMs,
    searchDepth,
  };
}
