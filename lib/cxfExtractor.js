'use strict'

const rdflib = require('rdflib')
const path = require('path')
const fs = require('fs')
const ut = require('./util.js')
const logger = require('winston') // This retrieves the default logger which is configured in app.js
const cr = require('./connectReference.js')
const json2moExpression = require('../json2mo/expression.js')
const json2moGraphic = require('../json2mo/graphic.js')
const json2moComponentClause1 = require('../json2mo/componentClause1.js')
const json2moClassModification = require('../json2mo/classModification.js')
const qudt = require('./qudt.js')
const { isSiType, siTypeAttributes, siTypeToQudt } = require('./modelicaSiTypes.js')
const sourceLayout = require('./sourceLayout.js')
const { QUDT_QK_NS, QUDT_SCHEMA_NS, QUDT_UNIT_NS, S231_NS } = require('./qudtVocab.js')

const qudtNs = rdflib.Namespace(QUDT_SCHEMA_NS)
const qudtUnitNs = rdflib.Namespace(QUDT_UNIT_NS)
const qudtQuantityKindNs = rdflib.Namespace(QUDT_QK_NS)

function checkValidCdl (instances, requiredReferences) {
  // TODO: check if its valid CDL
  if ('extends_clause' in requiredReferences && requiredReferences.extends_clause !== undefined && requiredReferences.extends_clause.length > 1) {
    return false
  }
  return true
}

function parseClassAnnotations (classAnnotations, keyword) {
  let outputStr = ''
  for (let i = 0; i < classAnnotations.length; i++) {
    const annotation = classAnnotations[i]
    if ('element_modification_or_replaceable' in annotation && annotation.element_modification_or_replaceable !== undefined &&
          annotation.element_modification_or_replaceable !== null) {
      const eleModRep = annotation.element_modification_or_replaceable
      if ('element_modification' in eleModRep && eleModRep.element_modification !== undefined && eleModRep.element_modification !== null) {
        const eleMod = eleModRep.element_modification
        if ('name' in eleMod && eleMod.name !== undefined && eleMod.name !== null) {
          const eleModName = eleMod.name
          const valueAttributes = ['generatePointlist', 'controlledDevice', 'propagate', 'extensionBlock', 'hasFmuPath', 'ValueInReference', 'InstanceInReference']
          if (eleModName === keyword) {
            if (keyword === '__cdl') {
              return parseModification(eleMod.modification, null, valueAttributes)
            }
            if ('modification' in eleMod && eleMod.modification !== undefined && eleMod.modification !== null) {
              const keyModification = eleMod.modification
              if ('class_modification' in keyModification && keyModification.class_modification !== undefined && keyModification.class_modification !== null) {
                const keyClassMods = keyModification.class_modification
                keyClassMods.forEach(keyClassMod => {
                  if ('element_modification_or_replaceable' in keyClassMod && keyClassMod.element_modification_or_replaceable !== undefined &&
                  keyClassMod.element_modification_or_replaceable !== null) {
                    const keyEleModRep = keyClassMod.element_modification_or_replaceable
                    if ('element_modification' in keyEleModRep && keyEleModRep.element_modification !== undefined && keyEleModRep.element_modification !== null) {
                      const keyEleMod = keyEleModRep.element_modification
                      if ('coordinateSystem' in keyEleMod) {
                        const coordinateSystemStr = json2moGraphic.parse(keyEleMod)
                        if (coordinateSystemStr !== undefined && coordinateSystemStr !== null && coordinateSystemStr.length > 0) {
                          outputStr += coordinateSystemStr
                        }
                      }
                      if ('graphics' in keyEleMod) {
                        const graphicsStr = json2moGraphic.parse(keyEleMod)
                        if (graphicsStr !== undefined && graphicsStr !== null && graphicsStr.length > 0) {
                          if (outputStr.length === 0) {
                            outputStr += graphicsStr
                          } else {
                            outputStr += ',' + graphicsStr
                          }
                        }
                      }
                      if (keyword === 'Documentation') {
                        if ('name' in keyEleMod && keyEleMod.name !== undefined && keyEleMod.name !== null && keyEleMod.name.length > 0) {
                          const docName = keyEleMod.name
                          const docModification = parseModification(keyEleMod.modification)
                          if (docModification !== undefined && docModification !== null && Object.keys(docModification).length > 0) {
                            if ('value' in docModification) {
                              const docValue = docModification.value
                              if (docValue !== undefined && docValue !== null && docValue.length > 0) {
                                if (outputStr.length === 0) {
                                  outputStr += docName + '=' + docValue
                                } else {
                                  outputStr += ',' + docName + '=' + docValue
                                }
                              }
                            }
                          }
                        }
                      }
                    }
                  }
                })
              }
            }
          }
        }
      }
    }
  }
  return outputStr
}

function parsePropagateAnnotations (propagateObjects, instanceNode, graph, s231Ns, cxfPrefix, isElementaryBlock, blockNameWithPackage) {
  if (propagateObjects !== undefined && propagateObjects !== null) {
    // A single propagate() is not in an array, see 'parseClassModification'
    [propagateObjects].flat().forEach(propagateObj => {
      let instance
      let generatePointlistFlag
      let subInstanceNode

      if ('instance' in propagateObj && propagateObj.instance !== undefined && propagateObj.instance !== null) {
        if ('value' in propagateObj.instance && propagateObj.instance.value !== undefined && propagateObj.instance.value !== null) {
          instance = propagateObj.instance.value
        }
        if ('generatePointlist' in propagateObj && propagateObj.generatePointlist !== undefined && propagateObj.generatePointlist !== null) {
          if ('value' in propagateObj.generatePointlist && propagateObj.generatePointlist.value !== undefined && propagateObj.generatePointlist.value !== null) {
            generatePointlistFlag = propagateObj.generatePointlist.value
            // if (generatePointlistFlag !== undefined && generatePointlistFlag !== null) {
            // graph.add(instanceNode, s231Ns('generatePointlist'), generatePointlistFlag)
            // }
          }
        }
      }
      if (instance !== undefined && instance !== null && generatePointlistFlag !== undefined && generatePointlistFlag !== null) {
        if (isElementaryBlock) {
          subInstanceNode = s231Ns(`${blockNameWithPackage}.${instance}`)
        } else {
          subInstanceNode = cxfPrefix(`${blockNameWithPackage}.${instance}`)
        }
        graph.add(subInstanceNode, s231Ns('generatePointlist'), generatePointlistFlag)
      }
    })
  }
}

/**
 * Whether a node is of the CDL package, whose classes are never written from their CXF. So what the
 * translator to CDL needs is not added to them, and CXF-Core.jsonld keeps their whole annotations.
 */
const isInCdl = (node) => /#Buildings\.Controls\.OBC\.CDL(\.|$)/.test(node.value)

/** Whether an argument of an annotation is one that S231 records as a whole: Placement of a component, Icon, Diagram and Documentation of a class. */
function isInS231 (argument, names) {
  const modification = argument.element_modification_or_replaceable?.element_modification
  return modification !== undefined && names.some((name) => name in modification || modification.name === name)
}

/** The Modelica text of an annotation, or null if it is empty. */
function serializeAnnotation (annotationList) {
  if (!Array.isArray(annotationList) || annotationList.length === 0) return null
  const text = json2moClassModification.parse(annotationList, false, true).trim()
  return text.length > 0 ? text : null
}

function addComponentAnnotations (annotationList, instance, instanceNode, graph, s231Ns, s231SspcNs, lblNs, rdfNs) {
  if (!Array.isArray(annotationList) || annotationList.length === 0) return
  annotationList.forEach(eleModRep => {
    if ('element_modification_or_replaceable' in eleModRep) {
      if ('element_modification' in eleModRep.element_modification_or_replaceable) {
        const annotationObj = eleModRep.element_modification_or_replaceable.element_modification
        // allowed graphical annotations = ['Line', 'Text', 'Rectangle', 'Polygon', 'Ellipse', 'Bitmap', 'Placement', 'coordinateSystem', 'graphics']
        if (!('name' in annotationObj) && ('Line' in annotationObj || 'Text' in annotationObj ||
            'Rectangle' in annotationObj || 'Polygon' in annotationObj || 'Ellipse' in annotationObj ||
            'Bitmap' in annotationObj || 'Placement' in annotationObj || 'coordinateSystem' in annotationObj)) {
          const graphicalObjStr = json2moGraphic.parse(annotationObj)
          graph.add(instanceNode, s231Ns('graphics'), graphicalObjStr)
        } else if ('name' in annotationObj && annotationObj.name !== undefined &&
                  annotationObj.name !== null && annotationObj.name.length > 0) {
          if (annotationObj.name === '__cdl') {
            const attributeList = ['default', 'generatePointlist', 'controlledDevice', 'extensionBlock', 'hasFmuPath', 'ValueInReference', 'InstanceInReference']
            const modification = parseModification(annotationObj.modification, instance, attributeList)
            if ('default' in modification && modification.default !== undefined && modification.default !== null) {
              const defaultObj = modification.default
              if ('value' in defaultObj && defaultObj.value !== undefined && defaultObj.value !== null) {
                graph.add(instanceNode, s231Ns('defaultValue'), defaultObj.value)
              }
            }
            if ('generatePointlist' in modification && modification.generatePointlist !== undefined && modification.generatePointlist !== null) {
              const generatePointlistFlag = modification.generatePointlist
              if ('value' in generatePointlistFlag && generatePointlistFlag.value !== undefined && generatePointlistFlag.value !== null) {
                graph.add(instanceNode, s231Ns('generatePointlist'), generatePointlistFlag.value)
              }
            }
            if ('controlledDevice' in modification && modification.controlledDevice !== undefined && modification.controlledDevice !== null) {
              const controlledDeviceStr = modification.controlledDevice
              if ('value' in controlledDeviceStr && controlledDeviceStr.value !== undefined && controlledDeviceStr.value !== null) {
                graph.add(instanceNode, s231Ns('controlledDevice'), controlledDeviceStr.value)
              }
            }
            if ('extensionBlock' in modification && modification.extensionBlock !== undefined && modification.extensionBlock !== null) {
              const extensionBlock = modification.extensionBlock
              if ('value' in extensionBlock && extensionBlock.value !== undefined && extensionBlock.value !== null) {
                if (extensionBlock.value === true) {
                  graph.add(instanceNode, rdfNs('type'), s231Ns('ExtensionBlock'))
                }
              }
            }
            if ('hasFmuPath' in modification && modification.hasFmuPath !== undefined && modification.hasFmuPath !== null) {
              const hasFmuPathStr = modification.hasFmuPath
              if ('value' in hasFmuPathStr && hasFmuPathStr.value !== undefined && hasFmuPathStr.value !== null) {
                graph.add(instanceNode, s231Ns('hasFmuPath'), hasFmuPathStr.value)
              }
            }
            if ('ValueInReference' in modification && modification.ValueInReference && modification.ValueInReference.value !== undefined) {
              graph.add(instanceNode, s231SspcNs('valueInReference'), modification.ValueInReference.value)
            }
            if ('InstanceInReference' in modification && modification.InstanceInReference && modification.InstanceInReference.value !== undefined) {
              graph.add(instanceNode, s231SspcNs('instanceInReference'), modification.InstanceInReference.value)
            }
          }
        }
      }
    }
  })
  const compAnnotationText = serializeAnnotation(annotationList.filter((a) => isInCdl(instanceNode) || !isInS231(a, ['Placement'])))
  if (compAnnotationText !== null) {
    graph.add(instanceNode, lblNs('annotation'), compAnnotationText)
  }
}

/**
 * What getCxfGraph keeps of each instance of the class, by name, while it writes the graph.
 *
 * @typedef {Object} InstanceRecord
 * @property {Object} cxfNode node of the instance
 * @property {string[]} dimensions declared dimensions, empty for a scalar
 * @property {string|null} integerBinding binding of an Integer constant or final parameter
 * @property {string|undefined} typeSpecifier Modelica type of the instance
 * @property {Object|null} cxfType RDF type of the instance, given to its array elements
 * @property {Object|null} connectorType connector type, if the instance is an input or output
 * @property {Object<string, Object>} childConnectorTypes connector types of its ports, as found
 */

/**
 * Node to use as the object of `S231:isOfDataType` for a declared type.
 *
 * The four Modelica built-ins map to the S231 data types of the same name. An
 * enumeration maps to the node of its enumeration class, which lives in the
 * S231 namespace for CDL types and in the example namespace otherwise — the
 * same prefix rule the `enumeration_class` branch applies when it emits that
 * class. Any other type (e.g. a `Modelica.Units.SI` alias) has no S231 data
 * type and yields null, leaving the triple unwritten.
 *
 * @param typeSpecifier type name as written in the declaration
 * @param instanceDict the component's entry in the objects JSON
 * @param {ClassLookup} lookup lookup of the classes, see 'ut.createLookup'
 * @param s231Ns S231 namespace function
 * @param cxfPrefix example namespace function
 * @returns {Object|null} the node to point `S231:isOfDataType` at, or null
 */
function getDataTypeNode (typeSpecifier, instanceDict, lookup, s231Ns, cxfPrefix) {
  if (typeSpecifier === undefined || typeSpecifier === null) {
    return null
  }
  if (['Real', 'Integer', 'Boolean', 'String'].includes(typeSpecifier)) {
    return s231Ns(typeSpecifier)
  }
  const enumerationType = lookup.resolveEnumerationType(typeSpecifier, instanceDict.within, instanceDict.fullMoFilePath)
  if (enumerationType === null) {
    return null
  }
  return ut.checkIfCdlElementaryBlockOrPackage(enumerationType.within, false)
    ? s231Ns(enumerationType.name)
    : cxfPrefix(enumerationType.name)
}

/**
 * Whether CDL has a kind of class. CDL permits these (CDL specification, obc.lbl.gov): block,
 * package, connector, type, record. A CDL class is an S231 Block. Any non-CDL Modelica class kind (e.g. a
 * `model` that instantiates a control block) is typed by its kind in the modelica namespace instead.
 */
const isCdlClassKind = (kind) => kind === undefined || ['block', 'package', 'connector', 'type', 'record'].includes(kind)

/** The text of an extends clause after the word `extends`: the class, with its modification. */
function getExtendsText ({ name, class_modification: modification }) {
  return (name ?? '') + (modification ? json2moClassModification.parse(modification, null, true) : '')
}

/**
 * Add to the graph a class that is defined in the class of the CXF, such as the documentation class
 * `Conventions` in Buildings.Controls.OBC.UsersGuide.
 *
 * CDL has no nested classes, except in a package. Only a class that has nothing but base classes and annotations is
 * added. 'sourceLayout.addSource' reports any other one, as its node is missing.
 *
 * @param {Object} classDefinition - The class_definition object of the nested class.
 * @param {Object} blockNode - The node of the class that contains it.
 * @param {Object} graph - The graph to which the statements are added.
 * @param {Object} namespaces
 */
function addNestedClass (classDefinition, blockNode, graph, { rdfNs, s231Ns, lblNs, modelicaNs }) {
  const specifier = classDefinition.class_specifier?.long_class_specifier
  const kind = classDefinition.class_prefixes?.trim()
  const { element_list: elements = [], element_sections: sections = [], external_composition: external, annotation = [] } = specifier?.composition ?? {}
  const isDocumentation = specifier !== undefined && /^\w+$/.test(kind) && !specifier.extends && !external && sections.length === 0 &&
    elements.every((element) => element.extends_clause)
  if (!isDocumentation) return
  const node = rdflib.sym(`${blockNode.value}.${specifier.identifier}`)
  graph.add(blockNode, lblNs('containsClass'), node)
  graph.add(node, rdfNs('type'), isCdlClassKind(kind) ? s231Ns('Block') : modelicaNs(kind))
  if (kind === 'package') graph.add(node, rdfNs('type'), s231Ns('Package'))
  graph.add(node, s231Ns('label'), specifier.identifier)
  if (specifier.description_string !== undefined) graph.add(node, s231Ns('description'), specifier.description_string)
  elements.forEach((element) => graph.add(node, s231Ns('extends'), getExtendsText(element.extends_clause)))
  for (const [annotationName, property] of [['Icon', 'icon'], ['Diagram', 'diagram'], ['Documentation', 'documentation']]) {
    const text = parseClassAnnotations(annotation, annotationName)
    if (text.length > 0) graph.add(node, s231Ns(property), text)
  }
  const annotationText = serializeAnnotation(annotation.filter((a) => !isInS231(a, ['Icon', 'Diagram', 'Documentation'])))
  if (annotationText !== null) graph.add(node, lblNs('annotation'), annotationText)
}

/**
 * Get the CXF of a class.
 *
 * @param {Object} instances - The instances of the class.
 * @param {Object} requiredReferences - The connections and extends clauses of the class.
 * @param {string} blockName - The name of the class.
 * @param {boolean} generateElementary - Indicates whether the CXF is generated for a CDL elementary block.
 * @param {boolean} generateCxfCore - Indicates whether the CXF is generated for CXF-Core.
 * @param {Set<string>} [inheritedElements] - The names of the elements that the class inherits, see 'getInheritedElements'.
 * @param {ClassLookup|null} [lookup] - The lookup of the used classes, see 'ut.createLookup'. Required with
 *     'objectsDirectory'; otherwise, a lookup of the classes on MODELICAPATH is used.
 * @param {string|null} [objectsDirectory] - The directory of the objects of the used classes, to type the ports of
 *     the elements of instance arrays.
 * @param {Object|null} [simplifiedJson] - The simplified JSON of the class, from which the annotations are read.
 * @returns {Object|null} The CXF as JSON-LD, or null if the class is not valid CDL.
 */
function getCxfGraph (instances, requiredReferences, blockName, generateElementary, generateCxfCore, inheritedElements = new Set(), lookup = null, objectsDirectory = null, simplifiedJson = null) {
  // The objects of the used classes are found with the lookup of the input files, as their library
  // may not be on MODELICAPATH.
  if (objectsDirectory !== null && lookup === null) {
    throw new Error('getCxfGraph needs the lookup of the classes to read the objects in ' + objectsDirectory)
  }
  lookup = lookup ?? ut.createLookup()
  let instancesList = []

  if (instances !== null || instances.length > 0) {
    instancesList = Object.keys(instances)
  }

  if (!checkValidCdl(instances, requiredReferences)) {
    return null
  }
  // A package that is stored in a directory is identified by its name, as any class, and not by the name of
  // its file package.mo, so that the packages of a package don't all have the id <within>.package.
  if (blockName === 'package') {
    blockName = instancesList.find((name) => instances[name]?.type === 'long_class_specifier' &&
      instances[name].class_prefixes?.trim().split(/\s+/).pop() === 'package') ?? blockName
  }

  const graph = rdflib.graph()
  // TODO:  what is prefix
  const cxfPrefix = rdflib.Namespace('http://example.org#')
  const s231Ns = rdflib.Namespace(S231_NS)
  const s231SspcNs = rdflib.Namespace(sourceLayout.NAMESPACES.S231_SSPC)
  const lblNs = rdflib.Namespace(sourceLayout.NAMESPACES.LBL)
  const modelicaNs = rdflib.Namespace('https://modelica.org/')
  const rdfNs = rdflib.Namespace('http://www.w3.org/1999/02/22-rdf-syntax-ns#')
  // Bind prefixes explicitly; otherwise rdflib auto-derives names (e.g. 'S'
  // from S231# or 'qua' from quantitykind#) in the serialized @context. The
  // qudt/unit/quantitykind namespaces are added to this graph by
  // addAttributesToNode. The example.org namespace is intentionally left
  // unbound and expanded to full IRIs after serialization (see below).
  graph.setPrefixForURI('S231', S231_NS)
  graph.setPrefixForURI('S231_SSPC', sourceLayout.NAMESPACES.S231_SSPC)
  graph.setPrefixForURI('LBL', sourceLayout.NAMESPACES.LBL)
  graph.setPrefixForURI('qudt', QUDT_SCHEMA_NS)
  graph.setPrefixForURI('unit', QUDT_UNIT_NS)
  graph.setPrefixForURI('q', QUDT_QK_NS)
  graph.setPrefixForURI('ex', 'http://example.org#')
  graph.setPrefixForURI('modelica', 'https://modelica.org/')

  const uri = blockName + '.jsonld'

  const newInstances = {}
  let isElementaryBlock = false
  let blockNode = null

  instancesList.forEach(instance => {
    const instanceDict = instances[instance]
    /** @type {InstanceRecord} */
    const newInstanceDict = {
      dimensions: cr.getDeclaredDimensions(instanceDict),
      integerBinding: cr.getIntegerBinding(instanceDict),
      typeSpecifier: instanceDict.type_specifier,
      cxfType: null,
      connectorType: null,
      childConnectorTypes: {}
    }

    let instanceType = null
    let instanceNode
    let prefix
    let within = instanceDict.within
    let blockNameWithPackage
    if (within === undefined || within === null || within === '') {
      within = ''
      blockNameWithPackage = blockName
    } else {
      blockNameWithPackage = within + '.' + blockName
    }
    if (instanceDict === null || instanceDict === undefined) {
      // TODO: handle later
    }
    instanceType = instanceDict.type
    // A class that is defined in the class has a node of its own, see 'addNestedClass'.
    if (instanceType === 'long_class_specifier' && instanceDict.compositionSpecifier !== undefined &&
      !ut.checkIfCdlElementaryBlockOrPackage(within, false)) {
      return
    }
    if (instanceType === 'long_class_specifier') {
      // check if CDL elementary block
      if (ut.checkIfCdlElementaryBlockOrPackage(within, false)) {
        isElementaryBlock = true
      }
      let blockTypeNode
      const classKind = (instanceDict.class_prefixes !== undefined && instanceDict.class_prefixes !== null)
        ? instanceDict.class_prefixes.trim().split(/\s+/).pop()
        : undefined

      if (isElementaryBlock) {
        // blockName = 'CDL' + blockNameWithPackage.split('CDL')[1]
        instanceNode = s231Ns(blockNameWithPackage)
        blockTypeNode = s231Ns('ElementaryBlock')
        blockNode = instanceNode
      } else {
        instanceNode = cxfPrefix(blockNameWithPackage)
        blockTypeNode = isCdlClassKind(classKind) ? s231Ns('Block') : modelicaNs(classKind)
        blockNode = instanceNode
      }
      // TODO: how to separate composite block v/s extension block
      if (((isElementaryBlock && (generateElementary || generateCxfCore))) || !(isElementaryBlock)) {
        graph.add(instanceNode, rdfNs('type'), blockTypeNode)
        // A package is also an S231 Package, besides the type that a class has in S231.
        if (classKind === 'package') {
          graph.add(instanceNode, rdfNs('type'), s231Ns('Package'))
        }
        graph.add(instanceNode, s231Ns('label'), instance)
        // A class holds its comment directly; a component nests it under description.
        if ('description_string' in instanceDict && instanceDict.description_string !== undefined) {
          graph.add(instanceNode, s231Ns('description'), instanceDict.description_string)
        } else if ('description' in instanceDict) {
          if ('description_string' in instanceDict.description) {
            const descriptionString = instanceDict.description.description_string
            graph.add(instanceNode, s231Ns('description'), descriptionString)
          }
        }
      }
      if ('annotation' in instanceDict && instanceDict.annotation !== null && instanceDict.annotation !== undefined) {
        const classAnnotations = instanceDict.annotation
        const cdlAnnotations = parseClassAnnotations(classAnnotations, '__cdl')
        const generatePointlistFlag = cdlAnnotations.generatePointlist ? cdlAnnotations.generatePointlist.value : null
        const controlledDeviceStr = cdlAnnotations.controlledDevice ? cdlAnnotations.controlledDevice.value : ''
        const propagateObjects = cdlAnnotations.propagate ? cdlAnnotations.propagate : null
        parsePropagateAnnotations(propagateObjects, instanceNode, graph, s231Ns, cxfPrefix, isElementaryBlock, blockNameWithPackage)
        const iconStr = parseClassAnnotations(classAnnotations, 'Icon')
        const diagramStr = parseClassAnnotations(classAnnotations, 'Diagram')
        const documentationStr = parseClassAnnotations(classAnnotations, 'Documentation')
        if (generatePointlistFlag !== null && generatePointlistFlag !== undefined) {
          graph.add(instanceNode, s231Ns('generatePointlist'), generatePointlistFlag)
        }
        if (generatePointlistFlag !== null && generatePointlistFlag !== undefined && controlledDeviceStr.length > 0) {
          graph.add(instanceNode, s231Ns('controlledDevice'), controlledDeviceStr)
        }
        if (iconStr.length > 0) {
          graph.add(instanceNode, s231Ns('icon'), iconStr)
        }
        if (diagramStr.length > 0) {
          graph.add(instanceNode, s231Ns('diagram'), diagramStr)
        }
        if (documentationStr.length > 0) {
          graph.add(instanceNode, s231Ns('documentation'), documentationStr)
        }
        if (cdlAnnotations.extensionBlock && cdlAnnotations.extensionBlock.value === true) {
          graph.add(instanceNode, rdfNs('type'), s231Ns('ExtensionBlock'))
        }
        if (cdlAnnotations.hasFmuPath && cdlAnnotations.hasFmuPath.value !== undefined) {
          graph.add(instanceNode, s231Ns('hasFmuPath'), cdlAnnotations.hasFmuPath.value)
        }
        if (cdlAnnotations.ValueInReference && cdlAnnotations.ValueInReference.value !== undefined) {
          graph.add(instanceNode, s231SspcNs('valueInReference'), cdlAnnotations.ValueInReference.value)
        }
        if (cdlAnnotations.InstanceInReference && cdlAnnotations.InstanceInReference.value !== undefined) {
          graph.add(instanceNode, s231SspcNs('instanceInReference'), cdlAnnotations.InstanceInReference.value)
        }
        const classAnnotationText = serializeAnnotation(classAnnotations
          .filter((a) => isInCdl(instanceNode) || !isInS231(a, ['Icon', 'Diagram', 'Documentation'])))
        if (classAnnotationText !== null) {
          graph.add(instanceNode, lblNs('annotation'), classAnnotationText)
        }
      }
      newInstanceDict.cxfNode = instanceNode
    } else if (instanceType === 'short_class_specifier') {
      // TODO: handle later
    } else if (instanceType === 'enumeration_class') {
      if (ut.checkIfCdlElementaryBlockOrPackage(within, false)) {
        prefix = 's231'
        isElementaryBlock = true
      } else {
        prefix = 'seq'
      }

      newInstanceDict.prefix = prefix
      if (isElementaryBlock) {
        // blockName = 'CDL' + blockNameWithPackage.split('CDL')[1]
        instanceNode = s231Ns(blockNameWithPackage)
      } else {
        instanceNode = cxfPrefix(blockNameWithPackage)
      }

      if ((isElementaryBlock && (generateElementary || generateCxfCore)) || (!isElementaryBlock)) {
        graph.add(instanceNode, rdfNs('type'), s231Ns('EnumerationDatatype'))
        graph.add(instanceNode, s231Ns('label'), instance)
        const descriptionString = instanceDict.description?.description_string
        if (descriptionString !== undefined) {
          graph.add(instanceNode, s231Ns('description'), descriptionString)
        }
        const annotationText = isElementaryBlock ? null : serializeAnnotation(instanceDict.description?.annotation)
        if (annotationText !== null) graph.add(instanceNode, lblNs('annotation'), annotationText)
      }
      newInstanceDict.cxfNode = instanceNode
    } else if (instanceType === 'enumeration') {
      const enumerationKind = instanceDict.enumeration_kind

      let enumerationKindPrefix = cxfPrefix
      let enumerationKindNode
      if (enumerationKind in newInstances) {
        enumerationKindPrefix = newInstances[enumerationKind].prefix
        enumerationKindNode = newInstances[enumerationKind].cxfNode
      }
      // An element is referenced by its enumeration type, a period and its name (obc#175).
      if (enumerationKindNode !== undefined) {
        instanceNode = rdflib.sym(`${enumerationKindNode.value}.${instance}`)
      } else if (enumerationKindPrefix === 's231') {
        instanceNode = s231Ns(`${enumerationKind}.${instance}`)
      } else {
        instanceNode = cxfPrefix(`${enumerationKind}.${instance}`)
      }

      if ((isElementaryBlock && (generateElementary || generateCxfCore)) || (!isElementaryBlock)) {
        graph.add(instanceNode, rdfNs('type'), enumerationKindNode)
        graph.add(instanceNode, s231Ns('label'), instance)
        graph.add(instanceNode, s231Ns('value'), instance)
        // The nodes of a graph have no order, but Integer(x) and x < y depend on that of the literals.
        // Elementary blocks have no LBL: property, see docs/cxf-namespaces.md.
        const literals = instances[enumerationKind]?.short_class_specifier_value?.enum_list ?? []
        const position = literals.findIndex(({ identifier }) => identifier === instance)
        if (!isElementaryBlock && position >= 0) graph.add(instanceNode, lblNs('literalIndex'), position + 1)
        const descriptionString = instanceDict.description?.description_string
        if (descriptionString !== undefined) {
          graph.add(instanceNode, s231Ns('description'), descriptionString)
        }
      }

      newInstanceDict.cxfNode = instanceNode
    } else if (instanceType === 'element') {
      let instanceCxfType = null
      let connectorType = null
      const instanceAccessSpecifier = instanceDict.compositionSpecifier
      if (isElementaryBlock) {
        instanceNode = s231Ns(`${blockNameWithPackage}.${instance}`)
        prefix = 's231'
      } else {
        instanceNode = cxfPrefix(`${blockNameWithPackage}.${instance}`)
        prefix = 'seq'
      }
      newInstanceDict.prefix = prefix

      if ((isElementaryBlock && generateElementary && instanceAccessSpecifier === 'public') || (isElementaryBlock && generateCxfCore && instanceAccessSpecifier === 'public') || !isElementaryBlock) {
        let blockNode
        if (prefix === 's231') {
          blockNode = s231Ns(`${blockNameWithPackage}`)
        } else {
          blockNode = cxfPrefix(`${blockNameWithPackage}`)
        }
        const typeSpecifier = instanceDict.type_specifier
        if (instanceDict.isVector) {
          const arraySubscript = instanceDict.arraySubscripts
          graph.add(instanceNode, s231Ns('label'), instance + arraySubscript)
          graph.add(instanceNode, s231Ns('isArray'), true)
          if (!arraySubscript.includes('if') && !arraySubscript.includes('for') &&
              !arraySubscript.includes('while') && !arraySubscript.includes('when') &&
              !arraySubscript.includes('function')) {
            const numDim = arraySubscript.replace(/[^,]/g, '').length + 1 // count number of commas + 1
            graph.add(instanceNode, s231Ns('numberDimensions'), numDim)
            // arraySubscript.slice(1,-1).substring(1,-1).split(',').forEach(
            let sizeOfDimensions = ''
            for (let i = 0; i < numDim; i++) {
              const subscript = arraySubscript.slice(1, -1).split(',')[i]
              if (subscript !== undefined && subscript !== null && subscript.length > 0 && subscript !== ':') {
                sizeOfDimensions += subscript + ','
              }
            }
            if (sizeOfDimensions !== '') {
              sizeOfDimensions = sizeOfDimensions.slice(0, -1)
              sizeOfDimensions = '(' + sizeOfDimensions + ')'
              graph.add(instanceNode, s231Ns('sizeOfDimensions'), sizeOfDimensions)
            }
          } else { // if array subscript during declaration is an expression
            graph.add(instanceNode, s231Ns('sizeOfDimensions'), arraySubscript.slice(1, -1))
          }
        } else {
          graph.add(instanceNode, s231Ns('label'), instance)
        }

        const rawPrefix = (instanceDict.type_prefix || '').trim()
        const basePrefix = rawPrefix === '' ? '' : rawPrefix.split(/\s+/).pop()
        // A final declaration cannot be overridden; same predicate as for a final modification.
        const isFinalDecl = /\bfinal\b/.test(rawPrefix) || instanceDict.final === true
        if (isFinalDecl) {
          graph.add(instanceNode, s231Ns('isFinal'), true)
        }
        // An enumeration-typed parameter records its type here like any other;
        // without it the type survives only when a fully-qualified default
        // literal happens to be present in S231:value, and not at all when the
        // declaration has no default. A Modelica SI type is a Real, and its name
        // is kept for the round trip only, see LBL:hasSIType in docs/cxf-namespaces.md.
        const hasSiType = isSiType(typeSpecifier)
        const dataTypeNode = hasSiType ? s231Ns('Real') : getDataTypeNode(typeSpecifier, instanceDict, lookup, s231Ns, cxfPrefix)
        if (basePrefix === 'parameter' || basePrefix === 'constant') {
          if (dataTypeNode !== null) {
            graph.add(instanceNode, s231Ns('isOfDataType'), dataTypeNode)
          }
          if (hasSiType) {
            graph.add(instanceNode, lblNs('hasSIType'), typeSpecifier)
          }
        }
        if (basePrefix === 'parameter') {
          graph.add(blockNode, s231Ns('hasParameter'), instanceNode)
          instanceCxfType = s231Ns('Parameter')
          graph.add(instanceNode, rdfNs('type'), instanceCxfType)
        } else if (basePrefix === 'constant') {
          graph.add(blockNode, s231Ns('hasConstant'), instanceNode)
          instanceCxfType = s231Ns('Constant')
          graph.add(instanceNode, rdfNs('type'), instanceCxfType)
        } else if (basePrefix === '') {
          if (typeSpecifier.endsWith('IntegerInput') || typeSpecifier.endsWith('BooleanInput') || typeSpecifier.endsWith('RealInput')) {
            // is it inputConnector
            graph.add(blockNode, s231Ns('hasInput'), instanceNode)
            const inputConnectorType = typeSpecifier.split('.').slice(-1)[0]
            connectorType = s231Ns(inputConnectorType)
            instanceCxfType = connectorType
            graph.add(instanceNode, rdfNs('type'), instanceCxfType)
          } else if (typeSpecifier.endsWith('IntegerOutput') || typeSpecifier.endsWith('BooleanOutput') || typeSpecifier.endsWith('RealOutput')) {
            // is it outputConnector
            graph.add(blockNode, s231Ns('hasOutput'), instanceNode)
            const outputConnectorType = typeSpecifier.split('.').slice(-1)[0]
            connectorType = s231Ns(outputConnectorType)
            instanceCxfType = connectorType
            graph.add(instanceNode, rdfNs('type'), instanceCxfType)
          } else if (typeSpecifier.split('.').length > 0 && ut.checkIfCdlElementaryBlockOrPackage(typeSpecifier)) {
            // is it elementary block
            graph.add(blockNode, s231Ns('containsBlock'), instanceNode)
            instanceCxfType = s231Ns(typeSpecifier)
            graph.add(instanceNode, rdfNs('type'), instanceCxfType)
          } else {
            // TODO: how to distinguish between control sequences and models?
            graph.add(blockNode, s231Ns('containsBlock'), instanceNode)
            instanceCxfType = cxfPrefix(typeSpecifier)
            graph.add(instanceNode, rdfNs('type'), instanceCxfType)
          }
        }
        if ('constraining_clause' in instanceDict && instanceDict.constraining_clause !== undefined && instanceDict.constraining_clause !== null) {
          const constrainingClause = instanceDict.constraining_clause
          let constrainedBy = null
          if ('name' in constrainingClause && constrainingClause.name !== undefined && constrainingClause.name !== null &&
                  constrainingClause.name.length > 0) {
            constrainedBy = constrainingClause.name
          }
          if ('class_modification' in constrainingClause && constrainingClause.class_modification !== undefined) {
            const constrainedByModification = parseClassModification(constrainingClause.class_modification, null, ['value'])
            let constrainedByModificationStr = ''
            if (Object.keys(constrainedByModification).length > 0) {
              for (const key in constrainedByModification) {
                if (constrainedByModificationStr !== '') {
                  constrainedByModificationStr += ','
                }
                constrainedByModificationStr += key + '=' + constrainedByModification[key].value
              }
            }
            constrainedByModificationStr = '(' + constrainedByModificationStr + ')'
            constrainedBy = constrainedBy + constrainedByModificationStr
          }
          graph.add(instanceNode, s231Ns('constrainedBy'), constrainedBy)
        }
        if ('replaceable' in instanceDict && instanceDict.replaceable !== undefined && instanceDict.replaceable !== null) {
          graph.add(instanceNode, s231Ns('isReplaceable'), instanceDict.replaceable)
        }
        if ('single_component_list' in instanceDict) {
          if ('description' in instanceDict.single_component_list) {
            if (instanceDict.single_component_list.description !== undefined && 'description_string' in instanceDict.single_component_list.description) {
              if (instanceDict.single_component_list.description.description_string !== undefined && instanceDict.single_component_list.description.description_string !== null &&
                instanceDict.single_component_list.description.description_string.length > 0) {
                const descriptionString = instanceDict.single_component_list.description.description_string
                graph.add(instanceNode, s231Ns('description'), descriptionString)
              }
            }
          }
          if ('condition_attribute' in instanceDict.single_component_list) {
            const conditionAttribute = instanceDict.single_component_list.condition_attribute
            if (conditionAttribute !== undefined && conditionAttribute !== null) {
              graph.add(instanceNode, s231Ns('isConditionalComponent'), true)
              const conditionalExpression = json2moExpression.parse(conditionAttribute.expression)
              if (conditionalExpression !== undefined && conditionalExpression !== null && conditionalExpression.length > 0) {
                graph.add(instanceNode, s231Ns('conditionalExpression'), conditionalExpression)
              }
            }
          }
          const explicitAttributes = new Set()
          const typeAttributes = hasSiType ? siTypeAttributes(typeSpecifier) : {}
          if ('declaration' in instanceDict.single_component_list) {
            if ('modification' in instanceDict.single_component_list.declaration) {
              const attributeList = ['start', 'nominal', 'fixed', 'instantiate', 'min', 'max', 'unit', 'quantity', 'value', 'displayUnit']
              const mod = instanceDict.single_component_list.declaration.modification
              // Component modifications are expression text: keep string quotes.
              const modDict = parseModification(mod, instance, attributeList, typeSpecifier, true)
              Object.keys(modDict).forEach(key => {
                if (attributeList.includes(key)) {
                  explicitAttributes.add(key)
                  addAttributesToNode(graph, s231Ns, key, modDict, instanceNode, s231SspcNs, lblNs, typeAttributes)
                } else {
                  if (key === 'redeclarationModification') {
                    const redeclarations = modDict[key]
                    if (redeclarations !== undefined) {
                      redeclarations.forEach(redeclaration => {
                        graph.add(instanceNode, s231Ns('redeclare'), redeclaration)
                      })
                    }
                  }
                  if (key.includes('.')) {
                    Object.keys(modDict[key]).forEach(key2 => {
                      let subInstanceNode
                      if (prefix === 's231') {
                        subInstanceNode = s231Ns(`${blockNameWithPackage}.${key}`)
                      } else {
                        subInstanceNode = cxfPrefix(`${blockNameWithPackage}.${key}`)
                      }
                      addAttributesToNode(graph, s231Ns, key2, Object.assign({}, modDict[key]), subInstanceNode, s231SspcNs, lblNs)
                      graph.add(instanceNode, s231Ns('hasInstance'), subInstanceNode)
                    })
                  }
                }
              })
            }
          }
          if (hasSiType) {
            const siQudt = siTypeToQudt(typeSpecifier)
            if (!explicitAttributes.has('unit') && siQudt.unit !== null) {
              graph.add(instanceNode, qudtNs('hasUnit'), qudtUnitNs(siQudt.unit))
            }
            if (!explicitAttributes.has('quantity') && siQudt.quantityKind !== null) {
              graph.add(instanceNode, qudtNs('hasQuantityKind'), qudtQuantityKindNs(siQudt.quantityKind))
              if (siQudt.isDelta) {
                graph.add(instanceNode, qudtNs('isDeltaQuantity'), true)
              }
            }
            if (!explicitAttributes.has('displayUnit') && siQudt.displayUnit) {
              graph.add(instanceNode, s231Ns('displayUnit'), siQudt.displayUnit)
            }
          }
        }
        if ('compositionSpecifier' in instanceDict) {
          const compositionSpecifier = instanceDict.compositionSpecifier
          if (compositionSpecifier === 'public' || compositionSpecifier === 'protected') {
            graph.add(instanceNode, s231Ns('accessSpecifier'), compositionSpecifier)
          }
        }
        if ('annotation' in instanceDict && instanceDict.annotation !== null && instanceDict.annotation !== undefined && instanceDict.annotation.length > 0) {
          addComponentAnnotations(instanceDict.annotation, instance, instanceNode, graph, s231Ns, s231SspcNs, lblNs, rdfNs)
        }
      }
      newInstanceDict.cxfType = instanceCxfType
      newInstanceDict.connectorType = connectorType
      newInstanceDict.cxfNode = instanceNode
    }
    newInstances[instance] = newInstanceDict
  })

  if (!isElementaryBlock || (isElementaryBlock && (generateElementary || generateCxfCore))) {
    const connections = requiredReferences.connections
    const extendsClauses = requiredReferences.extends_clause
    if (connections !== undefined && connections !== null) {
      // An inherited element is an element of this class, so its node is named in the namespace of this class.
      // It has no other statements, as its declaration is in the CXF of the class that declares it.
      Object.keys(connections).flatMap(fromElement => [fromElement, ...connections[fromElement]]).forEach(element => {
        const name = element.split(/[.[]/)[0]
        if (!(name in newInstances) && inheritedElements.has(name)) {
          newInstances[name] = {
            cxfNode: rdflib.sym(`${blockNode.value}.${name}`),
            dimensions: [],
            integerBinding: null,
            typeSpecifier: undefined,
            cxfType: null,
            connectorType: null,
            childConnectorTypes: {}
          }
        }
      })
      Object.keys(connections).forEach(fromElement => {
        const toElements = connections[fromElement]
        toElements.forEach(toElement => {
          cr.getConnectionPairs(fromElement, toElement, newInstances).forEach(([from, to]) => {
            const fromNode = getInstanceNode(graph, from, newInstances, rdfNs, s231Ns, cxfPrefix, objectsDirectory, lookup)
            const toNode = getInstanceNode(graph, to, newInstances, rdfNs, s231Ns, cxfPrefix, objectsDirectory, lookup)
            if (fromNode !== null && toNode !== null) {
              graph.add(fromNode, s231Ns('isConnectedTo'), toNode)
            }
          })
        })
      })
    }
    if (extendsClauses !== undefined && extendsClauses !== null) {
      extendsClauses.map(getExtendsText).filter((text) => text !== '')
        .forEach((text) => graph.add(blockNode, s231Ns('extends'), text))
    }
    if (simplifiedJson && blockNode !== null && Array.isArray(simplifiedJson.stored_class_definitions)) {
      const formatRef = (parts) => (parts || []).map(p => (p.dot_op ? '.' : '') + (p.identifier || '') +
        (p.array_subscripts ? '[' + p.array_subscripts.map(s => (s.expression === undefined ? ':' : json2moExpression.parse(s.expression))).join(',') + ']' : '')).join('')
      let order = 0 // of the connect clauses
      for (const clsDef of simplifiedJson.stored_class_definitions) {
        const lcs = clsDef.class_specifier && clsDef.class_specifier.long_class_specifier
        const comp = lcs && lcs.composition
        if (!comp) continue
        const allElements = [
          ...(comp.element_list || []),
          ...(comp.element_sections || comp.element_section || []).flatMap(s => [...(s.public_element_list || []), ...(s.protected_element_list || [])])
        ]
        for (const el of allElements) {
          if (el.class_definition && !isInCdl(blockNode)) {
            addNestedClass(el.class_definition, blockNode, graph, { rdfNs, s231Ns, lblNs, modelicaNs })
          }
          if (el.constraining_clause && el.description && el.component_clause && Array.isArray(el.component_clause.component_list)) {
            for (const scl of el.component_clause.component_list) {
              const id = scl.declaration && scl.declaration.identifier
              // A protected element of an elementary block is not exported, and has no type.
              if (!newInstances[id]?.cxfType) continue
              const node = newInstances[id].cxfNode
              if (el.description.description_string) graph.add(node, s231Ns('description'), el.description.description_string)
              if (Array.isArray(el.description.annotation) && el.description.annotation.length > 0) {
                addComponentAnnotations(el.description.annotation, id, node, graph, s231Ns, s231SspcNs, lblNs, rdfNs)
              }
            }
          }
        }
        for (const sec of (comp.element_sections || comp.element_section || [])) {
          const eqs = sec.equation_section && sec.equation_section.equation
          if (!Array.isArray(eqs)) continue
          for (const eq of eqs) {
            if (!eq.connect_clause) continue
            const detail = {
              from: formatRef(eq.connect_clause.from),
              to: formatRef(eq.connect_clause.to)
            }
            if (!isInCdl(blockNode)) {
              detail.order = ++order
              const pairs = cr.getConnectionPairs(detail.from, detail.to, newInstances, () => {}).map((pair) => pair.map(cr.formatReference))
              if (pairs.length !== 1 || cr.connectionKey(...pairs[0]) !== cr.connectionKey(detail.from, detail.to)) detail.pairs = pairs
            }
            if (eq.description?.description_string) detail.description = eq.description.description_string
            const ann = serializeAnnotation(eq.description?.annotation)
            if (ann !== null) detail.annotation = ann
            if (!isInCdl(blockNode) || detail.description || detail.annotation) {
              graph.add(blockNode, lblNs('connectionDetail'), JSON.stringify(detail))
            }
          }
        }
      }
    }
  }

  let cxfJson = null
  rdflib.serialize(null, graph, uri, 'application/ld+json', (err, jsonldData) => {
    if (err) {
      throw err
    }
    cxfJson = JSON.parse(jsonldData)
  })
  if (cxfJson) {
    const graphNodes = Array.isArray(cxfJson['@graph']) ? cxfJson['@graph'] : [cxfJson]
    const urnPrefixes = [
      ['S231_SSPC', sourceLayout.NAMESPACES.S231_SSPC],
      ['LBL', sourceLayout.NAMESPACES.LBL]
    ]
    const used = new Set()
    for (const node of graphNodes) {
      for (const [prefix, ns] of urnPrefixes) {
        for (const key of Object.keys(node)) {
          if (key.startsWith(ns)) {
            node[`${prefix}:${key.slice(ns.length)}`] = node[key]
            delete node[key]
            used.add(prefix)
          }
        }
      }
    }
    if (used.size > 0) {
      cxfJson['@context'] = cxfJson['@context'] || {}
      for (const [prefix, ns] of urnPrefixes) {
        if (used.has(prefix)) cxfJson['@context'][prefix] = ns
      }
    }
  }
  return cxfJson
}

function getNode (prefix, s231Ns, cxfPrefix, nodeName) {
  return prefix === 's231' ? s231Ns(nodeName) : cxfPrefix(nodeName)
}

function getChildConnectorType (instance, portReference, objectsDirectory, lookup, s231Ns) {
  const port = cr.stripSubscripts(cr.splitComponentReference(portReference)[0]).trim()
  if (instance.childConnectorTypes[port] !== undefined) {
    return instance.childConnectorTypes[port]
  }
  let connectorType = s231Ns('Connector')
  if (objectsDirectory !== null && instance.typeSpecifier !== undefined) {
    const components = getPublicComponents(instance.typeSpecifier, objectsDirectory, lookup)
    if (components !== null && components[port] !== undefined) {
      const typeSpecifier = components[port]
      if (typeSpecifier.endsWith('IntegerInput') || typeSpecifier.endsWith('BooleanInput') || typeSpecifier.endsWith('RealInput') ||
          typeSpecifier.endsWith('IntegerOutput') || typeSpecifier.endsWith('BooleanOutput') || typeSpecifier.endsWith('RealOutput')) {
        connectorType = s231Ns(typeSpecifier.split('.').slice(-1)[0])
      }
    }
  }
  instance.childConnectorTypes[port] = connectorType
  return connectorType
}

/**
 * Get the node of one side of a connection, adding the nodes it hangs from: an element of an
 * instance array, such as con[1,2], becomes a node of its own below the array, with the array's
 * type; a port becomes a node below its instance or element.
 *
 * @param {Object} graph the CXF graph
 * @param {Reference} reference the side of the connection, see connectReference.js
 * @param {Object<string, InstanceRecord>} newInstances instances of the class, by name
 * @param {Function} rdfNs RDF namespace
 * @param {Function} s231Ns S231 namespace
 * @param {Function} cxfPrefix namespace of the class
 * @param {string|null} objectsDirectory directory of the objects JSON, to type the ports of elements
 * @param {ClassLookup} lookup lookup of the classes, see 'ut.createLookup'
 * @returns {Object} the node
 */
function getInstanceNode (graph, reference, newInstances, rdfNs, s231Ns, cxfPrefix, objectsDirectory, lookup) {
  // TODO: uncomment to translate flatten vectors [] to _
  // while (element.includes('[')) {
  //   let startIdx = element.indexOf('[')
  //   let endIdx = element.indexOf(']')
  //   let arraySubscript = element.slice(startIdx+1, endIdx)
  //   element = element.slice(0, startIdx) + '_' + arraySubscript + element.slice(endIdx+1)
  // }

  const instance = newInstances[reference.instance]
  const instanceNode = instance.cxfNode
  if (reference.port === '' && reference.instanceSubscripts === null) {
    return instanceNode
  }
  // The node of an element instance is named '<package>.<instance>'. The instance name is cut off
  // as a whole, as a quoted name such as 'a.b' contains dots.
  const suffix = `.${reference.instance}`
  const instanceIri = instanceNode.value.endsWith(suffix) ? instanceNode.value.slice(0, -suffix.length) : instanceNode.value.split('.').slice(0, -1).join('.')
  const instancePackage = instanceIri.split('#')[1]
  const prefix = instanceNode.prefix
  const instanceName = reference.instance + cr.formatSubscripts(reference.instanceSubscripts)
  const portName = reference.port + cr.formatSubscripts(reference.portSubscripts)
  let parentNode = instanceNode
  // Only an element with integer indices, such as con[1,2], becomes a typed node of its own.
  // A reference whose subscripts could not be evaluated is written as in the source, below the array.
  const isArrayElement = cr.isArrayElement(reference)
  if (reference.instanceSubscripts !== null && !isArrayElement && reference.port === '') {
    const node = getNode(prefix, s231Ns, cxfPrefix, `${instancePackage}.${instanceName}`)
    graph.add(instanceNode, s231Ns('hasInstance'), node)
    return node
  }
  if (isArrayElement) {
    const arrayElementNode = getNode(prefix, s231Ns, cxfPrefix, `${instancePackage}.${instanceName}`)
    graph.add(instanceNode, s231Ns('hasInstance'), arrayElementNode)
    if (instance.cxfType !== null) {
      graph.add(arrayElementNode, rdfNs('type'), instance.cxfType)
    }
    graph.add(arrayElementNode, s231Ns('label'), instanceName)
    parentNode = arrayElementNode
  }
  if (reference.port === '') {
    if (isArrayElement && instance.connectorType !== null) {
      graph.add(parentNode, rdfNs('type'), instance.connectorType)
    }
    return parentNode
  }
  const node = getNode(prefix, s231Ns, cxfPrefix, `${instancePackage}.${instanceName}.${portName}`)
  graph.add(parentNode, s231Ns('hasInstance'), node)
  if (isArrayElement) {
    graph.add(node, rdfNs('type'), getChildConnectorType(instance, reference.port, objectsDirectory, lookup, s231Ns))
  }
  return node
}

/**
 * The text between the quotes of a Modelica string literal, with its escapes
 * as written, or null when `value` is not one (a parameter reference, a
 * function call, a number).
 *
 * @param value a modification value as `parseModification` returns it
 */
function stringLiteralText (value) {
  if (typeof value !== 'string') return null
  const match = /^"((?:[^"\\]|\\.)*)"$/.exec(value.trim())
  return match === null ? null : match[1]
}

/**
 * The value of each element of an array, from `fill(value, n1, ...)`. The text of a string
 * literal keeps its quotes. Returns undefined if `value` is an expression.
 */
function elementOfFill (text) {
  const element = /^fill\s*\(\s*("(?:[^"\\]|\\.)*"|[^\s,(){}"]+)\s*,[^()]*\)$/.exec(text)?.[1]
  if (element === 'true' || element === 'false') return element === 'true'
  return element === undefined || isNaN(Number(element)) ? element : Number(element)
}

/**
 * Adds an attribute of a variable, such as its unit, to its node.
 *
 * The QUDT terms of a unit and of a quantity don't tell how they were written: `s-1` and `1/s`
 * are both unit:PER-SEC. The original text of a unit, displayUnit or quantity is kept, as LBL:unit,
 * LBL:displayUnit or LBL:quantity, if the translator would not write it from the other terms.
 *
 * @param {Object} [typeAttributes] - the attributes that the variable has from its Modelica SI type,
 *   see 'siTypeAttributes', which the translator doesn't write
 */
function addAttributesToNode (graph, s231Ns, key, modDict, instanceNode, s231SspcNs, lblNs, typeAttributes = {}) {
  if (key === 'value') {
    graph.add(instanceNode, s231Ns('value'), modDict.value)
  } else {
    if (modDict[key] && typeof modDict[key] === 'object' && modDict[key].final === true) {
      graph.add(instanceNode, s231SspcNs('finalAttribute'), key)
    }
    // An attribute of an array has the same value for each element, as with `each`
    const isFill = typeof modDict[key].value === 'string' && /^fill\s*\(/.test(modDict[key].value)
    const value = isFill ? elementOfFill(modDict[key].value) : modDict[key].value
    if (!isFill || value !== undefined) {
      if (key === 'final') {
        graph.add(instanceNode, s231Ns('isFinal'), true)
      }
      // unit, displayUnit and quantity are read from the text of a string
      // literal, which keeps its quotes in the modification.
      const literal = stringLiteralText(value)
      const text = literal === null ? value : literal
      const addOriginal = (written) => {
        const isOfType = text === typeAttributes[key] && modDict[key].final !== true
        if (literal !== null && (written !== text || isOfType)) graph.add(instanceNode, lblNs(key), text)
      }
      if (text === '' && ['unit', 'displayUnit', 'quantity'].includes(key)) addOriginal()
      // The translator recognizes a unit that is the name of a parameter, but not these.
      if (['quantity', 'displayUnit'].includes(key) && literal === null && typeof text === 'string' && text !== '') {
        const name = decodeURIComponent(instanceNode.value.split('#').pop())
        logger.warn(`${key} of ${name} is set to the expression ${text}, which CXF records as the string "${text}".`)
      }
      if (['start', 'nominal', 'fixed', 'instantiate', 'min', 'max'].includes(key)) {
        graph.add(instanceNode, s231Ns(key), value)
      } else if (key === 'unit') {
        // TODO: check qudt class name
        if (text !== undefined && text !== null && text !== '') {
          const qu = getQudtUnit(text)
          if (qu !== null) {
            graph.add(instanceNode, qudtNs('hasUnit'), qu)
            addOriginal(qudt.qudtToUnit(qudt.unitToQudt(text)))
          } else {
            graph.add(instanceNode, s231Ns('hasUnit'), String(text))
          }
        }
      } else if (key === 'displayUnit') {
        if (text !== undefined && text !== null && text !== '') {
          graph.add(instanceNode, s231Ns('displayUnit'), String(text))
          addOriginal(text)
        }
      } else if (key === 'quantity') {
        if (text !== undefined && text !== null && text !== '') {
          const qk = getQudtQuantityKind(text)
          if (qk !== null) {
            graph.add(instanceNode, qudtNs('hasQuantityKind'), qk)
            const isDelta = qudt.isDeltaQuantity(text)
            if (isDelta) graph.add(instanceNode, qudtNs('isDeltaQuantity'), true)
            addOriginal(qudt.qudtToQuantity(qudt.quantityToQudt(text), { isDelta }))
          } else {
            graph.add(instanceNode, s231Ns('hasQuantityKind'), String(text))
          }
        }
      }
    }
  }
}

/**
 * Parse a modification into `{ value, <attribute>: { value } … }`.
 *
 * `keepStringQuotes` selects how a string value is read. A component
 * modification (`parameter String s = "W"`, `assMes(message="…")`) is
 * Modelica expression text: the literal keeps its quotes so that `"W"`
 * (a literal) and `W` (a reference to a parameter named W) stay distinct,
 * exactly as `2.5` and `k` do, and only the bare words true/false are
 * Booleans. An annotation (`Documentation(info="…")`,
 * `__cdl(hasFmuPath="…")`) carries plain text attributes, read with the
 * quotes removed.
 */
function parseModification (mod, instance, attributeList, typeSpecifier = '', keepStringQuotes = false) {
  let res = {}
  if (mod !== undefined && 'equal' in mod && mod.equal) {
    if (mod.expression !== undefined && mod.expression !== null) {
      if ('simple_expression' in mod.expression && mod.expression.simple_expression !== undefined) {
        let value = mod.expression.simple_expression
        if (typeof value === 'string') {
          const literal = keepStringQuotes ? null : stringLiteralText(value)
          if (literal !== null) {
            res.value = literal
          } else if (isNaN(Number(value))) {
            if (!keepStringQuotes) {
              value = value.replace(/"/g, '')
              value = value.replace(/'/g, '')
            }
            if (value === 'true') {
              res.value = true
            } else if (value === 'false') {
              res.value = false
            } else {
              res.value = value
            }
          } else {
            res.value = Number(value)
          }
        } else {
          res.value = json2moExpression.parse(mod.expression)
        }
      } else {
        // stringify if expresion and other expressions
        res.value = json2moExpression.parse(mod.expression)
      }
    }
  }
  let res2
  if (mod !== undefined && 'class_modification' in mod) {
    res2 = parseClassModification(mod.class_modification, instance, attributeList, keepStringQuotes)
  }
  res = Object.assign({}, res, res2)
  return res
}

function parseClassModification (classMod, instance, attributeList, keepStringQuotes = false) {
  const res = {}
  if (classMod !== undefined) {
    classMod.forEach(eleModRep => {
      if ('element_redeclaration' in eleModRep && eleModRep.element_redeclaration !== undefined) {
        const eleRed = eleModRep.element_redeclaration

        if ('component_clause1' in eleRed && eleRed.component_clause1 !== undefined) {
          const componentClause1 = eleRed.component_clause1
          const redeclarationStr = json2moComponentClause1.parse(componentClause1)
          if (redeclarationStr !== undefined && redeclarationStr !== null && redeclarationStr.length > 0) {
            if ('redeclarationModification' in res) {
              res.redeclarationModification.push(redeclarationStr)
            } else {
              res.redeclarationModification = [redeclarationStr]
            }
          }
        }
      }
      if ('element_modification_or_replaceable' in eleModRep && eleModRep.element_modification_or_replaceable !== undefined) {
        if ('element_modification' in eleModRep.element_modification_or_replaceable && eleModRep.element_modification_or_replaceable.element_modification !== undefined) {
          let eleModName = eleModRep.element_modification_or_replaceable.element_modification.name
          if (!attributeList.includes(eleModName)) {
            if (instance !== null && instance !== undefined && instance.length > 0) {
              eleModName = instance + '.' + eleModName
            }
          }
          let modDict
          if ('modification' in eleModRep.element_modification_or_replaceable.element_modification) {
            modDict = parseModification(eleModRep.element_modification_or_replaceable.element_modification.modification, instance, attributeList, '', keepStringQuotes)
          }
          if (eleModName in res) {
            if (Array.isArray(res[eleModName])) {
              res[eleModName] = [...res[eleModName], modDict]
            } else {
              res[eleModName] = [res[eleModName], modDict]
            }
          } else {
            res[eleModName] = modDict
          }

          if ('final' in eleModRep.element_modification_or_replaceable && eleModRep.element_modification_or_replaceable.final) {
            res[eleModName].final = true
          }
        }
      }
    })
  }
  return res
}

function getQudtUnit (value) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  const unit = String(value)
  const name = qudt.unitToQudt(unit)
  if (name !== null) {
    return qudtUnitNs(name)
  }
  logger.warn(`Unit ${unit} could not be mapped to QUDT. Using S231:hasUnit with literal value ${unit}.`)
  return null
}

function getQudtQuantityKind (value) {
  if (value === undefined || value === null || value === '') {
    return null
  }
  const quantity = String(value)
  const name = qudt.quantityToQudt(quantity)
  if (name !== null) {
    return qudtQuantityKindNs(name)
  }
  logger.warn(`Quantity kind ${quantity} could not be mapped to QUDT. Using S231:hasQuantityKind with literal value ${quantity}.`)
  return null
}

/**
 * Write CXF-Core.jsonld, which merges the CXF of classes, such as the CDL elementary blocks,
 * with the classes and properties of the S231 vocabulary.
 *
 * @param {Array<string>} cxfFiles paths of the CXF files to merge
 * @param {string} outputFile path of the file to write
 * @param {boolean} [prettyPrint=false] whether to pretty-print the output
 */
function getCxfCore (cxfFiles, outputFile, prettyPrint = false) {
  let graphContext = {}
  let graph = []
  cxfFiles.forEach((cxfFile) => {
    const cxfGraph = JSON.parse(fs.readFileSync(cxfFile, 'utf-8'))
    graphContext = Object.assign(graphContext, cxfGraph['@context'] ? cxfGraph['@context'] : {})
    graph = graph.concat(cxfGraph['@graph'] ? cxfGraph['@graph'] : [])
  })

  const s231ClassesPropertiesJson = getCxfClassesProperties()
  graphContext = Object.assign(graphContext, s231ClassesPropertiesJson['@context'] ? s231ClassesPropertiesJson['@context'] : {})
  graph = graph.concat(s231ClassesPropertiesJson['@graph'] ? s231ClassesPropertiesJson['@graph'] : [])

  const cxfCoreJsonld = {
    '@context': graphContext,
    '@graph': graph
  }
  const out = prettyPrint ? JSON.stringify(cxfCoreJsonld, null, 2) : JSON.stringify(cxfCoreJsonld)
  ut.writeFile(outputFile, out)
}

function getCxfClassesProperties () {
  const uri = 'https://data.ashrae.org/s231.ttl'
  const body = fs.readFileSync(path.join(__dirname, 's231ClassesProperties.ttl'), 'utf-8')
  const mimeType = 'text/turtle'
  const s231ClassesProperties = rdflib.graph()

  try {
    rdflib.parse(body, s231ClassesProperties, uri, mimeType)
  } catch (err) {
    logger.error(err)
  }

  let s231ClassesPropertiesJson = null
  rdflib.serialize(null, s231ClassesProperties, uri, 'application/ld+json', (err, jsonldData) => {
    if (err) {
      throw err
    }
    s231ClassesPropertiesJson = JSON.parse(jsonldData)
  })
  return s231ClassesPropertiesJson
}

/**
 * Determine whether an annotation array contains `__cdl(isControls=true)`.
 *
 * @param annotation raw annotation array (e.g. from a component description)
 * @returns {boolean}
 */
function isControlsAnnotation (annotation) {
  if (annotation === undefined || annotation === null) {
    return false
  }
  for (let i = 0; i < annotation.length; i++) {
    const elementModificationOrReplaceable = annotation[i].element_modification_or_replaceable
    const elementModification = (elementModificationOrReplaceable !== undefined && elementModificationOrReplaceable !== null)
      ? elementModificationOrReplaceable.element_modification
      : undefined
    if (elementModification === undefined || elementModification === null || elementModification.name !== '__cdl') {
      continue
    }
    const classModification = (elementModification.modification !== undefined && elementModification.modification !== null)
      ? elementModification.modification.class_modification
      : undefined
    if (classModification === undefined || classModification === null) {
      continue
    }
    for (let j = 0; j < classModification.length; j++) {
      const keyModificationOrReplaceable = classModification[j].element_modification_or_replaceable
      const keyModification = (keyModificationOrReplaceable !== undefined && keyModificationOrReplaceable !== null)
        ? keyModificationOrReplaceable.element_modification
        : undefined
      if (keyModification !== undefined && keyModification !== null && keyModification.name === 'isControls') {
        const expression = (keyModification.modification !== undefined && keyModification.modification !== null &&
          keyModification.modification.expression !== undefined && keyModification.modification.expression !== null)
          ? keyModification.modification.expression.simple_expression
          : undefined
        if (expression !== undefined && expression !== null && String(expression).toLowerCase() === 'true') {
          return true
        }
      }
    }
  }
  return false
}

/**
 * Find a control instance redeclared inside an extends clause and annotated
 * with `__cdl(isControls=true)`. Templates declare a replaceable controller in
 * an interface and redeclare it in the extends clause of the concrete model,
 * e.g. `extends Interface(redeclare ... ctl annotation(__cdl(isControls=true)))`.
 *
 * @param objects the model's objects JSON
 * @param parentInstance prefix for nested instances
 * @returns {[string, object]|null} [controlInstanceName, controlInstanceDict] or null
 */
function findControlInstanceInExtends (objects, parentInstance = '') {
  const instances = (objects !== undefined && objects.instances !== undefined) ? objects.instances : {}
  const requiredReferences = (objects !== undefined && objects.requiredReferences !== undefined && objects.requiredReferences !== null)
    ? objects.requiredReferences
    : {}
  const extendsClauses = requiredReferences.extends_clause
  if (extendsClauses === undefined || extendsClauses === null) {
    return null
  }
  // within of the enclosing model, used to qualify the synthesized instance.
  let modelWithin = null
  Object.keys(instances).forEach(name => {
    if (instances[name].type === 'long_class_specifier' && modelWithin === null) {
      modelWithin = instances[name].within
    }
  })
  let result = null
  extendsClauses.forEach(extendsClause => {
    const classModification = extendsClause.class_modification
    if (classModification === undefined || classModification === null) {
      return
    }
    classModification.forEach(modification => {
      if (result !== null) {
        return
      }
      const redeclaration = modification.element_redeclaration
      const replaceable = (redeclaration !== undefined && redeclaration !== null) ? redeclaration.element_replaceable : undefined
      const componentClause1 = (replaceable !== undefined && replaceable !== null) ? replaceable.component_clause1 : undefined
      if (componentClause1 === undefined || componentClause1 === null) {
        return
      }
      const componentDeclaration1 = componentClause1.component_declaration1
      const declaration = (componentDeclaration1 !== undefined && componentDeclaration1 !== null) ? componentDeclaration1.declaration : undefined
      const instanceIdentifier = (declaration !== undefined && declaration !== null) ? declaration.identifier : undefined
      const description = (componentDeclaration1 !== undefined && componentDeclaration1 !== null) ? componentDeclaration1.description : undefined
      const annotation = (description !== undefined && description !== null) ? description.annotation : undefined
      if (instanceIdentifier === undefined || !isControlsAnnotation(annotation)) {
        return
      }
      const controlInstance = parentInstance === '' ? instanceIdentifier : parentInstance + '.' + instanceIdentifier
      const controlInstanceDict = {
        type_specifier: componentClause1.type_specifier,
        type: 'element',
        compositionSpecifier: 'public',
        single_component_list: { declaration: { identifier: instanceIdentifier } },
        annotation: null,
        semantics: {},
        cdl_annotations: { isControls: 'True' },
        isVector: false,
        arraySubscripts: '',
        replaceable: true,
        constraining_clause: null,
        within: modelWithin
      }
      result = [controlInstance, controlInstanceDict]
    })
  })
  return result
}

function findControlInstance (objects, directory, lookup, parentInstance = '') {
  let found = false
  let instances
  let controlInstance = null
  let controlInstanceDict = null

  if ('instances' in objects && objects.instances !== undefined) {
    instances = objects.instances
  }
  Object.keys(instances).forEach(instance => {
    const instanceDict = instances[instance]
    if ('cdl_annotations' in instanceDict && instanceDict.cdl_annotations !== undefined && instanceDict.cdl_annotations !== null) {
      const cdlAnnotations = instanceDict.cdl_annotations
      if ('isControls' in cdlAnnotations && cdlAnnotations.isControls === 'True') {
        found = true
        controlInstance = parentInstance === '' ? instance : parentInstance + '.' + instance
        controlInstanceDict = instanceDict
      }
    }
    // The class of an enumeration, such as the type of an enumeration parameter, has a null type_specifier.
    if (!found && 'type_specifier' in instanceDict && instanceDict.type_specifier !== undefined && instanceDict.type_specifier !== null) {
      const instanceTypeSpecifier = instanceDict.type_specifier
      if (instanceTypeSpecifier !== 'Modelica' && !instanceTypeSpecifier.startsWith('Modelica.') && !instanceTypeSpecifier.startsWith('Buildings.Controls.OBC.CDL')) {
        const moFiles = lookup.getMoFiles(instanceTypeSpecifier)
        let objectsFile2 = null; let objects2 = null; let parentInstance2 = null
        for (let i = 0; i < moFiles.length; i++) {
          const moFile = moFiles[i]
          objectsFile2 = ut.getOutputFile(moFile, 'objects', directory)
          if (fs.existsSync(objectsFile2)) {
            objects2 = JSON.parse(fs.readFileSync(objectsFile2, 'utf-8'))
            parentInstance2 = parentInstance === '' ? instance : parentInstance + '.' + instance
          }
        }
        if (objectsFile2 !== null && parentInstance2 !== null && objects2 !== null) {
          const res = findControlInstance(objects2, directory, lookup, parentInstance2)
          controlInstance = res === null ? null : res[0]
          controlInstanceDict = res === null ? null : res[1]
        }
      }
      if (controlInstance !== null) {
        found = true
        return controlInstance
      }
    }
  })
  if (found) {
    return [controlInstance, controlInstanceDict]
  }
  // Not found as a component instance; check extends-clause redeclarations
  // (templates redeclare a replaceable controller annotated isControls=true).
  return findControlInstanceInExtends(objects, parentInstance)
}

/**
 * Export to CXF the instance of a Modelica model annotated with '__cdl(isControls=true)'.
 * The instance may be nested in a sub-model, or redeclared in an extends clause.
 *
 * The CXF of the model, with the controls instance only, and the CXF of the class of the
 * controls instance are written to '<directory>/cxf/'. The objects JSON of the model and of
 * the classes it uses must be in '<directory>/objects/', see 'parser.getJsons'.
 *
 * @param {string} moFile path of the Modelica file of the model
 * @param {string} directory directory of the objects JSON and of the output, 'current' for the current directory
 * @param {boolean} [prettyPrint=false] whether to pretty-print the output
 * @param {ClassLookup} [lookup] lookup of the classes used by the model, by default the one of 'moFile',
 *     see 'ut.createLookup'. Pass the lookup given to 'parser.getJsons', if any.
 * @returns {string|null} path of the Modelica file of the class of the controls instance,
 *     or null if the model has no controls instance, in which case nothing is written
 * @throws {Error} if a redeclared controls instance is not a subtype of its constraining type
 */
function getCxfFromModelica (moFile, directory, prettyPrint = false, lookup = ut.createLookup([moFile])) {
  if (directory === 'current') {
    directory = process.cwd()
  }
  const objectsJsonPath = ut.getOutputFile(moFile, 'objects', directory)
  const objects = JSON.parse(fs.readFileSync(objectsJsonPath, 'utf-8'))
  // A controller redeclared in an extends clause must satisfy the constrainedby
  // constraint of the replaceable declaration it overrides; throw otherwise.
  validateExtendsRedeclarations(moFile, directory, lookup)
  const res = findControlInstance(objects, directory, lookup)
  let controlInstance, controlInstanceDict

  if (res !== null) {
    controlInstance = res[0]
    controlInstanceDict = res[1]
  }
  if (controlInstance !== null && controlInstance !== undefined) {
    let originalModelName; let originalModelDict; const originalInstances = {}
    for (let i = 0; i < Object.keys(objects.instances).length; i++) {
      const instanceName = Object.keys(objects.instances)[i]
      const instanceDict = objects.instances[instanceName]
      if ('type' in instanceDict && instanceDict.type === 'long_class_specifier') {
        originalModelName = instanceName
        originalModelDict = instanceDict
        break
      }
    }
    /**
     * Generate CXF graph for original model containing control instance
     */
    originalInstances[originalModelName] = originalModelDict
    originalInstances[controlInstance] = controlInstanceDict
    const originalBlockName = moFile.split(path.sep)[moFile.split(path.sep).length - 1].split('.mo')[0]
    const originalCxfGraphJsonLd = getCxfGraph(originalInstances, [], originalBlockName, false, false, new Set(), lookup, directory)
    if (originalCxfGraphJsonLd !== undefined && originalCxfGraphJsonLd !== null && Object.keys(originalCxfGraphJsonLd).length > 0) {
      const originalCxfGraphJsonLdOut = prettyPrint ? JSON.stringify(originalCxfGraphJsonLd, null, 2) : JSON.stringify(originalCxfGraphJsonLd)
      const originalCxfPath = ut.getOutputFile(moFile, 'cxf', directory)
      ut.writeFile(originalCxfPath, originalCxfGraphJsonLdOut)
    }

    /**
     * Generate CXF graph for class definition of control instance
     */
    const controlInstanceType = controlInstanceDict.type_specifier
    const controlFile = lookup.getMoFiles(controlInstanceType)[0]
    const controlObjectsJsonPath = ut.getOutputFile(controlFile, 'objects', directory)
    const controlObjects = JSON.parse(fs.readFileSync(controlObjectsJsonPath, 'utf-8'))
    const instances = controlObjects.instances
    const requiredReferences = controlObjects.requiredReferences
    const blockName = controlFile.split(path.sep)[controlFile.split(path.sep).length - 1].split('.mo')[0]
    const inheritedElements = getInheritedElements(controlFile, controlObjects, directory, lookup)
    const cxfGraphJsonLd = getCxfGraph(instances, requiredReferences, blockName, false, false, inheritedElements, lookup, directory)
    if (cxfGraphJsonLd !== undefined && cxfGraphJsonLd !== null && Object.keys(cxfGraphJsonLd).length > 0) {
      addSourceToCxf(cxfGraphJsonLd, controlFile, lookup, instances)
      const cxfGraphJsonLdOut = prettyPrint ? JSON.stringify(cxfGraphJsonLd, null, 2) : JSON.stringify(cxfGraphJsonLd)
      const cxfPath = ut.getOutputFile(controlFile, 'cxf', directory)
      ut.writeFile(cxfPath, cxfGraphJsonLdOut)
    }
    return controlFile
  }
  return null
}

/**
 * Add to the CXF of a class where its source is, and the order and comments of its declarations
 * and connect clauses, see 'sourceLayout.addSource'. The classes of the CDL package
 * are left out, as they are referenced from a library and never written from their CXF.
 *
 * @param {Object|null} cxf - The CXF of the class, which is changed.
 * @param {string} moFile - The path to the Modelica file.
 * @param {ClassLookup} lookup - lookup of the used classes, see 'ut.createLookup'
 */
function addSourceToCxf (cxf, moFile, lookup) {
  const className = ut.getClassName(moFile)
  if (cxf === undefined || cxf === null || Object.keys(cxf).length === 0 ||
    className === 'Buildings.Controls.OBC.CDL' || ut.isCdlElementaryClass(className)) {
    return
  }
  const text = fs.readFileSync(moFile, 'utf8')
  // The versions of the libraries of the class and of the classes it uses
  const ownLibrary = className.split('.')[0]
  const versions = new Map()
  const nodes = Array.isArray(cxf['@graph']) ? cxf['@graph'] : [cxf]
  const types = nodes.flatMap(node => [node['@type'], node['LBL:hasSIType'], node['S231:isOfDataType']?.['@id']]).flat()
    .filter(type => typeof type === 'string')
    .map(type => type.replace(/^(ex|S231):/, ''))
  for (const type of new Set(types)) {
    // A type may be relative to the packages of the class, such as 'CDL.Reals.Add'.
    const [usedFile] = type.includes('.') ? lookup.searchPath([type], ut.readWithin(moFile) ?? '', moFile) : []
    const library = usedFile === undefined ? null : ut.getLibrary(usedFile)
    if (library !== null && library.name !== ownLibrary && !versions.has(library.name)) {
      versions.set(library.name, ut.getLibraryVersion(usedFile))
    }
  }
  const orderFile = path.join(path.dirname(moFile), 'package.order')
  const { error, lost } = sourceLayout.addSource(cxf, {
    text,
    file: ut.getClassPath(moFile).split(path.sep).join('/'),
    version: ut.getLibraryVersion(moFile),
    uses: [...versions].filter(([, version]) => version !== undefined)
      .map(([library, version]) => `${library}(version="${version}")`).sort(),
    packageOrder: path.basename(moFile) === 'package.mo' && fs.existsSync(orderFile) ? fs.readFileSync(orderFile, 'utf8') : undefined
  })
  if (error !== undefined) {
    logger.warn(`The CXF of ${moFile} has neither the order nor the comments of its declarations. ${error}`)
  }
  for (const part of lost) {
    logger.warn(`CXF does not record a part of ${moFile}, ${part}`)
  }
}

/**
 * Get the names of the elements that a class inherits from the classes it extends, and from their base classes.
 *
 * @param {string} moFile - The path to the Modelica file of the class.
 * @param {Object} objects - The instances and connections of the class.
 * @param {string} directory - The directory to which the instances and connections of the base classes are written.
 * @param {ClassLookup} [lookup] - lookup of the classes, by default the one of 'moFile', see 'ut.createLookup'
 * @returns {Set<string>} The names of the inherited elements.
 */
function getInheritedElements (moFile, objects, directory, lookup = ut.createLookup([moFile])) {
  const names = new Set()
  const readFiles = new Set([path.resolve(moFile)])
  const addBaseClassElements = (classMoFile, classObjects) => {
    const within = Object.values(classObjects.instances ?? {}).find(dict => dict.type === 'long_class_specifier')?.within
    const extendsClauses = classObjects.requiredReferences?.extends_clause ?? []
    extendsClauses.filter(extendsClause => typeof extendsClause.name === 'string').forEach(extendsClause => {
      const [baseMoFile] = lookup.searchPath([extendsClause.name], within, classMoFile)
      // The objects of a file that stores several classes, such as Modelica/Icons.mo, are not those of the base class.
      if (baseMoFile === undefined || path.basename(baseMoFile, '.mo') !== extendsClause.name.split('.').pop() ||
        readFiles.has(path.resolve(baseMoFile))) {
        return
      }
      readFiles.add(path.resolve(baseMoFile))
      const baseObjectsFile = ut.getOutputFile(baseMoFile, 'objects', directory)
      if (!fs.existsSync(baseObjectsFile)) {
        return
      }
      const baseObjects = JSON.parse(fs.readFileSync(baseObjectsFile, 'utf-8'))
      Object.keys(baseObjects.instances ?? {})
        .filter(name => baseObjects.instances[name].type === 'element')
        .forEach(name => names.add(name))
      addBaseClassElements(baseMoFile, baseObjects)
    })
  }
  addBaseClassElements(moFile, objects)
  return names
}

/**
 * Read the public component instances of a Modelica class from its generated
 * `objects` JSON, as a map of component name to type specifier.
 *
 * @param {string} typeSpecifier - fully-qualified class name
 * @param {string} directory - directory containing the generated objects JSON
 * @param {ClassLookup} lookup - lookup of the classes, see 'ut.createLookup'
 * @returns {Object<string,string>|null} component name -> type specifier, or
 *          null if the class's objects JSON cannot be located.
 */
function getPublicComponents (typeSpecifier, directory, lookup) {
  const moFiles = lookup.getMoFiles(typeSpecifier)
  if (moFiles === undefined || moFiles === null || moFiles.length === 0) {
    return null
  }
  const objectsJsonPath = ut.getOutputFile(moFiles[0], 'objects', directory)
  if (!fs.existsSync(objectsJsonPath)) {
    return null
  }
  const objects = JSON.parse(fs.readFileSync(objectsJsonPath, 'utf-8'))
  const instances = (objects !== null && objects.instances !== undefined) ? objects.instances : {}
  const components = {}
  Object.keys(instances).forEach(name => {
    const dict = instances[name]
    if (dict.type === 'element' && dict.compositionSpecifier === 'public' &&
        dict.type_specifier !== undefined && dict.type_specifier !== null) {
      components[name] = dict.type_specifier
    }
  })
  return components
}

/**
 * Resolve the constraining type of a replaceable component declared in a class.
 *
 * Per the Modelica Language Specification, the constraining type is the type
 * given in the `constrainedby` clause, or the declared type itself when there
 * is no `constrainedby`.
 *
 * @param {string} baseClass - class declaring the replaceable component
 * @param {string} instanceName - the replaceable component identifier
 * @param {string} directory - directory containing the generated objects JSON
 * @param {ClassLookup} lookup - lookup of the classes, see 'ut.createLookup'
 * @returns {string|null} the constraining type, or null if not found.
 */
function getConstrainingType (baseClass, instanceName, directory, lookup) {
  const moFiles = lookup.getMoFiles(baseClass)
  if (moFiles === undefined || moFiles === null || moFiles.length === 0) {
    return null
  }
  const objectsJsonPath = ut.getOutputFile(moFiles[0], 'objects', directory)
  if (!fs.existsSync(objectsJsonPath)) {
    return null
  }
  const objects = JSON.parse(fs.readFileSync(objectsJsonPath, 'utf-8'))
  const instances = (objects !== null && objects.instances !== undefined) ? objects.instances : {}
  const dict = instances[instanceName]
  if (dict === undefined || dict === null) {
    return null
  }
  if (dict.constraining_clause !== undefined && dict.constraining_clause !== null &&
      dict.constraining_clause.name !== undefined && dict.constraining_clause.name !== null) {
    return dict.constraining_clause.name
  }
  // No `constrainedby` clause: the constraining type is the declared type.
  return (dict.type_specifier !== undefined) ? dict.type_specifier : null
}

/**
 * Check whether `redeclaredType` is a structural subtype of `constrainingType`.
 *
 * Modelica uses structural subtyping (Modelica Language Specification, ch. 6):
 * `redeclaredType` is a subtype of `constrainingType` if it provides every
 * public component of the constraining type with a matching name and type.
 *
 * @param {string} redeclaredType
 * @param {string} constrainingType
 * @param {string} directory - directory containing the generated objects JSON
 * @param {ClassLookup} lookup - lookup of the classes, see 'ut.createLookup'
 * @returns {boolean}
 */
function isSubtype (redeclaredType, constrainingType, directory, lookup) {
  if (redeclaredType === constrainingType) {
    return true
  }
  const constrainingComponents = getPublicComponents(constrainingType, directory, lookup)
  const redeclaredComponents = getPublicComponents(redeclaredType, directory, lookup)
  if (constrainingComponents === null || redeclaredComponents === null) {
    return false
  }
  return Object.keys(constrainingComponents).every(name =>
    name in redeclaredComponents && redeclaredComponents[name] === constrainingComponents[name])
}

/**
 * Validate that a component redeclared in an extends clause satisfies the
 * `constrainedby` constraint of the replaceable declaration it overrides.
 *
 * The constraining type is read from the base class's replaceable declaration,
 * and the redeclared type must be a (structural) subtype of it, as required by
 * the Modelica Language Specification when redeclaring a replaceable element.
 *
 * @param {string} redeclaredType - type the component is redeclared to
 * @param {string} instanceName - the redeclared component identifier (e.g. 'ctl')
 * @param {string} baseClass - the extended class declaring the replaceable component
 * @param {string} directory - directory containing the generated objects JSON
 * @param {ClassLookup} lookup - lookup of the classes, see 'ut.createLookup'
 * @returns {{valid: boolean, constrainingType: (string|null), message: (string|null)}}
 */
function validateRedeclareConstrainedBy (redeclaredType, instanceName, baseClass, directory, lookup) {
  const constrainingType = getConstrainingType(baseClass, instanceName, directory, lookup)
  if (constrainingType === null) {
    return {
      valid: true,
      constrainingType: null,
      message: `No replaceable '${instanceName}' with a constraining type found in '${baseClass}'; skipping constrainedby validation.`
    }
  }
  const valid = isSubtype(redeclaredType, constrainingType, directory, lookup)
  return {
    valid,
    constrainingType,
    message: valid
      ? null
      : `Redeclared type '${redeclaredType}' for '${instanceName}' is not a subtype of the constraining type '${constrainingType}' (required by 'constrainedby' in '${baseClass}').`
  }
}

/**
 * Validate every component redeclared in the extends clauses of a Modelica
 * class against the `constrainedby` constraint of the replaceable declaration
 * it overrides, and throw if any redeclaration is invalid.
 *
 * @param {string} moFile - path of the Modelica file whose redeclarations are validated
 * @param {string} directory - directory containing the generated objects JSON
 * @param {ClassLookup} [lookup] - lookup of the classes, by default the one of 'moFile', see 'ut.createLookup'
 * @throws {Error} if a redeclared type is not a subtype of its constraining type
 */
function validateExtendsRedeclarations (moFile, directory, lookup = ut.createLookup([moFile])) {
  const objectsJsonPath = ut.getOutputFile(moFile, 'objects', directory)
  if (!fs.existsSync(objectsJsonPath)) {
    return
  }
  const objects = JSON.parse(fs.readFileSync(objectsJsonPath, 'utf-8'))
  const requiredReferences = (objects !== null && objects.requiredReferences !== undefined) ? objects.requiredReferences : {}
  const extendsClauses = requiredReferences.extends_clause
  if (extendsClauses === undefined || extendsClauses === null) {
    return
  }
  extendsClauses.forEach(extendsClause => {
    const baseClass = extendsClause.name
    const classModification = extendsClause.class_modification
    if (baseClass === undefined || baseClass === null || classModification === undefined || classModification === null) {
      return
    }
    classModification.forEach(modification => {
      const redeclaration = modification.element_redeclaration
      const replaceable = (redeclaration !== undefined && redeclaration !== null) ? redeclaration.element_replaceable : undefined
      const componentClause1 = (replaceable !== undefined && replaceable !== null) ? replaceable.component_clause1 : undefined
      if (componentClause1 === undefined || componentClause1 === null) {
        return
      }
      const redeclaredType = componentClause1.type_specifier
      const declaration = (componentClause1.component_declaration1 !== undefined && componentClause1.component_declaration1 !== null)
        ? componentClause1.component_declaration1.declaration
        : undefined
      const instanceName = (declaration !== undefined && declaration !== null) ? declaration.identifier : undefined
      if (redeclaredType === undefined || instanceName === undefined) {
        return
      }
      const result = validateRedeclareConstrainedBy(redeclaredType, instanceName, baseClass, directory, lookup)
      if (!result.valid) {
        throw new Error(result.message)
      }
    })
  })
}

module.exports.getCxfGraph = getCxfGraph
module.exports.getCxfCore = getCxfCore
module.exports.addSourceToCxf = addSourceToCxf
module.exports.parseModification = parseModification
module.exports.parseClassModification = parseClassModification
module.exports.getCxfFromModelica = getCxfFromModelica
module.exports.getInheritedElements = getInheritedElements
module.exports.getPublicComponents = getPublicComponents
module.exports.getConstrainingType = getConstrainingType
module.exports.isSubtype = isSubtype
module.exports.validateRedeclareConstrainedBy = validateRedeclareConstrainedBy
module.exports.validateExtendsRedeclarations = validateExtendsRedeclarations
