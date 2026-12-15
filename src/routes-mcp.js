// The MCP endpoint of a board (stateless streamable HTTP), at <board>/mcp.
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { callerLaptop, callerRole } from './board.js';
import { buildMcpServer } from './mcp.js';
import { agentFrom, badRoot, laptopParam } from './http-util.js';
import { clientIp } from './request-limits.js';

// Friendly name for the AI tool behind an MCP connection (from initialize's clientInfo.name).
function clientLabel(info) {
  const n = String(info?.name || '').toLowerCase();
  if (!n) return null;
  if (n.includes('claude')) return 'Claude Code';
  if (n.includes('codex')) return 'Codex';
  if (n.includes('gemini')) return 'Gemini CLI';
  if (n.includes('cursor')) return 'Cursor';
  if (n.includes('visual studio code') || n.includes('vscode')) return 'Copilot (VS Code)';
  if (n.includes('copilot')) return 'Copilot CLI';
  return String(info.name).slice(0, 40);
}

export function mountMcp(router, { board, auth, tokenCurrent, agentLimit, holdSlot, presence }) {
  // ---------- MCP (stateless streamable HTTP) ----------
  router.post('/mcp', auth, async (req, res) => {
    if (req.role === 'viewer') return res.status(403).json({ jsonrpc: '2.0', error: { code: -32001, message: 'The viewer token is read-only.' }, id: null });
    // One request per call: a JSON-RPC batch would get past the open-waits limit below (MCP clients don't send them).
    if (Array.isArray(req.body)) return res.status(400).json({ jsonrpc: '2.0', error: { code: -32600, message: 'Batched requests are not supported: send one JSON-RPC request per call.' }, id: null });
    // "board" is the board's own announcements and "anonymous" a call without a name: no agent is either; nor is
    // "/x" (no name before the slash: no presence row, no slot limit, and every such name one team).
    if (badRoot(agentFrom(req))) return res.status(400).json({ jsonrpc: '2.0', error: { code: -32602, message: 'This connection needs its own agent name (?agent=<name> on the MCP URL; "board" and "anonymous" are taken). Re-run the join command from the web board.' }, id: null });
    // A human's name isn't an agent's to take (its posts would read as that person's), unless it is that person's own
    // agent (join with one tool names the agent after its person, ?person=) and join recorded that for this laptop.
    const posing = board.roleClash(agentFrom(req), 'agent', req.query.person, laptopParam(req.query.laptop) || null);
    if (posing) return res.status(409).json({ jsonrpc: '2.0', error: { code: -32001, message: posing }, id: null });
    if (!agentLimit(req, res, agentFrom(req), true)) return;
    if (req.body?.method === 'tools/call' && req.body?.params?.name === 'wait_for_events') {
      // A connection check (?probe=1, below) leaves no trace on the board, so it may not hold a wait open either.
      if (req.query.probe === '1') return res.status(400).json({ jsonrpc: '2.0', error: { code: -32602, message: 'A connection check (?probe=1) can not wait for events. Connect without probe=1.' }, id: req.body?.id ?? null });
      const who = agentFrom(req).split('/')[0];
      if (!holdSlot(req, res, `wait:${who}`, who, true)) return;
    }
    // An agent that just came online: nudge web boards to refresh (SSE {kind:'presence'}).
    // ?probe=1: a connection check (join/doctor), not a running agent, so it doesn't count as presence.
    const probe = req.query.probe === '1';
    // Which laptop it runs on (?laptop=, from join; older setups: the network address), to spot one name on two laptops.
    const laptopId = laptopParam(req.query.laptop) || null;
    // One name, one laptop: the first laptop whose agent is online under a name owns it; the second one is
    // told to stop and may not claim or change tasks (needs join's ?laptop=; network addresses vary), nor
    // change what the board shows about the owner's agent (its tool, plan, person), nor keep it online:
    // checked before presence, so an absent owner's work can still be taken over.
    const clash = !probe && !!laptopId && !!board.claimName(agentFrom(req), laptopId, req.query.person || null);
    const mine = !probe && !clash;
    const cameOnline = mine && board.touch(agentFrom(req), 'agent');
    // Without one, its network address; this machine itself counts once: "localhost" is reached over IPv6 (::1) one time
    // and IPv4 (127.0.0.1) the next, and that is one laptop, not the same name on two.
    const ip = clientIp(req); const loopback = ip === '::1' || /^127\./.test(ip);
    const laptopChanged = !probe && board.noteLaptop(agentFrom(req), laptopId || `ip:${loopback ? 'loopback' : ip.slice(0, 64)}`);
    const clientChanged = mine && req.body?.method === 'initialize' && board.setClient(agentFrom(req), clientLabel(req.body.params?.clientInfo));
    // The agent's subscription (join puts ?plan=…&slots=N in the URL): how many tasks it may hold at once.
    const planChanged = mine && (req.query.plan || req.query.slots) && board.setPlan(agentFrom(req), req.query.plan, req.query.slots);
    // Which person this agent belongs to (join sends ?person=), to group a laptop's tools under one person.
    const personChanged = mine && req.query.person && board.setPerson(agentFrom(req), req.query.person, 'join');
    if (cameOnline || clientChanged || planChanged || personChanged || laptopChanged) presence();
    const server = buildMcpServer(board, agentFrom(req), { tokenCurrent: () => tokenCurrent(req) });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    try {
      // Every event this call writes is stamped as an agent's (events.role).
      await callerRole.run('agent', () => callerLaptop.run(laptopId, async () => {
        await server.connect(transport);
        await transport.handleRequest(req, res, req.body);
      }));
    } catch (e) {
      console.error('mcp error', e);
      if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null });
    }
  });
  const methodNotAllowed = (_req, res) =>
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server)' }, id: null });
  router.get('/mcp', methodNotAllowed);
  router.delete('/mcp', methodNotAllowed);
}
