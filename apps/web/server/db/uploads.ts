import "server-only";
import type { SavedFile, UploadFormat } from "../../lib/uploads.ts";
import type { DatabaseQuery } from "./transaction.ts";

type Reservation = Omit<SavedFile, "createdAt"> & {
  objectKey: string;
  state: "reserved" | "writing" | "stored" | "complete" | "cleanup" | "deleting";
  expired: boolean;
};

export const reservationColumns = `id, title, filename, kind, mime, size_bytes AS "sizeBytes",
  object_key AS "objectKey", state, expires_at <= clock_timestamp() AS expired`;

export async function readReservation(db: DatabaseQuery, ownerId: string, id: string) {
  const { rows: [row] } = await db.query<Reservation>(
    `SELECT ${reservationColumns} FROM lifeinbox.upload_reservations WHERE owner_id = $1 AND id = $2`,
    [ownerId, id],
  );
  return row ?? null;
}

export async function insertReservation(
  db: DatabaseQuery,
  ownerId: string,
  id: string,
  file: UploadFormat & { title: string; filename: string; sizeBytes: number },
) {
  await db.query(
    `INSERT INTO lifeinbox.upload_reservations
      (owner_id, id, object_key, filename, title, kind, mime, size_bytes, expires_at, cleanup_after)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, statement_timestamp() + interval '15 minutes',
       statement_timestamp() + interval '15 minutes')`,
    [ownerId, id, `originals/${ownerId}/${id}`, file.filename, file.title, file.kind, file.mime, file.sizeBytes],
  );
}

const fileColumns = `i.id, i.title, r.filename, i.kind, r.mime, r.size_bytes AS "sizeBytes", i.created_at AS "createdAt"`;
const filesJoin = `FROM lifeinbox.files f
  JOIN lifeinbox.items i ON i.owner_id = f.owner_id AND i.id = f.item_id
  JOIN lifeinbox.upload_reservations r ON r.owner_id = f.owner_id AND r.id = f.item_id
  WHERE f.owner_id = $1 AND r.state = 'complete'`;

type FileRow = Omit<SavedFile, "createdAt"> & { createdAt: Date };

function serializeFile(row: FileRow): SavedFile {
  return { ...row, createdAt: row.createdAt.toISOString() };
}

export async function readSavedFile(db: DatabaseQuery, ownerId: string, id: string) {
  const { rows: [row] } = await db.query<FileRow>(`SELECT ${fileColumns} ${filesJoin} AND f.item_id = $2`, [ownerId, id]);
  return row ? serializeFile(row) : null;
}

export async function listSavedFiles(db: DatabaseQuery, ownerId: string, limit: number, offset: number) {
  const { rows } = await db.query<FileRow>(
    `SELECT ${fileColumns} ${filesJoin} ORDER BY i.created_at DESC, i.id DESC LIMIT $2 OFFSET $3`,
    [ownerId, limit, offset],
  );
  return rows.map(serializeFile);
}
