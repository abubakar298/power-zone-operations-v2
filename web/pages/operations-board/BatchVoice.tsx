import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui/Button.js";
import { useSpeech } from "../../voice/speech.js";
import { matchSpokenSites, spokenTeam, withoutTeam, type SpokenMatch } from "../../voice/site-matching.js";
import type { Site } from "./types.js";

type Team = "central" | "south";
type Answer = { heard: string; team?: Team; needsTeam?: boolean; teamKept?: boolean; added: Site[]; already: Site[]; ask: SpokenMatch<Site>[]; notReady: Site[]; unknown: string[] };
const label = (site: Site) => `${site.name} (${site.ipo})`;
const most = 6;

/** Microphone of Plan a batch. It only ticks sites of the same list the person can tick by hand, asks when it is not
 * sure, and never saves: the person checks the list and presses the button. */
export function BatchVoice({ sites, eligibleFor, team, teamLocked, selected, disabled, onTeam, onAdd }: {
  sites: Site[];
  eligibleFor: (team: string) => Site[];
  team: string;
  teamLocked: boolean;
  selected: string[];
  disabled: boolean;
  onTeam: (team: Team) => void;
  onAdd: (site: Site) => void;
}) {
  const [answer, setAnswer] = useState<Answer>();
  const box = useRef<HTMLDivElement>(null), heard = answer?.heard;
  // Selecting sites opens the delivery fields above, which would push the answer off the screen.
  useEffect(() => { if (heard) box.current?.scrollIntoView({ block: "center" }); }, [heard]);
  const speech = useSpeech((heard) => {
    const said = spokenTeam(heard), change = said && said !== team && !teamLocked && !selected.length ? said : undefined;
    const use = change ?? team, empty: Answer = { heard, added: [], already: [], ask: [], notReady: [], unknown: [] };
    if (!use) return setAnswer({ ...empty, needsTeam: true });
    if (change) onTeam(change);
    const eligible = eligibleFor(use), found = matchSpokenSites(withoutTeam(heard), eligible);
    const sure = found.matches.filter((m) => m.sure).map((m) => m.sites[0]);
    const added = sure.filter((site) => !selected.includes(site.id));
    added.forEach(onAdd);
    // A name that fits no site of the list may be a known site that cannot join this batch.
    const others = sites.filter((site) => !eligible.some((e) => e.id === site.id)), notReady: Site[] = [], unknown: string[] = [];
    for (const words of found.unknown) {
      const known = matchSpokenSites(words, others).matches.filter((m) => m.sure);
      if (known.length) notReady.push(...known.map((m) => m.sites[0])); else unknown.push(words);
    }
    setAnswer({ ...empty, team: change, teamKept: !!said && use !== said, added, already: sure.filter((site) => selected.includes(site.id)), ask: found.matches.filter((m) => !m.sure), notReady, unknown });
  });
  if (!speech.supported) return null;
  const close = (spoken: string) => setAnswer((old) => old && { ...old, ask: old.ask.filter((m) => m.spoken !== spoken) });
  const pick = (spoken: string, site: Site) => {
    const has = selected.includes(site.id);
    if (!has) onAdd(site);
    setAnswer((old) => old && { ...old, [has ? "already" : "added"]: [...old[has ? "already" : "added"], site] });
    close(spoken);
  };
  return (
    <div ref={box} className="ob-voice" role="group" aria-label="Select sites by voice">
      <Button variant={speech.listening ? "primary" : "secondary"} aria-pressed={speech.listening} disabled={disabled}
        onClick={() => { if (speech.listening) speech.stop(); else { setAnswer(undefined); speech.start(); } }}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
        {speech.listening ? "Stop listening" : "Speak site names"}
      </Button>
      {speech.listening && <p className="ob-voice__live">{speech.live || "Listening… say the site names or IPO numbers."}</p>}
      <div className="ob-voice__answer" role="status">
        {speech.problem && <p className="form-error">{speech.problem}</p>}
        {answer && <>
          <p className="ob-voice__heard">Heard: “{answer.heard}”</p>
          {answer.needsTeam && <p className="form-error">Choose the Operations team first, or say “central team” or “south team” with the sites.</p>}
          {answer.team && <p>Team: <strong>{answer.team === "central" ? "Central Operations" : "South Operations"}</strong></p>}
          {answer.teamKept && <p>The Operations team was not changed.</p>}
          {!!answer.added.length && <p>Selected: <strong>{answer.added.map(label).join(", ")}</strong></p>}
          {!!answer.already.length && <p>Already selected: {answer.already.map(label).join(", ")}</p>}
          {!!answer.notReady.length && <p>Cannot be added to this batch: {answer.notReady.map(label).join(", ")}</p>}
          {!!answer.unknown.length && <p>Not found: {answer.unknown.map((words) => `“${words}”`).join(", ")}</p>}
        </>}
      </div>
      {answer?.ask.map((question) => (
        <div key={question.spoken} className="ob-voice__ask" role="group" aria-label={`Which site is “${question.spoken}”?`}>
          {question.sites.length > most
            ? <p>{question.sites.length} sites match “{question.spoken}”. Say more of the name, or the IPO and order number.</p>
            : <><p>Which site is “{question.spoken}”?</p><div className="ob-voice__choices">
              {question.sites.map((site) => <Button key={site.id} variant="secondary" disabled={disabled} onClick={() => pick(question.spoken, site)}>{label(site)}</Button>)}
              <Button onClick={() => close(question.spoken)}>None of these</Button>
            </div></>}
        </div>
      ))}
    </div>
  );
}
