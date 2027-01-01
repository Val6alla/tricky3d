// Calls to Rust. Its messages arrive with their values apart (src-tauri/src/texts.rs): {"text": "{n} holes closed",
// "values": {"n": 12}}. Each becomes a text in the chosen language here, so the rest of the window only sees strings.
import { invoke as call, type InvokeArgs } from "@tauri-apps/api/core";
import { tm, type Message } from "./texts";

const isMessage = (value: object): value is Message => {
  const { text, values } = value as Partial<Message>;
  return typeof text === "string" && typeof values === "object" && values !== null;
};

/** The reply with every message in it as a text. */
export function readTexts(reply: unknown): unknown {
  if (typeof reply !== "object" || reply === null || reply instanceof ArrayBuffer || ArrayBuffer.isView(reply)) return reply;
  if (isMessage(reply)) return tm(reply);
  const at = reply as Record<string, unknown>;
  for (const key in at) {
    const value = at[key];
    if (typeof value === "object" && value !== null) at[key] = readTexts(value);
  }
  return reply;
}

export async function invoke<T>(command: string, args?: InvokeArgs, options?: Parameters<typeof call>[2]): Promise<T> {
  try {
    const reply = options === undefined ? (args === undefined ? call<T>(command) : call<T>(command, args)) : call<T>(command, args, options);
    return readTexts(await reply) as T;
  } catch (e) {
    throw readTexts(e);
  }
}
