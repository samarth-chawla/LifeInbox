import "server-only";

export const embeddingModel = {
  name: "Xenova/bge-small-en-v1.5",
  revision: "ea104dacec62c0de699686887e3f920caeb4f3e3",
  dimensions: 384,
  dtype: "q8",
} as const;

export const embeddingModelKey = `local:${embeddingModel.name}:${embeddingModel.revision}:${embeddingModel.dtype}:cls-v1`;
export const embeddingChunkLimit = 48;

export function splitEmbeddingSource(text: string) {
  const words = text.slice(0, 48_000).toWellFormed().trim().split(/\s+/u);
  const chunks: string[] = [];
  let chunk = "";
  for (const word of words) {
    for (let offset = 0; offset < word.length; offset += 1000) {
      const segment = word.slice(offset, offset + 1000).toWellFormed();
      if (chunk && chunk.length + segment.length + 1 > 1000) {
        chunks.push(chunk);
        if (chunks.length === embeddingChunkLimit) return chunks;
        chunk = "";
      }
      chunk = chunk ? `${chunk} ${segment}` : segment;
    }
  }
  if (chunk) chunks.push(chunk);
  return chunks;
}

export function serializeEmbedding(values: ArrayLike<number>) {
  const vector = Array.from(values);
  if (vector.length !== embeddingModel.dimensions ||
      vector.some((value) => !Number.isFinite(Math.fround(value))) ||
      !vector.some((value) => Math.fround(value) !== 0)) {
    throw new Error("Invalid embedding vector");
  }
  return `[${vector.join(",")}]`;
}
