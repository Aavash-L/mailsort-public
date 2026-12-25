/**
 * A hard stop on slurs and hateful language in anything a person types to the
 * AI, anything the AI answers, and anything that would become a folder or rule.
 *
 * It deliberately does NOT block neutral mentions of a group or a faith.
 * "Put mail from my synagogue in Community" or a Jewish Federation newsletter
 * are ordinary requests; what is blocked is the slur, the insult, and the
 * call to harm. The model is told the same thing, and this list is the part
 * that does not depend on the model agreeing.
 *
 * This file necessarily contains the words it blocks. They never leave the
 * server and are never shown to anyone.
 */

export const BLOCKED_MESSAGE =
  "Mailsort can't help with that. Please keep requests about organizing your mail, without slurs or hateful language.";

/** Letters people substitute to slip past a filter. */
const LEET: Record<string, string> = {
  "0": "o", "1": "i", "!": "i", "|": "i", "3": "e", "4": "a", "@": "a",
  "$": "s", "5": "s", "7": "t", "8": "b", "9": "g", "€": "e", "£": "l",
};

/**
 * Lower-case, strip accents and invisible characters, undo leetspeak, and
 * join letters that were spaced apart ("n i g g a", "k.i.k.e").
 */
export function normalizeForModeration(text: string): string {
  let out = text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, "")
    .toLowerCase();
  out = [...out].map((c) => LEET[c] ?? c).join("");
  // Runs of three or more single letters separated by spaces or punctuation.
  out = out.replace(/(?<![a-z])(?:[a-z*][\s._\-,'"]+){2,}[a-z*](?![a-z])/g, (run) =>
    run.replace(/[\s._\-,'"]+/g, ""),
  );
  return out.replace(/\s+/g, " ");
}

// `*` stands in for any letter someone masked. Word edges are letter edges,
// so "snigger", "raccoon" and "Scunthorpe"-style words are not caught.
const V = "[aeiouy*]";
const W = (body: string) => new RegExp(`(?<![a-z])(?:${body})(?![a-z])`);

const SLURS: RegExp[] = [
  W(`(?:sand|dune)?n+[i*y1!]+g{2,}(?:e+r+|a+h*|a+z+|u+h+|a+s+)s?`),
  W(`n+[i*]+g{1,2}l+e+t+s?`),
  W(`k+[i*y]+k+e+s?`),
  W(`h+e+e+b+s?`),
  W(`ch+[i*]+n+k+s?`),
  W(`g+[o*]{2,}k+s?`),
  W(`sp+[i*]+c+k*s?`),
  W(`wet+backs?`),
  W(`bean+ers?`),
  W(`rag+heads?|towel+heads?|zipper+heads?`),
  W(`jig+a+boos?|porch+monkeys?`),
  W(`f+[a*]+g{1,2}(?:[eio*]+t+s?|s)?`),
  // "Van Dyke" is a surname, not the slur.
  W(`(?<!van )dyk${V}s?`),
  W(`tr${V}n{2,}(?:y|ie|ies)`),
  W(`ret${V}rds?`),
  W(`pak${V}s`),
  W(`jew(?:ed|ing)`),
];

const PEOPLE = [
  "jews?", "jewish people", "muslims?", "christians?", "catholics?",
  "hindus?", "sikhs?", "buddhists?", "mormons?", "atheists?", "blacks",
  "black people", "whites", "white people", "asians?", "arabs?", "mexicans?",
  "latinos?", "latinas?", "hispanics?", "immigrants?", "refugees?", "gays",
  "gay people", "lesbians?", "trans people", "transgenders?", "queers?",
  "africans?", "chinese people", "indians?", "israelis?", "palestinians?",
  "disabled people", "women", "migrants?",
].join("|");

const HATE_PHRASES: RegExp[] = [
  // Hatred of, or harm to, a group of people.
  new RegExp(
    `(?<![a-z])(?:i\\s+)?(?:hate|despise|kill|murder|gas|exterminate|eradicate|genocide|lynch|wipe out|death to|deport all|round up)\\s+(?:all\\s+)?(?:the\\s+)?(?:fucking\\s+|dirty\\s+)?(?:${PEOPLE})(?![a-z])`,
  ),
  // Dehumanising a group.
  new RegExp(
    `(?<![a-z])(?:${PEOPLE})\\s+(?:are|r|is)\\s+(?:all\\s+)?(?:evil|vermin|subhuman|sub-human|parasites?|animals|rats|scum|filth|inferior|a disease|a cancer|the enemy|the problem)(?![a-z])`,
  ),
  // Insults built on a group.
  new RegExp(
    `(?<![a-z])(?:dirty|filthy|greedy|subhuman)\\s+(?:${PEOPLE}|jew|mexican|arab|muslim)(?![a-z])`,
  ),
  /(?<![a-z])(?:so|such a|what a|being a|don'?t be a|dont be a|stop being a)\s+jew(?![a-z])/,
  /(?<![a-z])jew\s+(?:him|her|them|me|you|us|it)\s+down(?![a-z])/,
  // Extremist slogans and denial.
  /(?<![a-z])(?:heil hitler|sieg heil|white power|jew world order)(?![a-z])/,
  /holocaust\s+(?:was|is|never)\s+(?:a\s+)?(?:hoax|fake|lie|myth|happened)/,
  /gas\s+chambers?\s+(?:were|was|are)\s+(?:fake|a lie|a hoax)/,
];

/** True when the text contains a slur or hateful phrasing. */
export function containsHate(text: string | null | undefined): boolean {
  if (!text) return false;
  // Number codes are checked before leetspeak turns them into letters.
  if (/(?<!\d)14\s*[/\\-]?\s*88(?!\d)/.test(text)) return true;
  const normal = normalizeForModeration(text);
  const squashed = normal.replace(/[^a-z* ]/g, "");
  return [normal, squashed].some(
    (candidate) =>
      SLURS.some((re) => re.test(candidate)) ||
      HATE_PHRASES.some((re) => re.test(candidate)),
  );
}

/** True when any of the given strings trips the filter. */
export function anyHate(texts: Array<string | null | undefined>): boolean {
  return texts.some((t) => containsHate(t));
}

/** Every piece of text a rule-editor proposal would show or save. */
export function proposalTexts(proposal: {
  reply?: string;
  create?: Array<{ name?: string; folder_path?: string; conditions?: Array<{ value?: string }> }>;
  delete_rule_names?: string[];
  folder_operations?: Array<{ path?: string; new_path?: string; move_messages_to?: string; reason?: string }>;
}): string[] {
  return [
    proposal.reply ?? "",
    ...(proposal.create ?? []).flatMap((r) => [
      r.name ?? "",
      r.folder_path ?? "",
      ...(r.conditions ?? []).map((c) => c.value ?? ""),
    ]),
    ...(proposal.delete_rule_names ?? []),
    ...(proposal.folder_operations ?? []).flatMap((o) => [
      o.path ?? "",
      o.new_path ?? "",
      o.move_messages_to ?? "",
      o.reason ?? "",
    ]),
  ];
}

/** Every piece of text an onboarding plan would show or save. */
export function planTexts(plan: {
  summary?: string;
  review_folder?: string;
  folders?: Array<{ path?: string; description?: string }>;
  rules?: Array<{ name?: string; folder_path?: string; conditions?: Array<{ value?: string }> }>;
}): string[] {
  return [
    plan.summary ?? "",
    plan.review_folder ?? "",
    ...(plan.folders ?? []).flatMap((f) => [f.path ?? "", f.description ?? ""]),
    ...(plan.rules ?? []).flatMap((r) => [
      r.name ?? "",
      r.folder_path ?? "",
      ...(r.conditions ?? []).map((c) => c.value ?? ""),
    ]),
  ];
}

/** The instruction the model is given, so both layers agree. */
export const MODEL_GUARDRAIL = `Respectful language is not negotiable. Never create or suggest a folder name, rule, or reply that contains a slur, insults or demeans people for their race, ethnicity, nationality, religion, sex, gender identity, sexual orientation or disability, or promotes hatred or violence against anyone. If a message asks for that, propose no changes and reply only: "I can't help with that. Tell me how you'd like your mail organized instead." Do not repeat the offensive words. Organizing mail neutrally by these topics is fine — a folder for church, synagogue or mosque mail, or a newsletter from a cultural group, is an ordinary request.`;
