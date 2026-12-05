// Mapping between screenshot pixels (what the model sees) and global display points (what the helper takes).
//
// A geometry records one screenshot: the global point origin of the captured area, the size of that area
// in points, and the pixel size of the image the model received.

export class CoordError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

/**
 * @typedef {object} Geometry
 * @property {'window'|'display'} kind
 * @property {number} originX  global x (points) of the captured area's top-left at capture time
 * @property {number} originY
 * @property {number} width    captured area in points
 * @property {number} height
 * @property {number} imageWidth   pixels the model sees
 * @property {number} imageHeight
 * @property {number} [windowId]
 * @property {{x:number,y:number,width:number,height:number}} [windowFrame] window frame at capture
 * @property {{x:number,y:number}} [regionOffset] captured region's offset inside the window (points)
 * @property {number} [displayId]
 */

/**
 * @param {Geometry} g
 * @param {[number, number]} coordinate screenshot pixels
 * @param {{x:number,y:number,width:number,height:number}} [currentFrame] window frame now, for window geometries
 * @returns {{x:number, y:number}} global points
 */
export function toScreen(g, coordinate, currentFrame) {
  const [px, py] = coordinate
  if (!Number.isFinite(px) || !Number.isFinite(py)) throw new CoordError('BAD_COORDINATE', 'coordinate must be two numbers')
  if (px < 0 || py < 0 || px > g.imageWidth || py > g.imageHeight) {
    throw new CoordError('OUT_OF_BOUNDS', `coordinate [${px}, ${py}] is outside the last screenshot (${g.imageWidth}x${g.imageHeight})`)
  }
  let originX = g.originX
  let originY = g.originY
  if (g.kind === 'window' && currentFrame && g.windowFrame) {
    if (Math.abs(currentFrame.width - g.windowFrame.width) > 2 || Math.abs(currentFrame.height - g.windowFrame.height) > 2) {
      throw new CoordError('WINDOW_CHANGED', 'the window was resized since the last screenshot; take a new screenshot before using coordinates')
    }
    // A moved window keeps window-local coordinates: follow it.
    originX = currentFrame.x + (g.regionOffset?.x ?? 0)
    originY = currentFrame.y + (g.regionOffset?.y ?? 0)
  }
  return {
    x: originX + (px * g.width) / g.imageWidth,
    y: originY + (py * g.height) / g.imageHeight,
  }
}

/** Global points → screenshot pixels (for reporting element positions). Returns undefined when outside. */
export function toImage(g, point) {
  const x = ((point.x - g.originX) * g.imageWidth) / g.width
  const y = ((point.y - g.originY) * g.imageHeight) / g.height
  if (x < 0 || y < 0 || x > g.imageWidth || y > g.imageHeight) return undefined
  return [Math.round(x), Math.round(y)]
}

/** A screenshot-pixel rectangle [x0, y0, x1, y1] → points relative to the geometry's captured area. */
export function regionToLocal(g, region) {
  const [x0, y0, x1, y1] = region
  if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) {
    throw new CoordError('BAD_REGION', 'region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0')
  }
  const cx0 = Math.max(0, x0), cy0 = Math.max(0, y0)
  const cx1 = Math.min(g.imageWidth, x1), cy1 = Math.min(g.imageHeight, y1)
  if (cx1 <= cx0 || cy1 <= cy0) throw new CoordError('OUT_OF_BOUNDS', 'region is outside the last screenshot')
  const sx = g.width / g.imageWidth, sy = g.height / g.imageHeight
  return {
    x: (g.regionOffset?.x ?? 0) + cx0 * sx,
    y: (g.regionOffset?.y ?? 0) + cy0 * sy,
    width: (cx1 - cx0) * sx,
    height: (cy1 - cy0) * sy,
  }
}

/** Pixel size the helper will produce for an area, mirroring CUHelper.targetSize. */
export function targetSize(width, height, scale, maxEdge, maxPixels) {
  let w = width * scale, h = height * scale
  const edge = Math.max(w, h)
  if (edge > maxEdge) { const f = maxEdge / edge; w *= f; h *= f }
  if (w * h > maxPixels) { const f = Math.sqrt(maxPixels / (w * h)); w *= f; h *= f }
  return [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))]
}
