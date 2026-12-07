import "server-only";
import type { SearchParams } from "../../lib/search.ts";
import { readSemanticEnabled, readSemanticStatus, setSemanticEnabled } from "../db/embeddings.ts";
import { getPool } from "../db/pool.ts";
import { findSemanticItems } from "../db/semantic-search.ts";
import { withTransaction } from "../db/transaction.ts";
import { embedLocally } from "../embeddings/provider.ts";

export function getSemanticStatus(ownerId: string) {
  return readSemanticStatus(getPool(), ownerId);
}

export function updateSemanticSetting(ownerId: string, enabled: boolean) {
  return setSemanticEnabled(getPool(), ownerId, enabled);
}

type SemanticResponse = { results: Awaited<ReturnType<typeof findSemanticItems>> } |
  { code: "INVALID_SEARCH" | "SEMANTIC_DISABLED" | "SEMANTIC_UNAVAILABLE"; status: 400 | 403 | 503 };

export async function searchSemantically(ownerId: string, params: SearchParams): Promise<SemanticResponse> {
  if (!params.q) return { code: "INVALID_SEARCH", status: 400 } as const;
  const db = getPool();
  if (!await readSemanticEnabled(db, ownerId)) return { code: "SEMANTIC_DISABLED", status: 403 } as const;

  let vector: number[];
  try {
    [vector] = await embedLocally([params.q], true);
  } catch {
    return { code: "SEMANTIC_UNAVAILABLE", status: 503 } as const;
  }

  return withTransaction(db, async (client) => {
    await client.query("SET LOCAL statement_timeout = '2500ms'");
    if (!await readSemanticEnabled(client, ownerId)) return { code: "SEMANTIC_DISABLED", status: 403 } as const;
    return { results: await findSemanticItems(client, ownerId, vector, params) } as const;
  });
}
