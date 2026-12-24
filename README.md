# Eucli Box Release Workflows

Layer-2 isolated domain release repository (`eucli-projects/eucli-box-release-workflows`) for the **Eucli Box** ecosystem.

Supports building, verifying, and publishing all three Eucli Box artifact kinds:

| `kind` | Source Directory | Archive Name |
| --- | --- | --- |
| `tool` | `tools/<id>` | `tool-<id>_<version>_windows-x64.zip` |
| `plugin` | `system-plugins/<id>` | `plugin-<id>_<version>_windows-x64.zip` |
| `provider-plugin` | `provider-plugins/<id>` | `provider-plugin-<id>_<version>_windows-x64.zip` |

## 3-Layer Architecture / 三层拼接架构

```text
Layer 3 (Caller Artifact Repo)      -- AI tools / system plugins / provider plugins
   │  uses: eucli-projects/eucli-box-release-workflows/.github/workflows/release-box-artifact.yml@main
   ▼
Layer 2 (This Repo: Domain Engine)  -- Box manifest rules, toolpack/config guards, overlay staging
   │  dynamically loads lib/index.mjs via --core / RELEASE_CORE_DIR
   ▼
Layer 1 (eucli-projects/release-workflows) -- Pure universal GitHub Release, ZIP, SemVer & index primitives
```

- **Zero runtime dependencies**: Pure Node.js (`>= 20.0.0`, ESM).
- **Zero single-artifact hardcoding**: All extra build/bundled assets are driven by declarative contracts (`prepare_assets_script`, `--overlay-dir`, `config.json`, `toolpack.json`).
- **Central index**: Publishes `aggregate-history` snapshots (`artifacts`, `scopeFields: { kind }`, `versions`) to `eucli-projects/eucli-box-series-release` (`release-catalog/index.json`). `dataVersion` is preserved in `release-product.json` and intentionally omitted from `IndexVersion` entries.

## Cloud `workflow_call` Usage / 云端复用工作流

```yaml
jobs:
  release:
    uses: eucli-projects/eucli-box-release-workflows/.github/workflows/release-box-artifact.yml@main
    with:
      kind: tool # tool | plugin | provider-plugin
      artifact_id: demo_tool
      prepare_assets_script: .dev-tools/prepare-assets.mjs # optional
      setup_rust: false # optional: set true if prepare_assets_script builds Rust helpers
      dry_run: false
      force: false
      domain_ref: main
      core_ref: main
    secrets:
      INDEX_REPO_TOKEN: ${{ secrets.INDEX_REPO_TOKEN }}
```

## Declarative Asset Contract (`--overlay-dir` & `toolpack.json`) / 声明式资产契约

1. **Asset preparation (`prepare_assets_script` -> `--overlay-dir`)**:
   - When `prepare_assets_script` is provided, the workflow invokes:
     `node <script> --id <artifact_id> --out-dir <RUNNER_TEMP>/prepared-overlay --cache-dir <RUNNER_TEMP>/box-asset-cache`
   - Any files emitted into `--out-dir` are merged directly into the package staging root via `--overlay-dir` (symlinks are rejected).
   - `--providers-dir <dir>` is also supported for directly merging into `staging/providers`.

2. **Bundled provider guard (`tools/<id>/config.json`)**:
   - Every provider with `mode === "bundled"` and `enabled !== false` has all `windows/amd64` executable paths verified as non-empty files in staging and inside the final ZIP.

3. **Declarative asset-root guard (`tools/<id>/toolpack.json`)**:
   - When `tools/<id>/toolpack.json` exists, every entry in `assetRoots` with `"requiredInPackage": true` must define safe relative `target` and `requiredFile` paths:

   ```json
   {
     "assetRoots": [
       {
         "target": "helper",
         "requiredFile": "demo-helper.exe",
         "requiredInPackage": true
       }
     ]
   }
   ```

   - The engine fails fast if `<stagingDir>/<target>/<requiredFile>` is missing or empty, and verifies `<target>/<requiredFile>` inside the final ZIP archive.

## Local CLI Usage / 本地命令行用法

```bash
node bin/box-release.mjs \
  --core ../release-workflows \
  --repo /path/to/artifact-repo \
  --kind tool \
  --id demo_tool \
  --overlay-dir /path/to/prepared-overlay \
  --dry-run \
  --json
```

If `--core` is omitted, the loader resolves `RELEASE_CORE_DIR`, then falls back to sibling `../release-workflows`.

## Running Tests / 运行测试

```bash
RELEASE_CORE_DIR=../release-workflows npm test
```
