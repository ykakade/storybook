import { dirname } from 'node:path';

import {
  JsPackageManager,
  findIncompatibleStorybookRange,
  getIncompatibleStorybookPackages,
  isCorePackage,
  isSatelliteAddon,
} from 'storybook/internal/common';
import { logger } from 'storybook/internal/node-logger';

import { getMajor, isGreaterThan, isPrerelease } from 'verkit';

import { isAtOrPastVersion } from '../helpers/versionBoundary.ts';
import type { Fix } from '../types.ts';

type PackageMetadata = {
  packageName: string;
  beforeVersion: string;
  afterVersion: string;
};

// Yarn patches, local paths, git and URL specifiers, and workspaces have no registry version to bump.
const NON_REGISTRY_SPECIFIER = /^(patch|file|link|portal|git|http|https|workspace):|^git\+/;

// Scopes whose packages are released in lockstep and must share a major version.
const LOCKSTEP_SCOPES = new Set(['@nx']);

// Packages whose next major breaks existing setups, mapped to the first version not to upgrade to.
const VERSION_CEILINGS: Record<string, string> = {
  'msw-storybook-addon': '3.0.0',
};

const scopeOf = (packageName: string) =>
  packageName.startsWith('@') ? packageName.slice(0, packageName.indexOf('/')) : null;

async function findVersionToUpgradeTo({
  packageManager,
  packageName,
  storybookVersion,
  beforeVersion,
  isInstalledCompatible,
  constraint,
}: {
  packageManager: JsPackageManager;
  packageName: string;
  storybookVersion: string;
  beforeVersion: string;
  isInstalledCompatible: boolean;
  constraint: string;
}): Promise<string | null> {
  const supportsStorybook = async (version: string) => {
    const peerDependencies = await packageManager.getPublishedPeerDependencies(
      packageName,
      version
    );
    return !findIncompatibleStorybookRange(peerDependencies ?? {}, storybookVersion);
  };

  const latest = await packageManager.latestVersion(packageName, constraint || undefined);
  if (!latest || (isInstalledCompatible && !isGreaterThan(latest, beforeVersion))) {
    return null;
  }
  if (await supportsStorybook(latest)) {
    return latest;
  }

  if (isPrerelease(storybookVersion) && !constraint) {
    const next = await packageManager.latestVersion(`${packageName}@next`);
    if (next && (await supportsStorybook(next))) {
      return next;
    }
  }

  let major = getMajor(latest);
  while (major > getMajor(beforeVersion)) {
    const older = await packageManager.latestVersion(
      packageName,
      [constraint, `<${major}.0.0`].filter(Boolean).join(' ')
    );
    if (!older || !isGreaterThan(older, beforeVersion)) {
      break;
    }
    if (await supportsStorybook(older)) {
      return older;
    }
    major = getMajor(older);
  }

  return isInstalledCompatible ? null : latest;
}

// A helping hand when upgrading to `latest`, not a complete solution: the user still has to check
// other dependencies. See https://github.com/storybookjs/storybook/issues/25731#issuecomment-1977346398
export const upgradeStorybookRelatedDependencies = {
  id: 'upgrade-storybook-related-dependencies',
  promptType: 'auto',
  defaultSelected: false,

  async check({ packageManager, storybookVersion }) {
    logger.debug('Checking for incompatible storybook packages...');
    const analyzedPackages = await getIncompatibleStorybookPackages({
      currentStorybookVersion: storybookVersion,
      packageManager,
      skipErrors: true,
    });

    const allDependencies = packageManager.getAllDependencies();

    const storybookDependencies = Object.keys(allDependencies).filter(
      (dep) => dep.includes('storybook') && !isCorePackage(dep) && !isSatelliteAddon(dep)
    );

    const incompatibleDependencies = analyzedPackages
      .filter((pkg) => pkg.hasIncompatibleDependencies)
      .map((pkg) => pkg.packageName);

    const packageNames = new Set(
      [...storybookDependencies, ...incompatibleDependencies].filter((dep) => {
        const specifier = allDependencies[dep];
        if (specifier !== undefined && !NON_REGISTRY_SPECIFIER.test(specifier)) {
          return true;
        }
        logger.debug(`Skipping ${dep}: it is not declared with a registry version (${specifier})`);
        return false;
      })
    );

    // A package from a lockstep scope whose siblings stay behind, like `@nx/storybook` next to
    // `@nx/web`, keeps its major version: a new major would fall out of step with them.
    const scopesStayingBehind = new Set(
      Object.keys(allDependencies)
        .filter((dependency) => !packageNames.has(dependency))
        .map(scopeOf)
        .filter((scope) => scope !== null && LOCKSTEP_SCOPES.has(scope))
    );
    const packageVersions = await Promise.all(
      [...packageNames].map(async (packageName) => {
        const beforeVersion = await packageManager.getInstalledVersion(packageName);
        const keepMajor = !!beforeVersion && scopesStayingBehind.has(scopeOf(packageName));
        const ceiling = VERSION_CEILINGS[packageName];
        const belowCeiling =
          !!beforeVersion && !!ceiling && !isAtOrPastVersion(beforeVersion, ceiling);
        const constraint = [keepMajor && `^${beforeVersion}`, belowCeiling && `<${ceiling}`]
          .filter(Boolean)
          .join(' ');
        return {
          packageName,
          beforeVersion,
          afterVersion:
            beforeVersion &&
            (await findVersionToUpgradeTo({
              packageManager,
              packageName,
              storybookVersion,
              beforeVersion,
              isInstalledCompatible: !incompatibleDependencies.includes(packageName),
              constraint,
            })),
        };
      })
    );
    const upgradable = packageVersions.filter(
      (pkg): pkg is PackageMetadata =>
        pkg.beforeVersion !== null &&
        pkg.afterVersion !== null &&
        isGreaterThan(pkg.afterVersion, pkg.beforeVersion)
    );

    return upgradable.length > 0 ? { upgradable } : null;
  },

  prompt() {
    return "We'll upgrade the community packages that are compatible.";
  },

  async run({ result: { upgradable }, packageManager }) {
    for (const packageJsonPath of packageManager.packageJsonPaths) {
      const packageJson = JsPackageManager.getPackageJson(packageJsonPath);
      for (const { packageName, afterVersion } of upgradable) {
        for (const field of ['dependencies', 'devDependencies', 'peerDependencies'] as const) {
          if (packageJson[field]?.[packageName]) {
            packageJson[field][packageName] = `^${afterVersion}`;
          }
        }
      }
      packageManager.writePackageJson(packageJson, dirname(packageJsonPath));
    }
  },
} satisfies Fix<{ upgradable: PackageMetadata[] }>;
