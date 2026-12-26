# mods

Claude Code mods: plugins of function hooks that draw inside a terminal
session.

| Mod | What it does |
|---|---|
| `cw-chart` | `/cw-chart <widget.json>` opens a CloudWatch metric widget in a pane. The pane has 1h/6h/24h ranges, pan, refresh, and a strip you click to put a timestamp in the prompt. A widget with a fixed `start`/`end` opens as that window. Without them, or after you pick a range, it is live and re-fetches every minute. |
| `image-mirror` | Draws each PNG that Claude reads inline in the transcript, under its Read row. |
| `issue-links` | Turns `#123` and `PROJ-123` in Claude's replies into links. A number becomes a link once the session has shown a PR or issue URL with that number, from one repo only. A Jira key becomes a link once the session has shown a ticket URL from the same project. Other numbers and keys stay plain text. In cmux, it also links each folder that a reply names, and each file named after a folder that holds it. Plain-click a folder to browse it in a pane beside the chat: the arrows move, Enter opens, `^` goes up and Esc closes. Plain-click a file to open it in a cmux tab, where Markdown is drawn formatted. |

## Install

At the prompt of a terminal session:

```
/plugin install cw-chart --marketplace voitta-ai/mods
/plugin install image-mirror --marketplace voitta-ai/mods
/plugin install issue-links --marketplace voitta-ai/mods
```

Answer `y` to add the marketplace, then choose a scope.

## Requirements

- Pictures need a terminal with the kitty graphics protocol (kitty, Ghostty).
  Other terminals show the picture's alt text.
- `cw-chart` runs `aws cloudwatch get-metric-widget-image` with your default
  AWS credentials. They need `cloudwatch:GetMetricWidgetImage`.
- `issue-links` needs a terminal that supports hyperlinks (OSC 8). Where Claude
  Code does not detect that support, it draws the URL in parentheses after each
  link. If your terminal does support them, set `FORCE_HYPERLINK` to `1` under
  `env` in `~/.claude/settings.json`.
- The folder and file links of `issue-links` need cmux and Claude Code's
  fullscreen mode (`/tui fullscreen`). While the prompt holds text, the pane
  opens without the keyboard: press `ctrl+x tab` to use the arrows.
- In cmux, the two clicks go to different programs. In fullscreen mode, a plain
  click goes to Claude Code and its mods. A Cmd-click goes to cmux alone. Use a
  plain click on a folder: a Cmd-click opens it in Finder, and cmux has no
  setting for that. On `#123` and `PROJ-123`, both clicks follow cmux's browser
  settings.

## Developing

Run a mod from its folder with `claude --plugin-dir <mod folder>`, or link it
into the session's dev-mods folder for hot reload. Check a mod with
`claude plugin validate <mod folder>`. CI runs the same check on every push
and pull request.

## Releasing

A mod's `version` in its `.claude-plugin/plugin.json` is the cache key that
installs use. A PR that changes a mod must bump that mod's version, or CI
fails the PR. When the PR merges, CI tags `<mod>-v<version>` and creates a
GitHub release. The release notes are the titles of the merged PRs, so write
each PR title as a release note.

## License

MIT
