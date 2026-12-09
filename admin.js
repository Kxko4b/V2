/* Admin tab for the Kxko Brief web app. Owner only, switched on in Settings, and
   Supabase row-level security enforces access. Uses the signed-in session from app.js. */
(() => {
  'use strict';

  const BUCKET = 'diagram-images';
  const REQUEST_STATUSES = ['Pending', 'Accepted', 'In progress', 'Done', 'Cancelled'];
  const QUESTION_STATUSES = ['Pending', 'Answered'];
  const REQUEST_TYPES = ['Diagram', 'Model', 'Other'];

  const $ = (s) => document.querySelector(s);
  const api = () => window.kbApi;
  const esc = (v) => api().esc(v);
  const val = (v) => esc(v ?? '');
  const isAdmin = () => api().isOwner() && api().moduleOn('admin');
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

  function setMsg(el, text, ok) {
    if (!el) return;
    el.textContent = text;
    el.className = `admin-msg ${ok ? 'ok' : 'bad'}`;
  }

  // ---------- sub-tabs ----------
  let active = 'examples';
  document.querySelectorAll('[data-admin-tab]').forEach((btn) => btn.addEventListener('click', () => {
    const name = btn.dataset.adminTab;
    document.querySelectorAll('[data-admin-tab]').forEach((b) => b.classList.toggle('on', b === btn));
    ['examples', 'reviews', 'questions', 'requests', 'server', 'kxko'].forEach((t) => $(`#admin-${t}`)?.classList.toggle('hidden', t !== name));
    load(name);
  }));

  function load(name) {
    active = name;
    if (name === 'examples') loadExamples();
    if (name === 'reviews') loadReviews();
    if (name === 'questions') loadQuestions();
    if (name === 'requests') loadRequests();
    if (name === 'kxko') loadKxko();
  }

  function refresh() { if (isAdmin()) load(active); }

  // Kxko communication uses the signed-in owner session and owner-only RLS.
  // Desktop alerts are opt-in and only fire for notifications created after this
  // page first loads them; old unread items are not replayed as new alerts.
  let kxkoPane = 'conversation';
  let conversationId = null;
  let refreshTimer = null;
  let knownKxkoNotificationIds = null;

  function updateKxkoAlertControls() {
    const button = $('#kxko-alerts-enable');
    const status = $('#kxko-alerts-status');
    if (!button || !status) return;
    if (!('Notification' in window)) {
      button.disabled = true;
      button.textContent = 'Desktop alerts unavailable';
      status.textContent = 'This browser does not support desktop notifications.';
    } else if (Notification.permission === 'granted') {
      button.disabled = true;
      button.textContent = 'Desktop alerts enabled';
      status.textContent = 'New Kxko alerts can appear while this page is open.';
    } else if (Notification.permission === 'denied') {
      button.disabled = true;
      button.textContent = 'Desktop alerts blocked';
      status.textContent = 'Allow notifications for this site in your browser settings.';
    } else {
      button.disabled = false;
      button.textContent = 'Enable desktop alerts';
      status.textContent = 'Optional: allow system alerts when Kxko reports a problem.';
    }
  }

  function showKxkoDesktopAlert(row) {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    try {
      const alert = new Notification(row.title || 'Kxko needs attention', {
        body: row.body || 'Open Kxko-brief to review the latest update.',
        icon: './icon.svg',
        tag: 'kxko-' + String(row.id),
      });
      alert.onclick = () => {
        window.focus();
        alert.close();
      };
    } catch (error) {
      console.warn('Could not display Kxko desktop alert:', error);
    }
  }

  const alertButton = $('#kxko-alerts-enable');
  alertButton?.addEventListener('click', async () => {
    if (!('Notification' in window)) return updateKxkoAlertControls();
    try {
      if (Notification.permission === 'default') await Notification.requestPermission();
    } finally {
      updateKxkoAlertControls();
    }
  });
  updateKxkoAlertControls();
  document.querySelectorAll('[data-kxko-tab]').forEach((button) => button.addEventListener('click', () => {
    kxkoPane = button.dataset.kxkoTab;
    document.querySelectorAll('[data-kxko-tab]').forEach((item) => item.classList.toggle('on', item === button));
    document.querySelectorAll('.kxko-pane').forEach((pane) => pane.classList.toggle('hidden', pane.id !== `kxko-pane-${kxkoPane}`));
    loadKxko();
  }));

  async function loadKxko() {
    // The Kxko dashboard is now owned by kxko-admin.js. The legacy admin.js
    // Kxko panes were removed from index.html; do not issue duplicate requests
    // or dereference their missing DOM nodes.
    if (!$('#kxko-message-form') || !$('#kxko-notifications')) return;
    if (!isAdmin() || active !== 'kxko') return;
    const jobs = [loadNotifications()];
    if (kxkoPane === 'conversation') jobs.push(loadConversation());
    if (kxkoPane === 'thoughts') jobs.push(loadThoughts());
    if (kxkoPane === 'diary') jobs.push(loadDiary());
    if (kxkoPane === 'activity') jobs.push(loadActivity());
    if (kxkoPane === 'permissions') jobs.push(loadPermissions());
    await Promise.allSettled(jobs);
  }

  async function loadNotifications() {
    const box = $('#kxko-notifications');
    try {
      const rows = await api().call('/rest/v1/kxko_notifications?select=id,kind,title,body,created_at,read_at&read_at=is.null&order=created_at.desc&limit=30');
      const currentIds = new Set(rows.map((row) => String(row.id)));
      if (knownKxkoNotificationIds === null) {
        knownKxkoNotificationIds = currentIds;
      } else {
        const fresh = rows.filter((row) => !knownKxkoNotificationIds.has(String(row.id)) && !row.read_at);
        if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
          fresh.slice().reverse().forEach(showKxkoDesktopAlert);
        }
        knownKxkoNotificationIds = currentIds;
      }
      box.innerHTML = rows.length ? rows.map((row) => `<article class="kxko-record ${row.read_at ? '' : 'unread'}"><strong>${esc(row.title)}</strong><span class="muted small">${esc(row.kind)} · ${fmt(row.created_at)}</span><p>${esc(row.body)}</p>${row.read_at ? '' : `<button class="btn small" data-kxko-read="${esc(row.id)}">Mark read</button>`}</article>`).join('') : '<p>No notifications.</p>';
      if (rows.length) $('#kxko-notification-count')?.classList.remove('hidden');
      else $('#kxko-notification-count')?.classList.add('hidden');
    } catch (err) { box.textContent = `Could not load notifications: ${err.message}`; }
  }

  async function loadConversation() {
    const box = $('#kxko-messages');
    try {
      const rows = await api().call('/rest/v1/kxko_messages?select=id,conversation_id,sender,message_type,body,reply_to,status,created_at&order=created_at.asc&limit=300');
      conversationId = rows.length ? rows[rows.length - 1].conversation_id : null;
      box.innerHTML = rows.length ? rows.map((row) => `<article class="kxko-record kxko-message ${row.sender === 'user' ? 'from-user' : 'from-kxko'}"><strong>${row.message_type === 'question' ? 'Kxko asks' : row.sender === 'user' ? 'You' : 'Kxko'}</strong><span class="muted small">${fmt(row.created_at)}${row.message_type === 'question' && row.status === 'dismissed' ? ' · dismissed' : ''}</span><p>${esc(row.body)}</p>${row.message_type === 'question' && row.status === 'pending' ? `<form class="kxko-answer-form" data-kxko-answer="${esc(row.id)}"><textarea maxlength="4000" required aria-label="Answer Kxko"></textarea><button class="btn small primary">Answer</button><button class="btn small" type="button" data-kxko-dismiss="${esc(row.id)}">Dismiss</button></form>` : ''}</article>`).join('') : '<p>No conversation yet. Messages and questions from Kxko will appear here.</p>';
      await flushQueuedMessages();
    } catch (err) { box.textContent = `Could not load conversation: ${err.message}`; }
  }

  async function loadThoughts() {
    const box = $('#kxko-thoughts');
    try {
      const rows = await api().call('/rest/v1/kxko_thoughts?select=id,category,body,source_kind,created_at&category=neq.diary&order=created_at.desc&limit=100');
      box.innerHTML = rows.length ? rows.map((row) => `<article class="kxko-record"><strong>${esc(row.category)}</strong><span class="muted small">${row.source_kind === 'recorded' ? 'Recorded entry' : 'Generated summary'} · ${fmt(row.created_at)}</span><p>${esc(row.body)}</p></article>`).join('') : '<p>No saved thoughts yet.</p>';
    } catch (err) { box.textContent = `Could not load thoughts: ${err.message}`; }
  }

  function safeKxkoRenderUrl(details) {
    if (!details || typeof details !== 'object' || Array.isArray(details)) return null;
    const candidate = details.blender_render_url || details.render_image_url ||
      details.image_url || details.render?.image_url || details.render?.url;
    if (typeof candidate !== 'string' || candidate.length > 2048) return null;
    try {
      const image = new URL(candidate, api().SB.url);
      const backend = new URL(api().SB.url);
      if (image.protocol !== 'https:' || image.origin !== backend.origin) return null;
      if (!image.pathname.startsWith('/storage/v1/object/')) return null;
      if (!/\.(png|jpe?g|webp)$/i.test(image.pathname)) return null;
      return image.href;
    } catch (_) { return null; }
  }

  async function loadArtifacts() {
    const box = $('#kxko-artifacts');
    if (!box) return;
    try {
      const rows = await api().call('/rest/v1/kxko_artifacts?select=id,object_path,file_name,mime_type,size_bytes,title,description,created_at&order=created_at.desc&limit=100');
      const cards = await Promise.all(rows.map(async (row) => {
        const path = row.object_path.split('/').map(encodeURIComponent).join('/');
        const signed = await api().call(`/storage/v1/object/sign/kxko-artifacts/${path}`, { method: 'POST', body: { expiresIn: 3600 } });
        const signedPath = signed.signedURL || signed.signedUrl;
        if (typeof signedPath !== 'string' || !signedPath) throw new Error('Storage did not return a signed image URL.');
        // Supabase Storage commonly returns /object/sign/... without the /storage/v1 prefix.
        // Preserve absolute and already-prefixed URLs, and add the API prefix when needed.
        const imageUrl = signedPath.startsWith('http')
          ? new URL(signedPath).href
          : new URL(signedPath.startsWith('/storage/v1/')
            ? signedPath
            : signedPath.startsWith('/object/')
              ? `/storage/v1${signedPath}`
              : (() => { let relative = signedPath; while (relative.startsWith('/')) relative = relative.slice(1); return `/storage/v1/${relative}`; })(),
          api().SB.url).href;
        return `<article class="kxko-artifact"><a href="${esc(imageUrl)}" target="_blank" rel="noopener noreferrer"><img src="${esc(imageUrl)}" alt="${esc(row.title || row.file_name)}" loading="lazy" decoding="async"></a><div class="kxko-artifact-meta"><strong>${esc(row.title || row.file_name)}</strong><small class="muted">${fmt(row.created_at)} · ${(Number(row.size_bytes) / 1048576).toFixed(2)} MB</small>${row.description ? `<small>${esc(row.description)}</small>` : ''}</div></article>`;
      }));
      box.innerHTML = cards.length ? cards.join('') : '<p>No images uploaded yet. Kxko renders will appear here.</p>';
    } catch (err) { box.textContent = `Could not load images: ${err.message}`; }
  }

  async function loadDiary() {
    const box = $('#kxko-diary');
    try {
      const rows = await api().call('/rest/v1/kxko_thoughts?select=id,body,created_at&category=eq.diary&order=created_at.desc&limit=100');
      box.innerHTML = rows.length ? rows.map((row) => `<article class="kxko-record"><strong>Diary entry</strong><span class="muted small">${fmt(row.created_at)}</span><p>${esc(row.body)}</p></article>`).join('') : '<p>No diary entries yet. Kxko will add entries after meaningful work and discoveries.</p>';
    } catch (err) { box.textContent = `Could not load diary: ${err.message}`; }
  }

  async function loadActivity() {
    const box = $('#kxko-activity');
    try {
      const hours = Math.max(1, Math.min(168, Number($('#kxko-activity-period').value) || 3));
      const since = new Date(Date.now() - hours * 3600000).toISOString();
      const rows = await api().call(`/rest/v1/kxko_activities?select=id,kind,summary,details,occurred_at,outcome&occurred_at=gte.${encodeURIComponent(since)}&order=occurred_at.desc&limit=300`);
      box.innerHTML = rows.length ? rows.map((row) => {
        const imageUrl = safeKxkoRenderUrl(row.details);
        const image = imageUrl
          ? `<a class="kxko-render-link" href="${esc(imageUrl)}" target="_blank" rel="noopener noreferrer"><img class="kxko-render-image" src="${esc(imageUrl)}" alt="Blender render for ${esc(row.summary)}" loading="lazy" decoding="async"><span class="muted small">Open full-size Blender render</span></a>`
          : '';
        if (row.kind === 'api_call') {
          const d = row.details && typeof row.details === 'object' ? row.details : {};
          const field = (label, value) => value !== undefined && value !== null && value !== ''
            ? `<span class="kxko-api-chip"><small>${esc(label)}</small><b>${esc(String(value))}</b></span>` : '';
          const apiInfo = [
            field('Stage', d.stage),
            field('Provider', d.provider),
            field('Model', d.model),
            field('Credential', d.credential),
            field('HTTP', d.http_status || (row.outcome === 'running' ? 'In progress' : 'Not returned')),
            field('Duration', Number.isFinite(Number(d.elapsed_ms)) && d.elapsed_ms !== undefined ? `${d.elapsed_ms} ms` : ''),
          ].filter(Boolean).join('');
          return `<article class="kxko-record kxko-api-attempt"><div class="kxko-api-heading"><strong>API attempt · ${esc(row.outcome)}</strong><span class="muted small">${fmt(row.occurred_at)}</span></div><p>${esc(row.summary)}</p><div class="kxko-api-grid">${apiInfo}</div>${d.detail ? `<p class="kxko-api-error">${esc(d.detail)}</p>` : ''}<details><summary>Technical details</summary><pre>${esc(JSON.stringify(d, null, 2))}</pre></details></article>`;
        }
        const labels = {
          roblox_studio: 'Roblox Studio',
          diary: 'Diary entry',
          phone_reply: 'Message sent to you',
          phone_question: 'Question for you',
          read_file: 'Read project file',
          write_file: 'Updated project file',
          browser_search: 'Research',
          browser_open: 'Opened webpage',
          create_blender_scene: 'Created Blender scene',
          add_blender_objects: 'Updated Blender scene',
          api_call: 'AI model / API attempt'
        };
        const title = labels[row.kind] || String(row.kind || 'Work').replaceAll('_', ' ');
        const outcomeLabel = row.outcome === 'succeeded' ? 'Completed' : row.outcome === 'failed' ? 'Failed' : row.outcome === 'running' ? 'In progress' : row.outcome;
        const details = row.details && typeof row.details === 'object' ? row.details : {};
        const resultDetail = typeof details.result === 'string' ? details.result : '';
        const detailBlock = resultDetail || (row.details ? JSON.stringify(row.details, null, 2) : '');
        return `<article class="kxko-record"><strong>${esc(title)} · ${esc(outcomeLabel)}</strong><span class="muted small">${fmt(row.occurred_at)}</span><p>${esc(row.summary || 'Work recorded.')}</p>${image}${detailBlock ? `<details><summary>Technical details</summary><pre>${esc(detailBlock)}</pre></details>` : ''}</article>`;
      }).join('') : '<p>No recorded activity in this period.</p>';
      await loadArtifacts();
    } catch (err) { box.textContent = `Could not load activity: ${err.message}`; }
  }

  async function loadPermissions() {
    const box = $('#kxko-permissions');
    try {
      const rows = await api().call('/rest/v1/kxko_permission_requests?select=id,summary,reason,action,status,requested_at,expires_at,decided_at&order=requested_at.desc&limit=100');
      box.innerHTML = rows.length ? rows.map((row) => `<article class="kxko-record"><strong>${esc(row.summary)}</strong><span class="muted small">${esc(row.status)} · requested ${fmt(row.requested_at)} · expires ${fmt(row.expires_at)}</span><p>${esc(row.reason)}</p><details><summary>Requested action</summary><pre>${esc(JSON.stringify(row.action, null, 2))}</pre></details>${row.status === 'pending' ? `<div class="kxko-actions"><button class="btn small primary" data-kxko-permission="${esc(row.id)}" data-decision="approved">Approve once</button><button class="btn small danger" data-kxko-permission="${esc(row.id)}" data-decision="rejected">Reject</button>` : ''}</article>`).join('') : '<p>No permission requests.</p>';
      const audit = await api().call('/rest/v1/kxko_permission_audit?select=id,request_id,from_status,to_status,actor,created_at&order=created_at.desc&limit=100');
      $('#kxko-permission-audit').innerHTML = audit.length ? audit.map((row) => `<article class="kxko-record"><strong>${esc(row.from_status)} → ${esc(row.to_status)}</strong><span class="muted small">${esc(row.actor)} · ${fmt(row.created_at)}</span><p>Request ${esc(row.request_id)}</p></article>`).join('') : '<p>No permission decisions recorded.</p>';
    } catch (err) { box.textContent = `Could not load permission history: ${err.message}`; }
  }

  function messageQueue() { try { return JSON.parse(localStorage.getItem('kxko.phone.queue') || '[]'); } catch (_) { return []; } }
  function saveMessageQueue(queue) { try { localStorage.setItem('kxko.phone.queue', JSON.stringify(queue.slice(-50))); } catch (_) {} }
  async function sendKxkoMessage(body, messageType = 'message', replyTo = null) {
    const value = body.trim();
    if (!value) return;
    const queue = messageQueue();
    let ownerId = api().session()?.user_id;
    if (!ownerId) {
      try { ownerId = JSON.parse(atob(api().session()?.access_token?.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub; } catch (_) {}
    }
    const row = { id: crypto.randomUUID(), client_id: crypto.randomUUID(), owner_id: ownerId || null, sender: 'user', message_type: messageType, body: value, reply_to: replyTo, conversation_id: conversationId || crypto.randomUUID() };
    if (!row.owner_id) throw new Error('Your signed-in account could not be confirmed. Please sign in again.');
    if (!navigator.onLine) { queue.push(row); saveMessageQueue(queue); setMsg($('#kxko-message-status'), 'Saved on this phone; it will send when online.', true); return; }
    await api().call('/rest/v1/kxko_conversations?on_conflict=id', { method: 'POST', body: { id: row.conversation_id, owner_id: row.owner_id }, prefer: 'resolution=ignore-duplicates,return=minimal' });
    await api().call('/rest/v1/kxko_messages', { method: 'POST', body: row, prefer: 'return=minimal' });
    conversationId = row.conversation_id;
    setMsg($('#kxko-message-status'), 'Sent to Kxko.', true);
    await loadKxko();
  }

  async function flushQueuedMessages() {
    if (!navigator.onLine) return;
    const queue = messageQueue();
    if (!queue.length) return;
    const unsent = [];
    for (const row of queue) {
      try {
        if (!row.id || !row.client_id || !row.owner_id) throw new Error('Offline message needs a fresh sign-in.');
        await api().call('/rest/v1/kxko_conversations?on_conflict=id', { method: 'POST', body: { id: row.conversation_id, owner_id: row.owner_id }, prefer: 'resolution=ignore-duplicates,return=minimal' });
        await api().call('/rest/v1/kxko_messages', { method: 'POST', body: row, prefer: 'return=minimal' });
      }
      catch (_) { unsent.push(row); }
    }
    saveMessageQueue(unsent);
    if (queue.length !== unsent.length) {
      const status = $('#kxko-message-status');
      if (status) status.textContent = 'Offline messages sent.';
    }
  }

  $('#kxko-message-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = $('#kxko-message');
    try { await sendKxkoMessage(input.value); input.value = ''; }
    catch (err) { setMsg($('#kxko-message-status'), `Could not send: ${err.message}`, false); }
  });
  $('#kxko-activity-period')?.addEventListener('change', loadActivity);
  $('#kxko-refresh')?.addEventListener('click', loadKxko);
  $('#kxko-stop')?.addEventListener('click', async () => {
    try { await sendKxkoMessage('not today'); setMsg($('#kxko-message-status'), 'Stop sent. Kxko will pause autonomous work.', true); }
    catch (err) { setMsg($('#kxko-message-status'), `Could not stop Kxko: ${err.message}`, false); }
  });
  window.addEventListener('online', flushQueuedMessages);
  if (refreshTimer) clearInterval(refreshTimer);
  // Keep polling while the Kxko panel is selected, including a background tab.
  // Browser throttling still applies; this is not a substitute for server push.
  refreshTimer = setInterval(() => { if (isAdmin() && active === 'kxko') loadKxko(); }, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && isAdmin() && active === 'kxko') loadKxko();
  });

  // Edit blocks: a hidden form under each item, opened by its Edit button.
  const editBlock = (id, body) => `<div class="admin-edit hidden" data-edit-block="${esc(id)}">${body}</div>`;
  const toggleEdit = (id) => document.querySelector(`[data-edit-block="${id}"]`)?.classList.toggle('hidden');

  // ---------- examples ----------
  async function loadExamples() {
    const box = $('#examples-list');
    box.textContent = 'Loading…';
    try {
      const rows = await api().call('/rest/v1/examples?select=id,title,description,image_url,created_at&order=created_at.desc');
      if (!rows.length) { box.textContent = 'No examples yet.'; return; }
      box.innerHTML = rows.map((ex) => `
        <div class="admin-item">
          <div class="admin-row">
            <img class="admin-thumb" src="${esc(ex.image_url)}" alt="">
            <div class="admin-grow">
              <strong>${esc(ex.title)}</strong>
              <div class="muted small">${esc(ex.description || '')}</div>
              <div class="muted small">${fmt(ex.created_at)}</div>
            </div>
            <button class="btn small" data-edit-toggle="${esc(ex.id)}">Edit</button>
            <button class="btn small danger" data-del-example="${esc(ex.id)}">Delete</button>
          </div>
          ${editBlock(ex.id, `
            <label class="admin-label">Title<input id="ex-edit-title-${esc(ex.id)}" value="${val(ex.title)}" maxlength="120"></label>
            <label class="admin-label">Description<textarea id="ex-edit-desc-${esc(ex.id)}" maxlength="1000">${val(ex.description)}</textarea></label>
            <button class="btn small primary" data-save-example="${esc(ex.id)}">Save</button>`)}
        </div>`).join('');
    } catch (err) { box.textContent = `Could not load: ${err.message}`; }
  }

  $('#example-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#ex-msg'), btn = $('#ex-btn');
    const file = $('#ex-file').files[0];
    if (!file) return setMsg(msg, 'Choose an image first.', false);
    btn.disabled = true;
    setMsg(msg, 'Uploading…', true);
    try {
      await api().ensureFresh();
      const safe = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
      const path = `${Date.now()}-${safe}`;
      const res = await fetch(`${api().SB.url}/storage/v1/object/${BUCKET}/${encodeURIComponent(path)}`, {
        method: 'POST',
        headers: { apikey: api().SB.key, Authorization: `Bearer ${api().session().access_token}`, 'Content-Type': file.type || 'application/octet-stream' },
        body: file,
      });
      if (!res.ok) throw new Error(`upload failed (${res.status})`);
      const url = `${api().SB.url}/storage/v1/object/public/${BUCKET}/${encodeURIComponent(path)}`;
      await api().call('/rest/v1/examples', {
        method: 'POST',
        body: { title: $('#ex-title').value.trim(), description: $('#ex-desc').value.trim(), image_url: url },
        prefer: 'return=minimal',
      });
      $('#example-form').reset();
      setMsg(msg, 'Example added.', true);
      loadExamples();
    } catch (err) {
      setMsg(msg, `Upload failed: ${err.message}`, false);
    } finally { btn.disabled = false; }
  });

  // ---------- reviews ----------
  async function loadReviews() {
    const box = $('#reviews-list');
    box.textContent = 'Loading…';
    try {
      const rows = await api().call('/rest/v1/reviews?select=id,name,rating,message,created_at,file_url,image_url&order=created_at.desc');
      if (!rows.length) { box.textContent = 'No reviews yet.'; return; }

      // Older reviews may store one image directly on the review; newer uploads
      // can also be stored as multiple rows in the related review-images table.
      let relatedImages = [];
      try {
        relatedImages = await api().call('/rest/v1/review-images?select=review_id,image_url&order=id.asc');
      } catch (imageError) {
        console.warn('Could not load related review photos:', imageError);
      }
      const imagesByReview = new Map();
      relatedImages.forEach((item) => {
        const key = String(item.review_id);
        if (!imagesByReview.has(key)) imagesByReview.set(key, []);
        imagesByReview.get(key).push(item.image_url);
      });

      const safeReviewImageUrl = (candidate) => {
        if (typeof candidate !== 'string' || candidate.length > 2048) return null;
        try {
          const image = new URL(candidate, api().SB.url);
          const backend = new URL(api().SB.url);
          if (image.protocol !== 'https:' || image.origin !== backend.origin) return null;
          if (!image.pathname.startsWith('/storage/v1/object/')) return null;
          if (!/\\.(png|jpe?g|webp|gif|avif)$/i.test(image.pathname)) return null;
          return image.href;
        } catch (_) { return null; }
      };

      box.innerHTML = rows.map((r) => {
        const photos = [...new Set([
          r.image_url,
          r.file_url,
          ...(imagesByReview.get(String(r.id)) || []),
        ].map(safeReviewImageUrl).filter(Boolean))];
        const photoMarkup = photos.length
          ? `<div class="review-photo-strip" aria-label="Photos attached to review">${photos.map((url, index) =>
              `<a class="review-photo-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img class="review-photo" src="${esc(url)}" alt="Review photo ${index + 1}" loading="lazy" decoding="async"></a>`
            ).join('')}</div>`
          : '';
        return `
        <div class="admin-item">
          <div class="admin-row">
            <div class="admin-grow">
              <strong>${esc(r.name || 'Anonymous')}</strong>
              <span class="muted small"> · ${'★'.repeat(Number(r.rating) || 0)} · ${fmt(r.created_at)}</span>
              <div>${esc(r.message || '')}</div>
            </div>
            <button class="btn small" data-edit-toggle="${esc(r.id)}">Edit</button>
            <button class="btn small danger" data-del-review="${esc(r.id)}">Delete</button>
          </div>
          ${photoMarkup}
          ${editBlock(r.id, `
            <label class="admin-label">Name<input id="rv-name-${esc(r.id)}" value="${val(r.name)}" maxlength="80"></label>
            <label class="admin-label">Rating
              <select id="rv-rating-${esc(r.id)}">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${Number(r.rating) === n ? 'selected' : ''}>${n}</option>`).join('')}</select>
            </label>
            <label class="admin-label">Message<textarea id="rv-msg-${esc(r.id)}" maxlength="1000">${val(r.message)}</textarea></label>
            <button class="btn small primary" data-save-review="${esc(r.id)}">Save</button>`)}
        </div>`;
      }).join('');
    } catch (err) { box.textContent = `Could not load: ${err.message}`; }
  }

  // ---------- questions ----------
  async function loadQuestions() {
    const box = $('#questions-list');
    box.textContent = 'Loading…';
    try {
      const rows = await api().call('/rest/v1/questions?select=id,question,contact,status,answer,created_at&order=created_at.desc');
      if (!rows.length) { box.textContent = 'No questions yet.'; return; }
      box.innerHTML = rows.map((q) => {
        const statuses = [...new Set([q.status || 'Pending', ...QUESTION_STATUSES])];
        return `
        <div class="admin-item">
          <strong>${esc(q.question)}</strong>
          <div class="muted small">${esc(q.contact || 'no contact')} · ${fmt(q.created_at)}</div>
          <label class="admin-label">Answer<textarea data-answer="${esc(q.id)}">${val(q.answer)}</textarea></label>
          <div class="admin-row">
            <select data-q-status="${esc(q.id)}">${statuses.map((s) => `<option ${q.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
            <button class="btn small primary" data-save-question="${esc(q.id)}">Save</button>
          </div>
        </div>`;
      }).join('');
    } catch (err) { box.textContent = `Could not load: ${err.message}`; }
  }

  // ---------- requests ----------
  async function loadRequests() {
    const box = $('#requests-list');
    box.textContent = 'Loading…';
    try {
      const rows = await api().call('/rest/v1/requests?select=id,name,email,type,size,description,status,price_offer,request_code,created_at&order=created_at.desc');
      if (!rows.length) { box.textContent = 'No requests yet.'; return; }
      const counts = {};
      rows.forEach((r) => { const k = r.status || 'Pending'; counts[k] = (counts[k] || 0) + 1; });
      const statTiles = [['All', rows.length], ...REQUEST_STATUSES.map((s) => [s, counts[s] || 0])]
        .map(([label, n]) => `<div class="biz-stat"><span>${esc(label)}</span><b>${n}</b></div>`).join('');
      box.innerHTML = `<div class="biz-stats">${statTiles}</div>` + rows.map((r) => {
        const statuses = [...new Set([r.status || 'Pending', ...REQUEST_STATUSES])];
        const types = [...new Set([r.type || 'Diagram', ...REQUEST_TYPES])];
        return `
        <div class="admin-item">
          <strong>${esc(r.name)}</strong>
          <span class="muted small"> · ${esc(r.request_code || '')} · ${fmt(r.created_at)}</span>
          <div class="muted small">${esc(r.email || 'no email')} · ${esc(r.type || '')} ${esc(r.size || '')}${r.price_offer ? ` · offer ${esc(r.price_offer)}` : ''}</div>
          <div>${esc(r.description || '')}</div>
          <div class="admin-row" style="margin-top:8px">
            <select data-req-status="${esc(r.id)}">${statuses.map((s) => `<option ${r.status === s ? 'selected' : ''}>${esc(s)}</option>`).join('')}</select>
            <button class="btn small primary" data-save-request-status="${esc(r.id)}">Save status</button>
            <button class="btn small" data-edit-toggle="${esc(r.id)}">Edit details</button>
          </div>
          ${editBlock(r.id, `
            <label class="admin-label">Name<input id="rq-name-${esc(r.id)}" value="${val(r.name)}" maxlength="80"></label>
            <label class="admin-label">Email<input id="rq-email-${esc(r.id)}" value="${val(r.email)}" maxlength="120"></label>
            <label class="admin-label">Type
              <select id="rq-type-${esc(r.id)}">${types.map((t) => `<option ${r.type === t ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
            </label>
            <label class="admin-label">Size<input id="rq-size-${esc(r.id)}" value="${val(r.size)}" maxlength="40"></label>
            <label class="admin-label">Price offer<input id="rq-price-${esc(r.id)}" value="${val(r.price_offer)}" maxlength="40"></label>
            <label class="admin-label">Description<textarea id="rq-desc-${esc(r.id)}" maxlength="2000">${val(r.description)}</textarea></label>
            <button class="btn small primary" data-save-request="${esc(r.id)}">Save details</button>`)}
        </div>`;
      }).join('');
    } catch (err) { box.textContent = `Could not load: ${err.message}`; }
  }

  // ---------- one click handler for everything ----------
  document.addEventListener('click', async (e) => {
    const t = e.target;
    const id = (attr) => t.closest(`[${attr}]`)?.getAttribute(attr);
    const q = (sel) => document.querySelector(sel);

    const editId = id('data-edit-toggle');
    if (editId) return toggleEdit(editId);

    const delEx = id('data-del-example');
    if (delEx && confirm('Delete this example?')) {
      try { await api().call(`/rest/v1/examples?id=eq.${encodeURIComponent(delEx)}`, { method: 'DELETE' }); loadExamples(); } catch (err) { alert(err.message); }
      return;
    }
    const saveEx = id('data-save-example');
    if (saveEx) {
      try {
        await api().call(`/rest/v1/examples?id=eq.${encodeURIComponent(saveEx)}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { title: q(`#ex-edit-title-${saveEx}`).value.trim(), description: q(`#ex-edit-desc-${saveEx}`).value.trim() },
        });
        loadExamples();
      } catch (err) { alert(err.message); }
      return;
    }

    const delRv = id('data-del-review');
    if (delRv && confirm('Delete this review?')) {
      try { await api().call(`/rest/v1/reviews?id=eq.${encodeURIComponent(delRv)}`, { method: 'DELETE' }); loadReviews(); } catch (err) { alert(err.message); }
      return;
    }
    const saveRv = id('data-save-review');
    if (saveRv) {
      try {
        await api().call(`/rest/v1/reviews?id=eq.${encodeURIComponent(saveRv)}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { name: q(`#rv-name-${saveRv}`).value.trim(), rating: Number(q(`#rv-rating-${saveRv}`).value), message: q(`#rv-msg-${saveRv}`).value.trim() },
        });
        loadReviews();
      } catch (err) { alert(err.message); }
      return;
    }

    const saveQ = id('data-save-question');
    if (saveQ) {
      const answer = q(`[data-answer="${saveQ}"]`).value.trim();
      const status = q(`[data-q-status="${saveQ}"]`).value;
      try {
        await api().call(`/rest/v1/questions?id=eq.${encodeURIComponent(saveQ)}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: { answer, status, answered_at: status === 'Answered' ? new Date().toISOString() : null },
        });
        loadQuestions();
      } catch (err) { alert(err.message); }
      return;
    }

    const saveStatus = id('data-save-request-status');
    if (saveStatus) {
      try {
        await api().call(`/rest/v1/requests?id=eq.${encodeURIComponent(saveStatus)}`, {
          method: 'PATCH', prefer: 'return=minimal', body: { status: q(`[data-req-status="${saveStatus}"]`).value },
        });
        loadRequests();
      } catch (err) { alert(err.message); }
      return;
    }
    const saveReq = id('data-save-request');
    if (saveReq) {
      try {
        await api().call(`/rest/v1/requests?id=eq.${encodeURIComponent(saveReq)}`, {
          method: 'PATCH', prefer: 'return=minimal',
          body: {
            name: q(`#rq-name-${saveReq}`).value.trim(),
            email: q(`#rq-email-${saveReq}`).value.trim() || null,
            type: q(`#rq-type-${saveReq}`).value,
            size: q(`#rq-size-${saveReq}`).value.trim() || null,
            price_offer: q(`#rq-price-${saveReq}`).value.trim() || null,
            description: q(`#rq-desc-${saveReq}`).value.trim(),
          },
        });
        loadRequests();
      } catch (err) { alert(err.message); }
    }
  });

  document.addEventListener('submit', async (event) => {
    const form = event.target.closest('[data-kxko-answer]');
    if (!form) return;
    event.preventDefault();
    const questionId = form.dataset.kxkoAnswer;
    const answer = form.querySelector('textarea').value;
    try {
      await sendKxkoMessage(answer, 'answer', questionId);
      await api().call(`/rest/v1/kxko_messages?id=eq.${encodeURIComponent(questionId)}&status=eq.pending`, {
        method: 'PATCH', body: { status: 'answered' }, prefer: 'return=minimal',
      });
      await loadKxko();
    } catch (err) { alert(`Could not answer the question: ${err.message}`); }
  });

  document.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-kxko-read], [data-kxko-dismiss], [data-kxko-permission]');
    if (!target) return;
    try {
      if (target.dataset.kxkoRead) {
        await api().call(`/rest/v1/kxko_notifications?id=eq.${encodeURIComponent(target.dataset.kxkoRead)}&read_at=is.null`, {
          method: 'PATCH', body: { read_at: new Date().toISOString() }, prefer: 'return=minimal',
        });
        // Acknowledged notifications disappear from the dashboard immediately.
        target.closest('.kxko-record')?.remove();
        if (!$('#kxko-notifications')?.querySelector('[data-kxko-read]')) {
          const box = $('#kxko-notifications');
          if (box) box.innerHTML = '<p>No notifications.</p>';
          $('#kxko-notification-count')?.classList.add('hidden');
        }
      } else if (target.dataset.kxkoDismiss) {
        if (!confirm('Dismiss this question?')) return;
        await api().call(`/rest/v1/kxko_messages?id=eq.${encodeURIComponent(target.dataset.kxkoDismiss)}&status=eq.pending`, {
          method: 'PATCH', body: { status: 'dismissed' }, prefer: 'return=minimal',
        });
      } else if (target.dataset.kxkoPermission) {
        const decision = target.dataset.decision;
        const wording = decision === 'approved' ? 'Approve this exact action once?' : 'Reject this action?';
        if (!confirm(wording)) return;
        await api().call(`/rest/v1/kxko_permission_requests?id=eq.${encodeURIComponent(target.dataset.kxkoPermission)}&status=eq.pending&expires_at=gt.${encodeURIComponent(new Date().toISOString())}`, {
          method: 'PATCH', body: { status: decision, decided_at: new Date().toISOString() }, prefer: 'return=minimal',
        });
      }
      await loadKxko();
    } catch (err) { alert(`Could not save your response: ${err.message}`); }
  });

  window.KB_ADMIN = { refresh, isAdmin };
})();
