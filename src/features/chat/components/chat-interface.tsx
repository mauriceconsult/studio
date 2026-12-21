"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { ArrowUp, LoaderCircle, Square } from "lucide-react";
import {
  MAX_CHAT_MESSAGE_CHARS,
  MAX_CHAT_MESSAGES,
} from "@/lib/chat/constants";

type Message = {
  role: "user" | "assistant";
  content: string;
};

type ApiError = { code?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function streamText(value: unknown): string {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return "";
  for (const key of ["delta", "text", "content", "token"]) {
    if (typeof value[key] === "string") return value[key];
  }
  return "";
}

export function ChatInterface() {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [billingPrompt, setBillingPrompt] = useState<
    "no_subscription" | "insufficient_credit" | null
  >(null);
  const controllerRef = useRef<AbortController | null>(null);

  function appendAssistantText(text: string) {
    if (!text) return;
    setMessages((current) => {
      const last = current[current.length - 1];
      if (last?.role !== "assistant") return current;
      return [
        ...current.slice(0, -1),
        { ...last, content: last.content + text },
      ];
    });
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const content = input.trim();
    if (!content || streaming) return;

    const history = [
      ...messages.filter((message) => message.content.length > 0),
      { role: "user" as const, content },
    ].slice(-MAX_CHAT_MESSAGES);
    setMessages([...history, { role: "assistant", content: "" }]);
    setInput("");
    setStreaming(true);
    setStreamError(null);
    setBillingPrompt(null);

    const controller = new AbortController();
    controllerRef.current = controller;

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const error = (await response.json().catch(() => null)) as ApiError | null;
        if (
          error?.code === "no_subscription" ||
          error?.code === "insufficient_credit"
        ) {
          setMessages(history);
          setBillingPrompt(error.code);
          return;
        }
        setMessages(history);
        setStreamError(
          error?.code === "rate_limited"
            ? "You’re sending messages too quickly. Please wait a moment and try again."
            : "Chat could not start. Please try again.",
        );
        return;
      }

      if (!response.body) {
        setMessages(history);
        setStreamError("Chat returned no response stream.");
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      const consumeEvent = (block: string) => {
        let eventType = "message";
        const data: string[] = [];
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("event:")) {
            eventType = line.slice(6).trim();
          } else if (line.startsWith("data:")) {
            data.push(line.slice(5).trimStart());
          }
        }
        if (data.length === 0) return;

        const rawData = data.join("\n");
        let parsed: unknown = rawData;
        try {
          parsed = JSON.parse(rawData) as unknown;
        } catch {
          // Plain-text SSE data is also supported.
        }
        if (
          eventType === "error" ||
          (isRecord(parsed) && parsed.type === "error")
        ) {
          setStreamError(
            isRecord(parsed) && typeof parsed.message === "string"
              ? parsed.message
              : "The chat stream was interrupted.",
          );
          return;
        }
        appendAssistantText(streamText(parsed));
      };

      while (true) {
        const { done, value } = await reader.read();
        buffer += decoder.decode(value, { stream: !done });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? "";
        for (const block of blocks) consumeEvent(block);
        if (done) {
          if (buffer.trim()) consumeEvent(buffer);
          break;
        }
      }
    } catch (error) {
      setMessages(history);
      if (!(error instanceof DOMException && error.name === "AbortError")) {
        setStreamError("The chat stream failed. Please try again.");
      }
    } finally {
      controllerRef.current = null;
      setStreaming(false);
    }
  }

  function stop() {
    controllerRef.current?.abort();
  }

  return (
    <main className="mx-auto flex min-h-0 w-full max-w-4xl flex-1 flex-col gap-6 overflow-y-auto px-4 py-8 lg:px-8">
      <header>
        <h1 className="text-2xl font-semibold">Max AI Chat</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Ask about Studio workflows and your active organization&apos;s recent
          projects.
        </p>
      </header>

      <section
        aria-live="polite"
        aria-label="Chat messages"
        className="flex-1 space-y-4"
      >
        {messages.length === 0 ? (
          <div className="rounded-xl border bg-card p-5">
            <p className="mb-3 text-sm font-medium">Try asking</p>
            <div className="flex flex-wrap gap-2">
              {[
                "How can I turn lyrics into a music video?",
                "Summarize our recent text projects",
              ].map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => setInput(prompt)}
                  className="rounded-full border px-3 py-2 text-left text-sm hover:bg-muted"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        {messages.map((message, index) => (
          <article
            key={`${index}-${message.role}`}
            className={`max-w-[90%] whitespace-pre-wrap rounded-2xl px-4 py-3 text-sm ${
              message.role === "user"
                ? "ml-auto bg-primary text-primary-foreground"
                : "mr-auto border bg-card"
            }`}
          >
            {message.content ||
              (streaming && index === messages.length - 1 ? (
                <LoaderCircle className="size-4 animate-spin" aria-label="Thinking" />
              ) : null)}
          </article>
        ))}
      </section>

      {billingPrompt === "no_subscription" ? (
        <aside className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">An active organization subscription is required.</p>
          <p className="mt-1">
            Open billing and choose MTN Mobile Money to start the existing MoMo
            checkout.
          </p>
          <Link className="mt-3 inline-block font-medium underline" href="/billing">
            Open organization billing
          </Link>
        </aside>
      ) : null}
      {billingPrompt === "insufficient_credit" ? (
        <aside className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
          <p className="font-medium">Your chat credit is insufficient.</p>
          <p className="mt-1">
            Add funds to your organization wallet using the existing mobile-money
            top-up flow.
          </p>
          <Link className="mt-3 inline-block font-medium underline" href="/wallet">
            Top up organization wallet
          </Link>
        </aside>
      ) : null}
      {streamError ? (
        <p role="alert" className="rounded-lg bg-destructive/10 p-3 text-sm text-destructive">
          {streamError}
        </p>
      ) : null}

      <form onSubmit={submit} className="rounded-xl border bg-card p-3">
        <label className="sr-only" htmlFor="chat-message">
          Message Max AI
        </label>
        <textarea
          id="chat-message"
          value={input}
          maxLength={MAX_CHAT_MESSAGE_CHARS}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Ask Max AI…"
          rows={3}
          disabled={streaming}
          className="w-full resize-y bg-transparent p-2 text-sm outline-none disabled:opacity-60"
        />
        <div className="flex items-center justify-between border-t pt-2">
          <span className="text-xs text-muted-foreground">
            {input.length}/{MAX_CHAT_MESSAGE_CHARS}
          </span>
          {streaming ? (
            <button
              type="button"
              onClick={stop}
              className="inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
            >
              <Square className="size-3.5" />
              Stop
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim()}
              className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50"
            >
              Send
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </form>
    </main>
  );
}
