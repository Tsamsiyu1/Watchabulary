import { eq, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";

import type { Db } from "../db/index.js";
import { DEFAULT_LEARNING_LANGUAGE } from "../languages.js";
import { libraries, media, mediaUnits, serverSettings, subtitles, userLibraries, users, userTitles } from "../db/schema.js";

/**
 * Was ein Nutzer sehen und tun darf. Ein Titel ist sichtbar, wenn seine Bibliothek erlaubt ist und die Altersfreigabe passt.
 * Einzeln erlaubte oder gesperrte Titel gehen vor. Admins dürfen immer alles sehen. Gezeigt wird davon nur, was in der
 * Lernsprache des Nutzers ist.
 */
export interface Access {
  /** IDs der erlaubten Bibliotheken, null = alle, auch künftige */
  libraries: number[] | null;
  maxAge: number | null;
  /** Mit maxAge: auch Titel ohne Altersfreigabe */
  allowUnrated: boolean;
  titles: { mediaId: number; allowed: boolean }[];
  /** Ganze Folgen und Filme schauen, nicht nur Szenen */
  watchVideos: boolean;
  /** Anki-Export mit Ton und Bild. Der ohne steht allen offen. */
  exportMedia: boolean;
}

export const MAX_AGE = 21;

export const accessSchema = z.object({
  libraries: z.array(z.int().positive()).max(1000).nullable(),
  maxAge: z.int().min(0).max(MAX_AGE).nullable(),
  allowUnrated: z.boolean(),
  titles: z.array(z.object({ mediaId: z.int().positive(), allowed: z.boolean() })).max(10_000),
  watchVideos: z.boolean(),
  exportMedia: z.boolean(),
});

/** Für neue Konten, solange kein Admin etwas eingestellt hat */
const INITIAL_ACCESS: Access = { libraries: null, maxAge: null, allowUnrated: false, titles: [], watchVideos: false, exportMedia: true };

/**
 * Lernsprache in Abfragen. NULL, wenn der Nutzer seine eigene Sprache schon gewählt hat, es aber noch nichts zu lernen
 * gibt: Dann sieht er auch nichts.
 */
const learningLanguageOf = (user: "vu" | "lu"): SQL => {
  const table = sql.raw(user);
  return sql`CASE WHEN ${table}.native_language IS NULL THEN coalesce(${table}.learning_language, ${DEFAULT_LEARNING_LANGUAGE}) ELSE ${table}.learning_language END`;
};

/** IDs aller Titel, die der Nutzer sehen darf, als Unterabfrage. Mit `inLanguage` nur die in seiner Lernsprache. */
const visibleMedia = (userId: number, inLanguage: boolean): SQL => sql`(
  SELECT vm.id FROM media vm
  JOIN users vu ON vu.id = ${userId}
  LEFT JOIN user_titles vt ON vt.user_id = vu.id AND vt.media_id = vm.id
  WHERE ${inLanguage ? sql`vm.language = ${learningLanguageOf("vu")} AND` : sql``} (vu.is_admin OR CASE
    WHEN vt.media_id IS NOT NULL THEN vt.allowed
    ELSE (vu.all_libraries OR EXISTS (SELECT 1 FROM user_libraries vl WHERE vl.user_id = vu.id AND vl.library_id = vm.library_id))
      AND (vu.max_age IS NULL OR CASE WHEN vm.age_rating IS NULL THEN vu.allow_unrated ELSE vm.age_rating <= vu.max_age END)
  END)
)`;

/** Bedingung: Der Nutzer darf den Titel mit dieser ID sehen, egal in welcher Sprache er ist. Nur für Zahlen und Abgleich. */
export const isAllowed = (userId: number, mediaId: SQLWrapper): SQL => sql`${mediaId} IN ${visibleMedia(userId, false)}`;

/**
 * Bedingung: Der Nutzer darf den Titel mit dieser ID sehen, und er ist in seiner Lernsprache. Gehört in jede Abfrage, die einem Nutzer etwas aus Medien
 * zeigt, auch Sätze und Zahlen.
 */
export const isVisible = (userId: number, mediaId: SQLWrapper = mediaUnits.mediaId): SQL => sql`${mediaId} IN ${visibleMedia(userId, true)}`;

/** Bedingung: Das Wort (Grundform) gehört zur Lernsprache des Nutzers. */
export const inLearningLanguage = (userId: number, lemmaId: SQLWrapper): SQL => sql`EXISTS (
  SELECT 1 FROM lemmas ll JOIN users lu ON lu.id = ${userId}
  WHERE ll.id = ${lemmaId} AND ll.language = ${learningLanguageOf("lu")}
)`;

/** Bedingung: Das Wort kommt in etwas vor, das der Nutzer sehen darf. */
export const occursVisibly = (userId: number, mode: "form" | "lemma", target: SQLWrapper): SQL => sql`EXISTS (
  SELECT 1 FROM word_forms vf
  JOIN occurrences vo ON vo.form_id = vf.id
  JOIN subtitles vs ON vs.id = vo.subtitle_id
  JOIN media_units vmu ON vmu.id = vs.media_unit_id
  WHERE ${mode === "form" ? sql`vf.id` : sql`vf.lemma_id`} = ${target} AND ${isVisible(userId, sql`vmu.media_id`)}
)`;

/** Bedingung: Das Wort (Grundform) steht in einer Vokabelliste des Nutzers. */
export const inOwnList = (userId: number, lemmaId: SQLWrapper): SQL => sql`EXISTS (
  SELECT 1 FROM vocabulary_list_words lw JOIN vocabulary_lists vl ON vl.id = lw.list_id
  WHERE lw.lemma_id = ${lemmaId} AND vl.user_id = ${userId}
)`;

/** Darf der Nutzer die Folge sehen, zu der diese Untertitelzeile gehört? */
export async function canSeeSubtitle(db: Db, userId: number, subtitleId: number): Promise<boolean> {
  const row = await db
    .select({ id: subtitles.id })
    .from(subtitles)
    .innerJoin(mediaUnits, eq(subtitles.mediaUnitId, mediaUnits.id))
    .where(sql`${subtitles.id} = ${subtitleId} AND ${isVisible(userId)}`)
    .get();
  return row !== undefined;
}

/** Hat der Nutzer dieses Recht? Admins haben alle. */
export async function hasPermission(db: Db, userId: number, permission: "watchVideos" | "exportMedia"): Promise<boolean> {
  const row = await db.select({ isAdmin: users.isAdmin, granted: users[permission] }).from(users).where(eq(users.id, userId)).get();
  return row !== undefined && (row.isAdmin || row.granted);
}

/** Zugriff aller Nutzer und wie viele Titel sie damit sehen */
export async function listAccess(db: Db): Promise<Map<number, Access & { visibleTitles: number }>> {
  const allowed = await db.select().from(userLibraries).orderBy(userLibraries.libraryId).all();
  const titles = await db.select().from(userTitles).orderBy(userTitles.mediaId).all();
  const rows = await db
    .select({
      id: users.id,
      allLibraries: users.allLibraries,
      maxAge: users.maxAge,
      allowUnrated: users.allowUnrated,
      watchVideos: users.watchVideos,
      exportMedia: users.exportMedia,
    })
    .from(users)
    .all();
  const result = new Map<number, Access & { visibleTitles: number }>();
  for (const { id, allLibraries, ...own } of rows) {
    const [{ count }] = await db.rows<{ count: number }>(sql`SELECT count(*) AS count FROM media m WHERE ${isAllowed(id, sql`m.id`)}`);
    result.set(id, {
      libraries: allLibraries ? null : allowed.filter((row) => row.userId === id).map((row) => row.libraryId),
      ...own,
      titles: titles.filter((row) => row.userId === id).map(({ mediaId, allowed }) => ({ mediaId, allowed })),
      visibleTitles: count,
    });
  }
  return result;
}

/** Ersetzt den Zugriff eines Nutzers. Bibliotheken und Titel, die es nicht mehr gibt, fallen weg. */
export async function setAccess(db: Db, userId: number, access: Access): Promise<boolean> {
  return await db.transaction(async (tx) => {
    const found = await tx
      .update(users)
      .set({
        allLibraries: access.libraries === null,
        maxAge: access.maxAge,
        allowUnrated: access.allowUnrated,
        watchVideos: access.watchVideos,
        exportMedia: access.exportMedia,
      })
      .where(eq(users.id, userId))
      .returning({ id: users.id })
      .get();
    if (!found) return false;
    await tx.delete(userLibraries).where(eq(userLibraries.userId, userId)).run();
    await tx.delete(userTitles).where(eq(userTitles.userId, userId)).run();
    const allowed = await existingLibraries(tx, access.libraries);
    if (allowed?.length) await tx.insert(userLibraries).values(allowed.map((libraryId) => ({ userId, libraryId }))).run();
    const titles = await existingTitles(tx, access.titles);
    for (let i = 0; i < titles.length; i += 500) {
      await tx.insert(userTitles).values(titles.slice(i, i + 500).map((title) => ({ ...title, userId }))).run();
    }
    return true;
  });
}

/** Jede Bibliothek einmal und nur solche, die es gibt */
async function existingLibraries(db: Db, ids: Access["libraries"]): Promise<Access["libraries"]> {
  if (!ids) return null;
  const known = await db.select({ id: libraries.id }).from(libraries).orderBy(libraries.id).all();
  return known.flatMap(({ id }) => (ids.includes(id) ? [id] : []));
}

/** Jeden Titel einmal und nur solche, die es gibt */
async function existingTitles(db: Db, titles: Access["titles"]): Promise<Access["titles"]> {
  if (titles.length === 0) return [];
  const allowed = new Map(titles.map((title) => [title.mediaId, title.allowed]));
  const known = await db.select({ id: media.id }).from(media).orderBy(media.id).all();
  return known.flatMap(({ id }) => (allowed.has(id) ? [{ mediaId: id, allowed: allowed.get(id)! }] : []));
}

/** Eigener Eintrag in server_settings: Umgebungsvariablen gibt es dafür nicht */
const DEFAULT_ACCESS = "defaultAccess";

/** Zugriff, den neue Konten bekommen. Bestehende ändert er nicht. */
export async function getDefaultAccess(db: Db): Promise<Access> {
  const row = await db.select().from(serverSettings).where(eq(serverSettings.key, DEFAULT_ACCESS)).get();
  if (!row) return INITIAL_ACCESS;
  const access = accessSchema.parse(row.value);
  return { ...access, libraries: await existingLibraries(db, access.libraries), titles: await existingTitles(db, access.titles) };
}

export async function setDefaultAccess(db: Db, access: Access): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(serverSettings).where(eq(serverSettings.key, DEFAULT_ACCESS)).run();
    await tx.insert(serverSettings).values({ key: DEFAULT_ACCESS, value: access }).run();
  });
}

export const applyDefaultAccess = async (db: Db, userId: number) => await setAccess(db, userId, await getDefaultAccess(db));
