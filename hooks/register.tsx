import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

import type { Candidate, Nav, TourSummary } from '../types'

const PANE = 'codetour'
const DIR = '.tours'
const SCHEMA = 'https://aka.ms/codetour-schema'

// Change a tag when that value's fields change: it declines what an earlier version stored.
const nav = atom({ plugin: 'codetour', key: 'nav' } as const, { file: null, step: 0 } as Nav, {
  shape: 'nav-1',
})
const tours = atom({ plugin: 'codetour', key: 'tours' } as const, [] as TourSummary[], {
  shape: 'tours-1',
})
const candidates = atom({ plugin: 'codetour', key: 'candidates' } as const, [] as Candidate[], {
  shape: 'candidates-1',
})

// CodeTour's own file format (https://aka.ms/codetour-schema); lines are 1-based.
type Pos = { line: number; character: number }
type Step = {
  file?: string
  directory?: string
  line?: number
  selection?: { start: Pos; end: Pos }
  title?: string
  description: string
}
type Tour = {
  $schema?: string
  title: string
  description?: string
  steps: Step[]
  isPrimary?: boolean
  nextTour?: string
}

type WriteArgs = {
  candidateId?: string
  revises?: string
  title: string
  description?: string
  isPrimary?: boolean
  nextTour?: string
  steps: {
    file?: string
    line?: number
    endLine?: number
    directory?: string
    title?: string
    description: string
  }[]
}
type ProposeArgs = { candidates: { title: string; why: string; entry?: string }[] }
type ReadArgs = { tour: string; context?: number }

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'tour'

// Trust boundary: paths come from the model; keep them inside the workspace.
const isSafePath = (p: unknown): p is string =>
  typeof p === 'string' &&
  p !== '' &&
  !p.startsWith('/') &&
  !/^[a-zA-Z]:/.test(p) &&
  !p.split(/[\\/]/).includes('..')

const isLine = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1

const focusOf = (s: Step): [number, number] | null =>
  s.selection
    ? [s.selection.start.line, s.selection.end.line]
    : s.line
      ? [s.line, s.line]
      : null

const stepLabel = (s: Step, i: number) =>
  s.title ??
  (s.file ? `${s.file}:${s.line ?? ''}` : (s.directory ?? `Step ${i + 1}`))

const where = (s: Step) => {
  const f = focusOf(s)
  if (s.file) return f ? `${s.file}:${f[0]}${f[1] !== f[0] ? `-${f[1]}` : ''}` : s.file
  return s.directory ? `${s.directory}/` : ''
}

type Excerpt = { start: number; before: string[]; focus: string[]; after: string[] }

async function excerpt($: EngineInterface, s: Step, ctx: number): Promise<Excerpt | string | null> {
  const f = focusOf(s)
  if (!s.file || !f) return null
  let text: string
  try {
    text = await $.fs.read(s.file)
  } catch {
    return `(file not found: ${s.file})`
  }
  const lines = text.split('\n')
  if (f[0] > lines.length) return `(line ${f[0]} is past the end of ${s.file}: the tour may be stale)`
  const end = Math.min(f[1], lines.length)
  const start = Math.max(1, f[0] - ctx)
  return {
    start,
    before: lines.slice(start - 1, f[0] - 1),
    focus: lines.slice(f[0] - 1, end),
    after: lines.slice(end, Math.min(lines.length, end + ctx)),
  }
}

// Cuts each line to `room` characters, so a bordered excerpt never wraps or vanishes.
const fit = (lines: string[], room: number) =>
  lines.map(l => (l.length > room ? `${l.slice(0, Math.max(1, room - 1))}…` : l)).join('\n')

async function loadTour($: EngineInterface, file: string): Promise<Tour> {
  return JSON.parse(await $.fs.read(`${DIR}/${file}`)) as Tour
}

async function refreshTours($: EngineInterface): Promise<TourSummary[]> {
  const entries = await $.fs.list(DIR).catch(() => [])
  const list: TourSummary[] = []
  for (const entry of entries) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.tour')) continue
    try {
      const t = await loadTour($, entry.name)
      list.push({
        file: entry.name,
        title: t.title ?? entry.name,
        description: t.description ?? '',
        steps: t.steps?.length ?? 0,
        isPrimary: t.isPrimary === true,
      })
    } catch {
      // An unreadable or invalid .tour is left out of the list, not fatal.
    }
  }
  list.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.title.localeCompare(b.title))
  await update($, tours, () => list)
  return list
}

const findTour = (list: TourSummary[], q: string) => {
  const k = q.trim().toLowerCase()
  return list.find(
    t => t.file.toLowerCase() === k || t.file.toLowerCase() === `${k}.tour` || t.title.toLowerCase() === k,
  )
}

/** The tour with each step's code inline: what lets Claude skip reading n files. */
async function formatTour($: EngineInterface, file: string, t: Tour, ctx: number) {
  const out = [`# ${t.title} (${DIR}/${file}, ${t.steps.length} steps)`]
  if (t.description) out.push(t.description)
  for (const [i, s] of t.steps.entries()) {
    out.push('', `## ${i + 1}/${t.steps.length} ${s.title ?? ''}${s.title ? ' — ' : ''}${where(s)}`, s.description)
    const ex = await excerpt($, s, ctx)
    if (typeof ex === 'string') out.push(ex)
    else if (ex) {
      const all = [...ex.before, ...ex.focus, ...ex.after]
      const width = String(ex.start + all.length).length
      const focusFrom = ex.start + ex.before.length
      out.push(
        '```',
        ...all.map((l, j) => {
          const n = ex.start + j
          const mark = n >= focusFrom && n < focusFrom + ex.focus.length ? '>' : ' '
          return `${mark}${String(n).padStart(width)}  ${l}`
        }),
        '```',
      )
    }
  }
  return out.join('\n')
}

/** Validates the model's steps against the files and builds a CodeTour file. */
async function buildTour($: EngineInterface, a: WriteArgs): Promise<Tour | string> {
  if (typeof a.title !== 'string' || !a.title.trim()) return 'title is required'
  if (!Array.isArray(a.steps) || a.steps.length === 0) return 'steps must be a non-empty list'
  const steps: Step[] = []
  for (const [i, s] of a.steps.entries()) {
    const at = `step ${i + 1}`
    if (typeof s.description !== 'string' || !s.description.trim()) return `${at}: description is required`
    const base = { ...(s.title ? { title: s.title } : {}), description: s.description }
    if (s.file !== undefined) {
      if (!isSafePath(s.file)) return `${at}: file must be a path relative to the workspace root`
      let lines: string[]
      try {
        lines = (await $.fs.read(s.file)).split('\n')
      } catch {
        return `${at}: ${s.file} does not exist`
      }
      if (s.line === undefined) {
        steps.push({ file: s.file, ...base })
        continue
      }
      if (!isLine(s.line) || s.line > lines.length) return `${at}: line ${s.line} is outside ${s.file} (1-${lines.length})`
      const end = s.endLine ?? s.line
      if (!isLine(end) || end < s.line || end > lines.length) return `${at}: endLine ${s.endLine} must be between ${s.line} and ${lines.length}`
      steps.push({
        file: s.file,
        line: end, // CodeTour shows its comment under `line`, the end of the range
        ...(end > s.line
          ? {
              selection: {
                start: { line: s.line, character: 1 },
                end: { line: end, character: (lines[end - 1] ?? '').length + 1 },
              },
            }
          : {}),
        ...base,
      })
    } else if (s.directory !== undefined) {
      if (!isSafePath(s.directory)) return `${at}: directory must be a path relative to the workspace root`
      steps.push({ directory: s.directory, ...base })
    } else steps.push(base)
  }
  return {
    $schema: SCHEMA,
    title: a.title.trim(),
    ...(a.description ? { description: a.description } : {}),
    steps,
    ...(a.isPrimary ? { isPrimary: true } : {}),
    ...(a.nextTour ? { nextTour: a.nextTour } : {}),
  }
}

const recordPrompt = (c: Candidate) =>
  [
    `Trace this flow through the code and record it as a code tour: "${c.title}".`,
    c.why && `Why it matters: ${c.why}`,
    c.entry && `Start at: ${c.entry}`,
    'Follow the real call path from its entry point to where it ends (persistence, response, side effects), reading only what you need.',
    `Then call mcp__codetour__tour_write with candidateId "${c.id}" and one step per hop, in execution order: file, line (endLine for a range), a short title, and a description of what happens there and what it hands to the next step. Aim for 4 to 15 steps.`,
  ]
    .filter(Boolean)
    .join('\n')

const discoverPrompt = (area: string) =>
  [
    `Survey ${area ? `"${area}" in ` : ''}this codebase for valuable flows worth recording as code tours: request paths, payments and other transactions, auth, data writes, background jobs, integrations.`,
    'Skip flows that a tour in .tours/ already covers. Read entry points and routing, not every file.',
    'Then call mcp__codetour__tour_propose with the best candidates (at most 8), each with a title, why it is worth a tour, and its entry point as file:line.',
    'Do not trace or record them: the person picks which ones to record.',
  ].join('\n')

/** Tour steps that point at `path`, for tours not yet named this turn. */
async function revisionNote($: EngineInterface, path: string, named: Set<string>): Promise<string | null> {
  if (path.includes(`/${DIR}/`) || path.startsWith(`${DIR}/`)) return null
  const hits: string[] = []
  for (const t of await read($, tours)) {
    if (named.has(t.file)) continue
    let tour: Tour
    try {
      tour = await loadTour($, t.file)
    } catch {
      continue
    }
    const steps = tour.steps
      .map((s, i) => ({ s, i }))
      .filter(({ s }) => s.file && (path === s.file || path.endsWith(`/${s.file}`)))
    if (steps.length === 0) continue
    named.add(t.file)
    hits.push(`"${t.title}" (${t.file}) step${steps.length > 1 ? 's' : ''} ${steps.map(({ s, i }) => `${i + 1}${s.line ? ` at line ${s.line}` : ''}`).join(', ')}`)
  }
  if (hits.length === 0) return null
  return [
    `codetour: this file is part of recorded tours: ${hits.join('; ')}.`,
    'If your change significantly alters that flow (a step added, removed, moved or renamed, or the path now goes elsewhere), revise the tour before you finish: call mcp__codetour__tour_read, then mcp__codetour__tour_write with revises set to the tour file and the full updated steps.',
    'If only line numbers shifted, update them the same way so the tour still points at the right code.',
  ].join(' ')
}

async function withRevisionNote(
  $: EngineInterface,
  path: string,
  ran: ToolCallResult,
  named: Set<string>,
): Promise<ToolCallResult> {
  if ('deny' in ran && ran.deny !== undefined) return ran
  if (ran.isError) return ran
  const note = await revisionNote($, path, named)
  return note ? { ...ran, context: [...(ran.context ?? []), note] } : ran
}

// A command.run hook holds the turn a prompt would wait on: send it once the hook returns.
function submitLater($: EngineInterface, text: string) {
  void $.clock.after(0, () => void $.prompt.submit({ text }))
}

async function addCandidates($: EngineInterface, list: Omit<Candidate, 'id'>[]) {
  await update($, candidates, old => {
    const next = [...old]
    for (const c of list) {
      const id = slug(c.title)
      const i = next.findIndex(o => o.id === id)
      // A re-proposal never takes back an approval.
      if (i >= 0) next[i] = { ...c, id, status: next[i]!.status === 'approved' ? 'approved' : c.status }
      else next.push({ ...c, id })
    }
    return next
  })
}

async function approve($: EngineInterface, c: Candidate) {
  await update($, candidates, old => old.map(o => (o.id === c.id ? { ...o, status: 'approved' } : o)))
  submitLater($, recordPrompt(c))
}

export const register: Register = on => {
  // Tours already named to the model this turn, so a run of edits names each once.
  const named = new Set<string>()

  on('turn.start', ($, e, next) => {
    named.clear()
    return next(e)
  })

  // A reminder that fails never costs the edit: the catch replays what it settled to.
  on('tool.call', { tool: 'Edit' }, async ($, e, next) => withRevisionNote($, e.file_path, await next(e), named)).catch(($, e, next) => next(e))
  on('tool.call', { tool: 'Write' }, async ($, e, next) => withRevisionNote($, e.file_path, await next(e), named)).catch(($, e, next) => next(e))

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tour',
      description: 'Code tours: open the pane, discover flows to record, record one, or start a tour',
      argumentHint: '[discover [area] | record <flow> | <tour name>]',
    })
    await $.tool.register({
      name: 'tour_read',
      title: 'Read code tour',
      isDeferred: false,
      isReadOnly: true,
      description:
        'Read a recorded code tour (.tours/*.tour, CodeTour format) with each step\'s code inline: the whole flow in one call instead of reading each file. Lines marked ">" are the step\'s focus. A stale line is reported, not fatal.',
      inputSchema: {
        type: 'object',
        properties: {
          tour: { type: 'string', description: 'The tour\'s title or file name' },
          context: { type: 'integer', minimum: 0, maximum: 20, description: 'Lines of code around each step (default 3)' },
        },
        required: ['tour'],
      },
    })
    await $.tool.register({
      name: 'tour_propose',
      title: 'Propose code tours',
      isDeferred: false,
      description:
        'Propose flows that may be worth recording as code tours. They appear in the person\'s Code tours pane, where they approve or dismiss each one. Do not trace or record a proposed flow until the person approves it.',
      inputSchema: {
        type: 'object',
        properties: {
          candidates: {
            type: 'array',
            minItems: 1,
            maxItems: 12,
            items: {
              type: 'object',
              properties: {
                title: { type: 'string', description: 'Short name of the flow, e.g. "Checkout payment"' },
                why: { type: 'string', description: 'One line: why this flow is worth a tour' },
                entry: { type: 'string', description: 'Entry point as file:line' },
              },
              required: ['title', 'why'],
            },
          },
        },
        required: ['candidates'],
      },
    })
    await $.tool.register({
      name: 'tour_write',
      title: 'Record code tour',
      isDeferred: false,
      description:
        'Record a flow as a CodeTour file in .tours/ (opens in the VS Code CodeTour extension). A new tour needs candidateId from a proposal the person approved. To revise an existing tour after a change to its flow, pass revises (its file or title) instead, with the full updated steps. Each step is checked against the file: a bad path or line is refused.',
      inputSchema: {
        type: 'object',
        properties: {
          candidateId: { type: 'string', description: 'For a new tour: the id of the approved candidate it records' },
          revises: { type: 'string', description: 'For a revision: the existing tour\'s file or title; it is replaced in place' },
          title: { type: 'string' },
          description: { type: 'string', description: 'What the flow does, end to end (markdown)' },
          isPrimary: { type: 'boolean', description: 'Mark as the repo\'s primary tour' },
          nextTour: { type: 'string', description: 'Title of the tour that follows this one' },
          steps: {
            type: 'array',
            minItems: 1,
            items: {
              type: 'object',
              properties: {
                file: { type: 'string', description: 'Path relative to the workspace root' },
                line: { type: 'integer', minimum: 1, description: '1-based line the step is about' },
                endLine: { type: 'integer', minimum: 1, description: 'Last line of a range, inclusive' },
                directory: { type: 'string', description: 'For a step about a folder rather than a file' },
                title: { type: 'string', description: 'Short step title' },
                description: { type: 'string', description: 'What happens here and what it passes on (markdown)' },
              },
              required: ['description'],
            },
          },
        },
        required: ['title', 'steps'],
      },
    })
    await refreshTours($)
    return next(e)
  })

  on('command.run', { command: 'tour' }, async ($, e) => {
    const [verb = '', ...rest] = e.args.trim().split(/\s+/)
    const arg = rest.join(' ')
    if (verb === 'discover') {
      submitLater($, discoverPrompt(arg))
      void $.ui.open({ id: PANE, title: 'Code tours' })
      return { text: 'Looking for flows worth a tour. They will show in the Code tours pane for you to approve.' }
    }
    if (verb === 'record') {
      if (!arg) return { text: 'Usage: /tour record <flow to trace>' }
      // The person typed the flow, so it is approved already.
      const c: Candidate = { id: slug(arg), title: arg, why: '', status: 'approved' }
      await addCandidates($, [c])
      await approve($, c)
      return { text: `Recording tour: ${arg}` }
    }
    const list = await refreshTours($)
    if (e.args.trim()) {
      const t = findTour(list, e.args)
      if (!t) return { text: `No tour named "${e.args.trim()}". Tours: ${list.map(x => x.title).join(', ') || 'none'}`, isTextDisplayOnly: true }
      await update($, nav, () => ({ file: t.file, step: 0 }))
    }
    await $.ui.open({ id: PANE, title: 'Code tours', focus: true })
    // Display only: opening the pane needs no model turn.
    return { text: 'Code tours pane opened.', isTextDisplayOnly: true }
  })

  on('tool.run', { tool: 'mcp__codetour__tour_read' }, async ($, e) => {
    const a = e as unknown as ReadArgs
    const list = await refreshTours($)
    const t = typeof a.tour === 'string' ? findTour(list, a.tour) : undefined
    if (!t) {
      return {
        result: `No tour "${a.tour}". Recorded tours: ${list.map(x => `"${x.title}" (${x.file})`).join(', ') || 'none'}`,
      }
    }
    const ctx = Math.min(20, Math.max(0, Number.isInteger(a.context) ? a.context! : 3))
    return { result: await formatTour($, t.file, await loadTour($, t.file), ctx) }
  })

  on('tool.run', { tool: 'mcp__codetour__tour_propose' }, async ($, e) => {
    const a = e as unknown as ProposeArgs
    const list = (Array.isArray(a.candidates) ? a.candidates : [])
      .filter(c => typeof c?.title === 'string' && c.title.trim())
      .map(c => ({
        title: c.title.trim(),
        why: typeof c.why === 'string' ? c.why : '',
        ...(typeof c.entry === 'string' ? { entry: c.entry } : {}),
        status: 'proposed' as const,
      }))
    if (list.length === 0) return { deny: 'candidates must hold at least one { title, why }' }
    await addCandidates($, list)
    void $.ui.open({ id: PANE, title: 'Code tours' })
    $.ui.toast(`${list.length} flow${list.length === 1 ? '' : 's'} proposed for code tours: approve them in the pane`)
    return {
      result: `Proposed ${list.length} flow(s) to the person in the Code tours pane. Do not trace or record them; the person will ask for the ones they approve.`,
    }
  })

  on('tool.run', { tool: 'mcp__codetour__tour_write' }, async ($, e) => {
    const a = e as unknown as WriteArgs
    // A tour the person approved once may be revised; a new one needs their approval.
    const existing = typeof a.revises === 'string' ? findTour(await refreshTours($), a.revises) : undefined
    if (a.revises !== undefined && !existing) return { deny: `No tour "${a.revises}" to revise.` }
    const c = existing ? undefined : (await read($, candidates)).find(o => o.id === a.candidateId)
    if (!existing && (!c || c.status !== 'approved')) {
      return {
        deny: `Candidate "${a.candidateId}" is not approved. Propose the flow with tour_propose and wait for the person to approve it, or ask them to run /tour record <flow>.`,
      }
    }
    const tour = await buildTour($, a)
    if (typeof tour === 'string') return { deny: `Tour not written: ${tour}` }
    const file = existing?.file ?? `${slug(tour.title)}.tour`
    await $.fs.write(`${DIR}/${file}`, `${JSON.stringify(tour, null, 2)}\n`)
    if (c) await update($, candidates, old => old.filter(o => o.id !== c.id))
    await refreshTours($)
    $.ui.toast(`${existing ? 'Tour revised' : 'Tour recorded'}: ${tour.title}`)
    return { result: `${existing ? 'Revised' : 'Wrote'} ${DIR}/${file} (${tour.steps.length} steps).` }
  }).catch(() => ({ deny: 'tour_write failed; nothing was recorded.' }))

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const list = await read($, tours)
    const text = [
      '# Code tours',
      'This project keeps CodeTour files in .tours/. Each one traces a single flow step by step.',
      list.length
        ? `Recorded tours:\n${list.map(t => `- "${t.title}" (${t.file}, ${t.steps} steps)${t.description ? `: ${t.description.split('\n')[0]}` : ''}`).join('\n')}\nBefore reading files to work out one of these flows, call mcp__codetour__tour_read: it returns every step with its code in one result.`
        : 'No tours are recorded yet.',
      'When your work shows a valuable flow that no tour covers (a request path, a payment or other transaction, auth, a data write, a background job), propose it with mcp__codetour__tour_propose. The person decides what is worth recording: never call mcp__codetour__tour_write for a new flow they have not approved.',
      'When you change code a tour walks through and the change significantly alters that flow, revise the tour in the same task (mcp__codetour__tour_write with revises). A revision needs no new approval.',
    ].join('\n')
    return { sections: [...composed.sections, { id: 'codetour:tours', text, scope: 'session' }] }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Code, Markdown, Select } = $.ui.resolve(e)
    const at = await read($, nav)
    const list = await read($, tours)
    const pending = await read($, candidates)

    const toList = () => update($, nav, () => ({ file: null, step: 0 }))

    if (!at.file) {
      return (
        <Box flexDirection="column" gap={1}>
          {pending.length > 0 && (
            <Box flexDirection="column">
              <Text bold>Proposed flows</Text>
              {pending.map(c => (
                <Box flexDirection="column" key={`c-${c.id}`}>
                  <Text>
                    {c.title}
                    {c.entry ? <Text dimColor> {c.entry}</Text> : ''}
                  </Text>
                  {c.why ? <Text dimColor>{c.why}</Text> : null}
                  {c.status === 'approved' ? (
                    <Text dimColor>Recording…</Text>
                  ) : (
                    <Box flexDirection="row" gap={1}>
                      <Button key={`rec-${c.id}`} label="Record" variant="primary" onPress={() => approve($, c)} />
                      <Button
                        key={`dis-${c.id}`}
                        label="Dismiss"
                        onPress={() => update($, candidates, old => old.filter(o => o.id !== c.id))}
                      />
                    </Box>
                  )}
                </Box>
              ))}
            </Box>
          )}
          <Box flexDirection="column">
            <Text bold>Tours</Text>
            {list.length === 0 && <Text dimColor>No tours yet. Try /tour discover or /tour record &lt;flow&gt;.</Text>}
            {list.map(t => (
              <Button key={`t-${t.file}`} plain onPress={() => update($, nav, () => ({ file: t.file, step: 0 }))}>
                {t.isPrimary ? '★ ' : ''}
                {t.title} <Text dimColor>{t.steps} steps</Text>
              </Button>
            ))}
          </Box>
          <Button key="refresh" label="Refresh" hotkey="r" onPress={() => refreshTours($)} />
        </Box>
      )
    }

    let tour: Tour
    try {
      tour = await loadTour($, at.file)
    } catch {
      return (
        <Box flexDirection="column">
          <Text color="error">Could not read {DIR}/{at.file}.</Text>
          <Button key="back" label="Back to tours" onPress={toList} />
        </Box>
      )
    }
    const count = tour.steps.length
    const i = Math.min(Math.max(0, at.step), Math.max(0, count - 1))
    const s = tour.steps[i]
    const go = (n: number) => update($, nav, v => ({ ...v, step: n }))
    const next = tour.nextTour ? list.find(t => t.title === tour.nextTour) : undefined
    const ex = s ? await excerpt($, s, 4) : null

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="column">
          <Text bold>{tour.title}</Text>
          <Text dimColor>
            Step {i + 1} of {count}
            {s && where(s) ? ` · ${where(s)}` : ''}
          </Text>
        </Box>
        {s ? (
          <Box flexDirection="column">
            {s.title ? <Text bold>{s.title}</Text> : null}
            <Markdown text={s.description} />
          </Box>
        ) : (
          <Text dimColor>This tour has no steps.</Text>
        )}
        {typeof ex === 'string' && <Text color="warning">{ex}</Text>}
        {ex && typeof ex !== 'string' && (
          <Box flexDirection="column">
            {ex.before.length > 0 && <Code source={ex.before.join('\n')} path={s!.file} startLine={ex.start} wrap="truncate-end" />}
            {/* A truncating Code inside a border draws nothing past its width: cut the lines here. */}
            <Box borderStyle="round" flexDirection="column" width={e.props.bodyColumns}>
              <Code source={fit(ex.focus, e.props.bodyColumns - 9)} path={s!.file} startLine={ex.start + ex.before.length} />
            </Box>
            {ex.after.length > 0 && (
              <Code
                source={ex.after.join('\n')}
                path={s!.file}
                startLine={ex.start + ex.before.length + ex.focus.length}
                wrap="truncate-end"
              />
            )}
          </Box>
        )}
        <Box flexDirection="row" gap={1}>
          {i > 0 && <Button key="prev" label="Previous" hotkey="p" onPress={() => go(i - 1)} />}
          {i < count - 1 && <Button key="next" label="Next" hotkey="n" variant="primary" onPress={() => go(i + 1)} />}
          {i >= count - 1 &&
            (next ? (
              <Button
                key="next-tour"
                label={`Next tour: ${next.title}`}
                hotkey="n"
                variant="primary"
                onPress={() => update($, nav, () => ({ file: next.file, step: 0 }))}
              />
            ) : (
              <Button key="finish" label="Finish" hotkey="n" variant="primary" onPress={toList} />
            ))}
          <Button key="end" label="End tour" hotkey="e" onPress={toList} />
        </Box>
        {count > 1 && (
          <Select
            key="jump"
            label="Go to step"
            value={String(i)}
            options={tour.steps.map((st, j) => ({ value: String(j), label: `${j + 1}. ${stepLabel(st, j)}` }))}
            onSelect={v => go(Number(v))}
          />
        )}
      </Box>
    )
  })
}
