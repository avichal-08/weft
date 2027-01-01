import type { ChatSource } from '@weft/db';
import type { ToolSpec } from '@weft/llm';

const ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';
const MAX_RESULTS = 6;
const MAX_SNIPPET_CHARS = 6000;

export const webSearchTool: ToolSpec = {
  name: 'web_search',
  description: 'Search the public web using the current user message. Takes no arguments.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
};

type SearchResult = ChatSource & { snippet: string };
export type WebSearch = (task: string, signal: AbortSignal) => Promise<SearchResult[]>;

export function braveSearch(apiKey: string, request = fetch): WebSearch {
  return async (task, signal) => {
    const words = task.replaceAll(apiKey, '').trim().split(/\s+/, 50).join(' ');
    const query = [...words].slice(0, 400).join('').trim();
    if (!query) return [];

    const url = new URL(ENDPOINT);
    url.search = new URLSearchParams({
      q: query,
      count: String(MAX_RESULTS),
      result_filter: 'web',
      text_decorations: 'false',
    }).toString();
    const response = await request(url, {
      headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    });
    if (!response.ok) throw new Error('Search backend request failed');
    const data = (await response.json()) as { web?: { results?: unknown } } | null;
    const hits = data?.web?.results;
    if (!Array.isArray(hits)) return [];

    const results: SearchResult[] = [];
    const seen = new Set<string>();
    let remaining = MAX_SNIPPET_CHARS;
    const entries: unknown[] = hits;
    for (const hit of entries.slice(0, MAX_RESULTS)) {
      if (!hit || typeof hit !== 'object') continue;
      const { url: resultUrl, title: resultTitle, description } = hit as Record<string, unknown>;
      const url = sourceUrl(resultUrl);
      const title = cleanMetadata(resultTitle, 200);
      const snippet = cleanMetadata(description, Math.min(1500, remaining));
      if (!url || seen.has(url) || !title || !snippet) continue;

      seen.add(url);
      remaining -= snippet.length;
      results.push({ id: 'S' + (results.length + 1), url, title, snippet });
    }
    return results;
  };
}

function cleanMetadata(value: unknown, limit: number) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim()
    .slice(0, limit)
    .replace(/\p{Cs}/gu, '\uFFFD')
    .trim();
}

function sourceUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\/\S+$/i.test(value)) return;
  const url = URL.parse(value);
  if (!url || url.username || url.password || !/^https?:$/.test(url.protocol)) return;
  if (/(?:^|\.)(?:github\.com|githubusercontent\.com|github\.io)\.?$/i.test(url.hostname)) return;
  url.hash = '';
  return url.href;
}

export function citeSnippets(reply: string, sources: ChatSource[]) {
  const urls = new Map(sources.map(({ id, url }) => [id, url]));
  // Preserve Markdown formatting while reserving linked citations for server-issued IDs.
  return reply
    .replace(
      /\\*(?:\[\[([A-Z]\d+)\]\]|\[([A-Z]\d+)\](?:\([^()\n]*\))?|[[\]])|[<>]/gi,
      (token, marker?: string, linked?: string) => {
        const id = marker ?? linked;
        if (id) {
          const url = urls.get(id);
          return url ? '[' + id + '](<' + url + '>)' : '';
        }
        if (token === '<') return '&lt;';
        if (token === '>') return '&gt;';
        return '\\' + token.at(-1);
      },
    )
    .trim();
}
