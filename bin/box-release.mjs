#!/usr/bin/env node
/**
 * CLI entrypoint for `@eucli-projects/eucli-box-release-workflows`.
 * Works identically inside GitHub Actions reusable workflows and optional local runs.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { runBoxArtifactRelease } from '../lib/box-artifact.mjs';
import { loadReleaseCore } from '../lib/load-core.mjs';

function printUsage() {
  console.log(`Usage:
  node bin/box-release.mjs --kind <tool|plugin|provider-plugin> --id <artifact-id> [options]

Options:
  --core <dir>           Path to Layer-1 release-workflows repo (or set RELEASE_CORE_DIR)
  --repo <dir>           Source repository directory (default: .)
  --release-repo <slug>  Override GitHub release repository (owner/repo)
  --kind <kind>          Artifact kind: tool, plugin, or provider-plugin (required)
  --id <artifact-id>     Artifact identifier (required)
  --overlay-dir <dir>    Optional overlay directory merged into staging root
  --providers-dir <dir>  Optional bundled providers directory copied into staging/providers
  --index-repo <slug>    Override pure index repository (default: eucli-projects/eucli-box-series-release)
  --index-branch <name>  Override index branch (default: main)
  --index-file <path>    Override index file path (default: release-catalog/index.json)
  --no-index             Skip index preflight and update
  --dry-run              Build, verify, and preview index without mutating GitHub
  --force                Overwrite existing release assets & same-version index snapshot
  --json                 Print machine-readable JSON result
  -h, --help             Show this help message`);
}

function cliError(message) {
  const err = new Error(message);
  err.code = 'VALIDATION_ERROR';
  return err;
}

function takeValue(argv, index, flag) {
  const val = argv[index];
  if (val === undefined || val.startsWith('--')) {
    throw cliError(`参数 ${flag} 缺少值`);
  }
  return val;
}

export function parseArgs(argv) {
  const opts = {
    coreDir: '',
    repoDir: '.',
    releaseRepo: '',
    kind: '',
    id: '',
    overlayDir: '',
    providersDir: '',
    indexRepo: '',
    indexBranch: '',
    indexFile: '',
    noIndex: false,
    dryRun: false,
    force: false,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--core':
        opts.coreDir = takeValue(argv, ++i, '--core');
        break;
      case '--repo':
        opts.repoDir = takeValue(argv, ++i, '--repo');
        break;
      case '--release-repo':
        opts.releaseRepo = takeValue(argv, ++i, '--release-repo');
        break;
      case '--kind':
        opts.kind = takeValue(argv, ++i, '--kind');
        break;
      case '--id':
        opts.id = takeValue(argv, ++i, '--id');
        break;
      case '--overlay-dir':
        opts.overlayDir = takeValue(argv, ++i, '--overlay-dir');
        break;
      case '--providers-dir':
        opts.providersDir = takeValue(argv, ++i, '--providers-dir');
        break;
      case '--index-repo':
        opts.indexRepo = takeValue(argv, ++i, '--index-repo');
        break;
      case '--index-branch':
        opts.indexBranch = takeValue(argv, ++i, '--index-branch');
        break;
      case '--index-file':
        opts.indexFile = takeValue(argv, ++i, '--index-file');
        break;
      case '--no-index':
        opts.noIndex = true;
        break;
      case '--dry-run':
        opts.dryRun = true;
        break;
      case '--force':
        opts.force = true;
        break;
      case '--json':
        opts.json = true;
        break;
      default:
        throw cliError(`未知参数：${arg}`);
    }
  }
  return opts;
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0) {
    printUsage();
    return;
  }

  const opts = parseArgs(argv);
  if (opts.help) {
    printUsage();
    return;
  }

  if (!opts.kind || !opts.id) {
    throw cliError('必须提供 --kind (tool|plugin|provider-plugin) 与 --id <artifact-id>');
  }

  const core = await loadReleaseCore(opts.coreDir);
  const apiClient = new core.GitHubApiClient();
  const result = await runBoxArtifactRelease(opts, apiClient, core);

  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    const mode = result.dryRun ? 'DRY-RUN' : 'LIVE';
    console.log(
      `[${mode}] ${result.channel} (${result.kind}) ${result.id} v${result.version} (${result.tag}) -> ${result.releaseRepo}` +
        (result.indexRepo ? ` | index: ${result.indexRepo}/${result.indexPath} (${result.versionPolicy?.status})` : ''),
    );
  }
}

const isMain = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  main().catch((err) => {
    const code = err?.code ? `[${err.code}] ` : '';
    console.error(`ERROR: ${code}${err?.message || String(err)}`);
    process.exit(1);
  });
}
