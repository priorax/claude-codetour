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
| `/tour <name>` | Starts that tour in the pane. |

In the pane:

- **Proposed flows** each have **Record** and **Dismiss**. Record approves the flow and Claude traces and saves it.
- In a tour: **Previous** (`p`), **Next** (`n`), **End tour** (`e`), and a **Go to step** picker. On the last step, Next becomes **Next tour** when the tour sets `nextTour`, or **Finish**.
- The step's lines are boxed, with a few lines of code around them.

![Stepping through a tour](docs/tour.gif)

## What Claude gets

Three tools, and a short note in the system prompt listing the recorded tours:

- **`tour_read`** returns a whole tour in one result: each step's description and its code, the focus lines marked `>`. If the code has moved under a step, it says so.
- **`tour_propose`** puts candidate flows in your pane. Claude is told to stop there.
- **`tour_write`** saves a tour. A new tour needs a flow you approved. Every step's file and lines are checked, and a bad step is refused with the reason. A tour that already exists may be revised (`revises`) without asking again.

**Keeping tours current.** When Claude edits a file a tour step points at, the edit's result tells Claude which tours and steps use it (once per tour per turn). If the change significantly alters the flow, or only shifts its lines, Claude revises the tour in the same task, and you get a toast when it does.

## The files

Tours are plain CodeTour files in `.tours/` at the workspace root, so the VS Code extension opens them as they are. Commit them with your code. This repository has one: `.tours/how-a-tour-is-recorded.tour` walks through the mod itself.

## Limits

- Proposed flows last for the session; recorded tours are files and last.
- Steps point at line numbers. Claude is told to revise a tour when its own edits touch it, but an edit made outside Claude can leave a step pointing at the wrong line; `tour_read` flags a step whose line is past the end of the file.
- Edits made through shell commands (`sed`, scripts) don't trigger the revision note; Edit and Write do.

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
