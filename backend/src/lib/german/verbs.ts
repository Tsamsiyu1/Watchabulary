import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export interface GermanVerb {
  infinitive: string;
  /** gegessen, aufgestanden */
  participle: string;
  /** Dritte Person, am Satzende: isst, aufsteht */
  present: string;
  /** Trennbare Vorsilbe, sonst leer: auf */
  prefix: string;
  /** Befehl ohne Vorsilbe: iss, steh */
  imperative: string;
}

let verbs: Map<string, GermanVerb> | undefined;

function load(): Map<string, GermanVerb> {
  const lines = readFileSync(resolve(import.meta.dirname, "../../../resources/german-verbs.csv"), "utf8").trim().split("\n").slice(1);
  return new Map(
    lines.map((line) => {
      const [infinitive, participle, present, prefix, imperative] = line.split(",");
      return [infinitive, { infinitive, participle, present, prefix, imperative }];
    }),
  );
}

/** Vorsilben, mit denen sich Verben bilden lassen, die in der Liste fehlen: hinaufgehen, herunterfließen */
const PREFIXES =
  "wieder zurück weiter zusammen auseinander hinauf hinunter hinaus hinein hinüber hindurch hinterher heran herauf herunter heraus herein herüber herum herbei hervor herab umher vorbei vorüber voran voraus daran darauf davon dazu dabei entgegen entlang runter rauf raus rein rüber rum ran rauf hoch fest frei fertig bloß kaputt nieder nach mit vor auf aus ab an ein hin her los weg zu"
    .split(" ")
    .sort((a, b) => b.length - a.length);

/** Enden wie ein Verb, sind aber keins */
const NO_VERBS = new Set("gegen neben wegen eigen offen trocken selten eben oben unten hinten vorn vorne morgen gestern golden sondern einen keinen meinen seinen deinen ihren allen vielen beiden innen außen zwischen inzwischen insofern unterdessen indessen dagegen hingegen deswegen willkommen gern ungern fern modern".split(" "));

/** Verben, die in der Liste fehlen, sind fast immer regelmäßig: lecken → geleckt, mobben → gemobbt */
function regular(infinitive: string): GermanVerb | null {
  const match = /^([a-zäöüß]{2,}?)(e?)n$/.exec(infinitive);
  if (!match || NO_VERBS.has(infinitive) || (!match[2] && !/[^aeiouäöü]e[lr]$/.test(match[1]))) return null;
  const [, stem] = match;
  // "gebrochen", "verbunden": eher ein Partizip
  if (/^ge.*en$/.test(infinitive) && infinitive !== "gelangen") return null;
  const e = /([td]|[^aeiouäöühlrmn][mn])$/.test(stem) ? "e" : "";
  const present = `${stem}${e}t`;
  const withoutGe = /^(be|ge|er|ver|zer|ent|emp|miss)[^aeiouäöü]*[aeiouäöü]/.test(stem) || infinitive.endsWith("ieren");
  return { infinitive, participle: withoutGe ? present : `ge${present}`, present, prefix: "", imperative: /[^aeiouäöü]e[lr]$/.test(stem) ? stem.replace(/el$/, "le").replace(/er$/, "ere") : stem + e };
}

/** Beugung eines Verbs im Infinitiv, null wenn es keins ist */
export function germanVerb(infinitive: string): GermanVerb | null {
  verbs ??= load();
  const known = verbs.get(infinitive);
  if (known) return known;
  const prefix = PREFIXES.find((start) => infinitive.startsWith(start) && infinitive.length >= start.length + 3);
  const rest = infinitive.slice(prefix?.length ?? 0);
  const base = prefix && (verbs.get(rest) ?? (rest === "gelangen" ? regular(rest) : null));
  if (!base) return regular(infinitive);
  return {
    infinitive,
    participle: prefix + base.participle,
    present: prefix + base.present,
    prefix: prefix + base.prefix,
    imperative: base.imperative,
  };
}

/** Bilden die Vergangenheit mit "sein", auch mit trennbarer Vorsilbe: ist gegangen, ist weggegangen */
const MOVES = new Set(
  "gehen kommen laufen fahren fliegen fallen steigen springen rennen reisen wandern schwimmen sinken kriechen klettern krabbeln wachsen sterben bleiben werden sein stürzen folgen fließen strömen eilen flüchten fliehen stolpern rutschen gleiten gelangen platzen schleichen schreiten marschieren rasen stürmen joggen landen kippen weichen tauchen schrumpfen reiten sausen flitzen huschen stapfen schlüpfen purzeln prallen schwinden tappen"
    .split(" "),
);
/** Nur mit trennbarer Vorsilbe: ist eingetreten, ist zurückgekehrt */
const MOVES_WITH_PREFIX = new Set(["treten", "kehren", "wachen", "quellen", "dringen", "rasten", "flippen"]);
/** Nur genau diese Verben */
const WITH_SEIN = new Set(
  "aufstehen auferstehen einschlafen erwachen verschwinden geschehen passieren gelingen misslingen entkommen entgehen entstehen entlaufen entwischen entfliehen entfallen entspringen entgleiten erscheinen explodieren scheitern begegnen schmelzen dahinschmelzen abbiegen einbiegen zurückschrecken erfrieren ertrinken verhungern verdursten verbluten verunglücken ersticken umziehen einziehen wegziehen weiterziehen vorbeiziehen losziehen umherziehen erblassen erröten verblassen erstarren verstummen vergehen zergehen verfaulen verfallen zerfallen verwelken verrotten zusammenbrechen ausbrechen aufbrechen einbrechen abhauen verreisen verheilen altern zerbrechen zerspringen zerplatzen erlöschen erliegen erschrecken geraten hineingeraten ermüden verarmen verkommen verklingen erklingen vereinsamen verdampfen verdunsten einfrieren gefrieren vertrocknen verwesen verderben durchdrehen auftauen durchbrennen gedeihen auseinanderbrechen einrosten verrosten überschnappen"
    .split(" "),
);

export function usesSein({ infinitive, prefix }: GermanVerb): boolean {
  const base = infinitive.slice(prefix.length);
  return WITH_SEIN.has(infinitive) || MOVES.has(base) || (prefix !== "" && MOVES_WITH_PREFIX.has(base));
}
