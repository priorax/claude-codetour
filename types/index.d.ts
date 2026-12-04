export type Nav = { file: string | null; step: number }
export type TourSummary = {
  file: string
  title: string
  description: string
  steps: number
  isPrimary: boolean
}
export type Candidate = {
  id: string
  title: string
  why: string
  entry?: string
  status: 'proposed' | 'approved'
}

/** Problems the last audit found per tour file; -1 for a file that is not a readable tour. */
export type AuditMarks = Record<string, number>

declare module 'claude-code' {
  interface PluginState {
    codetour: {
      nav: Shaped<Nav>
      tours: Shaped<TourSummary[]>
      candidates: Shaped<Candidate[]>
      audits: Shaped<AuditMarks>
    }
  }
}
