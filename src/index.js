/**
 * Host half of the VoxCPM Voice Studio bundle.
 *
 * Backend: llama.cpp-omni (GGUF) — no PyTorch, no Python required.
 *   Build: https://github.com/tc-mb/llama.cpp-omni  (target: voxcpm2-cli)
 *   Models : HF DennisHuang648/VoxCPM2-GGUF (BaseLM Q8_0 + Acoustic F16)
 *
 * Registers POST `/api/voxcpm` via the Host `connection.fetch.register` service
 * (the same mechanism as dsh-nvidia-models-panel). The browser sidebar panel
 * posts to this route; inference runs LOCALLY via `subprocess.spawn`.
 *
 * NOTE: On Intel Mac (no usable Metal), `--cpu --n-gpu-layers 0` is REQUIRED:
 * the CLI's `--cpu` alone does NOT disable Metal for the llama.cpp BaseLM
 * (its n_gpu_layers defaults to -1), which crashes at ggml_metal_get_tensor_async.
 */

import { readFile, writeFile, mkdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export const inject = ['commands', 'subprocess'];

const ROUTE = '/api/voxcpm';
const CONFIG_PATH = join(homedir(), '.voxcpm', 'config.json');

const DEFAULTS = {
  cliPath: '/Users/wind/llama.cpp-omni/build/bin/voxcpm2-cli',
  modelDir: join(homedir(), '.voxcpm', 'models'),
  baseLmFile: 'VoxCPM2-BaseLM-Q8_0.gguf',
  acousticFile: 'VoxCPM2-Acoustic-F16.gguf',
  device: 'cpu',    // cpu | metal — CPU is stable on Intel Mac
  timesteps: '10',  // CFM inference timesteps (4–30)
  cfgValue: '2.0',  // CFG scale (1.0–3.0)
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
      reason: '无法启动 voxcpm2-cli：' + String(e && e.message || e) + '\n路径：' + cliPath,
      config: cfg,
    };
  }

  const out = (result.out || '').trim();
  const err = (result.err || '').trim();
  const looksLikeVoxCpm = /voxcpm|baseLM|acoustic|synthesis|text|tts|usage/i.test(out + err);

  if (looksLikeVoxCpm) {
    const versionLine = out.split('\n').find(l => /voxcpm|usage/i.test(l)) || out.split('\n')[0] || 'voxcpm2-cli';
    return { installed: true, version: versionLine.trim().slice(0, 120), cliPath, config: cfg };
  }

  const reason =
    '未检测到可用的 voxcpm2-cli（' + cliPath + '）。\n\n' +
    '输出：\n' + (err || out || '(空)').slice(0, 600) + '\n\n' +
    '检查：\n' +
    '1) 二进制是否存在：' + cliPath + '\n' +
    '2) 模型文件：' + pathJoin(cfg.modelDir, cfg.baseLmFile) + ' / ' + pathJoin(cfg.modelDir, cfg.acousticFile) + '\n' +
    '3) 在下方「设置」确认路径后点「保存设置」，再点「重新检测」。';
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

async function persistWav(base64) {
  if (!base64 || typeof base64 !== 'string') return null;
  const buf = Buffer.from(base64, 'base64');
  const tmp = join(homedir(), '.voxcpm', 'ref-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav');
  await mkdir(dirname(tmp), { recursive: true });
  await writeFile(tmp, buf);
  return tmp;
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
    if (body.refAudioBase64) refPath = await persistWav(body.refAudioBase64);
    if (body.promptWavBase64) promptPath = await persistWav(body.promptWavBase64);

    const cliBody = Object.assign({}, body);
    if (refPath) cliBody.refAudioPath = refPath;
    if (promptPath) cliBody.promptWavPath = promptPath;

    const { cliPath, args } = buildCliArgs(cliBody);
    const outPath = join(homedir(), '.voxcpm', 'out-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav');

    const handle = subprocess.spawn({
      argv: [cliPath].concat(args, ['-o', outPath]),
      cwd: homedir(),
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: 1024 * 1024 },
        stderr: { maxBytes: 1024 * 1024 },
      },
      graceMs: 10 * 60 * 1000,
    });
    const done = await handle.done;
    const out = collectText(handle, 'stdout');
    const err = collectText(handle, 'stderr');
    if (!done || done.exitCode !== 0) {
      throw new Error('voxcpm2-cli 生成失败：' + (err || out || '(无输出)').slice(-1200));
    }

    const wav = await readFile(outPath);
    try { await unlink(outPath); } catch (e) {}
    return wav;
  } finally {
    for (const p of [refPath, promptPath].filter(Boolean)) {
      try { await unlink(p); } catch (e) {}
    }
  }
}

// --------------------------- route ---------------------------

/** POST /api/voxcpm — actions: status | saveConfig | generate. */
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
        if (action === 'saveConfig') {
          const saved = await saveConfig(body.config || {});
          return jsonResult({ ok: true, config: saved });
        }
        if (action === 'generate') {
          await loadConfig();
          const wav = await generateAudio(ctx, body);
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
