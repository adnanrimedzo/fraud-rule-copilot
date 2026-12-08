// npm start: serves the built web UI and POST /api/chat, which streams one agent run as SSE.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import type { Model } from "@openai/agents";
import { runAgent } from "./agent.ts";
import { encodeEvent } from "./sse.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

const readBody = async (req: IncomingMessage): Promise<string> => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

const handle = (options: { model: string | Model; staticDir: string }) =>
  async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "POST" && url.pathname === "/api/chat") {
      let prompt: unknown;
      try {
        prompt = (JSON.parse(await readBody(req)) as { prompt?: unknown }).prompt;
      } catch {
        prompt = undefined;
      }
      if (typeof prompt !== "string" || !prompt.trim()) {
        res.writeHead(400, { "content-type": "application/json" }).end('{"error":"body must be {\\"prompt\\": \\"...\\"}"}');
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
      // Stop the run (and its model calls) if the browser goes away.
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      try {
        for await (const event of runAgent(prompt, { model: options.model, signal: abort.signal })) {
          res.write(encodeEvent(event));
        }
      } catch (error) {
        // The browser left: nobody to tell, and the run was stopped on purpose.
        if (abort.signal.aborted) return;
        // Shown in the chat as the answer; also logged, so a failure is never silent.
        const message = error instanceof Error ? error.message : String(error);
        console.error(`agent run failed: ${message}`);
        res.write(encodeEvent({ type: "error", message }));
      }
      res.end();
      return;
    }

    if (req.method === "GET") {
      const root = resolve(options.staticDir);
      if (!existsSync(join(root, "index.html"))) {
        res.writeHead(503, { "content-type": "text/plain" }).end("The web UI is not built. Run npm run build, or npm start.");
        return;
      }
      const file = resolve(root, `.${url.pathname === "/" ? "/index.html" : url.pathname}`);
      if (!file.startsWith(root + sep) || !statSync(file, { throwIfNoEntry: false })?.isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" }).end(readFileSync(file));
      return;
    }

    res.writeHead(405).end();
  };

// Any unexpected exception becomes a logged 500 for that request; it never takes the server down.
export const createAppServer = (options: { model: string | Model; staticDir: string }) => {
  const handler = handle(options);
  return createServer((req, res) => {
    handler(req, res).catch((error: unknown) => {
      console.error(`request failed: ${req.method} ${req.url}: ${error instanceof Error ? error.message : String(error)}`);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
};

if (import.meta.filename === process.argv[1]) {
  const model = process.env.OPENAI_MODEL;
  if (!model) {
    console.log("OPENAI_MODEL is not set. Copy .env.example to .env and set OPENAI_API_KEY and OPENAI_MODEL.");
    process.exitCode = 1;
  } else {
    const port = Number(process.env.PORT ?? 3000);
    createAppServer({ model, staticDir: "web/dist" }).listen(port, () =>
      console.log(`Fraud-rule copilot on http://localhost:${port} (model ${model})`),
    );
  }
}
