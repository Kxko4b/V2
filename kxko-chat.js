/* Dedicated Kxko Chat page. Images are stored in the owner's private Supabase bucket;
   the Kxko host downloads them through short-lived signed URLs and reads them locally. */
(() => {
  'use strict';

  const BUCKET = 'kxko-chat-attachments';
  const MAX_IMAGES = 4;
  const MAX_BYTES = 8 * 1024 * 1024;
  const POLL_MS = 4000;
  const LIVE_MAX_AGE_MS = 12 * 60 * 60 * 1000;
  const $ = (selector) => document.querySelector(selector);
  const api = () => window.kbApi;
  const esc = (value) => api().esc(value ?? '');
  const state = {
    conversationId: null,
    loading: false,
    timer: null,
    signedUrls: new Map(),
    previewUrls: [],
    stepsOpen: false,
  };

  const viewActive = () => $('#view-kxko-chat')?.classList.contains('active') === true;
  const allowed = () => Boolean(api()?.isOwner?.() && api()?.moduleOn?.('admin'));
  const uid = () => {
    const session = api()?.session?.();
    if (session?.user_id || session?.user?.id) return session.user_id || session.user.id;
    try {
      const payload = session?.access_token?.split('.')[1];
      if (!payload) return '';
      return JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))).sub || '';
    } catch (_) { return ''; }
  };
  const makeId = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2));
  const fmt = (value) => value ? new Date(value).toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  }) : '';

  const duration = (ms) => {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    return (h ? h + 'h ' : '') + (h || m ? m + 'm ' : '') + s + 's';
  };

  function tick() {
    document.querySelectorAll('#kxko-chat-messages [data-since]').forEach((el) => {
      el.textContent = duration(Date.now() - Number(el.dataset.since));
    });
  }

  const clock = (since) => '<span data-since="' + since + '">' + duration(Date.now() - since) + '</span>';

  /* The oldest user message that Kxko has not replied to yet. */
  function waitingMessage(rows) {
    let waiting = null;
    for (const row of rows) {
      if (row.sender !== 'user') waiting = null;
      else if (!waiting) waiting = row;
    }
    return waiting;
  }

  /* Live progress card. Activities are reported by the host after each step finishes. */
  async function renderLive(waiting) {
    if (!waiting) return '';
    const started = Date.parse(waiting.created_at);
    if (!started || Date.now() - started > LIVE_MAX_AGE_MS) return '';
    let steps = [];
    let approval = null;
    let failed = false;
    try {
      const [activities, permissions] = await Promise.all([
        api().call('/rest/v1/kxko_activities?select=summary,outcome,occurred_at&kind=neq.powershell_console' +
          '&occurred_at=gte.' + encodeURIComponent(waiting.created_at) + '&order=occurred_at.desc&limit=30'),
        api().call('/rest/v1/kxko_permission_requests?select=summary&status=eq.pending' +
          '&expires_at=gt.' + encodeURIComponent(new Date().toISOString()) + '&limit=1'),
      ]);
      steps = activities || [];
      approval = permissions?.[0] || null;
    } catch (_) { failed = true; }

    const last = steps[0];
    let title = 'Waiting for Kxko to pick up your message';
    if (approval) title = 'Waiting for your approval';
    else if (last) title = 'Kxko is working';
    else if (waiting.status === 'read') title = 'Kxko is thinking';

    let detail = '';
    if (approval) detail = esc(approval.summary) + ' (approve it in the Admin tab)';
    else if (failed) detail = 'Progress details are unavailable right now.';
    else if (last) {
      detail = 'Last step: ' + esc(String(last.summary || '').slice(0, 140)) +
        ' · ' + clock(Date.parse(last.occurred_at)) + ' ago';
    }

    const list = steps.slice().reverse().map((step) =>
      '<li>' + (step.outcome === 'failed' ? '✗ ' : '✓ ') +
      esc(String(step.summary || '').slice(0, 140)) + '</li>').join('');

    return '<article class="kxko-chat-message from-kxko" role="status">' +
      '<div class="kxko-chat-message-meta"><strong>' + title + '</strong>' +
      '<span class="muted small">⏱ ' + clock(started) + '</span></div>' +
      (detail ? '<p class="small" style="overflow-wrap:anywhere">' + detail + '</p>' : '') +
      (list
        ? '<details data-kxko-steps' + (state.stepsOpen ? ' open' : '') + '><summary class="small">' +
          (steps.length >= 30 ? 'Latest 30 steps' : steps.length + (steps.length === 1 ? ' step' : ' steps')) +
          '</summary><ol class="small" style="overflow-wrap:anywhere">' + list + '</ol></details>'
        : '') +
      '</article>';
  }

  function setStatus(message, ok) {
    const el = $('#kxko-chat-status');
    if (!el) return;
    el.textContent = message;
    el.className = 'admin-msg ' + (ok ? 'ok' : 'bad');
  }

  async function signedImageUrl(attachment) {
    const path = String(attachment?.path || '');
    if (!path) return '';
    const cached = state.signedUrls.get(path);
    if (cached && cached.expiresAt > Date.now()) return cached.url;
    const encoded = path.split('/').map(encodeURIComponent).join('/');
    const result = await api().call('/storage/v1/object/sign/' + BUCKET + '/' + encoded, {
      method: 'POST',
      body: { expiresIn: 3600 },
    });
    const signed = String(result?.signedURL || result?.signedUrl || '');
    if (!signed) throw new Error('Storage did not return a signed image URL.');
    const base = api().SB.url.replace(/\/$/, '');
    const url = signed.startsWith('https://')
      ? signed
      : base + (signed.startsWith('/storage/v1/')
        ? signed
        : '/storage/v1' + (signed.startsWith('/') ? signed : '/' + signed));
    state.signedUrls.set(path, { url, expiresAt: Date.now() + 55 * 60 * 1000 });
    return url;
  }

  async function renderMessage(row) {
    const isUser = row.sender === 'user';
    const attachments = Array.isArray(row.attachments) ? row.attachments.slice(0, MAX_IMAGES) : [];
    const images = [];
    for (const attachment of attachments) {
      try {
        const url = await signedImageUrl(attachment);
        images.push(
          '<a class="kxko-chat-image-link" href="' + esc(url) + '" target="_blank" rel="noopener">' +
          '<img class="kxko-chat-image" src="' + esc(url) + '" loading="lazy" alt="' +
          esc(attachment.file_name || 'Attached image') + '"></a>'
        );
      } catch (_) {
        images.push('<span class="muted small">Image unavailable: ' +
          esc(attachment.file_name || 'attachment') + '</span>');
      }
    }
    return '<article class="kxko-chat-message ' + (isUser ? 'from-user' : 'from-kxko') + '">' +
      '<div class="kxko-chat-message-meta"><strong>' + (isUser ? 'You' : 'Kxko') +
      '</strong><time class="muted small">' + esc(fmt(row.created_at)) +
      (row.took ? ' · took ' + duration(row.took) : '') + '</time></div>' +
      (row.body ? '<p>' + esc(row.body) + '</p>' : '') +
      (images.length ? '<div class="kxko-chat-images">' + images.join('') + '</div>' : '') +
      '</article>';
  }

  async function refresh() {
    if (!allowed() || !viewActive() || state.loading) return;
    const feed = $('#kxko-chat-messages');
    if (!feed) return;
    state.loading = true;
    try {
      await api().ensureFresh();
      const rows = await api().call(
        '/rest/v1/kxko_messages?select=id,conversation_id,sender,message_type,body,attachments,status,created_at&order=created_at.desc&limit=100'
      );
      state.conversationId = rows.length ? rows[0].conversation_id : state.conversationId;
      rows.reverse();
      let asked = 0;
      for (const row of rows) {
        if (row.sender === 'user') asked = asked || Date.parse(row.created_at);
        else {
          if (asked) row.took = Date.parse(row.created_at) - asked;
          asked = 0;
        }
      }
      const nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 100;
      const html = await Promise.all(rows.map(renderMessage));
      const live = await renderLive(waitingMessage(rows));
      feed.innerHTML = html.length
        ? html.join('') + live
        : '<div class="kxko-chat-empty"><strong>Start a conversation with Kxko.</strong><p>Ask a question, attach a worksheet, or choose one of the learning shortcuts above.</p></div>';
      const steps = feed.querySelector('[data-kxko-steps]');
      if (steps) steps.addEventListener('toggle', () => { state.stepsOpen = steps.open; });
      else state.stepsOpen = false;
      if (nearBottom) feed.scrollTop = feed.scrollHeight;
      feed.dataset.loaded = '1';
    } catch (error) {
      if (!feed.dataset.loaded) feed.textContent = 'Could not load the conversation: ' + error.message;
    } finally {
      state.loading = false;
    }
  }

  async function decodeImage(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file); }
      catch (_) { /* Try the browser's regular image decoder, including mobile photo formats. */ }
    }
    const url = URL.createObjectURL(file);
    try {
      return await new Promise((resolve, reject) => {
        const element = new Image();
        element.onload = () => resolve(element);
        element.onerror = () => reject(new Error('This browser could not decode the selected photo.'));
        element.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function normaliseImage(file) {
    const accepted = ['image/jpeg', 'image/png', 'image/webp'];
    if (accepted.includes(file.type) && file.size > 0 && file.size <= MAX_BYTES) return file;
    if (!String(file.type || '').startsWith('image/')) throw new Error('Choose an image file.');
    if (file.size < 1 || file.size > 24 * 1024 * 1024) throw new Error('Each selected photo must be 24 MB or smaller.');

    let source;
    try {
      source = await decodeImage(file);
      const width = source.width || source.naturalWidth;
      const height = source.height || source.naturalHeight;
      const scale = Math.min(1, 2200 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const toJpeg = (quality) => new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
      let blob = await toJpeg(0.88);
      if (!blob || blob.size < 1) throw new Error('The photo could not be converted.');
      if (blob.size > MAX_BYTES) blob = await toJpeg(0.72);
      if (!blob || blob.size > MAX_BYTES) throw new Error('The converted photo is still larger than 8 MB.');
      const name = (file.name || 'image').replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-90) || 'image';
      return new File([blob], name + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
    } catch (error) {
      if (/image\/(heic|heif)/i.test(file.type)) {
        throw new Error('This browser could not convert the HEIC photo. Try a screenshot or export it as JPEG.');
      }
      throw error;
    } finally {
      if (source && typeof source.close === 'function') source.close();
    }
  }

  async function uploadImage(file, ownerId, conversationId, messageId, index) {
    const image = await normaliseImage(file);
    const name = image.name.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-100) || 'image';
    const path = ownerId + '/' + conversationId + '/' + messageId + '/' + index + '-' + name;
    await api().ensureFresh();
    const session = api().session();
    const url = api().SB.url.replace(/\/$/, '') + '/storage/v1/object/' + BUCKET + '/' +
      path.split('/').map(encodeURIComponent).join('/');
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        apikey: api().SB.key,
        Authorization: 'Bearer ' + session.access_token,
        'Content-Type': image.type,
      },
      body: image,
    });
    if (!response.ok) throw new Error('Photo upload failed (' + response.status + ').');
    return { path, file_name: name, mime_type: image.type, size_bytes: image.size };
  }

  function updatePreview() {
    const input = $('#kxko-chat-files');
    const box = $('#kxko-chat-attachment-preview');
    if (!input || !box) return;
    state.previewUrls.forEach((url) => URL.revokeObjectURL(url));
    state.previewUrls = [];
    const files = [...input.files];
    if (!files.length) { box.innerHTML = ''; return; }
    box.innerHTML = files.map((file) => {
      const url = URL.createObjectURL(file);
      state.previewUrls.push(url);
      return '<div class="kxko-chat-preview-item"><img src="' + esc(url) + '" alt=""><span>' +
        esc(file.name) + '</span></div>';
    }).join('');
  }

  async function sendMessage(event) {
    event?.preventDefault();
    const input = $('#kxko-chat-input');
    const filesInput = $('#kxko-chat-files');
    const button = $('#kxko-chat-send');
    const typed = String(input?.value || '').trim();
    const files = [...(filesInput?.files || [])];
    if (!typed && !files.length) return;
    if (files.length > MAX_IMAGES) return setStatus('Choose up to 4 photos per message.', false);
    const owner = uid();
    if (!owner) return setStatus('Sign in again before sending a message.', false);

    const conversationId = state.conversationId || makeId();
    const clientId = makeId();
    const attachments = [];
    button.disabled = true;
    input.disabled = true;
    filesInput.disabled = true;
    setStatus('Sending to Kxko…', true);
    try {
      for (let index = 0; index < files.length; index++) {
        attachments.push(await uploadImage(files[index], owner, conversationId, clientId, index));
      }
      const body = typed || 'Please inspect the attached image(s), explain what I need to do, and help me work through them.';
      await api().call('/rest/v1/kxko_conversations?on_conflict=id', {
        method: 'POST',
        prefer: 'resolution=ignore-duplicates,return=minimal',
        body: { id: conversationId, owner_id: owner },
      });
      await api().call('/rest/v1/kxko_messages?on_conflict=owner_id,client_id', {
        method: 'POST',
        prefer: 'resolution=ignore-duplicates,return=minimal',
        body: {
          client_id: clientId,
          owner_id: owner,
          conversation_id: conversationId,
          sender: 'user',
          message_type: 'message',
          body,
          attachments,
        },
      });
      state.conversationId = conversationId;
      input.value = '';
      filesInput.value = '';
      updatePreview();
      setStatus('Sent. Kxko will answer in this conversation.', true);
      await refresh();
    } catch (error) {
      setStatus('Could not send: ' + error.message, false);
    } finally {
      button.disabled = false;
      input.disabled = false;
      filesInput.disabled = false;
    }
  }

  $('#kxko-chat-form')?.addEventListener('submit', sendMessage);
  $('#kxko-chat-files')?.addEventListener('change', () => {
    const input = $('#kxko-chat-files');
    if (input.files.length > MAX_IMAGES) {
      input.value = '';
      setStatus('Choose up to 4 photos per message.', false);
    }
    updatePreview();
  });
  $('#kxko-chat-refresh')?.addEventListener('click', refresh);
  document.addEventListener('click', (event) => {
    const prompt = event.target.closest('[data-kxko-prompt]');
    if (!prompt) return;
    const input = $('#kxko-chat-input');
    if (!input) return;
    input.value = prompt.dataset.kxkoPrompt || '';
    input.focus();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && viewActive()) refresh();
  });

  state.timer = setInterval(() => {
    if (!document.hidden && viewActive()) refresh();
  }, POLL_MS);
  setInterval(tick, 1000);

  window.KB_KXKO_CHAT = { refresh };
})();
