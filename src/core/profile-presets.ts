import type { Profile } from './types.ts'

export const PROFILE_PRESETS: readonly Omit<Profile, 'operatorConfirmed'>[] = [
  { id: 'codex-debug', agent: 'codex', model: 'gpt-6.2-sol', effort: 'high', level: 'standard',
    description: 'Investigate a reproducible bug across related files. Trace state and logs, test hypotheses, and add a focused regression check.' },
  { id: 'codex-critical-review', agent: 'codex', model: 'gpt-6.2-astra', effort: 'xhigh', level: 'deep',
    description: 'Review subtle concurrency, data integrity, or architecture tradeoffs. Use when missed edge cases would have significant consequences.' },
  { id: 'cursor-ui', agent: 'cursor', model: 'composer-2.5', effort: null, level: 'standard',
    description: 'Implement a contained UI change across components and styles, with explicit acceptance criteria and local visual checks.' },
  { id: 'cursor-review', agent: 'cursor', model: 'claude-sonnet-5-thinking-high', effort: null, level: 'standard',
    description: 'Review an existing change for regressions, usability, and test gaps. Return prioritized findings supported by code or visual evidence.' },
  { id: 'go-routine', agent: 'opencode', model: 'opencode-go/glm-5.3-flash', effort: null, level: 'routine',
    description: 'Make a small scoped edit, update documentation, or run an existing check with a clear expected result.' },
  { id: 'go-implementation', agent: 'opencode', model: 'opencode-go/kimi-k3', effort: null, level: 'standard',
    description: 'Implement a bounded coding change with clear acceptance criteria and a known test command. Report blockers that require broader decisions.' },
  { id: 'pi-tools', agent: 'pi', model: '', effort: 'off', level: 'routine',
    description: 'Run a procedural task using tools or extensions already configured in Pi. Suitable for a checklist with explicit verification.' },
]
