import type { PoolClient } from "pg";

export type Review = {
  kind: string;
  subjectTable?: string | null;
  subjectId?: string | null;
  payload: unknown;
  detail?: string | null;
};

export async function insertReviews(client: PoolClient, rows: Review[]): Promise<void> {
  const size = 400;
  for (let index = 0; index < rows.length; index += size) {
    const part = rows.slice(index, index + size);
    await client.query(
      `INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail)
       SELECT kind, subject_table, subject_id, payload::jsonb, detail
       FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[], $5::text[])
         AS row(kind, subject_table, subject_id, payload, detail)`,
      [
        part.map((row) => row.kind),
        part.map((row) => row.subjectTable ?? null),
        part.map((row) => row.subjectId ?? null),
        part.map((row) => JSON.stringify(row.payload)),
        part.map((row) => row.detail ?? null),
      ],
    );
  }
}
