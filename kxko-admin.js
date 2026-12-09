/* Kxko dashboard inside the owner Admin tab. It reads the kxko_* tables under the
   owner's row-level security, and writes only what those policies allow: owner chat
   messages, permission decisions and notification read marks. Owner only. */
(() => {
  'use strict';

  const POLL_MS = 30000;
  const ROUTINE_KINDS = new Set(['list_files']);

  const $ = (s) => document.querySelector(s);
  const api = () => window.kbApi;
  const esc = (v) => api().esc(v ?? '');
  const panelEl = () => document.getElementById('admin-kxko');
  const isAdmin = () => api().isOwner() && api().moduleOn('admin');
  // app.js stores the decoded Supabase identity as a flat user_id field.
  // Some Supabase clients expose session.user.id instead, so support both shapes.
  const ownerId = () => {
    const session = api().session();
    if (session?.user_id || session?.user?.id) return session.user_id || session.user.id;
    try {
      const payload = session?.access_token?.split('.')[1];
      if (!payload) return null;
      const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
      return JSON.parse(atob(base64)).sub || null;
    } catch (_) {
      return null;
    }
  };
  const live = () => panelEl() && !panelEl().classList.contains('hidden') &&
    document.getElementById('view-admin')?.classList.contains('active');

  const fmt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
  const ago = (iso) => {
    if (!iso) return '—';
    const s = (Date.now() - new Date(iso).getTime()) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return Math.floor(s / 86400) + ' d ago';
  };
  const truncate = (s, n) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const bytes = (n) => {
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1048576).toFixed(1) + ' MB';
  };
  const pending = (p) => p.status === 'pending' && new Date(p.expires_at).getTime() > Date.now();

  const view = { data: null, draft: '', filter: 'all', showRoutine: false };
  let timer = null;
  let consecutiveLoadFailures = 0;
  let retryAfter = 0;
  let refreshInFlight = false;

  function setMsg(text, ok) {
    const el = document.getElementById('kx-msg');
    if (!el) return;
    el.textContent = text;
    el.className = `admin-msg ${ok ? 'ok' : 'bad'}`;
  }

  // ---------- data ----------
  async function fetchData() {
    await api().ensureFresh?.();
    const queries = [
      ['activities', '/rest/v1/kxko_activities?select=id,kind,summary,outcome,occurred_at&order=occurred_at.desc&limit=80'],
      ['permissions', '/rest/v1/kxko_permission_requests?select=id,summary,reason,action,status,requested_at,expires_at&order=requested_at.desc&limit=20'],
      ['permission rules', '/rest/v1/kxko_permission_rules?select=id,action_hash,action,summary,created_at&order=created_at.desc&limit=100'],
      ['10-hour permission mode', '/rest/v1/kxko_permission_mode?select=allow_until,updated_at&limit=1'],
      ['messages', '/rest/v1/kxko_messages?select=id,conversation_id,sender,body,status,created_at&order=created_at.desc&limit=40'],
      ['thoughts', '/rest/v1/kxko_thoughts?select=id,category,body,created_at&category=neq.diary&order=created_at.desc&limit=12'],
      ['diary', '/rest/v1/kxko_thoughts?select=id,category,body,created_at&category=eq.diary&order=created_at.desc&limit=12'],
      ['notifications', '/rest/v1/kxko_notifications?select=id,kind,title,body,created_at,read_at&order=created_at.desc&limit=20'],
      ['artifacts', '/rest/v1/kxko_artifacts?select=id,title,description,file_name,mime_type,size_bytes,bucket_id,object_path,created_at&order=created_at.desc&limit=12'],
      ['conversations', '/rest/v1/kxko_conversations?select=id,updated_at&order=updated_at.desc&limit=1'],
    ];
    // One missing/temporarily unavailable table must not blank the entire card.
    // In particular, keep the permission panel renderable if a secondary feed
    // (thoughts, artifacts, notifications) is unavailable.
    const results = await Promise.allSettled(queries.map(([, url]) => api().call(url)));
    const values = {};
    const errors = [];
    results.forEach((result, index) => {
      const [name] = queries[index];
      if (result.status === 'fulfilled') {
        values[name] = Array.isArray(result.value) ? result.value : [];
      } else {
        values[name] = [];
        errors.push(name + ': ' + String(result.reason?.message || result.reason || 'load failed'));
      }
    });
    view.data = {
      activities: values.activities,
      permissions: values.permissions,
      permissionRules: values['permission rules'],
      permissionMode: values['10-hour permission mode']?.[0] ?? null,
      messages: values.messages,
      thoughts: values.thoughts,
      diary: values.diary,
      notifications: values.notifications,
      artifacts: values.artifacts,
      conversations: values.conversations,
      loadErrors: errors,
    };
  }

  function summarize(d) {
    const day = Date.now() - 864e5;
    const acts = d.activities.filter((a) => !ROUTINE_KINDS.has(a.kind));
    const last = acts[0] || d.activities[0];
    const last24 = acts.filter((a) => new Date(a.occurred_at).getTime() > day);
    const lastOwner = d.messages.find((m) => m.sender === 'user');
    const lastKxko = d.messages.find((m) => m.sender === 'kxko');
    const waiting = !!lastOwner && (!lastKxko || new Date(lastOwner.created_at) > new Date(lastKxko.created_at));
    return {
      last,
      last24: last24.length,
      failed24: last24.filter((a) => a.outcome === 'failed').length,
      pending: d.permissions.filter(pending).length,
      unread: d.notifications.filter((n) => !n.read_at).length,
      waiting,
      lastOwner,
      plan: d.thoughts.find((t) => t.category === 'reflection'),
    };
  }

  // ---------- rendering ----------
  function tile(label, value, hint, tone = '') {
    return `<div class="kx-tile ${tone}"><span>${esc(label)}</span><b>${esc(value)}</b><small>${esc(hint)}</small></div>`;
  }

  function renderStatus(s) {
    return `
      <div class="kx-tiles">
        ${tile('Last action', s.last ? ago(s.last.occurred_at) : '—', s.last ? truncate(s.last.summary, 60) : 'no activity yet')}
        ${tile('Actions, 24 h', s.last24, 'without file checks')}
        ${tile('Failed, 24 h', s.failed24, 'same window', s.failed24 ? 'bad' : '')}
        ${tile('Waiting for you', s.pending, 'permission requests', s.pending ? 'warn' : '')}
        ${tile('Unread alerts', s.unread, 'notifications', s.unread ? 'warn' : '')}
        ${tile('Chat', s.waiting ? 'Reply due' : 'Up to date', s.lastOwner ? 'your last message ' + ago(s.lastOwner.created_at) : 'no messages yet', s.waiting ? 'warn' : '')}
      </div>
      ${s.plan ? `<div class="kx-plan"><span class="muted small">Current plan · ${esc(ago(s.plan.created_at))}</span><p>${esc(truncate(s.plan.body, 400))}</p></div>` : ''}`;
  }

  function renderChat(messages) {
    if (!messages.length) return '<p class="muted small">No messages yet. Write one below.</p>';
    return messages.slice(0, 30).reverse().map((m) => `
      <div class="kx-msg ${m.sender === 'user' ? 'me' : 'kxko'}">
        <div>${esc(m.body || '(no text)')}</div>
        <div class="muted small">${m.sender === 'user' ? 'You' : 'Kxko'} · ${esc(fmt(m.created_at))}</div>
      </div>`).join('');
  }

  function renderPermissions(list, rules, mode) {
    const allowAllActive = Date.parse(mode?.allow_until || '') > Date.now();
    const modePanel = `
      <div class="kx-card">
        <div class="kx-card-head"><strong>Temporary allow-all</strong><span class="kx-badge ${allowAllActive ? 'approved' : 'pending'}">${allowAllActive ? 'active' : 'off'}</span></div>
        <div class="small">${allowAllActive
          ? 'Automatic approvals are active until ' + esc(fmt(mode.allow_until)) + '.'
          : 'Automatically approve permission requests for the next 10 hours, including shell commands and external-file operations.'}</div>
        <p class="muted small">Account creation and messages to real people still need a separate exact approval. Normal action validation and Windows/UAC prompts remain in place.</p>
        <div class="row">${allowAllActive
          ? '<button class="btn danger small" data-kx="disable-allow-all">Turn off allow-all</button>'
          : '<button class="btn primary small" data-kx="enable-allow-all">Allow everything for 10 hours</button>'}</div>
      </div>`;
    const rulesPanel = rules.length ? `
      <div class="kx-card">
        <strong>Always-allowed exact actions</strong>
        <p class="muted small">Only the exact saved action payload is covered. Changed commands, targets, or arguments need approval again.</p>
        ${rules.map((rule) => `
          <div class="kx-row">
            <div class="kx-row-head"><b>${esc(rule.summary || 'Saved action')}</b><button class="btn danger small" data-kx="revoke-rule" data-id="${esc(rule.id)}">Revoke</button></div>
            <div class="muted small">Saved ${esc(ago(rule.created_at))}</div>
            <details><summary class="small">Saved action</summary><pre class="kx-pre">${esc(JSON.stringify(rule.action, null, 2))}</pre></details>
          </div>`).join('')}
      </div>` : '';
    const requestPanel = list.length ? list.map((p) => {
      const canDecide = pending(p);
      const envelope = p.action && typeof p.action === 'object' ? p.action : {};
      const requestedAction = envelope.action && typeof envelope.action === 'object' ? envelope.action : {};
      const canAlwaysAllow = canDecide && requestedAction.type !== 'external_interaction' &&
        typeof envelope.hash === 'string' && envelope.hash.length > 0;
      const autoLabel = envelope.authorization_mode === 'always_allowed'
        ? ' · always allowed'
        : envelope.authorization_mode === 'temporary_10h' ? ' · 10-hour mode' : '';
      return `
        <div class="kx-card">
          <div class="kx-card-head"><strong>${esc(p.summary)}</strong><span class="kx-badge ${esc(p.status)}">${esc(p.status)}</span></div>
          <div class="small">${esc(truncate(p.reason, 300))}${esc(autoLabel)}</div>
          <div class="muted small">requested ${esc(ago(p.requested_at))}${p.expires_at ? ' · expires ' + esc(fmt(p.expires_at)) : ''}</div>
          <details><summary class="small">Exact action</summary><pre class="kx-pre">${esc(JSON.stringify(p.action, null, 2))}</pre></details>
          ${canDecide ? `<div class="row"><button class="btn primary small" data-kx="approve" data-id="${esc(p.id)}">Approve once</button><button class="btn danger small" data-kx="reject" data-id="${esc(p.id)}">Reject</button>${canAlwaysAllow ? `<button class="btn small" data-kx="allow-exact" data-id="${esc(p.id)}">Always allow this exact action</button>` : ''}</div>` : ''}
        </div>`;
    }).join('') : '<p class="muted small">No permission requests.</p>';
    return modePanel + rulesPanel + requestPanel;
  }

  function renderActivities(acts) {
    const routineCount = acts.filter((a) => ROUTINE_KINDS.has(a.kind)).length;
    const rows = acts
      .filter((a) => view.showRoutine || !ROUTINE_KINDS.has(a.kind))
      .filter((a) => view.filter === 'all' || a.outcome === 'failed')
      .slice(0, 40);
    const chip = (value, label) => `<button class="filter ${view.filter === value ? 'on' : ''}" data-kx="filter" data-value="${value}">${label}</button>`;
    return `
      <div class="kx-toolbar">
        ${chip('all', 'All')}${chip('failed', 'Failed')}
        <label class="toggle small"><input type="checkbox" data-kx="show-routine" ${view.showRoutine ? 'checked' : ''}> Show file checks (${routineCount})</label>
      </div>
      ${rows.length ? rows.map((a) => {
        const labels = {
          roblox_studio: 'Roblox Studio',
          diary: 'Diary entry',
          phone_reply: 'Message sent to you',
          phone_question: 'Question for you',
          browser_search: 'Web research',
          browser_open: 'Opened webpage',
          read_file: 'Read project file',
          write_file: 'Updated project file',
          api_call: 'AI model / API attempt'
        };
        const outcomes = {
          succeeded: 'Completed',
          failed: 'Failed',
          running: 'In progress',
          WAITING_FOR_APPROVAL: 'Waiting for approval',
          DEFERRED: 'Deferred',
          SUCCESS_NOT_PLAYING: 'Studio connected · not playing',
          SUCCESS_WITH_DIAGNOSTICS: 'Completed · diagnostics found'
        };
        const title = labels[a.kind] || String(a.kind || 'Work').replaceAll('_', ' ');
        return `
        <div class="kx-row">
          <div class="kx-row-head"><b>${esc(title)}</b><span class="kx-badge ${esc(String(a.outcome).toLowerCase())}">${esc(outcomes[a.outcome] || a.outcome)}</span><span class="muted small">${esc(fmt(a.occurred_at))}</span></div>
          <div class="small">${esc(truncate(a.summary, 320))}</div>
        </div>`;
      }).join('') : '<p class="muted small">Nothing to show with these filters.</p>'}`;
  }

  const artifactUrls = new Map();

  async function fetchArtifactUrl(artifact) {
    if (artifactUrls.has(artifact.id)) return artifactUrls.get(artifact.id);
    await api().ensureFresh?.();
    const path = String(artifact.object_path).split('/').map(encodeURIComponent).join('/');
    const url = `${api().SB.url}/storage/v1/object/authenticated/${encodeURIComponent(artifact.bucket_id)}/${path}`;
    const res = await fetch(url, {
      headers: { apikey: api().SB.key, Authorization: `Bearer ${api().session().access_token}` },
    });
    if (!res.ok) throw new Error('download failed (' + res.status + ')');
    const objectUrl = URL.createObjectURL(await res.blob());
    artifactUrls.set(artifact.id, objectUrl);
    return objectUrl;
  }

  async function loadArtifactPreviews(list) {
    for (const artifact of list.filter((a) => String(a.mime_type || '').startsWith('image/'))) {
      const img = panelEl()?.querySelector(`img[data-kx-preview="${CSS.escape(String(artifact.id))}"]`);
      if (!img || img.dataset.loaded === 'true' || img.dataset.loading === 'true') continue;
      if (artifactUrls.has(artifact.id)) {
        img.src = artifactUrls.get(artifact.id);
        img.dataset.loaded = 'true';
        continue;
      }
      img.dataset.loading = 'true';
      try {
        const url = await fetchArtifactUrl(artifact);
        const current = panelEl()?.querySelector(`img[data-kx-preview="${CSS.escape(String(artifact.id))}"]`);
        if (current) {
          current.src = url;
          current.dataset.loaded = 'true';
        }
      } catch (err) {
        img.alt = 'Preview unavailable';
        img.dataset.error = 'true';
      }
    }
  }

  function renderArtifacts(list) {
    if (!list.length) return '<p class="muted small">No work images or files yet.</p>';
    return `<div class="kx-artifact-grid">${list.map((a) => {
      const isImage = String(a.mime_type || '').startsWith('image/');
      return `
        <article class="kx-artifact-card">
          ${isImage ? `<button class="kx-artifact-image-button" type="button" data-kx="open-artifact" data-id="${esc(a.id)}" aria-label="Open ${esc(a.title || a.file_name)}"><img data-kx-preview="${esc(a.id)}" alt="${esc(a.title || a.file_name || 'Kxko work image')}" loading="lazy"><span class="kx-image-hint">Open full size ↗</span></button>` : ''}
          <div class="kx-artifact-info">
            <strong>${esc(a.title || a.file_name)}</strong>
            <div class="muted small">${esc(a.mime_type || '')} ${esc(bytes(Number(a.size_bytes)))} · ${esc(fmt(a.created_at))}</div>
            ${a.description ? `<div class="small">${esc(truncate(a.description, 160))}</div>` : ''}
            ${!isImage ? `<button class="btn small" data-kx="open-artifact" data-id="${esc(a.id)}">Open file</button>` : ''}
          </div>
        </article>`;
    }).join('')}</div>`;
  }

  function section(key, title, meta, content, defaultOpen = true) {
    let saved = null;
    try { saved = localStorage.getItem('kxko-dashboard-section-' + key); } catch (_) {}
    const open = saved === null ? defaultOpen : saved === 'open';
    return `
      <details class="kx-section" data-kx-section="${esc(key)}" ${open ? 'open' : ''}>
        <summary class="kx-section-summary">
          <span><b>${esc(title)}</b>${meta ? `<small class="muted">${esc(meta)}</small>` : ''}</span>
          <span class="kx-section-chevron" aria-hidden="true">⌄</span>
        </summary>
        <div class="kx-section-content">${content}</div>
      </details>`;
  }

  function renderNotifications(list, unread) {
    if (!list.length) return '<p class="muted small">No notifications.</p>';
    return `
      ${unread ? `<div class="row" style="margin-bottom:8px"><button class="btn small" data-kx="mark-read">Mark all read</button></div>` : ''}
      ${list.slice(0, 10).map((n) => `
        <div class="kx-row ${n.read_at ? '' : 'unread'}">
          <div class="kx-row-head"><b>${esc(n.title)}</b><span class="kx-badge ${esc(n.kind)}">${esc(n.kind)}</span></div>
          <div class="small">${esc(truncate(n.body, 200))}</div>
          <div class="muted small">${esc(ago(n.created_at))}</div>
        </div>`).join('')}`;
  }

  function renderDiary(list) {
    if (!list.length) return '<p class="muted small">No diary entries yet. Kxko will add entries after meaningful work and discoveries.</p>';
    return list.map((entry) => `
      <div class="kx-row">
        <div class="kx-row-head"><b>Diary entry</b><span class="muted small">${esc(ago(entry.created_at))}</span></div>
        <div class="small">${esc(truncate(entry.body, 1200))}</div>
      </div>`).join('');
  }

  function renderThoughts(list) {
    if (!list.length) return '<p class="muted small">No thoughts yet.</p>';
    return list.map((t) => `
      <div class="kx-row">
        <div class="kx-row-head"><b>${esc(t.category)}</b><span class="muted small">${esc(ago(t.created_at))}</span></div>
        <div class="small kx-thought-body">${esc(t.body || '')}</div>
      </div>`).join('');
  }

  function render() {
    const el = panelEl();
    const d = view.data;
    if (!el || !d) return;

    // The dedicated Kxko tab owns the composer. This control card only refreshes
    // the recent message history and never replaces an active chat input.
    const previousChat = el.querySelector('.kx-chat');
    const previousChatScrollTop = previousChat?.scrollTop ?? 0;
    const wasNearBottom = previousChat
      ? previousChat.scrollHeight - previousChat.clientHeight - previousChat.scrollTop < 48
      : true;

    const s = summarize(d);
    const unreadCount = s.unread;
    const next = document.createElement('div');
    next.innerHTML = `
      <div id="kx-msg" class="admin-msg"></div>
      ${d.loadErrors?.length >= 10
        ? '<div class="admin-msg bad">Supabase Data API is unavailable (503). Kxko data is preserved server-side; this dashboard will retry automatically. <button class="btn small" type="button" data-kx="retry">Retry now</button></div>'
        : d.loadErrors?.length
          ? '<div class="admin-msg bad">Some Kxko feeds could not load: ' + esc(d.loadErrors.join(' · ')) + '. Other feeds remain available.</div>'
          : ''}
      ${section('permissions', 'Permissions & automatic approval', '10-hour allow-all, exact-action rules and pending requests.', renderPermissions(d.permissions, d.permissionRules || [], d.permissionMode), true)}
      ${section('status', 'Kxko status', 'updated ' + new Date().toLocaleTimeString() + ' · refreshes every 30 s', renderStatus(s), true)}
      ${section('chat', 'Recent conversation', s.waiting ? 'Kxko has not answered yet' : 'latest 30 messages', `
        <div class="kx-chat">
          ${renderChat(d.messages)}
          <div class="kx-open-chat-note">
            <p class="muted small">Use Kxko Chat for the full conversation and photo attachments.</p>
            <button class="btn primary" type="button" data-kx="open-chat">Open Kxko Chat</button>
          </div>
        </div>`, false)}
      ${section('activity', 'Activity', 'newest first', renderActivities(d.activities), false)}
      ${section('artifacts', 'Latest work', d.artifacts.length + ' images and files · previews shown here', renderArtifacts(d.artifacts), false)}
      ${section('notifications', 'Notifications', unreadCount + ' unread', renderNotifications(d.notifications, unreadCount), false)}
      ${section('thoughts', 'Thoughts', d.thoughts.length + ' latest', renderThoughts(d.thoughts), false)}
      ${section('diary', 'Diary', d.diary.length + ' latest entries', renderDiary(d.diary), false)}
    `;

    for (const freshSection of Array.from(next.querySelectorAll('details[data-kx-section]'))) {
      const key = freshSection.dataset.kxSection;
      const currentSection = el.querySelector(`details[data-kx-section="${CSS.escape(key)}"]`);

      if (key === 'chat' && currentSection) {
        // Update only the message history and metadata. The composer remains
        // continuously connected to the document and is not reset or refocused.
        const currentTitle = currentSection.querySelector('.kx-section-summary b');
        const freshTitle = freshSection.querySelector('.kx-section-summary b');
        if (currentTitle && freshTitle) currentTitle.textContent = freshTitle.textContent;

        const currentMeta = currentSection.querySelector('.kx-section-summary small');
        const freshMeta = freshSection.querySelector('.kx-section-summary small');
        if (currentMeta && freshMeta) currentMeta.textContent = freshMeta.textContent;
        else if (currentMeta && !freshMeta) currentMeta.remove();
        else if (!currentMeta && freshMeta) {
          currentSection.querySelector('.kx-section-summary > span')?.append(freshMeta);
        }

        const currentChat = currentSection.querySelector('.kx-chat');
        const freshChat = freshSection.querySelector('.kx-chat');
        if (currentChat && freshChat) currentChat.innerHTML = freshChat.innerHTML;
        if (currentChat) {
          currentChat.scrollTop = wasNearBottom
            ? currentChat.scrollHeight
            : Math.min(previousChatScrollTop, currentChat.scrollHeight);
        }
        continue;
      }

      if (currentSection) currentSection.replaceWith(freshSection);
      else el.append(freshSection);

      freshSection.addEventListener('toggle', () => {
        try {
          localStorage.setItem('kxko-dashboard-section-' + freshSection.dataset.kxSection, freshSection.open ? 'open' : 'closed');
        } catch (_) {}
      });
    }

    loadArtifactPreviews(d.artifacts);
  }

  // ---------- refresh and timer ----------
  async function refresh(force = false) {
    if (!isAdmin() || refreshInFlight) return;
    if (!force && Date.now() < retryAfter) return;
    refreshInFlight = true;
    try {
      await fetchData();
      const allFeedsUnavailable = (view.data?.loadErrors?.length || 0) >= 10;
      if (allFeedsUnavailable) {
        consecutiveLoadFailures += 1;
        const delay = Math.min(300000, 30000 * (2 ** Math.min(consecutiveLoadFailures, 4)));
        retryAfter = Date.now() + delay;
        render();
        setMsg('Supabase Data API is returning 503 errors. The dashboard will retry automatically in ' +
          Math.round(delay / 1000) + ' seconds. Use Retry now to check sooner.', false);
        return;
      }
      consecutiveLoadFailures = 0;
      retryAfter = 0;
      render();
    } catch (err) {
      setMsg('Could not load Kxko data: ' + err.message, false);
    } finally {
      refreshInFlight = false;
    }
  }

  function startTimer() {
    stopTimer();
    timer = setInterval(() => {
      if (live()) refresh();
      else stopTimer();
    }, POLL_MS);
  }

  function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
  }

  // ---------- actions ----------
  async function sendMessage() {
    const text = (document.getElementById('kx-draft')?.value || '').trim();
    if (!text) return setMsg('Write a message first.', false);
    const uid = ownerId();
    if (!uid) return setMsg('Sign in again to send messages.', false);
    try {
      let conversationId = view.data?.conversations?.[0]?.id;
      if (!conversationId) {
        conversationId = crypto.randomUUID();
        await api().call('/rest/v1/kxko_conversations', {
          method: 'POST', prefer: 'return=minimal',
          body: { id: conversationId, owner_id: uid },
        });
      }
      await api().call('/rest/v1/kxko_messages', {
        method: 'POST', prefer: 'return=minimal',
        body: {
          client_id: crypto.randomUUID(), owner_id: uid, conversation_id: conversationId,
          sender: 'user', message_type: 'message', body: text,
        },
      });
      view.draft = '';
      const input = document.getElementById('kx-draft');
      if (input) input.value = '';
      await refresh();
      setMsg('Sent. Kxko answers on its next cycle.', true);
    } catch (err) {
      setMsg('Could not send: ' + err.message, false);
    }
  }

  async function decide(id, status) {
    try {
      await api().call(`/rest/v1/kxko_permission_requests?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH', prefer: 'return=minimal',
        body: { status, decided_at: new Date().toISOString() },
      });
      await refresh();
      setMsg(status === 'approved' ? 'Approved. Kxko will run it only if the action is unchanged.' : 'Rejected.', true);
    } catch (err) {
      setMsg('Could not update the request: ' + err.message, false);
    }
  }

  async function enableAllowAll() {
    if (!window.confirm('Allow Kxko to automatically approve all permission requests it generates for the next 10 hours? This can include shell commands and changes to files outside its workspace. Account creation and contacting real people still require separate exact approval. Normal action validation and Windows/UAC prompts remain in place.')) return;
    const uid = ownerId();
    if (!uid) return setMsg('Sign in again before changing permission settings.', false);
    const now = new Date();
    const allowUntil = new Date(now.getTime() + 10 * 60 * 60 * 1000).toISOString();
    const existing = view.data?.permissionMode;
    try {
      if (existing) {
        await api().call('/rest/v1/kxko_permission_mode?owner_id=eq.' + encodeURIComponent(uid), {
          method: 'PATCH', prefer: 'return=minimal',
          body: { allow_until: allowUntil, updated_at: now.toISOString() },
        });
      } else {
        await api().call('/rest/v1/kxko_permission_mode', {
          method: 'POST', prefer: 'return=minimal',
          body: { owner_id: uid, allow_until: allowUntil, updated_at: now.toISOString() },
        });
      }
      await refresh();
      setMsg('Temporary allow-all is active for 10 hours.', true);
    } catch (err) {
      setMsg('Could not enable temporary allow-all: ' + err.message, false);
    }
  }

  async function disableAllowAll() {
    const uid = ownerId();
    if (!uid) return setMsg('Sign in again before changing permission settings.', false);
    const now = new Date().toISOString();
    try {
      await api().call('/rest/v1/kxko_permission_mode?owner_id=eq.' + encodeURIComponent(uid), {
        method: 'PATCH', prefer: 'return=minimal',
        body: { allow_until: now, updated_at: now },
      });
      await refresh();
      setMsg('Temporary allow-all has been turned off.', true);
    } catch (err) {
      setMsg('Could not turn off temporary allow-all: ' + err.message, false);
    }
  }

  async function allowExactAction(id) {
    const permission = view.data?.permissions?.find((row) => row.id === id);
    if (!permission || !pending(permission)) return setMsg('That permission request is no longer pending.', false);
    const envelope = permission.action && typeof permission.action === 'object' ? permission.action : {};
    const action = envelope.action;
    const hash = envelope.hash;
    if (!action || typeof action !== 'object' || typeof hash !== 'string' || !hash) {
      return setMsg('This request does not contain a valid exact action fingerprint.', false);
    }
    if (action.type === 'external_interaction') {
      return setMsg('Account creation and messages to real people always require separate exact approval.', false);
    }
    const uid = ownerId();
    if (!uid) return setMsg('Sign in again before saving an always-allow rule.', false);
    try {
      const existing = await api().call('/rest/v1/kxko_permission_rules?select=id&action_hash=eq.' + encodeURIComponent(hash) + '&limit=1');
      if (!existing.length) {
        await api().call('/rest/v1/kxko_permission_rules', {
          method: 'POST', prefer: 'return=minimal',
          body: {
            owner_id: uid,
            action_hash: hash,
            action,
            summary: permission.summary || 'Always allow this exact action',
          },
        });
      }
      const now = new Date().toISOString();
      const updated = await api().call('/rest/v1/kxko_permission_requests?id=eq.' + encodeURIComponent(id) +
        '&status=eq.pending&expires_at=gt.' + encodeURIComponent(now), {
        method: 'PATCH', prefer: 'return=representation',
        body: { status: 'approved', decided_at: now, action: { ...permission.action, authorization_mode: 'always_allowed' } },
      });
      if (!Array.isArray(updated) || !updated.length) {
        throw new Error('The rule was saved, but this request was not approved. Refresh and approve the pending request once.');
      }
      await refresh();
      setMsg('Saved. This exact action is now always allowed; changed arguments or targets will still need approval.', true);
    } catch (err) {
      setMsg('Could not save the always-allow rule: ' + err.message, false);
    }
  }

  async function revokeAlwaysAllow(id) {
    try {
      await api().call('/rest/v1/kxko_permission_rules?id=eq.' + encodeURIComponent(id), {
        method: 'DELETE', prefer: 'return=minimal',
      });
      await refresh();
      setMsg('Always-allow rule revoked.', true);
    } catch (err) {
      setMsg('Could not revoke the rule: ' + err.message, false);
    }
  }

  async function markAllRead() {
    try {
      await api().call('/rest/v1/kxko_notifications?read_at=is.null', {
        method: 'PATCH', prefer: 'return=minimal',
        body: { read_at: new Date().toISOString() },
      });
      await refresh();
    } catch (err) {
      setMsg('Could not mark notifications read: ' + err.message, false);
    }
  }

  async function openArtifact(id) {
    const artifact = view.data?.artifacts?.find((a) => a.id === id);
    if (!artifact) return;
    try {
      const objectUrl = await fetchArtifactUrl(artifact);
      window.open(objectUrl, '_blank', 'noopener');
    } catch (err) {
      setMsg('Could not open the render: ' + err.message, false);
    }
  }

  // ---------- events ----------
  function onClick(e) {
    const btn = e.target.closest('[data-kx]');
    if (!btn) return;
    const action = btn.dataset.kx;
    const id = btn.dataset.id;
    if (action === 'retry') return refresh(true);
    if (action === 'send') return sendMessage();
    if (action === 'open-chat') return window.KB_OPEN_KXKO_ADMIN?.();
    if (action === 'approve') return decide(id, 'approved');
    if (action === 'reject') return decide(id, 'rejected');
    if (action === 'enable-allow-all') return enableAllowAll();
    if (action === 'disable-allow-all') return disableAllowAll();
    if (action === 'allow-exact') return allowExactAction(id);
    if (action === 'revoke-rule') return revokeAlwaysAllow(id);
    if (action === 'open-artifact') return openArtifact(id);
    if (action === 'mark-read') return markAllRead();
    if (action === 'filter') { view.filter = btn.dataset.value; render(); }
  }

  function onChange(e) {
    if (e.target.matches('[data-kx="show-routine"]')) {
      view.showRoutine = e.target.checked;
      render();
    }
  }

  function onInput(e) {
    if (e.target.id === 'kx-draft') view.draft = e.target.value;
  }

  function init() {
    if (!panelEl()) return;
    document.querySelectorAll('[data-admin-tab]').forEach((btn) => btn.addEventListener('click', () => {
      const name = btn.dataset.adminTab;
      panelEl().classList.toggle('hidden', name !== 'kxko');
      if (name === 'kxko') {
        refresh();
        startTimer();
      } else {
        stopTimer();
      }
    }));
    panelEl().addEventListener('click', onClick);
    panelEl().addEventListener('change', onChange);
    panelEl().addEventListener('input', onInput);
  }

  window.KB_KXKO = { refresh, isAdmin };
  init();
})();
