import { onBeforeUnmount, onMounted, ref, watch, type Ref } from "vue";

import { api, type MediaPositions, type VocabularyProgress, type WordPositions } from "./api/client";
import { learningMode, progressPositions } from "./settings";

const stages = ["learned", "learning", "planned"] as const;
type BarStage = (typeof stages)[number];

/**
 * Verteilt die Lernstufen auf die Abschnitte des Balkens, wie die geladenen Teile bei einem Torrent. Von jeder Farbe gibt
 * es so viel wie im gefüllten Balken, damit sie zur Prozentzahl daneben passt. Sie liegt dort, wo die Wörter am dichtesten sind.
 */
export function placeStages(progress: VocabularyProgress, positions: WordPositions): (BarStage | null)[] {
  const count = positions.learned.length;
  const sections: (BarStage | null)[] = Array.from({ length: count }, () => null);
  const relevant = progress.total - progress.ignored;
  const filled = sections.map((_, i) => i).filter((i) => positions.learned[i] !== "-");
  if (relevant <= 0 || !filled.length) return sections;

  // Bei Gleichstand quer über den Balken verstreut, sonst wäre der Anfang im Vorteil
  const scattered = (i: number) => (i * 61) % count;
  for (const stage of stages) {
    if (!progress[stage]) continue;
    const share = (i: number) => parseInt(positions[stage][i]!, 36);
    const wanted = Math.max(1, Math.round((progress[stage] / relevant) * filled.length));
    const best = filled.filter((i) => !sections[i] && share(i) > 0).sort((a, b) => share(b) - share(a) || scattered(a) - scattered(b));
    for (const i of best.slice(0, wanted)) sections[i] = stage;
  }

  // Wo niemand spricht, geht die Farbe davor weiter. Sonst bliebe auch eine fertige Folge lückenhaft
  let last = sections[filled[0]!] ?? null;
  return sections.map((stage, i) => (last = positions.learned[i] === "-" ? last : stage));
}

/** Die Abschnitte als ein einziges Hintergrundbild, statt vieler Elemente je Balken */
export function sectionsImage(sections: (BarStage | null)[]): string {
  const stops: string[] = [];
  let start = 0;
  sections.forEach((stage, i) => {
    if (i + 1 < sections.length && sections[i + 1] === stage) return;
    const end = i + 1;
    stops.push(`${stage ? `var(--${stage})` : "transparent"} ${(start / sections.length) * 100}% ${(end / sections.length) * 100}%`);
    start = end;
  });
  return `linear-gradient(90deg, ${stops.join(", ")})`;
}

class NoLongerNeeded extends Error {}

/** Zuletzt geladen, je Werk oder Folge. Gilt, solange sich an ihrem Fortschritt nichts geändert hat. */
const cache = new Map<string, { state: string; result: Promise<unknown> }>();
/** Immer nur eine Anfrage zur Zeit, damit viele Balken den Server nicht auslasten */
let queue: Promise<unknown> = Promise.resolve();

async function load<T>(key: string, progress: VocabularyProgress | undefined, fetch: () => Promise<T>, wanted: () => boolean): Promise<T | null> {
  // Ein leerer Balken sieht so und so gleich aus
  if (!progressPositions.value || !progress || !stages.some((stage) => progress[stage])) return null;
  const state = JSON.stringify([learningMode.value, progress]);
  let entry = cache.get(key);
  if (entry?.state !== state) {
    const result = queue.then(() => {
      if (wanted()) return fetch();
      throw new NoLongerNeeded();
    });
    queue = result.catch(() => {});
    entry = { state, result };
    cache.set(key, entry);
  }
  try {
    return (await entry.result) as T;
  } catch (error) {
    if (cache.get(key) === entry) cache.delete(key);
    // Wer zuerst danach gefragt hat, ist schon weg, dieser Balken aber noch da
    if (error instanceof NoLongerNeeded && wanted()) return await load(key, progress, fetch, wanted);
    // Sonst bleibt es beim gefüllten Balken
    return null;
  }
}

/** Lädt nach, sobald sich `progress` ändert. Bis dahin gelten die alten Stellen weiter. */
function follow<T>(id: () => number | undefined, progress: () => VocabularyProgress | undefined, start: (id: number, wanted: () => boolean) => Promise<T | null>): Ref<T | null> {
  const positions = ref(null) as Ref<T | null>;
  let latest = 0;
  watch(
    () => [id(), progress(), progressPositions.value, learningMode.value] as const,
    async ([current], before) => {
      const turn = ++latest;
      if (current !== before?.[0]) positions.value = null;
      const result = current === undefined ? null : await start(current, () => turn === latest);
      if (turn === latest) positions.value = result;
    },
    { immediate: true },
  );
  onBeforeUnmount(() => latest++);
  return positions;
}

/** Stellen in einem Werk und allen seinen Folgen */
export const useMediaPositions = (id: () => number | undefined, progress: () => VocabularyProgress | undefined) =>
  follow<MediaPositions>(id, progress, (mediaId, wanted) => load(`media-${mediaId}`, progress(), () => api.getMediaPositions(mediaId), wanted));

export const useUnitPositions = (id: () => number, progress: () => VocabularyProgress | undefined) =>
  follow<WordPositions>(id, progress, (unitId, wanted) => load(`unit-${unitId}`, progress(), () => api.getUnitPositions(unitId), wanted));

/** Ob das Element schon einmal zu sehen war */
export function useSeen(element: Ref<HTMLElement | null>): Ref<boolean> {
  const seen = ref(false);
  let observer: IntersectionObserver | undefined;
  onMounted(() => {
    observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      seen.value = true;
      observer?.disconnect();
    });
    if (element.value) observer.observe(element.value);
  });
  onBeforeUnmount(() => observer?.disconnect());
  return seen;
}
