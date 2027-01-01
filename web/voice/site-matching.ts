/** Finds the sites a person named aloud (Plan a batch, owner request 1 January 2027).
 * It never guesses: a site is "sure" only when the spoken words fit exactly one site of the list. Several fits, or a
 * name that only sounds alike, are offered as a question. Nothing here selects or saves anything. */
export type SpokenSite = { id: string; name: string; ipo: string };
export type SpokenMatch<T extends SpokenSite> = { spoken: string; sites: T[]; sure: boolean };
export type SpokenResult<T extends SpokenSite> = { matches: SpokenMatch<T>[]; unknown: string[] };

const units = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const tens = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
/** Words of the request itself (English and everyday Urdu), and words every site name may carry. */
const fillers = new Set("a an the this these that it of in on to for with please okay ok hamza can you i we want need make create creating plan new batch visit shared select add adding include put site sites branch bank ubl mbl ipo number no order limited ltd pvt then next ka ki ke ko kar karo kardo do mein main wala wali banao bana shamil aur".split(" "));
const breaks = new Set(["and", "aur", "also", "plus"]);
/** These alone never name one site. */
const cities = new Set("lahore karachi islamabad rawalpindi faisalabad multan peshawar quetta hyderabad sialkot gujranwala".split(" "));
const weak = new Set([...cities, ..."road rd town city chowk colony market bazar bazaar street block phase cantt area".split(" ")]);
const isWeak = (word: string) => weak.has(word) || word.length === 1 || /^\d+$/.test(word);

/** "three seventy seven" and "three hundred seventy seven" are both 377. */
function digits(words: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < words.length; ) {
    let number = "", group = -1, last = "";
    for (; i < words.length; i++) {
      const unit = units.indexOf(words[i]), ten = tens.indexOf(words[i]);
      if (unit >= 0) {
        if (last === "ten" && unit > 0 && unit < 10) group += unit;
        else if (last === "hundred") group += unit;
        else { if (group >= 0) number += group; group = unit; }
        last = "unit";
      } else if (ten >= 0) {
        if (last === "hundred") group += (ten + 2) * 10;
        else { if (group >= 0) number += group; group = (ten + 2) * 10; }
        last = "ten";
      } else if (words[i] === "hundred" && last === "unit" && group > 0 && group < 10) { group *= 100; last = "hundred"; }
      else break;
    }
    if (group >= 0) out.push(number + group);
    else out.push(words[i++]);
  }
  return out;
}
const plain = (text: string) => digits(text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
  .replace(/(\d+)\s*(?:\/|out of|of)\s*\d+/g, "$1")
  .replace(/([a-z])(\d)/g, "$1 $2").replace(/(\d)([a-z])/g, "$1 $2")
  .replace(/['’.]/g, "").replace(/[,;،۔]/g, " and ").replace(/[^a-z0-9\u0600-\u06ff]+/g, " ").trim().split(" ").filter(Boolean));
const nameWords = (name: string) => plain(name).filter((word) => !fillers.has(word) && !breaks.has(word));

/** Every run of neighbouring words written as one, because speech often splits or joins a name ("saman abad"). */
function runs(words: string[]) {
  const all: string[] = [];
  for (let from = 0; from < words.length; from++) for (let to = from + 1; to <= words.length; to++) all.push(words.slice(from, to).join(""));
  return all;
}
function distance(a: string, b: string, limit: number) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const slack = (length: number) => (length < 5 ? 0 : length < 8 ? 1 : length < 12 ? 2 : 3);

type Known<T> = { site: T; words: string[]; runs: Set<string>; ipo?: string; order?: string };
function know<T extends SpokenSite>(site: T): Known<T> {
  const words = nameWords(site.name), ipo = /^\s*[a-z]+\s*-?\s*(\d+)(?:\D+(\d+)\s*\/\s*\d+)?/i.exec(site.ipo ?? "");
  return { site, words, runs: new Set(runs(words)), ipo: ipo?.[1], order: ipo?.[2] };
}

export function matchSpokenSites<T extends SpokenSite>(transcript: string, sites: T[]): SpokenResult<T> {
  const known = sites.map(know), heard = plain(transcript), matches: SpokenMatch<T>[] = [], left: string[][] = [[]];
  // "C H P" is heard as letters or as a similar word.
  const words: string[] = [];
  for (let i = 0; i < heard.length; i++) {
    const three = heard.slice(i, i + 3).join(" "), two = heard.slice(i, i + 2).join(" ");
    if (three === "c h p") { words.push("chp"); i += 2; }
    else if (two === "ch p" || two === "c hp") { words.push("chp"); i += 1; }
    else words.push(["chb", "chip"].includes(heard[i]) && /^\d+$/.test(heard[i + 1] ?? "") ? "chp" : heard[i]);
  }
  const add = (spoken: string, found: Known<T>[], sure: boolean) => {
    if (found.length === 1 && matches.some((m) => m.sites.length === 1 && m.sites[0].id === found[0].site.id)) return;
    if (matches.some((m) => m.spoken === spoken)) return;
    matches.push({ spoken, sites: found.map((k) => k.site), sure: sure && found.length === 1 });
  };
  const byIpo = (at: number) => {
    const said = words[at] === "chp", number = words[at + (said ? 1 : 0)];
    if (!/^\d+$/.test(number ?? "") || (!said && number.length < 3)) return 0;
    const same = known.filter((k) => k.ipo === number);
    if (!same.length) return 0;
    let end = at + (said ? 2 : 1), next = end;
    while (["order", "number", "no"].includes(words[next])) next++;
    const one = same.filter((k) => k.order && k.order === words[next]);
    if (one.length) { add(`CHP ${number} order ${words[next]}`, one, true); end = next + 1; }
    else if (same.some((k) => k.order) && /^\d+$/.test(words[next] ?? "")) { add(`CHP ${number} order ${words[next]}`, [], false); end = next + 1; }
    else add(`CHP ${number}`, same, true);
    return end - at;
  };
  const named: { match: SpokenMatch<T>; whole: boolean; before: number }[] = [];
  const byName = (at: number) => {
    for (let size = Math.min(7, words.length - at); size > 0; size--) {
      const part = words.slice(at, at + size).filter((word) => !fillers.has(word) && !breaks.has(word));
      if (!part.length || fillers.has(words[at]) || breaks.has(words[at]) || fillers.has(words[at + size - 1]) || breaks.has(words[at + size - 1])) continue;
      const joined = part.join(""), onlyWeak = part.every(isWeak);
      const found = known.filter((k) => (onlyWeak ? k.words.join("") === joined : k.runs.has(joined) || part.every((word) => k.words.includes(word))));
      if (!found.length) continue;
      found.sort((a, b) => Number(b.words.join("") === joined) - Number(a.words.join("") === joined));
      const count = matches.length;
      add(part.join(" "), found, true);
      if (matches.length > count) named.push({ match: matches[count], whole: found[0].words.join("") === joined, before: left.length - 1 });
      return size;
    }
    return 0;
  };
  for (let at = 0; at < words.length; ) {
    const used = byIpo(at) || byName(at);
    if (used) { left.push([]); at += used; continue; }
    if (breaks.has(words[at])) left.push([]);
    else if (!fillers.has(words[at])) left.at(-1)!.push(words[at]);
    at++;
  }
  // "Jia Chak" must not select "Chur Chak": an unexplained word beside a name makes it a question. Only a city said
  // with the whole name ("Samanabad Lahore") changes nothing.
  for (const { match, whole, before } of named) {
    const first = left[before], after = left[before + 1];
    if (!match.sure || [...first, ...after].every((word) => whole && cities.has(word))) continue;
    match.sure = false;
    match.spoken = [...first, match.spoken, ...after].join(" ");
    first.length = 0; after.length = 0;
  }
  // What is still unexplained may be a name heard slightly wrong: always a question, never a selection.
  const unknown: string[] = [];
  for (const part of left) {
    for (let from = 0, lost: string[] = []; from <= part.length; ) {
      let best: { size: number; off: number; sites: Known<T>[] } | undefined;
      for (let size = part.length - from; size > 0; size--) {
        const window = part.slice(from, from + size), joined = window.join("");
        if (window.every(isWeak)) continue;
        const scored = known.map((k) => ({ k, off: Math.min(99, ...[...k.runs].map((run) => distance(joined, run, slack(joined.length)))) })).filter((s) => s.off <= slack(joined.length));
        const off = Math.min(...scored.map((s) => s.off));
        if (scored.length && (!best || off < best.off)) best = { size, off, sites: scored.filter((s) => s.off === off).map((s) => s.k) };
      }
      if (best) { add(part.slice(from, from + best.size).join(" "), best.sites, false); from += best.size; }
      else if (from < part.length) { lost.push(part[from++]); if (from < part.length) continue; }
      else from++;
      if (lost.length && (best || from >= part.length)) { if (!lost.every(isWeak)) unknown.push(lost.join(" ")); lost = []; }
      if (from >= part.length) break;
    }
  }
  return { matches: matches.filter((m) => m.sites.length), unknown: [...unknown, ...matches.filter((m) => !m.sites.length).map((m) => m.spoken)] };
}

/** "central team" / "south operations" said with the sites. */
export function spokenTeam(transcript: string): "central" | "south" | undefined {
  const found = /\b(central|south)\s+(?:operations?\s+)?(?:teams?|operations?)\b|\bteam\s+(central|south)\b/i.exec(transcript);
  return (found?.[1] ?? found?.[2])?.toLowerCase() as "central" | "south" | undefined;
}
export const withoutTeam = (transcript: string) => transcript.replace(/\b(central|south)\s+(?:operations?\s+)?(?:teams?|operations?)\b|\bteam\s+(central|south)\b/gi, " , ");
