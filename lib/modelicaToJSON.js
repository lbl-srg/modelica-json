'use strict'
// const pa = require('path')
// const pro = require('child_process')
const fs = require('bluebird').promisifyAll(require('fs'))
const logger = require('winston')
const ut = require('../lib/util.js')
const antlr4 = require('antlr4/index')
const ModelicaParser = require('../jsParser/antlrFiles/modelicaParser').modelicaParser
const ModelicaLexer = require('../jsParser/antlrFiles/modelicaLexer').modelicaLexer
const storedDefinitionVisitor = require('../jsParser/parser/Stored_definitionVisitor')

/** Collects the syntax errors that ANTLR reports, which by default it only
  * prints to the console before recovering.
  */
class SyntaxErrorCollector extends antlr4.error.ErrorListener {
  constructor () {
    super()
    this.errors = []
  }

  syntaxError (recognizer, offendingSymbol, line, column, msg) {
    this.errors.push(`line ${line}:${column} ${msg}`)
  }
}

/** Parses Modelica source text into raw-json.
  *
  *@param {String} fileContents Modelica source text
  *@param {Object} [options]
  *@param {Boolean} [options.strict=false] if true, throw a SyntaxError on any
  *  syntax error instead of letting ANTLR recover, which can silently drop code
  *@return A raw-json representation of the source, without the file paths that toJSON() adds.
  */
function parseString (fileContents, { strict = false } = {}) {
  const inputStream = new antlr4.InputStream(fileContents)
  const lexer = new ModelicaLexer(inputStream)
  const commonTokenStream = new antlr4.CommonTokenStream(lexer)
  const parser = new ModelicaParser(commonTokenStream)
  const collector = new SyntaxErrorCollector()
  if (strict) {
    lexer.removeErrorListeners()
    parser.removeErrorListeners()
    lexer.addErrorListener(collector)
    parser.addErrorListener(collector)
  }
  const visitor = new storedDefinitionVisitor.Stored_definitionVisitor()
  const parseTree = parser.stored_definition()
  if (collector.errors.length > 0) {
    throw new SyntaxError('Modelica syntax errors:\n  ' + collector.errors.join('\n  '))
  }
  const op = visitor.visitStored_definition(parseTree)
  const jsonContent = JSON.stringify(op).replace(/"args":/g, '"arguments":')
  logger.debug('Parsing output to json.')
  return JSON.parse(jsonContent)
}

/** Parses the modelica file and returns a promise.
  *
  *@param {String} modelicaFile full path of modelica file to be parsed
  *@return A JSON representation of the Modelica file.
  */
function toJSON (modelicaFile) {
  logger.debug('Invoking parser for ' + modelicaFile)
  const fileContents = fs.readFileSync(modelicaFile, 'utf8')
  const res = parseString(fileContents)

  try {
    // Add the modelica file name, as this is needed to look up its instances
    if (!res) {
      throw new Error('Parser returned null instead of json structure. Did you install Java properly?')
    }
    Object.assign(res,
      { modelicaFile: ut.getRelativePath(modelicaFile) },
      { fullMoFilePath: modelicaFile }
    )
    return res
  } catch (error) {
    const em = error
    logger.error(em)
    throw new SyntaxError(em)
  }
}

module.exports.toJSON = toJSON
module.exports.parseString = parseString
