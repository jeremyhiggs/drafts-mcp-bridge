# Drafts MCP bridge

Run the [Drafts MCP server](https://github.com/agiletortoise/drafts-mcp-server) on a Mac and connect to it through authenticated Streamable HTTP. The bridge starts the pinned upstream server locally over stdio. It listens at `http://127.0.0.1:3060/mcp` and can optionally expose that endpoint to your tailnet through Tailscale Serve.

**The LaunchAgent runs locally by default.** Set `DRAFTS_MCP_TAILSCALE_SERVE=true` in `~/.config/drafts-mcp-bridge/config.env` to make it run the Tailscale wrapper too. That registers `/drafts-mcp` as a tailnet-only HTTPS route. The bridge always requires a bearer token; tailnet access does not replace authentication.

## Install the background service

You need an Apple Silicon Mac with Drafts installed. Install mise to set up the project's pinned Node.js and pnpm versions. Tailscale is needed only when Serve is enabled. [Install mise](https://mise.jdx.dev/)

[GitHub releases](https://github.com/jeremyhiggs/drafts-mcp-bridge/releases) identify the tested source commit. Build the executable on the Mac where it will run so you can install it without downloading an unnotarized executable. From the checkout or extracted source:

```sh
mise trust
mise install
mise run setup
mise run token:generate
```

Run `mise run token:generate` only once for a new installation. It creates a private token at `$XDG_CONFIG_HOME/drafts-mcp-bridge/token`, or `~/.config/drafts-mcp-bridge/token` when `XDG_CONFIG_HOME` is unset. It does not print the token. The token directory has mode `0700`; the file has mode `0600`.

If you want the LaunchAgent to register a Tailscale Serve route, install and connect Tailscale, then put this line in `$XDG_CONFIG_HOME/drafts-mcp-bridge/config.env` (default `~/.config/drafts-mcp-bridge/config.env`) **before installing the agent**:

```dotenv
DRAFTS_MCP_TAILSCALE_SERVE=true
```

Keep `config.env` at mode `0600`. Without this setting, the LaunchAgent serves only on localhost. The installer requires the `tailscale` command only when this setting is true.

Build and install:

```sh
mise run build:release
mise run launchd:install
```

The installer validates the private config and token, copies the release to `~/Library/Application Support/drafts-mcp-bridge/releases/`, and starts `local.drafts-mcp-bridge` directly from that copy. The executable embeds Node.js, the bridge, and the pinned Drafts upstream. When Serve is enabled, the LaunchAgent registers `/drafts-mcp` during startup.

The installer checks the running release using the existing token and calls the read-only `drafts_list_workspaces` tool. Allow access to Drafts if macOS prompts for Automation approval. The check allows up to 60 seconds for the read and finishes as soon as it succeeds. The installer reports success and removes older releases after the check passes. If verification fails, the command exits with an error and retains the previous release files.

Check the service:

```sh
launchctl print "gui/$(id -u)/local.drafts-mcp-bridge"
```

If Serve is enabled, check its route:

```sh
tailscale serve status
```

Look for `/drafts-mcp` pointing to `http://127.0.0.1:3060/mcp`. Configure your remote MCP client with the URL shown by `tailscale serve status`, followed by `/drafts-mcp`, and this header:

```text
Authorization: Bearer <contents of ~/.config/drafts-mcp-bridge/token>
```

With a custom `XDG_CONFIG_HOME`, read the token from that directory instead. A client on the Mac can always use `http://127.0.0.1:3060/mcp` with the same header, whether Serve is enabled or not.

## Configuration

For the LaunchAgent, put optional settings in `$XDG_CONFIG_HOME/drafts-mcp-bridge/config.env` (default `~/.config/drafts-mcp-bridge/config.env`). Keep that file at mode `0600` and its directory at `0700`. You do not need a config file for the defaults: the bridge binds to `127.0.0.1:3060` and exposes read-only tools.

For example, put this line in `config.env` only if remote clients should be able to change Drafts data:

```dotenv
DRAFTS_MCP_READ_ONLY=false
```

A `.env` in the checkout or a directly run release is a **local override**. Configuration is loaded in this order, with later values winning: user `config.env`, local `.env`, process environment. The installed LaunchAgent has no `.env`, so it uses the user config file. An explicit `DRAFTS_MCP_ENV_FILE` selects a local override file and must point to an existing file. The installer records `XDG_CONFIG_HOME` in the LaunchAgent so a custom config location survives login.

| Setting | Default | Purpose |
| --- | --- | --- |
| `DRAFTS_MCP_HOST` | `127.0.0.1` | Bind address. Tailscale Serve mode requires `127.0.0.1` or `localhost`. |
| `DRAFTS_MCP_PORT` | `3060` | Local HTTP port. Keep the default for the easiest Serve setup. |
| `DRAFTS_MCP_READ_ONLY` | `true` | Set to `false` to expose mutating tools. |
| `DRAFTS_MCP_VERBOSE` | `false` | Enable redacted request logs. |
| `DRAFTS_MCP_TAILSCALE_SERVE` | `false` | Register `/drafts-mcp` with Tailscale Serve when the LaunchAgent starts. |
| `DRAFTS_MCP_TOKEN_FILE` | User-config `token` file | Use another private bearer-token file. |
| `DRAFTS_MCP_TOKEN` | unset | Direct token override; avoid typing it into shell history. |
| `DRAFTS_MCP_UPSTREAM_COMMAND` | Embedded upstream in a release | Override the stdio server command for testing. |
| `DRAFTS_MCP_UPSTREAM_ARGS` | Bundled upstream entry point | JSON array of arguments for an override command. |

A non-empty `DRAFTS_MCP_TOKEN` takes precedence over `DRAFTS_MCP_TOKEN_FILE`; otherwise the bridge reads the default user-config token. Token files must be regular files, not symlinks, with no group or world permissions. A missing or unsafe explicitly selected token file makes startup fail. Relative token paths from `config.env` resolve beside that file. Relative paths from a local `.env` or process environment resolve beside the local `.env` when present, or against the working directory otherwise.

The bridge allows only read-only upstream tools by default. `drafts_open` remains available and may open Drafts or bring a draft into the editor; mutating tools and action execution are hidden. Directly binding plain HTTP to a LAN or Tailscale IP is possible through `DRAFTS_MCP_HOST`, but it is not HTTPS. Prefer the default loopback bind with Tailscale Serve.

## Other ways to run

For a foreground, local-only server from the checkout (regardless of the LaunchAgent's Serve setting):

```sh
mise run start
```

For a foreground server that also registers the Tailscale Serve route (regardless of the config setting):

```sh
mise run start:tailscale
```

Stop the LaunchAgent first if you use either foreground command on the same port. The Serve route is persistent; the wrapper accepts an existing `/drafts-mcp` route when it points to this bridge, refuses to overwrite a different target, and leaves unrelated Serve routes alone.

Turning `DRAFTS_MCP_TAILSCALE_SERVE` back to `false` stops future registration, but a previously created background Serve route remains until you remove it. Remove only this path with `tailscale serve --https=443 --set-path=/drafts-mcp off`, then check `tailscale serve status`. Do not use `tailscale serve reset` if you have other routes. See [Tailscale's Serve CLI reference](https://tailscale.com/docs/reference/tailscale-cli/serve#disable-tailscale-serve).

The local build also creates `release/drafts-mcp-bridge.tar.gz`. To run an extracted copy on Apple Silicon:

```sh
tar -xzf drafts-mcp-bridge.tar.gz
cd drafts-mcp-bridge
./scripts/generate-token.sh  # only if that Mac has no token yet
./scripts/install-launch-agent.sh
```

You can run `./scripts/run-server.sh` or `./scripts/run-tailscale.sh` in the foreground instead. The archive contains the ad hoc-signed executable, operator scripts, and license notices. It keeps local `.env` files and tokens outside the archive. Running an extracted release requires Drafts and, if Serve is enabled, Tailscale.

Check a release version without starting it:

```sh
./scripts/run-server.sh --version
```

Release versions append a fingerprint of the Node.js version, bundled code, and runtime scripts, such as `0.1.0+1a2b3c4d5e6f`. Source runs report the package version without that fingerprint. The startup log and MCP initialization response report the running version.

## Updating and troubleshooting

Rebuild and reinstall to update the LaunchAgent:

```sh
mise run build:release
mise run launchd:install
```

The agent uses its Application Support copy until you install another release. Homebrew and mise upgrades leave the embedded runtime in place. The installer continues to use your existing private config and token.

The installer stages and validates the new release, then waits for launchd to unload the previous job before replacing the plist. If the app check fails, review access under **System Settings → Privacy & Security → Automation** and retry the installer. A new executable may need fresh approval. [Apple’s Automation settings guide](https://support.apple.com/en-au/guide/mac-help/mchl07817563/mac)

```sh
mise run launchd:logs
launchctl print "gui/$(id -u)/local.drafts-mcp-bridge"
tailscale serve status
```

A `401` response means the request reached the bridge without a valid bearer token. A `502` with no bridge request log suggests the request did not reach the bridge; check `tailscale serve status` and the local listener with `lsof -nP -iTCP:3060 -sTCP:LISTEN`. To enable redacted request logs, set `DRAFTS_MCP_VERBOSE=true` in the user config file and reinstall. Logs omit tokens and request bodies.

Rotate the token with `mise run token:generate --force`, then update your MCP clients. `mise run launchd:uninstall` removes the LaunchAgent; it does not remove the user config, token, installed release files, or the persistent Tailscale Serve route.

## Restarting and testing the bridge

From this checkout, restart the installed service and test it:

```sh
mise run launchd:restart
mise run bridge:test
```

The restart command restores the log directory and restarts only `local.drafts-mcp-bridge`.
It uses the existing LaunchAgent and installed release. It does not rebuild or install the checkout.
After restart, the command waits up to ten seconds for launchd to report `running`.
Run `mise run bridge:test` to check actual app access.

The restart command uses:

```sh
launchctl kickstart -k "gui/$(id -u)/local.drafts-mcp-bridge"
```

The live test checks unauthenticated HTTP `401`, authenticated MCP initialization, tool discovery, and a read-only Drafts call.
It reports the running bridge version and exits with a nonzero status on error.
Network checks for this diagnostic command share a 20-second timeout.
It does not print the bearer token or app content. It does not create or edit app data.
A `401` check alone does not prove that the bridge can control Drafts.

The test uses the normal configuration precedence, including checkout `.env` overrides.
Use the same `XDG_CONFIG_HOME`, host, port, and token configuration as the running service.
An optional URL tests the Tailscale route with the same token:

```sh
mise run bridge:test https://<mac-name>.<tailnet>.ts.net/drafts-mcp
```

Only use an endpoint you trust. The command sends your bridge token to that endpoint over HTTPS.
Plain HTTP is accepted only for loopback addresses. Redirects are rejected.
Run the test on the Mac that holds the private bridge configuration.

From an extracted release, use:

```sh
./scripts/restart-launch-agent.sh
./scripts/check-bridge.sh
```

## Development

Use `mise tasks` to list the development and operator commands. `mise install` uses `mise.lock` for the project's Node.js and pnpm versions and archive checksums. The release build embeds the locked Node.js binary. When updating pnpm, keep the exact version in `mise.toml` and `package.json` in sync, then run `mise lock`.

CI checks formatting, lint, types, tests, builds, and dependency advisories on pull requests and pushes to `main`. The audit also runs daily at 00:00 UTC. The workspace uses a moderate audit threshold and requires dependency publish times to enforce the seven-day release-age policy.

```sh
mise run setup
mise run format:check
mise run lint
mise run typecheck
mise run test
mise run build
mise run audit
```

On Apple Silicon, `mise run build` produces the JavaScript CLI in `dist/` and the standalone archive in `release/`. Run `mise run build:js` for the CLI or `mise run build:release` for the archive.

Tests use a fake stdio MCP server and an extracted archive. Tests substitute commands for AppleScript, Tailscale, and launchctl and use temporary config and token files.

For a release, bump the version in `package.json` and add a matching version heading in [CHANGELOG.md](CHANGELOG.md). After the checks pass on `main`, CI tags the tested commit and records its changelog entry as an immutable source-only GitHub release. Enable release immutability in the repository settings before the first automated release. [GitHub release settings](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/establish-provenance-and-integrity/prevent-release-changes)
