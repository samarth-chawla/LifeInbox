import "server-only";
import { resolve } from "node:path";
import type { FeatureExtractionPipeline } from "@huggingface/transformers";
import { embeddingModel } from "./model.ts";

// Model files are provisioned separately from the web build.
const cacheDir = resolve(/* turbopackIgnore: true */ process.env.EMBEDDING_MODEL_CACHE || ".embedding-models");
const modelDirectory = resolve(/* turbopackIgnore: true */ cacheDir, embeddingModel.name, embeddingModel.revision);
let extractor: Promise<FeatureExtractionPipeline> | undefined;
let busy = false;

async function loadModel(download: boolean) {
  const { AutoModel, AutoTokenizer, env, FeatureExtractionPipeline } = await import("@huggingface/transformers");
  env.allowRemoteModels = download;
  env.allowLocalModels = true;
  const options = {
    revision: embeddingModel.revision, dtype: embeddingModel.dtype, device: "cpu",
    cache_dir: cacheDir, local_files_only: !download,
    session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
  } as const;
  const location = download ? embeddingModel.name : modelDirectory;
  const tokenizer = await AutoTokenizer.from_pretrained(location, options);
  const model = await AutoModel.from_pretrained(location, options);
  return new FeatureExtractionPipeline({ task: "feature-extraction", tokenizer, model });
}

export function prepareLocalEmbeddings() {
  extractor ??= loadModel(false).catch((error: unknown) => {
    extractor = undefined;
    throw error;
  });
  return extractor;
}

export async function installEmbeddingModel() {
  await (await loadModel(true)).dispose();
}

export async function embedLocally(texts: string[], query = false): Promise<number[][]> {
  if (busy) throw new Error("The local embedding model is busy");
  busy = true;
  try {
    const run = await prepareLocalEmbeddings();
    const embeddings: number[][] = [];
    for (let offset = 0; offset < texts.length; offset += 4) {
      const batch = texts.slice(offset, offset + 4);
      const input = query ? batch.map((text) => `Represent this sentence for searching relevant passages: ${text}`) : batch;
      const output = await run(input, { pooling: "cls", normalize: true });
      try {
        if (output.dims[0] !== batch.length || output.dims[1] !== embeddingModel.dimensions) {
          throw new Error("The local model returned an incompatible embedding");
        }
        embeddings.push(...output.tolist() as number[][]);
      } finally {
        output.dispose();
      }
    }
    return embeddings;
  } finally {
    busy = false;
  }
}
