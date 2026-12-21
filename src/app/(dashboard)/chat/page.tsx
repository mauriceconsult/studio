import type { Metadata } from "next";
import { ChatInterface } from "@/features/chat/components/chat-interface";

export const metadata: Metadata = { title: "Max AI Chat" };

export default function ChatPage() {
  return <ChatInterface />;
}
