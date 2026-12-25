import { statSync } from 'node:fs';

import type { Importer } from 'react-docgen';
import { makeFsImporter } from 'react-docgen';

type LookupModule = NonNullable<Parameters<typeof makeFsImporter>[0]>;
type ParseCache = NonNullable<Parameters<typeof makeFsImporter>[1]>['parseCache'];

function getFileVersion(filename: string) {
  const stats = statSync(filename, { throwIfNoEntry: false });
  return stats && `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

// Parses each imported file once for all the components that import it, until the file changes on
// disk. It checks the disk because Vite does not watch files that are only imported for their types.
export function createSharedImporter() {
  const parseCache: ParseCache = new Map();
  const parsedVersions = new Map<string, string | undefined>();
  let currentImporter: Importer;

  // react-docgen binds a cached file to the importer that first parsed it. This one is safe to bind,
  // because it resolves nested imports for the component that is being documented now.
  const importer: Importer = (...args) => currentImporter(...args);

  return {
    forComponent(lookupModule: LookupModule): Importer {
      currentImporter = makeFsImporter(
        (source, basedir) => {
          const filename = lookupModule(source, basedir);
          const version = getFileVersion(filename);
          if (parsedVersions.get(filename) !== version) {
            parseCache.delete(filename);
            parsedVersions.set(filename, version);
          }
          return filename;
        },
        { parseCache, resolveCache: new Map() }
      );
      return importer;
    },
    clear() {
      parseCache.clear();
      parsedVersions.clear();
    },
  };
}
