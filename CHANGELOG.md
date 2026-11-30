# Changelog

## 0.2.0

- The Apple Silicon release embeds Node.js, the bridge, and the pinned Drafts MCP server with its AppleScript code in one executable. Launchd starts that executable directly from the installed release.
- The installer checks the running release with an authenticated, read-only Drafts workspace call and waits up to 60 seconds for the read. If macOS prompts for Automation access, approve it during the check. If the check fails, the installer exits with an error and keeps prior releases.
- Mise runs project and operator tasks. A version bump on `main` records the tested source commit as an immutable source-only GitHub release after CI passes.
