
export interface SubtitleCue {
  start: number; // Sekunden
  end: number;
  text: string;
}

export interface SubtitleSentence {
  start: number;
  end: number;
  text: string;
  cueIndexes: number[];
}

const SENTENCE_END = /[。！？.!?…]["'」』）】]*$/;

/**
 * Combines subtitle cues into sentence-like context blocks.
 * Japanese sentence-ending punctuation is a strong signal,
 * but time gaps are also used as a fallback.
 */
export function combineSubtitleCues(
  cues: SubtitleCue[],
  maxGapSeconds = 1.5,
): SubtitleSentence[] {
  const sentences: SubtitleSentence[] = [];

  let current: SubtitleSentence | null = null;

  for (const [index, cue] of cues.entries()) {
    const text = cue.text
      .replace(/\s+/g, " ")
      .trim();

    if (!text) continue;

    const gap = current
      ? cue.start - current.end
      : 0;

    // Start a new context block after a long pause.
    if (current && gap > maxGapSeconds) {
      sentences.push(current);
      current = null;
    }

    if (!current) {
      current = {
        start: cue.start,
        end: cue.end,
        text,
        cueIndexes: [index],
      };
    } else {
      // Japanese normally doesn't need a space between words.
      current.text += text;
      current.end = cue.end;
      current.cueIndexes.push(index);
    }

    // End the block when sentence-ending punctuation is found.
    if (SENTENCE_END.test(current.text)) {
      sentences.push(current);
      current = null;
    }
  }

  // Keep any final text, even if it has no punctuation.
  if (current) {
    sentences.push(current);
  }

  return sentences;
}