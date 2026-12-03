import * as FileSystem from '@effect/platform/FileSystem';
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem';
import { Effect } from 'effect';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import ts from 'typescript';

// Check concrete I/O bypasses, not whether a file happens to import Effect.
// Host callbacks, pure reducers, and synchronous DSP need no runtime wrapper.
function bypasses(source: string, file: string) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  function visit(node: ts.Node) {
    const spec =
      ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
              node.expression.getText(tree) === 'require')
          ? node.arguments[0]
          : undefined;
    if (
      spec &&
      ts.isStringLiteralLike(spec) &&
      /^(?:node:)?(?:fs(?:\/promises)?|child_process|https?)$/.test(spec.text)
    )
      found.push(
        `${file}:${tree.getLineAndCharacterOfPosition(spec.getStart(tree)).line + 1} ${spec.text}`,
      );
    if (
      ts.isCallExpression(node) &&
      ['fetch', 'globalThis.fetch', 'window.fetch'].includes(
        node.expression.getText(tree),
      )
    )
      found.push(
        `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1} raw fetch`,
      );
    ts.forEachChild(node, visit);
  }
  visit(tree);
  return found;
}

test('application filesystem, HTTP and subprocess I/O go through platform services', () =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const files = (yield* fs.readDirectory('src', {
        recursive: true,
      })).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'));
      assert(files.length > 0);
      const violations = yield* Effect.forEach(files, (file) =>
        fs
          .readFileString(join('src', file))
          .pipe(Effect.map((source) => bypasses(source, file))),
      );
      assert.deepEqual(violations.flat(), []);
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  ));

test('the boundary check sees static, dynamic and CommonJS imports but ignores comments', () => {
  assert.equal(
    bypasses(
      `import 'node:fs/promises'; import('child_process'); require('fs'); globalThis.fetch('/'); // fetch()`,
      'fixture.ts',
    ).length,
    4,
  );
});
