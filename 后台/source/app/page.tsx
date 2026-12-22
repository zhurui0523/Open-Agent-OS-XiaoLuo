import type { Metadata } from "next";
import { AppShell } from "./components/app-shell";
import { ensureOutboxConsumer } from "./lib/outbox-consumer";

export const metadata: Metadata = {
  title: "open AI agent OS",
  description: "open AI agent OS——以意图驱动的 AI 工作台",
};

export default function Home() {
  ensureOutboxConsumer();
  return <AppShell />;
}
