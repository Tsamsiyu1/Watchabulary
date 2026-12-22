/** Verbindungen zu anderen Diensten, nach Zweck auf Tabs verteilt. */
export const connectionTabs = [
  { id: "media", label: "Media" },
  { id: "subtitles", label: "Subtitles" },
  { id: "translation", label: "Translation" },
] as const;
export type ConnectionTab = (typeof connectionTabs)[number]["id"];
