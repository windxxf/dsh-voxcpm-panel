/**
 * Host half of the VoxCPM Voice Studio bundle.
 *
 * Backend: llama.cpp-omni (GGUF) — no PyTorch, no Python required.
 *   Build: https://github.com/tc-mb/llama.cpp-omni  (target: voxcpm2-cli)
 *   Models : HF DennisHuang648/VoxCPM2-GGUF (BaseLM Q8_0 + Acoustic F16)
 *
 * Registers POST `/api/voxcpm` via the Host `connection.fetch.register` service.
 * The browser sidebar panel posts to this route; inference runs LOCALLY via
 * `subprocess.spawn`. The setup wizard (detect / installStart / installStatus)
 * uses the same subprocess service to clone+build the CLI and download GGUFs.
 *
 * NOTE: On Intel Mac (no usable Metal), `--cpu --n-gpu-layers 0` is REQUIRED:
 * the CLI's `--cpu` alone does NOT disable Metal for the llama.cpp BaseLM
 * (its n_gpu_layers defaults to -1), which crashes at ggml_metal_get_tensor_async.
 */

import { readFile, writeFile, mkdir, unlink, stat, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { homedir, platform } from 'node:os';

export const inject = ['commands', 'subprocess'];

const ROUTE = '/api/voxcpm';
const CONFIG_PATH = join(homedir(), '.voxcpm', 'config.json');
const INSTALL_STATE_PATH = join(homedir(), '.voxcpm', 'install-state.json');
const GENERATE_STATE_PATH = join(homedir(), '.voxcpm', 'generate-state.json');

const DEFAULTS = {
  cliPath: join(homedir(), 'llama.cpp-omni', 'build', 'bin', 'voxcpm2-cli'),
  modelDir: join(homedir(), '.voxcpm', 'models'),
  baseLmFile: 'VoxCPM2-BaseLM-Q8_0.gguf',
  acousticFile: 'VoxCPM2-Acoustic-F16.gguf',
  device: 'cpu',    // cpu | metal — CPU is stable on Intel Mac
  timesteps: '10',  // CFM inference timesteps (4–30)
  cfgValue: '2.0',  // CFG scale (1.0–3.0)
};

// Known exact byte sizes of the two GGUF files — used for integrity + progress.
const MODEL_SIZES = { baseLm: 1727309920, acoustic: 1825096352 };
// Model paths on Hugging Face. Several hosts are tried in order so the installer
// still works where huggingface.co is unreachable (e.g. mainland China);
// hf-mirror.com is a public mirror serving byte-identical files. The mirror is
// listed FIRST: on networks where huggingface.co is blocked, trying it first
// stalls every install for ~20s (curl exit 28) before the fallback ever runs.
const MODEL_PATHS = {
  baseLm: '/DennisHuang648/VoxCPM2-GGUF/resolve/main/VoxCPM2-BaseLM-Q8_0.gguf',
  acoustic: '/DennisHuang648/VoxCPM2-GGUF/resolve/main/VoxCPM2-Acoustic-F16.gguf',
};
const MODEL_HOSTS = ['https://hf-mirror.com', 'https://huggingface.co'];
const URLS = {
  baseLm: MODEL_HOSTS[0] + MODEL_PATHS.baseLm,
  acoustic: MODEL_HOSTS[0] + MODEL_PATHS.acoustic,
  repo: 'https://github.com/tc-mb/llama.cpp-omni.git',
};

let cfg = Object.assign({}, DEFAULTS);

// --------------------------- tiny helpers ---------------------------

function jsonResult(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** Read a bounded JSON body from a buffered Web Request (nvidia-panel contract). */
async function readJsonBody(request) {
  const reader = request && request.body && request.body.getReader ? request.body.getReader() : undefined;
  if (!reader) return {};
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 60 * 1024 * 1024) { await reader.cancel(); return {}; }
      chunks.push(value);
    }
  } catch {
    return {};
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) || {};
  } catch {
    return {};
  }
}

function pathJoin(dir, file) {
  if (!dir) return file;
  if (/^(\/|~|[A-Za-z]:)/.test(file)) return file;
  return dir.replace(/\/$/, '') + '/' + file;
}

// Build a shell command that downloads one model file, trying each configured
// host in order. `-C -` resumes partial downloads; the mirrors serve identical
// bytes, so resuming across hosts is safe. A host group's exit status is curl's,
// so a failed host triggers the next via `||`; if all hosts fail the command
// fails and the installer reports the error as before. `--connect-timeout`
// bounds how long a blocked host can stall before the fallback kicks in.
function buildModelDownload(path, modelPath) {
  const attempts = MODEL_HOSTS.map((host) =>
    '{ echo "下载源: ' + host + '"; curl -fL --retry 1 --connect-timeout 12 -C - -sS -o ' +
    shellQuote(path) + ' ' + shellQuote(host + modelPath) + '; }'
  );
  return attempts.join(' || ');
}

async function loadConfig() {
  try {
    const raw = await readFile(CONFIG_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') cfg = Object.assign({}, DEFAULTS, parsed);
  } catch (e) {
    cfg = Object.assign({}, DEFAULTS);
  }
}

async function saveConfig(next) {
  const merged = Object.assign({}, cfg, next || {});
  merged.timesteps = String(merged.timesteps || DEFAULTS.timesteps);
  merged.cfgValue = String(merged.cfgValue || DEFAULTS.cfgValue);
  cfg = merged;
  try {
    await mkdir(dirname(CONFIG_PATH), { recursive: true });
    await writeFile(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) { /* in-memory still works for this session */ }
  return cfg;
}

function collectText(handle, stream) {
  try {
    const part = handle.collected && handle.collected[stream];
    if (!part) return '';
    return part.readFrom(0).text || '';
  } catch (e) { return ''; }
}

// --------------------------- file / shell helpers ---------------------------

async function fileSize(p) {
  try { const s = await stat(p); return s.isFile() ? s.size : 0; } catch (e) { return 0; }
}

function shellQuote(p) {
  return "'" + String(p).replace(/'/g, "'\\''") + "'";
}

/**
 * POSIX-sh snippet defining `vox_clone URL DST`, a DNS-resilient git clone.
 *
 * On networks where the local resolver is poisoned (github.com resolves to an
 * unreachable IP), a plain `git clone` fails with "Could not resolve host" /
 * "Failed to connect" (exit 128). Strategy, in order:
 *   1. plain clone — the normal path on healthy networks;
 *   2. resolve github.com through DNS-over-HTTPS (doh.pub), then pin that IP at
 *      git's libcurl layer via `http.curloptResolve` (git >= 2.55) so TLS/SNI
 *      still use the real hostname;
 *   3. a small list of known-good GitHub front-end IPs as a last resort.
 * Each failed attempt removes the partial checkout before the next one.
 */
const VOX_CLONE_FN = `vox_clone(){ u="$1"; d="$2"; 
git -c http.version=HTTP/1.1 clone --depth 1 "$u" "$d" && return 0; rm -rf "$d"; 
_ips=$(curl -fsS --connect-timeout 6 --max-time 10 -H 'accept: application/dns-json' 'https://doh.pub/dns-query?name=github.com&type=A' 2>/dev/null | grep -o '"data":"[0-9.]*"' | cut -d'"' -f4); 
for _ip in $_ips 20.205.243.166 20.6.7.17 20.201.28.151; do 
  for _t in 1 2; do git -c http.version=HTTP/1.1 -c http.postBuffer=524288000 -c http.curloptResolve=github.com:443:$_ip clone --depth 1 "$u" "$d" && return 0; rm -rf "$d"; done; 
done; return 1; }; `;

/**
 * Locate a POSIX shell. On Windows `sh` is often not on PATH even when Git for
 * Windows is installed; probe the usual Git locations and fall back to 'sh'.
 */
function findShell() {
  if (HOST_PLATFORM !== 'win32') return 'sh';
  // Collect Git install roots from ProgramFiles, PATHEXT-style env hints, and
  // the common D:\Git layout, probing usr/bin/sh.exe and bin/sh.exe.
  const roots = [];
  for (const env of ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA', 'GIT_INSTALL_ROOT']) {
    if (!process.env[env]) continue;
    roots.push(join(process.env[env], env === 'LOCALAPPDATA' ? 'Programs' : '', 'Git'));
  }
  roots.push('C:\\Program Files\\Git', 'C:\\Program Files (x86)\\Git', 'D:\\Git');
  // Also honor a Git root embedded in PATH entries (e.g. D:\Git\cmd).
  for (const seg of String(process.env.PATH || '').split(';')) {
    const m = seg.match(/^([A-Za-z]:[^\\]*[\\/]Git)[\\/]/i);
    if (m && roots.indexOf(m[1]) < 0) roots.push(m[1]);
  }
  for (const root of roots) {
    for (const rel of ['usr', 'bin', 'usr/bin']) {
      const p = join(root, ...rel.split('/'), 'sh.exe');
      try { if (existsSync(p)) return p; } catch (e) {}
    }
  }
  return 'sh';
}

/** A shell invocation (argv form) so we can chain mkdir/curl/cmake safely. */
const sh = (script) => [findShell(), '-c', script];

/** Host OS (used for platform-aware detection hints and install commands). */
const HOST_PLATFORM = platform();

/** Directory where setup tools (e.g. pip-installed CMake) are made available to this plugin. */
const TOOLS_DIR = join(homedir(), '.voxcpm', 'tools');

/**
 * Resolve a `pip` executable (and a URL for bootstrapping it) across platforms.
 * Used only to install CMake on Windows, where winget/brew/choco are often absent
 * but Python + pip are available. Returns null when no usable pip is found.
 */
async function findPip(ctx) {
  if (HOST_PLATFORM === 'win32') {
    const candidates = [
      ['py', ['-m', 'pip']],
      ['python', ['-m', 'pip']],
      ['pip', []],
    ];
    for (const [bin, pre] of candidates) {
      const r = await probeToolRaw(ctx, [bin, ...pre, '--version']);
      if (r.ok) return { bin, prefix: pre, version: r.detail };
    }
    return null;
  }
  // macOS / Linux: prefer python3, then python.
  for (const bin of ['python3', 'python']) {
    const r = await probeToolRaw(ctx, [bin, '-m', 'pip', '--version']);
    if (r.ok) return { bin, prefix: ['-m', 'pip'], version: r.detail };
  }
  return null;
}

/**
 * Low-level probe with an explicit argv array (no shell), used while bootstrap-
 * ping pip. `ctx` is optional: when omitted, a subprocess service stored by the
 * route (see createVoxcpmRoute) is used.
 */
async function probeToolRaw(ctx, argv) {
  const sp = ctx && (ctx.subprocess || (ctx.get && ctx.get('subprocess')));
  const sub = sp || (globalThis.__voxSubprocess || null);
  if (!sub || !sub.spawn) return { ok: false, detail: 'subprocess 服务不可用' };
  try {
    const h = sub.spawn({
      argv,
      cwd: homedir(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: 8192 }, stderr: { maxBytes: 8192 } },
      graceMs: 60000,
    });
    const d = await h.done;
    const out = ((collectText(h, 'stdout') || '') + ' ' + (collectText(h, 'stderr') || '')).trim();
    if (!d || d.exitCode !== 0) return { ok: false, detail: out.slice(0, 160) || ('exit ' + (d && d.exitCode)) };
    return { ok: true, detail: (out.split('\n')[0] || '').slice(0, 120) };
  } catch (e) { return { ok: false, detail: String((e && e.message) || e).slice(0, 160) }; }
}

function sizeOkLocal(actual, expect) {
  return expect > 0 && actual >= expect * 0.95;
}

/**
 * Locate a usable `cmake` executable, including the wheel installed by this
 * plugin into ~/.voxcpm/tools. Returns the command string to invoke, or null.
 */
async function findCmakeCommand(ctx) {
  const r = await probeToolRaw(ctx, sh('cmake --version'));
  if (r.ok) return 'cmake';
  if (HOST_PLATFORM === 'win32') {
    // pip --target unpacks cmake/data/bin/cmake.exe (a real native binary).
    // Do NOT use TOOLS_DIR/bin/cmake.exe — that is Python's launcher shim and
    // fails with "No module named 'cmake'" when sys.path lacks the --target dir.
    const exe = join(TOOLS_DIR, 'cmake', 'data', 'bin', 'cmake.exe');
    if ((await fileSize(exe)) > 0) return shellQuote(exe);
  }
  return null;
}

/**
 * Install CMake via pip into ~/.voxcpm/tools (Windows fallback when winget /
 * brew are unavailable). Uses a private --target so no global install or
 * elevation is required; the native binary in cmake/data/bin is used directly.
 */
async function installCmakeViaPip(ctx, state) {
  const pip = await findPip(ctx);
  if (!pip) throw new Error('未找到 pip：请先安装 Python（https://www.python.org/downloads/），再重试');
  const sp = ctx && (ctx.subprocess || (ctx.get && ctx.get('subprocess')));
  if (!sp || !sp.spawn) throw new Error('subprocess 服务不可用');

  await mkdir(TOOLS_DIR, { recursive: true });
  const pipArgs = [...pip.prefix, 'install', '--disable-pip-version-check', '--no-warn-script-location',
    '--target', TOOLS_DIR, 'cmake>=3.21,<4'];
  const argv = [pip.bin, ...pipArgs];
  logLine(state, '安装 CMake（pip --target ' + TOOLS_DIR + '）…');
  const h = sp.spawn({
    argv,
    cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 2 * 1048576 }, stderr: { maxBytes: 2 * 1048576 } },
    graceMs: 10 * 60 * 1000,
  });
  const d = await h.done;
  const out = (collectText(h, 'stdout') || '').trim();
  const err = (collectText(h, 'stderr') || '').trim();
  if (out) logLine(state, out.slice(-1200));
  if (err) logLine(state, 'stderr: ' + err.slice(-1200));
  if (!d || d.exitCode !== 0) {
    throw new Error('pip 安装 CMake 失败（exit ' + (d && d.exitCode) + '）');
  }
  // Verify the wheel actually landed where we expect it. Fresh processes do
  // not inherit PATH changes made by pip's wrapper, so resolve the absolute path.
  const cmakeCmd = await findCmakeCommand(ctx);
  if (!cmakeCmd) throw new Error('CMake 安装完成但未在 ' + TOOLS_DIR + ' 中找到可执行文件');
  logLine(state, '✓ CMake 已安装到 ' + TOOLS_DIR);
  return cmakeCmd;
}

// --------------------------- install state (persisted) ---------------------------

function blankInstallState() {
  return {
    status: 'idle',            // idle | running | done | failed
    currentStep: '',
    steps: [],
    logs: [],
    error: null,
    startedAt: null,
    finishedAt: null,
    result: null,
  };
}

async function loadInstallState() {
  try {
    return Object.assign(blankInstallState(), JSON.parse(await readFile(INSTALL_STATE_PATH, 'utf8')));
  } catch (e) { return blankInstallState(); }
}

async function writeInstallState(s) {
  try {
    await mkdir(dirname(INSTALL_STATE_PATH), { recursive: true });
    await writeFile(INSTALL_STATE_PATH, JSON.stringify(s, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
}

function logLine(s, text) {
  const ts = new Date().toISOString().slice(11, 19);
  s.logs.push('[' + ts + '] ' + text);
  if (s.logs.length > 300) s.logs.shift();
}

// --------------------------- generation job (async, polled) ---------------------------
// Long text can take minutes of CPU inference. A single synchronous fetch would
// exceed the browser/host connection lifetime ("Failed to fetch"), so the work
// runs in the background and the client polls status then fetches the result.

function blankGenState() {
  return { status: 'idle', id: '', error: null, outPath: null, startedAt: null, finishedAt: null };
}

async function loadGenState() {
  try {
    return Object.assign(blankGenState(), JSON.parse(await readFile(GENERATE_STATE_PATH, 'utf8')));
  } catch (e) { return blankGenState(); }
}

async function writeGenState(s) {
  try {
    await mkdir(dirname(GENERATE_STATE_PATH), { recursive: true });
    await writeFile(GENERATE_STATE_PATH, JSON.stringify(s, null, 2), 'utf8');
  } catch (e) { /* ignore */ }
}

// --------------------------- environment detection ---------------------------

async function probeTool(ctx, argv, parse) {
  const sp = ctx && (ctx.subprocess || (ctx.get && ctx.get('subprocess')));
  if (!sp || !sp.spawn) return { ok: false, detail: 'subprocess 服务不可用' };
  try {
    const h = sp.spawn({
      argv,
      cwd: homedir(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4096 }, stderr: { maxBytes: 4096 } },
      graceMs: 15000,
    });
    const d = await h.done;
    const out = ((collectText(h, 'stdout') || '') + ' ' + (collectText(h, 'stderr') || '')).trim();
    if (!d || d.exitCode !== 0) return { ok: false, detail: out.slice(0, 160) || ('exit ' + (d && d.exitCode)) };
    return { ok: true, detail: parse ? parse(out) : (out.split('\n')[0] || '').slice(0, 80) };
  } catch (e) { return { ok: false, detail: String((e && e.message) || e).slice(0, 160) }; }
}

function parseCmakeVersion(out) {
  const m = String(out).match(/cmake version\s+([\d.]+)/i);
  return m ? m[1] : '0';
}

async function detectDeps(ctx) {
  globalThis.__voxSubprocess = ctx && (ctx.subprocess || (ctx.get && ctx.get('subprocess')));
  await loadConfig();
  // Prefer a CMake installed by this plugin when it is not on the system PATH.
  const localCmake = await findCmakeCommand(ctx);
  const modelDir = cfg.modelDir || DEFAULTS.modelDir;
  const baseLmPath = pathJoin(modelDir, cfg.baseLmFile || DEFAULTS.baseLmFile);
  const acousticPath = pathJoin(modelDir, cfg.acousticFile || DEFAULTS.acousticFile);
  const cliPath = cfg.cliPath || DEFAULTS.cliPath;

  // `findCmakeCommand` returns a shell-quoted token; embed it in a shell command
  // so the same representation works in both argv-based probes and `sh -c` builds.
  const cmakeProbe = sh((localCmake || 'cmake') + ' --version');
  const [git, cmake, curl] = await Promise.all([
    probeTool(ctx, sh('git --version')),
    probeTool(ctx, cmakeProbe, parseCmakeVersion),
    probeTool(ctx, sh('curl --version')),
  ]);

  // cmake < 3.21 fails with "does not appear to contain CMakeLists.txt".
  if (cmake.ok) {
    const parts = String(cmake.detail).split('.').map(Number);
    if (parts[0] < 3 || (parts[0] === 3 && parts[1] < 21)) {
      cmake.ok = false;
      cmake.detail = 'cmake ' + cmake.detail + ' 过旧，需 >=3.21（可在安装向导中一键安装新版）';
    }
  }

  // Platform-aware remediation hint: Windows has no brew/xcode-select, so show
  // the CMake pip fallback; keep the familiar macOS commands there.
  const toolHints = HOST_PLATFORM === 'win32'
    ? 'Windows：可在「一键安装」中自动安装 CMake（通过 pip），或手动安装：pip install cmake'
    : HOST_PLATFORM === 'darwin'
      ? 'macOS：xcode-select --install 与 brew install git cmake curl'
      : 'Linux：请用系统包管理器安装（例如 apt install git cmake curl）';

  const cliSize = await fileSize(cliPath);
  const baseSize = await fileSize(baseLmPath);
  const acouSize = await fileSize(acousticPath);

  const deps = {
    git, cmake, curl,
    cli: cliSize > 0
      ? { ok: true, detail: cliPath, path: cliPath }
      : { ok: false, detail: '未找到 ' + cliPath, path: cliPath },
    baseLm: {
      ok: sizeOkLocal(baseSize, MODEL_SIZES.baseLm),
      detail: baseSize ? (Math.round(baseSize / 1048576) + ' MB · ' + baseLmPath) : ('缺失 ' + baseLmPath),
      path: baseLmPath, size: baseSize,
    },
    acoustic: {
      ok: sizeOkLocal(acouSize, MODEL_SIZES.acoustic),
      detail: acouSize ? (Math.round(acouSize / 1048576) + ' MB · ' + acousticPath) : ('缺失 ' + acousticPath),
      path: acousticPath, size: acouSize,
    },
  };

  const missing = [];
  if (!deps.git.ok) missing.push('git');
  if (!deps.cmake.ok) missing.push('cmake');
  if (!deps.curl.ok) missing.push('curl');
  if (!deps.cli.ok) missing.push('cli');
  if (!deps.baseLm.ok || !deps.acoustic.ok) missing.push('models');

  const ready = deps.cli.ok && deps.baseLm.ok && deps.acoustic.ok;
  return { ready, deps, missing, hints: toolHints, platform: HOST_PLATFORM, config: cfg };
}

// --------------------------- background installer ---------------------------

async function runInstallSteps(ctx, state) {
  await loadConfig();
  const modelDir = cfg.modelDir || DEFAULTS.modelDir;
  const baseLmPath = pathJoin(modelDir, cfg.baseLmFile || DEFAULTS.baseLmFile);
  const acousticPath = pathJoin(modelDir, cfg.acousticFile || DEFAULTS.acousticFile);
  const repoDir = join(homedir(), 'llama.cpp-omni');
  const buildDir = join(repoDir, 'build');
  const cliBin = join(buildDir, 'bin', 'voxcpm2-cli');

  const baseSize = await fileSize(baseLmPath);
  const acouSize = await fileSize(acousticPath);
  const cmds = [];

  for (const step of state.steps) {
    if (step === 'models') {
      const dl = ['mkdir -p ' + shellQuote(modelDir)];
      // Only run for files that are missing/incomplete. Each download tries
      // huggingface.co first, then hf-mirror.com, so a blocked primary host
      // no longer aborts the whole install (exit 28).
      if (!sizeOkLocal(baseSize, MODEL_SIZES.baseLm)) {
        dl.push(buildModelDownload(baseLmPath, MODEL_PATHS.baseLm));
      }
      if (!sizeOkLocal(acouSize, MODEL_SIZES.acoustic)) {
        dl.push(buildModelDownload(acousticPath, MODEL_PATHS.acoustic));
      }
      if (dl.length > 1) cmds.push({ name: '下载 GGUF 模型', cmd: sh(dl.join(' && ')) });
    } else if (step === 'cmake') {
      // Dedicated step: install CMake into ~/.voxcpm/tools when it is missing.
      cmds.push({ name: '安装 CMake', installCmake: true });
    } else if (step === 'cli') {
      const script =
        VOX_CLONE_FN +
        'test -d ' + shellQuote(repoDir) + ' || vox_clone ' + shellQuote(URLS.repo) + ' ' + shellQuote(repoDir) +
        ' && __VOX_CMAKE__ -S ' + shellQuote(repoDir) + ' -B ' + shellQuote(buildDir) + ' -DCMAKE_BUILD_TYPE=Release' +
        ' && __VOX_CMAKE__ --build ' + shellQuote(buildDir) + ' --target voxcpm2-cli -- -j';
      cmds.push({ name: '编译 voxcpm2-cli', cmd: sh(script), needsCmake: true });
    }
  }

  const sp = ctx.subprocess || ctx.get('subprocess');
  if (!sp || !sp.spawn) {
    state.status = 'failed'; state.error = 'subprocess 服务不可用';
    await writeInstallState(state); return;
  }

  // Resolve CMake once: build commands use its absolute path so a pip-installed
  // wheel under ~/.voxcpm/tools works even when it is not on the process PATH.
  let cmakeCmd = null;
  if (cmds.some((c) => c.needsCmake && !c.installCmake) || cmds.some((c) => c.installCmake)) {
    cmakeCmd = await findCmakeCommand(ctx);
  }

  for (const c of cmds) {
    state.currentStep = c.name;
    logLine(state, '开始：' + c.name);
    await writeInstallState(state);
    try {
      if (c.installCmake) {
        // Install only when still missing (a prior step may have provided it).
        if (!cmakeCmd) cmakeCmd = await installCmakeViaPip(ctx, state);
        logLine(state, '✓ 完成：' + c.name);
        continue;
      }
      const argv = c.needsCmake ? c.cmd.map((a) => a === '__VOX_CMAKE__' ? (cmakeCmd || 'cmake') : a) : c.cmd;
      const h = sp.spawn({
        argv,
        cwd: homedir(),
        stdio: { stdin: 'ignore', stdout: { maxBytes: 2 * 1048576 }, stderr: { maxBytes: 2 * 1048576 } },
        graceMs: 60 * 60 * 1000,
      });
      const d = await h.done;
      const out = (collectText(h, 'stdout') || '').trim();
      const err = (collectText(h, 'stderr') || '').trim();
      if (out) logLine(state, out.slice(-1500));
      if (err) logLine(state, 'stderr: ' + err.slice(-1500));
      if (!d || d.exitCode !== 0) {
        state.status = 'failed';
        state.error = c.name + ' 失败（exit ' + (d && d.exitCode) + '）' + (d && d.signal ? (' signal ' + d.signal) : '');
        logLine(state, '✗ ' + state.error);
        state.finishedAt = Date.now();
        await writeInstallState(state);
        return;
      }
      logLine(state, '✓ 完成：' + c.name);
    } catch (e) {
      state.status = 'failed';
      state.error = String((e && e.message) || e);
      logLine(state, '✗ ' + state.error);
      state.finishedAt = Date.now();
      await writeInstallState(state);
      return;
    }
  }

  state.status = 'done';
  state.currentStep = '';
  // Persist the complete, verified configuration so the Settings tab is
  // auto-configured — no manual path entry or re-detect needed afterward.
  const applied = {
    modelDir,
    baseLmFile: cfg.baseLmFile || DEFAULTS.baseLmFile,
    acousticFile: cfg.acousticFile || DEFAULTS.acousticFile,
    device: cfg.device || DEFAULTS.device,
  };
  if ((await fileSize(cliBin)) > 0) applied.cliPath = cliBin;
  await saveConfig(applied);
  state.result = { cliPath: cfg.cliPath, modelDir, config: Object.assign({}, cfg) };
  logLine(state, '全部完成。配置已自动保存，设置页已自动填好。');
  state.finishedAt = Date.now();
  await writeInstallState(state);
}

function startInstall(ctx, steps) {
  const state = blankInstallState();
  state.status = 'running';
  state.steps = Array.isArray(steps) && steps.length
    ? steps.filter((s) => s === 'models' || s === 'cmake' || s === 'cli')
    : ['models', 'cmake', 'cli'];
  state.startedAt = Date.now();
  logLine(state, '启动安装：' + state.steps.join(' + '));
  writeInstallState(state);
  runInstallSteps(ctx, state).catch((e) => {
    state.status = 'failed';
    state.error = String((e && e.message) || e);
    writeInstallState(state);
  });
  return state;
}

async function installStatus() {
  await loadConfig();
  const s = await loadInstallState();
  const modelDir = cfg.modelDir || DEFAULTS.modelDir;
  const baseSize = await fileSize(pathJoin(modelDir, cfg.baseLmFile || DEFAULTS.baseLmFile));
  const acouSize = await fileSize(pathJoin(modelDir, cfg.acousticFile || DEFAULTS.acousticFile));
  const progress = {
    baseLm: Math.min(100, Math.round(baseSize / MODEL_SIZES.baseLm * 100)),
    acoustic: Math.min(100, Math.round(acouSize / MODEL_SIZES.acoustic * 100)),
  };
  return {
    status: s.status, currentStep: s.currentStep, logs: s.logs.slice(-120),
    error: s.error, progress, result: s.result,
    startedAt: s.startedAt, finishedAt: s.finishedAt,
  };
}

/** Probe whether the voxcpm2-cli binary is runnable. */
async function checkInstall(ctx) {
  const cliPath = cfg.cliPath || DEFAULTS.cliPath;
  const subprocess = ctx.subprocess || ctx.get('subprocess');
  if (!subprocess || typeof subprocess.spawn !== 'function') {
    return { installed: false, reason: 'subprocess 服务不可用。', config: cfg };
  }
  let result;
  try {
    const handle = subprocess.spawn({
      argv: [cliPath, '--help'],
      cwd: homedir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 8192 },
        stderr: { maxBytes: 8192 },
      },
      graceMs: 15000,
    });
    const done = await handle.done;
    result = { done, out: collectText(handle, 'stdout'), err: collectText(handle, 'stderr') };
  } catch (e) {
    return {
      installed: false,
      reason: '无法启动 voxcpm2-cli：' + String((e && e.message) || e) + '\n路径：' + cliPath,
      config: cfg,
    };
  }

  const out = (result.out || '').trim();
  const err = (result.err || '').trim();
  const looksLikeVoxCpm = /voxcpm|baseLM|acoustic|synthesis|text|tts|usage/i.test(out + err);

  if (looksLikeVoxCpm) {
    const versionLine = out.split('\n').find((l) => /voxcpm|usage/i.test(l)) || out.split('\n')[0] || 'voxcpm2-cli';
    return { installed: true, version: versionLine.trim().slice(0, 120), cliPath, config: cfg };
  }

  const reason =
    '未检测到可用的 voxcpm2-cli（' + cliPath + '）。\n\n' +
    '输出：\n' + (err || out || '(空)').slice(0, 600) + '\n\n' +
    '检查：\n' +
    '1) 二进制是否存在：' + cliPath + '\n' +
    '2) 模型文件：' + pathJoin(cfg.modelDir, cfg.baseLmFile) + ' / ' + pathJoin(cfg.modelDir, cfg.acousticFile) + '\n' +
    '3) 用「安装向导」一键安装，或在「设置」确认路径后点「重新检测」。';
  return { installed: false, cliPath, reason, config: cfg };
}

/** Build the CLI argv for one synthesis request. */
function buildCliArgs(body) {
  const args = [];
  const baseLm = pathJoin(cfg.modelDir || DEFAULTS.modelDir, cfg.baseLmFile || DEFAULTS.baseLmFile);
  const acoustic = pathJoin(cfg.modelDir || DEFAULTS.modelDir, cfg.acousticFile || DEFAULTS.acousticFile);

  args.push(baseLm, acoustic); // positional: BaseLM first, then Acoustic

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text) args.push('-t', text);

  if (body.refAudioPath) args.push('-r', body.refAudioPath);
  if (body.promptWavPath && body.promptText && body.promptText.trim()) {
    args.push('--prompt-wav', body.promptWavPath);
    args.push('--prompt-text', body.promptText.trim());
  }

  args.push('--cfg', String(body.cfgValue || cfg.cfgValue || DEFAULTS.cfgValue));
  args.push('--timesteps', String(body.timesteps || cfg.timesteps || DEFAULTS.timesteps));

  const useCpu = (body.device || cfg.device || DEFAULTS.device) !== 'metal';
  if (useCpu) {
    args.push('--cpu');
    args.push('--n-gpu-layers', '0');
  }
  return { cliPath: cfg.cliPath || DEFAULTS.cliPath, args };
}

// ---------------------------------------------------------------------------
// Long-text cloning: VoxCPM2's clone path prefills the entire reference audio
// + all text tokens in one shot and decodes a FIXED 200 steps (no text-length
// auto-sizing). Past ~15 CJK chars the attention drifts and the tail turns to
// gibberish ("sounds like Japanese"). Fix: split into short segments and
// synthesise each with the same reference, then stitch the WAVs with a short
// silence gap. Each segment gets a fresh, short prefill so quality stays in
// the model's stable region.
// ---------------------------------------------------------------------------
const CLONE_SPLIT_THRESHOLD = 16;  // chars above which clone mode auto-splits
const CLONE_SEG_MAX = 14;          // max chars per segment (conservative)
const CLONE_GAP_MS = 220;          // silence between segments (ms)
const WAV_SR = 48000;              // voxcpm2-cli output sample rate

// ---------------------------------------------------------------------------
// Rare-character homophone normalization.
//
// VoxCPM2's tokenizer sometimes emits an out-of-distribution token for a rare
// CJK char; the stop predictor then never fires and the clone path decodes the
// full 200 steps (~32 s of gibberish that "sounds like Japanese"). Confirmed
// objectively: 「烜赫大梁城」(xuǎn) → 32.00 s / peak 0.996 (broken), while
// 「选赫大梁城」(exact same xuǎn, 3rd tone) → 1.44 s / peak 0.622 (clean).
//
// For TTS, pronunciation is all that matters, so replacing a rare char with a
// common homophone of the SAME pinyin/tone is a correct, lossless fix. Only
// clone text is normalized (the plain-TTS path has text-length auto step
// sizing and is not affected). Extend this table as new offenders are found.
// ---------------------------------------------------------------------------
const RARE_CHAR_HOMOPHONES = {
  '烜': '选',  // xuǎn (3rd) — 侠客行「烜赫大梁城」
};

function normalizeRareChars(text) {
  let out = String(text || '');
  for (const [rare, common] of Object.entries(RARE_CHAR_HOMOPHONES)) {
    if (out.includes(rare)) out = out.split(rare).join(common);
  }
  return out;
}

function charCount(s) {
  return [...String(s || '')].length; // Unicode code points (1 per CJK char)
}

/** Seconds of PCM in a WAV produced by voxcpm2-cli (44-byte header). */
function wavDurationSec(sizeBytes) {
  return sizeBytes > 44 ? (sizeBytes - 44) / (WAV_SR * 2) : 0;
}

/**
 * A clone segment whose audio is wildly longer than its text could plausibly
 * take is almost certainly a stop-predictor failure (a rare-char token that
 * ran to the 200-step cap). This is the safety net for offenders not yet in
 * RARE_CHAR_HOMOPHONES; segments with a mapped char are fixed proactively.
 */
function isRunawayClone(durationSec, textLen) {
  return durationSec > Math.max(8, textLen * 1.5);
}

function splitTextForClone(text, maxLen = CLONE_SEG_MAX) {
  const src = String(text || '').replace(/\s+/g, ' ').trim();
  if (!src) return [];
  const MIN = 4; // don't break after a delimiter that leaves a tiny fragment
  const punct = /[。！？；!?;，,、：:\n]/;
  const out = [];
  let buf = '';
  for (const ch of src) {
    buf += ch;
    const n = charCount(buf);
    if (punct.test(ch) && n >= MIN) { out.push(buf.trim()); buf = ''; }
    else if (n >= maxLen) { out.push(buf.trim()); buf = ''; }
  }
  if (buf.trim()) out.push(buf.trim());
  // Merge any accidental fragment (< MIN) left at the end into the previous segment.
  if (out.length >= 2 && charCount(out[out.length - 1]) < MIN) {
    const tail = out.pop();
    out[out.length - 1] += tail;
  }
  return out.filter((s) => s && charCount(s) > 0);
}

function wavHeader(dataBytes, sampleRate = WAV_SR, channels = 1, bits = 16) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii');
  h.writeUInt32LE(36 + dataBytes, 4);
  h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii');
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);                       // PCM
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * channels * (bits / 8), 28);
  h.writeUInt16LE(channels * (bits / 8), 32);
  h.writeUInt16LE(bits, 34);
  h.write('data', 36, 'ascii');
  h.writeUInt32LE(dataBytes, 40);
  return h;
}

/** CLI writes a fixed 44-byte header followed by raw 16-bit mono PCM. */
function wavPcm(wavBuf) {
  if (wavBuf && wavBuf.length > 44 && wavBuf.toString('ascii', 0, 4) === 'RIFF') {
    return wavBuf.subarray(44);
  }
  return wavBuf || Buffer.alloc(0);
}

function concatWavs(pcmList, gapMs = CLONE_GAP_MS) {
  const gapBytes = Math.round(WAV_SR * 2 * (gapMs / 1000)); // 16-bit mono
  const parts = [];
  let total = 0;
  for (let i = 0; i < pcmList.length; i++) {
    if (i > 0 && gapBytes > 0) { parts.push(Buffer.alloc(gapBytes)); total += gapBytes; }
    parts.push(pcmList[i]);
    total += pcmList[i].length;
  }
  return Buffer.concat([wavHeader(total)].concat(parts));
}

/** Spawn one CLI synthesis into outPath with the given (possibly per-segment) body. */
async function runOneSynthesis(ctx, cliBody, outPath) {
  const subprocess = ctx.subprocess || ctx.get('subprocess');
  if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('subprocess 服务不可用');
  const { cliPath, args } = buildCliArgs(cliBody);
  const handle = subprocess.spawn({
    argv: [cliPath].concat(args, ['-o', outPath]),
    cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 * 1024 }, stderr: { maxBytes: 1024 * 1024 } },
    graceMs: 30 * 60 * 1000,
  });
  const done = await handle.done;
  const out = collectText(handle, 'stdout');
  const err = collectText(handle, 'stderr');
  if (!done || done.exitCode !== 0) {
    throw new Error('voxcpm2-cli 生成失败：' + (err || out || '(无输出)').slice(-1200));
  }
  if ((await fileSize(outPath)) <= 0) throw new Error('生成完成但未找到输出文件');
}

/**
 * Synthesise `body` into `outPath`. In clone mode with long text, split into
 * short segments and stitch them so each segment stays inside the model's
 * stable prefill window (see CLONE_SPLIT_THRESHOLD). Other modes and short
 * clone text use a single CLI call.
 */
async function synthesizeWithSegments(ctx, body, outPath) {
  const subprocess = ctx.subprocess || ctx.get('subprocess');
  if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('subprocess 服务不可用');

  let text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new Error('文本不能为空');

  const isClone = !!(body.refAudioPath || body.promptWavPath);
  // Clone mode: swap rare chars for common same-pinyin homophones so the stop
  // predictor does not stall on an out-of-distribution token (e.g. 烜 → 选).
  if (isClone) text = normalizeRareChars(text);

  const segments = isClone && charCount(text) > CLONE_SPLIT_THRESHOLD
    ? splitTextForClone(text)
    : [text];

  if (segments.length <= 1) {
    const segBody = Object.assign({}, body, { text });
    await runOneSynthesis(ctx, segBody, outPath);
    if (isClone && isRunawayClone(wavDurationSec(await fileSize(outPath)), charCount(text))) {
      await runOneSynthesis(ctx, segBody, outPath);
    }
    return;
  }

  // Multiple segments: synth each into a temp WAV, concatenate PCM.
  const tmpDir = join(homedir(), '.voxcpm');
  await mkdir(tmpDir, { recursive: true });
  const pcmList = [];
  for (let i = 0; i < segments.length; i++) {
    const segText = segments[i];
    const segBody = Object.assign({}, body, { text: segText });
    const segPath = join(tmpDir, 'seg-' + Date.now() + '-' + i + '-' + Math.random().toString(36).slice(2, 6) + '.wav');
    try {
      await runOneSynthesis(ctx, segBody, segPath);
      // Safety net: a segment that ran away to the 200-step cap (gibberish)
      // gets one retry. Known offenders are already normalized above; this
      // also covers transient stalls and any not-yet-mapped rare char.
      let size = await fileSize(segPath);
      if (isClone && isRunawayClone(wavDurationSec(size), charCount(segText))) {
        await runOneSynthesis(ctx, segBody, segPath);
        size = await fileSize(segPath);
      }
      const wav = await readFile(segPath);
      pcmList.push(wavPcm(wav));
    } finally {
      await rm(segPath, { force: true }).catch(() => {});
    }
  }
  const merged = concatWavs(pcmList);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, merged);
}

/** Magic-byte sniff: voxcpm2-cli's load_wav_mono only accepts RIFF/WAVE 16-bit PCM. */
function sniffAudioKind(buf) {
  if (!buf || buf.length < 12) return 'unknown';
  const ascii = (a, b) => buf.subarray(a, b).toString('latin1');
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return 'wav';
  if (ascii(4, 8) === 'ftyp') return 'm4a';          // ISO BMFF: m4a/mp4/m4b
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3'; // MPEG frame sync
  if (ascii(0, 4) === 'fLaC') return 'flac';
  if (ascii(0, 4) === 'OggS') return 'ogg';
  if (ascii(0, 3) === 'ID3') return 'mp3';
  return 'unknown';
}

/**
 * Locate an audio transcoder: ffmpeg (Windows/Linux/macOS) or afconvert (macOS).
 * Returns { argvPrefix: string[], label: string } for the discovered tool, or null.
 */
function findAudioTranscoder() {
  if (HOST_PLATFORM === 'win32') {
    // Common Windows ffmpeg locations. ffmpeg accepts -i src -ar 48000 -ac 1 -c:a pcm_s16le out.wav
    const candidates = [
      'ffmpeg', // rely on PATH if present
      'D:\\ffmpeg\\bin\\ffmpeg.exe',
      'C:\\ffmpeg\\bin\\ffmpeg.exe',
      join(homedir(), 'scoop', 'apps', 'ffmpeg', 'current', 'bin', 'ffmpeg.exe'),
    ];
    for (const c of candidates) {
      try {
        if (c === 'ffmpeg' || existsSync(c)) return { argvPrefix: [c], label: 'ffmpeg' };
      } catch (e) {}
    }
    return null;
  }
  return { argvPrefix: ['/usr/bin/afconvert'], label: 'afconvert' };
}

/** Build the argv that transcodes srcPath -> wavPath (16-bit mono @48k) on this host. */
function transcodeArgv(tool, srcPath, wavPath) {
  if (tool.label === 'ffmpeg') {
    return tool.argvPrefix.concat(['-hide_banner', '-loglevel', 'error', '-y',
      '-i', srcPath, '-ar', '48000', '-ac', '1', '-c:a', 'pcm_s16le', wavPath]);
  }
  return tool.argvPrefix.concat(['-f', 'WAVE', '-d', 'LEI16@48000', '-c', '1', srcPath, wavPath]);
}

/**
 * Persist an uploaded reference audio to a WAV the CLI can read.
 * Non-WAV inputs are transcoded to 16-bit mono @48k (ffmpeg on Windows/Linux,
 * afconvert on macOS). The source temp file is always removed; returns the final WAV path.
 */
async function persistReferenceAudio(ctx, base64, hintName) {
  if (!base64 || typeof base64 !== 'string') return null;
  const buf = Buffer.from(base64, 'base64');
  await mkdir(join(homedir(), '.voxcpm'), { recursive: true });
  const stamp = Date.now() + '-' + Math.random().toString(36).slice(2);

  const kind = sniffAudioKind(buf);
  if (kind === 'wav') {
    const wavPath = join(homedir(), '.voxcpm', 'ref-' + stamp + '.wav');
    await writeFile(wavPath, buf);
    return wavPath;
  }

  // Transcode with the host's audio tool. Keep the original extension so the
  // tool can sniff the container reliably.
  let ext = kind;
  if (ext === 'unknown' || ext.length > 5) {
    const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(hintName || ''));
    ext = m ? m[1].toLowerCase() : 'm4a';
  }
  const srcPath = join(homedir(), '.voxcpm', 'ref-' + stamp + '.' + ext);
  const wavPath = join(homedir(), '.voxcpm', 'ref-' + stamp + '.wav');
  await writeFile(srcPath, buf);

  const subprocess = ctx.subprocess || (ctx.get && ctx.get('subprocess'));
  if (!subprocess || typeof subprocess.spawn !== 'function') {
    await rm(srcPath, { force: true }).catch(() => {});
    throw new Error('需要转码参考音频，但 subprocess 服务不可用');
  }
  const tool = findAudioTranscoder();
  if (!tool) {
    await rm(srcPath, { force: true }).catch(() => {});
    throw new Error('需要转码参考音频，但未找到 ffmpeg：请安装 ffmpeg（Windows: 下载并加入 PATH，macOS: brew install ffmpeg）');
  }
  const handle = subprocess.spawn({
    argv: transcodeArgv(tool, srcPath, wavPath),
    cwd: homedir(),
    stdio: { stdin: 'ignore', stdout: { maxBytes: 65536 }, stderr: { maxBytes: 65536 } },
    graceMs: 60 * 1000,
  });
  const done = await handle.done;
  await rm(srcPath, { force: true }).catch(() => {});
  if (!done || done.exitCode !== 0) {
    const msg = (collectText(handle, 'stderr') || collectText(handle, 'stdout') || '').slice(-600);
    await rm(wavPath, { force: true }).catch(() => {});
    throw new Error('参考音频转码失败（' + kind + '）：' + (msg || (tool.label + ' 不支持该格式')));
  }
  return wavPath;
}

/** Run one synthesis and return generated WAV bytes. */
async function generateAudio(ctx, body) {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new Error('文本不能为空');

  const subprocess = ctx.subprocess || ctx.get('subprocess');
  if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('subprocess 服务不可用');

  let refPath = null;
  let promptPath = null;
  try {
    if (body.refAudioBase64) refPath = await persistReferenceAudio(ctx, body.refAudioBase64, body.refAudioName);
    if (body.promptWavBase64) promptPath = await persistReferenceAudio(ctx, body.promptWavBase64, body.promptWavName);

    const cliBody = Object.assign({}, body);
    if (refPath) cliBody.refAudioPath = refPath;
    if (promptPath) cliBody.promptWavPath = promptPath;

    const outPath = join(homedir(), '.voxcpm', 'out-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav');
    await synthesizeWithSegments(ctx, cliBody, outPath);

    const wav = await readFile(outPath);
    try { await unlink(outPath); } catch (e) {}
    return wav;
  } finally {
    for (const p of [refPath, promptPath].filter(Boolean)) {
      try { await unlink(p); } catch (e) {}
    }
  }
}

/**
 * Run one synthesis in the background, writing a stable result file and
 * updating generate-state.json so the browser can poll cheaply.
 */
async function runGenerateJob(ctx, body, state) {
  await loadConfig();
  const subprocess = ctx.subprocess || ctx.get('subprocess');
  if (!subprocess || typeof subprocess.spawn !== 'function') throw new Error('subprocess 服务不可用');

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) throw new Error('文本不能为空');

  let refPath = null;
  let promptPath = null;
  try {
    if (body.refAudioBase64) refPath = await persistReferenceAudio(ctx, body.refAudioBase64, body.refAudioName);
    if (body.promptWavBase64) promptPath = await persistReferenceAudio(ctx, body.promptWavBase64, body.promptWavName);

    const cliBody = Object.assign({}, body);
    if (refPath) cliBody.refAudioPath = refPath;
    if (promptPath) cliBody.promptWavPath = promptPath;

    const outPath = join(homedir(), '.voxcpm', 'result-' + state.id + '.wav');
    await synthesizeWithSegments(ctx, cliBody, outPath);
    if ((await fileSize(outPath)) <= 0) throw new Error('生成完成但未找到输出文件');

    state.status = 'done';
    state.outPath = outPath;
    state.finishedAt = Date.now();
    await writeGenState(state);
  } catch (e) {
    state.status = 'failed';
    state.error = String((e && e.message) || e);
    state.finishedAt = Date.now();
    await writeGenState(state);
  } finally {
    for (const p of [refPath, promptPath].filter(Boolean)) {
      try { await unlink(p); } catch (e) {}
    }
  }
}

/** Kick off a background generation job; returns immediately with a job id. */
function startGenerate(ctx, body) {
  const state = blankGenState();
  state.id = String(Date.now()) + '-' + Math.random().toString(36).slice(2, 8);
  state.status = 'running';
  state.startedAt = Date.now();
  writeGenState(state);
  Promise.resolve().then(() => runGenerateJob(ctx, body, state)).catch((e) => {
    state.status = 'failed';
    state.error = String((e && e.message) || e);
    state.finishedAt = Date.now();
    writeGenState(state);
  });
  return state.id;
}

// --------------------------- route ---------------------------

/** POST /api/voxcpm — actions: status | detect | installStart | installStatus | saveConfig | generate | generateStart | generateStatus | generateResult. */
function createVoxcpmRoute(ctx) {
  return {
    path: ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      try {
        const body = await readJsonBody(request);
        const action = body.action || 'status';

        if (action === 'status') {
          await loadConfig();
          return jsonResult(await checkInstall(ctx));
        }
        if (action === 'detect') {
          return jsonResult(await detectDeps(ctx));
        }
        if (action === 'installStart') {
          return jsonResult({ ok: true, job: startInstall(ctx, body.steps) });
        }
        if (action === 'installStatus') {
          return jsonResult(await installStatus());
        }
        if (action === 'saveConfig') {
          const saved = await saveConfig(body.config || {});
          return jsonResult({ ok: true, config: saved });
        }
        if (action === 'generate') {
          // Legacy synchronous path (kept for short text / API compatibility).
          await loadConfig();
          const wav = await generateAudio(ctx, body);
          return new Response(new Uint8Array(wav), {
            status: 200,
            headers: { 'content-type': 'audio/wav', 'content-length': String(wav.length) },
          });
        }
        if (action === 'generateStart') {
          const id = startGenerate(ctx, body);
          return jsonResult({ ok: true, id });
        }
        if (action === 'generateStatus') {
          return jsonResult(await loadGenState());
        }
        if (action === 'generateResult') {
          const s = await loadGenState();
          if (s.status !== 'done' || !s.outPath) return jsonResult({ error: '结果不可用' }, 404);
          let wav;
          try { wav = await readFile(s.outPath); } catch (e) { return jsonResult({ error: '结果文件丢失' }, 404); }
          // One-shot: consume and clean up so the next request starts fresh.
          try { await unlink(s.outPath); } catch (e) {}
          await writeGenState(blankGenState());
          return new Response(new Uint8Array(wav), {
            status: 200,
            headers: { 'content-type': 'audio/wav', 'content-length': String(wav.length) },
          });
        }
        return jsonResult({ error: '未知操作：' + action }, 400);
      } catch (err) {
        return jsonResult({ error: String((err && err.message) || err) }, 500);
      }
    },
  };
}

export function apply(ctx) {
  loadConfig(); // fire-and-forget; status/generate also reload

  ctx.inject(['connection'], (scoped) => {
    const unregister = scoped.connection.fetch.register(
      createVoxcpmRoute(ctx),
      'voxcpm: /api/voxcpm route',
    );
    scoped.effect(() => unregister, 'voxcpm: /api route unregister');
  });

  ctx.commands.register({
    name: 'voxcpm-status',
    title: '检测 VoxCPM 状态',
    description: '检测本机 voxcpm2-cli 与 GGUF 模型是否就绪',
    handler: async () => {
      await loadConfig();
      const s = await checkInstall(ctx);
      if (s.installed) {
        return { kind: 'success', text: 'VoxCPM 已就绪：' + (s.version || s.cliPath || '') };
      }
      return { kind: 'error', text: 'VoxCPM 未就绪：' + (s.reason || '').slice(0, 300) };
    },
  });
}
