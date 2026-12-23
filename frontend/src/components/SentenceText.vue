<script setup lang="ts">
import { computed } from "vue";

import type { ReviewExample, SentenceWord } from "../api/client";
import { showFurigana } from "../furigana";
import { learningLanguage } from "../settings";
import FuriganaText from "./FuriganaText.vue";
import { t } from "../i18n";

/**
 * Beispielsatz mit hervorgehobenem Wort, auf Wunsch mit Furigana. Mit `wordOnly` nur das Wort, mit `gap` eine Lücke an
 * seiner Stelle und überall sonst, wo es noch einmal steht. Die Wörter in `words` lassen sich anklicken. Ohne Position
 * (im Player) ist nichts hervorgehoben.
 */
const props = defineProps<{ example: Example; wordOnly?: boolean; gap?: boolean; words?: SentenceWord[]; selected?: SentenceWord | null }>();
const emit = defineEmits<{ select: [word: SentenceWord] }>();

type Example = Pick<ReviewExample, "text" | "furigana"> & Partial<Pick<ReviewExample, "positionStart" | "positionEnd">>;

interface Piece {
  text: string;
  reading: string | null;
}

interface Segment {
  start: number;
  pieces: Piece[];
  /** Das Wort der Karte */
  marked: boolean;
  /** Lässt sich anklicken */
  word: SentenceWord | null;
}

function pieces(from: number, to: number): Piece[] {
  const { text, furigana } = props.example;
  const result: Piece[] = [];
  let position = from;
  for (const { start, end, reading } of showFurigana.value ? furigana : []) {
    if (start < position || end > to) continue;
    if (start > position) result.push({ text: text.slice(position, start), reading: null });
    result.push({ text: text.slice(start, end), reading });
    position = end;
  }
  if (position < to) result.push({ text: text.slice(position, to), reading: null });
  return result;
}

/** Weitere Stellen mit demselben Wort. Teile anderer Wörter bleiben stehen: 本 in 本当, einzelne Kana. */
function repeats(text: string, start: number, end: number): [start: number, end: number][] {
  const word = text.slice(start, end);
  if (!/\p{Script=Han}|../u.test(word)) return [];
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const letters = learningLanguage.value === "ja" ? "\\p{Script=Han}" : "\\p{L}\\p{N}";
  const whole = `(?<![${letters}])${escaped}(?![${letters}])`;
  return [...text.matchAll(new RegExp(whole, "giu"))].map(({ index }): [number, number] => [index, index + word.length]).filter(([from, to]) => to <= start || from >= end);
}

const segments = computed<Segment[]>(() => {
  const { text, positionStart = -1, positionEnd = -1 } = props.example;
  if (props.wordOnly) return [{ start: positionStart, pieces: pieces(positionStart, positionEnd), marked: true, word: null }];

  // Das Wort der Karte bleibt auch dann hervorgehoben, wenn es nicht unter den anklickbaren ist
  const ranges: { start: number; end: number; word: SentenceWord | null }[] = (props.words ?? []).map((word) => ({ start: word.start, end: word.end, word }));
  if (positionStart >= 0 && !ranges.some((range) => range.start < positionEnd && range.end > positionStart)) ranges.push({ start: positionStart, end: positionEnd, word: null });
  const hidden = props.gap && positionStart >= 0 ? repeats(text, positionStart, positionEnd) : [];
  for (const [start, end] of hidden) ranges.push({ start, end, word: null });
  ranges.sort((a, b) => a.start - b.start);

  const result: Segment[] = [];
  const plain = (from: number, to: number) => {
    if (from < to) result.push({ start: from, pieces: pieces(from, to), marked: false, word: null });
  };
  let position = 0;
  for (const { start, end, word } of ranges) {
    if (start < position) continue;
    plain(position, start);
    result.push({ start, pieces: pieces(start, end), marked: (start < positionEnd && end > positionStart) || hidden.some(([from]) => from === start), word });
    position = end;
  }
  plain(position, text.length);
  return result;
});

function onClick(event: MouseEvent, word: SentenceWord) {
  // Nach einem Mausklick soll die Leertaste wieder die Karte bewerten statt das Wort zu schließen
  if (event.detail > 0) (event.currentTarget as HTMLElement).blur();
  emit("select", word);
}
</script>

<template>
  <span :lang="learningLanguage"
    ><template v-for="segment in segments" :key="segment.start"
      ><mark v-if="gap && segment.marked" :aria-label="t('missing word')">＿＿＿</mark
      ><component
        v-else-if="segment.word"
        :is="segment.marked ? 'mark' : 'span'"
        :class="['sentence-word', { selected: segment.word === selected }]"
        role="button"
        tabindex="0"
        :aria-expanded="segment.word === selected"
        @click="onClick($event, segment.word)"
        @keydown.enter.prevent.stop="emit('select', segment.word)"
        @keydown.space.prevent.stop="emit('select', segment.word)"
        ><FuriganaText v-for="(piece, i) in segment.pieces" :key="i" v-bind="piece" /></component
      ><component v-else :is="segment.marked && !wordOnly ? 'mark' : 'span'"><FuriganaText v-for="(piece, i) in segment.pieces" :key="i" v-bind="piece" /></component
    ></template
  ></span>
</template>
