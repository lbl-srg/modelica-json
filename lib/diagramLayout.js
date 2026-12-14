'use strict'
/**
 * Places components and draws connection lines in the diagram of a class that
 * is translated from a CXF without graphics.
 *
 * Inputs are placed on the left, outputs on the right, and blocks in columns
 * from the inputs to the outputs, in the order of their connections.
 */

/** Distance between the centers of two blocks of 20 by 20, and half of their size. */
const GRID = 40
const HALF_BLOCK = 10
const HALF_CONNECTOR = 20
const LINE_COLORS = { Real: '{0,0,127}', Integer: '{255,127,0}', Boolean: '{255,0,255}' }

const NUMBER = '\\s*([-+]?[0-9.]+(?:[eE][-+]?[0-9]+)?)\\s*'
const EXTENT = new RegExp(`\\bextent\\s*=\\s*\\{\\s*\\{${NUMBER},${NUMBER}\\}\\s*,\\s*\\{${NUMBER},${NUMBER}\\}\\s*\\}`)
const ORIGIN = new RegExp(`\\borigin\\s*=\\s*\\{${NUMBER},${NUMBER}\\}`)
const ROTATION = new RegExp(`\\brotation\\s*=${NUMBER}`)

/** The text in the parentheses that follow `name` in `text`, or null. */
function argumentsOf (text, name) {
  const match = new RegExp(`\\b${name}\\s*\\(`).exec(text)
  if (match === null) return null
  let depth = 1
  for (let i = match.index + match[0].length; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return text.slice(match.index + match[0].length, i)
  }
  return null
}

/**
 * The transformation of a Placement annotation.
 *
 * @param {string} graphics for example `Placement(transformation(extent={{-10,-10},{10,10}}))`
 * @param {boolean} [isIcon=false] read the iconTransformation, if there is one
 * @returns {{extent: number[], origin: number[], rotation: number}|null} null if the annotation
 *     has no transformation with a literal extent
 */
function readPlacement (graphics, isIcon = false) {
  const text = (isIcon ? argumentsOf(graphics, 'iconTransformation') : null) ?? argumentsOf(graphics, 'transformation')
  const extent = text === null ? null : EXTENT.exec(text)
  if (extent === null) return null
  const origin = ORIGIN.exec(text)
  const rotation = ROTATION.exec(text)
  return {
    extent: extent.slice(1).map(Number),
    origin: origin === null ? [0, 0] : origin.slice(1).map(Number),
    rotation: rotation === null ? 0 : Number(rotation[1])
  }
}

/** The position in a diagram of the point (x, y) of the icon, from -100 to 100, of a component. */
function mapPoint (placement, x, y) {
  const [x1, y1, x2, y2] = placement.extent
  const px = x1 + (x + 100) / 200 * (x2 - x1)
  const py = y1 + (y + 100) / 200 * (y2 - y1)
  const angle = placement.rotation * Math.PI / 180
  return [
    placement.origin[0] + px * Math.cos(angle) - py * Math.sin(angle),
    placement.origin[1] + px * Math.sin(angle) + py * Math.cos(angle)
  ].map((value) => Math.round(value * 10) / 10 + 0)
}

/** The Placement annotation of a square component with its center at (x, y) and half its width `half`. */
function placementText (x, y, half) {
  return `Placement(transformation(extent={{${x - half},${y - half}},{${x + half},${y + half}}}))`
}

/**
 * Place the components that have no placement.
 *
 * @param {Array<{name: string, kind: 'input'|'output'|'block', graphics: (string|undefined)}>} components
 * @param {Array<{from: string, to: string}>} connections names of the connectors, such as `add.y`
 * @returns {{placements: Map<string, string>, extent: number[]|null}} the `Placement` of each component
 *     without one, and the extent that the diagram needs, or null if the default extent is enough
 */
function placeComponents (components, connections) {
  const placements = new Map()
  const missing = components.filter((c) => c.graphics === undefined)
  if (missing.length === 0) return { placements, extent: null }
  const placed = components.map((c) => (c.graphics === undefined ? null : readPlacement(c.graphics))).filter((p) => p !== null)
  const right = Math.max(100, ...placed.map((p) => p.origin[0] + Math.max(p.extent[0], p.extent[2])))
  const top = Math.max(100, ...placed.map((p) => p.origin[1] + Math.max(p.extent[1], p.extent[3])))

  const blocks = missing.filter((c) => c.kind === 'block')
  const columns = []
  if (blocks.length === components.filter((c) => c.kind === 'block').length) {
    // The column of a block is the number of blocks that are before it. The number
    // of passes is limited, as the connections of a feedback loop have no end.
    const column = new Map(blocks.map((c) => [c.name, 0]))
    const componentOf = (connector) => connector.split(/[.[]/)[0]
    for (let pass = 0; pass < blocks.length; pass++) {
      let isChanged = false
      for (const { from, to } of connections) {
        const [a, b] = [componentOf(from), componentOf(to)]
        if (a !== b && column.has(a) && column.has(b) && column.get(b) <= column.get(a) && column.get(a) + 1 < blocks.length) {
          column.set(b, column.get(a) + 1)
          isChanged = true
        }
      }
      if (!isChanged) break
    }
    for (const c of blocks) (columns[column.get(c.name)] ??= []).push(c)
  } else {
    // The other blocks have a place, so the new ones are put to the top right, where they can be moved from.
    columns.push(blocks)
  }
  const used = columns.filter((c) => c !== undefined && c.length > 0)
  const isFullLayout = placed.length === 0
  const rows = Math.max(1, ...used.map((c) => c.length), ...['input', 'output'].map((kind) => missing.filter((c) => c.kind === kind).length))
  const halfWidth = isFullLayout ? Math.max(100, (used.length + 1) * GRID / 2) : right
  const halfHeight = isFullLayout ? Math.max(100, (rows + 1) * GRID / 2) : top
  const stack = (list, x, half) => list.forEach((c, i) => placements.set(c.name, placementText(x, halfHeight - GRID * (i + 1), half)))

  used.forEach((column, i) => {
    const x = isFullLayout ? Math.round((i + 0.5 - used.length / 2) * GRID) : halfWidth - GRID / 2
    stack(column, x, HALF_BLOCK)
  })
  stack(missing.filter((c) => c.kind === 'input'), -halfWidth - HALF_CONNECTOR, HALF_CONNECTOR)
  stack(missing.filter((c) => c.kind === 'output'), halfWidth + HALF_CONNECTOR, HALF_CONNECTOR)
  const bottom = Math.min(-100, ...[...placements.keys()].map((name, i) => readPlacement(placements.get(name)).extent[1]))
  const extent = [-Math.max(100, halfWidth), bottom, Math.max(100, halfWidth), Math.max(100, halfHeight)]
  return { placements, extent: extent.every((v) => Math.abs(v) === 100) ? null : extent }
}

/**
 * The position of a connector in the diagram.
 *
 * @param {string|undefined} graphics placement of the component, or of the connector if it belongs to the class
 * @param {Object|null} connector for a connector of a component, its `graphics` in its own class, if they are
 *     known, and `isOutput`, which tells on which side of the component it is otherwise
 * @returns {number[]|null}
 */
function connectorPosition (graphics, connector) {
  const placement = graphics === undefined ? null : readPlacement(graphics)
  if (placement === null) return null
  if (connector === null) return mapPoint(placement, 0, 0)
  const own = connector.graphics === undefined ? null : readPlacement(connector.graphics, true)
  return own === null ? mapPoint(placement, connector.isOutput ? 120 : -120, 0) : mapPoint(placement, ...mapPoint(own, 0, 0))
}

/** The `Line` annotation between two positions, with horizontal and vertical segments. */
function lineAnnotation (from, to, dataType) {
  const middle = Math.round((from[0] + to[0]) / 2)
  const points = from[1] === to[1] || from[0] === to[0]
    ? [from, to]
    : [from, [middle, from[1]], [middle, to[1]], to]
  return `Line(points={${points.map((p) => `{${p.join(',')}}`).join(',')}}, color=${LINE_COLORS[dataType] ?? LINE_COLORS.Real})`
}

module.exports.readPlacement = readPlacement
module.exports.placeComponents = placeComponents
module.exports.connectorPosition = connectorPosition
module.exports.lineAnnotation = lineAnnotation
