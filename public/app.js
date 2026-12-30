(function () {
  'use strict';

  var CHUNK_SIZE = 64 * 1024;
  var BUFFER_HIGH = 4 * 1024 * 1024;
  var BUFFER_LOW = 1024 * 1024;
  var TEST_SIZE = 4 * 1024 * 1024;

  function $(id) { return document.getElementById(id); }

  var els = {
    themeBtn: $('themeBtn'),
    statusDot: $('statusDot'),
    statusText: $('statusText'),
    pathText: $('pathText'),
    rttText: $('rttText'),
    turnText: $('turnText'),
    createBtn: $('createBtn'),
    joinBtn: $('joinBtn'),
    roomInput: $('roomInput'),
    shareArea: $('shareArea'),
    roomCodeText: $('roomCodeText'),
    shareLink: $('shareLink'),
    copyLinkBtn: $('copyLinkBtn'),
    leaveBtn: $('leaveBtn'),
    qrCanvas: $('qrCanvas'),
    fileInput: $('fileInput'),
    imageInput: $('imageInput'),
    attachBtn: $('attachBtn'),
    attachSheet: $('attachSheet'),
    sheetMask: $('sheetMask'),
    chooseImageBtn: $('chooseImageBtn'),
    chooseFileBtn: $('chooseFileBtn'),
    sheetCancelBtn: $('sheetCancelBtn'),
    selectedList: $('selectedList'),
    selectedTray: $('selectedTray'),
    sendFilesBtn: $('sendFilesBtn'),
    speedTestBtn: $('speedTestBtn'),
    cancelBtn: $('cancelBtn'),
    progressBar: $('progressBar'),
    progressText: $('progressText'),
    textInput: $('textInput'),
    sendTextBtn: $('sendTextBtn'),
    messages: $('messages')
  };

  var state = {
    room: '',
    role: '',
    ws: null,
    pc: null,
    dc: null,
    peerPresent: false,
    connected: false,
    iceServers: null,
    turnConfigured: false,
    pendingCandidates: [],
    remoteDescriptionSet: false,
    selectedFiles: [],
    sending: false,
    cancelRequested: false,
    receiving: null,
    activeFileMsg: null,
    pendingAcks: {},
    disconnectNoticeShown: false,
    heartbeatTimer: null,
    lastPeerSeen: 0,
    iceDisconnectTimer: null,
    statsTimer: null,
    wakeLock: null,
    intentionalLeave: false,
    transferStartedAt: 0,
    lastProgressAt: 0
  };

  function setStatus(text, kind) {
    els.statusText.textContent = text;
    els.statusDot.className = 'dot' + (kind ? ' ' + kind : '');
  }

  function setProgress(done, total, label) {
    var percent = total > 0 ? Math.min(100, Math.round(done * 100 / total)) : 100;
    els.progressBar.style.width = percent + '%';
    if (label) els.progressText.textContent = label;
    if (state.activeFileMsg) {
      state.activeFileMsg.bar.style.width = percent + '%';
      if (label) state.activeFileMsg.status.textContent = label;
    }
  }

  function formatBytes(bytes) {
    if (!isFinite(bytes) || bytes < 0) return '-';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(2) + ' MB';
    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }

  function formatSpeed(bytesPerSecond) {
    if (!isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '-';
    return formatBytes(bytesPerSecond) + '/s';
  }

  function formatEta(seconds) {
    if (!isFinite(seconds) || seconds < 0) return '';
    if (seconds < 60) return '，约剩 ' + Math.ceil(seconds) + ' 秒';
    return '，约剩 ' + Math.ceil(seconds / 60) + ' 分钟';
  }

  function normalizeRoom(value) {
    return String(value || '').toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 16);
  }

  function randomRoom() {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    var out = '';
    var values = null;
    try {
      values = new Uint32Array(8);
      window.crypto.getRandomValues(values);
    } catch (e) {
      values = null;
    }
    for (var i = 0; i < 8; i++) {
      var n = values ? values[i] : Math.floor(Math.random() * 4294967296);
      out += alphabet.charAt(n % alphabet.length);
    }
    return out;
  }

  function makeId() {
    return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function updateButtons() {
    var canSend = state.connected && state.dc && state.dc.readyState === 'open' && !state.sending;
    els.sendFilesBtn.disabled = !(canSend && state.selectedFiles.length > 0);
    els.speedTestBtn.disabled = !canSend;
    els.sendTextBtn.disabled = !(state.connected && state.dc && state.dc.readyState === 'open');
    els.cancelBtn.hidden = !state.sending;
    els.createBtn.disabled = !!state.room;
    els.joinBtn.disabled = !!state.room;
    els.roomInput.disabled = !!state.room;
  }

  function copyText(text, input, label, button) {
    label = label || '链接';
    function done() {
      setStatus(label + '已复制', state.connected ? 'ok' : 'wait');
      if (button) {
        var oldText = button.textContent;
        button.textContent = '已复制';
        window.setTimeout(function () { button.textContent = oldText; }, 1500);
      }
    }
    function fallback() {
      var target = input;
      var temporary = null;
      if (!target) {
        temporary = document.createElement('textarea');
        temporary.value = text;
        temporary.setAttribute('readonly', 'readonly');
        temporary.style.position = 'fixed';
        temporary.style.left = '-9999px';
        temporary.style.top = '0';
        document.body.appendChild(temporary);
        target = temporary;
      }
      target.focus();
      target.select();
      try {
        target.setSelectionRange(0, target.value.length);
      } catch (e) {}
      var copied = false;
      try { copied = document.execCommand('copy'); } catch (e2) {}
      if (temporary && temporary.parentNode) temporary.parentNode.removeChild(temporary);
      if (copied) {
        done();
        return;
      }
      setStatus('复制失败，请长按' + label + '手动复制', 'wait');
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, fallback);
    } else {
      fallback();
    }
  }

  function drawQr(text) {
    var canvas = els.qrCanvas;
    if (!canvas || !canvas.getContext || typeof QRCode === 'undefined') return;
    try {
      var qr = new QRCode(0, QRErrorCorrectLevel.M);
      qr.addData(text);
      qr.make();
      var count = qr.getModuleCount();
      var quiet = 2;
      var size = canvas.width;
      var cell = Math.floor(size / (count + quiet * 2));
      var drawn = cell * (count + quiet * 2);
      var offset = Math.floor((size - drawn) / 2);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      ctx.fillStyle = '#111111';
      for (var row = 0; row < count; row++) {
        for (var col = 0; col < count; col++) {
          if (qr.isDark(row, col)) {
            ctx.fillRect(offset + (col + quiet) * cell, offset + (row + quiet) * cell, cell, cell);
          }
        }
      }
    } catch (e) {
      // The room code and link still work if QR generation fails.
    }
  }

  function showShare() {
    var link = window.location.origin + window.location.pathname + '?room=' + encodeURIComponent(state.room);
    els.shareArea.hidden = false;
    els.roomCodeText.textContent = state.room;
    els.shareLink.value = link;
    drawQr(link);
    try {
      window.history.replaceState(null, '', '?room=' + encodeURIComponent(state.room));
    } catch (e) {}
  }

  function requestWakeLock() {
    try {
      if (navigator.wakeLock && navigator.wakeLock.request && !state.wakeLock) {
        navigator.wakeLock.request('screen').then(function (lock) {
          state.wakeLock = lock;
          lock.addEventListener('release', function () { state.wakeLock = null; });
        }, function () {});
      }
    } catch (e) {}
  }

  function fetchIceServers() {
    return new Promise(function (resolve) {
      var fallback = [
        { urls: ['stun:stun.cloudflare.com:3478'] },
        { urls: ['stun:stun.l.google.com:19302'] }
      ];
      var xhr = new XMLHttpRequest();
      xhr.open('GET', '/api/ice', true);
      xhr.timeout = 8000;
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        try {
          var data = JSON.parse(xhr.responseText || '{}');
          state.turnConfigured = !!data.turnConfigured && !data.turnError;
          els.turnText.textContent = data.turnError ? '配置错误' : (state.turnConfigured ? '已配置' : '未配置');
          resolve(data.iceServers && data.iceServers.length ? data.iceServers : fallback);
        } catch (e) {
          els.turnText.textContent = '未知';
          resolve(fallback);
        }
      };
      xhr.onerror = xhr.ontimeout = function () {
        els.turnText.textContent = '未知';
        resolve(fallback);
      };
      xhr.send();
    });
  }

  function sendSignal(data) {
    if (state.ws && state.ws.readyState === 1) {
      state.ws.send(JSON.stringify({ type: 'signal', data: data }));
    }
  }

  function closePeerConnection() {
    if (state.statsTimer) {
      window.clearInterval(state.statsTimer);
      state.statsTimer = null;
    }
    if (state.heartbeatTimer) {
      window.clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = null;
    }
    if (state.iceDisconnectTimer) {
      window.clearTimeout(state.iceDisconnectTimer);
      state.iceDisconnectTimer = null;
    }
    if (state.dc) {
      try { state.dc.close(); } catch (e) {}
      state.dc = null;
    }
    if (state.pc) {
      try { state.pc.close(); } catch (e) {}
      state.pc = null;
    }
    state.connected = false;
    state.remoteDescriptionSet = false;
    state.pendingCandidates = [];
    els.pathText.textContent = state.room ? '等待连接' : '未连接';
    els.rttText.textContent = '-';
    updateButtons();
  }

  function leaveRoom(silent) {
    state.intentionalLeave = true;
    closePeerConnection();
    if (state.ws) {
      try { state.ws.close(); } catch (e) {}
      state.ws = null;
    }
    state.room = '';
    state.role = '';
    state.peerPresent = false;
    state.receiving = null;
    els.shareArea.hidden = true;
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}
    if (!silent) setStatus('已离开房间', '');
    updateButtons();
  }

  function candidateTypeLabel(localType, remoteType, protocol) {
    var label;
    if (localType === 'relay' || remoteType === 'relay') label = 'TURN 中继';
    else if (localType === 'host' || remoteType === 'host') label = '直连（本地候选）';
    else if (localType || remoteType) label = '公网直连';
    else label = '已连接';
    if (protocol) label += ' · ' + String(protocol).toUpperCase();
    return label;
  }

  function updatePathStats() {
    if (!state.pc || !state.pc.getStats) return;
    state.pc.getStats().then(function (stats) {
      var reports = {};
      var selectedPair = null;
      var transportPairId = null;

      stats.forEach(function (report) {
        reports[report.id] = report;
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          transportPairId = report.selectedCandidatePairId;
        }
        if (report.type === 'candidate-pair' && (report.selected || (report.nominated && report.state === 'succeeded'))) {
          selectedPair = report;
        }
      });

      if (transportPairId && reports[transportPairId]) selectedPair = reports[transportPairId];
      if (!selectedPair) return;

      var local = reports[selectedPair.localCandidateId] || {};
      var remote = reports[selectedPair.remoteCandidateId] || {};
      els.pathText.textContent = candidateTypeLabel(local.candidateType, remote.candidateType, local.protocol || remote.protocol);
      if (typeof selectedPair.currentRoundTripTime === 'number') {
        els.rttText.textContent = Math.round(selectedPair.currentRoundTripTime * 1000) + ' ms';
      }
    }, function () {});
  }

  function startStats() {
    updatePathStats();
    if (state.statsTimer) window.clearInterval(state.statsTimer);
    state.statsTimer = window.setInterval(updatePathStats, 2000);
  }

  function addSystemMessage(text) {
    var empty = document.getElementById('chatEmpty');
    if (empty && empty.parentNode) empty.parentNode.removeChild(empty);
    var row = document.createElement('div');
    row.className = 'system-msg';
    var span = document.createElement('span');
    span.textContent = text;
    row.appendChild(span);
    els.messages.appendChild(row);
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function markDisconnected(text) {
    state.connected = false;
    if (!state.disconnectNoticeShown) {
      state.disconnectNoticeShown = true;
      addSystemMessage(text || '连接已断开');
    }
    setStatus('连接已断开，等待对方恢复或重新进入', 'bad');
    updateButtons();
  }

  function markReconnected() {
    if (!state.disconnectNoticeShown) return;
    state.disconnectNoticeShown = false;
    state.connected = true;
    addSystemMessage('已恢复连接');
    setStatus('已连接，可以发送文件', 'ok');
    updateButtons();
  }

  function startHeartbeat() {
    state.lastPeerSeen = Date.now();
    if (state.heartbeatTimer) window.clearInterval(state.heartbeatTimer);
    state.heartbeatTimer = window.setInterval(function () {
      if (!state.dc || state.dc.readyState !== 'open') return;
      try { state.dc.send(JSON.stringify({ type: 'ping', t: Date.now() })); } catch (e) {}
      if (state.lastPeerSeen && Date.now() - state.lastPeerSeen > 14000) {
        markDisconnected('连接已断开（对方无响应）');
      }
    }, 4000);
  }

  function addMessage(text, mine) {
    var empty = document.getElementById('chatEmpty');
    if (empty && empty.parentNode) empty.parentNode.removeChild(empty);

    var row = document.createElement('div');
    row.className = 'msg-row ' + (mine ? 'mine' : 'theirs');

    var avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.textContent = mine ? '我' : '对方';

    var main = document.createElement('div');
    main.className = 'msg-main';

    var now = new Date();
    var hour = now.getHours();
    var minute = now.getMinutes();
    var meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = (mine ? '我' : '对方') + ' · ' +
      (hour < 10 ? '0' : '') + hour + ':' + (minute < 10 ? '0' : '') + minute;

    var line = document.createElement('div');
    line.className = 'msg-line';

    var bubble = document.createElement('div');
    bubble.className = 'msg-bubble';
    bubble.textContent = text;

    var copyBtn = document.createElement('button');
    copyBtn.className = 'msg-copy';
    copyBtn.type = 'button';
    copyBtn.textContent = '复制';
    copyBtn.setAttribute('aria-label', '复制这条文字');
    copyBtn.addEventListener('click', function () {
      copyText(text, null, '文字', copyBtn);
    });

    if (mine) {
      line.appendChild(copyBtn);
      line.appendChild(bubble);
    } else {
      line.appendChild(bubble);
      line.appendChild(copyBtn);
    }
    main.appendChild(meta);
    main.appendChild(line);

    if (mine) {
      row.appendChild(main);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(main);
    }
    els.messages.appendChild(row);
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function fileExt(name) {
    var match = String(name || '').match(/\.([A-Za-z0-9]{1,8})$/);
    return match ? match[1].toUpperCase() : '文件';
  }

  function mediaKind(name, mime) {
    mime = String(mime || '').toLowerCase();
    if (mime.indexOf('image/') === 0) return 'image';
    if (mime.indexOf('video/') === 0) return 'video';
    if (/\.(jpg|jpeg|png|gif|webp|bmp|svg|avif)$/i.test(name || '')) return 'image';
    if (/\.(mp4|webm|mov|m4v|3gp)$/i.test(name || '')) return 'video';
    return '';
  }

  function setMediaPreview(msg, name, size, mime, url) {
    if (!msg || !url || msg.previewSet) return;
    var kind = mediaKind(name, mime);
    if (!kind) return;
    var limit = kind === 'image' ? 20 * 1024 * 1024 : 100 * 1024 * 1024;
    if (size > limit) {
      var note = document.createElement('div');
      note.className = 'media-note';
      note.textContent = (kind === 'image' ? '图片' : '视频') + '较大，不直接预览，点文件卡片保存后查看';
      msg.main.insertBefore(note, msg.card);
      msg.previewSet = true;
      return;
    }
    var el = document.createElement(kind === 'image' ? 'img' : 'video');
    el.className = 'media-preview';
    el.src = url;
    if (kind === 'image') {
      el.alt = name;
    } else {
      el.controls = true;
      el.preload = 'metadata';
      el.setAttribute('playsinline', 'playsinline');
      el.addEventListener('loadedmetadata', function () {
        if (el.duration && el.duration > 600) {
          var note2 = document.createElement('div');
          note2.className = 'media-note';
          note2.textContent = '视频超过 10 分钟，不直接预览，点文件卡片保存后查看';
          if (el.parentNode) el.parentNode.replaceChild(note2, el);
        }
      });
    }
    msg.main.insertBefore(el, msg.card);
    msg.previewSet = true;
    els.messages.scrollTop = els.messages.scrollHeight;
  }

  function addFileMessage(name, size, mine, mime, previewUrl) {
    var empty = document.getElementById('chatEmpty');
    if (empty && empty.parentNode) empty.parentNode.removeChild(empty);

    var row = document.createElement('div');
    row.className = 'msg-row ' + (mine ? 'mine' : 'theirs');
    var avatar = document.createElement('div');
    avatar.className = 'msg-avatar';
    avatar.textContent = mine ? '我' : '对方';
    var main = document.createElement('div');
    main.className = 'msg-main';
    var now = new Date();
    var meta = document.createElement('div');
    meta.className = 'msg-meta';
    meta.textContent = (mine ? '我' : '对方') + ' · ' +
      (now.getHours() < 10 ? '0' : '') + now.getHours() + ':' +
      (now.getMinutes() < 10 ? '0' : '') + now.getMinutes();

    var card = document.createElement(mine ? 'div' : 'a');
    card.className = 'file-card';
    if (!mine) {
      card.href = '#';
      card.addEventListener('click', function (event) {
        if (!card.getAttribute('data-ready')) event.preventDefault();
      });
    }
    var cardMain = document.createElement('div');
    cardMain.className = 'file-card-main';
    var title = document.createElement('div');
    title.className = 'file-card-name';
    title.textContent = name;
    var info = document.createElement('div');
    info.className = 'file-card-meta';
    info.textContent = formatBytes(size);
    var status = document.createElement('div');
    status.className = 'file-card-status';
    status.textContent = mine ? '准备发送' : '正在接收';
    var progress = document.createElement('div');
    progress.className = 'file-card-progress';
    var bar = document.createElement('div');
    bar.className = 'file-card-progress-bar';
    progress.appendChild(bar);
    cardMain.appendChild(title);
    cardMain.appendChild(info);
    cardMain.appendChild(status);
    cardMain.appendChild(progress);
    var icon = document.createElement('div');
    icon.className = 'file-card-icon';
    icon.textContent = fileExt(name);
    card.appendChild(cardMain);
    card.appendChild(icon);
    main.appendChild(meta);
    main.appendChild(card);
    if (mine) {
      row.appendChild(main);
      row.appendChild(avatar);
    } else {
      row.appendChild(avatar);
      row.appendChild(main);
    }
    els.messages.appendChild(row);
    els.messages.scrollTop = els.messages.scrollHeight;
    var msg = { card: card, status: status, bar: bar, progress: progress, main: main, previewSet: false };
    if (previewUrl) setMediaPreview(msg, name, size, mime, previewUrl);
    return msg;
  }

  function sendControl(data) {
    if (state.dc && state.dc.readyState === 'open') {
      state.dc.send(JSON.stringify(data));
      return true;
    }
    return false;
  }

  function progressLabel(prefix, done, total, startedAt) {
    var elapsed = Math.max(0.001, (Date.now() - startedAt) / 1000);
    var speed = done / elapsed;
    var percent = total > 0 ? Math.floor(done * 100 / total) : 0;
    var eta = speed > 0 && done < total ? (total - done) / speed : 0;
    return prefix + ' ' + percent + '% · ' + formatBytes(done) + ' / ' + formatBytes(total) +
      ' · ' + formatSpeed(speed) + formatEta(eta);
  }

  function maybeUpdateProgress(prefix, done, total, startedAt, force) {
    var now = Date.now();
    if (!force && now - state.lastProgressAt < 200) return;
    state.lastProgressAt = now;
    setProgress(done, total, progressLabel(prefix, done, total, startedAt));
  }

  function waitForAck(id, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        delete state.pendingAcks[id];
        reject(new Error('等待对方接收确认超时'));
      }, timeoutMs || 30000);
      state.pendingAcks[id] = function (data) {
        window.clearTimeout(timer);
        delete state.pendingAcks[id];
        resolve(data);
      };
    });
  }

  function effectiveSent(queued) {
    var buffered = state.dc ? Number(state.dc.bufferedAmount || 0) : 0;
    return Math.max(0, queued - buffered);
  }

  function handleControl(data) {
    if (!data || !data.type) return;
    state.lastPeerSeen = Date.now();
    if (data.type === 'ping') {
      sendControl({ type: 'pong', t: data.t });
      return;
    }
    if (data.type === 'pong') {
      markReconnected();
      return;
    }

    if (data.type === 'text') {
      addMessage(String(data.text || ''), false);
      setStatus('收到对方的文字', 'ok');
      return;
    }

    if (data.type === 'file-start') {
      state.receiving = {
        kind: 'file',
        id: data.id,
        name: String(data.name || '未命名文件'),
        size: Number(data.size || 0),
        mime: String(data.mime || 'application/octet-stream'),
        chunks: [],
        received: 0,
        startedAt: Date.now(),
        msg: addFileMessage(String(data.name || '未命名文件'), Number(data.size || 0), false, String(data.mime || ''), null)
      };
      state.activeFileMsg = state.receiving.msg;
      setStatus('正在接收：' + state.receiving.name, 'wait');
      setProgress(0, state.receiving.size, '准备接收 ' + state.receiving.name);
      return;
    }

    if (data.type === 'test-start') {
      state.receiving = {
        kind: 'test',
        id: data.id,
        name: '测速数据',
        size: Number(data.size || TEST_SIZE),
        mime: 'application/octet-stream',
        chunks: null,
        received: 0,
        startedAt: Date.now()
      };
      setStatus('正在进行 4 MB 测速', 'wait');
      setProgress(0, state.receiving.size, '测速准备中');
      return;
    }

    if (data.type === 'file-cancel' || data.type === 'test-cancel') {
      if (state.receiving && state.receiving.id === data.id) {
        if (state.receiving.msg) state.receiving.msg.status.textContent = '对方已取消';
        state.activeFileMsg = null;
        setStatus('对方取消了传输', 'bad');
        setProgress(0, 1, '传输已取消');
        state.receiving = null;
      }
      return;
    }

    if (data.type === 'file-end') {
      var receiving = state.receiving;
      if (!receiving || receiving.id !== data.id) return;
      var elapsed = Date.now() - receiving.startedAt;
      var blob = new Blob(receiving.chunks, { type: receiving.mime });
      var url = window.URL.createObjectURL(blob);
      if (receiving.msg) {
        receiving.msg.card.href = url;
        receiving.msg.card.download = receiving.name;
        receiving.msg.card.setAttribute('data-ready', '1');
        receiving.msg.bar.style.width = '100%';
        receiving.msg.status.textContent = '已接收，点击保存 · 用时 ' + (elapsed / 1000).toFixed(1) + ' 秒';
        setMediaPreview(receiving.msg, receiving.name, receiving.size, receiving.mime, url);
      }
      state.activeFileMsg = null;
      setProgress(receiving.size, receiving.size,
        '接收完成：' + receiving.name + ' · 平均 ' + formatSpeed(receiving.size / Math.max(0.001, elapsed / 1000)));
      setStatus('文件接收完成，点击文件卡片保存', 'ok');
      sendControl({ type: 'file-received', id: receiving.id, name: receiving.name, size: receiving.size, elapsedMs: elapsed });
      state.receiving = null;
      updatePathStats();
      return;
    }

    if (data.type === 'test-end') {
      var test = state.receiving;
      if (!test || test.id !== data.id) return;
      var testElapsed = Date.now() - test.startedAt;
      var speed = test.received / Math.max(0.001, testElapsed / 1000);
      setProgress(test.size, test.size, '测速完成：平均 ' + formatSpeed(speed) + ' · 用时 ' + (testElapsed / 1000).toFixed(1) + ' 秒');
      setStatus('测速完成，平均 ' + formatSpeed(speed), 'ok');
      sendControl({ type: 'test-received', id: test.id, size: test.received, elapsedMs: testElapsed });
      state.receiving = null;
      updatePathStats();
      return;
    }

    if (data.type === 'file-received') {
      if (state.pendingAcks[data.id]) state.pendingAcks[data.id](data);
      setStatus('对方已收到：' + String(data.name || '文件'), 'ok');
      return;
    }

    if (data.type === 'test-received') {
      if (state.pendingAcks[data.id]) state.pendingAcks[data.id](data);
      var ackSpeed = Number(data.size || 0) / Math.max(0.001, Number(data.elapsedMs || 1) / 1000);
      setStatus('测速完成，对方接收平均 ' + formatSpeed(ackSpeed), 'ok');
    }
  }

  function handleBinary(buffer) {
    state.lastPeerSeen = Date.now();
    var receiving = state.receiving;
    if (!receiving) return;
    var byteLength = buffer.byteLength || buffer.length || 0;
    if (receiving.kind === 'file') receiving.chunks.push(buffer);
    receiving.received += byteLength;
    maybeUpdateProgress(receiving.kind === 'test' ? '测速接收中' : '接收中',
      receiving.received, receiving.size, receiving.startedAt, receiving.received >= receiving.size);
  }

  function setupDataChannel(channel) {
    state.dc = channel;
    channel.binaryType = 'arraybuffer';
    channel.bufferedAmountLowThreshold = BUFFER_LOW;

    channel.onopen = function () {
      var wasDisconnected = state.disconnectNoticeShown;
      state.connected = true;
      state.disconnectNoticeShown = false;
      if (wasDisconnected) addSystemMessage('已恢复连接');
      setStatus('已连接，可以发送文件', 'ok');
      requestWakeLock();
      startStats();
      startHeartbeat();
      updateButtons();
    };

    channel.onclose = function () {
      state.connected = false;
      if (state.room && !state.intentionalLeave) markDisconnected('连接已断开');
      if (state.room) setStatus('连接已断开，等待对方重新进入', 'bad');
      updateButtons();
    };

    channel.onerror = function () {
      setStatus('数据通道出错，请重新进入房间再试', 'bad');
    };

    channel.onmessage = function (event) {
      if (typeof event.data === 'string') {
        try { handleControl(JSON.parse(event.data)); } catch (e) {}
      } else if (event.data && typeof event.data.arrayBuffer === 'function') {
        event.data.arrayBuffer().then(handleBinary, function () {});
      } else {
        handleBinary(event.data);
      }
    };
  }

  function flushCandidates() {
    if (!state.pc || !state.remoteDescriptionSet) return;
    var pending = state.pendingCandidates.slice();
    state.pendingCandidates = [];
    pending.forEach(function (candidate) {
      state.pc.addIceCandidate(candidate).catch(function () {});
    });
  }

  function createOffer() {
    if (!state.pc || state.role !== 'host') return;
    state.pc.createOffer().then(function (offer) {
      return state.pc.setLocalDescription(offer);
    }).then(function () {
      sendSignal({ description: state.pc.localDescription });
    }).catch(function (error) {
      setStatus('创建连接失败：' + (error && error.message ? error.message : error), 'bad');
    });
  }

  function startPeerConnection() {
    if (state.pc || !state.peerPresent) return;

    var RTC = window.RTCPeerConnection || window.webkitRTCPeerConnection;
    if (!RTC) {
      setStatus('这个浏览器不支持 WebRTC，无法直连传输', 'bad');
      return;
    }

    setStatus('对方已进入，正在尝试直连…', 'wait');
    els.pathText.textContent = '正在协商';
    var pc = new RTC({ iceServers: state.iceServers || [] });
    state.pc = pc;

    pc.onicecandidate = function (event) {
      if (event.candidate) sendSignal({ candidate: event.candidate });
    };

    pc.ondatachannel = function (event) {
      setupDataChannel(event.channel);
    };

    pc.oniceconnectionstatechange = function () {
      var iceState = pc.iceConnectionState;
      if (iceState === 'checking') setStatus('正在寻找直连路径…', 'wait');
      if (iceState === 'connected' || iceState === 'completed') {
        setStatus('网络路径已接通，正在打开数据通道…', 'wait');
        startStats();
      }
      if (iceState === 'disconnected') {
        setStatus('连接暂时中断，正在等待恢复…', 'wait');
        if (state.iceDisconnectTimer) window.clearTimeout(state.iceDisconnectTimer);
        state.iceDisconnectTimer = window.setTimeout(function () {
          if (state.pc === pc && pc.iceConnectionState === 'disconnected') {
            markDisconnected('连接已断开');
          }
        }, 8000);
      }
      if (iceState === 'connected' || iceState === 'completed') {
        if (state.dc && state.dc.readyState === 'open') markReconnected();
        if (state.iceDisconnectTimer) {
          window.clearTimeout(state.iceDisconnectTimer);
          state.iceDisconnectTimer = null;
        }
      }
      if (iceState === 'failed') {
        if (state.connected || state.disconnectNoticeShown) markDisconnected('连接已断开');
        setStatus(state.turnConfigured ?
          '直连和中继都失败了，请换网络或开关代理再试' :
          '直连失败。当前未配置 TURN 中继，可换网络、开关代理，或配置中继兜底', 'bad');
        updatePathStats();
      }
    };

    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'failed' && pc.iceConnectionState !== 'failed') {
        if (state.connected || state.disconnectNoticeShown) markDisconnected('连接已断开');
        setStatus('连接失败，请重新进入房间再试', 'bad');
      }
      if (pc.connectionState === 'closed' && state.room && !state.intentionalLeave) {
        markDisconnected('连接已断开');
      }
    };

    if (state.role === 'host') {
      setupDataChannel(pc.createDataChannel('files', { ordered: true }));
      createOffer();
    }
  }

  function handleSignal(data) {
    if (!data) return;
    if (!state.pc) startPeerConnection();
    if (!state.pc) return;

    if (data.description) {
      var description = data.description;
      state.pc.setRemoteDescription(description).then(function () {
        state.remoteDescriptionSet = true;
        flushCandidates();
        if (description.type === 'offer') {
          return state.pc.createAnswer().then(function (answer) {
            return state.pc.setLocalDescription(answer);
          }).then(function () {
            sendSignal({ description: state.pc.localDescription });
          });
        }
      }).catch(function (error) {
        setStatus('连接协商失败：' + (error && error.message ? error.message : error), 'bad');
      });
      return;
    }

    if (data.candidate) {
      if (state.remoteDescriptionSet) {
        state.pc.addIceCandidate(data.candidate).catch(function () {});
      } else {
        state.pendingCandidates.push(data.candidate);
      }
    }
  }

  function connectRoom(room) {
    room = normalizeRoom(room);
    if (room.length < 6) {
      setStatus('房间码至少需要 6 位', 'bad');
      return;
    }

    leaveRoom(true);
    state.intentionalLeave = false;
    state.room = room;
    els.roomInput.value = room;
    showShare();
    updateButtons();
    setStatus('正在进入房间…', 'wait');

    fetchIceServers().then(function (servers) {
      if (state.room !== room) return;
      state.iceServers = servers;

      var protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      var wsUrl = protocol + '//' + window.location.host + '/api/ws?room=' + encodeURIComponent(room);
      var ws = new WebSocket(wsUrl);
      state.ws = ws;

      ws.onopen = function () {
        setStatus('已进入房间，等待另一台设备…', 'wait');
      };

      ws.onmessage = function (event) {
        var data;
        try { data = JSON.parse(event.data); } catch (e) { return; }

        if (data.type === 'role') {
          state.role = data.role;
          if (data.peerCount >= 2) state.peerPresent = true;
          if (state.peerPresent) startPeerConnection();
          return;
        }

        if (data.type === 'peer-joined') {
          state.peerPresent = true;
          if (state.disconnectNoticeShown) addSystemMessage('对方已重新进入，正在恢复连接…');
          startPeerConnection();
          return;
        }

        if (data.type === 'signal') {
          handleSignal(data.data);
          return;
        }

        if (data.type === 'peer-left') {
          state.peerPresent = false;
          if (!state.disconnectNoticeShown) {
            state.disconnectNoticeShown = true;
            addSystemMessage('对方已离开，连接已断开');
          }
          closePeerConnection();
          setStatus('对方已离开，等待另一台设备进入…', 'wait');
          return;
        }

        if (data.type === 'error') {
          setStatus(data.message || '进入房间失败', 'bad');
          if (data.code === 'room_full') {
            window.setTimeout(function () { leaveRoom(true); setStatus('这个房间已经有两台设备了，请换一个房间码', 'bad'); }, 300);
          }
        }
      };

      ws.onerror = function () {
        if (state.room === room) setStatus('牵线服务连接失败，请检查网络或代理设置', 'bad');
      };

      ws.onclose = function () {
        if (state.room === room && !state.intentionalLeave) {
          if (!state.disconnectNoticeShown) {
            state.disconnectNoticeShown = true;
            addSystemMessage('连接已断开');
          }
          setStatus('牵线服务已断开，请重新进入房间', 'bad');
          closePeerConnection();
        }
      };
    });
  }

  function waitForBuffer() {
    return new Promise(function (resolve, reject) {
      if (!state.dc || state.dc.readyState !== 'open') {
        reject(new Error('连接已断开'));
        return;
      }
      if (state.dc.bufferedAmount < BUFFER_HIGH) {
        resolve();
        return;
      }

      var done = false;
      var timer = window.setInterval(check, 100);
      function finish() {
        if (done) return;
        done = true;
        window.clearInterval(timer);
        if (state.dc) state.dc.removeEventListener('bufferedamountlow', finish);
        resolve();
      }
      function check() {
        if (!state.dc || state.dc.readyState !== 'open') {
          window.clearInterval(timer);
          reject(new Error('连接已断开'));
          return;
        }
        if (state.dc.bufferedAmount < BUFFER_LOW) finish();
      }
      state.dc.addEventListener('bufferedamountlow', finish);
    });
  }

  function readSlice(file, start, end) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error || new Error('读取文件失败')); };
      reader.readAsArrayBuffer(file.slice(start, end));
    });
  }

  function sendOneFile(file) {
    var id = makeId();
    var offset = 0;
    var startedAt = Date.now();

    var previewUrl = null;
    try { previewUrl = window.URL.createObjectURL(file); } catch (e) {}
    var fileMsg = addFileMessage(file.name, file.size, true, file.type || '', previewUrl);
    state.activeFileMsg = fileMsg;
    if (!sendControl({ type: 'file-start', id: id, name: file.name, size: file.size, mime: file.type || 'application/octet-stream' })) {
      fileMsg.status.textContent = '发送失败：连接已断开';
      state.activeFileMsg = null;
      return Promise.reject(new Error('连接已断开'));
    }

    setStatus('正在发送：' + file.name, 'wait');
    setProgress(0, file.size, '准备发送 ' + file.name);

    function step() {
      if (state.cancelRequested) {
        sendControl({ type: 'file-cancel', id: id });
        return Promise.reject(new Error('已取消'));
      }
      if (offset >= file.size) {
        var ackPromise = waitForAck(id, 60000);
        sendControl({ type: 'file-end', id: id });
        setProgress(file.size, file.size, '数据已发出，等待对方接收确认…');
        fileMsg.status.textContent = '等待对方接收确认…';
        return ackPromise.then(function (ack) {
          var elapsed = Number(ack.elapsedMs || (Date.now() - startedAt));
          var speed = file.size / Math.max(0.001, elapsed / 1000);
          setProgress(file.size, file.size,
            '对方已接收：' + file.name + ' · 平均 ' + formatSpeed(speed));
          fileMsg.status.textContent = '对方已接收 · 平均 ' + formatSpeed(speed);
          state.activeFileMsg = null;
          setStatus('对方已接收：' + file.name, 'ok');
          updatePathStats();
        });
      }

      var end = Math.min(file.size, offset + CHUNK_SIZE);
      return readSlice(file, offset, end).then(function (buffer) {
        return waitForBuffer().then(function () {
          if (state.cancelRequested) throw new Error('已取消');
          state.dc.send(buffer);
          offset = end;
          maybeUpdateProgress('发送中', effectiveSent(offset), file.size, startedAt, false);
          return step();
        });
      }).catch(function (error) {
        if (error && error.message === '已取消') {
          sendControl({ type: 'file-cancel', id: id });
        }
        throw error;
      });
    }

    return step();
  }

  function sendFiles() {
    if (!state.selectedFiles.length || state.sending) return;
    var total = state.selectedFiles.reduce(function (sum, file) { return sum + file.size; }, 0);
    if (total > 500 * 1024 * 1024) {
      if (!window.confirm('所选文件总共 ' + formatBytes(total) + '，接收方浏览器可能内存不足。仍要发送吗？')) return;
    }

    state.sending = true;
    state.cancelRequested = false;
    requestWakeLock();
    updateButtons();

    var index = 0;
    function next() {
      if (index >= state.selectedFiles.length) return Promise.resolve();
      var file = state.selectedFiles[index++];
      return sendOneFile(file).then(next);
    }

    next().then(function () {
      state.selectedFiles = [];
      els.fileInput.value = '';
      els.imageInput.value = '';
      renderSelectedFiles();
      setStatus('所选文件全部发送完成', 'ok');
    }).catch(function (error) {
      var message = error && error.message ? error.message : String(error);
      if (state.activeFileMsg) {
        state.activeFileMsg.status.textContent = message === '已取消' ? '已取消发送' : '发送失败：' + message;
        state.activeFileMsg = null;
      }
      setStatus(message === '已取消' ? '传输已取消' : '发送失败：' + message, message === '已取消' ? 'wait' : 'bad');
      setProgress(0, 1, message === '已取消' ? '传输已取消' : '发送失败');
    }).then(function () {
      state.sending = false;
      state.cancelRequested = false;
      updateButtons();
    });
  }

  function runSpeedTest() {
    if (state.sending || !state.connected) return;
    var id = makeId();
    var sent = 0;
    var startedAt = Date.now();
    var chunk = new Uint8Array(CHUNK_SIZE);
    for (var i = 0; i < chunk.length; i++) chunk[i] = i % 251;

    state.sending = true;
    state.cancelRequested = false;
    requestWakeLock();
    updateButtons();
    sendControl({ type: 'test-start', id: id, size: TEST_SIZE });
    setStatus('正在进行 4 MB 测速', 'wait');
    setProgress(0, TEST_SIZE, '测速准备中');

    function step() {
      if (state.cancelRequested) {
        sendControl({ type: 'test-cancel', id: id });
        return Promise.reject(new Error('已取消'));
      }
      if (sent >= TEST_SIZE) {
        var ackPromise = waitForAck(id, 30000);
        sendControl({ type: 'test-end', id: id });
        setProgress(TEST_SIZE, TEST_SIZE, '测速数据已发出，等待对方接收确认…');
        return ackPromise.then(function (ack) {
          var elapsed = Number(ack.elapsedMs || (Date.now() - startedAt));
          var received = Number(ack.size || TEST_SIZE);
          var speed = received / Math.max(0.001, elapsed / 1000);
          setProgress(TEST_SIZE, TEST_SIZE,
            '测速完成：对方接收平均 ' + formatSpeed(speed) + ' · 用时 ' + (elapsed / 1000).toFixed(1) + ' 秒');
          setStatus('测速完成，对方接收平均 ' + formatSpeed(speed), 'ok');
        });
      }
      return waitForBuffer().then(function () {
        state.dc.send(chunk.buffer);
        sent += CHUNK_SIZE;
        maybeUpdateProgress('测速发送中', effectiveSent(sent), TEST_SIZE, startedAt, false);
        return step();
      });
    }

    step().catch(function (error) {
      var message = error && error.message ? error.message : String(error);
      setStatus(message === '已取消' ? '测速已取消' : '测速失败：' + message, 'bad');
    }).then(function () {
      state.sending = false;
      state.cancelRequested = false;
      updateButtons();
    });
  }

  function renderSelectedFiles() {
    els.selectedTray.hidden = state.selectedFiles.length === 0;
    els.sendFilesBtn.textContent = state.selectedFiles.length > 1 ?
      '发送 ' + state.selectedFiles.length + ' 个文件' : '发送文件';
    els.selectedList.innerHTML = '';
    state.selectedFiles.forEach(function (file) {
      var li = document.createElement('li');
      var name = document.createElement('span');
      name.className = 'file-name';
      name.textContent = file.name;
      var size = document.createElement('span');
      size.className = 'file-size';
      size.textContent = formatBytes(file.size);
      li.appendChild(name);
      li.appendChild(size);
      els.selectedList.appendChild(li);
    });
    updateButtons();
  }

  function setTheme(light) {
    document.documentElement.className = light ? 'light' : '';
    els.themeBtn.textContent = light ? '☾' : '☀';
    try { localStorage.setItem('wenjianchuanshu-theme', light ? 'light' : 'dark'); } catch (e) {}
  }

  els.themeBtn.addEventListener('click', function () {
    setTheme(document.documentElement.className !== 'light');
  });
  setTheme(document.documentElement.className === 'light');

  els.createBtn.addEventListener('click', function () {
    connectRoom(randomRoom());
  });

  els.joinBtn.addEventListener('click', function () {
    connectRoom(els.roomInput.value);
  });

  els.roomInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' || event.keyCode === 13) connectRoom(els.roomInput.value);
  });

  els.copyLinkBtn.addEventListener('click', function () {
    copyText(els.shareLink.value, els.shareLink);
  });

  els.leaveBtn.addEventListener('click', function () {
    leaveRoom(false);
  });

  function closeAttachSheet() {
    els.attachSheet.hidden = true;
    els.sheetMask.hidden = true;
  }
  els.attachBtn.addEventListener('click', function () {
    els.attachSheet.hidden = false;
    els.sheetMask.hidden = false;
  });
  els.sheetMask.addEventListener('click', closeAttachSheet);
  els.sheetCancelBtn.addEventListener('click', closeAttachSheet);
  els.chooseImageBtn.addEventListener('click', closeAttachSheet);
  els.chooseFileBtn.addEventListener('click', closeAttachSheet);

  function onFilesChosen(input) {
    state.selectedFiles = Array.prototype.slice.call(input.files || []);
    renderSelectedFiles();
    if (state.selectedFiles.length) {
      setStatus(state.connected ? '已选好，可以发送' : '已选好，连接成功后发送', state.connected ? 'ok' : 'wait');
    }
  }
  els.fileInput.addEventListener('change', function () { onFilesChosen(els.fileInput); });
  els.imageInput.addEventListener('change', function () { onFilesChosen(els.imageInput); });

  els.sendFilesBtn.addEventListener('click', sendFiles);
  els.speedTestBtn.addEventListener('click', runSpeedTest);
  els.cancelBtn.addEventListener('click', function () {
    state.cancelRequested = true;
    setStatus('正在取消传输…', 'wait');
  });

  function sendTextMessage() {
    var text = els.textInput.value.replace(/^\s+|\s+$/g, '');
    if (!text) return;
    if (sendControl({ type: 'text', text: text })) {
      addMessage(text, true);
      els.textInput.value = '';
      setStatus('文字已发送', 'ok');
    }
  }

  els.sendTextBtn.addEventListener('click', sendTextMessage);
  els.textInput.addEventListener('keydown', function (event) {
    var finePointer = false;
    try { finePointer = window.matchMedia('(pointer: fine)').matches; } catch (e) {}
    if (finePointer && !event.shiftKey && (event.key === 'Enter' || event.keyCode === 13)) {
      event.preventDefault();
      sendTextMessage();
    }
  });

  window.addEventListener('beforeunload', function () {
    state.intentionalLeave = true;
    if (state.ws) {
      try { state.ws.close(); } catch (e) {}
    }
  });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && state.connected) requestWakeLock();
  });

  fetchIceServers().then(function (servers) {
    state.iceServers = servers;
  });

  var match = window.location.search.match(/[?&]room=([^&]+)/);
  if (match) {
    var initialRoom = normalizeRoom(decodeURIComponent(match[1]));
    if (initialRoom.length >= 6) {
      els.roomInput.value = initialRoom;
      connectRoom(initialRoom);
    }
  }

  updateButtons();
})();
