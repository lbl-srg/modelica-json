'use strict'

const as = require('assert')
const mo = require('mocha')
const qudt = require('../lib/qudt.js')
const { SI_TYPES, isSiType, siTypeAttributes, siTypeToQudt } = require('../lib/modelicaSiTypes.js')

mo.describe('modelicaSiTypes.js', function () {
  mo.it('has a QUDT unit and quantity kind for every type', function () {
    for (const name of Object.keys(SI_TYPES)) {
      const { unit, quantityKind } = siTypeToQudt(`Modelica.Units.SI.${name}`)
      as.ok(unit !== null && qudt.qudtToUnit(unit) !== null, `${name} has no QUDT unit`)
      as.ok(quantityKind !== null && qudt.qudtToQuantity(quantityKind) !== null, `${name} has no QUDT quantity kind`)
    }
  })

  mo.it('returns the attributes of a type', function () {
    as.deepStrictEqual(siTypeToQudt('Modelica.Units.SI.PressureDifference'),
      { unit: 'PA', quantityKind: 'Pressure', isDelta: true, displayUnit: SI_TYPES.PressureDifference[2] })
    as.deepStrictEqual(siTypeAttributes('Modelica.Units.SI.PressureDifference'),
      { unit: 'Pa', quantity: 'PressureDifference', displayUnit: SI_TYPES.PressureDifference[2] })
    as.deepStrictEqual(siTypeToQudt('Modelica.Units.SI.Duration'), { unit: 'SEC', quantityKind: 'Time', isDelta: false, displayUnit: null })
    as.deepStrictEqual(siTypeToQudt('Modelica.Units.SI.toString'), { unit: null, quantityKind: null, isDelta: false, displayUnit: null })
  })

  mo.it('recognizes the types of the Modelica Standard Library', function () {
    as.ok(isSiType('Modelica.Units.SI.Length') && isSiType('Modelica.SIunits.Length'))
    as.ok(!isSiType('Real') && !isSiType(undefined))
  })
})
