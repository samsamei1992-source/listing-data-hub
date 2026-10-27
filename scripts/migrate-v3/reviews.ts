import type { PoolClient } from "pg";

export type Review = {
  kind: string;
  subjectTable?: string | null;
  subjectId?: string | null;
  payload: unknown;
  detail?: string | null;
  status?: "open" | "resolved" | "ignored";
  resolution?: string | null;
};

export async function insertReviews(client: PoolClient, rows: Review[]): Promise<void> {
  const size = 400;
  for (let index = 0; index < rows.length; index += size) {
    const part = rows.slice(index, index + size);
    await client.query(
      `INSERT INTO v3.review_item (kind, subject_table, subject_id, payload, detail, status, resolution, resolved_at)
       SELECT kind, subject_table, subject_id, payload::jsonb, detail, status::v3.review_status, resolution,
              CASE WHEN status = 'open' THEN NULL ELSE now() END
       FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[], $5::text[], $6::text[], $7::text[])
         AS row(kind, subject_table, subject_id, payload, detail, status, resolution)`,
      [
        part.map((row) => row.kind),
        part.map((row) => row.subjectTable ?? null),
        part.map((row) => row.subjectId ?? null),
        part.map((row) => JSON.stringify(row.payload)),
        part.map((row) => row.detail ?? null),
        part.map((row) => row.status ?? "open"),
        part.map((row) => row.resolution ?? null),
      ],
    );
  }
}
