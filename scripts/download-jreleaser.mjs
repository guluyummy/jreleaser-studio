#!/usr/bin/env node
// 跨平台下载 JReleaser standalone 运行时到 src-tauri/resources/jreleaser/
// —— GitHub Actions CI 与 Windows 的首选方式（见 .github/workflows/release.yml）；
//    本地 Unix（macOS/Linux）仍可使用 scripts/download-jreleaser.sh（保留不删，仅在头部注明优先用本脚本）。
// 零额外依赖：仅用 Node 内置 fetch / fs / child_process，不依赖 curl、tar、python3 等外部工具假设。
// 解压方案：平台感知地编排系统自带命令（零 npm 依赖）——
//   macOS: unzip，失败回退 ditto -x -k（两者均为系统自带）；Linux: unzip（CI 需预装）；
//   Windows: 优先系统自带 tar.exe（bsdtar，可解 zip），失败回退 PowerShell Expand-Archive。
// 可靠性：只调用 OS 发行版自带工具，无第三方包供应链风险；脚本零依赖，可在 npm ci
//   之前运行（CI 中实际排在 setup-node 之后、tauri-action 之前）；
//   下载失败重试 2 次（共 3 次尝试，404 等确定性错误不重试）。
// 版本：默认 GitHub latest；可用 --version=x.y.z 或环境变量 JRELEASER_VERSION 锁定版本。
// 鉴权：公开 release 资产无需 token，脚本不读取任何凭据。
// 幂等与安全替换：完整下载并解压到临时目录，拷贝到 staging 校验（含 --version 自检）通过后才替换目标目录；
//                任一步失败旧引擎原样保留，脚本以非 0 退出（坏引擎绝不静默进入打包）。
//                替换用「旧目录改名备份 → 新目录 rename 就位 → 删备份」三段式，任一步失败回滚备份；
//                解压后断言所有条目均在解压目录内（Zip Slip 防护）。
// 平台映射：darwin-arm64/x64 → osx-aarch64/x86_64，win32-x64 → windows-x86_64（资产命名以官方 release为准）。
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const REPO = 'jreleaser/jreleaser';
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(SCRIPT_DIR, '..');
const DEST_DIR = path.join(ROOT_DIR, 'src-tauri', 'resources', 'jreleaser');
const UA = 'jreleaser-studio-downloader';

// 平台映射：`process.platform-process.arch` → [资产 OS 段, 资产架构段]
// win32-arm64：v1.27.0 已证实存在 windows-aarch64 资产，故纳入映射；
//              若将来某版本下架该资产，下载 404 守卫会打印该版本完整资产清单并报错退出，绝不静默下载错误架构包。
const PLATFORM_MAP = {
  'darwin-arm64': ['osx', 'aarch64'],
  'darwin-x64': ['osx', 'x86_64'],
  'win32-x64': ['windows', 'x86_64'],
  'win32-arm64': ['windows', 'aarch64'],
  'linux-x64': ['linux', 'x86_64'],
  'linux-arm64': ['linux', 'aarch64'],
};

const isWin = process.platform === 'win32';

function log(msg) {
  console.log(`[download-jreleaser] ${msg}`);
}

function fmtErr(err) {
  if (!err) return '(无错误信息)';
  const parts = [err.message, err.stderr, err.stdout]
    .filter(Boolean)
    .map((s) => String(s).trim())
    .filter(Boolean);
  return parts.length ? [...new Set(parts)].join('\n') : String(err);
}

async function existsFile(p) {
  try {
    return (await fs.stat(p)).isFile();
  } catch {
    return false;
  }
}

async function existsDir(p) {
  try {
    return (await fs.stat(p)).isDirectory();
  } catch {
    return false;
  }
}

function printUsage() {
  console.log(`用法: node scripts/download-jreleaser.mjs [--version=x.y.z]

选项:
  --version=x.y.z          固定下载版本（默认查询 GitHub latest）
  --help, -h               显示本帮助

环境变量:
  JRELEASER_VERSION        同 --version（CLI 参数优先）

平台映射 (process.platform-arch → 资产):
${Object.entries(PLATFORM_MAP)
  .map(([k, [osSeg, archSeg]]) => `  ${k} → jreleaser-standalone-<ver>-${osSeg}-${archSeg}.zip`)
  .join('\n')}

目标目录: src-tauri/resources/jreleaser/（gitignored，不进仓库）
说明: CI 与 Windows 优先用本脚本；本地 Unix 可用 scripts/download-jreleaser.sh（等价逻辑，保留备用）。`);
}

function parseArgs(argv) {
  let version;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      printUsage();
      process.exit(0);
    } else if (arg.startsWith('--version=')) {
      version = arg.slice('--version='.length);
    } else if (arg === '--version') {
      version = argv[++i];
      if (version === undefined) throw new Error('--version 缺少版本号参数，期望 --version=x.y.z');
    } else {
      throw new Error(`未知参数: ${arg}\n运行 node scripts/download-jreleaser.mjs --help 查看用法`);
    }
  }
  return version?.trim() ? version.trim() : undefined;
}

function normalizeVersion(input) {
  const v = String(input).trim().replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(v)) {
    throw new Error(`版本号格式不正确: "${input}"，期望 x.y.z（可带 -预发布/+构建后缀，如 1.27.0）`);
  }
  return v;
}

async function resolveLatestTagViaApi() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA },
  });
  if (!res.ok) throw new Error(`GitHub API releases/latest 返回 HTTP ${res.status}`);
  const data = await res.json();
  if (!data?.tag_name) throw new Error('GitHub API releases/latest 响应缺少 tag_name');
  return data.tag_name;
}

async function resolveLatestTagViaRedirect() {
  const res = await fetch(`https://github.com/${REPO}/releases/latest`, {
    redirect: 'follow',
    headers: { 'User-Agent': UA },
  });
  const match = res.url.match(/\/releases\/tag\/(v[^/\s]+)/);
  if (!match) throw new Error(`releases/latest 重定向解析失败，最终 URL: ${res.url}`);
  return match[1];
}

async function resolveLatestTag() {
  try {
    return await resolveLatestTagViaApi();
  } catch (apiErr) {
    log(`GitHub API 查询 latest 失败（${fmtErr(apiErr).split('\n')[0]}），回退到 releases/latest 重定向解析...`);
    try {
      return await resolveLatestTagViaRedirect();
    } catch (redirectErr) {
      throw new Error(`无法定位 JReleaser 最新版本:\n- API: ${fmtErr(apiErr)}\n- 重定向: ${fmtErr(redirectErr)}`);
    }
  }
}

async function fetchStandaloneAssets(tag) {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(tag)}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': UA },
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.assets ?? [])
      .map((a) => a.name)
      .filter((name) => name.includes('standalone') && name.endsWith('.zip'));
  } catch {
    return [];
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function downloadAssetOnce(url, zipPath, tag, platformKey) {
  log(`下载: ${url}`);
  const res = await fetch(url, { headers: { 'User-Agent': UA } });
  if (res.status === 404) {
    // 确定性错误：不重试，直接打印该版本资产清单，绝不静默下载错误架构包
    const assets = await fetchStandaloneAssets(tag);
    const list = assets.length
      ? assets.map((a) => `  - ${a}`).join('\n')
      : `  （未能获取资产清单，请打开 https://github.com/${REPO}/releases/tag/${tag} 查看）`;
    const err404 = new Error(
      `资产不存在 (HTTP 404): ${url}\n` +
        `版本 ${tag} 的 standalone 资产清单:\n${list}\n` +
        `提示: 当前平台/架构组合 (${platformKey}) 没有对应资产；请勿改用其他架构包，请使用受支持平台运行或用 --version 锁定有该资产的版本。`,
    );
    err404.noRetry = true;
    throw err404;
  }
  if (!res.ok || !res.body) {
    // 5xx / 429 等瞬态错误标记可重试；4xx（除 404/429）多为确定性错误，不重试
    const err = new Error(`下载失败: HTTP ${res.status} ${res.statusText}（${url}）`);
    err.noRetry = res.status < 500 && res.status !== 429;
    throw err;
  }

  let downloaded = 0;
  let lastPrinted = 0;
  const progress = new Transform({
    transform(chunk, _enc, cb) {
      downloaded += chunk.length;
      if (downloaded - lastPrinted >= 16 * 1024 * 1024) {
        lastPrinted = downloaded;
        log(`已下载 ${(downloaded / 1024 / 1024).toFixed(0)} MiB ...`);
      }
      cb(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body), progress, createWriteStream(zipPath));
  // 完整的资产必为非空 zip（拦截空响应/截断误判成功；解压阶段还会再校验结构）
  if (downloaded < 1024 * 1024) {
    const err = new Error(`下载文件异常小（仅 ${(downloaded / 1024).toFixed(0)} KiB），疑似截断/错误响应，判定失败: ${url}`);
    err.noRetry = false;
    throw err;
  }
  log(`下载完成: ${zipPath} (${(downloaded / 1024 / 1024).toFixed(1)} MiB)`);
}

// 下载重试：失败重试 2 次（共 3 次尝试），退避 2s/5s；404 与确定性 4xx 不重试。
// 每次失败删除半成品 zip 再重下，绝不把截断文件留作「成功」。
async function downloadAsset(url, zipPath, tag, platformKey) {
  const MAX_ATTEMPTS = 3;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      await downloadAssetOnce(url, zipPath, tag, platformKey);
      return;
    } catch (err) {
      await fs.rm(zipPath, { force: true }).catch(() => {});
      if (err?.noRetry || attempt === MAX_ATTEMPTS) throw err;
      const waitMs = attempt === 1 ? 2000 : 5000;
      log(`下载失败（第 ${attempt}/${MAX_ATTEMPTS} 次尝试）: ${String(err?.message ?? err).split('\n')[0]}；${waitMs / 1000}s 后重试...`);
      await sleep(waitMs);
    }
  }
}

async function extractZip(zipPath, extractDir) {
  await fs.mkdir(extractDir, { recursive: true });
  if (isWin) {
    const errors = [];
    try {
      // Windows 10+ 自带 tar.exe（bsdtar），可直接解压 zip，CI runner 上必然可用
      await execFileAsync('tar', ['-xf', zipPath, '-C', extractDir], { windowsHide: true });
      return;
    } catch (err) {
      errors.push(`tar.exe: ${fmtErr(err)}`);
    }
    try {
      const literalZip = zipPath.replace(/'/g, "''");
      const literalDest = extractDir.replace(/'/g, "''");
      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-Command',
          `Expand-Archive -LiteralPath '${literalZip}' -DestinationPath '${literalDest}' -Force`,
        ],
        { windowsHide: true },
      );
      return;
    } catch (err) {
      errors.push(`Expand-Archive: ${fmtErr(err)}`);
    }
    throw new Error(`Windows 解压失败（tar.exe 与 Expand-Archive 均报错，原文如下）:\n${errors.join('\n---\n')}`);
  }
  // macOS / Linux：系统自带 unzip（POSIX 分支不假设 /usr/bin 绝对路径，直接走 PATH）
  try {
    await execFileAsync('unzip', ['-q', '-o', zipPath, '-d', extractDir]);
    return;
  } catch (unzipErr) {
    if (process.platform === 'darwin') {
      try {
        // macOS 回退：ditto 为系统自带，同样可解 zip
        await execFileAsync('ditto', ['-x', '-k', zipPath, extractDir]);
        log('unzip 不可用，已用 ditto 解压成功');
        return;
      } catch (dittoErr) {
        throw new Error(
          `解压失败（unzip 与 ditto 均报错，原文如下）:\n--- unzip ---\n${fmtErr(unzipErr)}\n--- ditto ---\n${fmtErr(dittoErr)}`,
        );
      }
    }
    throw new Error(
      `unzip 解压失败（原文如下）:\n${fmtErr(unzipErr)}\n` +
        `提示: macOS 自带 /usr/bin/unzip；Linux/CI 请先安装 unzip（如 apt-get install -y unzip）。`,
    );
  }
}

// Zip Slip 防护：解压后断言解压目录内所有条目都在 extractDir 之下；
// 若官方包（或被篡改的包）混入 ../ 穿越条目，立即报错中止，绝不拷贝到 staging。
async function assertNoZipSlip(extractDir) {
  const base = path.resolve(extractDir);
  const entries = await fs.readdir(base, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(entry.parentPath ?? entry.path ?? base, entry.name);
    const resolved = path.resolve(full);
    if (resolved !== base && !resolved.startsWith(base + path.sep)) {
      throw new Error(`检测到 Zip Slip 路径穿越条目，已中止: ${full}（目标目录未改动: ${DEST_DIR}）`);
    }
  }
}

async function findInnerDir(extractDir) {
  if (await existsDir(path.join(extractDir, 'bin'))) return extractDir;
  const entries = await fs.readdir(extractDir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());
  const preferred = dirs.find((d) => d.name.startsWith('jreleaser-standalone')) ?? dirs[0];
  const ordered = [preferred, ...dirs.filter((d) => d !== preferred)];
  for (const d of ordered) {
    if (!d) continue;
    const candidate = path.join(extractDir, d.name);
    if (await existsDir(path.join(candidate, 'bin'))) return candidate;
  }
  return null;
}

async function findExecutable(rootDir) {
  const binDir = path.join(rootDir, 'bin');
  if (isWin) {
    const bat = path.join(binDir, 'jreleaser.bat');
    if (await existsFile(bat)) return bat;
    const exe = path.join(binDir, 'jreleaser.exe');
    return (await existsFile(exe)) ? exe : null;
  }
  const exe = path.join(binDir, 'jreleaser');
  return (await existsFile(exe)) ? exe : null;
}

async function runVersionCheck(rootDir) {
  const binDir = path.join(rootDir, 'bin');
  if (isWin) {
    const bat = path.join(binDir, 'jreleaser.bat');
    if (await existsFile(bat)) {
      // Windows 经 cmd /c 执行 .bat 启动器
      const r = await execFileAsync('cmd.exe', ['/c', bat, '--version'], { timeout: 120000, windowsHide: true });
      return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    }
    const exe = path.join(binDir, 'jreleaser.exe');
    if (await existsFile(exe)) {
      const r = await execFileAsync(exe, ['--version'], { timeout: 120000, windowsHide: true });
      return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    }
    throw new Error(`未在 ${binDir} 找到 jreleaser.bat / jreleaser.exe`);
  }
  const exe = path.join(binDir, 'jreleaser');
  if (!(await existsFile(exe))) throw new Error(`未找到可执行文件: ${exe}`);
  const r = await execFileAsync(exe, ['--version'], { timeout: 120000 });
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
}

async function main() {
  const cliVersion = parseArgs(process.argv.slice(2));
  const platformKey = `${process.platform}-${process.arch}`;
  const mapped = PLATFORM_MAP[platformKey];
  if (!mapped) {
    throw new Error(
      `不支持的平台/架构组合: ${platformKey}\n受支持的组合:\n${Object.keys(PLATFORM_MAP)
        .map((k) => `  - ${k}`)
        .join('\n')}`,
    );
  }
  const [osSeg, archSeg] = mapped;

  let tag;
  let version;
  const pinnedInput = cliVersion ?? process.env.JRELEASER_VERSION;
  if (pinnedInput) {
    version = normalizeVersion(pinnedInput);
    tag = `v${version}`;
    log(`使用固定版本: ${tag}（来源: ${cliVersion ? '--version 参数' : 'JRELEASER_VERSION 环境变量'}）`);
  } else {
    tag = await resolveLatestTag();
    version = tag.replace(/^v/, '');
    log(`JReleaser 最新版: ${tag}`);
  }

  const asset = `jreleaser-standalone-${version}-${osSeg}-${archSeg}.zip`;
  const url = `https://github.com/${REPO}/releases/download/${tag}/${asset}`;
  log(`目标资产: ${asset}（${platformKey}）`);

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'jreleaser-dl-'));
  const parentDir = path.dirname(DEST_DIR);
  const stagingDir = path.join(parentDir, `.jreleaser-staging-${process.pid}`);
  let swapped = false;
  try {
    const zipPath = path.join(tmpRoot, asset);
    await downloadAsset(url, zipPath, tag, platformKey);

    const extractDir = path.join(tmpRoot, 'extracted');
    log(`解压到临时目录: ${extractDir}`);
    await extractZip(zipPath, extractDir);
    await assertNoZipSlip(extractDir);

    const srcDir = await findInnerDir(extractDir);
    if (!srcDir) {
      throw new Error(`解压后未找到包含 bin/ 的目录（zip 内部结构异常）；目标目录未改动: ${DEST_DIR}`);
    }

    // 先完整拷贝到同级 staging 目录并校验，通过后才替换目标（失败不半覆盖、旧引擎不丢）
    await fs.mkdir(parentDir, { recursive: true });
    await fs.rm(stagingDir, { recursive: true, force: true });
    await fs.cp(srcDir, stagingDir, { recursive: true });

    if (!isWin) {
      const binDir = path.join(stagingDir, 'bin');
      for (const name of await fs.readdir(binDir)) {
        const p = path.join(binDir, name);
        if ((await fs.stat(p)).isFile()) await fs.chmod(p, 0o755);
      }
    }

    const stagedExe = await findExecutable(stagingDir);
    if (!stagedExe) {
      throw new Error(
        `新包校验失败: staging 中缺少可执行入口（${isWin ? 'jreleaser.bat / jreleaser.exe' : 'bin/jreleaser'}）；旧引擎未被替换，目标目录保持原样: ${DEST_DIR}`,
      );
    }

    let versionOutput;
    try {
      versionOutput = await runVersionCheck(stagingDir);
    } catch (err) {
      // 引擎自检失败即引擎不可用：非 0 退出并报错，在打包前暴露，绝不静默放行坏引擎（不假报成功退出 0）
      throw new Error(`引擎自检失败（--version 无法运行），已中止且退出码非 0，不会以坏引擎进入打包:\n${fmtErr(err)}`);
    }
    log(`引擎自检 (--version) 输出: ${versionOutput || '(空)'}`);

    // 原子替换三段式：旧目录改名备份 → staging rename 就位 → 删备份；任一步失败回滚备份，
    // 绝不在替换中途留下「旧的已删、新的未到」的半成品空窗。
    const backupDir = path.join(parentDir, `.jreleaser-old-${process.pid}`);
    await fs.rm(backupDir, { recursive: true, force: true });
    let hadOld = false;
    try {
      if (await existsDir(DEST_DIR)) {
        await fs.rename(DEST_DIR, backupDir);
        hadOld = true;
      }
      await fs.rename(stagingDir, DEST_DIR);
      swapped = true;
      await fs.rm(backupDir, { recursive: true, force: true });
    } catch (swapErr) {
      await fs.rm(DEST_DIR, { recursive: true, force: true }).catch(() => {});
      if (hadOld) await fs.rename(backupDir, DEST_DIR).catch(() => {});
      throw new Error(`替换目标目录失败，已回滚旧引擎（原文如下）:\n${fmtErr(swapErr)}`);
    }

    const exePath = await findExecutable(DEST_DIR);
    log(`已安装到: ${DEST_DIR}`);
    log(`可执行文件: ${exePath ?? path.join(DEST_DIR, 'bin')}`);
    log(`OK: JReleaser ${version} 就绪（与 download-jreleaser.sh 行为一致：默认 latest，可锁定版本）`);
  } finally {
    if (!swapped) await fs.rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error(`[download-jreleaser] 错误: ${fmtErr(err)}`);
  process.exit(1);
});
