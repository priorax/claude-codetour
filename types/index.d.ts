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

declare module 'claude-code' {
  interface PluginState {
    codetour: {
      nav: Shaped<Nav>
      tours: Shaped<TourSummary[]>
      candidates: Shaped<Candidate[]>
    }
  }
}
