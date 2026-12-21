

export function cleanSubtitleText(text: string): string {
  return text.replace(
    /<rb>(.*?)<\/rb>([\p{Script=Hiragana}\p{Script=Katakana}]+)/gu,
    "$1",
  );
}