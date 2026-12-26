import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Baut resources/german-verbs.csv neu, aus dem npm-Paket german-verbs-dict:
 * npm run build:german-verbs -w backend -- /pfad/zu/german-verbs-dict/dist/verbs.json
 */
const source = process.argv[2];
if (!source) throw new Error("Usage: npm run build:german-verbs -w backend -- <path to verbs.json>");

type Form = string | [string, string];
interface Entry {
  PA2?: string[];
  PRÄ?: { S?: Record<"1" | "2" | "3", Form> };
  IMP?: { S?: string };
}
const verbs = JSON.parse(readFileSync(resolve(process.env.INIT_CWD ?? ".", source), "utf8")) as Record<string, Entry>;

/** Wo das Paket mehrere Partizipien nennt und nicht das erste das übliche ist */
const PARTICIPLES: Record<string, string> = {
  abschrecken: "abgeschreckt", aufhängen: "aufgehängt", aufschrecken: "aufgeschreckt", ausweichen: "ausgewichen", hängen: "gehangen", erschrecken: "erschrocken",
  übersetzen: "übersetzt", durchgehen: "durchgegangen", unterstellen: "unterstellt", unterschlagen: "unterschlagen", schaffen: "geschafft", übergießen: "übergossen", hervorquellen: "hervorgequollen", überquellen: "übergequollen", zurückweichen: "zurückgewichen", abweichen: "abgewichen",
  anhängen: "angehängt", umhängen: "umgehängt", einhängen: "eingehängt", abhängen: "abgehangen", durchsuchen: "durchsucht", durchkreuzen: "durchkreuzt", durchleuchten: "durchleuchtet",
  durchqueren: "durchquert", bewegen: "bewegt", verzeihen: "verziehen", werden: "geworden", zurückschrecken: "zurückgeschreckt", verwenden: "verwendet", anwenden: "angewendet",
  bleibenlassen: "bleiben lassen", fallenlassen: "fallen lassen", gehenlassen: "gehen lassen", fassen: "gefasst", grapschen: "gegrapscht", versenden: "versendet",
  überbauen: "überbaut", dünken: "gedünkt", durchwühlen: "durchwühlt", durchlaufen: "durchlaufen", durchtrennen: "durchtrennt", durchbohren: "durchbohrt", durchstechen: "durchstochen",
};
/** Vorsilben, die abgetrennt werden können. Ob sie es bei einem Verb sind, zeigt sein Partizip. */
const PREFIXES =
  "zurecht vorher einher aufrecht zufrieden übrig schief falsch preis auseinander durcheinander zusammen entgegen gegenüber hinunter herunter hinüber herüber aufeinander aneinander nebenher hinterher vorwärts rückwärts weiter wieder zurück voraus vorbei vorüber voran vorweg hervor herbei heraus hinaus herein hinein heran hinan herauf hinauf herum umher herab hinab hindurch hinweg hinzu dazu dabei daran darauf davon dagegen danieder bereit bloß bei kaputt kennen fest fern fehl fort frei heim hoch über unter durch nach nieder statt stand still teil tot wahr weg wett um vor auf aus ab an ein hin her los mit rein raus rauf runter rum rüber ran da zu gut klar schwer"
    .split(" ")
    .sort((a, b) => b.length - a.length);

/** Neue Rechtschreibung: läßt → lässt */
const modern = (form: string, infinitive: string) => (infinitive.includes("ss") && !infinitive.endsWith("wissen") ? form.replace("ß", "ss") : form);
/** Befehl ohne e am Ende, wo es geht: gehe → geh, aber warte, öffne */
const command = (form: string) => (form === "halte" ? "halt" : /([td]|[^e]ig|[^aeiouäöühlrmn][mn]|chn|(ch|[^aeiouäöülh])l|er|iss)e$/.test(form) ? form : form.replace(/e$/, ""));

const participleOf = (infinitive: string): string | undefined => {
  const all = verbs[infinitive]?.PA2 ?? [];
  return PARTICIPLES[infinitive] ?? all.find((form) => !all.some((other) => other !== form && other === form.replace("ß", "ss")));
};

const spelled = (form: string) => form.replace("ß", "ss");
/** Alle trennbaren Vorsilben zusammen: wiederherstellen → wiederher */
function prefixOf(infinitive: string): string {
  const participle = participleOf(infinitive);
  const prefix = PREFIXES.find((start) => infinitive.startsWith(start) && verbs[infinitive.slice(start.length)]?.PA2?.some((form) => spelled(start + form) === spelled(participle ?? "")));
  return prefix ? prefix + prefixOf(infinitive.slice(prefix.length)) : "";
}

const lines = ["infinitive,participle,present,prefix,imperative"];
for (const [infinitive, entry] of Object.entries(verbs).sort(([a], [b]) => (a < b ? -1 : 1))) {
  const present = entry.PRÄ?.S?.["3"];
  const first = entry.PRÄ?.S?.["1"];
  if (!entry.PA2?.length || !present || !first || !/^[a-zäöüß]+$/.test(infinitive)) continue;
  const participle = participleOf(infinitive)!;
  const prefix = prefixOf(infinitive);
  const base = infinitive.slice(prefix.length);
  const imperative = verbs[base]?.IMP?.S ?? (Array.isArray(first) ? first[0] : first);
  const joined = Array.isArray(present) ? present[1] + present[0] : present;
  lines.push([infinitive, participle, modern(joined, infinitive), prefix, command(modern(imperative, base))].join(","));
}
const file = resolve(import.meta.dirname, "../../resources/german-verbs.csv");
writeFileSync(file, `${lines.join("\n")}\n`);
console.log(`${lines.length - 1} verbs written to ${file}`);
