import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, devices } from "@playwright/test";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const studioUrl = "http://127.0.0.1:3210";

export default defineConfig({
  testDir: "./tests",
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], browserName: "chromium" } },
  ],
  use: { baseURL: studioUrl },
  webServer: {
    command: `node "${path.join(root, "node_modules", "next", "dist", "bin", "next")}" dev --hostname 127.0.0.1 --port 3210`,
    cwd: root,
    url: studioUrl,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...process.env, MAXINTEL_API_URL: "http://127.0.0.1:3211" },
  },
});
