import { excerptMetadata } from "../excerpt-metadata";
import ExcerptPlayer from "../excerpt-player";
import peaks from "./peaks.json";
import { duration, paragraphs } from "./transcript";

const chapter = "Men and Jobs";

export const metadata = excerptMetadata(
  chapter,
  "/demo/tallys-corner/men-and-jobs",
  "Listen to five minutes from Elliot Liebow’s Tally’s Corner. Follow along as Tally talks about his work as a cement finisher and what it means to be respected.",
);

export default function MenAndJobsPage() {
  return (
    <ExcerptPlayer
      chapter={chapter}
      src="/demo-data/tallys-corner-men-and-jobs.mp3"
      duration={duration}
      paragraphs={paragraphs}
      peaks={peaks}
      dialogueName="Tally"
    />
  );
}
