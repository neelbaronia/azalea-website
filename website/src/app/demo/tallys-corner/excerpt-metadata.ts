import type { Metadata } from "next";

export const cover = "/sample-covers/tallys-corner.jpg";

export function excerptMetadata(chapter: string, path: string, description: string): Metadata {
  const title = `Tally’s Corner — ${chapter} | Azalea Labs`;
  return {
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
}
