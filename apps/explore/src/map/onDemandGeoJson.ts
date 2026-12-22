import type { FeatureCollection } from 'geojson'
import type { VisibilityState } from '../types'
import { groupUnits, type LayerGroup } from './layers'

/** Whether any toggle of the group is on. */
export function isGroupShown(group: LayerGroup, visibility: VisibilityState): boolean {
  return groupUnits(group).some((unit) => visibility[unit.id] ?? unit.defaultVisible)
}

/**
 * Tracks which GeoJSON sources of one map still wait for their file. A hidden
 * group's source is added empty and its URL is handed out once, when the group
 * is first shown. A failed download becomes available again.
 */
export class OnDemandGeoJson {
  private readonly urls = new Map<string, string>()
  private readonly waiting = new Set<string>()

  /** Data for a source being added (again, after a style swap). */
  initialData(id: string, url: string, shown: boolean): string | FeatureCollection {
    this.urls.set(id, url)
    if (shown) {
      this.waiting.delete(id)
      return url
    }
    this.waiting.add(id)
    return { type: 'FeatureCollection', features: [] }
  }

  /** The URL to load now, or null when it is already loading or loaded. */
  take(id: string): string | null {
    return this.waiting.delete(id) ? (this.urls.get(id) ?? null) : null
  }

  /** The download failed: let the next request try again. */
  failed(id: string): void {
    if (this.urls.has(id)) this.waiting.add(id)
  }
}
