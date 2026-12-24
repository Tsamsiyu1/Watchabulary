/** Datum in Ortszeit für den Dateinamen */
export const today = () => new Date().toLocaleDateString("sv-SE");

/** Titel als Teil eines Dateinamens, mit Bindestrich davor, ohne Zeichen, die Windows nicht erlaubt */
export const fileNamePart = (name: string | null) => {
  const safe = (name ?? "").replace(/[\\/:*?"<>|\p{Cc}\s]+/gu, "-").replace(/^[-.]+|[-.]+$/g, "");
  return safe && `-${safe.slice(0, 80)}`;
};

/** Bietet den Inhalt im Browser als Download an */
export function saveFile(content: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
