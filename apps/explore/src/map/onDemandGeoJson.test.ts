import { describe, expect, test } from 'bun:test'

process.env.BASE_URL = process.env.BASE_URL ?? '/'
const { LAYER_GROUPS, allUnits } = await import('./layers')
const { OnDemandGeoJson, isGroupShown } = await import('./onDemandGeoJson')

const EMPTY = { type: 'FeatureCollection', features: [] }

describe('on-demand GeoJSON', () => {
  test('the default map downloads only the layers that start switched on', () => {
    const defaults = Object.fromEntries(allUnits().map((unit) => [unit.id, unit.defaultVisible]))
    const loaded = LAYER_GROUPS
      .filter((group) => group.source.type === 'geojson' && isGroupShown(group, defaults))
      .map((group) => group.id)
    expect(loaded).toEqual(['expressways', 'metro'])
  })

  test('a hidden source starts empty and hands out its URL once', () => {
    const state = new OnDemandGeoJson()
    expect(state.initialData('schools', '/data/schools.geojson', false)).toEqual(EMPTY)
    expect(state.take('schools')).toBe('/data/schools.geojson')
    expect(state.take('schools')).toBeNull()
  })

  test('a shown source loads straight away and is not requested again', () => {
    const state = new OnDemandGeoJson()
    expect(state.initialData('metro', '/data/metro.geojson', true)).toBe('/data/metro.geojson')
    expect(state.take('metro')).toBeNull()
  })

  test('a failed download can be retried; unknown sources are ignored', () => {
    const state = new OnDemandGeoJson()
    state.initialData('schools', '/data/schools.geojson', false)
    state.take('schools')
    state.failed('schools')
    state.failed('openmaptiles')
    expect(state.take('schools')).toBe('/data/schools.geojson')
    expect(state.take('openmaptiles')).toBeNull()
  })

  test('a style swap starts the source again', () => {
    const state = new OnDemandGeoJson()
    state.initialData('schools', '/data/schools.geojson', false)
    state.take('schools')
    expect(state.initialData('schools', '/data/schools.geojson', false)).toEqual(EMPTY)
    expect(state.take('schools')).toBe('/data/schools.geojson')
  })
})
