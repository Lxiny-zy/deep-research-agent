import {
  BUILTIN_TEMPLATE_META,
  USER_FACING_BUILTIN_NAMES,
  isCustomWorkflow,
  isUserFacingBuiltin,
  isUserFacingWorkflow,
  normalizeClonedSteps,
} from './workflowTemplates'
import { dependenciesFromEdges, hasSingleTerminalAgent } from '../components/workflowEditorLogic'

describe('workflow template visibility policy', () => {
  it('keeps the public builtin catalog intentionally small', () => {
    expect(USER_FACING_BUILTIN_NAMES).toEqual(['deep', 'quick', 'hsi_review'])
    expect(isUserFacingBuiltin('guarded')).toBe(false)
    expect(isUserFacingBuiltin('teams')).toBe(false)
  })

  it('treats custom workflows as user choices without exposing internal builtins', () => {
    expect(isUserFacingWorkflow({ name: 'my-flow', custom: 'True' })).toBe(true)
    expect(isUserFacingWorkflow({ name: 'my-flow', custom: true })).toBe(true)
    expect(isUserFacingWorkflow({ name: 'guarded', custom: 'False' })).toBe(false)
    expect(isUserFacingWorkflow({ name: 'deep', custom: true })).toBe(true)
  })

  it('normalizes serialized custom flags at the UI boundary', () => {
    expect(isCustomWorkflow({ custom: ' TRUE ' })).toBe(true)
    expect(isCustomWorkflow({ custom: 'false' })).toBe(false)
    expect(isCustomWorkflow({})).toBe(false)
  })

  it('ensures every cloneable builtin template (including hsi_review) passes terminal report validation', () => {
    for (const name of USER_FACING_BUILTIN_NAMES) {
      const steps = BUILTIN_TEMPLATE_META[name].steps!
      expect(steps.length).toBeGreaterThan(0)
      const nodeKeys = steps.map((_, index) => `node-${index + 1}`)
      const edges = nodeKeys.slice(1).map((target, index) => ({
        source: nodeKeys[index],
        target,
      }))
      const deps = dependenciesFromEdges(nodeKeys, edges)
      expect(hasSingleTerminalAgent(steps, nodeKeys, deps, new Set(['synthesizer']))).toBe(true)
    }

    expect(
      normalizeClonedSteps([
        { kind: 'agent', agent: 'planner' },
        { kind: 'agent', agent: 'synthesizer' },
        { kind: 'agent', agent: 'critic' },
      ]),
    ).toEqual([
      { kind: 'agent', agent: 'planner' },
      { kind: 'agent', agent: 'synthesizer' },
    ])
  })
})
