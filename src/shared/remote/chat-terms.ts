export const vocabulary = new Map(
  "NexusCode Codex Claude Gemini OpenRouter Soniox Jev Qwen Grok DeepSeek Whisper AssemblyAI TypeSafe OpenAI Anthropic ChatGPT GraphQL gRPC WebSocket WebRTC OAuth PKCE JWT CORS HTTP HTTPS JSON YAML HTML CSS SQL REST SDK CLI API RPC MCP LLM GPU CPU RAM DNS CDN TLS SSH SQLite PostgreSQL MySQL Redis MongoDB DynamoDB Cloudflare Wrangler Supabase Firebase GitHub GitLab Docker Kubernetes Linux Windows Android macOS iOS Swift SwiftUI Kotlin TypeScript JavaScript Python Rust Java React Expo Node.js Next.js Bun Vite Vitest Jest Tailwind Prisma Xcode TestFlight AppStore Hermes Gradle Flutter Dart Zigbee WebGL Markdown Mermaid Playwright Chromium Safari WebKit Electron Tauri Vercel Sentry Postgres Figma Nginx Caddy FastAPI Fastlane Vue Svelte Slack Dockerfile Git npm pnpm Homebrew VSCode JSONL WAV PCM STT TTS"
    .split(" ")
    .concat([
      "React Native",
      "Visual Studio Code",
      "VS Code",
      "TypeSafe Jev",
      "Gemini Decision 2",
      "DeepSeek Flash",
      "Jev 1.16",
    ])
    .map((term) => [term.toLowerCase(), term]),
);

export const MAX_CHAT_TERMS = 12;
