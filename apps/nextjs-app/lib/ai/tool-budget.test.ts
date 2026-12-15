import { describe, expect, test } from "bun:test";
import type { JSONValue, ModelMessage } from "ai";
import { fitToolResults, shrinkJson } from "./tool-budget";

const size = (value: unknown) => JSON.stringify(value).length;

const row = (i: number) => ({
  id: `${i}`.padStart(32, "0"),
  name: `Title ${i}`,
  overview: "x".repeat(400),
});
const listOf = (n: number) => ({
  items: Array.from({ length: n }, (_, i) => row(i)),
  message: `Found ${n} items`,
});

function toolMessage(id: string, value: JSONValue): ModelMessage {
  return {
    role: "tool",
    content: [
      {
        type: "tool-result",
        toolCallId: id,
        toolName: "searchItems",
        output: { type: "json", value },
      },
    ],
  };
}

function outputs(messages: ModelMessage[]): unknown[] {
  return messages.flatMap((m) =>
    m.role === "tool"
      ? m.content.map((p) => (p.type === "tool-result" ? p.output.value : null))
      : [],
  );
}

describe("tool results held to a budget", () => {
  test("a result that fits is left alone", () => {
    const value = listOf(3);
    expect(shrinkJson(value, 10_000)).toEqual(value);
  });

  test("a long list keeps what fits and says how many were left out", () => {
    const shrunk = shrinkJson(listOf(500), 20_000);
    expect(size(shrunk)).toBeLessThanOrEqual(20_000);
    if (
      shrunk === null ||
      typeof shrunk !== "object" ||
      Array.isArray(shrunk)
    ) {
      throw new Error("expected an object");
    }
    const kept = shrunk.items;
    expect(Array.isArray(kept) && kept.length > 10).toBe(true);
    expect(String(shrunk.truncated)).toContain("of 500 items");
    expect(shrunk.message).toBe("Found 500 items");
  });

  test("the 2026-12-15 chat: 830k characters of results fit again", () => {
    // Its tool results, by size: name searches for single vowels, 100 and
    // 500 history rows, then the twelve synopses that tipped it over.
    const sizes = [50, 140, 55, 50, 50, 50, 50, 50, 100, 100, 100, 100, 100];
    const messages: ModelMessage[] = [
      { role: "user", content: "what shows have I not watched end cleanly?" },
      ...sizes.map((n, i) => toolMessage(`call-${i}`, listOf(n))),
      toolMessage("history-500", listOf(700)),
    ];
    const before = outputs(messages).reduce<number>((t, v) => t + size(v), 0);
    expect(before).toBeGreaterThan(800_000);

    const fitted = fitToolResults(messages, {
      perResult: 40_000,
      total: 240_000,
    });
    const after = outputs(fitted).map(size);
    expect(after.every((n) => n <= 40_000)).toBe(true);
    expect(after.reduce((t, n) => t + n, 0)).toBeLessThanOrEqual(240_000);
    // The oldest go first: the latest result is still there, cut, not dropped.
    expect(JSON.stringify(outputs(fitted).at(-1))).toContain("truncated");
    expect(JSON.stringify(outputs(fitted)[0])).toContain("omitted");
  });

  test("messages other than tool results pass through untouched", () => {
    const user: ModelMessage = { role: "user", content: "hi" };
    expect(fitToolResults([user])).toEqual([user]);
  });
});
