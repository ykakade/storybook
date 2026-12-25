import fs from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reactDocgen } from './react-docgen.ts';

let projectDir: string;
let plugin: Awaited<ReturnType<typeof reactDocgen>>;

beforeEach(async () => {
  projectDir = await realpath(await mkdtemp(join(tmpdir(), 'sb-react-docgen-')));
  vi.spyOn(process, 'cwd').mockReturnValue(projectDir);
  plugin = await reactDocgen();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(projectDir, { recursive: true, force: true });
});

async function write(fileName: string, content: string) {
  const path = join(projectDir, fileName);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
  return path;
}

async function documentProps(fileName: string, importSource: string) {
  const src = `
import type { Props } from '${importSource}';

export const Component = (props: Props) => <button {...props} />;
`;
  const id = await write(fileName, src);
  const { transform } = plugin as unknown as {
    transform: (src: string, id: string) => Promise<{ code: string }>;
  };
  const { code } = await transform(src, id);
  const { props } = JSON.parse(code.split('Component.__docgenInfo=')[1]);
  return Object.keys(props ?? {});
}

function countReads(path: string) {
  return vi.mocked(fs.readFileSync).mock.calls.filter(([file]) => file === path).length;
}

describe('react-docgen and imported prop types', () => {
  it('parses a file once for all the components that import it', async () => {
    const barrel = await write('types/index.ts', `export * from './props';`);
    const props = await write('types/props.ts', 'export interface Props { label: string }');
    vi.spyOn(fs, 'readFileSync');

    expect(await documentProps('A.tsx', './types')).toEqual(['label']);
    expect(await documentProps('B.tsx', './types')).toEqual(['label']);
    expect(await documentProps('nested/C.tsx', '../types')).toEqual(['label']);

    expect(countReads(barrel)).toBe(1);
    expect(countReads(props)).toBe(1);
  });

  it('parses a file again after it changes', async () => {
    const props = await write('props.ts', 'export interface Props { before: string }');
    vi.spyOn(fs, 'readFileSync');
    expect(await documentProps('A.tsx', './props')).toEqual(['before']);

    await write('props.ts', 'export interface Props { after: string }');

    expect(await documentProps('B.tsx', './props')).toEqual(['after']);
    expect(countReads(props)).toBe(2);
  });

  it('follows a change in a file that an unchanged file imports', async () => {
    await write(
      'props.ts',
      `import type { Base } from './base'; export interface Props extends Base { own: string }`
    );
    await write('base.ts', 'export interface Base { before: string }');
    expect(await documentProps('A.tsx', './props')).toEqual(['before', 'own']);

    await write('base.ts', 'export interface Base { after: string }');

    expect(await documentProps('B.tsx', './props')).toEqual(['after', 'own']);
  });

  it('follows the creation and deletion of a file that an unchanged file imports', async () => {
    await write(
      'props.ts',
      `import type { Base } from './base'; export interface Props extends Base { own: string }`
    );
    expect(await documentProps('A.tsx', './props')).toEqual(['own']);

    const base = await write('base.ts', 'export interface Base { inherited: string }');
    expect(await documentProps('B.tsx', './props')).toEqual(['inherited', 'own']);

    await rm(base);
    expect(await documentProps('C.tsx', './props')).toEqual(['own']);
  });

  it('follows a change in a symlinked workspace package', async () => {
    await write('packages/ui/index.ts', 'export interface Props { before: string }');
    await mkdir(join(projectDir, 'app/node_modules'), { recursive: true });
    await symlink(
      join(projectDir, 'packages/ui'),
      join(projectDir, 'app/node_modules/ui'),
      'junction'
    );
    await write('packages/ui/package.json', JSON.stringify({ name: 'ui', main: 'index.ts' }));
    expect(await documentProps('app/A.tsx', 'ui')).toEqual(['before']);

    await write('packages/ui/index.ts', 'export interface Props { after: string }');

    expect(await documentProps('app/B.tsx', 'ui')).toEqual(['after']);
  });

  it('resolves the aliases in a shared file with the tsconfig of each component', async () => {
    await write(
      'shared/props.ts',
      `import type { Theme } from '@theme'; export interface Props extends Theme { own: string }`
    );
    for (const app of ['web', 'admin']) {
      await write(`${app}/theme.ts`, `export interface Theme { ${app}: string }`);
      await write(
        `${app}/tsconfig.json`,
        JSON.stringify({ compilerOptions: { paths: { '@theme': ['./theme'] } } })
      );
    }

    expect(await documentProps('web/A.tsx', '../shared/props')).toEqual(['web', 'own']);
    expect(await documentProps('admin/B.tsx', '../shared/props')).toEqual(['admin', 'own']);
  });
});
