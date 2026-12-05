import { Color, SRGBColorSpace } from 'three'

/** Recolours a colour in place. */
export type Tone = (colour: Color) => Color

/** Leaves every colour as it is: the island in its own colours. */
export const fullColour: Tone = (colour) => colour

/**
 * The island in one colour: every voxel keeps its brightness and takes `hex`'s hue, from deep ink in
 * the shadows through `hex` and a soft tint of it to near paper in the highlights.
 */
export function monochrome(hex: number): Tone {
  const hsl = { h: 0, s: 0, l: 0 }
  new Color().setHex(hex, SRGBColorSpace).getHSL(hsl, SRGBColorSpace)
  // Each stop holds its sRGB values, so the ramp blends the way the eye reads brightness.
  const values = (colour: Color) => { const v = new Color(); colour.getRGB(v, SRGBColorSpace); return v }
  const stop = (s: number, l: number) => values(new Color().setHSL(hsl.h, s, l, SRGBColorSpace))
  // Four stops, weighted to the light end: deep ink, the colour itself, a soft tint, then near paper.
  const ramp: [number, Color][] = [
    [0, stop(Math.min(1, hsl.s * 0.9), 0.16)],
    [0.3, values(new Color().setHex(hex, SRGBColorSpace))],
    [0.68, stop(Math.min(1, hsl.s * 0.75), 0.78)],
    [1, stop(Math.min(1, hsl.s * 0.6), 0.965)],
  ]
  const srgb = new Color()
  const out = new Color()
  return (colour) => {
    colour.getRGB(srgb, SRGBColorSpace)
    const luma = 0.2126 * srgb.r + 0.7152 * srgb.g + 0.0722 * srgb.b
    // Stretched a little, so greens, blues and whites that sit close in brightness still read apart.
    const t = Math.min(1, Math.max(0, (luma - 0.2) / 0.74))
    let k = 1
    while (k < ramp.length - 1 && t > ramp[k][0]) k++
    const [t0, c0] = ramp[k - 1], [t1, c1] = ramp[k]
    out.copy(c0).lerp(c1, (t - t0) / (t1 - t0))
    return colour.setRGB(out.r, out.g, out.b, SRGBColorSpace)
  }
}

/** A tone as an sRGB hex, for colours handed straight to shaders and lights. */
export const toneHex = (tone: Tone, hex: number) => tone(new Color().setHex(hex, SRGBColorSpace)).getHex(SRGBColorSpace)

/** The island's three looks through the day. */
export type Look = 'colour' | 'dusk' | 'night'

/** The ink each one-colour look prints in: indigo for dusk, midnight navy for night. */
export const LOOK_INKS = { dusk: 0x4f46c8, night: 0x1e2a5a } as const

/** Local hours where each look begins, through one day. */
export const LOOK_HOURS = { dusk: 6, colour: 12, eveningDusk: 16, night: 19 } as const

/**
 * Which look the island wears at a local time, `hour` from 0 to 24: full colour in the bright middle
 * of the day, indigo for the softer light either side of it, and navy through the night.
 */
export function lookAt(hour: number): Look {
  const h = ((hour % 24) + 24) % 24
  if (h >= LOOK_HOURS.night || h < LOOK_HOURS.dusk) return 'night'
  if (h >= LOOK_HOURS.colour && h < LOOK_HOURS.eveningDusk) return 'colour'
  return 'dusk'
}

/** How the island is recoloured for a look: not at all in full colour, otherwise in its one ink. */
export const toneFor = (look: Look): Tone => (look === 'colour' ? fullColour : monochrome(LOOK_INKS[look]))
