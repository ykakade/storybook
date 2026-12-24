import type { Compiler, WebpackPluginInstance } from 'webpack';

const PLUGIN_NAME = 'StorybookRemovedPolyfillHintPlugin';
const MIGRATION_GUIDE_URL =
  'https://github.com/storybookjs/storybook/blob/next/MIGRATION.md#nextjs-most-nodejs-built-in-polyfills-removed-from-storybooknextjs';
const UNRESOLVED_REQUEST_REGEX = /^Module not found: Error: Can't resolve '([^']+)'/;

const REMOVED_POLYFILLS = new Set([
  '_stream_duplex',
  '_stream_passthrough',
  '_stream_readable',
  '_stream_transform',
  '_stream_writable',
  'assert',
  'console',
  'constants',
  'domain',
  'http',
  'https',
  'os',
  'path',
  'punycode',
  'querystring',
  'string_decoder',
  'sys',
  'timers',
  'tty',
  'url',
  'vm',
]);

const addMigrationHint = (error: Error) => {
  const request = error.message.match(UNRESOLVED_REQUEST_REGEX)?.[1];
  // Webpack passes the same error objects through `processErrors` each time it reads the errors.
  if (!request || !REMOVED_POLYFILLS.has(request) || error.message.includes(MIGRATION_GUIDE_URL)) {
    return;
  }

  error.message += `\n\nStorybook 11 removed the "${request}" polyfill from @storybook/nextjs. See the migration guide:\n${MIGRATION_GUIDE_URL}`;
};

export class RemovedPolyfillHintPlugin implements WebpackPluginInstance {
  apply(compiler: Compiler) {
    compiler.hooks.compilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.processErrors.tap(PLUGIN_NAME, (errors) => {
        errors.forEach(addMigrationHint);
        return errors;
      });
    });

    // Production builds set `bail`, so webpack fails the run and never reports compilation errors.
    compiler.hooks.failed.tap(PLUGIN_NAME, addMigrationHint);
  }
}
