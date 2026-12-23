'use strict'

/** Get the JSON property `p` from the json data `o`
  * If the property does not exist, the function returns null
  */
const getProperty = (p, o) =>
  p.reduce((xs, x) =>
    (xs && xs[x]) ? xs[x] : null, o)

/**
 * Return true if it is graphical annotation
 *
 * @param nameStr name string
 */
function isGraphicAnnotation (nameStr) {
  const graEle = ['Line', 'Text', 'Rectangle', 'Polygon', 'Ellipse', 'Bitmap', 'Placement', 'coordinateSystem', 'graphics']
  const isGraAnn = graEle.some(function (ele) {
    return nameStr === ele
  })
  return isGraAnn
}

/**
 * Return graphical annotation object
 *
 * @param name name string
 * @param mod modification object
 */
function graphicAnnotationObj (name, mod) {
  if (name === 'Line') {
    return this.lineObj(mod)
  } else if (name === 'Text') {
    return this.textObj(mod)
  } else if (name === 'Rectangle') {
    return this.rectangleObj(mod)
  } else if (name === 'Polygon') {
    return this.polygonObj(mod)
  } else if (name === 'Ellipse') {
    return this.ellipseObj(mod)
  } else if (name === 'Bitmap') {
    return this.bitmapObj(mod)
  } else if (name === 'Placement') {
    return this.placementObj(mod)
  } else if (name === 'coordinateSystem') {
    return this.coordinateSystemObj(mod)
  } else {
    return this.graphicsObj(mod)
  }
}

/**
 * Return Line object
 *
 * @param mod modification object
 */
function lineObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.lineAttribute(names, values)
}

/**
 * Return Text object
 *
 * @param mod modification object
 */
function textObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.textAttribute(names, values)
}

/**
 * Return Rectangle object
 *
 * @param mod modification object
 */
function rectangleObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.rectangleAttribute(names, values)
}

/**
 * Return Polygon object
 *
 * @param mod modification object
 */
function polygonObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.polygonAttribute(names, values)
}

/**
 * Return Ellipse object
 *
 * @param mod modification object
 */
function ellipseObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.ellipseAttribute(names, values)
}

/**
 * Return Bitmap object
 *
 * @param mod modification object
 */
function bitmapObj (mod) {
  const claModArr = mod.class_modification
  const names = []
  const values = []
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    names.push(name)
    values.push(expression)
  }
  return this.bitmapAttribute(names, values)
}

/**
 * Return Placement object
 *
 * @param mod modification object
 */
function placementObj (mod) {
  const claModArr = mod.class_modification
  let visible, iconVisible, transformation, iconTransformation
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const modification = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification'], ithEle)
    if (name === 'visible') { visible = modification.expression.simple_expression }
    if (name === 'iconVisible') { iconVisible = modification.expression.simple_expression }
    if (name === 'transformation') { transformation = this.transformationObj(modification) }
    if (name === 'iconTransformation') { iconTransformation = this.transformationObj(modification) }
  }
  return Object.assign(
    { visible },
    { iconVisible },
    { transformation },
    { iconTransformation }
  )
}

/**
 * Return coordinateSystem object
 *
 * @param mod modification object
 */
function coordinateSystemObj (mod) {
  const claModArr = mod.class_modification
  let extent, preserveAspectRatio, initialScale
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'preserveAspectRatio') { preserveAspectRatio = expression }
    if (name === 'initialScale') { initialScale = Number(staticValue(expression)) }
  }
  return Object.assign(
    { extent },
    { preserveAspectRatio },
    { initialScale }
  )
}

/**
 * Return graphics object
 *
 * @param mod modification object
 */
function graphicsObj (mod) {
  const graStr = mod.expression.simple_expression
  const graItes = ['Line', 'Text', 'Rectangle', 'Polygon', 'Ellipse', 'Bitmap']
  let linLoc, texLoc, recLoc, polLoc, ellLoc, bitLoc
  const tempLocs = []
  // find the location of each primitive
  for (let i = 0; i < graItes.length; i++) {
    const ithEle = graItes[i]
    const seaKey = ithEle + '('
    if (ithEle === 'Line') { linLoc = locations(seaKey, graStr) }
    if (ithEle === 'Text') { texLoc = locations(seaKey, graStr) }
    if (ithEle === 'Rectangle') { recLoc = locations(seaKey, graStr) }
    if (ithEle === 'Polygon') { polLoc = locations(seaKey, graStr) }
    if (ithEle === 'Ellipse') { ellLoc = locations(seaKey, graStr) }
    if (ithEle === 'Bitmap') { bitLoc = locations(seaKey, graStr) }
  }
  const allLocs = tempLocs.concat(linLoc || [])
    .concat(texLoc || [])
    .concat(recLoc || [])
    .concat(polLoc || [])
    .concat(ellLoc || [])
    .concat(bitLoc || [])
    .sort(function (a, b) { return (a - b) })
  const graArr = []
  let firstBra, lastBra, name, attStr
  if (allLocs.length > 1) {
    for (let j = 0; j < allLocs.length - 1; j++) {
      firstBra = graStr.indexOf('(', allLocs[j])
      lastBra = graStr.lastIndexOf(')', allLocs[j + 1])
      name = graStr.substring(allLocs[j], firstBra)
      attStr = graStr.substring(firstBra + 1, lastBra)
      graArr.push(Object.assign(
        { name },
        { attribute: this.graphicAttributeObj(name, attStr) }
      ))
    }
  }
  firstBra = graStr.indexOf('(', allLocs[allLocs.length - 1])
  lastBra = graStr.lastIndexOf(')')
  name = graStr.substring(allLocs[allLocs.length - 1], firstBra)
  attStr = graStr.substring(firstBra + 1, lastBra)
  graArr.push(Object.assign(
    { name },
    { attribute: this.graphicAttributeObj(name, attStr) }
  ))
  return graArr
}

/**
 * Return transformation object
 *
 * @param mod modification object
 */
function transformationObj (mod) {
  const claModArr = mod.class_modification
  let origin, extent, rotation
  for (let i = 0; i < claModArr.length; i++) {
    const ithEle = claModArr[i]
    const name = getProperty(['element_modification_or_replaceable', 'element_modification', 'name'], ithEle)
    const expression = getProperty(['element_modification_or_replaceable', 'element_modification', 'modification', 'expression', 'simple_expression'], ithEle)
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'origin') { origin = this.originObj(expression) }
    if (name === 'rotation') { rotation = Number(staticValue(expression)) }
  }
  return Object.assign(
    { origin },
    { extent },
    { rotation }
  )
}

/**
 * Return detailed graphicItems object
 *
 * @param graIteObj graphic items object
 */
function graphicItemsObj (graIteObj) {
  const names = graIteObj.names
  const expressions = graIteObj.expressions
  let visible, origin, rotation
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = expressions[i]
    if (name === 'visible') { visible = expression }
    if (name === 'origin') { origin = this.originObj(expression) }
    if (name === 'rotation') { rotation = Number(staticValue(expression)) }
  }
  return Object.assign(
    { visible },
    { origin },
    { rotation }
  )
}

/**
 * Return origin object
 *
 * @param expStr expression string, like "{0, 0}"
 */
function originObj (expStr) {
  expStr = staticValue(expStr)
  const subStr = expStr.substring(expStr.indexOf('{') + 1, expStr.lastIndexOf('}'))
  const subStrArr = subStr.split(',')
  return Object.assign(
    { x: Number(subStrArr[0]) },
    { y: Number(subStrArr[1]) }
  )
}

/**
 * Return detailed filledShape object
 *
 * @param filShaObj filled shape object
 */
function filledShapeObj (filShaObj) {
  const names = filShaObj.names
  const expressions = filShaObj.expressions
  let lineColor, fillColor, pattern, fillPattern, lineThickness
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = expressions[i]
    if (name === 'lineColor') { lineColor = this.colorObj(expression) }
    if (name === 'fillColor') { fillColor = this.colorObj(expression) }
    if (name === 'pattern') { pattern = expression }
    if (name === 'fillPattern') { fillPattern = expression }
    if (name === 'lineThickness') { lineThickness = Number(staticValue(expression)) }
  }
  return Object.assign(
    { lineColor },
    { fillColor },
    { pattern },
    { fillPattern },
    { lineThickness }
  )
}

function graIteFilShaObjs (graIteNams, graIteExps, filShaNams, filShaExps) {
  let graIteObjs, filShaObjs
  if (graIteNams && graIteNams.length > 0) {
    graIteObjs = this.graphicItemsObj(Object.assign(
      { names: graIteNams }, { expressions: graIteExps }
    ))
  }
  if (filShaNams && filShaNams.length > 0) {
    filShaObjs = this.filledShapeObj(Object.assign(
      { names: filShaNams }, { expressions: filShaExps }
    ))
  }
  return Object.assign(
    { graIteObjs },
    { filShaObjs }
  )
}

const NUMBER = '[-+]?\\s*(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?'
const vector = (item, size) => `\\{\\s*${item}(?:\\s*,\\s*${item})${size}\\s*\\}`
const isExactly = (pattern) => (text) => new RegExp(`^\\s*${pattern}\\s*$`).test(text)
const isNumber = isExactly(NUMBER)
const isPoints = isExactly(vector(vector(NUMBER, '{1}'), '*'))
const isColor = isExactly(vector(NUMBER, '{2}'))
const isOrigin = isExactly(vector(NUMBER, '{1}'))
const isAny = () => true
const GRAPHIC_ITEM = { visible: isAny, origin: isOrigin, rotation: isNumber }
const FILLED_SHAPE = { lineColor: isColor, fillColor: isColor, pattern: isAny, fillPattern: isAny, lineThickness: isNumber }

/** The attributes of each primitive that have a property of their own, and whether this property holds the whole value. */
const ATTRIBUTES = {
  Line: { points: isPoints, color: isColor, pattern: isAny, thickness: isNumber, arrowSize: isNumber, smooth: isAny, visible: isAny },
  Text: {
    extent: isPoints,
    textString: isAny,
    fontSize: isNumber,
    fontName: isAny,
    textColor: isColor,
    horizontalAlignment: isAny,
    string: isAny,
    index: isNumber,
    ...GRAPHIC_ITEM,
    ...FILLED_SHAPE
  },
  Rectangle: { extent: isPoints, radius: isNumber, borderPattern: isAny, ...GRAPHIC_ITEM, ...FILLED_SHAPE },
  Polygon: { points: isPoints, smooth: isAny, ...GRAPHIC_ITEM, ...FILLED_SHAPE },
  Ellipse: { extent: isPoints, startAngle: isNumber, endAngle: isNumber, closure: isAny, ...GRAPHIC_ITEM, ...FILLED_SHAPE },
  Bitmap: { extent: isPoints, fileName: isAny, imageSource: isAny, ...GRAPHIC_ITEM }
}

/**
 * Return the attributes of a primitive whose value is not fully held by a property of their own, as the text of
 * their Modelica expression: a number, a point or a color that is an expression, such as
 * `fillColor=DynamicSelect({235,235,235}, if u then {0,255,0} else {235,235,235})`,
 * and an attribute that has no property.
 *
 * @param primitive name of the primitive
 * @param names name array
 * @param values value string array
 * @returns {{expressions: Object<string, string>}|undefined} undefined if there is none
 */
function getExpressions (primitive, names, values) {
  const entries = names.map((name, i) => [String(name).trim(), values[i]])
    .filter(([name, value]) => name !== '' && typeof value === 'string' && value.trim() !== '' && !ATTRIBUTES[primitive][name]?.(value))
  return entries.length > 0 ? { expressions: Object.fromEntries(entries) } : undefined
}

/**
 * Return the value of an expression that a tool shows if it does not animate the diagram:
 * the first argument of `DynamicSelect(static, dynamic)`, or the expression itself.
 *
 * @param expStr expression string
 */
function staticValue (expStr) {
  const start = /^\s*DynamicSelect\s*\(/.exec(expStr)?.[0].length
  if (start === undefined) return expStr
  let depth = 0
  let isString = false
  for (let i = start; i < expStr.length; i++) {
    const char = expStr[i]
    if (isString) {
      if (char === '\\') i++
      else if (char === '"') isString = false
    } else if (char === '"') isString = true
    else if ('({['.includes(char)) depth++
    else if (depth === 0 && ',)'.includes(char)) return expStr.substring(start, i).trim()
    else if (')}]'.includes(char)) depth--
  }
  return expStr
}

/**
 * Return points object
 *
 * @param expStr expression string, like "{{100,-280},{100,-268},{85,-268},{85,-210}}"
 */
function pointsObj (expStr) {
  expStr = staticValue(expStr)
  const subStr = expStr.substring(expStr.indexOf('{') + 1, expStr.lastIndexOf('}'))
  const lefBraLocs = locations('{', subStr)
  const rigBraLocs = locations('}', subStr)
  let eleStr, eleStrArr
  const points = []
  for (let i = 0; i < lefBraLocs.length; i++) {
    eleStr = subStr.substring(lefBraLocs[i] + 1, rigBraLocs[i])
    eleStrArr = eleStr.split(',')

    const x = Number(eleStrArr[0])
    const y = Number(eleStrArr[1])

    if (!(isNaN(x) || isNaN(y) || x === null || y === null)) {
      points.push(Object.assign({ x, y }))
    }
  }
  return points
}

/**
 * Return color object
 *
 * @param expStr expression string, like "{0,127,255}"
 */
function colorObj (expStr) {
  expStr = staticValue(expStr)
  const subStr = expStr.substring(expStr.indexOf('{') + 1, expStr.indexOf('}'))
  const subStrArr = subStr.split(',')
  return Object.assign(
    { r: Number(subStrArr[0]) },
    { g: Number(subStrArr[1]) },
    { b: Number(subStrArr[2]) }
  )
}

/**
 * Return graphic attribute object
 *
 * @param keyNam primitive name
 * @param valStr string
 */
function graphicAttributeObj (keyNam, valStr) {
  if (keyNam === 'Line') {
    return this.lineAttributeObj(valStr)
  } else if (keyNam === 'Text') {
    return this.textAttributeObj(valStr)
  } else if (keyNam === 'Rectangle') {
    return this.rectangleAttributeObj(valStr)
  } else if (keyNam === 'Polygon') {
    return this.polygonAttributeObj(valStr)
  } else if (keyNam === 'Ellipse') {
    return this.ellipseAttributeObj(valStr)
  } else {
    return this.bitmapAttributeObj(valStr)
  }
}

/**
 * Return line attribute object
 *
 * @param valStr string
 */
function lineAttributeObj (valStr) {
  const nameVales = this.nameAttributePair(valStr)
  const names = nameVales.names
  const values = nameVales.values
  return this.lineAttribute(names, values)
}

/**
 * Return text attribute object
 *
 * @param valStr string
 */
function textAttributeObj (valStr) {
  const nameVales = this.nameAttributePair(valStr)
  const names = nameVales.names
  const values = nameVales.values
  return this.textAttribute(names, values)
}

/**
 * Return Rectangle attribute object
 *
 * @param valStr string
 */
function rectangleAttributeObj (valStr) {
  const nameVales = this.nameAttributePair(valStr)
  const names = nameVales.names
  const values = nameVales.values
  return this.rectangleAttribute(names, values)
}

/**
 * Return Polygon attribute object
 *
 * @param valStr string
 */
function polygonAttributeObj (valStr) {
  const nameValues = this.nameAttributePair(valStr)
  const names = nameValues.names
  const values = nameValues.values
  return this.polygonAttribute(names, values)
}

/**
 * Return Ellipse attribute object
 *
 * @param valStr string
 */
function ellipseAttributeObj (valStr) {
  const nameVales = this.nameAttributePair(valStr)
  const names = nameVales.names
  const values = nameVales.values
  return this.ellipseAttribute(names, values)
}

/**
 * Return Bitmap attribute object
 *
 * @param valStr string
 */
function bitmapAttributeObj (valStr) {
  const nameVales = this.nameAttributePair(valStr)
  const names = nameVales.names
  const values = nameVales.values
  return this.bitmapAttribute(names, values)
}

/**
 * Return Line attributes
 *
 * @param names name array
 * @param values value string array
 */
function lineAttribute (names, values) {
  let points, color, pattern, thickness, arrowSize, smooth, visible
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'pattern') { pattern = expression }
    if (name === 'thickness') { thickness = Number(staticValue(expression)) }
    if (name === 'arrowSize') { arrowSize = Number(staticValue(expression)) }
    if (name === 'smooth') { smooth = expression }
    if (name === 'visible') { visible = expression }
    if (name === 'points') {
      points = this.pointsObj(expression)
    }
    if (name === 'color') { color = this.colorObj(expression) }
  }
  return Object.assign(
    { points },
    { color },
    { pattern },
    { thickness },
    { arrowSize },
    { smooth },
    { visible },
    getExpressions('Line', names, values)
  )
}

/**
 * Return Text attribute
 *
 * @param names name array
 * @param values value string array
 */
function textAttribute (names, values) {
  const graItes = ['visible', 'origin', 'rotation']
  const filledShape = ['lineColor', 'fillColor', 'pattern', 'fillPattern', 'lineThickness']
  const graIteNams = []
  const graIteExps = []
  const filShaNams = []
  const filShaExps = []
  let extent, textString, fontSize, fontName, textColor
  let horizontalAlignment, string, index
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'textString') { textString = expression }
    if (name === 'fontSize') { fontSize = Number(staticValue(expression)) }
    if (name === 'fontName') { fontName = expression }
    if (name === 'textColor') { textColor = this.colorObj(expression) }
    if (name === 'horizontalAlignment') { horizontalAlignment = expression }
    if (name === 'string') { string = expression }
    if (name === 'index') { index = Number(staticValue(expression)) }
    // Check if it is the graphicItems
    if (graItes.indexOf(name) > -1) {
      graIteNams.push(name)
      graIteExps.push(expression)
    }
    // Check if it is the filledShape items
    if (filledShape.indexOf(name) > -1) {
      filShaNams.push(name)
      filShaExps.push(expression)
    }
  }
  const graIteFilShaObj = this.graIteFilShaObjs(graIteNams, graIteExps, filShaNams, filShaExps)
  return Object.assign(
    { extent },
    { textString },
    { fontSize },
    { fontName },
    { textColor },
    { horizontalAlignment },
    { string },
    { index },
    graIteFilShaObj ? graIteFilShaObj.graIteObjs : undefined,
    graIteFilShaObj ? graIteFilShaObj.filShaObjs : undefined,
    getExpressions('Text', names, values)
  )
}

/**
 * Return Rectangle attributes
 *
 * @param names name array
 * @param values value string array
 */
function rectangleAttribute (names, values) {
  const graItes = ['visible', 'origin', 'rotation']
  const filledShape = ['lineColor', 'fillColor', 'pattern', 'fillPattern', 'lineThickness']
  const graIteNams = []
  const graIteExps = []
  const filShaNams = []
  const filShaExps = []
  let extent, radius, borderPattern
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'radius') { radius = Number(staticValue(expression)) }
    if (name === 'borderPattern') { borderPattern = expression }
    // Check if it is the graphicItems
    if (graItes.indexOf(name) > -1) {
      graIteNams.push(name)
      graIteExps.push(expression)
    }
    // Check if it is the filledShape items
    if (filledShape.indexOf(name) > -1) {
      filShaNams.push(name)
      filShaExps.push(expression)
    }
  }
  const graIteFilShaObj = this.graIteFilShaObjs(graIteNams, graIteExps, filShaNams, filShaExps)
  return Object.assign(
    { extent },
    { radius },
    { borderPattern },
    graIteFilShaObj ? graIteFilShaObj.graIteObjs : undefined,
    graIteFilShaObj ? graIteFilShaObj.filShaObjs : undefined,
    getExpressions('Rectangle', names, values)
  )
}

/**
 * Return Rectangle attributes
 *
 * @param names name array
 * @param values value string array
 */
function polygonAttribute (names, values) {
  const graItes = ['visible', 'origin', 'rotation']
  const filledShape = ['lineColor', 'fillColor', 'pattern', 'fillPattern', 'lineThickness']
  const graIteNams = []
  const graIteExps = []
  const filShaNams = []
  const filShaExps = []
  let points, smooth
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'points') { points = this.pointsObj(expression) }
    if (name === 'smooth') { smooth = expression }
    // Check if it is the graphicItems
    if (graItes.indexOf(name) > -1) {
      graIteNams.push(name)
      graIteExps.push(expression)
    }
    // Check if it is the filledShape items
    if (filledShape.indexOf(name) > -1) {
      filShaNams.push(name)
      filShaExps.push(expression)
    }
  }
  const graIteFilShaObj = this.graIteFilShaObjs(graIteNams, graIteExps, filShaNams, filShaExps)
  return Object.assign(
    { points },
    { smooth },
    graIteFilShaObj ? graIteFilShaObj.graIteObjs : undefined,
    graIteFilShaObj ? graIteFilShaObj.filShaObjs : undefined,
    getExpressions('Polygon', names, values)
  )
}

/**
 * Return Ellipse attributes
 *
 * @param names name array
 * @param values value string array
 */
function ellipseAttribute (names, values) {
  const graItes = ['visible', 'origin', 'rotation']
  const filledShape = ['lineColor', 'fillColor', 'pattern', 'fillPattern', 'lineThickness']
  const graIteNams = []
  const graIteExps = []
  const filShaNams = []
  const filShaExps = []
  let extent, startAngle, endAngle, closure
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'startAngle') { startAngle = Number(staticValue(expression)) }
    if (name === 'endAngle') { endAngle = Number(staticValue(expression)) }
    if (name === 'closure') { closure = expression }
    // Check if it is the graphicItems
    if (graItes.indexOf(name) > -1) {
      graIteNams.push(name)
      graIteExps.push(expression)
    }
    // Check if it is the filledShape items
    if (filledShape.indexOf(name) > -1) {
      filShaNams.push(name)
      filShaExps.push(expression)
    }
  }
  const graIteFilShaObj = this.graIteFilShaObjs(graIteNams, graIteExps, filShaNams, filShaExps)
  return Object.assign(
    { extent },
    { startAngle },
    { endAngle },
    { closure },
    graIteFilShaObj ? graIteFilShaObj.graIteObjs : undefined,
    graIteFilShaObj ? graIteFilShaObj.filShaObjs : undefined,
    getExpressions('Ellipse', names, values)
  )
}

/**
 * Return Bitmap attributes
 *
 * @param names name array
 * @param values value string array
 */
function bitmapAttribute (names, values) {
  const graItes = ['visible', 'origin', 'rotation']
  const graIteNams = []
  const graIteExps = []
  let extent, fileName, imageSource
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const expression = values[i]
    if (name === 'extent') { extent = this.pointsObj(expression) }
    if (name === 'fileName') { fileName = expression }
    if (name === 'imageSource') { imageSource = expression }
    // Check if it is the graphicItems
    if (graItes.indexOf(name) > -1) {
      graIteNams.push(name)
      graIteExps.push(expression)
    }
  }
  const graIteObj = this.graIteFilShaObjs(graIteNams, graIteExps)
  return Object.assign(
    { extent },
    { fileName },
    { imageSource },
    graIteObj ? graIteObj.graIteObjs : undefined,
    getExpressions('Bitmap', names, values)
  )
}

/**
 * Return name and its attribute pairs
 *
 * @param valStr string
 */
function nameAttributePair (valStr) {
  // search for '=' locations
  const allEquLocs = locations('=', valStr)
  const equLocsWithDouble = []
  equLocsWithDouble.push(allEquLocs[0])
  for (let k = 1; k < allEquLocs.length - 1; k++) {
    const equLoc = allEquLocs[k]
    if (valStr[equLoc + 1] === '=' || valStr[equLoc - 1] === '=' || valStr[equLoc + 1] === '%') {
      continue
    }
    equLocsWithDouble.push(equLoc)
  }
  const lasEquLoc = allEquLocs.at(-1)
  if (valStr[lasEquLoc - 1] !== '=' && valStr[lasEquLoc + 1] !== '%') {
    equLocsWithDouble.push(lasEquLoc)
  }
  const equLocs = []
  if (equLocsWithDouble.length > 0) {
    for (let m = 0; m < equLocsWithDouble.length; m++) {
      const equLocWithDouble = equLocsWithDouble[m]
      if (isValidEnclosed(equLocWithDouble, valStr)) {
        continue
      }
      equLocs.push(equLocWithDouble)
    }
  }

  // search for ',' locations
  const comLocs = []
  for (let i = 0; i < equLocs.length; i++) {
    const comLoc = valStr.lastIndexOf(',', equLocs[i])
    if (comLoc > -1) { comLocs.push(comLoc) }
  }
  const keyNam = []
  const val = []
  keyNam.push(valStr.substring(0, equLocs[0]))
  if (comLocs.length > 0) {
    for (let j = 0; j < comLocs.length; j++) {
      keyNam.push(valStr.substring(comLocs[j] + 1, equLocs[j + 1]))
      val.push(valStr.substring(equLocs[j] + 1, comLocs[j]))
    }
  }
  val.push(valStr.substring(equLocs[equLocs.length - 1] + 1))
  return Object.assign(
    { names: keyNam },
    { values: val }
  )
}

/**
 * Return location array of an substring in string
 *
 * @param substr substring
 * @param str string
 */
function locations (substr, str) {
  const a = []
  let i = -1
  while ((i = str.indexOf(substr, i + 1)) >= 0) { a.push(i) }
  return a
}

/**
 * Check if a character is enclosed in (), [], or {}
 *
 * @param idx Integer
 * @param str string
 */
function isValidEnclosed (idx, str) {
  const rightRoundBracket = str.lastIndexOf('(', idx)
  const leftRoundBracket = str.lastIndexOf(')', idx)
  if ((rightRoundBracket > 0 && leftRoundBracket === -1) || (rightRoundBracket > 0 && rightRoundBracket > leftRoundBracket)) {
    return true
  }
  const rightSquareBracket = str.lastIndexOf('[', idx)
  const leftSquareBracket = str.lastIndexOf(']', idx)
  if ((rightSquareBracket > 0 && leftSquareBracket === -1) || (rightSquareBracket > 0 && rightSquareBracket > leftSquareBracket)) {
    return true
  }
  const rightCurlyBracket = str.lastIndexOf('{', idx)
  const leftCurlyBracket = str.lastIndexOf('}', idx)
  if ((rightCurlyBracket > 0 && leftCurlyBracket === -1) || (rightCurlyBracket > 0 && rightCurlyBracket > leftCurlyBracket)) {
    return true
  }
}

module.exports.isGraphicAnnotation = isGraphicAnnotation
module.exports.graphicAnnotationObj = graphicAnnotationObj
module.exports.lineObj = lineObj
module.exports.textObj = textObj
module.exports.rectangleObj = rectangleObj
module.exports.polygonObj = polygonObj
module.exports.ellipseObj = ellipseObj
module.exports.bitmapObj = bitmapObj
module.exports.placementObj = placementObj
module.exports.coordinateSystemObj = coordinateSystemObj
module.exports.graphicsObj = graphicsObj
module.exports.transformationObj = transformationObj
module.exports.graphicItemsObj = graphicItemsObj
module.exports.originObj = originObj
module.exports.filledShapeObj = filledShapeObj
module.exports.graIteFilShaObjs = graIteFilShaObjs
module.exports.pointsObj = pointsObj
module.exports.colorObj = colorObj
module.exports.graphicAttributeObj = graphicAttributeObj
module.exports.lineAttributeObj = lineAttributeObj
module.exports.textAttributeObj = textAttributeObj
module.exports.rectangleAttributeObj = rectangleAttributeObj
module.exports.polygonAttributeObj = polygonAttributeObj
module.exports.ellipseAttributeObj = ellipseAttributeObj
module.exports.bitmapAttributeObj = bitmapAttributeObj
module.exports.lineAttribute = lineAttribute
module.exports.textAttribute = textAttribute
module.exports.rectangleAttribute = rectangleAttribute
module.exports.polygonAttribute = polygonAttribute
module.exports.ellipseAttribute = ellipseAttribute
module.exports.bitmapAttribute = bitmapAttribute
module.exports.nameAttributePair = nameAttributePair
