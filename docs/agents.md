# Use flowctl from your coding agent

flowctl ships an MCP server, `@flowctl/mcp`. Any MCP client can start it with:

```bash
npx -y @flowctl/mcp --config /abs/path/to/flowctl.config.yaml
```

Do these once first, in the project: write `flowctl.config.yaml`, run `npx flowctl trust init`, and run
`npx flowctl login <profile> --env <env>` for each user. Exploring also needs `TYPESAFE_API_KEY` in the
environment the client starts the server with. Replaying never needs it. Keep the key out of config files.

Node 22 must be the `node` the client finds on its `PATH`.

## Claude Code

```bash
claude mcp add --scope user flowctl -- npx -y @flowctl/mcp --config /abs/path/to/flowctl.config.yaml
```

Start `claude` from a shell that has exported the key, so the server inherits it.

## Kiro

`~/.kiro/settings/mcp.json`, or `.kiro/settings/mcp.json` in the workspace:

```json
{
  "mcpServers": {
    "flowctl": {
      "command": "npx",
      "args": ["-y", "@flowctl/mcp", "--config", "/abs/path/to/flowctl.config.yaml"],
      "env": { "TYPESAFE_API_KEY": "${TYPESAFE_API_KEY}" }
    }
  }
}
```

Approve the `TYPESAFE_API_KEY` variable in Kiro's settings, or `flow_run` answers that the key is not set.

## Codex

`~/.codex/config.toml`:

```toml
[mcp_servers.flowctl]
command = "npx"
args = ["-y", "@flowctl/mcp", "--config", "/abs/path/to/flowctl.config.yaml"]
env_vars = ["TYPESAFE_API_KEY"]
```

## Cursor

`~/.cursor/mcp.json`, or `.cursor/mcp.json` in the project:

```json
{
  "mcpServers": {
    "flowctl": {
      "command": "npx",
      "args": ["-y", "@flowctl/mcp", "--config", "/abs/path/to/flowctl.config.yaml"]
    }
  }
}
```

A client started from the Dock does not see your shell exports. Put the key in the client's own environment
setting, referencing a variable instead of writing the key.

## Check it works

Ask the agent: "Use flowctl to run the saved flows." It should call `flow_replay` and report passed, failed
and error counts. The tools and the agent playbook are described in
[packages/mcp/README.md](../packages/mcp/README.md).

The Codex and Cursor snippets follow those clients' documented MCP formats but have not been tested by the
flowctl project; report a problem in the issues.
