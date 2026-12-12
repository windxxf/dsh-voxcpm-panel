window.__ModuleLoader__.load({
  id: 'dsh-voxcpm-panel',
  factory(require) {
    const React = require('react');
    const { useState, useCallback, useRef, useEffect } = React;
    const h = React.createElement;

    const ROUTE = '/api/voxcpm';
    const PANEL_ID = 'voxcpm-panel';

    // Built-in voice-style presets for the Voice Design tab. Each value is a
    // natural-language instruction that VoxCPM2 reads from the (style) prefix.
    const VOICE_PRESETS = [
      { label: '自定义 / 无', value: '' },
      { label: '伤心御姐', value: '成熟女性，低沉磁性，忧伤失落，语速偏慢' },
      { label: '磁性男声', value: '成熟男性，低沉浑厚，磁性沉稳，语速适中' },
      { label: '柔美女友', value: '年轻女性，温柔甜美，轻柔亲密，语速偏慢' },
      { label: '少女', value: '少女，清脆活泼，音调偏高，天真有朝气' },
      { label: '少男', value: '少年，清朗阳光，声线干净，略带稚气' },
      { label: '知性姐姐', value: '成熟女性，知性优雅，温和从容，吐字清晰' },
      { label: '播音主持', value: '专业播音员，字正腔圆，发音清晰，沉稳大气' },
      { label: '开心活泼', value: '年轻女性，欢快活泼，语调上扬，带着笑意' },
      { label: '温柔叙述', value: '成人，温和舒缓，语气平和，讲故事的感觉' },
      { label: '日式中文', value: '成年男性中低音，浑厚有磁性，略带粗粝的沙哑感，具有成熟男性的厚重共鸣。戏剧化咬字，发音有力度，语气鲜明，语速很慢。前半句一气呵成，字音清晰，衔接紧密，逐字拖长。前半句结束后，进行一次明显的短暂停顿，再进入后半句。后半句使用更坚定、更有力量的语气，重音突出，发音短促有力，最后一个字自然下沉并迅速收尾。节奏要求：前半句快速连贯，中间留白，后半句有力收束。避免慢速朗诵、连续拖音、平淡念稿和过度夸张的停顿。' },
      { label: '东北普通话', value: '东北口音，幽默爽朗，语速适中，带点东北味儿' },
      { label: '小萝莉', value: '幼童女声，音调高，软萌娇嗔，说话慢，天真烂漫' },
      { label: '广东普通话', value: '带轻微广东口音的普通话，亲切自然，语速舒缓' },
      { label: '台湾女生', value: '台湾腔，软糯甜美，句尾轻拖音，青春活泼' },
      { label: '霸道总裁', value: '成熟男性，低沉有力，语速慢，气场强，掷地有声' },
      { label: '台湾男生', value: '台湾腔男声，清朗温和，语调平稳，亲切自然' },
      { label: '四川普通话', value: '四川口音，幽默风趣，语速稍快，亲切接地气' },
      { label: '孙悟空', value: '猴赛雷，童声，活泼调皮，语速快，带点顽皮和傲气' },
    ];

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
      return fetch(ROUTE, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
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
      const [timesteps, setTimesteps] = useState(10);
      const [generating, setGenerating] = useState(false);
      const [message, setMessage] = useState('');
      const [audioUrl, setAudioUrl] = useState(null);
      const audioUrlRef = useRef(null);

      // settings form
      const [cliPath, setCliPath] = useState('');
      const [modelDir, setModelDir] = useState('');
      const [baseLmFile, setBaseLmFile] = useState('VoxCPM2-BaseLM-Q8_0.gguf');
      const [acousticFile, setAcousticFile] = useState('VoxCPM2-Acoustic-F16.gguf');
      const [device, setDevice] = useState('cpu');
      const [saving, setSaving] = useState(false);
      const [saveMsg, setSaveMsg] = useState('');

      // setup wizard state
      const [setupData, setSetupData] = useState(null);    // {ready, deps, missing, config}
      const [detecting, setDetecting] = useState(false);
      const [installState, setInstallState] = useState(null); // {status,currentStep,logs,error,progress,...}
      const [installing, setInstalling] = useState(false);
      const [installMsg, setInstallMsg] = useState('');

      const fileInputRef = useRef(null);
      const cancelRef = useRef(false);

      useEffect(function () {
        cancelRef.current = false;
        return function () {
          cancelRef.current = true;
          if (audioUrlRef.current) { try { URL.revokeObjectURL(audioUrlRef.current); } catch (e) {} }
        };
      }, []);

      // 只同步设置表单字段，不动 status。
      // 安装向导的 detect 返回 {ready,deps,missing,config}，只需更新配置表单；
      // 若用它覆盖 status 会丢掉 installed/version，导致状态栏误显示"未检测到 VoxCPM"。
      const applyConfig = useCallback(function (c) {
        if (!c) return;
        if (c.cliPath) setCliPath(c.cliPath);
        if (c.modelDir) setModelDir(c.modelDir);
        if (c.baseLmFile) setBaseLmFile(c.baseLmFile);
        if (c.acousticFile) setAcousticFile(c.acousticFile);
        if (c.device) setDevice(c.device === 'auto' ? 'cpu' : c.device);
      }, []);

      const applyStatus = useCallback(function (data) {
        setStatus(data);
        applyConfig(data && data.config);
      }, [applyConfig]);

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

      const runDetect = useCallback(async function () {
        setDetecting(true);
        setInstallMsg('');
        try {
          const response = await post({ action: 'detect' });
          const data = await response.json();
          if (!cancelRef.current) {
            setSetupData(data);
            if (data && data.config) applyConfig(data.config);
          }
        } catch (e) {
          if (!cancelRef.current) setInstallMsg('检测失败：' + String((e && e.message) || e));
        } finally {
          if (!cancelRef.current) setDetecting(false);
        }
      }, [applyConfig]);

      // Auto-detect the first time the wizard tab is opened.
      useEffect(function () {
        if (tab === 'setup' && !setupData && !detecting) runDetect();
      }, [tab, setupData, detecting, runDetect]);

      const startInstall = useCallback(async function (steps) {
        setInstalling(true);
        setInstallMsg('正在启动安装…');
        try {
          const response = await post({ action: 'installStart', steps: steps || [] });
          const data = await response.json();
          if (!cancelRef.current) {
            if (data && data.ok) {
              setInstallState(data.job);
              setInstallMsg('安装已在后台启动，正在执行…');
            } else {
              setInstallMsg('启动失败：' + ((data && data.error) || '未知错误'));
              setInstalling(false);
            }
          }
        } catch (e) {
          if (!cancelRef.current) {
            setInstallMsg('启动失败：' + String((e && e.message) || e));
            setInstalling(false);
          }
        }
      }, []);

      // Poll install progress while a job is running.
      useEffect(function () {
        if (!installing) return undefined;
        let alive = true;
        const tick = async function () {
          try {
            const response = await post({ action: 'installStatus' });
            const data = await response.json();
            if (!alive || cancelRef.current) return;
            setInstallState(data);
            if (data && (data.status === 'done' || data.status === 'failed')) {
              setInstalling(false);
              if (data.status === 'done') {
                // The Host has already persisted the full verified config.
                // Apply it here immediately so the Settings tab is filled in
                // and the status bar flips to "已就绪" without any manual step.
                if (data.result && data.result.config) {
                  applyConfig(data.result.config);
                }
                setInstallMsg('✓ 安装完成，配置已自动保存并填好，可直接生成语音。');
                refreshStatus();
                setSetupData(null); // force next wizard open to re-detect
              } else {
                setInstallMsg('✗ 安装失败：' + (data.error || '未知错误'));
              }
            }
          } catch (e) { /* transient: keep polling */ }
        };
        tick();
        const id = setInterval(tick, 1500);
        return function () { alive = false; clearInterval(id); };
      }, [installing, refreshStatus, applyConfig]);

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

      const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
            text: finalText,
            cfgValue: cfgValue,
            timesteps: timesteps,
          };
          if (tab === 'clone') {
            body.refAudioBase64 = refFile.base64;
            body.refAudioName = refFile.name;
            if (promptText.trim()) body.promptText = promptText.trim();
          }

          // Start a background job — the fetch returns immediately, so long
          // CPU inference no longer exceeds the browser/host connection lifetime.
          const startResp = await post(Object.assign({ action: 'generateStart' }, body));
          const startData = await startResp.json();
          if (!startResp.ok || !startData || !startData.ok) {
            throw new Error((startData && startData.error) || 'HTTP ' + startResp.status);
          }

          // Poll progress. Each poll is a short request.
          const started = Date.now();
          let job = null;
          for (;;) {
            if (cancelRef.current) return;
            await sleep(1500);
            const stResp = await post({ action: 'generateStatus' });
            job = await stResp.json();
            if (cancelRef.current) return;
            if (job.status === 'done') {
              const secs = Math.round((Date.now() - started) / 1000);
              setMessage('生成完成，正在取回音频…（用时 ' + secs + ' 秒）');
              break;
            }
            if (job.status === 'failed') {
              throw new Error(job.error || '生成失败');
            }
            const secs = Math.round((Date.now() - started) / 1000);
            setMessage('生成中… 已用时 ' + secs + ' 秒（文本越长越慢，请耐心等待）');
          }

          // Fetch the finished WAV as a short request.
          const resultResp = await post({ action: 'generateResult' });
          const ctype = resultResp.headers.get('content-type') || '';
          if (!resultResp.ok || ctype.indexOf('audio/') < 0) {
            let detail = 'HTTP ' + resultResp.status;
            try {
              const data = await resultResp.json();
              if (data && data.error) detail = data.error;
            } catch (e) {}
            throw new Error(detail);
          }
          const blob = await resultResp.blob();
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
      }, [text, style, tab, refFile, promptText, cfgValue, timesteps]);

      const saveSettings = useCallback(async function () {
        setSaving(true);
        setSaveMsg('保存中…');
        try {
          const config = {};
          if (cliPath.trim()) config.cliPath = cliPath.trim();
          if (modelDir.trim()) config.modelDir = modelDir.trim();
          if (baseLmFile.trim()) config.baseLmFile = baseLmFile.trim();
          if (acousticFile.trim()) config.acousticFile = acousticFile.trim();
          config.device = device;
          const response = await post({ action: 'saveConfig', config: config });
          const data = await response.json();
          setSaveMsg(data && data.ok ? '设置已保存。下次生成即生效。' : ('保存失败：' + ((data && data.error) || '未知错误')));
          if (data && data.config) applyStatus(Object.assign({}, status || {}, { config: data.config }));
        } catch (err) {
          setSaveMsg('保存失败：' + String((err && err.message) || err));
        } finally {
          setSaving(false);
        }
      }, [cliPath, modelDir, baseLmFile, acousticFile, device, status, applyStatus]);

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
        !checking && !installed ? h('button', {
          onClick: function () { setTab('setup'); },
          style: Object.assign({}, ghostBtn, { padding: '3px 8px', fontSize: '11px', borderColor: '#a78bfa', color: '#a78bfa' }),
        }, '打开安装向导') : null,
        !checking && !installed ? h('span', { style: { flex: '1 1 100%', fontSize: '11px', opacity: 0.75, lineHeight: 1.5 } },
          status && status.reason ? status.reason : '请用「安装向导」一键安装，或在「设置」手动确认路径。'
        ) : null
      );

      const TAB_LABELS = { design: '音色设计', clone: '声音克隆', setup: '安装向导', settings: '设置' };
      const tabBar = h('div', {
        key: 'tabs',
        style: { display: 'flex', gap: '4px', borderBottom: '1px solid rgba(128,128,128,0.3)', flexWrap: 'wrap' },
      }, ['design', 'clone', 'setup', 'settings'].map(function (k) {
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
        }, TAB_LABELS[k]);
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
        tab === 'design' ? h('div', { style: { display: 'flex', gap: '12px', alignItems: 'baseline', flexWrap: 'nowrap' } },
          h('label', { style: labelStyle }, '声音风格预设'),
          h('select', {
            className: 'vox-in', value: VOICE_PRESETS.some(function (p) { return p.value === style; }) ? style : '',
            onChange: function (e) { setStyle(e.target.value); },
            style: { minWidth: '150px', width: 'auto', flexShrink: 0 },
          }, VOICE_PRESETS.map(function (p) {
            return h('option', { key: p.label, value: p.value }, p.label);
          })),
          h('label', { style: Object.assign({}, labelStyle, { marginLeft: '12px', marginTop: 0, fontSize: '12px' }) }, '风格指令'),
          h('input', {
            className: 'vox-in', type: 'text', value: style,
            onChange: function (e) { setStyle(e.target.value); },
            placeholder: '(稍快，愉快的语气)', style: { flex: 1, minWidth: 0 },
          })
        ) : null
      );

      const refCard = h('div', { key: 'refCard', style: cardStyle },
        h('label', { style: labelStyle }, '参考音频（你的声音）'),
        h('input', { ref: fileInputRef, type: 'file', accept: 'audio/*,.wav,.flac,.mp3,.m4a,.mp4,.aac,.ogg', onChange: onPickFile, style: { fontSize: '12px' } }),
        h('div', { style: hintStyle }, 'WAV / M4A / MP3 / FLAC / AAC / OGG，5–30 秒，干净人声效果最好（非 WAV 会自动转码）。' + (refFile ? (' 已选：' + refFile.name) : '')),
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
          h('label', { style: { fontSize: '12px', opacity: 0.9 } }, '推理步数：' + timesteps),
          h('input', {
            type: 'range', min: '4', max: '30', step: '1', value: timesteps,
            onChange: function (e) { setTimesteps(Number(e.target.value)); },
            style: { flex: 1, accentColor: '#7c3aed' },
          })
        ),
        h('div', { style: hintStyle }, '步数越小越快：4 步约 20 秒，10 步约 40–60 秒（纯 CPU，短句）。')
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

      const synthesisPane = h('div', { key: 'synth', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        textCard,
        tab === 'clone' ? refCard : null,
        advancedCard,
        actionRow,
        audioCard
      );

      // ---- setup wizard pane ----
      const DEP_LABELS = {
        git: 'git（版本控制）',
        cmake: 'cmake（≥ 3.21，用于编译）',
        curl: 'curl（下载模型）',
        cli: 'voxcpm2-cli（推理程序）',
        baseLm: 'BaseLM GGUF（语言模型）',
        acoustic: 'Acoustic GGUF（声码器）',
      };
      const depRows = setupData && setupData.deps ? Object.keys(DEP_LABELS).map(function (k) {
        const d = setupData.deps[k] || {};
        const ok = !!d.ok;
        return h('div', {
          key: k,
          style: { display: 'flex', gap: '8px', alignItems: 'flex-start', padding: '4px 0', fontSize: '12px' },
        },
          h('span', { style: { color: ok ? '#2e7d32' : '#c62828', fontWeight: 700, width: '16px', flexShrink: 0 } }, ok ? '✓' : '✗'),
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontWeight: 600 } }, DEP_LABELS[k]),
            h('div', { style: { opacity: 0.65, fontSize: '11px', wordBreak: 'break-all', lineHeight: 1.5 } }, d.detail || '')
          )
        );
      }) : null;

      const missingSteps = setupData && setupData.missing ? (function () {
        const s = [];
        if (setupData.missing.indexOf('models') >= 0) s.push('models');
        if (setupData.missing.indexOf('cmake') >= 0) s.push('cmake');
        if (setupData.missing.indexOf('cli') >= 0) s.push('cli');
        return s;
      })() : [];

      const missingTooling = setupData && setupData.missing ? setupData.missing.filter(function (t) { return t === 'git' || t === 'cmake' || t === 'curl'; }) : [];
      const isWin = setupData && setupData.platform === 'win32';
      // Build a platform-aware message: name only the tools actually missing and
      // give the right install command (Windows pip fallback vs macOS brew).
      const needToolingText = (function () {
        if (!missingTooling.length) return '';
        const label = { git: 'git', cmake: 'cmake', curl: 'curl' };
        const names = missingTooling.map(function (t) { return label[t]; }).join(' / ');
        let hint = setupData.hints || '';
        if (isWin && missingTooling.indexOf('cmake') >= 0 && missingTooling.length === 1) {
          hint = '点击「一键安装缺失组件」可自动安装（通过 pip），或手动运行：pip install cmake';
        }
        return '缺少 ' + names + '：请先在本机安装它们。' + (hint ? '（' + hint + '）' : '') + ' 安装完成后回来点「重新检测」。';
      })();

      const progressCard = installState && installState.progress ? h('div', { key: 'progress', style: cardStyle },
        h('label', { style: labelStyle }, '下载进度'),
        h('div', { style: { fontSize: '12px', opacity: 0.85 } }, 'BaseLM GGUF：' + installState.progress.baseLm + '%'),
        h('div', { style: { height: '6px', borderRadius: '3px', background: 'rgba(128,128,128,0.2)', overflow: 'hidden' } },
          h('div', { style: { height: '100%', width: (installState.progress.baseLm || 0) + '%', background: '#7c3aed' } })),
        h('div', { style: { fontSize: '12px', opacity: 0.85, marginTop: '6px' } }, 'Acoustic GGUF：' + installState.progress.acoustic + '%'),
        h('div', { style: { height: '6px', borderRadius: '3px', background: 'rgba(128,128,128,0.2)', overflow: 'hidden' } },
          h('div', { style: { height: '100%', width: (installState.progress.acoustic || 0) + '%', background: '#7c3aed' } }))
      ) : null;

      const logCard = installState && installState.logs && installState.logs.length ? h('div', { key: 'logs', style: cardStyle },
        h('label', { style: labelStyle }, '安装日志' + (installState.currentStep ? (' · 当前：' + installState.currentStep) : '')),
        h('div', { style: hintStyle }, '提示：cmake 会自动安装到 ~/.voxcpm/tools，无需管理员权限。'),
        h('pre', {
          style: {
            margin: 0, maxHeight: '180px', overflow: 'auto', fontSize: '11px',
            lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-all', opacity: 0.8,
          },
        }, installState.logs.slice(-40).join('\n'))
      ) : null;

      const setupPane = h('div', { key: 'setup', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { style: cardStyle },
          h('div', { style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' } },
            h('label', { style: labelStyle, marginBottom: 0 }, '本机环境检测'),
            h('button', { onClick: runDetect, disabled: detecting, style: Object.assign({}, ghostBtn, { padding: '3px 8px', fontSize: '11px' }) }, detecting ? '检测中…' : '重新检测')
          ),
          setupData ? h('div', {},
            h('div', {
              style: {
                fontSize: '12px', fontWeight: 600,
                color: setupData.ready ? '#2e7d32' : '#c62828', marginBottom: '6px',
              },
            }, setupData.ready ? '✓ 全部就绪，可直接生成语音' : '✗ 尚缺组件，请用下方按钮安装'),
            depRows
          ) : h('div', { style: hintStyle }, '点「重新检测」查看 git / cmake / curl / CLI / 模型的安装状态。')
        ),
        needToolingText ? h('div', {
          style: {
            padding: '10px', borderRadius: '8px', fontSize: '12px', lineHeight: 1.6,
            background: 'rgba(198,40,40,0.08)', border: '1px solid rgba(198,40,40,0.35)',
          },
        }, needToolingText) : null,
        h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' } },
          h('button', {
            onClick: function () { startInstall(missingSteps.length ? missingSteps : ['models', 'cli']); },
            disabled: installing || !setupData,
            style: primaryBtn(installing || !setupData),
          }, installing ? '安装中…' : '一键安装缺失组件'),
          h('button', {
            onClick: function () { startInstall(['models']); },
            disabled: installing, style: ghostBtn,
          }, '下载/补全模型'),
          h('button', {
            onClick: function () { startInstall(['cmake']); },
            disabled: installing, style: ghostBtn,
          }, '安装 CMake'),
          h('button', {
            onClick: function () { startInstall(['cli']); },
            disabled: installing, style: ghostBtn,
          }, '编译 CLI')
        ),
        installMsg ? h('div', { style: { fontSize: '12px', opacity: 0.85, lineHeight: 1.5 } }, installMsg) : null,
        progressCard,
        logCard,
        h('div', { style: hintStyle },
          '说明：模型约 3.3 GB（BaseLM Q8_0 + Acoustic F16），从 Hugging Face 下载，支持断点续传；CLI 从 GitHub 拉取源码后用 cmake 编译。全程在本机执行，不消耗对话 token。'
        )
      );

      const settingsPane = h('div', { key: 'set', style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        h('div', { style: cardStyle },
          h('label', { style: labelStyle }, 'voxcpm2 CLI 路径'),
          h('input', {
            className: 'vox-in', type: 'text', value: cliPath,
            onChange: function (e) { setCliPath(e.target.value); },
            placeholder: '例如 ~/llama.cpp-omni/build/bin/voxcpm2-cli', style: { width: '100%' },
          }),
          h('div', { style: hintStyle }, 'llama.cpp-omni 编译出的 voxcpm2-cli 二进制路径。')
        ),
        h('div', { style: cardStyle },
          h('label', { style: labelStyle }, 'GGUF 模型目录'),
          h('input', {
            className: 'vox-in', type: 'text', value: modelDir,
            onChange: function (e) { setModelDir(e.target.value); },
            placeholder: '例如 ~/.voxcpm/models', style: { width: '100%' },
          }),
          h('div', { style: hintStyle }, '放置 BaseLM 与 Acoustic GGUF 权重的目录。')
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
          h('div', { style: hintStyle }, 'BaseLM（推荐 Q8_0 量化）+ Acoustic 必须成对存在，默认各约 1.6 GB 与 1.7 GB。')
        ),
        h('div', { style: cardStyle },
          h('label', { style: labelStyle }, '运行设备'),
          h('select', {
            className: 'vox-in', value: device,
            onChange: function (e) { setDevice(e.target.value); },
            style: { width: 200 },
          },
            h('option', { value: 'cpu' }, 'CPU（稳定，推荐）'),
            h('option', { value: 'metal' }, 'Metal（Apple Silicon）')
          ),
          h('div', { style: hintStyle }, 'Intel Mac 只能用 CPU；Metal 模式在 Intel Mac 上会崩溃，请勿选择。')
        ),
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('button', { onClick: saveSettings, disabled: saving, style: primaryBtn(saving) }, saving ? '保存中…' : '保存设置'),
          saveMsg ? h('span', { style: { fontSize: '12px', opacity: 0.85 } }, saveMsg) : null
        )
      );

      const helpCard = h('details', { key: 'help', style: { fontSize: '12px', opacity: 0.8 } },
        h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, '使用说明'),
        h('div', { style: { marginTop: '8px', lineHeight: 1.7 } },
          h('p', { style: { margin: '0 0 6px' } }, '1) 首次使用：打开「安装向导」→ 点「一键安装缺失组件」，自动下载模型并编译 CLI。'),
          h('p', { style: { margin: '0 0 6px' } }, '2) 完成后点「重新检测」，状态显示「已就绪」即可生成。'),
          h('p', { style: { margin: '0 0 6px' } }, '3) 音色设计：输入文本，可加 (风格) 前缀控制声音。'),
          h('p', { style: { margin: '0 0 6px' } }, '4) 克隆你的声音：切到「声音克隆」，选一段 5–30 秒干净人声；填精确转写可开启 Hi-Fi 最高保真。'),
          h('p', { style: { margin: 0 } }, '所有生成都在本机完成——不上传云端，无需 API Key，不消耗对话 token。')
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
        tab === 'setup' ? setupPane : (tab === 'settings' ? settingsPane : synthesisPane),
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
