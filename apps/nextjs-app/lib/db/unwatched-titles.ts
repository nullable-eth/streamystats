import "server-only";

import { db, items } from "@streamystats/database";
import { and, asc, eq, isNull, notInArray, type SQL, sql } from "drizzle-orm";
import { getStatisticsExclusions } from "./exclusions";
import { getStartedItemIds } from "./started-items";

export type UnwatchedTitle = {
  id: string;
  name: string;
  type: string;
  year: number | null;
  rating: number | null;
  genres: string[] | null;
  /** Series only: Jellyfin's "Ended" or "Continuing". */
  status: string | null;
  overview: string | null;
};

/**
 * Movies or series in the libraries the user may see that they have never
 * started: no play of the movie, or of any episode of the series. Best rated
 * first. The chat needs this as one query: without it, "what haven't I
 * watched?" was answered by listing the library one letter at a time.
 */
export async function getUnwatchedTitles({
  serverId,
  userId,
  type,
  status,
  genre,
  limit,
}: {
  serverId: number;
  userId: string;
  type: "Movie" | "Series";
  status?: "Ended" | "Continuing";
  genre?: string;
  limit: number;
}): Promise<UnwatchedTitle[]> {
  const [{ itemLibraryExclusion }, started] = await Promise.all([
    getStatisticsExclusions(serverId, userId),
    getStartedItemIds({ serverId, userId }),
  ]);

  const seriesStatus = sql<string | null>`${items.rawData}->>'Status'`;
  const conditions: SQL[] = [
    eq(items.serverId, serverId),
    isNull(items.deletedAt),
    eq(items.type, type),
  ];
  if (itemLibraryExclusion) conditions.push(itemLibraryExclusion);
  if (started.length > 0) conditions.push(notInArray(items.id, started));
  if (status) conditions.push(sql`${seriesStatus} = ${status}`);
  if (genre) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM unnest(${items.genres}) g WHERE lower(g) = lower(${genre}))`,
    );
  }

  const rows = await db
    .select({
      id: items.id,
      name: items.name,
      type: items.type,
      year: items.productionYear,
      rating: items.communityRating,
      genres: items.genres,
      status: seriesStatus,
      overview: items.overview,
    })
    .from(items)
    .where(and(...conditions))
    .orderBy(sql`${items.communityRating} DESC NULLS LAST`, asc(items.name))
    .limit(limit);

  return rows.map((row) => ({
    ...row,
    status: type === "Series" ? row.status : null,
    overview: row.overview ? row.overview.slice(0, 160) : null,
  }));
}
