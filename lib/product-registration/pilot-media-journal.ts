import type { PoolClient } from "pg";

type ApprovedImage = { id: string; digest: string; mime: string; bytes: number };
type StageTarget = { resourceUrl: string };

export async function stagePilotImage<T extends StageTarget>(
  client: PoolClient,
  actor: string,
  image: ApprovedImage,
  stage: () => Promise<T>,
  complete?: string,
): Promise<{ id: string; target?: T }> {
  const { id, mime, digest, bytes } = image;
  const identity = [id, actor, mime, digest, bytes];
  const matchingImage = "id=$1 and actor_id=$2 and mime=$3 and digest=$4 and byte_count=$5";

  if (complete !== undefined) {
    const { rowCount } = await client.query(
      `update private.full_registration_staged_uploads set ready=true
       where ${matchingImage} and resource=$6 and resource<>''`,
      [...identity, complete],
    );
    if (rowCount !== 1) throw new Error("Upload target changed");
    return { id };
  }

  // Empty resource means a permanent claim with no confirmed Shopify response.
  // This INSERT must autocommit before the external call. A failure never releases the claim.
  const reservation = await client.query(
    `insert into private.full_registration_staged_uploads(id,actor_id,mime,digest,byte_count,resource)
     values($1,$2,$3,$4,$5,'') on conflict(id) do nothing`,
    identity,
  );
  if (reservation.rowCount !== 1) {
    const { rows } = await client.query(
      `select 1 from private.full_registration_staged_uploads
       where ${matchingImage} and ready and resource<>''`,
      identity,
    );
    if (rows.length === 1) return { id };
    throw new Error("Upload already reserved or outcome unresolved");
  }

  const target = await stage();
  if (!target.resourceUrl) throw new Error("Upload target missing resource");
  const { rowCount } = await client.query(
    `update private.full_registration_staged_uploads set resource=$6
     where ${matchingImage} and not ready and resource=''`,
    [...identity, target.resourceUrl],
  );
  if (rowCount !== 1) throw new Error("Upload reservation changed");
  return { id, target };
}
