export type Embedder = {
  model: string;
  dimensions: number;
  embed: (text: string, signal?: AbortSignal) => Promise<unknown>;
};

export function loadEmbedder(env: NodeJS.ProcessEnv = process.env): Embedder | undefined {
  const model = env.EMBEDDING_MODEL?.trim();
  if (!model) return undefined;

  const base = new URL(env.EMBEDDING_BASE_URL || 'https://api.openai.com/v1');
  if (
    !['http:', 'https:'].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error(
      'EMBEDDING_BASE_URL must be an HTTP(S) API base URL without credentials, query or fragment',
    );
  }
  const dimensions = Number(env.EMBEDDING_DIMENSIONS || 1536);
  if (!Number.isInteger(dimensions) || dimensions < 1 || dimensions > 16_000) {
    throw new Error('EMBEDDING_DIMENSIONS must be an integer from 1 to 16000');
  }
  const endpoint = base.href.replace(/\/+$/, '') + '/embeddings';
  const key = env.EMBEDDING_API_KEY;
  return {
    // The same model name on another backend can represent a different vector space.
    model: JSON.stringify([endpoint, model]),
    dimensions,
    async embed(text, signal) {
      const timeout = AbortSignal.timeout(4000);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { authorization: 'Bearer ' + key } : {}),
        },
        body: JSON.stringify({ model, input: text }),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      if (!res.ok) throw new Error('Embedding request failed');
      const body = (await res.json()) as { data?: { embedding?: unknown }[] };
      return body.data?.[0]?.embedding;
    },
  };
}

export async function tryEmbed(backend: Embedder, text: string, signal?: AbortSignal) {
  try {
    const vector = await backend.embed(text, signal);
    if (
      !Array.isArray(vector) ||
      vector.length !== backend.dimensions ||
      !vector.every((n) => typeof n === 'number' && Number.isFinite(Math.fround(n))) ||
      !vector.some((n: unknown) => typeof n === 'number' && Math.fround(n) !== 0)
    )
      return undefined;
    return { model: backend.model, vector: vector as number[] };
  } catch {
    return undefined;
  }
}
