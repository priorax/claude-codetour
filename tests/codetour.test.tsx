import { expect, test } from 'claude-code/testing'

const SRC = ['import x', 'function pay() {', '  charge()', '  save()', '}', 'export {}'].join('\n')

// An in-memory workspace standing for the file system beneath the plugin.
// The engine hands hooks absolute paths under the test's working directory.
const rel = (p: string, files: Record<string, string>) =>
  Object.keys(files).find(k => p === k || p.endsWith(`/${k}`)) ??
  p.replace(/^.*\/(?=\.tours\/)/, '').replace(/^\/.*\/(?=[^/]+\.md$)/, '')

// `git` answers a git argv (without its leading `-c core.quotepath=off`); absent, there is no git.
function workspace(on: any, files: Record<string, string>, git?: (args: string[]) => string | null) {
  on('fs.read', (_: unknown, e: { path: string }) => {
    const k = rel(e.path, files)
    if (!(k in files)) throw new Error(`ENOENT ${k}`)
    return { value: files[k] }
  })
  on('fs.write', (_: unknown, e: { path: string; text: string }) => {
    files[rel(e.path, files)] = e.text
    return { value: undefined }
  })
  on('fs.list', () => ({
    value: Object.keys(files)
      .filter(p => p.startsWith('.tours/'))
      .map(p => ({ name: p.slice(7), kind: 'file', size: 1, mtimeMs: 0, isLink: false })),
  }))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    const k = rel(e.path, files)
    if (k in files) return { value: { kind: 'file', size: files[k]!.length, mtimeMs: 0, isLink: false, version: 1 } }
    const dirs = Object.keys(files).map(f => f.slice(0, f.lastIndexOf('/')))
    if (dirs.some(d => d && (e.path === d || e.path.endsWith(`/${d}`)))) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false, version: 1 } }
    throw new Error(`stat failed: ENOENT`)
  })
  on('fs.exists', (_: unknown, e: { path: string }) => ({ value: rel(e.path, files) in files }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const out = git && e.argv[0] === 'git' ? git(e.argv.slice(3)) : null
    return { value: { exitCode: out === null ? 128 : 0, stdout: out ?? '', stderr: '' } }
  })
  on('clock.after', () => ({ value: { cancel() {} } }))
  on('command.register', () => ({ value: { command: 'tour' } }))
  on('tool.register', (_: unknown, e: { name: string }) => ({ value: { name: `mcp__codetour__${e.name}` } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', () => ({ value: {} }))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
}

const WRITE = {
  tool: 'mcp__codetour__tour_write',
  candidateId: 'payment',
  title: 'Payment',
  steps: [
    { file: 'src/pay.ts', line: 2, title: 'Entry', description: 'Starts here' },
    { file: 'src/pay.ts', line: 3, endLine: 4, description: 'Charges then saves' },
  ],
} as const

test('a flow is recorded only once the person approves it', async ($, on) => {
  const files: Record<string, string> = { 'src/pay.ts': SRC }
  workspace(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const refused = await $.tool.call(WRITE as any)
  expect(JSON.stringify(refused)).toContain('not approved')
  expect(files['.tours/payment.tour']).toBe(undefined)

  await $.command.run({ command: 'tour', args: 'record payment' } as any)
  const bad = await $.tool.call({ ...WRITE, steps: [{ file: 'src/pay.ts', line: 99, description: 'x' }] } as any)
  expect(JSON.stringify(bad)).toContain('outside src/pay.ts')

  await $.tool.call(WRITE as any)
  const tour = JSON.parse(files['.tours/payment.tour']!)
  expect(tour.$schema).toBe('https://aka.ms/codetour-schema')
  expect(tour.steps[0]).toEqual({ file: 'src/pay.ts', line: 2, title: 'Entry', description: 'Starts here' })
  expect(tour.steps[1].line).toBe(4)
  expect(tour.steps[1].selection.start.line).toBe(3)

  const read = await $.tool.call({ tool: 'mcp__codetour__tour_read', tour: 'payment', context: 1 } as any)
  const text = JSON.stringify(read)
  expect(text).toContain('## 2/2')
  expect(text).toContain('>3    charge()')
  expect(text).toContain(' 5  }')
})

test('the pane steps through a tour', async ($, on) => {
  const files: Record<string, string> = {
    'src/pay.ts': SRC,
    '.tours/payment.tour': JSON.stringify({
      title: 'Payment',
      steps: [
        { file: 'src/pay.ts', line: 2, description: 'Starts here' },
        { file: 'src/pay.ts', line: 4, title: 'Save', description: 'Saves it' },
      ],
    }),
  }
  workspace(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({
      plugin: 'codetour',
      component: 'Pane',
      requestId: 'codetour',
      surface,
      props: {
        title: 'Code tours',
        isFocused: true,
        bodyColumns: 80,
        placement: 'dock',
        scroll: { offset: 0, bodyRows: 40 },
        view: {},
      },
    } as any)
    await ui.press({ key: 't-payment.tour' })
    expect((await ui.find({ type: 'Text', text: /Step 1 of 2/ }))?.text).toContain('src/pay.ts:2')
    await ui.press({ key: 'next' })
    expect((await ui.find({ type: 'Text', text: /Step 2 of 2/ }))?.text).toContain('src/pay.ts:4')
    await ui.press({ key: 'finish' })
    expect(await ui.find({ type: 'Text', text: /^Tours$/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('an edit to a toured file asks for a revision once per turn, and a revision needs no new approval', async ($, on) => {
  const files: Record<string, string> = {
    'src/pay.ts': SRC,
    '.tours/payment.tour': JSON.stringify({
      title: 'Payment',
      steps: [{ file: 'src/pay.ts', line: 3, description: 'Charges' }],
    }),
  }
  workspace(on, files)
  on('tool.call', () => ({ result: {} }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const edit = { tool: 'Edit', file_path: '/repo/src/pay.ts', old_string: 'save()', new_string: 'persist()' } as const
  const first = await $.tool.call(edit as any)
  expect((first as any).context?.join('\n')).toContain('"Payment" (payment.tour) step 1 at line 3')
  expect(JSON.stringify(await $.tool.call(edit as any))).not.toContain('codetour:')

  const other = await $.tool.call({ ...edit, file_path: '/repo/src/other.ts' } as any)
  expect(JSON.stringify(other)).not.toContain('codetour:')

  await $.tool.call({
    tool: 'mcp__codetour__tour_write',
    revises: 'Payment',
    title: 'Payment',
    steps: [{ file: 'src/pay.ts', line: 4, description: 'Persists' }],
  } as any)
  expect(JSON.parse(files['.tours/payment.tour']!).steps[0].line).toBe(4)

  const unknown = await $.tool.call({ tool: 'mcp__codetour__tour_write', revises: 'Nope', title: 'x', steps: [{ description: 'x' }] } as any)
  expect((unknown as any).text).toContain('No tour "Nope" to revise')
})

test('an audit finds dead paths, moved lines and broken tour files, and a broken tour can be rewritten', async ($, on) => {
  const files: Record<string, string> = {
    'src/pay.ts': SRC,
    '.tours/payment.tour': JSON.stringify({
      title: 'Payment',
      nextTour: 'Refunds',
      steps: [
        { file: 'src/pay.ts', line: 2, description: 'Entry' },
        { file: 'src/gone.ts', line: 1, description: 'Deleted' },
        { file: 'src/pay.ts', line: 40, description: 'Past the end' },
        { directory: 'lib', description: 'No such folder' },
        { directory: 'src', description: 'A folder' },
      ],
    }),
    '.tours/broken.tour': '{ "title": "Broken", ',
  }
  workspace(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ran = JSON.stringify(await $.command.run({ command: 'tour', args: 'audit' } as any))
  expect(ran).toContain('Audited 2 tours: 2 with problems')
  expect(ran).toContain('broken.tour): not valid JSON')
  expect(ran).toContain('step 2 (src/gone.ts:1): file not found')
  expect(ran).toContain('step 3 (src/pay.ts:40): line 40 is past the end of the file (6 lines)')
  expect(ran).toContain('step 4 (lib/): directory lib not found')
  expect(ran).not.toContain('step 5')
  expect(ran).toContain('nextTour \\"Refunds\\" names no recorded tour')

  const read = JSON.stringify(await $.tool.call({ tool: 'mcp__codetour__tour_read', tour: 'Payment' } as any))
  expect(read).toContain('Audit: this tour may be stale')

  const missing = JSON.stringify(await $.command.run({ command: 'tour', args: 'audit nope' } as any))
  expect(missing).toContain('No tour \\"nope\\"')

  await $.tool.call({
    tool: 'mcp__codetour__tour_write',
    revises: 'broken.tour',
    title: 'Broken',
    steps: [{ file: 'src/pay.ts', line: 3, description: 'Charges' }],
  } as any)
  expect(JSON.parse(files['.tours/broken.tour']!).steps[0].line).toBe(3)
  const after = JSON.stringify(await $.tool.call({ tool: 'mcp__codetour__tour_audit', tour: 'Broken' } as any))
  expect(after).toContain('1 steps, no problems found')
})

test('with git, an audit follows code that moved or was renamed since the tour was committed', async ($, on) => {
  const files: Record<string, string> = {
    'src/pay.ts': ['// header', '// more', ...SRC.split('\n')].join('\n'),
    '.tours/payment.tour': JSON.stringify({
      title: 'Payment',
      steps: [
        { file: 'src/pay.ts', line: 2, description: 'Entry' },
        { file: 'src/pay.ts', line: 1, description: 'Rewritten' },
        { file: 'src/old.ts', line: 1, description: 'Renamed' },
      ],
    }),
  }
  workspace(on, files, args => {
    const cmd = args.join(' ')
    if (cmd.startsWith('status')) return ''
    if (cmd.startsWith('log')) return 'abc1234\n'
    if (cmd.startsWith('diff -M')) return 'M\tsrc/pay.ts\nR100\tsrc/old.ts\tsrc/new.ts\n'
    // line 1 was replaced by three lines: line 1 changed, line 2 moved down by 2
    if (cmd === 'diff -U0 abc1234 -- src/pay.ts') return '@@ -1 +1,3 @@\n-import x\n+// header\n+// more\n+import x\n'
    return null
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const out = JSON.stringify(await $.tool.call({ tool: 'mcp__codetour__tour_audit' } as any))
  expect(out).toContain('3 problems, checked against changes since abc1234')
  expect(out).toContain('step 1 (src/pay.ts:2): the code moved: lines 2 are now 4')
  expect(out).toContain('step 2 (src/pay.ts:1): the focused lines changed since the tour was last committed (abc1234)')
  expect(out).toContain('step 3 (src/old.ts:1): file not found: renamed to src/new.ts')
})

test('a hint section tells other agents about the tours, stays current, and comes out cleanly', async ($, on) => {
  const files: Record<string, string> = {
    'src/pay.ts': SRC,
    'CLAUDE.md': '# Project\n\nUse pnpm.\n',
    '.tours/payment.tour': JSON.stringify({ title: 'Payment', description: 'Charging a card', steps: [{ file: 'src/pay.ts', line: 3, description: 'Charges' }] }),
  }
  workspace(on, files)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  // With only CLAUDE.md present, that is where it goes, below what was there.
  const added = JSON.stringify(await $.command.run({ command: 'tour', args: 'hint' } as any))
  expect(added).toContain('CLAUDE.md: section added')
  expect(files['AGENTS.md']).toBe(undefined)
  expect(files['CLAUDE.md']!.startsWith('# Project\n\nUse pnpm.\n\n<!-- codetour:start -->')).toBe(true)
  expect(files['CLAUDE.md']).toContain('`.tours/payment.tour`: Payment (Charging a card)')

  expect(JSON.stringify(await $.command.run({ command: 'tour', args: 'hint' } as any))).toContain('already up to date')

  // A recorded tour updates the list in place: still one section.
  await $.command.run({ command: 'tour', args: 'record refunds' } as any)
  await $.tool.call({ tool: 'mcp__codetour__tour_write', candidateId: 'refunds', title: 'Refunds', steps: [{ file: 'src/pay.ts', line: 4, description: 'Saves' }] } as any)
  expect(files['CLAUDE.md']).toContain('`.tours/refunds.tour`: Refunds')
  expect(files['CLAUDE.md']!.split('codetour:start').length).toBe(2)

  expect(JSON.stringify(await $.command.run({ command: 'tour', args: 'hint agents' } as any))).toContain('AGENTS.md: created')
  expect(files['AGENTS.md']).toContain('Before tracing a flow')

  expect(JSON.stringify(await $.command.run({ command: 'tour', args: 'hint remove claude' } as any))).toContain('section removed')
  expect(files['CLAUDE.md']).toBe('# Project\n\nUse pnpm.\n')
  expect(JSON.stringify(await $.command.run({ command: 'tour', args: 'hint nonsense' } as any))).toContain('Usage')
})
