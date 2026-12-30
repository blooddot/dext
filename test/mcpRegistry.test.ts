import { verify } from "../src/app/operations/api/verify.js";
import type { OperationCall } from "../src/app/codeOperations.js";
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { name, version, dext } from "../package.json";
import { HttpMcpTransport, McpToolRegistry, StdioMcpTransport, authDiagnostic, mcpCredentialKind, mcpRequestUrl, redactedMcpUrl, redactedUrlQuery, type McpFetch, type McpTransport } from "../src/features/mcp/host/mcpRegistry.js";

function jsonResponse(value: unknown, sessionId?: string): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: {
      "content-type": "application/json",
      ...(sessionId ? { "mcp-session-id": sessionId } : {})
    }
  });
}

function requestMessage(init: RequestInit | undefined): Record<string, unknown> {
  if (typeof init?.body !== "string") throw new Error("Expected a JSON request body.");
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("McpToolRegistry", () => {
  it("validates configured servers before registering tools", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    expect(registry.setServers([{ name: "bad name", transport: "stdio", command: "mock" }]))
      .toEqual(["MCP server names must use letters, numbers, dots, underscores, or hyphens."]);
    expect(registry.setTools([{ server: "missing", tool: "read" }]))
      .toEqual(["MCP tool 'missing.read' references unknown server 'missing'."]);
  });

  it("calls a registered tool through an injected transport and preserves structured content", async () => {
    const calls: Array<{ server: string; tool: string; argumentsValue: Record<string, unknown> }> = [];
    const transport: McpTransport = {
      call: async (server, tool, argumentsValue) => {
        calls.push({ server: server.name, tool, argumentsValue });
        return {
          content: "document loaded",
          structuredContent: { uri: "file:///workspace/readme.md", content: "# Readme" }
        };
      }
    };
    const registry = new McpToolRegistry(transport);
    expect(registry.setServers([{ name: "docs", transport: "stdio", command: "fake-mcp" }])).toEqual([]);
    expect(registry.setTools([{ server: "docs", tool: "read", description: "Read a document" }])).toEqual([]);

    await expect(registry.call("docs.read", { uri: "readme.md" }))
      .resolves.toEqual({
        kind: "mcpRaw",
        server: "docs",
        tool: "read",
        content: "document loaded",
        structured: { uri: "file:///workspace/readme.md", content: "# Readme" }
      });
    expect(calls).toEqual([{ server: "docs", tool: "read", argumentsValue: { uri: "readme.md" } }]);
  });

  it("rejects unknown canonical tool names before opening a transport", async () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    registry.setServers([{ name: "docs", transport: "stdio", command: "fake-mcp" }]);
    registry.setTools([{ server: "docs", tool: "read" }]);
    await expect(registry.call("docs.missing", {})).rejects.toThrow("not registered");
  });

  it("uses the configured canonical name as an exact lookup key without splitting it", async () => {
    const calls: Array<{ server: string; tool: string; argumentsValue: Record<string, unknown> }> = [];
    const registry = new McpToolRegistry({
      call: async (server, tool, argumentsValue) => {
        calls.push({ server: server.name, tool, argumentsValue });
        return {};
      }
    });
    registry.setServers([{ name: "docs.read", transport: "stdio", command: "fake-mcp" }]);
    registry.setTools([{ server: "docs.read", tool: "file" }]);

    await expect(registry.call("docs.read.file", { path: "README.md" })).resolves.toEqual({
      kind: "mcpRaw",
      server: "docs.read",
      tool: "file"
    });
    expect(calls).toEqual([{ server: "docs.read", tool: "file", argumentsValue: { path: "README.md" } }]);
  });

  it("reports collisions between distinct configured pairs with the same canonical name", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    registry.setServers([
      { name: "docs", transport: "stdio", command: "docs-mcp" },
      { name: "docs.read", transport: "stdio", command: "read-mcp" }
    ]);

    expect(registry.setTools([
      { server: "docs", tool: "read.file" },
      { server: "docs.read", tool: "file" }
    ])).toEqual(["MCP tool name 'docs.read.file' collides between server 'docs' tool 'read.file' and server 'docs.read' tool 'file'."]);
  });

  it("accepts HTTPS and loopback HTTP servers but rejects credential-bearing or unsafe HTTP configuration", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    expect(registry.setServers([
      { name: "remote", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "bearer" } },
      { name: "local", transport: "http", url: "http://127.0.0.1:8787/mcp" },
      { name: "query", transport: "http", url: "https://mcp.example.test/v1?value=1" },
      { name: "plain", transport: "http", url: "http://mcp.example.test/v1" },
      { name: "unsafe", transport: "http", url: "https://mcp.example.test/v1", headers: {} }
    ])).toEqual([
      "MCP server 'query' url must not contain a query string.",
      "MCP server 'plain' url must use HTTPS or loopback HTTP.",
      "MCP server 'unsafe' must not configure 'headers'; store access tokens with the Dext MCP command instead."
    ]);
    expect(registry.listServers().map((server) => server.name)).toEqual(["local", "remote"]);
  });

  it("accepts stdio token authentication with an environment variable", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    expect(registry.setServers([{
      name: "user-mcp",
      transport: "stdio",
      command: "npx",
      auth: { type: "token", env: "TB_MCP_USER_TOKEN" }
    }])).toEqual([]);
    expect(registry.listServers()[0]).toMatchObject({
      name: "user-mcp",
      auth: { type: "token", env: "TB_MCP_USER_TOKEN" }
    });
  });

  it("rejects invalid stdio token environment declarations", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    expect(registry.setServers([{
      name: "user-mcp",
      transport: "stdio",
      command: "npx",
      auth: { type: "token", env: "not-valid-name" }
    }])).toEqual(["MCP server 'user-mcp' auth must be { type: 'token', env: '<environment variable name>' } for stdio."]);
  });

  it("validates the bearer and query auth shapes directly", () => {
    expect(authDiagnostic(undefined)).toBeUndefined();
    expect(authDiagnostic({ type: "bearer" })).toBeUndefined();
    expect(authDiagnostic({ type: "query", name: "key" })).toBeUndefined();
    expect(authDiagnostic({ type: "query", name: "k".repeat(65) })).toContain("query parameter name");
    expect(authDiagnostic({ type: "query" })).toContain("query parameter name");
    expect(authDiagnostic({ type: "query", name: "not valid" })).toContain("query parameter name");
    expect(authDiagnostic({ type: "query", name: "key", token: "leak" })).toContain("unsupported field 'token'");
    expect(authDiagnostic({ type: "bearer", name: "key" })).toBe("auth must be exactly { type: 'bearer' }.");
    expect(authDiagnostic({ type: "token", env: "X" })).toContain("type: 'query'");
  });

  it("keeps query auth on the server and rejects a credential-bearing URL", () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    expect(registry.setServers([
      { name: "gateway", transport: "http", url: "https://mcp.example.test/server/abc", auth: { type: "query", name: "key" } },
      { name: "token-url", transport: "http", url: "https://mcp.example.test/server/abc?key=secret" },
      { name: "bad-type", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "query" } },
      { name: "extra", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "query", name: "key", token: "leak" } }
    ])).toEqual([
      "MCP server 'token-url' url must not contain a query string.",
      "MCP server 'bad-type' auth must be { type: 'query', name: '<query parameter name>' } with a name such as 'key'.",
      "MCP server 'extra' auth with type 'query' has unsupported field 'token'."
    ]);
    expect(registry.getServer("gateway")).toMatchObject({
      url: "https://mcp.example.test/server/abc",
      auth: { type: "query", name: "key" }
    });
  });

  it.each([
    ["http without auth", { name: "h", transport: "http" as const, url: "https://mcp.example.test/mcp" }, "bearer"],
    ["http bearer", { name: "h", transport: "http" as const, url: "https://mcp.example.test/mcp", auth: { type: "bearer" as const } }, "bearer"],
    ["http query", { name: "h", transport: "http" as const, url: "https://mcp.example.test/mcp", auth: { type: "query" as const, name: "key" } }, "query"],
    ["stdio without auth", { name: "s", transport: "stdio" as const, command: "npx" }, "token"],
    ["stdio token", { name: "s", transport: "stdio" as const, command: "npx", auth: { type: "token" as const, env: "E" } }, "token"]
  ])("maps %s to the %s credential kind", (_label, server, expected) => {
    expect(mcpCredentialKind(server)).toBe(expected);
  });

  it("builds a credential-bearing request URL only for query auth and masks it for display", () => {
    const query = { name: "gateway", transport: "http" as const, url: "https://mcp.example.test/server/abc", auth: { type: "query" as const, name: "key" } };
    expect(mcpRequestUrl(query, "a&b=c")).toBe("https://mcp.example.test/server/abc?key=a%26b%3Dc");
    expect(mcpRequestUrl(query, undefined)).toBe("https://mcp.example.test/server/abc");
    expect(mcpRequestUrl({ name: "bearer", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "bearer" } }, "token"))
      .toBe("https://mcp.example.test/v1");
    const redacted = redactedMcpUrl(query);
    expect(redacted).toBe("https://mcp.example.test/server/abc?key=***");
    expect(redacted).not.toContain("a&b=c");
    // A url that wrongly embeds a credential must not leak it through display.
    expect(redactedUrlQuery("https://mcp.example.test/server/abc?key=secret&other=1"))
      .toBe("https://mcp.example.test/server/abc?key=***&other=***");
    expect(redactedUrlQuery("https://mcp.example.test/server/abc")).toBe("https://mcp.example.test/server/abc");
  });

  it("sends a query credential on every request without an Authorization header", async () => {
    const requests: Array<{ url: string; method: string; authorization: string | null }> = [];
    const fetcher: McpFetch = async (url, init) => {
      const headers = new Headers(init?.headers);
      const message = init?.method === "POST" ? requestMessage(init) : undefined;
      requests.push({ url, method: init?.method ?? "GET", authorization: headers.get("authorization") });
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (message?.method === "initialize") return jsonResponse({ jsonrpc: "2.0", id: message.id, result: {} }, "session-q");
      if (message?.method === "notifications/initialized") return new Response(null, { status: 202 });
      return jsonResponse({ jsonrpc: "2.0", id: message?.id, result: { content: [{ type: "text", text: "ok" }] } });
    };
    const registry = new McpToolRegistry(new HttpMcpTransport(fetcher));
    registry.setServers([{ name: "gateway", transport: "http", url: "https://mcp.example.test/server/abc", auth: { type: "query", name: "key" } }]);
    registry.setTools([{ server: "gateway", tool: "read" }]);
    registry.setAccessTokenProvider(async () => "a&b=c");

    await expect(registry.call("gateway.read", {})).resolves.toMatchObject({ content: "ok" });
    // The session stays open for the next call; only dispose terminates it.
    expect(requests.map((entry) => entry.method)).toEqual(["POST", "POST", "POST"]);
    await registry.dispose();
    expect(requests.map((entry) => entry.method)).toEqual(["POST", "POST", "POST", "DELETE"]);
    expect(requests.map((entry) => entry.url)).toEqual(Array.from({ length: 4 }, () => "https://mcp.example.test/server/abc?key=a%26b%3Dc"));
    expect(requests.map((entry) => entry.authorization)).toEqual([null, null, null, null]);
  });

  it("points a query-authenticated call at the credential command when no token is stored", async () => {
    const registry = new McpToolRegistry({ call: async () => ({}) });
    registry.setServers([{ name: "gateway", transport: "http", url: "https://mcp.example.test/server/abc", auth: { type: "query", name: "key" } }]);
    registry.setTools([{ server: "gateway", tool: "read" }]);
    registry.setAccessTokenProvider(async () => undefined);
    await expect(registry.call("gateway.read", {})).rejects.toThrow("Run 'Dext: Set MCP Access Token'");
  });

  it("initializes one Streamable HTTP session for repeated calls and terminates it on dispose", async () => {
    const requests: Array<{ method: string; message?: Record<string, unknown>; session?: string | null; accept?: string | null }> = [];
    const fetcher: McpFetch = async (_url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("MCP-Protocol-Version")).toBe(dext.mcpProtocolVersions.http);
      const method = init?.method ?? "GET";
      const message = method === "POST" ? requestMessage(init) : undefined;
      requests.push({
        method,
        ...(message ? { message } : {}),
        session: headers.get("mcp-session-id"),
        accept: headers.get("accept")
      });
      if (method === "DELETE") return new Response(null, { status: 204 });
      if (message?.method === "initialize") return jsonResponse({ jsonrpc: "2.0", id: message.id, result: {} }, "session-a");
      if (message?.method === "notifications/initialized") return new Response(null, { status: 202 });
      return jsonResponse({
        jsonrpc: "2.0",
        id: message?.id,
        result: { content: [{ type: "text", text: "ok" }], structuredContent: { ready: true } }
      });
    };
    const transport = new HttpMcpTransport(fetcher);
    const registry = new McpToolRegistry(transport);
    registry.setServers([{ name: "remote", transport: "http", url: "https://mcp.example.test/v1" }]);
    registry.setTools([{ server: "remote", tool: "status" }]);

    await expect(registry.call("remote.status", {})).resolves.toMatchObject({
      kind: "mcpRaw", content: "ok", structured: { ready: true }
    });
    await expect(registry.call("remote.status", {})).resolves.toMatchObject({ content: "ok" });
    expect(requests.map((request) => request.method)).toEqual(["POST", "POST", "POST", "POST"]);
    await registry.dispose();
    expect(requests.map((request) => request.method)).toEqual(["POST", "POST", "POST", "POST", "DELETE"]);
    expect(requests.map((request) => request.message?.method)).toEqual([
      "initialize", "notifications/initialized", "tools/call", "tools/call", undefined
    ]);
    expect(requests[0]?.message?.params).toEqual({
      protocolVersion: dext.mcpProtocolVersions.http,
      capabilities: {},
      clientInfo: { name, version }
    });
    expect(requests.slice(1).map((request) => request.session)).toEqual(["session-a", "session-a", "session-a", "session-a"]);
    expect(requests[0]?.accept).toContain("application/json");
    expect(requests[0]?.accept).toContain("text/event-stream");
  });

  it("accepts an SSE tools/call response and renews a missing HTTP session once", async () => {
    let initializeCount = 0;
    let toolCallCount = 0;
    const fetcher: McpFetch = async (_url, init) => {
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      const message = requestMessage(init);
      if (message.method === "initialize") {
        initializeCount += 1;
        return jsonResponse({ jsonrpc: "2.0", id: message.id, result: {} }, `session-${initializeCount}`);
      }
      if (message.method === "notifications/initialized") return new Response(null, { status: 202 });
      toolCallCount += 1;
      if (toolCallCount === 1) return new Response(null, { status: 404 });
      return new Response(`event: message\ndata: ${JSON.stringify({
        jsonrpc: "2.0",
        id: message.id,
        result: { content: [{ type: "text", text: "renewed" }] }
      })}\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const registry = new McpToolRegistry(new HttpMcpTransport(fetcher));
    registry.setServers([{ name: "remote", transport: "http", url: "https://mcp.example.test/v1" }]);
    registry.setTools([{ server: "remote", tool: "status" }]);

    await expect(registry.call("remote.status", {})).resolves.toMatchObject({ content: "renewed" });
    expect(initializeCount).toBe(2);
    expect(toolCallCount).toBe(2);
  });

  it("rejects HTTP redirects and bearer calls without a SecretStorage-provided token", async () => {
    const redirecting = new McpToolRegistry(new HttpMcpTransport(async () => new Response(null, {
      status: 302,
      headers: { location: "https://other.example.test/mcp" }
    })));
    redirecting.setServers([{ name: "remote", transport: "http", url: "https://mcp.example.test/v1" }]);
    redirecting.setTools([{ server: "remote", tool: "status" }]);
    await expect(redirecting.call("remote.status", {})).rejects.toThrow("refused a redirect");

    const bearer = new McpToolRegistry({ call: async () => ({}) });
    bearer.setServers([{ name: "secure", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "bearer" } }]);
    bearer.setTools([{ server: "secure", tool: "status" }]);
    await expect(bearer.call("secure.status", {})).rejects.toThrow("requires an access token");
  });

  it("verifies a configured server through the transport without exposing configuration secrets", async () => {
    const verified: string[] = [];
    const registry = new McpToolRegistry({
      call: async () => ({}),
      verify: async (server) => { verified.push(server.name); }
    });
    registry.setServers([{ name: "remote", transport: "http", url: "https://mcp.example.test/v1", auth: { type: "bearer" } }]);
    registry.setAccessTokenProvider(async () => undefined);
    await expect(registry.verifyServer("remote")).rejects.toThrow("requires an access token");
    expect(verified).toEqual([]);
  });

  it("discovers server tools for a caller to add to the explicit allowlist", async () => {
    const registry = new McpToolRegistry({
      call: async () => ({}),
      listTools: async (server) => [
        { name: "list_projects", description: `List projects from ${server.name}` },
        { name: "create_task" }
      ]
    });
    registry.setServers([{ name: "team", transport: "stdio", command: "npx" }]);
    await expect(registry.discoverServerTools("team")).resolves.toEqual([
      { name: "list_projects", description: "List projects from team" },
      { name: "create_task" }
    ]);
  });

  it.each(["verify", "listTools", "call"] as const)("sends manifest metadata when stdio %s initializes", async (operation) => {
    const script = `
      const assert = require('node:assert/strict');
      const readline = require('node:readline');
      const expected = JSON.parse(process.argv[1]);
      let initialized = false;
      readline.createInterface({ input: process.stdin }).on('line', (line) => {
        const message = JSON.parse(line);
        if (message.method === 'initialize') {
          assert.deepEqual(message.params, expected);
          initialized = true;
        } else {
          assert.ok(initialized);
        }
        if (message.id !== undefined) {
          const result = message.method === 'tools/list' ? { tools: [] } : {};
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) + '\\n');
        }
      });
    `;
    const server = {
      name: "metadata",
      transport: "stdio" as const,
      command: process.execPath,
      args: ["-e", script, JSON.stringify({
        protocolVersion: dext.mcpProtocolVersions.stdio,
        capabilities: {},
        clientInfo: { name, version }
      })]
    };
    const transport = new StdioMcpTransport();
    if (operation === "call") {
      await expect(transport.call(server, "status", {})).resolves.toEqual({});
    } else if (operation === "listTools") {
      await expect(transport.listTools(server)).resolves.toEqual([]);
    } else {
      await expect(transport.verify(server)).resolves.toBeUndefined();
    }
    await transport.dispose();
  });

  it("force-kills a stdio server that ignores SIGTERM", { timeout: 20_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "dext-mcp-kill-"));
    const pidFile = join(root, "pid");
    const script = [
      "const { writeFileSync } = require('node:fs');",
      "writeFileSync(process.argv[1], String(process.pid));",
      "process.on('SIGTERM', () => {});",
      "let input = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (chunk) => {",
      "  input += chunk;",
      "  let newline = input.indexOf('\\n');",
      "  while (newline >= 0) {",
      "    const message = JSON.parse(input.slice(0, newline));",
      "    input = input.slice(newline + 1);",
      "    if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }) + '\\n');",
      "    newline = input.indexOf('\\n');",
      "  }",
      "});"
    ].join("\n");
    try {
      await new StdioMcpTransport().verify({ name: "stubborn", transport: "stdio", command: process.execPath, args: ["-e", script, pidFile] });
      const pid = Number(await readFile(pidFile, "utf8"));
      const alive = (): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
      for (let attempt = 0; attempt < 60 && alive(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
      // Without the SIGKILL escalation this server outlives every call that used it.
      expect(alive()).toBe(false);
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });

  it("continues after a stdio MCP server writes a progress log to stdout", async () => {
    const script = [
      "let input = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (chunk) => {",
      "  input += chunk;",
      "  let newline = input.indexOf('\\n');",
      "  while (newline >= 0) {",
      "    const message = JSON.parse(input.slice(0, newline));",
      "    input = input.slice(newline + 1);",
      "    if (message.method === 'initialize') {",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }) + '\\n');",
      "    } else if (message.method === 'tools/call') {",
      "      process.stdout.write('Executing tool \\\"readTask\\\"\\n');",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: 'task', progress: 1, total: 1, message: 'Reading task' } }) + '\\n');",
      "      process.stderr.write('Task request completed\\n');",
      "      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: 'task content' }] } }) + '\\n');",
      "    }",
      "    newline = input.indexOf('\\n');",
      "  }",
      "});"
    ].join("\n");
    const transport = new StdioMcpTransport();
    const events: Array<{ source: string; text: string }> = [];

    try {
      await expect(transport.call({
        name: "noisy",
        transport: "stdio",
        command: process.execPath,
        args: ["-e", script]
      }, "readTask", {}, {
        onProcessEvent: (event) => events.push(event)
      })).resolves.toEqual({ content: "task content" });
      // stdout and stderr are independent streams, so the response can arrive
      // before stderr's data callback even when the server writes stderr first.
      await vi.waitFor(() => expect(events).toEqual(expect.arrayContaining([
        { source: "stdout", text: 'Executing tool "readTask"' },
        { source: "progress", text: "Reading task · 1/1" },
        { source: "stderr", text: "Task request completed" }
      ])), { timeout: 5_000 });
    } finally {
      await transport.dispose();
    }
  });

  it("reuses one stdio process for repeated calls and shuts it down on dispose", { timeout: 20_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), "dext-mcp-reuse-"));
    const pidFile = join(root, "pid");
    const logFile = join(root, "log");
    const script = [
      "const { appendFileSync, writeFileSync } = require('node:fs');",
      "writeFileSync(process.argv[1], String(process.pid));",
      "let input = '';",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', (chunk) => {",
      "  input += chunk;",
      "  let newline = input.indexOf('\\n');",
      "  while (newline >= 0) {",
      "    const message = JSON.parse(input.slice(0, newline));",
      "    input = input.slice(newline + 1);",
      "    if (message.method === 'initialize') appendFileSync(process.argv[2], 'initialize\\n');",
      "    if (message.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: {} }) + '\\n');",
      "    newline = input.indexOf('\\n');",
      "  }",
      "});"
    ].join("\n");
    const transport = new StdioMcpTransport();
    const server = { name: "reused", transport: "stdio" as const, command: process.execPath, args: ["-e", script, pidFile, logFile] };
    let pid = 0;
    const alive = (): boolean => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await expect(transport.call(server, "one", {})).resolves.toEqual({});
      await expect(transport.call(server, "two", {})).resolves.toEqual({});
      pid = Number((await readFile(pidFile, "utf8")).trim());
      expect((await readFile(logFile, "utf8")).trim().split("\n")).toEqual(["initialize"]);
      expect(alive()).toBe(true);

      await transport.dispose();
      for (let attempt = 0; attempt < 60 && alive(); attempt += 1) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(alive()).toBe(false);
    } finally {
      await transport.dispose();
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    }
  });
});

describe("api.verify", () => {
  function call(args: object, reason?: string) {
    return { app: { requireTrustedRoot() {}, mcpServerChoices: () => [{ name: "docs", reason }], verifyMcpServer: async () => {} },
      call: { arguments: args, metadata: {} } } as unknown as OperationCall;
  }

  it("rejects ambiguous targets and dispatches a named service", async () => {
    expect(await verify(call({ mcp: "docs" }))).toMatchObject({ status: "passed", target: "docs" });
    expect(await verify(call({ mcp: "docs" }, "secret"))).toMatchObject({ status: "unavailable" });
    await expect(verify(call({ mcp: "docs", other: true }))).rejects.toThrow("valid MCP");
    await expect(verify(call({ mcp: "" }))).rejects.toThrow("valid MCP");
  });

  it("selects from approved MCP names and reports cancellation separately", async () => {
    const context = call({});
    const controller = new AbortController();
    const form = vi.fn().mockResolvedValue({ kind: "ui", type: "form", status: "submitted", action: "submit",
      answers: { item: { type: "select", selected: ["docs"] } } });
    context.call.metadata = { ui: { form }, signal: controller.signal };
    context.app.verifyMcpServer = async () => { controller.abort(); };
    expect(await verify(context)).toMatchObject({ target: "docs", status: "cancelled" });
    expect(form).toHaveBeenCalledOnce();
  });

  it.each(["401", "timeout", "offline"])("redacts transport details for %s", async message => {
    const context = call({ mcp: "docs" });
    context.app.verifyMcpServer = async () => { throw new Error(message + " https://example.test?key=secret"); };
    const result = await verify(context);
    expect(result.status).toBe(message === "offline" ? "unavailable" : "failed");
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});
