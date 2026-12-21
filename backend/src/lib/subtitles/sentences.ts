export interface TimedText {
  /** Millisekunden */
  startTime: number;
  /** Millisekunden */
  endTime: number;
  text: string;
}

export interface SubtitleSentence extends TimedText {
  cueIndexes: number[];
}

const SENTENCE_END = /[。！？.!?…]["'」』）】]*$/;

/**
 * Fasst Untertitel zu satzähnlichen Blöcken zusammen.
 * Japanische Satzzeichen sind das stärkste Signal, längere
 * Pausen beenden einen Block ebenfalls.
 */
export function combineSubtitleCues(
  cues: TimedText[],
  maxGapMs = 1500,
): SubtitleSentence[] {
  const sentences: SubtitleSentence[] = [];
  let current: SubtitleSentence | null = null;

  for (const [index, cue] of cues.entries()) {
    const text = cue.text.replace(/\s+/g, " ").trim();
    if (!text) continue;

    if (current && cue.startTime - current.endTime > maxGapMs) {
      sentences.push(current);
      current = null;
    }

    if (!current) {
      current = { startTime: cue.startTime, endTime: cue.endTime, text, cueIndexes: [index] };
    } else {
      // Japanisch braucht keine Leerzeichen zwischen Wörtern.
      current.text += text;
      current.endTime = cue.endTime;
      current.cueIndexes.push(index);
    }

    if (SENTENCE_END.test(current.text)) {
      sentences.push(current);
      current = null;
    }
  }

  if (current) sentences.push(current);

  return sentences;
}
