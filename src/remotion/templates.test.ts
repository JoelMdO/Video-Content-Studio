import { describe, expect, it } from "vitest";
import { defaultFields, parseFields } from "./templates";

describe("template fields", () => {
  const shot = { onScreenText: "70% of slots are booked", visual: "A busy departure board. People wait below." };

  it("R8: fills default fields from the shot's on-screen text, or its visual when there is none", () => {
    expect(defaultFields("title-card", shot)).toEqual({ title: "70% of slots are booked", subtitle: "A busy departure board." });
    expect(defaultFields("title-card", { onScreenText: "", visual: shot.visual }).title).toBe("A busy departure board.");
    expect(defaultFields("stat", shot)).toMatchObject({ value: "70%", label: "of slots are booked" });
    expect(defaultFields("stat", { onScreenText: "No numbers", visual: "v." })).toMatchObject({ value: "No numbers", label: "v." });
    expect(defaultFields("list", { onScreenText: "Slots, PPR, IFR", visual: "" }).items).toBe("Slots\nPPR\nIFR");
    expect(defaultFields("list", { onScreenText: "", visual: "One thing." }).items).toBe("One thing.");
    expect(defaultFields("quote", { onScreenText: "", visual: "x".repeat(500) }).quote).toHaveLength(300);
  });

  it("R8: refuses unknown templates, missing required fields and lists over 6 items", () => {
    expect(() => parseFields("spin", {})).toThrow(/Unknown template/);
    expect(() => parseFields("title-card", { title: " " })).toThrow(/title/);
    expect(() => parseFields("list", { items: "1\n2\n3\n4\n5\n6\n7" })).toThrow(/at most 6/);
    expect(parseFields("list", { items: "a\n\n b " }).items).toEqual(["a", "b"]);
    expect(parseFields("stat", { value: "5", label: "x" })).toEqual({ value: "5", label: "x", context: "" });
  });
});
