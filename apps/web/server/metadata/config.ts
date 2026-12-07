import "server-only";
import type { MetadataProvider } from "../../lib/ai-metadata.ts";

export const metadataModels = {
  groq: "openai/gpt-oss-20b",
  openai: "gpt-6.1-terra",
} as const;

export type MetadataTarget = { provider: MetadataProvider; model: string };
export type MetadataConfig = MetadataTarget & { apiKey: string };

export function readMetadataConfig(): MetadataConfig | null {
  const provider = process.env.LLM_PROVIDER?.trim();
  const apiKey = process.env.LLM_API_KEY?.trim();
  if ((provider !== "groq" && provider !== "openai") || !apiKey) return null;
  return { provider, model: metadataModels[provider], apiKey };
}
