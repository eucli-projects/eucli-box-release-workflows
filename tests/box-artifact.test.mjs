import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildBoxVersionEntryTemplate,
  DEFAULT_BOX_INDEX_BRANCH,
  DEFAULT_BOX_INDEX_FILE,
  DEFAULT_BOX_INDEX_REPO,
  packAndVerifyBoxArtifact,
  runBoxArtifactRelease,
  validateSafeRelativePath,
} from '../lib/box-artifact.mjs';
import { loadReleaseCore } from '../lib/load-core.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'bin', 'box-release.mjs');

const core = await loadReleaseCore();

const fakeGitState = {
  repository: 'https://github.com/eucli-projects/eucli-box-ai-tools',
  commit: 'a'.repeat(40),
  commitTime: '2026-12-24T00:00:00.000Z',
  recorded: true,
};

function zipEntryNames(packed) {
  return packed.verified.entries.map((entry) => (typeof entry === 'string' ? entry : entry.name));
}

function createToolFixture(repo, id, { toolJson = {}, configJson = null, toolpackJson = null } = {}) {
  const toolDir = path.join(repo, 'tools', id);
  fs.mkdirSync(toolDir, { recursive: true });
  fs.writeFileSync(
    path.join(toolDir, 'tool.json'),
    JSON.stringify({
      id,
      version: '0.3.0',
      eucliBoxCompatibility: { minimumVersion: '0.1.0', maximumVersionExclusive: '0.2.0' },
      capabilities: [{ id: 'run', access: 'local', name: 'Demo Capability' }],
      ...toolJson,
    }),
  );
  fs.writeFileSync(path.join(toolDir, 'README.md'), `# ${id}\n`);
  fs.writeFileSync(
    path.join(toolDir, 'changelog.json'),
    JSON.stringify({
      schemaVersion: 1,
      entries: [{ version: toolJson.version || '0.3.0', date: '2026-12-24', changes: ['Initial release'] }],
    }),
  );
  if (configJson !== null) {
    fs.writeFileSync(path.join(toolDir, 'config.json'), JSON.stringify(configJson));
  }
  if (toolpackJson !== null) {
    fs.writeFileSync(path.join(toolDir, 'toolpack.json'), JSON.stringify(toolpackJson));
  }
  return toolDir;
}

test('loadReleaseCore fails fast when core directory does not contain lib/index.mjs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-nocore-'));
  try {
    await assert.rejects(() => loadReleaseCore(dir), /release-workflows/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('box-artifact tool packaging preserves dataVersion in release-product.json but OMITS it from index entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-tool-'));
  try {
    const repo = path.join(dir, 'repo');
    createToolFixture(repo, 'web_search', {
      toolJson: {
        dataVersion: '1',
        capabilities: [{ id: 'search', access: 'network', name: 'Web Search' }],
      },
    });

    const fakeBin = path.join(dir, 'web_search.exe');
    fs.writeFileSync(fakeBin, 'MZ-fake-go-bin');

    const packed = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'tool',
      id: 'web_search',
      releaseRepo: 'eucli-projects/eucli-box-ai-tools',
      gitState: fakeGitState,
      outDir: path.join(dir, 'out'),
      prebuiltBinPath: fakeBin,
    });

    assert.equal(packed.archiveName, 'tool-web_search_0.3.0_windows-x64.zip');
    assert.equal(packed.productRecord.dataVersion, '1');
    const names = zipEntryNames(packed);
    assert.ok(names.includes('binary/windows-amd64/web_search.exe'));
    assert.ok(names.includes('definition.json'));
    assert.ok(names.includes('release-product.json'));

    const indexEntry = buildBoxVersionEntryTemplate({
      kind: 'tool',
      manifest: packed.manifest,
      gitState: fakeGitState,
      releaseNotes: packed.releaseNotes,
    });
    // CRITICAL INVARIANT: eucli-box DecodeIndex rejects `dataVersion` on IndexVersion!
    assert.equal(Object.prototype.hasOwnProperty.call(indexEntry, 'dataVersion'), false);
    assert.equal(indexEntry.capabilities.length, 1);
    assert.equal(indexEntry.packages[0].releaseTag, '{{tag}}');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('box-artifact system plugin packaging validates manifest and builds clean plugin entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-plugin-'));
  try {
    const repo = path.join(dir, 'repo');
    const pluginDir = path.join(repo, 'system-plugins', 'weather-plugin');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, 'manifest.json'),
      JSON.stringify({
        id: 'weather-plugin',
        version: '0.2.0',
        eucliBoxCompatibility: { minimumVersion: '0.1.0', maximumVersionExclusive: '0.2.0' },
      }),
    );
    fs.writeFileSync(path.join(pluginDir, 'config.json'), '{}');
    fs.writeFileSync(path.join(pluginDir, 'README.md'), '# Weather\n');
    fs.writeFileSync(
      path.join(pluginDir, 'changelog.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ version: '0.2.0', date: '2026-12-24', changes: ['Cloud release support'] }],
      }),
    );

    const fakeBin = path.join(dir, 'weather-plugin.exe');
    fs.writeFileSync(fakeBin, 'MZ-fake-plugin');

    const packed = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'plugin',
      id: 'weather-plugin',
      releaseRepo: 'eucli-projects/eucli-box-system-plugins',
      gitState: { ...fakeGitState, repository: 'https://github.com/eucli-projects/eucli-box-system-plugins' },
      outDir: path.join(dir, 'out'),
      prebuiltBinPath: fakeBin,
    });

    assert.equal(packed.archiveName, 'plugin-weather-plugin_0.2.0_windows-x64.zip');
    assert.deepEqual(packed.productRecord.artifact, { kind: 'plugin', id: 'weather-plugin' });
    const entry = buildBoxVersionEntryTemplate({
      kind: 'plugin',
      manifest: packed.manifest,
      gitState: fakeGitState,
      releaseNotes: packed.releaseNotes,
    });
    assert.equal(entry.capabilities, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'dataVersion'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('box-artifact provider-plugin packaging validates manifest and builds clean provider-plugin entry', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-pplugin-'));
  try {
    const repo = path.join(dir, 'repo');
    const pluginDir = path.join(repo, 'provider-plugins', 'workbuddy');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(
      path.join(pluginDir, 'manifest.json'),
      JSON.stringify({
        id: 'workbuddy',
        version: '0.1.0',
        eucliBoxCompatibility: { minimumVersion: '0.1.41', maximumVersionExclusive: '0.2.0' },
      }),
    );
    fs.writeFileSync(path.join(pluginDir, 'config.json'), '{}');
    fs.writeFileSync(path.join(pluginDir, 'README.md'), '# WorkBuddy\n');
    fs.writeFileSync(
      path.join(pluginDir, 'changelog.json'),
      JSON.stringify({
        schemaVersion: 1,
        entries: [{ version: '0.1.0', date: '2026-12-24', changes: ['Initial provider plugin release'] }],
      }),
    );

    const fakeBin = path.join(dir, 'workbuddy.exe');
    fs.writeFileSync(fakeBin, 'MZ-fake-provider-plugin');

    const packed = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'provider-plugin',
      id: 'workbuddy',
      releaseRepo: 'eucli-projects/eucli-box-provider-plugins',
      gitState: { ...fakeGitState, repository: 'https://github.com/eucli-projects/eucli-box-provider-plugins' },
      outDir: path.join(dir, 'out'),
      prebuiltBinPath: fakeBin,
    });

    assert.equal(packed.archiveName, 'provider-plugin-workbuddy_0.1.0_windows-x64.zip');
    assert.deepEqual(packed.productRecord.artifact, { kind: 'provider-plugin', id: 'workbuddy' });
    const entry = buildBoxVersionEntryTemplate({
      kind: 'provider-plugin',
      manifest: packed.manifest,
      gitState: fakeGitState,
      releaseNotes: packed.releaseNotes,
    });
    assert.equal(entry.capabilities, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'dataVersion'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('config.json bundled-provider guard fails fast when missing and passes with --providers-dir and --overlay-dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-bundled-'));
  try {
    const repo = path.join(dir, 'repo');
    createToolFixture(repo, 'demo_runner', {
      configJson: {
        defaultProvider: 'runtime-a',
        providers: [
          {
            id: 'runtime-a',
            mode: 'bundled',
            enabled: true,
            executables: [{ goos: 'windows', goarch: 'amd64', path: 'providers/runtime-a/bin/runner.exe' }],
          },
          {
            id: 'runtime-b',
            mode: 'bundled',
            enabled: true,
            executables: [{ goos: 'windows', goarch: 'amd64', path: 'providers/runtime-b/tool.exe' }],
          },
          {
            id: 'disabled-runtime',
            mode: 'bundled',
            enabled: false,
            executables: [{ goos: 'windows', goarch: 'amd64', path: 'providers/disabled/missing.exe' }],
          },
        ],
      },
    });

    const fakeBin = path.join(dir, 'demo_runner.exe');
    fs.writeFileSync(fakeBin, 'MZ-fake-tool');

    // Missing bundled executables -> MUST fail fast
    assert.throws(
      () =>
        packAndVerifyBoxArtifact({
          core,
          repoDir: repo,
          kind: 'tool',
          id: 'demo_runner',
          releaseRepo: 'eucli-projects/eucli-box-ai-tools',
          gitState: fakeGitState,
          outDir: path.join(dir, 'out-fail'),
          prebuiltBinPath: fakeBin,
        }),
      /缺失/,
    );

    // Passing via --providers-dir -> MUST pass and verify entries inside ZIP
    const providersDir = path.join(dir, 'prepared-providers');
    fs.mkdirSync(path.join(providersDir, 'runtime-a', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(providersDir, 'runtime-b'), { recursive: true });
    fs.writeFileSync(path.join(providersDir, 'runtime-a', 'bin', 'runner.exe'), 'MZ-runtime-a');
    fs.writeFileSync(path.join(providersDir, 'runtime-b', 'tool.exe'), 'MZ-runtime-b');

    const packedProviders = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'tool',
      id: 'demo_runner',
      releaseRepo: 'eucli-projects/eucli-box-ai-tools',
      gitState: fakeGitState,
      outDir: path.join(dir, 'out-providers'),
      prebuiltBinPath: fakeBin,
      providersDir,
    });
    const providerEntries = zipEntryNames(packedProviders);
    assert.ok(providerEntries.includes('providers/runtime-a/bin/runner.exe'));
    assert.ok(providerEntries.includes('providers/runtime-b/tool.exe'));

    // Passing via --overlay-dir -> MUST pass and verify entries inside ZIP
    const overlayDir = path.join(dir, 'prepared-overlay');
    fs.mkdirSync(path.join(overlayDir, 'providers', 'runtime-a', 'bin'), { recursive: true });
    fs.mkdirSync(path.join(overlayDir, 'providers', 'runtime-b'), { recursive: true });
    fs.writeFileSync(path.join(overlayDir, 'providers', 'runtime-a', 'bin', 'runner.exe'), 'MZ-runtime-a');
    fs.writeFileSync(path.join(overlayDir, 'providers', 'runtime-b', 'tool.exe'), 'MZ-runtime-b');

    const packedOverlay = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'tool',
      id: 'demo_runner',
      releaseRepo: 'eucli-projects/eucli-box-ai-tools',
      gitState: fakeGitState,
      outDir: path.join(dir, 'out-overlay'),
      prebuiltBinPath: fakeBin,
      overlayDir,
    });
    const overlayEntries = zipEntryNames(packedOverlay);
    assert.ok(overlayEntries.includes('providers/runtime-a/bin/runner.exe'));
    assert.ok(overlayEntries.includes('providers/runtime-b/tool.exe'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('toolpack.json requiredInPackage guard fails fast when missing/empty and passes via --overlay-dir', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-toolpack-'));
  try {
    const repo = path.join(dir, 'repo');
    createToolFixture(repo, 'demo_tool', {
      toolpackJson: {
        schemaVersion: 1,
        assetRoots: [
          {
            target: 'helper',
            requiredFile: 'demo-helper.exe',
            requiredInPackage: true,
          },
          {
            target: 'optional-cache',
            requiredFile: 'optional.bin',
            requiredInPackage: false,
          },
        ],
      },
    });

    const fakeBin = path.join(dir, 'demo_tool.exe');
    fs.writeFileSync(fakeBin, 'MZ-demo-tool');

    // Missing required asset -> MUST fail fast
    assert.throws(
      () =>
        packAndVerifyBoxArtifact({
          core,
          repoDir: repo,
          kind: 'tool',
          id: 'demo_tool',
          releaseRepo: 'eucli-projects/eucli-box-ai-tools',
          gitState: fakeGitState,
          outDir: path.join(dir, 'out-missing'),
          prebuiltBinPath: fakeBin,
        }),
      /toolpack\.json.*helper\/demo-helper\.exe/,
    );

    // Empty file in overlay -> MUST fail fast
    const emptyOverlay = path.join(dir, 'overlay-empty');
    fs.mkdirSync(path.join(emptyOverlay, 'helper'), { recursive: true });
    fs.writeFileSync(path.join(emptyOverlay, 'helper', 'demo-helper.exe'), '');
    assert.throws(
      () =>
        packAndVerifyBoxArtifact({
          core,
          repoDir: repo,
          kind: 'tool',
          id: 'demo_tool',
          releaseRepo: 'eucli-projects/eucli-box-ai-tools',
          gitState: fakeGitState,
          outDir: path.join(dir, 'out-empty'),
          prebuiltBinPath: fakeBin,
          overlayDir: emptyOverlay,
        }),
      /toolpack\.json.*helper\/demo-helper\.exe/,
    );

    // Non-empty file provided via --overlay-dir -> MUST pass and be verified inside ZIP
    const validOverlay = path.join(dir, 'overlay-ok');
    fs.mkdirSync(path.join(validOverlay, 'helper'), { recursive: true });
    fs.writeFileSync(path.join(validOverlay, 'helper', 'demo-helper.exe'), 'MZ-demo-helper');

    const packed = packAndVerifyBoxArtifact({
      core,
      repoDir: repo,
      kind: 'tool',
      id: 'demo_tool',
      releaseRepo: 'eucli-projects/eucli-box-ai-tools',
      gitState: fakeGitState,
      outDir: path.join(dir, 'out-ok'),
      prebuiltBinPath: fakeBin,
      overlayDir: validOverlay,
    });

    const entries = zipEntryNames(packed);
    assert.ok(entries.includes('helper/demo-helper.exe'));
    assert.ok(!entries.includes('optional-cache/optional.bin'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('toolpack.json guard rejects unsafe target and requiredFile paths', () => {
  assert.throws(() => validateSafeRelativePath('../escape', 'target', core.ManifestError), /非法路径/);
  assert.throws(() => validateSafeRelativePath('/abs/path', 'target', core.ManifestError), /相对路径/);
  assert.throws(() => validateSafeRelativePath('C:\\Windows\\cmd.exe', 'target', core.ManifestError), /盘符/);
  assert.throws(() => validateSafeRelativePath('C:/evil.exe', 'requiredFile', core.ManifestError), /盘符/);
  assert.equal(validateSafeRelativePath('helper\\sub/', 'target', core.ManifestError), 'helper/sub');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-unsafe-tp-'));
  try {
    const repo = path.join(dir, 'repo');
    createToolFixture(repo, 'demo_tool', {
      toolpackJson: {
        assetRoots: [{ target: '../outside', requiredFile: 'demo-helper.exe', requiredInPackage: true }],
      },
    });
    const fakeBin = path.join(dir, 'demo_tool.exe');
    fs.writeFileSync(fakeBin, 'MZ-demo-tool');

    assert.throws(
      () =>
        packAndVerifyBoxArtifact({
          core,
          repoDir: repo,
          kind: 'tool',
          id: 'demo_tool',
          releaseRepo: 'eucli-projects/eucli-box-ai-tools',
          gitState: fakeGitState,
          outDir: path.join(dir, 'out'),
          prebuiltBinPath: fakeBin,
        }),
      (err) => err instanceof core.ManifestError,
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runBoxArtifactRelease wires aggregate-history index with scopeFields { kind } and omits dataVersion', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'box-rel-e2e-'));
  try {
    const repo = path.join(dir, 'repo');
    createToolFixture(repo, 'demo_tool', {
      toolJson: { version: '0.4.0', dataVersion: '2' },
    });
    const fakeBin = path.join(dir, 'demo_tool.exe');
    fs.writeFileSync(fakeBin, 'MZ-demo-tool');

    let requestedRepo = '';
    let requestedPath = '';
    let requestedBranch = '';
    let writtenContent = '';
    const uploadedAssets = new Map();
    const existingIndexDoc = {
      schemaVersion: 2,
      updatedAt: '2026-12-01T00:00:00.000Z',
      artifacts: [
        {
          kind: 'plugin',
          id: 'demo_tool',
          sourceRepository: 'https://github.com/eucli-projects/eucli-box-system-plugins',
          versions: [{ version: '0.9.0' }],
        },
      ],
    };

    const mockClient = {
      hasReleaseToken: () => true,
      hasIndexWriteToken: () => true,
      async getRepoFile(repoSlug, filePath, branch) {
        requestedRepo = repoSlug;
        requestedPath = filePath;
        requestedBranch = branch;
        return {
          sha: '0'.repeat(40),
          content: writtenContent || JSON.stringify(existingIndexDoc),
        };
      },
      async getReleaseByTag() {
        return null;
      },
      async createRelease(repoSlug, { tag }) {
        return {
          id: 42,
          html_url: `https://github.com/${repoSlug}/releases/tag/${tag}`,
          upload_url: 'https://uploads.github.com/test{?name,label}',
        };
      },
      async uploadReleaseAsset(_release, { fileName, filePath, sizeBytes }) {
        uploadedAssets.set(fileName, sizeBytes ?? fs.statSync(filePath).size);
        return { id: 99 };
      },
      async putRepoFile(_repo, _file, _branch, _msg, content) {
        writtenContent = content;
        return 'https://github.com/eucli-projects/eucli-box-series-release/commit/123456';
      },
      async listReleases() {
        return [];
      },
      async listTags() {
        return [];
      },
      async probeAssetUrl(downloadUrl) {
        const assetName = decodeURIComponent(new URL(downloadUrl).pathname.split('/').pop() || '');
        const contentLength = uploadedAssets.get(assetName);
        if (contentLength === undefined) {
          return {
            url: downloadUrl,
            finalUrl: downloadUrl,
            status: 404,
            ok: false,
            method: 'HEAD',
            contentLength: null,
          };
        }
        return {
          url: downloadUrl,
          finalUrl: downloadUrl,
          status: 200,
          ok: true,
          method: 'HEAD',
          contentLength,
        };
      },
    };

    // Dry-run check
    const dryResult = await runBoxArtifactRelease(
      {
        repoDir: repo,
        releaseRepo: 'eucli-projects/eucli-box-ai-tools',
        kind: 'tool',
        id: 'demo_tool',
        gitState: fakeGitState,
        prebuiltBinPath: fakeBin,
        dryRun: true,
      },
      mockClient,
      core,
    );

    assert.equal(dryResult.channel, 'box-artifact');
    assert.equal(dryResult.kind, 'tool');
    assert.equal(dryResult.dryRun, true);
    assert.equal(requestedRepo, DEFAULT_BOX_INDEX_REPO);
    assert.equal(requestedBranch, DEFAULT_BOX_INDEX_BRANCH);
    assert.equal(requestedPath, DEFAULT_BOX_INDEX_FILE);
    assert.equal(dryResult.itemMeta.kind, 'tool');
    assert.equal(dryResult.itemMeta.id, 'demo_tool');
    assert.equal(Object.prototype.hasOwnProperty.call(dryResult.entry, 'dataVersion'), false);
    assert.equal(writtenContent, '');

    // Live mock check: verifies aggregate-history document & scopeFields isolation (`tool` vs `plugin`)
    const liveResult = await runBoxArtifactRelease(
      {
        repoDir: repo,
        releaseRepo: 'eucli-projects/eucli-box-ai-tools',
        kind: 'tool',
        id: 'demo_tool',
        gitState: fakeGitState,
        prebuiltBinPath: fakeBin,
        dryRun: false,
      },
      mockClient,
      core,
    );

    assert.equal(liveResult.dryRun, false);
    if (liveResult.remoteVerification) {
      assert.equal(liveResult.remoteVerification.ok, true);
    }
    const updatedIndex = JSON.parse(writtenContent);
    assert.equal(updatedIndex.artifacts.length, 2);
    const toolArtifact = updatedIndex.artifacts.find((a) => a.kind === 'tool' && a.id === 'demo_tool');
    assert.ok(toolArtifact, 'tool artifact should be scoped separately from plugin artifact with same id');
    assert.equal(toolArtifact.versions.length, 1);
    assert.equal(toolArtifact.versions[0].version, '0.4.0');
    assert.equal(Object.prototype.hasOwnProperty.call(toolArtifact.versions[0], 'dataVersion'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI bin/box-release.mjs supports --help and rejects missing --kind/--id', () => {
  const helpRes = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /--overlay-dir/);
  assert.match(helpRes.stdout, /--core/);

  const errRes = spawnSync(process.execPath, [CLI_PATH, '--kind', 'tool'], { encoding: 'utf8' });
  assert.equal(errRes.status, 1);
  assert.match(errRes.stderr, /VALIDATION_ERROR/);
});
