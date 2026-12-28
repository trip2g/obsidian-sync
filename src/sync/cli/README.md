# Trip2g Sync CLI

Command-line tool for syncing markdown files to Trip2g server without Obsidian.

## Use Cases

- **CI/CD pipelines**: Automated deployment of documentation
- **Multi-repo setups**: Multiple repositories pushing to different subfolders with different metadata
- **Migrations**: Bulk updates to frontmatter fields
- **Scripting**: Integration with other tools and workflows

## Installation

```bash
# From source (development)
cd obsidian-sync
npm install
npm run build:cli

# The CLI is built to dist/trip2g-sync.mjs
```

## Usage

```bash
# Basic sync
node dist/trip2g-sync.mjs --folder ./vault --api-key YOUR_API_KEY

# With custom endpoint
node dist/trip2g-sync.mjs --folder ./vault --api-key YOUR_API_KEY --api-url https://yoursite.com/graphql

# Two-way sync (pull changes from server)
node dist/trip2g-sync.mjs --folder ./vault --api-key YOUR_API_KEY --two-way

# Dry run (see what would happen without making changes)
node dist/trip2g-sync.mjs --folder ./vault --api-key YOUR_API_KEY --dry-run
```

### Environment Variables

Instead of command-line arguments, you can use environment variables:

```bash
export API_KEY=your_api_key
export ENDPOINT=https://yoursite.com/graphql

node dist/trip2g-sync.mjs --folder ./vault
```

## Options

| Option | Short | Description |
|--------|-------|-------------|
| `--folder <path>` | `-f` | Folder to sync (required) |
| `--api-url <url>` | `-u` | GraphQL endpoint (default: `$ENDPOINT` or `http://localhost:8081/graphql`) |
| `--api-key <key>` | `-k` | API key (default: `$API_KEY`) |
| `--two-way` | `-2` | Enable two-way sync (pull changes from server) |
| `--conflict-resolution <mode>` | `-c` | How to resolve conflicts: `local`, `remote`, `skip`, `fail` (default: `local`) |
| `--meta <key=value>` | `-m` | Add/override frontmatter field (can be repeated) |
| `--state-file <path>` | `-s` | Sync-state file path (default: `.sync-state.<host>.json` derived from `--api-url`) |
| `--prune` / `--mirror` | | Server-truth deletion: hide server notes not present locally (see below). Opt-in |
| `--force` | | Allow `--prune` even when the local tree looks empty |
| `--verbose` | `-v` | Verbose output |
| `--dry-run` | `-n` | Show what would be done without making changes |
| `--help` | `-h` | Show help |

## Reading the sync plan

Every run prints one line per bucket, and each non-empty bucket says what the
run will do to it. The counts alone are ambiguous in both directions, so read
the effect, not just the number:

| Line | With `--two-way` | Without |
|---|---|---|
| `To pull` | downloaded over the local file | ignored |
| `Remote only` | **downloaded as new local files** | ignored |
| `Local deleted` | **hidden on the server** | **hidden on the server** |
| `Delete conflicts` | server edit kept, review required | server edit kept, review required |
| `Server deleted` | kept locally | ignored |
| `Conflicts` | whatever `--conflict-resolution` says (default `local`: local wins and is pushed) | same |

Two of these surprise people:

**`Remote only` is not "ignored".** Under `--two-way` those notes are written
to disk. They are counted separately from `To pull` because they are new files
rather than updates, so a plan reading `To pull: 0` / `Remote only: 25` will
still create twenty-five local files.

**A local deletion hides an unchanged server note**, with no flag involved. Once
the sync state knows a file, its absence reads as a deletion; before the state
knows it, the same absence reads as a new server note and the file is
downloaded instead. So the same `rm` has opposite effects before and after the
first sync. `--prune` is a separate, opt-in mechanism for notes the state never
recorded — it is not what makes ordinary deletions propagate.

**A delete conflict keeps the server edit visible.** If a tracked note is
missing locally but has changed on the server since the last sync, the CLI
reports the path and exits with status 1 on a real run. A change between
planning and hiding also blocks that path. Other paths in the batch can
succeed. Review the server version and restore it locally to accept it.
Neither `--conflict-resolution` nor `--prune` overrides a delete conflict.

**Conflicts default to `local`.** A first sync from a stale copy resolves every
conflict by pushing the stale local version over the server's. Use
`--conflict-resolution skip` when you do not yet know which side is ahead, and
`--dry-run` to see the list first.

## Prune / Mirror (`--prune`)

`--prune` (alias `--mirror`) makes a push behave like `rsync --delete`: after
enumerating local files it queries the server for every published note path
under the synced prefix and **hides missing paths except for delete conflicts**. Off by default; without it, sync behavior is unchanged.

### The failure mode it fixes

Normal one-way sync detects deletions by diffing local files against the local
sync-state (`.sync-state.<host>.json`). If a note exists on the **server** but
is absent from the local sync-state — because the state was reset, replaced, or
came from another machine — the tool has no record that it ever pushed that
note, so it classifies it as `remote_only` and, in push-only mode, silently
ignores it. The orphaned server note is never hidden, and a
restore→resync→delete→resync cycle does not fix it (no-op pushes are not
registered in state). `--prune` hides these orphaned notes regardless of
sync-state.

### Safety

- **Opt-in only.** Without `--prune`, behavior is 100% unchanged.
- **Prefix-scoped.** Only notes under the synced prefix/folder are considered;
  notes outside it are never touched.
- **Respects `--exclude`.** Excluded paths are handled by the existing exclude
  rules.
- **Loud preview.** Prints `PRUNE: N server notes not present locally will be
  hidden:` with the full list before hiding anything.
- **Honors `--dry-run`.** Lists what would be hidden, hides nothing.
- **Empty-tree guard.** If there are 0 local notes under the prefix but the
  server has notes (a partial or reset local copy), it refuses unless `--force`
  is also given, to avoid wiping the server.

```bash
# Preview what an orphaned-note cleanup would hide
node dist/trip2g-sync.mjs ./docs --prune --dry-run

# Actually hide the orphaned server notes
node dist/trip2g-sync.mjs ./docs --prune
```

## Meta Injection (--meta)

The `--meta` option allows injecting frontmatter fields into all synced files. This is particularly useful for multi-repository setups.

### Example: Multi-repo with different subgraphs

```bash
# Repository 1: Documentation
node dist/trip2g-sync.mjs --folder ./docs --meta subgraph=docs

# Repository 2: Blog
node dist/trip2g-sync.mjs --folder ./blog --meta subgraph=blog --meta author=Team

# Repository 3: Team wiki
node dist/trip2g-sync.mjs --folder ./wiki --meta subgraph=team-wiki --meta team=backend
```

### How it works

1. **Files without frontmatter** - a new frontmatter block is created:
   ```markdown
   ---
   subgraph: docs
   ---
   # Content
   ```

2. **Files with existing frontmatter** - fields are added or updated:
   ```markdown
   ---
   title: My Note
   subgraph: docs    ← added or overwritten
   ---
   ```

3. **Existing fields are overwritten** - if a file has `subgraph: old`, it becomes `subgraph: docs`.

**Note:** Meta injection only affects the content sent to the server. Local files are NOT modified.

## Conflict Resolution

| Mode | Behavior |
|------|----------|
| `local` | Keep local version, push to server (default) |
| `remote` | Keep remote version, overwrite local |
| `skip` | Skip conflicting files |
| `fail` | Exit with error on first conflict (useful for CI) |

## Exit Status

| Code | Meaning |
|------|---------|
| `0` | Every operation succeeded |
| `1` | The run failed, wholly or in part: a push, pull, hide or asset transfer failed, a layout has a critical warning, or the CLI could not start |

A partial failure exits `1` after the results are printed. Whatever succeeded is recorded in the sync state; whatever failed stays unsynced and is retried on the next run.

## Examples

### CI/CD Pipeline

```bash
#!/bin/bash
set -e

# Sync documentation on every push
node dist/trip2g-sync.mjs \
  --folder ./docs \
  --api-key "$TRIP2G_API_KEY" \
  --api-url "https://yoursite.com/graphql" \
  --meta subgraph=docs \
  --conflict-resolution fail  # Fail on conflicts in CI
```

### Local Development

```bash
# Watch for changes and sync (using external watcher)
fswatch -o ./vault | xargs -n1 -I{} node dist/trip2g-sync.mjs --folder ./vault --api-key xxx
```

## Sync State

The CLI maintains a sync-state file in the synced folder to track:
- Last synced hash for each file
- Timestamps for change detection

**Per-host files (default):** The filename is derived from the API endpoint host, so syncing the same folder to different servers never shares a cache. For example:

| API URL | State file |
|---------|-----------|
| `http://localhost:8081/_system/graphql` | `.sync-state.localhost_8081.json` |
| `https://trip2g.com/graphql` | `.sync-state.trip2g.com.json` |

**Custom path:** Use `--state-file` (`-s`) to override the path. A relative path is resolved inside the synced folder; an absolute path is used as-is.

```bash
# Use a custom state file
node dist/trip2g-sync.mjs --folder ./vault --state-file .sync-state.ci.json

# Absolute path
node dist/trip2g-sync.mjs --folder ./vault --state-file /tmp/my-sync-state.json
```

These files should be added to `.gitignore` if you don't want to share sync state across machines. A glob pattern covers all variants:

```
.sync-state*.json
```

## Development

### Sync tests

From the repository root, run `npm test` for compatibility or `npm test -- --config vitest.contract.config.ts` for whole-run atomicity. Both use temporary vaults, a loopback HTTP endpoint and a test key. The CLI tests launch `cmd.ts` in a separate process and reopen the saved state to classify the next sync. The fixture checks that note writes and uploads defer commit. The compatibility tests also check that unchanged Markdown triggers an empty push to discover attachments.

The contract suite is expected to fail until an unconfirmed run stops advancing the local base. Two legacy checks deliberately remain in the compatibility suite:

- `../execute.test.ts` ("updates syncState only for successfully pushed files") records the one path listed in a partial response. `atomic-sync.contract.ts` requires neither path to advance.
- `../sync-failures.test.ts` ("a push batch that fails") keeps the other batch's progress. The contract rejects the second batch of 101 edits and requires the first 100 to remain uncommitted too.

`atomic-sync.fixture.ts` returns one confirmed update in two ways: it omits the second note or lists both notes but only the first in `updated`. Neither simulates a push hash mismatch. Only the hide operation selects `hashMismatches` in `../../operations.graphql`.

The fixture drops the commit reply both with and without publishing the new hashes. After acceptance, a second CLI process must not push the same changes again. These tests do not cover a competing edit before restart or prove server-side atomicity.

### CLI commands

```bash
# Run from source
npm run sync -- --folder ./vault --api-key xxx

# Build CLI
npm run build:cli

# Run tests
./scripts/test-sync-cli.sh --api-key YOUR_API_KEY --endpoint http://localhost:8081/graphql
```
