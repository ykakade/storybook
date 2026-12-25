import { afterEach, describe, expect, it, vi } from 'vitest';

import { type JsPackageManager, getIncompatibleStorybookPackages } from 'storybook/internal/common';
import type { StorybookConfig } from 'storybook/internal/types';

import { satisfies, sortReversed } from 'verkit';

import { checkFix } from '../helpers/fix-test-utils.ts';
import { upgradeStorybookRelatedDependencies } from './upgrade-storybook-related-dependencies.ts';

vi.mock('storybook/internal/common', { spy: true });

const check = async ({
  packageManager,
  main: mainConfig = {},
  storybookVersion = '9.0.0',
}: {
  packageManager: Partial<JsPackageManager>;
  main?: Partial<StorybookConfig> & Record<string, unknown>;
  storybookVersion?: string;
}) => {
  return checkFix(upgradeStorybookRelatedDependencies, {
    packageManager: { getPublishedPeerDependencies: async () => ({}), ...packageManager } as any,
    configDir: '',
    mainConfig: mainConfig as any,
    storybookVersion,
    storiesPaths: [],
  });
};

describe('upgrade-storybook-related-dependencies fix', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should detect storyshots registered in main.js', async () => {
    const analyzedPackages = [
      {
        packageName: '@chromatic-com/storybook',
        packageVersion: '1.2.9',
        availableUpgrade: '2.0.0',
        hasIncompatibleDependencies: false,
      },
      {
        packageName: '@storybook/jest',
        packageVersion: '0.2.3',
        availableUpgrade: '1.0.0',
        hasIncompatibleDependencies: false,
      },
      {
        packageName: '@storybook/addon-a11y',
        packageVersion: '7.0.0',
        availableUpgrade: '8.0.0',
        hasIncompatibleDependencies: true,
      },
      {
        packageName: 'storybook',
        packageVersion: '8.0.0',
        availableUpgrade: '8.0.0',
        hasIncompatibleDependencies: true,
      },
    ];
    vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue(analyzedPackages);

    const mockPackageManager = {
      getAllDependencies: () =>
        analyzedPackages.reduce(
          (acc, { packageName, packageVersion }) => {
            acc[packageName] = packageVersion;
            return acc;
          },
          {} as Record<string, string>
        ),
      latestVersion: async (pkgName: string) =>
        analyzedPackages.find((pkg) => pkg.packageName === pkgName)?.availableUpgrade || '',
      getInstalledVersion: async (pkgName: string) =>
        analyzedPackages.find((pkg) => pkg.packageName === pkgName)?.packageVersion || null,
      packageJsonPaths: ['package.json'],
    };

    await expect(
      check({
        packageManager: mockPackageManager,
      })
    ).resolves.toMatchInlineSnapshot(`
      {
        "upgradable": [
          {
            "afterVersion": "1.0.0",
            "beforeVersion": "0.2.3",
            "packageName": "@storybook/jest",
          },
          {
            "afterVersion": "8.0.0",
            "beforeVersion": "7.0.0",
            "packageName": "@storybook/addon-a11y",
          },
        ],
      }
    `);
  });

  it('keeps the major of a lockstep-scoped package whose siblings stay behind', async () => {
    vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue([
      {
        packageName: '@nx/storybook',
        packageVersion: '22.7.5',
        hasIncompatibleDependencies: true,
      },
    ]);
    const latestVersion = vi.fn(async (_packageName: string, constraint?: string) =>
      constraint === '^22.7.5' ? '22.9.0' : '23.2.1'
    );

    const result = await check({
      packageManager: {
        getAllDependencies: () => ({ '@nx/storybook': '22.7.5', '@nx/web': '22.7.5' }),
        latestVersion,
        getInstalledVersion: async () => '22.7.5',
      },
    });

    expect(result).toEqual({
      upgradable: [
        { packageName: '@nx/storybook', beforeVersion: '22.7.5', afterVersion: '22.9.0' },
      ],
    });
  });

  it('upgrades a package across majors when its scope is not lockstep', async () => {
    vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue([
      {
        packageName: '@chromatic-com/storybook',
        packageVersion: '3.2.7',
        hasIncompatibleDependencies: true,
      },
    ]);
    const latestVersion = vi.fn(async (_packageName: string, constraint?: string) =>
      constraint === '^3.2.7' ? '3.2.9' : '4.1.0'
    );

    const result = await check({
      packageManager: {
        getAllDependencies: () => ({
          '@chromatic-com/storybook': '3.2.7',
          '@chromatic-com/playwright': '0.10.0',
        }),
        latestVersion,
        getInstalledVersion: async () => '3.2.7',
      },
    });

    expect(result).toEqual({
      upgradable: [
        { packageName: '@chromatic-com/storybook', beforeVersion: '3.2.7', afterVersion: '4.1.0' },
      ],
    });
  });

  it.each([
    ['2.0.7', '<3.0.0', '2.0.8'],
    ['3.0.0-beta.1', undefined, '3.0.3'],
    ['3.0.0', undefined, '3.0.3'],
  ])(
    'caps msw-storybook-addon %s below its next major with constraint %s',
    async (beforeVersion, expectedConstraint, afterVersion) => {
      vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue([]);
      const latestVersion = vi.fn(async (_packageName: string, constraint?: string) =>
        constraint === '<3.0.0' ? '2.0.8' : '3.0.3'
      );

      const result = await check({
        packageManager: {
          getAllDependencies: () => ({ 'msw-storybook-addon': beforeVersion }),
          latestVersion,
          getInstalledVersion: async () => beforeVersion,
        },
      });

      expect(latestVersion).toHaveBeenCalledWith('msw-storybook-addon', expectedConstraint);
      expect(result).toEqual({
        upgradable: [{ packageName: 'msw-storybook-addon', beforeVersion, afterVersion }],
      });
    }
  );

  it('upgrades other packages across majors next to a capped msw-storybook-addon', async () => {
    vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue([]);
    const latestVersion = vi.fn(async (packageName: string, constraint?: string) => {
      if (packageName === 'msw-storybook-addon') {
        return constraint === '<3.0.0' ? '2.0.7' : '3.0.3';
      }
      return '2.0.0';
    });

    const result = await check({
      packageManager: {
        getAllDependencies: () => ({
          'msw-storybook-addon': '2.0.7',
          '@example/storybook-addon': '1.0.0',
        }),
        latestVersion,
        getInstalledVersion: async (packageName: string) =>
          packageName === 'msw-storybook-addon' ? '2.0.7' : '1.0.0',
      },
    });

    expect(result).toEqual({
      upgradable: [
        { packageName: '@example/storybook-addon', beforeVersion: '1.0.0', afterVersion: '2.0.0' },
      ],
    });
  });

  describe('storybook peer range of the published release', () => {
    const setup = ({
      packageName = 'storybook-addon-example',
      installed,
      isInstalledCompatible = false,
      tags,
      peers,
    }: {
      packageName?: string;
      installed: string;
      isInstalledCompatible?: boolean;
      tags: { latest: string; next?: string };
      peers: Record<string, Record<string, string> | null>;
    }) => {
      vi.mocked(getIncompatibleStorybookPackages).mockResolvedValue([
        {
          packageName,
          packageVersion: installed,
          hasIncompatibleDependencies: !isInstalledCompatible,
        },
      ]);
      return {
        getAllDependencies: () => ({ [packageName]: installed }),
        getInstalledVersion: async () => installed,
        latestVersion: vi.fn(async (request: string, constraint?: string) => {
          if (request === `${packageName}@next`) {
            return tags.next ?? null;
          }
          return constraint
            ? (sortReversed(Object.keys(peers)).find((version) => satisfies(version, constraint)) ??
                null)
            : tags.latest;
        }),
        getPublishedPeerDependencies: vi.fn(
          async (_packageName: string, version: string) => peers[version]
        ),
      };
    };

    it('takes the next release for a Storybook prerelease that latest does not support', async () => {
      const packageManager = setup({
        packageName: '@storybook/react-native',
        installed: '10.6.2',
        tags: { latest: '10.7.1', next: '11.0.0-next.1' },
        peers: {
          '10.7.1': { storybook: '^10.5.4' },
          '11.0.0-next.1': { storybook: '^11.0.0-beta.1' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0-beta.1' })).toEqual({
        upgradable: [
          {
            packageName: '@storybook/react-native',
            beforeVersion: '10.6.2',
            afterVersion: '11.0.0-next.1',
          },
        ],
      });
    });

    it('takes a newer next release when the installed prerelease is ahead of latest', async () => {
      const packageManager = setup({
        installed: '11.0.0-next.1',
        tags: { latest: '10.7.1', next: '11.0.0-next.5' },
        peers: {
          '10.7.1': { storybook: '^10.5.4' },
          '11.0.0-next.5': { storybook: '^11.0.0-beta.1' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0-beta.1' })).toEqual({
        upgradable: [
          {
            packageName: 'storybook-addon-example',
            beforeVersion: '11.0.0-next.1',
            afterVersion: '11.0.0-next.5',
          },
        ],
      });
    });

    it('takes the newest older major that supports Storybook when latest needs a newer one', async () => {
      const packageManager = setup({
        installed: '8.0.0',
        tags: { latest: '11.0.1' },
        peers: {
          '8.0.0': { storybook: '^8.0.0' },
          '9.2.0': { storybook: '^9.0.0' },
          '10.6.0': { storybook: '^10.0.0' },
          '10.7.1': { storybook: '^10.5.4' },
          '11.0.1': { storybook: '^11.0.0' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '10.6.11' })).toEqual({
        upgradable: [
          {
            packageName: 'storybook-addon-example',
            beforeVersion: '8.0.0',
            afterVersion: '10.7.1',
          },
        ],
      });
    });

    it('does not take a prerelease for a stable Storybook', async () => {
      const packageManager = setup({
        installed: '1.0.0',
        isInstalledCompatible: true,
        tags: { latest: '1.1.0', next: '2.0.0-next.1' },
        peers: {
          '1.1.0': { storybook: '^10.0.0' },
          '2.0.0-next.1': { storybook: '^11.0.0' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0' })).toBeNull();
      expect(packageManager.latestVersion).not.toHaveBeenCalledWith('storybook-addon-example@next');
    });

    it('keeps a compatible installed version when no newer release supports Storybook', async () => {
      const packageManager = setup({
        installed: '10.2.0',
        isInstalledCompatible: true,
        tags: { latest: '11.0.1' },
        peers: {
          '10.2.0': { storybook: '^10.0.0' },
          '11.0.1': { storybook: '^11.0.0' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '10.6.11' })).toBeNull();
    });

    it('takes latest when neither the installed version nor any release supports Storybook', async () => {
      const packageManager = setup({
        installed: '3.0.0',
        tags: { latest: '4.1.0', next: '5.0.0-next.0' },
        peers: {
          '3.0.0': { storybook: '^9.0.0' },
          '4.1.0': { storybook: '^10.0.0' },
          '5.0.0-next.0': { storybook: '^10.0.0' },
        },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0-beta.1' })).toEqual({
        upgradable: [
          {
            packageName: 'storybook-addon-example',
            beforeVersion: '3.0.0',
            afterVersion: '4.1.0',
          },
        ],
      });
    });

    it.each([
      ['has no storybook peer', { react: '^19.0.0' }],
      ['has a storybook peer that is not a range', { storybook: 'next' }],
      ['cannot be read', null],
    ])('takes latest when its peer dependencies: %s', async (_, latestPeers) => {
      const packageManager = setup({
        installed: '1.0.0',
        tags: { latest: '2.0.0', next: '3.0.0-next.0' },
        peers: { '2.0.0': latestPeers, '3.0.0-next.0': { storybook: '^11.0.0-beta.0' } },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0-beta.1' })).toEqual({
        upgradable: [
          {
            packageName: 'storybook-addon-example',
            beforeVersion: '1.0.0',
            afterVersion: '2.0.0',
          },
        ],
      });
    });

    it('does not look up peer dependencies when latest is already installed', async () => {
      const packageManager = setup({
        installed: '2.0.0',
        isInstalledCompatible: true,
        tags: { latest: '2.0.0' },
        peers: { '2.0.0': { storybook: '^11.0.0' } },
      });

      expect(await check({ packageManager, storybookVersion: '11.0.0' })).toBeNull();
      expect(packageManager.getPublishedPeerDependencies).not.toHaveBeenCalled();
    });
  });
});
