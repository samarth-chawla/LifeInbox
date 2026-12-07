import { installEmbeddingModel } from "../server/embeddings/provider.ts";

try {
  await installEmbeddingModel();
  console.info("LifeInbox local embedding model is ready");
} catch {
  console.error("Could not set up the local embedding model. Check network access and retry.");
  process.exitCode = 1;
}
