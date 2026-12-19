(() => {
  const state = {
    settings: null,
    runtime: null,
    bili: {login: {state: 'idle'}, account: null, loggedIn: false, checked: false},
    busy: false,
    settingsReady: false,
  };

  const $ = id => document.getElementById(id);
  const bytes = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  };
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const browserLabels = {
    edge: 'Edge',
    chrome: 'Chrome',
    firefox: 'Firefox',
    brave: 'Brave',
    opera: 'Opera',
    vivaldi: 'Vivaldi',
    chromium: 'Chromium',
  };
  const phaseLabels = {
    download: '下载',
    verify: '校验',
    extract: '解包',
    install: '安装',
    ready: '完成',
  };
  const browserStatus = browser => browser
    ? `已启用：从 ${browserLabels[browser] || browser} 读取 Cookie`
    : '未启用，仅匿名解析';

  async function call(method, params = {}) {
    if (!window.Atoll?.call) throw Error('Atoll 页面桥不可用');
    return window.Atoll.call(method, params);
  }

  function error(message) {
    $('settings-error').textContent = message || '';
  }

  function status(id, message, isError = false) {
    const node = $(id);
    node.textContent = message || '';
    node.classList.toggle('error', isError);
  }

  function renderSettings() {
    const settings = state.settings || {};
    $('settings-download-dir').value = settings.downloadDir || '';
    $('filename-template').value = settings.filenameTemplate || 'title_quality';
    $('codec-preference').value = settings.codecPreference || 'compat';
    $('subfolder').value = settings.subfolder || 'none';
    $('save-cover').checked = settings.saveCover === true;
    $('embed-cover').checked = settings.embedCover === true;
    $('save-subs').checked = settings.saveSubs === true;
    $('save-danmaku').checked = settings.saveDanmaku === true;
    $('burn-danmaku').checked = settings.burnDanmaku === true;
    if (settings.burnDanmaku === true) $('save-danmaku').checked = true;
    $('sub-langs').value = settings.subLangs || 'zh_orig';
    $('proxy').value = settings.proxy || '';
    $('connections').value = String(settings.connections || 1);
    $('fragment-threads').value = String(settings.fragmentThreads || 1);
    const browser = settings.cookieBrowser || '';
    $('cookie-browser').value = browser;
    $('cookie-status').textContent = browserStatus(browser);
  }

  function renderRuntime() {
    const runtime = state.runtime;
    const installation = runtime?.installation || {};
    const running = installation.state === 'running';
    const statusValue = runtime?.state || 'invalid';
    $('settings-runtime-install').classList.toggle('hidden', running || !['missing', 'invalid'].includes(statusValue) || !runtime?.assetId);
    $('settings-runtime-install').disabled = running;
    $('settings-runtime-install').textContent = installation.state === 'error' ? '重试下载' : statusValue === 'invalid' ? '重新安装组件' : '下载组件';
    $('settings-runtime-progress').classList.toggle('hidden', !running);
    $('settings-runtime-error').textContent = running ? '' : statusValue === 'ready' ? '' : installation.error || runtime?.error || '';
    if (running) {
      const total = Number(installation.total) || Number(runtime?.compressedBytes) || 0;
      const received = Number(installation.received) || 0;
      const pct = Math.max(0, Math.min(100, Number(installation.percent) || 0));
      $('settings-runtime-progress-bar').style.width = `${pct}%`;
      $('settings-runtime-progress-text').textContent = `${phaseLabels[installation.phase] || installation.phase || '安装'} ${pct}% · ${bytes(received)} / ${bytes(total)}`;
    }
    if (statusValue === 'ready') {
      $('settings-runtime-detail').textContent = `ffmpeg ${runtime.version || ''} · 合并/转码已就绪`;
    } else if (statusValue === 'missing' || statusValue === 'invalid') {
      $('settings-runtime-detail').textContent = `首次下载 ${bytes(runtime.compressedBytes) || '未知大小'}，安装后约 ${bytes(runtime.installBytes) || '未知大小'}；下载前校验 SHA-256。`;
    } else if (statusValue === 'unavailable') {
      $('settings-runtime-detail').textContent = 'runtime 清单不可用，视频合并和转码不可用。';
    }
  }

  function renderBili() {
    const bili = state.bili || {};
    const login = bili.login || {state: 'idle'};
    const account = bili.account || login.account || null;
    const running = login.state === 'running' || login.state === 'starting';
    const wrap = $('bili-qr-wrap');
    const qr = $('bili-qr');
    wrap.classList.toggle('hidden', !running);
    if (running && login.png) {
      qr.src = `data:image/png;base64,${login.png}`;
      qr.classList.remove('hidden');
    } else {
      qr.classList.add('hidden');
      qr.removeAttribute('src');
    }
    if (running) {
      $('bili-qr-hint').textContent = !login.png
        ? '正在生成二维码…'
        : login.status === 'scanned' ? '已扫码，请在手机上确认' : '请用 B 站 App 扫码';
    }
    let text = '未登录';
    if (running) text = '扫码登录中…';
    else if (login.state === 'success' || bili.loggedIn) {
      text = account
        ? `已登录：${account.name || 'B 站账号'}${account.vip ? `（${account.vip_label || '大会员'}）` : ''}`
        : '已登录';
    } else if (login.state === 'error') text = login.error || login.message || '登录失败';
    $('bili-status-text').textContent = text;
    $('bili-error').textContent = login.state === 'error' ? (login.error || login.message || '') : '';
    $('bili-login').classList.toggle('hidden', running);
    $('bili-login').textContent = bili.loggedIn ? '重新扫码' : '扫码登录';
    $('bili-logout').classList.toggle('hidden', running || !(bili.loggedIn || login.state === 'success'));
  }

  function render() {
    $('settings-state').textContent = state.busy ? '保存中' : '就绪';
    renderRuntime();
    renderBili();
  }

  async function refresh() {
    const view = await call('linkdown.view');
    state.settings = view.settings || {};
    try {
      state.runtime = await call('linkdown.runtimeStatus');
    } catch (reason) {
      state.runtime = {state: 'unavailable', error: reason.message || 'runtime 状态读取失败', installation: {state: 'idle'}};
    }
    try {
      state.bili.login = await call('linkdown.biliLoginStatus');
      if (state.bili.login?.state === 'success' && state.bili.login.account) {
        state.bili.account = state.bili.login.account;
        state.bili.loggedIn = true;
      }
    } catch {}
    if (!state.bili.checked) {
      try {
        const account = await call('linkdown.biliStatus');
        state.bili.account = account.account || state.bili.account;
        state.bili.loggedIn = account.loggedIn === true;
      } catch {}
      state.bili.checked = true;
    }
    if (!state.settingsReady) {
      renderSettings();
      state.settingsReady = true;
    }
    render();
  }

  let polling = null;
  function poll() {
    clearTimeout(polling);
    polling = setTimeout(async () => {
      try {
        await refresh();
      } catch (reason) {
        error(reason.message);
      }
      if (state.runtime?.installation?.state === 'running'
        || state.bili.login?.state === 'running' || state.bili.login?.state === 'starting') poll();
    }, 1200);
  }

  async function chooseDir() {
    error('');
    try {
      await call('linkdown.chooseFolder');
      for (let i = 0; i < 120; i += 1) {
        await sleep(500);
        const view = await call('linkdown.view');
        if (!view.dialog?.pending) {
          state.settings = view.settings || {};
          $('settings-download-dir').value = state.settings.downloadDir || '';
          return;
        }
      }
      throw Error('文件夹选择超时');
    } catch (reason) {
      error(reason.message);
    }
  }

  async function saveGeneral() {
    if (state.busy) return;
    state.busy = true;
    render();
    error('');
    status('settings-general-status', '保存中…');
    try {
      const view = await call('linkdown.saveSettings', {
        downloadDir: $('settings-download-dir').value,
        filenameTemplate: $('filename-template').value,
        codecPreference: $('codec-preference').value,
        subfolder: $('subfolder').value,
        saveCover: $('save-cover').checked,
        embedCover: $('embed-cover').checked,
        saveSubs: $('save-subs').checked,
        saveDanmaku: $('save-danmaku').checked,
        burnDanmaku: $('burn-danmaku').checked,
        subLangs: $('sub-langs').value,
      });
      state.settings = view.settings || {};
      $('settings-download-dir').value = state.settings.downloadDir || '';
      status('settings-general-status', '已保存');
      setTimeout(() => status('settings-general-status', ''), 2000);
    } catch (reason) {
      status('settings-general-status', reason.message || '保存失败', true);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function saveAdvanced() {
    if (state.busy) return;
    state.busy = true;
    render();
    error('');
    status('settings-advanced-status', '保存中…');
    try {
      const view = await call('linkdown.saveSettings', {
        proxy: $('proxy').value,
        connections: Number($('connections').value),
        fragmentThreads: Number($('fragment-threads').value),
      });
      state.settings = view.settings || {};
      $('proxy').value = state.settings.proxy || '';
      $('connections').value = String(state.settings.connections || 1);
      $('fragment-threads').value = String(state.settings.fragmentThreads || 1);
      status('settings-advanced-status', '已保存');
      setTimeout(() => status('settings-advanced-status', ''), 2000);
    } catch (reason) {
      status('settings-advanced-status', reason.message || '保存失败', true);
    } finally {
      state.busy = false;
      render();
    }
  }

  async function saveCookie() {
    error('');
    try {
      const view = await call('linkdown.setCookieBrowser', {browser: $('cookie-browser').value});
      state.settings = view.settings || {};
      const browser = state.settings.cookieBrowser || '';
      $('cookie-browser').value = browser;
      $('cookie-status').textContent = browserStatus(browser);
    } catch (reason) {
      error(reason.message);
    }
  }

  async function startBiliLogin() {
    error('');
    try {
      state.bili.login = await call('linkdown.biliLoginStart');
      renderBili();
      poll();
    } catch (reason) {
      error(reason.message);
    }
  }

  async function logoutBili() {
    error('');
    try {
      state.bili.login = await call('linkdown.biliLogout');
      state.bili.account = null;
      state.bili.loggedIn = false;
      state.bili.checked = true;
      renderBili();
    } catch (reason) {
      error(reason.message);
    }
  }

  async function cancelBiliLogin() {
    error('');
    try {
      state.bili.login = await call('linkdown.biliLoginCancel');
      renderBili();
    } catch (reason) {
      error(reason.message);
    }
  }

  async function installRuntime() {
    const runtime = state.runtime;
    if (!runtime?.assetId) return;
    const size = bytes(runtime.compressedBytes) || '未知大小';
    if (!window.confirm(`下载 ffmpeg runtime？\n约 ${size}，来源为 GitHub Release。下载前会校验 SHA-256。`)) return;
    error('');
    try {
      const result = await call('linkdown.runtimeInstall');
      if (result?.status) state.runtime = result.status;
      renderRuntime();
      poll();
    } catch (reason) {
      error(reason.message);
    }
  }

  function open() {
    $('main-view').classList.add('hidden');
    $('settings-view').classList.remove('hidden');
    state.settingsReady = false;
    state.bili.checked = false;
    window.scrollTo(0, 0);
    refresh().then(() => poll()).catch(reason => error(reason.message));
  }

  async function close() {
    clearTimeout(polling);
    polling = null;
    if (state.bili.login?.state === 'running' || state.bili.login?.state === 'starting') {
      try {
        state.bili.login = await call('linkdown.biliLoginCancel');
        renderBili();
      } catch {}
    }
    $('settings-view').classList.add('hidden');
    $('main-view').classList.remove('hidden');
    window.scrollTo(0, 0);
    window.dispatchEvent(new CustomEvent('linkdown:settings-changed'));
  }

  $('settings-back').onclick = close;
  $('choose-dir').onclick = chooseDir;
  $('save-general').onclick = saveGeneral;
  $('save-advanced').onclick = saveAdvanced;
  $('cookie-save').onclick = saveCookie;
  $('bili-login').onclick = startBiliLogin;
  $('bili-logout').onclick = logoutBili;
  $('bili-qr-cancel').onclick = cancelBiliLogin;
  $('settings-runtime-install').onclick = installRuntime;
  $('burn-danmaku').onchange = () => {
    if ($('burn-danmaku').checked) $('save-danmaku').checked = true;
  };
  $('save-danmaku').onchange = () => {
    if (!$('save-danmaku').checked) $('burn-danmaku').checked = false;
  };

  window.LinkdownSettings = Object.freeze({open, close, refresh});
})();
