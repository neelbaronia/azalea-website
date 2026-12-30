// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ExcerptPage from "@/app/demo/tallys-corner/excerpt/page";
import MenAndJobsPage from "@/app/demo/tallys-corner/men-and-jobs/page";
import { duration, paragraphs } from "@/app/demo/tallys-corner/men-and-jobs/transcript";

afterEach(cleanup);

it("plays only the standalone clip and follows voice changes in both directions", () => {
  const { container } = render(<ExcerptPage />);
  const audio = container.querySelector("audio")!;
  expect(audio.getAttribute("src")).toBe("/demo-data/tallys-corner-excerpt.mp3");
  const active = () => container.querySelector('[aria-current="true"]');
  for (const [time, voice] of [[1, "narrator"], [12, "male"], [18, "female"], [23, "male"], [30, "female"], [42, "male"], [4, "narrator"]] as const) {
    audio.currentTime = time;
    fireEvent.timeUpdate(audio);
    expect(active()?.getAttribute("data-voice")).toBe(voice);
  }
  fireEvent.ended(audio);
  expect(active()).toBeNull();

  const play = vi.spyOn(audio, "play").mockResolvedValue(undefined);
  fireEvent.click(screen.getByRole("button", { name: "Replay" }));
  expect(audio.currentTime).toBe(0);
  fireEvent.click(screen.getByText("“How old is she?”"));
  expect(audio.currentTime).toBeCloseTo(29.52);
  expect(active()?.textContent).toBe("“How old is she?”");
  expect(play).toHaveBeenCalledTimes(2);
});

it("times the Men and Jobs transcript against the five-minute clip and jumps to Tally", () => {
  const { container } = render(<MenAndJobsPage />);
  const audio = container.querySelector("audio")!;
  expect(audio.getAttribute("src")).toBe("/demo-data/tallys-corner-men-and-jobs.mp3");
  expect(screen.getByText("4:59")).toBeTruthy();
  expect(screen.queryByText("Female dialogue")).toBeNull();
  const active = () => container.querySelector('[aria-current="true"]');
  const play = vi.spyOn(audio, "play").mockResolvedValue(undefined);
  fireEvent.click(screen.getByRole("button", { name: /Jump to dialogue · 1:29/ }));
  expect(play).toHaveBeenCalledOnce();
  expect(audio.currentTime).toBeCloseTo(88.69);
  expect(active()?.textContent).toMatch(/You know that boy/);
  expect(active()?.getAttribute("aria-label")).toMatch(/^Tally\./);

  const cues = paragraphs.flat();
  for (const [index, cue] of cues.entries()) {
    expect(cue.start).toBeLessThan(cues[index + 1]?.start ?? duration);
    audio.currentTime = cue.start + 0.1;
    fireEvent.timeUpdate(audio);
    expect(active()?.textContent).toBe(cue.text);
    expect(active()?.getAttribute("data-voice")).toBe(cue.voice);
  }
  expect(active()?.textContent).toMatch(/than it does today/);
  fireEvent.ended(audio);
  expect(active()).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Replay" }));
  expect(audio.currentTime).toBe(0);
});
