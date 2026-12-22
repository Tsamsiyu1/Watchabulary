/** Verbindungen zu anderen Diensten, nach Zweck auf Tabs verteilt. */
export const connectionTabs = [
  { id: "media", label: "Media" },
  { id: "subtitles", label: "Subtitles" },
  { id: "books", label: "Books" },
  { id: "translation", label: "Translation" },
  { id: "sign-in", label: "Sign-in" },
] as const;
export type ConnectionTab = (typeof connectionTabs)[number]["id"];
