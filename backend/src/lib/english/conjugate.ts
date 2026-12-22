/** Englische Verbformen für die Übersetzung japanischer Formen (siehe vocabulary/form-meaning.ts). */

/** Unregelmäßig: Vergangenheit und Partizip, "-" wie die Grundform */
const IRREGULAR: Record<string, [past: string, participle: string]> = Object.fromEntries(
  `arise arose arisen|awake awoke awoken|be was been|bear bore borne|beat beat beaten|become became become|befall befell befallen
  begin began begun|bend bent bent|bet bet bet|bind bound bound|bite bit bitten|bleed bled bled|blow blew blown|break broke broken
  breed bred bred|bring brought brought|build built built|burst burst burst|buy bought bought|cast cast cast|catch caught caught
  choose chose chosen|cling clung clung|come came come|cost cost cost|creep crept crept|cut cut cut|deal dealt dealt|dig dug dug
  do did done|draw drew drawn|drink drank drunk|drive drove driven|eat ate eaten|fall fell fallen|feed fed fed|feel felt felt
  fight fought fought|find found found|flee fled fled|fling flung flung|fly flew flown|forbid forbade forbidden|foresee foresaw foreseen
  forget forgot forgotten|forgive forgave forgiven|freeze froze frozen|get got gotten|give gave given|go went gone|grind ground ground
  grow grew grown|hang hung hung|have had had|hear heard heard|hide hid hidden|hit hit hit|hold held held|hurt hurt hurt|keep kept kept
  kneel knelt knelt|know knew known|lay laid laid|lead led led|leave left left|lend lent lent|let let let|lie lay lain|light lit lit
  lose lost lost|make made made|mean meant meant|meet met met|mistake mistook mistaken|misunderstand misunderstood misunderstood
  outdo outdid outdone|overcome overcame overcome|overdo overdid overdone|overhear overheard overheard|oversleep overslept overslept
  overtake overtook overtaken|overthrow overthrew overthrown|pay paid paid|put put put|quit quit quit|read read read|rebuild rebuilt rebuilt
  redo redid redone|rend rent rent|rid rid rid|ride rode ridden|ring rang rung|rise rose risen|run ran run|say said said|see saw seen
  seek sought sought|sell sold sold|send sent sent|set set set|sew sewed sewn|shake shook shaken|shed shed shed|shine shone shone
  shoot shot shot|show showed shown|shrink shrank shrunk|shut shut shut|sing sang sung|sink sank sunk|sit sat sat|slay slew slain
  sleep slept slept|slide slid slid|sling slung slung|slit slit slit|sow sowed sown|speak spoke spoken|spend spent spent|spin spun spun
  spit spat spat|split split split|spread spread spread|spring sprang sprung|stand stood stood|steal stole stolen|stick stuck stuck
  sting stung stung|stink stank stunk|strike struck struck|string strung strung|strive strove striven|swear swore sworn|sweep swept swept
  swell swelled swollen|swim swam swum|swing swung swung|take took taken|teach taught taught|tear tore torn|tell told told|think thought thought
  throw threw thrown|thrust thrust thrust|tread trod trodden|undergo underwent undergone|understand understood understood|undertake undertook undertaken
  undo undid undone|uphold upheld upheld|upset upset upset|wake woke woken|wear wore worn|weave wove woven|weep wept wept|win won won
  wind wound wound|withdraw withdrew withdrawn|withhold withheld withheld|withstand withstood withstood|wring wrung wrung|write wrote written`
    .split(/[|\n]/)
    .map((entry) => entry.trim().split(" "))
    .map(([verb, past, participle]) => [verb, [past, participle]]),
);

/** Mehrsilbig, aber auf der letzten Silbe betont: preferred, admitted */
const DOUBLING = new Set(
  "abet abhor admit allot commit compel concur confer control defer deter emit equip excel expel forbid forget incur infer occur omit patrol permit prefer propel rebel recur refer regret repel submit transfer transmit upset begin outwit".split(" "),
);
const doubles = (verb: string) => /^(qu|[^aeiou])*[aeiou][^aeiouwxy]$/.test(verb) || DOUBLING.has(verb);

function regularPast(verb: string): string {
  if (verb.endsWith("e")) return `${verb}d`;
  if (/[^aeiou]y$/.test(verb)) return `${verb.slice(0, -1)}ied`;
  if (/ic$/.test(verb)) return `${verb}ked`;
  return doubles(verb) ? `${verb}${verb.at(-1)}ed` : `${verb}ed`;
}

export const pastTense = (verb: string): string => IRREGULAR[verb]?.[0] ?? regularPast(verb);
export const pastParticiple = (verb: string): string => IRREGULAR[verb]?.[1] ?? regularPast(verb);

export function presentParticiple(verb: string): string {
  if (/ie$/.test(verb)) return `${verb.slice(0, -2)}ying`;
  if (/[^eoy]e$/.test(verb) && verb !== "be" && verb !== "singe") return `${verb.slice(0, -1)}ing`;
  if (/ic$/.test(verb)) return `${verb}king`;
  return doubles(verb) ? `${verb}${verb.at(-1)}ing` : `${verb}ing`;
}
