import { describe, expect, it } from 'vitest';

// @ts-expect-error (Next.js ships no types for its bundled webpack)
import nextWebpackBundle from 'next/dist/compiled/webpack/bundle5';
import webpack from 'webpack';

import { configureNodePolyfills } from './webpack.ts';

const MIGRATION_SECTION =
  'MIGRATION.md#nextjs-most-nodejs-built-in-polyfills-removed-from-storybooknextjs';

const compilers: [string, typeof webpack][] = [
  ['webpack', webpack],
  ['the webpack that Next.js bundles', nextWebpackBundle().webpack],
];

const createCompiler = (webpackInstance: typeof webpack, source: string, bail = false) =>
  webpackInstance(
    configureNodePolyfills(
      {
        mode: 'development',
        target: 'web',
        bail,
        context: import.meta.dirname,
        entry: `data:text/javascript,${encodeURIComponent(source)}`,
        optimization: { emitOnErrors: false },
      },
      webpackInstance
    )
  );

const run = (compiler: webpack.Compiler) =>
  new Promise<webpack.Stats>((resolve, reject) => {
    compiler.run((error, stats) => (stats ? resolve(stats) : reject(error)));
  });

const getErrorMessages = (stats: webpack.Stats) =>
  (stats.toJson({ all: false, errors: true }).errors ?? []).map(({ message }) => message);

describe.each(compilers)('with %s', (_, webpackInstance) => {
  it.each(['console', 'path', 'node:url', '_stream_readable'])(
    'points an unresolved import of %s to the migration guide',
    async (request) => {
      const messages = getErrorMessages(
        await run(createCompiler(webpackInstance, `import ${JSON.stringify(request)};`))
      );

      const moduleName = request.replace('node:', '');
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(`Can't resolve '${moduleName}'`);
      expect(messages[0]).toContain(`removed the "${moduleName}" polyfill from @storybook/nextjs`);
      expect(messages[0]).toContain(MIGRATION_SECTION);
    }
  );

  it.each(['not-a-package', './path', 'path/posix', 'child_process'])(
    'keeps the original error for %s, which never had a polyfill',
    async (request) => {
      const messages = getErrorMessages(
        await run(createCompiler(webpackInstance, `import ${JSON.stringify(request)};`))
      );

      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(`Can't resolve '${request}'`);
      expect(messages[0]).not.toContain('MIGRATION.md');
    }
  );

  it('points to the migration guide when the build bails on the first error', async () => {
    const compiler = createCompiler(webpackInstance, `import 'path';`, true);

    await expect(run(compiler)).rejects.toThrow(MIGRATION_SECTION);
  });

  it('adds the hint once when the errors are read repeatedly', async () => {
    const stats = await run(createCompiler(webpackInstance, `import 'path';`));

    getErrorMessages(stats);
    const messages = getErrorMessages(stats);

    expect(messages).toHaveLength(1);
    expect(messages[0].split(MIGRATION_SECTION)).toHaveLength(2);
  });
});
