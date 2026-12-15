import type { JSONValue, ModelMessage, ToolResultPart } from "ai";

/**
 * How much tool output one chat step may send the model, in characters of
 * JSON. Tool results are id-heavy JSON, about 3 characters a token, so the
 * total stays near 80k tokens: inside every chat model's window with room for
 * the system prompt, the conversation and the answer. Without a cap one
 * question ("which shows I haven't watched end cleanly?") listed the library
 * letter by letter and sent 310k tokens to a 262k model.
 */
export const CHAT_TOOL_BUDGET = { perResult: 40_000, total: 240_000 };

type Budget = { perResult: number; total: number };
type ToolOutput = ToolResultPart["output"];

const size = (value: unknown) => JSON.stringify(value)?.length ?? 0;

/**
 * A JSON tool result cut to about maxChars: its longest lists keep the
 * elements that fit, and say how many were left out, so the model knows the
 * answer is partial and can narrow its request.
 */
export function shrinkJson(value: JSONValue, maxChars: number): JSONValue {
  if (size(value) <= maxChars) return value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    const text = JSON.stringify(value);
    return `${text.slice(0, Math.max(0, maxChars - 40))}... [cut to fit]`;
  }

  const result: { [key: string]: JSONValue } = { ...value };
  const lists = Object.entries(result)
    .filter((entry): entry is [string, JSONValue[]] => Array.isArray(entry[1]))
    .sort((a, b) => size(b[1]) - size(a[1]));

  for (const [key, list] of lists) {
    if (size(result) <= maxChars) break;
    const note = (kept: number) =>
      `Showing ${kept} of ${list.length} ${key}: the rest did not fit. Ask for fewer (a filter or a smaller limit) to see others.`;
    let low = 0;
    let high = list.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const trial = {
        ...result,
        [key]: list.slice(0, mid),
        truncated: note(mid),
      };
      if (size(trial) <= maxChars) low = mid;
      else high = mid - 1;
    }
    result[key] = list.slice(0, low);
    result.truncated = note(low);
  }

  if (size(result) <= maxChars) return result;
  const text = JSON.stringify(result);
  return `${text.slice(0, Math.max(0, maxChars - 40))}... [cut to fit]`;
}

function shrinkOutput(output: ToolOutput, maxChars: number): ToolOutput {
  switch (output.type) {
    case "json":
    case "error-json":
      return { ...output, value: shrinkJson(output.value, maxChars) };
    case "text":
    case "error-text":
      return output.value.length <= maxChars
        ? output
        : {
            ...output,
            value: `${output.value.slice(0, maxChars - 20)}... [cut to fit]`,
          };
    default:
      return output;
  }
}

const dropped = (chars: number): ToolOutput => ({
  type: "json",
  value: {
    omitted: `This earlier result (${chars} characters) was dropped to fit the model's context. Call the tool again, with a narrower request, if you still need it.`,
  },
});

/**
 * The messages for the next chat step with tool results held to the budget:
 * each result cut to perResult, then the oldest dropped until all of them
 * fit in total. Runs before every step, so it also bounds the results a
 * long conversation carries over from earlier questions.
 */
export function fitToolResults(
  messages: ModelMessage[],
  budget: Budget = CHAT_TOOL_BUDGET,
): ModelMessage[] {
  const fitted = messages.map((message): ModelMessage => {
    if (message.role !== "tool") return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "tool-result"
          ? { ...part, output: shrinkOutput(part.output, budget.perResult) }
          : part,
      ),
    };
  });

  let total = 0;
  for (const message of fitted) {
    if (message.role !== "tool") continue;
    for (const part of message.content) total += size(part.output);
  }
  if (total <= budget.total) return fitted;

  return fitted.map((message): ModelMessage => {
    if (message.role !== "tool" || total <= budget.total) return message;
    return {
      ...message,
      content: message.content.map((part) => {
        if (total <= budget.total) return part;
        const chars = size(part.output);
        const stub = dropped(chars);
        total -= chars - size(stub);
        return { ...part, output: stub };
      }),
    };
  });
}
