window.__ModuleLoader__.load({
  id: 'dsh-voxcpm-panel',
  factory(require) {
    const React = require('react');
    const { useState, useCallback, useRef, useEffect } = React;
    const h = React.createElement;

    const ROUTE = '/api/voxcpm';
    const PANEL_ID = 'voxcpm-panel';

    // ---- small theme-aware helpers (inherit host colors, no hardcoded palette) ----
    const cardStyle = {
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      padding: '12px',
      borderRadius: '10px',
      border: '1px solid rgba(128,128,128,0.3)',
      background: 'rgba(128,128,128,0.06)',
    };
    const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 600, opacity: 0.9, marginBottom: '5px' };
    const hintStyle = { fontSize: '11px', opacity: 0.6, lineHeight: 1.5 };
    const primaryBtn = (disabled) => ({
      padding: '8px 14px',
      fontSize: '13px',
      fontWeight: 600,
      color: '#fff',
      background: disabled ? 'rgba(124,58,237,0.45)' : '#7c3aed',
      border: 'none',
      borderRadius: '8px',
      cursor: disabled ? 'default' : 'pointer',
      opacity: disabled ? 0.7 : 1,
    });
    const ghostBtn = {
      padding: '6px 12px',
      fontSize: '12px',
      color: 'inherit',
      background: 'transparent',
      border: '1px solid rgba(128,128,128,0.4)',
      borderRadius: '8px',
      cursor: 'pointer',
    };

    // Reset host-injected box-shadow / borders on our inputs via a scoped class.
    const inputResetStyle = h('style', { key: 'vox-input-reset' },
      '.vox-panel input.vox-in,' +
      '.vox-panel input.vox-in:focus,' +
      '.vox-panel input.vox-in:focus-visible,' +
      '.vox-panel textarea.vox-in,' +
      '.vox-panel textarea.vox-in:focus,' +
      '.vox-panel select.vox-in{' +
      'box-shadow:none!important;outline:none!important;' +
      '-webkit-appearance:none;appearance:none;' +
      'border:1px solid rgba(128,128,128,0.35)!important;' +
      'background:rgba(128,128,128,0.10)!important;' +
      'border-radius:8px!important;color:inherit!important;' +
      'font-family:inherit!important;font-size:13px!important;' +
      'box-sizing:border-box!important;padding:8px 10px!important;}'
    );

    async function post(body) {
      const response = await fetch(ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      return response;
    }

    function fileToBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const s = String(reader.result || '');
          const i = s.indexOf(',');
          resolve(i >= 0 ? s.slice(i + 1) : s);
        };
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
    }

    // ---- sidebar icon (host injects onClick) ----
    function VoxPanelIcon(props) {
      const active = !!(props && props.active);
      return h('button', {
        onClick: props && props.onClick,
        'aria-label': 'VoxCPM 语音',
        title: 'VoxCPM 语音',
        style: {
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: '100%', height: '100%', background: 'transparent', border: 'none',
          cursor: 'pointer', padding: 0, color: active ? '#a78bfa' : 'inherit',
        },
      }, h('svg', {
        viewBox: '0 0 24 24', width: 20, height: 20, fill: 'currentColor', 'aria-hidden': 'true',
      },
        h('path', { d: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' })
      ));
    }

    // ---- main panel ----
    function VoxPanel() {
      const onClose = arguments[0] && arguments[0].onClose;

      const [tab, setTab] = useState('design');
      const [status, setStatus] = useState(null);          // {installed, version, reason, config}
      const [checking, setChecking] = useState(true);
      const [text, setText] = useState('');
      const [style, setStyle] = useState('');
      const [refFile, setRefFile] = useState(null);        // {name, base64}
      const [promptText, setPromptText] = useState('');
      const [cfgValue, setCfgValue] = useState(2.0);
      const [steps, setSteps] = useState(10);
      const [normalize, setNormalize] = useState(false);
      const [denoise, setDenoise] = useState(false);
      const [generating, setGenerating] = useState(false);
      const [message, setMessage] = useState('');
      const [audioUrl, setAudioUrl] = useState(null);
      const audioUrlRef = useRef(null);

      // settings form
      const [cliPath, setCliPath] = useState('');
      const [modelDir, setModelDir] = useState('');
      const [baseLmFile, setBaseLmFile] = useState('VoxCPM2-BaseLM-Q8_0.gguf');
      const [acousticFile, setAcousticFile] = useState('VoxCPM2-Acoustic-F16.gguf');
      const [device, setDevice] = useState('auto');
      const [threads, setThreads] = useState('4');
      const [saving, setSaving] = useState(false);
      const [saveMsg, setSaveMsg] = useState('');

      const fileInputRef = useRef(null);
      const cancelRef = useRef(false);

      useEffect(function () {
        cancelRef.current = false;
        return function () {
          cancelRef.current = true;
          if (audioUrlRef.current) { try { URL.revokeObjectURL(audioUrlRef.current); } catch (e) {} }
        };
      }, []);

      const applyStatus = useCallback(function (data) {
        setStatus(data);
        const c = data && data.config;
        if (c) {
          if (c.cliPath) setCliPath(c.cliPath);
          if (c.modelDir) setModelDir(c.modelDir);
          if (c.baseLmFile) setBaseLmFile(c.baseLmFile);
          if (c.acousticFile) setAcousticFile(c.acousticFile);
          if (c.device) setDevice(c.device);
          if (c.threads) setThreads(c.threads);
        }
      }, []);

      const refreshStatus = useCallback(async function () {
        setChecking(true);
        try {
          const response = await post({ action: 'status' });
          const data = await response.json();
          if (!cancelRef.current) applyStatus(data);
        } catch (e) {
          if (!cancelRef.current) {
            setStatus({ installed: false, reason: String((e && e.message) || e) });
          }
        } finally {
          if (!cancelRef.current) setChecking(false);
        }
      }, [applyStatus]);

      useEffect(function () { refreshStatus(); }, [refreshStatus]);

      const onPickFile = useCallback(async function (e) {
        const file = e && e.target && e.target.files && e.target.files[0];
        if (!file) return;
        try {
          const base64 = await fileToBase64(file);
          setRefFile({ name: file.name, base64 });
          setMessage('已选择参考音频：' + file.name);
        } catch (err) {
          setMessage('读取文件失败：' + String((err && err.message) || err));
        }
      }, []);

      const generate = useCallback(async function () {
        const content = text.trim();
        if (!content) { setMessage('请先输入要合成的文本。'); return; }
        if (tab === 'clone' && !refFile) { setMessage('声音克隆需要选择参考音频文件。'); return; }

        setGenerating(true);
        setMessage('');
        try {
          // Voice Design: prepend the optional (style) instruction inline.
          let finalText = content;
          if (tab === 'design' && style.trim()) {
            finalText = '(' + style.trim() + ')' + content;
          }
          const body = {
            action: 'generate',
            text: finalText,
            cfgValue: cfgValue,
            timesteps: steps,  // CLI uses --timesteps, not --steps
          };
          if (tab === 'clone') {
            body.refAudioBase64 = refFile.base64;
            if (promptText.trim()) body.promptText = promptText.trim();
          }

          const response = await post(body);
          const ctype = response.headers.get('content-type') || '';
          if (!response.ok || ctype.indexOf('audio/') < 0) {
            let detail = 'HTTP ' + response.status;
            try {
              const data = await response.json();
              if (data && data.error) detail = data.error;
            } catch (e) {}
            throw new Error(detail);
          }
          const blob = await response.blob();
          if (audioUrlRef.current) { try { URL.revokeObjectURL(audioUrlRef.current); } catch (e) {} }
          const url = URL.createObjectURL(blob);
          audioUrlRef.current = url;
          if (!cancelRef.current) {
            setAudioUrl(url);
            setMessage('音频已生成，点播放试听。（' + Math.round(blob.size / 1024) + ' KB）');
          }
        } catch (err) {
          if (!cancelRef.current) setMessage('生成失败：' + String((err && err.message) || err));
        } finally {
          if (!cancelRef.current) setGenerating(false);
        }
      }, [text, style, tab, refFile, promptText, cfgValue, steps]);

      const saveSettings = useCallback(async function () {
        setSaving(true);
        setSaveMsg('保存中…');
        try {
          const response = await post({
            action: 'saveConfig',
            config: {
              cliPath: cliPath.trim() || '/usr/local/bin/voxcpm2',
              modelDir: modelDir.trim() || '',
              baseLmFile: baseLmFile.trim() || 'VoxCPM2-BaseLM-Q8_0.gguf',
              acousticFile: acousticFile.trim() || 'VoxCPM2-Acoustic-F16.gguf',
              device: device,
              threads: threads.trim() || '4',
            },
          });
          const data = await response.json();
          setSaveMsg(data && data.ok ? '设置已保存。下次生成即生效。' : ('保存失败：' + ((data && data.error) || '未知错误')));
        } catch (err) {
          setSaveMsg('保存失败：' + String((err && err.message) || err));
        } finally {
          setSaving(false);
        }
      }, [cliPath, modelDir, baseLmFile, acousticFile, device, threads]);

      const installed = !!(status && status.installed);

      const statusBar = h('div', {
        key: 'status',
        style: {
          display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
          padding: '8px 10px', borderRadius: '8px',
          background: installed ? 'rgba(46,125,50,0.10)' : 'rgba(198,40,40,0.08)',
          border: '1px solid ' + (installed ? 'rgba(46,125,50,0.4)' : 'rgba(198,40,40,0.35)'),
        },
      },
        h('span', {
          style: { fontSize: '12px', fontWeight: 600, color: installed ? '#2e7d32' : '#c62828' },
        }, checking ? '正在检查安装…' : (installed ? ('已就绪 · VoxCPM ' + (status.version || '')) : '未检测到 VoxCPM')),
        h('button', { onClick: refreshStatus, disabled: checking, style: Object.assign({}, ghostBtn, { padding: '3px 8px', fontSize: '11px' }) }, '重新检测'),
        !checking && !installed ? h('span', { style: { flex: '1 1 100%', fontSize: '11px', opacity: 0.75, lineHeight: 1.5 } },
          status && status.reason ? status.reason : '请在本机编译 llama.cpp-omni 并下载 GGUF 权重（见「设置」提示）。'
        ) : null
      );

      const tabBar = h('div', {
        key: 'tabs',
        style: { display: 'flex', gap: '4px', borderBottom: '1px solid rgba(128,128,128,0.3)' },
      }, ['design', 'clone', 'settings'].map(function (k) {
        const labels = { design: '音色设计', clone: '声音克隆', settings: '设置' };
        const active = tab === k;
        return h('button', {
          key: k,
          onClick: function () { setTab(k); setMessage(''); },
          style: {
            padding: '8px 12px', fontSize: '13px', fontWeight: active ? 700 : 500,
            color: active ? '#a78bfa' : 'inherit', background: 'transparent',
            border: 'none', borderBottom: active ? '2px solid #a78bfa' : '2px solid transparent',
            cursor: 'pointer',
          },
        }, labels[k]);
      }));

      // ---- Voice design / clone shared controls ----
      const textCard = h('div', { key: 'textCard', style: cardStyle },
        h('label', { style: labelStyle }, '要合成的文本'),
        h('textarea', {
          className: 'vox-in',
          value: text,
          onChange: function (e) { setText(e.target.value); },
          rows: 4,
          placeholder: '输入要合成的文本。可在开头用括号写风格指令，例如 (年轻女性，温柔甜美)你好！',
          style: { width: '100%', resize: 'vertical', lineHeight: 1.5 },
        }),
        tab === 'design' ? h('div', {},
          h('label', { style: labelStyle }, '风格指令（可选）'),
          h('input', {
            className: 'vox-in', type: 'text', value: style,
            onChange: function (e) { setStyle(e.target.value); },
            placeholder: '例如 (稍快，愉快的语气)', style: { width: '100%' },
          })
        ) : null
      );

      const refCard = h('div', { key: 'refCard', style: cardStyle },
        h('label', { style: labelStyle }, '参考音频（你的声音）'),
        h('input', { ref: fileInputRef, type: 'file', accept: 'audio/*,.wav,.flac,.mp3', onChange: onPickFile, style: { fontSize: '12px' } }),
        h('div', { style: hintStyle }, 'WAV/FLAC/MP3，5–30 秒，干净人声效果最好。' + (refFile ? (' 已选：' + refFile.name) : '')),
        h('label', { style: labelStyle }, '精确转写文本（Hi-Fi 模式，可选）'),
        h('input', {
          className: 'vox-in', type: 'text', value: promptText,
          onChange: function (e) { setPromptText(e.target.value); },
          placeholder: '参考音频里说的原话；填写后获得最高保真度', style: { width: '100%' },
        })
      );

      const advancedCard = h('div', { key: 'advCard', style: cardStyle },
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('label', { style: { fontSize: '12px', opacity: 0.9 } }, 'CFG 引导系数：' + Number(cfgValue).toFixed(1)),
          h('input', {
            type: 'range', min: '1', max: '3', step: '0.1', value: cfgValue,
            onChange: function (e) { setCfgValue(Number(e.target.value)); },
            style: { flex: 1, accentColor: '#7c3aed' },
          })
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
          h('label', { style: { fontSize: '12px', opacity: 0.9 } }, '推理步数：' + steps),
          h('input', {
            type: 'range', min: '4', max: '30', step: '1', value: steps,
            onChange: function (e) { setSteps(Number(e.target.value)); },
            style: { flex: 1, accentColor: '#7c3aed' },
          })
        ),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', opacity: 0.9 } },
          h('input', { type: 'checkbox', checked: normalize, onChange: function (e) { setNormalize(e.target.checked); } }),
          '文本规范化（数字/日期）'
        ),
        h('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', opacity: 0.9 } },
          h('input', { type: 'checkbox', checked: denoise, onChange: function (e) { setDenoise(e.target.checked); } }),
          '参考音频降噪'
        )
      );

      const actionRow = h('div', {
        key: 'actions',
        style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      },
        h('button', {
          onClick: generate,
          disabled: generating || !installed,
          style: primaryBtn(generating || !installed),
        }, generating ? '生成中…' : '生成语音'),
        h('button', {
          onClick: function () { setText(''); setStyle(''); setPromptText(''); setRefFile(null); setAudioUrl(null); setMessage(''); },
          style: ghostBtn,
        }, '清空'),
        message ? h('span', { style: { fontSize: '12px', opacity: 0.85, lineHeight: 1.5 } }, message) : null
      );

      const audioCard = audioUrl ? h('div', { key: 'audio', style: cardStyle },
        h('label', { style: labelStyle }, '生成结果'),
        h('audio', { controls: true, src: audioUrl, style: { width: '100%' } }),
        h('a', {
          href: audioUrl,
          download: 'voxcpm-' + Date.now() + '.wav',
          style: Object.assign({}, ghostBtn, { textAlign: 'center', textDecoration: 'none', display: 'inline-block' }),
        }, '下载 WAV')
      ) : null;

      const helpCard = h('details', { key: 'help', style: { fontSize: '12px', opacity: 0.8 } },
        h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '使用说明'),
        h('div', { style: { marginTop: '8px', lineHeight: 1.7 } },
          h('p', { style: { margin: '0 0 6px' } }, '1) 安装：编译 llama.cpp-omni 并编译出 voxcpm2 二进制（见面板「设置」提示）。'),
          h('p', { style: { margin: '0 0 6px' } }, '2) 下载 GGUF 权重：从 https://huggingface.co/DennisHuang648/VoxCPM2-GGUF 下载 VoxCPM2-BaseLM-Q8_0.gguf + VoxCPM2-Acoustic-F16.gguf 到同一目录。'),
          h('p', { style: { margin: '0 0 6px' } }, '3) 在面板「设置」里填 CLI 路径与模型目录，点「保存设置」，再点「重新检测」。'),
          h('p', { style: { margin: '0 0 6px' } }, '4) 音色设计：输入文本，可加 (风格) 前缀控制声音。'),
          h('p', { style: { margin: '0 0 6px' } }, '5) 克隆你的声音：切到「声音克隆」，选一段 5–30 秒干净人声；填精确转写可开启 Hi-Fi 最高保真。'),
          h('p', { style: { margin: 0 } }, '所有生成都在本机完成——不上传云端，无需 API Key。')
        )
      );

      const synthesisPane = h('div', { key: 'synth', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        textCard,
        tab === 'clone' ? refCard : null,
        advancedCard,
        actionRow,
        audioCard
      );

      const settingsPane = h('div', { key: 'set', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { style: cardStyle },
          h('label', { style: labelStyle }, 'voxcpm2 CLI 路径'),
          h('input', {
            className: 'vox-in', type: 'text', value: cliPath,
            onChange: function (e) { setCliPath(e.target.value); },
            placeholder: '例如 /usr/local/bin/voxcpm2', style: { width: '100%' },
          }),
          h('div', { style: hintStyle }, 'llama.cpp-omni 编译出的 voxcpm2 二进制路径（如 /usr/local/bin/voxcpm2）。')
        ),
        h('div', { style: cardStyle },
          h('label', { style: labelStyle }, 'GGUF 模型目录'),
          h('input', {
            className: 'vox-in', type: 'text', value: modelDir,
            onChange: function (e) { setModelDir(e.target.value); },
            placeholder: '例如 /Users/wind/.voxcpm/models', style: { width: '100%' },
          }),
          h('div', { style: hintStyle }, '放置 BaseLM 与 Acoustic GGUF 权重的目录。下载自 https://huggingface.co/DennisHuang648/VoxCPM2-GGUF')
        ),
        h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('div', { style: { flex: 1, minWidth: 200 } },
              h('label', { style: labelStyle }, 'BaseLM 文件名'),
              h('input', {
                className: 'vox-in', type: 'text', value: baseLmFile,
                onChange: function (e) { setBaseLmFile(e.target.value); },
                placeholder: 'VoxCPM2-BaseLM-Q8_0.gguf', style: { width: '100%' },
              })
            ),
            h('div', { style: { flex: 1, minWidth: 200 } },
              h('label', { style: labelStyle }, 'Acoustic 文件名'),
              h('input', {
                className: 'vox-in', type: 'text', value: acousticFile,
                onChange: function (e) { setAcousticFile(e.target.value); },
                placeholder: 'VoxCPM2-Acoustic-F16.gguf', style: { width: '100%' },
              })
            )
          ),
          h('div', { style: hintStyle }, 'BaseLM（推荐 Q8_0 量化）+ Acoustic 必须成对存在。默认各约 1.6 GB 与 1.7 GB。')
        ),
        h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', gap: '12px', alignItems: 'center' } },
            h('label', { style: labelStyle }, '设备：'),
            h('select', {
              className: 'vox-in', value: device,
              onChange: function (e) { setDevice(e.target.value); },
              style: { width: 150 },
            },
              h('option', { value: 'auto' }, '自动'),
              h('option', { value: 'cpu' }, 'CPU'),
              h('option', { value: 'metal' }, 'Metal（Apple Silicon）')
            ),
            h('label', { style: labelStyle }, '线程数：'),
            h('input', {
              className: 'vox-in', type: 'number', value: threads,
              onChange: function (e) { setThreads(e.target.value); },
              style: { width: 80 },
            })
          )
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('button', { onClick: saveSettings, disabled: saving, style: primaryBtn(saving) }, saving ? '保存中…' : '保存设置'),
          saveMsg ? h('span', { style: { fontSize: '12px', opacity: 0.85 } }, saveMsg) : null
        )
      );

      return h('div', {
        className: 'vox-panel',
        style: {
          display: 'flex', flexDirection: 'column', height: '100%',
          padding: '16px', boxSizing: 'border-box',
          color: 'inherit', overflow: 'auto', gap: '12px',
        },
      },
        inputResetStyle,
        h('div', {
          style: {
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            paddingBottom: '10px', borderBottom: '1px solid rgba(128,128,128,0.3)',
          },
        },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
            h('svg', { viewBox: '0 0 24 24', width: 22, height: 22, fill: '#a78bfa', 'aria-hidden': 'true' },
              h('path', { d: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z' })),
            h('h2', { style: { margin: 0, fontSize: '16px', fontWeight: 600 } }, 'VoxCPM 语音')
          ),
          h('button', {
            onClick: onClose, 'aria-label': '关闭面板', title: '关闭面板',
            style: { background: 'transparent', border: 'none', cursor: 'pointer', padding: '4px', color: 'inherit', fontSize: '16px' },
          }, '✕')
        ),
        statusBar,
        tabBar,
        tab === 'settings' ? settingsPane : synthesisPane,
        helpCard
      );
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', function () {
          return ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 100,
            label: 'VoxCPM 语音',
          }, VoxPanelIcon);
        });

        ctx.slots.inject('main', function () {
          return ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
          }, VoxPanel);
        });
      },
    };
  },
});
