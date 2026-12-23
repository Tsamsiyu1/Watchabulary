/** Datum in Ortszeit für den Dateinamen */
export const today = () => new Date().toLocaleDateString("sv-SE");

/** Bietet den Inhalt im Browser als Download an */
export function saveFile(content: Blob, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(content);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}
