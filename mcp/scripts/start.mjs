// Keep build output on stderr so stdio remains reserved for MCP messages.
await import('./build.mjs');
await import('../dist/server.mjs');
