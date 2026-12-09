import { registerDesktop } from './desktop.js';
import { registerBrowser } from './browser.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { platform, arch } from 'node:os';

export function createServer(): McpServer {
  const server = new McpServer({ name: 'echoflow', version: '0.4.1' });
  server.registerTool('diagnostics', {
    description: 'Report EchoFlow runtime and implemented capabilities. Does not control the desktop.',
    inputSchema: {},
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async () => {
    const report = {
      server: 'echoflow', version: '0.4.1', platform: platform(), architecture: arch(),
      node: process.version, transport: 'stdio',
      desktopControl: {
        implemented: (process.platform === 'linux' || process.platform === 'win32') && process.env.ECHOFLOW_DESKTOP === '1',
        backend: process.platform === 'win32' ? 'win32-user32' : 'xdg-desktop-portal',
        requiresConsent: process.platform === 'linux',
        windowsSupported: true,
      },
      graphicalSession: process.platform === 'linux' ? (process.env.XDG_SESSION_TYPE ?? 'unknown') : 'not-detected',
    };
    return { content: [{ type: 'text', text: JSON.stringify(report) }], structuredContent: report };
  });
  const cleanups: Array<() => unknown> = [];
  if (process.env.ECHOFLOW_DESKTOP === '1' && (process.platform === 'linux' || process.platform === 'win32')) {
    cleanups.push(registerDesktop(server));
  }
  if (process.env.ECHOFLOW_BROWSER === '1') {
    const close = registerBrowser(server);
    cleanups.push(close);
  }
  server.server.onclose = () => { for (const close of cleanups) void close(); };
  return server;
}
