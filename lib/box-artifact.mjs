import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadReleaseCore } from './load-core.mjs';

export const DEFAULT_BOX_INDEX_REPO = 'eucli-projects/eucli-box-series-release';
export const DEFAULT_BOX_INDEX_BRANCH = 'main';
export const DEFAULT_BOX_INDEX_FILE = 'release-catalog/index.json';
export const BOX_PLATFORM = 'windows-x64';

const PLUGIN_STATIC_FILES = Object.freeze(['manifest.json', 'config.json', 'README.md', 'changelog.json']);

export const BOX_ARTIFACT_KINDS = Object.freeze({
  tool: Object.freeze({
    kind: 'tool',
    dirName: 'tools',
    label: 'AI 工具',
    archivePrefix: 'tool',
    manifestFile: 'tool.json',
    isPlugin: false,
  }),
  plugin: Object.freeze({
    kind: 'plugin',
    dirName: 'system-plugins',
    label: '系统插件',
    archivePrefix: 'plugin',
    manifestFile: 'manifest.json',
    isPlugin: true,
    staticFiles: PLUGIN_STATIC_FILES,
  }),
  'provider-plugin': Object.freeze({
    kind: 'provider-plugin',
    dirName: 'provider-plugins',
    label: '供应商插件',
    archivePrefix: 'provider-plugin',
    manifestFile: 'manifest.json',
    isPlugin: true,
    staticFiles: PLUGIN_STATIC_FILES,
  }),
});

function requireCore(core) {
  if (!core || typeof core.packZipDir !== 'function' || typeof core.verifyZipArchive !== 'function') {
    throw new Error('缺少有效的 Layer-1 release core 实例，请先调用 loadReleaseCore() 并传入 core。');
  }
  return core;
}

function runCmd(command, args, { cwd, env, capture = false } = {}, PackageError = Error) {
  const res = spawnSync(command, args, {
    cwd,
    env: env || process.env,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
    windowsHide: true,
  });
  if (res.error) {
    throw new PackageError(`执行 ${command} 失败：${res.error.message}`);
  }
  if (res.status !== 0) {
    const detail = capture ? [res.stdout, res.stderr].filter(Boolean).join('\n').trim() : '';
    throw new PackageError(
      `命令执行失败 (exit=${res.status})：${command} ${args.join(' ')}${detail ? `\n${detail}` : ''}`,
    );
  }
  return res.stdout || '';
}

function readJson(filePath, label, ManifestError = Error) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    throw new ManifestError(`缺少必需文件 ${label}：${filePath}`);
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new ManifestError(`解析 ${label} 失败（${filePath}）：${err.message}`);
  }
}

export function validateSafeRelativePath(rawPath, label, ManifestError = Error) {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed) {
    throw new ManifestError(`${label} 不能为空`);
  }
  if (/^[a-zA-Z]:/.test(trimmed)) {
    throw new ManifestError(`${label} 不允许包含盘符前缀：${trimmed}`);
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new ManifestError(`${label} 必须是相对路径（不允许以斜杠开头）：${trimmed}`);
  }
  const normalized = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  if (!normalized) {
    throw new ManifestError(`${label} 不能为空：${trimmed}`);
  }
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new ManifestError(`${label} 包含非法路径片段：${trimmed}`);
    }
  }
  return segments.join('/');
}

function resolveInsideStaging(stagingDir, relPath, label, ManifestError) {
  const resolvedRoot = path.resolve(stagingDir);
  const resolvedTarget = path.resolve(resolvedRoot, ...relPath.split('/'));
  const relCheck = path.relative(resolvedRoot, resolvedTarget);
  if (!relCheck || relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
    throw new ManifestError(`${label} 越界逃逸打包目录：${relPath}`);
  }
  return resolvedTarget;
}

export function formatChangelogReleaseNotes(changelogPath, version, core) {
  const ManifestError = core?.ManifestError || Error;
  const doc = readJson(changelogPath, 'changelog.json', ManifestError);
  if (!Array.isArray(doc.entries) || doc.entries.length === 0) {
    throw new ManifestError(`changelog.json 缺少有效的 entries 数组：${changelogPath}`);
  }
  const entry = doc.entries.find((item) => String(item?.version ?? '').trim() === version);
  if (!entry) {
    throw new ManifestError(`changelog.json 缺少版本 ${version} 的变更记录`);
  }
  if (!Array.isArray(entry.changes) || entry.changes.length === 0) {
    throw new ManifestError(`changelog.json 版本 ${version} 缺少 changes 列表`);
  }
  const date = String(entry.date ?? '').trim();
  const header = date ? `## ${version} - ${date}` : `## ${version}`;
  const bullets = entry.changes.map((line) => {
    const trimmed = String(line ?? '').trim();
    if (!trimmed) {
      throw new ManifestError(`changelog.json 版本 ${version} 包含空白变更条目`);
    }
    return `- ${trimmed}`;
  });
  return `${header}\n\n${bullets.join('\n')}`;
}

export function readGitSourceState(repoDir, releaseRepo, core) {
  const ValidationError = core?.ValidationError || Error;
  const PackageError = core?.PackageError || Error;
  const commit = runCmd('git', ['rev-parse', 'HEAD'], { cwd: repoDir, capture: true }, PackageError).trim();
  if (!/^[0-9a-f]{40}$/.test(commit)) {
    throw new ValidationError(`无效的 Git HEAD 提交哈希：${commit}`);
  }
  const commitTimeRaw = runCmd(
    'git',
    ['show', '-s', '--format=%cI', commit],
    { cwd: repoDir, capture: true },
    PackageError,
  ).trim();
  const porcelain = runCmd(
    'git',
    ['status', '--porcelain', '--untracked-files=normal'],
    { cwd: repoDir, capture: true },
    PackageError,
  ).trim();
  return {
    repository: `https://github.com/${releaseRepo}`,
    commit,
    commitTime: new Date(commitTimeRaw).toISOString(),
    recorded: porcelain.length === 0,
  };
}

function copyDirRecursive(src, dst, PackageError = Error) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const srcPath = path.join(src, entry.name);
    const dstPath = path.join(dst, entry.name);
    if (entry.isSymbolicLink()) {
      throw new PackageError(`发布包不允许包含符号链接：${srcPath}`);
    }
    if (entry.isDirectory()) {
      copyDirRecursive(srcPath, dstPath, PackageError);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function applyExternalDirectory(dirPath, destDir, flagName, PackageError) {
  if (!dirPath) return;
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new PackageError(`指定的 ${flagName} 不存在或不是目录：${resolved}`);
  }
  copyDirRecursive(resolved, destDir, PackageError);
}

function normalizeIndexCapabilities(rawCapabilities) {
  if (!Array.isArray(rawCapabilities)) return [];
  return rawCapabilities.map((item) => {
    const cap = {
      id: String(item?.id ?? '').trim(),
      access: String(item?.access ?? '').trim(),
      name: String(item?.name ?? '').trim(),
    };
    const description = String(item?.description ?? '').trim();
    if (description) cap.description = description;
    return cap;
  });
}

function buildToolDefinition(toolDef, version, binaryRelPath, commitTime) {
  const definition = structuredClone(toolDef);
  definition.version = version;
  definition.bodyDirectory = '.';
  delete definition.dataDirectory;
  delete definition.userConfig;
  delete definition.capabilityGrants;
  delete definition.promptDescriptionOverride;
  delete definition.compatibility;
  delete definition.status;
  delete definition.statusMessage;
  definition.binaries = [{ goos: 'windows', goarch: 'amd64', path: binaryRelPath }];
  if (!definition.createdAt) definition.createdAt = commitTime;
  definition.updatedAt = commitTime;
  return definition;
}

/**
 * Fail-fast bundled-provider guard: every enabled bundled provider executable
 * declared in `config.json` for `windows/amd64` MUST exist as a non-empty file
 * in `stagingDir` and inside the final ZIP.
 */
function verifyBundledProviders(configPath, stagingDir, id, core) {
  const { ManifestError, PackageError } = core;
  const requiredEntries = [];
  if (!fs.existsSync(configPath) || !fs.statSync(configPath).isFile()) {
    return requiredEntries;
  }

  const toolConfig = readJson(configPath, `tools/${id}/config.json`, ManifestError);
  for (const provider of Array.isArray(toolConfig?.providers) ? toolConfig.providers : []) {
    if (provider?.mode !== 'bundled' || provider?.enabled === false) continue;
    const executables = Array.isArray(provider.executables) ? provider.executables : [];
    for (const exe of executables) {
      if (exe?.goos !== 'windows' || exe?.goarch !== 'amd64') continue;
      const relPath = validateSafeRelativePath(
        exe?.path,
        `config.json 中 provider (${provider.id}) 的 executable 路径`,
        ManifestError,
      );
      const stagedAbs = resolveInsideStaging(
        stagingDir,
        relPath,
        `config.json provider (${provider.id})`,
        ManifestError,
      );
      if (!fs.existsSync(stagedAbs) || !fs.statSync(stagedAbs).isFile() || fs.statSync(stagedAbs).size === 0) {
        throw new PackageError(
          `工具 ${id} 声明了必需的内置运行环境（${provider.id}: ${relPath}），但打包目录中缺失该文件。` +
            `请先执行资产装配脚本并通过 --overlay-dir 或 --providers-dir 传入已准备好的资产目录。`,
        );
      }
      requiredEntries.push(relPath);
    }
  }
  return requiredEntries;
}

/**
 * Fail-fast declarative `toolpack.json` guard: every `assetRoots` entry with
 * `requiredInPackage === true` MUST declare safe relative `target` and `requiredFile`
 * paths, exist as a non-empty file at `<stagingDir>/<target>/<requiredFile>`,
 * and be verified inside the final ZIP.
 */
function verifyToolpackAssetRoots(toolpackPath, stagingDir, id, core) {
  const { ManifestError, PackageError } = core;
  const requiredEntries = [];
  if (!fs.existsSync(toolpackPath) || !fs.statSync(toolpackPath).isFile()) {
    return requiredEntries;
  }

  const toolpack = readJson(toolpackPath, `tools/${id}/toolpack.json`, ManifestError);
  if (toolpack.assetRoots === undefined) {
    return requiredEntries;
  }
  if (!Array.isArray(toolpack.assetRoots)) {
    throw new ManifestError(`tools/${id}/toolpack.json 中的 assetRoots 必须是数组`);
  }

  for (const [index, root] of toolpack.assetRoots.entries()) {
    if (root?.requiredInPackage !== true) continue;
    const target = validateSafeRelativePath(
      root.target,
      `toolpack.json assetRoots[${index}].target`,
      ManifestError,
    );
    const requiredFile = validateSafeRelativePath(
      root.requiredFile,
      `toolpack.json assetRoots[${index}].requiredFile`,
      ManifestError,
    );
    const relPath = `${target}/${requiredFile}`;
    const stagedAbs = resolveInsideStaging(
      stagingDir,
      relPath,
      `toolpack.json assetRoots[${index}]`,
      ManifestError,
    );
    if (!fs.existsSync(stagedAbs) || !fs.statSync(stagedAbs).isFile() || fs.statSync(stagedAbs).size === 0) {
      throw new PackageError(
        `工具 ${id} 的 toolpack.json 声明了必需资产（${relPath}），但打包目录中缺失或为空文件。` +
          `请先执行资产装配脚本并通过 --overlay-dir 传入已准备好的资产目录。`,
      );
    }
    requiredEntries.push(relPath);
  }
  return requiredEntries;
}

/**
 * Build the `eucli-box-series-release` v2 `IndexVersion` entry template.
 * CRITICAL: NEVER emits `dataVersion` on `IndexVersion` because `eucli-box`'s
 * `DecodeIndex` uses `DisallowUnknownFields()` and rejects it.
 */
export function buildBoxVersionEntryTemplate({ kind, manifest, gitState, releaseNotes }) {
  const entry = {
    version: '{{version}}',
    publishedAt: '{{generatedAt}}',
    sourceRevision: gitState.commit,
  };
  if (manifest.eucliBoxCompatibility) {
    entry.compatibility = {
      minimumVersion: String(manifest.eucliBoxCompatibility.minimumVersion).trim(),
      maximumVersionExclusive: String(manifest.eucliBoxCompatibility.maximumVersionExclusive).trim(),
    };
  }
  if (kind === 'tool') {
    entry.capabilities = normalizeIndexCapabilities(manifest.capabilities);
  }
  entry.releaseNotes = releaseNotes;
  entry.releaseUrl = '{{releaseUrl}}';
  entry.packages = [
    {
      platform: BOX_PLATFORM,
      releaseTag: '{{tag}}',
      fileName: '{{fileName}}',
      sizeBytes: '{{sizeBytes}}',
      sha256: '{{sha256}}',
      url: '{{downloadUrl}}',
    },
  ];
  return entry;
}

function stageAndPackTool({
  core,
  repoDir,
  id,
  officialSource,
  gitState,
  stagingDir,
  outDir,
  prebuiltBinPath,
  overlayDir,
  providersDir,
}) {
  const { ManifestError, PackageError, parseSemverStrict, packZipDir, verifyZipArchive } = core;
  const toolDir = path.join(repoDir, BOX_ARTIFACT_KINDS.tool.dirName, id);
  const toolJsonPath = path.join(toolDir, 'tool.json');
  const readmePath = path.join(toolDir, 'README.md');
  const changelogPath = path.join(toolDir, 'changelog.json');
  const toolDef = readJson(toolJsonPath, `tools/${id}/tool.json`, ManifestError);

  if (!fs.existsSync(readmePath) || !fs.statSync(readmePath).isFile()) {
    throw new ManifestError(`缺少 README.md：${readmePath}`);
  }
  if (toolDef.id !== id) {
    throw new ManifestError(`tool.json id (${toolDef.id}) 与目标 id (${id}) 不一致`);
  }
  const version = parseSemverStrict(String(toolDef.version ?? ''));
  if (!version) {
    throw new ManifestError(`tool.json version 必须为严格三段式 SemVer：${toolDef.version}`);
  }
  const releaseNotes = formatChangelogReleaseNotes(changelogPath, version, core);

  const binaryRelPath = `binary/windows-amd64/${id}.exe`;
  const binaryAbsPath = path.join(stagingDir, ...binaryRelPath.split('/'));
  fs.mkdirSync(path.dirname(binaryAbsPath), { recursive: true });
  if (prebuiltBinPath) {
    fs.copyFileSync(prebuiltBinPath, binaryAbsPath);
  } else {
    runCmd(
      'go',
      ['build', '-trimpath', '-o', binaryAbsPath, `./tools/${id}/cmd/${id}`],
      {
        cwd: repoDir,
        env: { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' },
      },
      PackageError,
    );
  }

  fs.copyFileSync(toolJsonPath, path.join(stagingDir, 'tool.json'));
  fs.copyFileSync(readmePath, path.join(stagingDir, 'README.md'));
  fs.copyFileSync(changelogPath, path.join(stagingDir, 'changelog.json'));

  const configPath = path.join(toolDir, 'config.json');
  if (fs.existsSync(configPath) && fs.statSync(configPath).isFile()) {
    fs.copyFileSync(configPath, path.join(stagingDir, 'config.json'));
  }

  const repoProvidersDir = path.join(toolDir, 'providers');
  if (fs.existsSync(repoProvidersDir) && fs.statSync(repoProvidersDir).isDirectory()) {
    copyDirRecursive(repoProvidersDir, path.join(stagingDir, 'providers'), PackageError);
  }

  applyExternalDirectory(providersDir, path.join(stagingDir, 'providers'), '--providers-dir', PackageError);
  applyExternalDirectory(overlayDir, stagingDir, '--overlay-dir', PackageError);

  const bundledRequiredEntries = verifyBundledProviders(configPath, stagingDir, id, core);
  const toolpackRequiredEntries = verifyToolpackAssetRoots(
    path.join(toolDir, 'toolpack.json'),
    stagingDir,
    id,
    core,
  );

  const definition = buildToolDefinition(toolDef, version, binaryRelPath, gitState.commitTime);
  fs.writeFileSync(
    path.join(stagingDir, 'definition.json'),
    `${JSON.stringify(definition, null, 2)}\n`,
    'utf8',
  );

  const productRecord = {
    schemaVersion: 1,
    artifact: { kind: 'tool', id },
    version,
    platform: BOX_PLATFORM,
    officialSource,
    ...(toolDef.eucliBoxCompatibility ? { eucliBoxCompatibility: toolDef.eucliBoxCompatibility } : {}),
    source: {
      repository: gitState.repository,
      commit: gitState.commit,
      recorded: gitState.recorded,
    },
    ...(toolDef.dataVersion ? { dataVersion: toolDef.dataVersion } : {}),
  };
  fs.writeFileSync(
    path.join(stagingDir, 'release-product.json'),
    `${JSON.stringify(productRecord, null, 2)}\n`,
    'utf8',
  );

  const archiveName = `tool-${id}_${version}_${BOX_PLATFORM}.zip`;
  const zipPath = path.join(path.resolve(outDir), archiveName);
  packZipDir(stagingDir, zipPath);

  const requiredEntries = Array.from(
    new Set([
      'tool.json',
      'definition.json',
      'README.md',
      'changelog.json',
      'release-product.json',
      binaryRelPath,
      ...bundledRequiredEntries,
      ...toolpackRequiredEntries,
    ]),
  );
  const verified = verifyZipArchive(zipPath, requiredEntries);

  return {
    kind: 'tool',
    id,
    version,
    manifest: toolDef,
    releaseNotes,
    archivePath: zipPath,
    archiveName,
    verified,
    productRecord,
  };
}

function stageAndPackPlugin({
  core,
  kindCfg,
  repoDir,
  id,
  officialSource,
  gitState,
  stagingDir,
  outDir,
  prebuiltBinPath,
  overlayDir,
  providersDir,
}) {
  const { ManifestError, PackageError, parseSemverStrict, packZipDir, verifyZipArchive } = core;
  const pluginDir = path.join(repoDir, kindCfg.dirName, id);
  const manifest = readJson(
    path.join(pluginDir, kindCfg.manifestFile),
    `${kindCfg.dirName}/${id}/${kindCfg.manifestFile}`,
    ManifestError,
  );
  if (manifest.id !== id) {
    throw new ManifestError(`manifest.json id (${manifest.id}) 与目标 id (${id}) 不一致`);
  }
  const version = parseSemverStrict(String(manifest.version ?? ''));
  if (!version) {
    throw new ManifestError(`manifest.json version 必须为严格三段式 SemVer：${manifest.version}`);
  }
  const compat = manifest.eucliBoxCompatibility;
  if (!compat || !String(compat.minimumVersion || '').trim() || !String(compat.maximumVersionExclusive || '').trim()) {
    throw new ManifestError('manifest.json 缺少有效的 eucliBoxCompatibility');
  }
  const releaseNotes = formatChangelogReleaseNotes(path.join(pluginDir, 'changelog.json'), version, core);

  const exeName = `${id}.exe`;
  const binPath = path.join(stagingDir, 'binary', exeName);
  fs.mkdirSync(path.dirname(binPath), { recursive: true });
  if (prebuiltBinPath) {
    fs.copyFileSync(prebuiltBinPath, binPath);
  } else {
    runCmd(
      'go',
      ['build', '-trimpath', '-o', binPath, `./${kindCfg.dirName}/${id}/cmd/${id}`],
      {
        cwd: repoDir,
        env: { ...process.env, CGO_ENABLED: '0', GOOS: 'windows', GOARCH: 'amd64' },
      },
      PackageError,
    );
  }

  for (const fileName of kindCfg.staticFiles) {
    const src = path.join(pluginDir, fileName);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new ManifestError(`${kindCfg.label}缺少必需文件：${src}`);
    }
    fs.copyFileSync(src, path.join(stagingDir, fileName));
  }

  applyExternalDirectory(providersDir, path.join(stagingDir, 'providers'), '--providers-dir', PackageError);
  applyExternalDirectory(overlayDir, stagingDir, '--overlay-dir', PackageError);

  const productRecord = {
    schemaVersion: 1,
    artifact: { kind: kindCfg.kind, id },
    version,
    platform: BOX_PLATFORM,
    officialSource,
    eucliBoxCompatibility: {
      minimumVersion: String(compat.minimumVersion).trim(),
      maximumVersionExclusive: String(compat.maximumVersionExclusive).trim(),
    },
    source: {
      repository: gitState.repository,
      commit: gitState.commit,
      recorded: gitState.recorded,
    },
  };
  fs.writeFileSync(
    path.join(stagingDir, 'release-product.json'),
    `${JSON.stringify(productRecord, null, 2)}\n`,
    'utf8',
  );

  const archiveName = `${kindCfg.archivePrefix}-${id}_${version}_${BOX_PLATFORM}.zip`;
  const zipPath = path.join(path.resolve(outDir), archiveName);
  packZipDir(stagingDir, zipPath);

  const requiredEntries = [...kindCfg.staticFiles, 'release-product.json', `binary/${exeName}`];
  const verified = verifyZipArchive(zipPath, requiredEntries);

  return {
    kind: kindCfg.kind,
    id,
    version,
    manifest,
    releaseNotes,
    archivePath: zipPath,
    archiveName,
    verified,
    productRecord,
  };
}

/**
 * Build, stage, pack, and verify one Eucli Box artifact (`tool` | `plugin` | `provider-plugin`).
 */
export function packAndVerifyBoxArtifact({
  core,
  repoDir,
  kind,
  id,
  releaseRepo,
  indexRepo = DEFAULT_BOX_INDEX_REPO,
  gitState,
  outDir,
  prebuiltBinPath = '',
  overlayDir = '',
  providersDir = '',
}) {
  const resolvedCore = requireCore(core);
  const { ValidationError, isSafeId } = resolvedCore;

  const kindCfg = Object.prototype.hasOwnProperty.call(BOX_ARTIFACT_KINDS, kind)
    ? BOX_ARTIFACT_KINDS[kind]
    : null;
  if (!kindCfg) {
    throw new ValidationError(`kind 必须是 tool、plugin 或 provider-plugin，实际为：${kind}`);
  }
  if (!isSafeId(id) || id.startsWith('_')) {
    throw new ValidationError(`制品 id 不合法：${id}`);
  }

  const officialSource = `https://github.com/${indexRepo}`;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `box-rel-${kind}-${id}-`));
  const stagingDir = path.join(tmpDir, 'staging');
  fs.mkdirSync(stagingDir, { recursive: true });

  try {
    if (!kindCfg.isPlugin) {
      return stageAndPackTool({
        core: resolvedCore,
        repoDir,
        id,
        officialSource,
        gitState,
        stagingDir,
        outDir,
        prebuiltBinPath,
        overlayDir,
        providersDir,
      });
    }
    return stageAndPackPlugin({
      core: resolvedCore,
      kindCfg,
      repoDir,
      id,
      officialSource,
      gitState,
      stagingDir,
      outDir,
      prebuiltBinPath,
      overlayDir,
      providersDir,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export async function runBoxArtifactRelease(options, apiClient, core) {
  const resolvedCore = core || (await loadReleaseCore(options.coreDir));
  const { ValidationError, GitHubApiClient, publishRelease, resolveGitOriginRepo } = resolvedCore;

  const client = apiClient || new GitHubApiClient();
  const repoDir = path.resolve(options.repoDir || '.');
  const releaseRepo = options.releaseRepo || resolveGitOriginRepo(repoDir);
  const indexRepo = options.indexRepo || DEFAULT_BOX_INDEX_REPO;
  const gitState = options.gitState || readGitSourceState(repoDir, releaseRepo, resolvedCore);

  if (!options.dryRun && !gitState.recorded) {
    throw new ValidationError('正式发布要求 Git 工作区干净（无未提交更改）');
  }

  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), `box-rel-out-${options.id}-`));
  try {
    const packed = packAndVerifyBoxArtifact({
      core: resolvedCore,
      repoDir,
      kind: options.kind,
      id: options.id,
      releaseRepo,
      indexRepo,
      gitState,
      outDir,
      prebuiltBinPath: options.prebuiltBinPath || '',
      overlayDir: options.overlayDir || '',
      providersDir: options.providersDir || '',
    });

    const entryTemplate = buildBoxVersionEntryTemplate({
      kind: packed.kind,
      manifest: packed.manifest,
      gitState,
      releaseNotes: packed.releaseNotes,
    });

    const publishResult = await publishRelease(client, {
      releaseRepo,
      id: packed.id,
      version: packed.version,
      tagTemplate: '{id}/v{version}',
      name: `${packed.id} v${packed.version}`,
      body: packed.releaseNotes,
      assets: [packed.archivePath],
      entryTemplate,
      itemMetaTemplate: {
        kind: packed.kind,
        id: '{{id}}',
        sourceRepository: '{{releaseRepoUrl}}',
      },
      dryRun: Boolean(options.dryRun),
      force: Boolean(options.force),
      index: options.noIndex
        ? { mode: 'none' }
        : {
            mode: 'aggregate-history',
            repo: indexRepo,
            branch: options.indexBranch || DEFAULT_BOX_INDEX_BRANCH,
            file: options.indexFile || DEFAULT_BOX_INDEX_FILE,
            arrayField: 'artifacts',
            scopeFields: { kind: packed.kind },
            idField: 'id',
            versionsField: 'versions',
            versionField: 'version',
            timestampField: 'updatedAt',
            requireExistingIndex: true,
          },
    });

    return {
      channel: 'box-artifact',
      kind: packed.kind,
      entryCount: packed.verified.entries.length,
      ...publishResult,
    };
  } finally {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
}
