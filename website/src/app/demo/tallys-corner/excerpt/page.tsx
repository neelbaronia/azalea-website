import { excerptMetadata } from "../excerpt-metadata";
import ExcerptPlayer from "../excerpt-player";
import peaks from "./peaks.json";
import { duration, paragraphs } from "./transcript";

const chapter = "Lovers and Exploiters";

export const metadata = excerptMetadata(
  chapter,
  "/demo/tallys-corner/excerpt",
  "Listen to a 44-second excerpt from Elliot Liebow’s Tally’s Corner. Follow the narrator and two dialogue voices in the synchronized transcript.",
);

export default function ExcerptPage() {
  return (
    <ExcerptPlayer
      chapter={chapter}
      src="/demo-data/tallys-corner-excerpt.mp3"
      duration={duration}
      paragraphs={paragraphs}
      peaks={peaks}
    />
  );
}
