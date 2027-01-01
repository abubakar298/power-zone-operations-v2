import { useEffect, useRef, useState } from "react";

/** The browser's own voice typing (Chrome, Edge, Safari). Not in TypeScript's library, so only what is used is named. */
type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  start(): void; stop(): void; abort(): void;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
};
type Maker = new () => Recognition;
const maker = (): Maker | undefined => {
  if (typeof window === "undefined") return undefined;
  const known = window as unknown as { SpeechRecognition?: Maker; webkitSpeechRecognition?: Maker };
  return known.SpeechRecognition ?? known.webkitSpeechRecognition;
};
const problems: Record<string, string> = {
  "not-allowed": "The microphone is blocked. Allow it for this site in your browser, then try again.",
  "service-not-allowed": "Voice typing is turned off in this browser.",
  "audio-capture": "No microphone was found.",
  network: "Voice typing needs an internet connection. Try again.",
  "language-not-supported": "This browser does not support voice typing in English.",
};
/** Pakistani English first; the next one is tried only when the browser does not know it. */
const languages = ["en-PK", "en-IN", "en-US"];
const firstWait = 8000, pause = 4000;

/** Listens until the person stops it or is quiet for a few seconds, then hands over everything heard, once. */
export function useSpeech(onHeard: (text: string) => void) {
  const [listening, setListening] = useState(false), [live, setLive] = useState(""), [problem, setProblem] = useState("");
  const current = useRef<Recognition | undefined>(undefined), handler = useRef(onHeard);
  handler.current = onHeard;
  useEffect(() => () => { const open = current.current; current.current = undefined; open?.abort(); }, []);

  function listen(language = 0) {
    const Make = maker();
    if (!Make) return;
    const recognition = new Make();
    let text = "", failed = "", timer: ReturnType<typeof setTimeout>;
    const wait = (time: number) => { clearTimeout(timer); timer = setTimeout(() => recognition.stop(), time); };
    recognition.lang = languages[language]; recognition.continuous = true; recognition.interimResults = true;
    recognition.onresult = (event) => {
      // Separate phrases are separate names, so a pause counts as a comma.
      text = Array.from(event.results, (result) => result[0].transcript.trim()).filter(Boolean).join(", ");
      setLive(text); wait(pause);
    };
    recognition.onerror = (event) => { failed = event.error; };
    recognition.onend = () => {
      clearTimeout(timer);
      if (current.current !== recognition) return;
      current.current = undefined;
      if (failed === "language-not-supported" && languages[language + 1]) { listen(language + 1); return; }
      setListening(false); setLive("");
      if (text) handler.current(text);
      else setProblem(problems[failed] ?? "Nothing was heard. Try again.");
    };
    current.current = recognition;
    setProblem(""); setLive(""); setListening(true);
    try { recognition.start(); wait(firstWait); }
    catch { current.current = undefined; setListening(false); setProblem("The microphone could not start. Try again."); }
  }
  return { supported: !!maker(), listening, live, problem, start: () => { if (!current.current) listen(); }, stop: () => current.current?.stop() };
}
