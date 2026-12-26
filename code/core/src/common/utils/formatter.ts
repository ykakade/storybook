import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Prettier interface definition
// Note: We want to avoid importing prettier directly to prevent bundling its type import
// because prettier is an optional peer dependency and might not be available
interface Prettier {
  resolveConfig: (filePath: string, options?: { editorconfig?: boolean }) => Promise<any>;
  format: (content: string, options?: any) => Promise<string> | string;
  check: (content: string, options?: any) => Promise<boolean>;
  clearConfigCache: () => Promise<void>;
  formatWithCursor: (
    content: string,
    options?: any
  ) => Promise<{ formatted: string; cursorOffset: number }>;
  getFileInfo: (
    filePath: string,
    options?: any
  ) => Promise<{ ignored: boolean; inferredParser: string | null }>;
  getSupportInfo: () => Promise<{ languages: any[]; options: any[] }>;
  resolveConfigFile: (filePath?: string) => Promise<string | null>;
  version: string;
  AstPath: any;
  doc: any;
  util: any;
}

export async function getPrettier(): Promise<Prettier> {
  try {
    return await import('prettier');
  } catch {
    return {
      AstPath: class {} as any,
      doc: {} as any,
      util: {} as any,
      version: '0.0.0-fallback',
      resolveConfig: async () => null,
      format: (content: string) => Promise.resolve(content),
      check: () => Promise.resolve(false),
      clearConfigCache: () => Promise.resolve(undefined),
      formatWithCursor: () => Promise.resolve({ formatted: '', cursorOffset: 0 }),
      getFileInfo: async () => ({ ignored: false, inferredParser: null }),
      getSupportInfo: () => Promise.resolve({ languages: [], options: [] }),
      resolveConfigFile: async () => null,
    };
  }
}

/** The Prettier the project of `filePath` installed, if any. */
async function getProjectPrettier(filePath: string): Promise<Prettier | undefined> {
  try {
    const prettierPath = createRequire(resolve(filePath)).resolve('prettier');
    const module = await import(pathToFileURL(prettierPath).href);
    // Node exposes a CommonJS Prettier, such as prettier@3's index.cjs, only as the default export.
    return 'resolveConfig' in module ? module : module.default;
  } catch {
    return undefined;
  }
}

// Prettier's CLI merges `.editorconfig` under the Prettier config, its API only when asked to.
const resolveMergedConfig = ({ resolveConfig }: Prettier, filePath: string) =>
  resolveConfig(filePath, { editorconfig: true });

/**
 * Format the content of a file with the project's Prettier config and `.editorconfig`, using the
 * Prettier the project installed, or else the one next to Storybook. Without either config, or
 * without a Prettier, the content is returned as is.
 */
export async function formatFileContent(filePath: string, content: string): Promise<string> {
  try {
    // The Prettier next to the file first: a CLI run through npx has none of its own.
    const prettier = (await getProjectPrettier(filePath)) ?? (await getPrettier());
    const config = await resolveMergedConfig(prettier, filePath);

    if (!config || Object.keys(config).length === 0) {
      return content;
    }

    return await prettier.format(content, { ...config, filepath: filePath });
  } catch {
    return content;
  }
}

/**
 * Format an edit of an existing file the way the project formats it: with the Prettier the project
 * installed, its Prettier config and its `.editorconfig`. Without a Prettier config the content is
 * returned as is, since Prettier's defaults would restyle the whole file.
 */
export async function formatExistingFile(filePath: string, content: string): Promise<string> {
  try {
    const prettier = await getProjectPrettier(filePath);
    if (!prettier || !(await prettier.resolveConfig(filePath))) {
      return content;
    }
    const config = await resolveMergedConfig(prettier, filePath);
    return await prettier.format(content, { ...config, filepath: filePath });
  } catch {
    return content;
  }
}
