import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import test from 'node:test'
import ts from 'typescript'

test('Orca frame dependencies do not load Node or worker-only modules', () => {
  const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
  const seen = new Set<string>()
  function visit(path: string, trace: string[]): void {
    if (seen.has(path)) return
    seen.add(path)
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
    const link = (name: string): void => {
      if (name === 'orca') return
      assert.ok(name.startsWith('.'), `Unexpected frame dependency: ${[...trace, name].join(' → ')}`)
      const next = resolve(dirname(path), name)
      assert.ok(existsSync(next), `Missing frame dependency: ${name}`)
      visit(next, [...trace, name])
    }
    function inspect(node: ts.Node): void {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) || (ts.isExportDeclaration(node) && !node.isTypeOnly)) link(node.moduleSpecifier.text)
      } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) link(node.arguments[0].text)
      ts.forEachChild(node, inspect)
    }
    inspect(source)
  }
  for (const panel of manifest.contributes.panels) visit(resolve(panel.entry), [panel.entry])
})
