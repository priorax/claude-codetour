# codetour for Claude Code

Records the flows in your code that matter as [CodeTour](https://marketplace.visualstudio.com/items?itemName=vsls-contrib.codetour) files, gives them back to Claude in one call, and lets you step through them in a pane beside the chat.

![A tour step in the Code tours pane](docs/step.png)

## Why

This mod aims for the sweet spot between three things:

- **A semantic graph.** The hops of an important flow (a request path, a payment, auth, a background job) are worked out once and saved. Claude reads the path already mapped instead of inferring it again from n+1 files, so it gets it right more often.
- **Documentation.** Each step has a name and a description, attached to the exact lines it describes, so the docs stay next to the code they explain.
- **A walkthrough.** Steps run in order, the way CodeTour runs them in VS Code, so a person who joins later, or reviews AI-written code, gets the story and not just a list of files.

Tours live in the repository, so their history stays in step with the code. Nothing is indexed separately and nothing needs rebuilding: check out any commit and its tours describe that commit's code. And because a revised tour lands in the same change as the code it describes, a pull request that changes a flow at a high level shows that change in plain English in the tour's diff, where code review can catch it.

It needs nothing else: no MCP server, no external tools, no dependencies. Tours are plain files in the repository, and the mod runs on Claude Code's own plugin API, so it works the same in a cloud session as on your machine, with no setup. Its tools show up as `mcp__codetour__*` only because that's how Claude Code names a plugin's tools.

You decide what is worth recording. Claude proposes flows; it records only the ones you approve. When a later change alters a recorded flow, Claude revises the tour.

## Install

At the prompt of a Claude Code terminal session:

```
/plugin install codetour --marketplace priorax/claude-codetour
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```
claude plugin install codetour --marketplace priorax/claude-codetour
```

In the desktop app: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `priorax/claude-codetour`, then **Add plugin**.

## Use it

| You type | What happens |
| --- | --- |
| `/tour` | Opens the **Code tours** pane: the recorded tours and any proposed flows. |
| `/tour discover [area]` | Claude surveys the code for flows worth a tour and proposes them. It does not trace them. |
| `/tour record <flow>` | Claude traces that flow and records it. Typing it counts as your approval. |
| `/tour hint [agents \| claude \| both]` | Writes a short section into `AGENTS.md` and/or `CLAUDE.md` telling any agent to read `.tours/` before tracing a flow, and to update a tour when it changes the tour's code. `/tour hint remove` takes it out. |
| `/tour audit [tour]` | Checks every tour (or one) for dead or moved steps, then has Claude check each step against the code and revise what is stale. |
| `/tour <name>` | Starts that tour in the pane. |

In the pane:

- **Audit** (`a`) runs `/tour audit` on every tour; afterwards, a tour with problems shows **⚠ n stale**.
- **Proposed flows** each have **Record** and **Dismiss**. Record approves the flow and Claude traces and saves it.
- In a tour: **Previous** (`p`), **Next** (`n`), **End tour** (`e`), and a **Go to step** picker. On the last step, Next becomes **Next tour** when the tour sets `nextTour`, or **Finish**.
- The step's lines are boxed, with a few lines of code around them.

![Stepping through a tour](docs/tour.gif)

## What Claude gets

Four tools, and a short note in the system prompt listing the recorded tours:

- **`tour_read`** returns a whole tour in one result: each step's description and its code, the focus lines marked `>`. If the code has moved under a step, it says so at the top.
- **`tour_audit`** checks tours for stale steps without changing them (see below).
- **`tour_propose`** puts candidate flows in your pane. Claude is told to stop there.
- **`tour_write`** saves a tour. A new tour needs a flow you approved. Every step's file and lines are checked, and a bad step is refused with the reason. A tour that already exists may be revised (`revises`) without asking again.

**Keeping tours current.** When Claude edits a file a tour step points at, the edit's result tells Claude which tours and steps use it (once per tour per turn). If the change significantly alters the flow, or only shifts its lines, Claude revises the tour in the same task, and you get a toast when it does.

**Auditing tours changed outside Claude.** People edit code by hand, other agents don't know about tours, and shell edits skip the revision note, so a tour can drift without anyone being told. `/tour audit` catches that. First it checks each step mechanically:

- the file or directory still exists, and the lines are inside the file and not blank;
- the `.tour` file is valid JSON, and `nextTour` names a real tour;
- with git, against the commit the tour was last committed in: a file renamed (with its new path) or deleted since, focus lines that were rewritten, and code that only moved (with its new line numbers).

Then Claude reads each tour, checks that every description is still true of the code, revises the tours that need it (no approval needed), and confirms with `tour_audit`. A tour that no longer parses can be rewritten too. The git checks are skipped when there is no git, or while the tour file has uncommitted changes, since a freshly written tour was just checked.

**Telling other agents.** Agents without this mod (Codex, Cursor, Claude Code without the plugin) don't know the tours exist. `/tour hint` writes a short, tool-agnostic section between `<!-- codetour:start -->` and `<!-- codetour:end -->` markers: what a `.tour` file holds, to read the matching tour before tracing a flow, and to fix a tour's lines and descriptions in the same change as the code. With no argument it goes into whichever of `AGENTS.md` and `CLAUDE.md` exist, or creates `AGENTS.md` if neither does. It also lists the recorded tours. Running it again updates the section in place, and the list stays current by itself whenever Claude records or revises a tour.

## The files

Tours are plain CodeTour files in `.tours/` at the workspace root, so the VS Code extension opens them as they are. Commit them with your code. This repository has one: `.tours/how-a-tour-is-recorded.tour` walks through the mod itself.

## Limits

- Proposed flows last for the session; recorded tours are files and last.
- Steps point at line numbers. Claude is told to revise a tour when its own edits touch it, but an edit made outside Claude can leave a step pointing at the wrong line until you run `/tour audit`. Without git, the audit catches only dead paths and lines past the end or blank; a step that now sits on the wrong code is left to Claude's review.
- Edits made through shell commands (`sed`, scripts) don't trigger the revision note; Edit and Write do. `tour_read` still flags the steps they leave stale.

## Develop

```
claude --plugin-dir /path/to/claude-codetour   # load it from your checkout
claude plugin test .                           # run the tests
claude plugin validate .
```

The GIF is recorded with [asciinema](https://asciinema.org) and [agg](https://github.com/asciinema/agg):

```
asciinema rec --headless --idle-time-limit 2 --window-size 140x40 -c "expect docs/record-demo.exp" docs/tour.cast
agg --speed 1.2 --font-size 14 docs/tour.cast docs/tour.gif
```

## License

MIT
