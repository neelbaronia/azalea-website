import type { VoiceRole } from "../voices";

// Ash v13, 02:59.35–03:43.00. Onsets in seconds from the clipped MP3.
// The opening line omits “(tape-recorded)” in this performance.
export const duration = 43.677;

interface Cue {
  start: number;
  voice: VoiceRole;
  text: string;
}

export const paragraphs: Cue[][] = [
  [
    { start: 0, voice: "narrator", text: "The following exchange took place in Richard’s apartment" },
    { start: 3.34, voice: "narrator", text: "among Wesley, Richard, and Richard’s twenty-two-year-old half-sister Thelma," },
    { start: 8.6, voice: "narrator", text: "who was visiting from New York." },
  ],
  [
    { start: 11.45, voice: "male", text: "“From now on, if a girl ain’t got money and a car, I’m not talking to her.”" },
  ],
  [
    { start: 17.89, voice: "female", text: "“But you don’t find very many of those girls.”" },
  ],
  [
    { start: 21.98, voice: "male", text: "“My buddy next door, he’s got one." },
    { start: 24.06, voice: "male", text: "She’s got a ’58 Mercury and I hear she’s got a whole lot of money.”" },
  ],
  [
    { start: 29.6, voice: "female", text: "“How old is she?”" },
  ],
  [
    { start: 32.03, voice: "male", text: "“I don’t know how old she is, but she sure parks that Mercury in front of that door.”" },
  ],
  [
    { start: 38.39, voice: "male", text: "“She could be sixty if she give me some of that money." },
    { start: 41.8, voice: "male", text: "Let me drive that new car.”" },
  ],
];

const latestFirst = paragraphs.flat().reverse();

export function cueAt(seconds: number) {
  return latestFirst.find((cue) => cue.start <= seconds) ?? paragraphs[0][0];
}
