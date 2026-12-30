import type { Metadata } from "next";
import ExcerptPlayer from "./excerpt-player";

const title = "Tally’s Corner — Lovers and Exploiters | Azalea Labs";
const description =
  "Listen to a 44-second excerpt from Elliot Liebow’s Tally’s Corner. Follow the narrator and two dialogue voices in the synchronized transcript.";
const path = "/demo/tallys-corner/excerpt";
const cover = "/sample-covers/tallys-corner.jpg";

export const metadata: Metadata = {
  title,
  description,
  robots: { index: false, follow: false },
  alternates: { canonical: path },
  openGraph: {
    title,
    description,
    url: path,
    siteName: "Azalea Labs",
    images: [{ url: cover, width: 720, height: 720, alt: "Tally’s Corner by Elliot Liebow" }],
  },
  twitter: { card: "summary", title, description, images: [cover] },
};

export default function ExcerptPage() {
  return <ExcerptPlayer cover={cover} />;
}
