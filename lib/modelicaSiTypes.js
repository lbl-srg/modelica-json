'use strict'

/*
 * The attributes of the types of Modelica.Units.SI and Modelica.Units.NonSI.
 *
 * A parameter of such a type is exported as an S231:Real with the QUDT unit and
 * quantity kind of its type. The name of the type is kept as LBL:hasSIType, see
 * docs/cxf-namespaces.md.
 */

const qudt = require('./qudt.js')

// Name of the type -> [unit, quantity, displayUnit]. The quantity is used if
// the name of the type itself has no QUDT quantity kind.
const SI_TYPES = {
  AbsolutePressure: ['Pa', 'Pressure', 'bar'],
  AbsorbedDose: ['Gy', 'AbsorbedDose', null],
  Acceleration: ['m/s2', 'Acceleration', null],
  ActivePower: ['W', 'Power', null],
  Activity: ['Bq', 'Activity', null],
  Admittance: ['S', 'Admittance', null],
  Angle: ['rad', 'Angle', 'deg'],
  AngularAcceleration: ['rad/s2', 'AngularAcceleration', null],
  AngularMomentum: ['kg.m2/s', 'AngularMomentum', null],
  AngularVelocity: ['rad/s', 'AngularVelocity', null],
  ApparentPower: ['VA', 'ApparentPower', null],
  Area: ['m2', 'Area', null],
  BulkModulus: ['Pa', 'BulkModulus', null],
  Capacitance: ['F', 'Capacitance', null],
  CatalyticActivity: ['kat', 'CatalyticActivity', null],
  CoefficientOfHeatTransfer: ['W/(m2.K)', 'CoefficientOfHeatTransfer', null],
  Compressibility: ['1/Pa', 'Compressibility', null],
  Conductivity: ['S/m', 'Conductivity', null],
  Current: ['A', 'ElectricCurrent', null],
  Density: ['kg/m3', 'Density', null],
  DensityOfHeatFlowRate: ['W/m2', 'HeatFlux', null],
  Diameter: ['m', 'Length', null],
  DimensionlessRatio: ['1', 'DimensionlessRatio', null],
  Distance: ['m', 'Length', null],
  DoseEquivalent: ['Sv', 'DoseEquivalent', null],
  Duration: ['s', 'Time', null],
  DynamicViscosity: ['Pa.s', 'DynamicViscosity', null],
  Efficiency: ['1', 'Efficiency', null],
  ElasticModulus: ['Pa', 'ModulusOfElasticity', null],
  ElectricCharge: ['C', 'ElectricCharge', null],
  ElectricFieldStrength: ['V/m', 'ElectricFieldStrength', null],
  ElectricFluxDensity: ['C/m2', 'ElectricFluxDensity', null],
  Emissivity: ['1', 'Emissivity', null],
  Energy: ['J', 'Energy', null],
  EnthalpyFlowRate: ['W', 'EnthalpyFlowRate', null],
  Force: ['N', 'Force', null],
  Frequency: ['Hz', 'Frequency', null],
  Heat: ['J', 'Energy', null],
  HeatCapacity: ['J/K', 'HeatCapacity', null],
  HeatFlowRate: ['W', 'HeatFlowRate', null],
  HeatFlux: ['W/m2', 'HeatFlux', null],
  Height: ['m', 'Length', null],
  Impedance: ['Ohm', 'Impedance', null],
  Impulse: ['N.s', 'Impulse', null],
  Inductance: ['H', 'Inductance', null],
  InternalEnergy: ['J', 'Energy', null],
  Irradiance: ['W/m2', 'Irradiance', null],
  IsentropicExponent: ['1', 'IsentropicExponent', null],
  IsothermalCompressibility: ['1/Pa', 'IsothermalCompressibility', null],
  KinematicViscosity: ['m2/s', 'KinematicViscosity', null],
  Length: ['m', 'Length', null],
  LinearTemperatureCoefficient: ['1/K', 'LinearTemperatureCoefficient', null],
  Luminance: ['cd/m2', 'Luminance', null],
  LuminousFlux: ['lm', 'LuminousFlux', null],
  LuminousIntensity: ['cd', 'LuminousIntensity', null],
  MagneticFieldStrength: ['A/m', 'MagneticFieldStrength', null],
  MagneticFlux: ['Wb', 'MagneticFlux', null],
  MagneticFluxDensity: ['T', 'MagneticFluxDensity', null],
  Mass: ['kg', 'Mass', null],
  MassFlowRate: ['kg/s', 'MassFlowRate', null],
  MassFraction: ['1', 'MassFraction', 'kg/kg'],
  Molality: ['mol/kg', 'Molality', null],
  MolarEnergy: ['J/mol', 'MolarEnergy', null],
  MolarEntropy: ['J/(mol.K)', 'MolarEntropy', null],
  MolarHeatCapacity: ['J/(mol.K)', 'MolarHeatCapacity', null],
  MolarMass: ['kg/mol', 'MolarMass', null],
  MolarVolume: ['m3/mol', 'MolarVolume', null],
  MoleFraction: ['1', 'MoleFraction', null],
  MomentOfForce: ['N.m', 'MomentOfForce', null],
  MomentOfInertia: ['kg.m2', 'MomentOfInertia', null],
  Momentum: ['kg.m/s', 'Momentum', null],
  Period: ['s', 'Time', null],
  Permeability: ['H/m', 'Permeability', null],
  Permittivity: ['F/m', 'Permittivity', null],
  Position: ['m', 'Length', null],
  Power: ['W', 'Power', null],
  PrandtlNumber: ['1', 'DimensionlessRatio', null],
  Pressure: ['Pa', 'Pressure', 'bar'],
  PressureDifference: ['Pa', 'PressureDifference', 'bar'],
  RadiantPower: ['W', 'RadiantFlux', null],
  Radius: ['m', 'Length', null],
  Reactance: ['Ohm', 'Reactance', null],
  ReactivePower: ['var', 'ReactivePower', null],
  ReflectionCoefficient: ['1', 'ReflectionCoefficient', null],
  Reluctance: ['1/H', 'Reluctance', null],
  Resistance: ['Ohm', 'Resistance', null],
  Resistivity: ['Ohm.m', 'Resistivity', null],
  RotationalFrequency: ['1/s', 'RotationalFrequency', null],
  ShearStress: ['Pa', 'ShearStress', null],
  SoundIntensity: ['W/m2', 'SoundIntensity', null],
  SoundPower: ['W', 'SoundPower', null],
  SoundPressureLevel: ['dB', 'SoundPressureLevel', null],
  SpecificEnergy: ['J/kg', 'SpecificEnergy', null],
  SpecificEnthalpy: ['J/kg', 'SpecificEnthalpy', null],
  SpecificEntropy: ['J/(kg.K)', 'SpecificEntropy', null],
  SpecificHeatCapacity: ['J/(kg.K)', 'SpecificHeatCapacity', null],
  SpecificInternalEnergy: ['J/kg', 'SpecificInternalEnergy', null],
  SpecificVolume: ['m3/kg', 'SpecificVolume', null],
  Strain: ['1', 'Strain', null],
  Stress: ['Pa', 'Stress', null],
  SurfaceTension: ['N/m', 'SurfaceTension', null],
  Temperature: ['K', 'ThermodynamicTemperature', 'degC'],
  TemperatureDifference: ['K', 'TemperatureDifference', null],
  TemperatureSlope: ['K/s', 'TemperatureSlope', null],
  ThermalConductance: ['W/K', 'ThermalConductance', null],
  ThermalConductivity: ['W/(m.K)', 'ThermalConductivity', null],
  ThermalDiffusivity: ['m2/s', 'ThermalDiffusivity', null],
  ThermalInsulance: ['m2.K/W', 'ThermalInsulance', null],
  ThermalResistance: ['K/W', 'ThermalResistance', null],
  ThermodynamicTemperature: ['K', 'ThermodynamicTemperature', 'degC'],
  Thickness: ['m', 'Length', null],
  Time: ['s', 'Time', null],
  Torque: ['N.m', 'Torque', null],
  TransmissionCoefficient: ['1', 'TransmissionCoefficient', null],
  Velocity: ['m/s', 'Velocity', null],
  VelocityOfSound: ['m/s', 'SpeedOfSound', null],
  Voltage: ['V', 'ElectricPotential', null],
  Volume: ['m3', 'Volume', null],
  VolumeFlowRate: ['m3/s', 'VolumeFlowRate', null],
  WaveNumber: ['1/m', 'WaveNumber', null],
  Wavelength: ['m', 'Wavelength', null],
  Weight: ['N', 'Weight', null],
  Work: ['J', 'Work', null],
  // Modelica.Units.NonSI (full MSL 4.0 package)
  Angle_deg: ['deg', 'Angle', null],
  AngularVelocity_rpm: ['rpm', 'AngularVelocity', null],
  Area_cm: ['cm2', 'Area', null],
  ElectricCharge_Ah: ['A.h', 'ElectricCharge', null],
  Energy_Wh: ['Wh', 'Energy', null],
  Energy_kWh: ['kWh', 'Energy', null],
  MassFlowRate_gps: ['g/s', 'MassFlowRate', null],
  Pressure_bar: ['bar', 'Pressure', null],
  Temperature_degC: ['degC', 'ThermodynamicTemperature', null],
  Temperature_degF: ['degF', 'ThermodynamicTemperature', null],
  Temperature_degRk: ['degRk', 'ThermodynamicTemperature', null],
  Time_day: ['d', 'Time', null],
  Time_hour: ['h', 'Time', null],
  Time_minute: ['min', 'Time', null],
  Velocity_kmh: ['km/h', 'Velocity', null],
  Volume_litre: ['L', 'Volume', null]
}

/** Returns whether `typeName` is a type of the SI units of the Modelica Standard Library. */
function isSiType (typeName) {
  return typeof typeName === 'string' && /^Modelica\.(?:SIunits|Units\.SI)\./.test(typeName)
}

/**
 * Returns the QUDT unit, the QUDT quantity kind and the display unit that a
 * variable has because of its type.
 *
 * @param {string} typeName Full name of the type, such as 'Modelica.Units.SI.PressureDifference'.
 * @return {{unit: ?string, quantityKind: ?string, isDelta: boolean, displayUnit: ?string}}
 *   The local names of the QUDT terms, and the display unit as written in Modelica.
 */
function siTypeToQudt (typeName) {
  const name = String(typeName).split('.').pop()
  if (!Object.prototype.hasOwnProperty.call(SI_TYPES, name)) {
    return { unit: null, quantityKind: null, isDelta: false, displayUnit: null }
  }
  const [unit, quantity, displayUnit] = SI_TYPES[name]
  return {
    unit: qudt.unitToQudt(unit),
    quantityKind: qudt.quantityToQudt(name) ?? qudt.quantityToQudt(quantity),
    isDelta: qudt.isDeltaQuantity(name),
    displayUnit
  }
}

/**
 * Returns the attributes that a variable has because of its type, as the round
 * trip through QUDT gives them.
 *
 * @param {string} typeName Full name of the type.
 * @return {{unit: ?string, quantity: ?string, displayUnit: ?string}} Modelica attributes.
 */
function siTypeAttributes (typeName) {
  const { unit, quantityKind, isDelta, displayUnit } = siTypeToQudt(typeName)
  return {
    unit: unit === null ? null : qudt.qudtToUnit(unit),
    quantity: quantityKind === null ? null : qudt.qudtToQuantity(quantityKind, { isDelta }),
    displayUnit
  }
}

module.exports = { SI_TYPES, isSiType, siTypeAttributes, siTypeToQudt }
