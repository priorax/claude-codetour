---
name: code-tours
description: 'Use the CodeTour files in .tours/ to understand and keep current the flows a repository has recorded. Use when a repository has a .tours/ folder and you are about to trace how a request, payment, auth check, job or other flow moves through the code; when you change code that a tour step points at; when the person asks to check, audit, fix or refresh tours; or when a tour looks stale (missing file, wrong line, behaviour its description no longer matches).'
license: MIT
---

# Code tours

A repository that uses this skill records its important flows as [CodeTour](https://aka.ms/codetour-schema) files in `.tours/` at the workspace root. Each tour walks through one flow, step by step, in execution order. Tours are committed with the code, so a tour describes the code of the commit it sits in. When the two disagree, the tour is wrong and needs fixing, not the code.

## The file format

A `.tour` file is JSON:

```json
{
  "$schema": "https://aka.ms/codetour-schema",
  "title": "Checkout payment",
  "description": "How a checkout request becomes a captured charge.",
  "steps": [
    {
      "file": "src/routes/checkout.ts",
      "line": 42,
      "selection": { "start": { "line": 38, "character": 1 }, "end": { "line": 42, "character": 3 } },
      "title": "Route handler",
      "description": "Validates the cart and hands it to `PaymentService.charge`."
    }
  ],
  "isPrimary": false,
  "nextTour": "Refunds"
}
```

- `file` is relative to the workspace root. A step may instead have `directory` (about a folder) or neither (a plain narrative step).
- `line` is 1-based and is the **last** line of the step's code. CodeTour draws the comment under it. `selection` is present only when the step covers a range. Its `start.line` is the first line and `end.line` equals `line`.
- `description` is markdown: what happens at this step and what it passes to the next.
- `nextTour` names another tour's `title`. `isPrimary` marks the tour to start with.

## Reading a flow

Before tracing a flow through the code, check `.tours/` for a tour that covers it, by title and description. If one does, read it first: it gives every hop in order, with the lines to look at, so you read those lines instead of searching.

- If the `mcp__codetour__tour_read` tool is available, call it with the tour's title. It returns every step with its code inline in one result, and it lists any steps it finds stale at the top.
- Otherwise, read the `.tour` file, then read each step's lines.

Trust a tour only as far as it checks out. If a step's code doesn't match its description, treat the tour as stale: fix it (below) or tell the person.

## Keeping tours current

When you change code that a tour step points at, update the tour **in the same change**:

- **Lines moved** (code added or removed above it): fix `line`, and `selection` if there is one, so that the step covers the same code.
- **File renamed or moved**: fix `file`.
- **Behaviour changed**: rewrite the `description`, and the `title` if it no longer fits.
- **The flow changed** (a hop added, removed or rerouted): add, remove or reorder steps so the tour still follows the real path.

If the `mcp__codetour__tour_write` tool is available, use it with `revises` set to the tour's file name and the full updated steps. It checks every path and line, and a revision needs no approval. Otherwise, edit the JSON by hand and keep it valid: one object, double-quoted keys, no trailing commas, and the format above.

Don't create a new tour unless the person asks for one. To suggest a flow worth recording, propose it, with `mcp__codetour__tour_propose` if available, and let the person decide.

## Auditing tours

People edit code by hand, and other tools don't know tours exist, so tours drift without anyone being told. When asked to audit or refresh tours, or when a tour looks wrong:

1. **Check paths mechanically.** If the `mcp__codetour__tour_audit` tool is available, call it. Otherwise, check each step yourself:
   - the `file` or `directory` exists;
   - `line` (and `selection`) fall inside the file, and the lines aren't blank;
   - the `.tour` parses as JSON;
   - `nextTour` names a real tour.

   With git, compare against the commit the tour was last changed in (`git log -1 --format=%h -- .tours/<tour>`). Then `git diff -M --name-status <commit>` shows files renamed or deleted since. `git diff -U0 <commit> -- <file>` shows whether a step's lines were rewritten, or only shifted by hunks above them.
2. **Check meaning.** For each step, read its code and ask: is this still the code the title and description talk about, and is the description still true of it? Follow moved code to where it is now by searching for the function or symbol the step names.
3. **Fix** each stale tour as described in "Keeping tours current". Drop a step whose code is gone. If a whole flow no longer exists, don't delete the tour: tell the person.
4. **Report** briefly, tour by tour: unchanged, or what you fixed.
