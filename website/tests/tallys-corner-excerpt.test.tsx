// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ExcerptPage from "@/app/demo/tallys-corner/excerpt/page";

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
