(() => {
  'use strict';

  const API = '/email-auth/admin';
  const TOKEN_KEY = 'jengabiz_admin_session';
  const DEFAULT_PAGE_SIZE = 20;
  const pageContent = document.getElementById('page-content');
  const authScreen = document.getElementById('auth-screen');
  const loginForm = document.getElementById('login-form');
  const passwordInput = document.getElementById('password');
  const togglePasswordButton = document.getElementById('toggle-password');
  const EYE_OPEN_SVG = '<svg class="eye-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  const EYE_CLOSED_SVG = '<svg class="eye-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24M1 1l22 22"/></svg>';
  if (togglePasswordButton && passwordInput) {
    togglePasswordButton.addEventListener('click', () => {
      const reveal = passwordInput.type === 'password';
      passwordInput.type = reveal ? 'text' : 'password';
      togglePasswordButton.innerHTML = reveal ? EYE_CLOSED_SVG : EYE_OPEN_SVG;
      togglePasswordButton.setAttribute('aria-label', reveal ? 'Hide password' : 'Show password');
      togglePasswordButton.setAttribute('title', reveal ? 'Hide password' : 'Show password');
    });
  }
  const authError = document.getElementById('auth-error');
  const loginButton = document.getElementById('login-button');
  const sidebar = document.getElementById('sidebar');
  const scrim = document.getElementById('sidebar-scrim');
  const toast = document.getElementById('toast');
  let token = sessionStorage.getItem(TOKEN_KEY) || '';
  let admin = null;
  let currentPage = 'overview';
  const recordState = {
    users: { query: '', status: 'all', offset: 0 },
    shops: { query: '', county: 'all', offset: 0 },
    inventory: { query: '', offset: 0 },
    referrals: { query: '', offset: 0 },
    devices: { query: '', status: 'all', offset: 0 },
    media: { query: '', filter: 'all', offset: 0, view: 'gallery', selectedKey: '' },
    security: { query: '', offset: 0 },
  };
  let blobImageUrls = [];
  let mediaBlobByPath = new Map();
  let lastMediaItems = [];
  let mediaKeyListenerBound = false;
  const overviewFilter = { range: '6m', from: '', to: '' };
  let currentRows = [];
  let currentTotal = 0;
  let currentLimit = DEFAULT_PAGE_SIZE;
  let userView = 'list';
  let inventoryView = 'list';
  let referralView = 'list';
  let detailUserId = '';
  let searchTimer = 0;
  let toastTimer = 0;
  let requestNumber = 0;

  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const number = (value) => new Intl.NumberFormat('en-KE').format(Number(value) || 0);
  const date = (value, epoch = false) => {
    if (value === null || value === undefined || value === '') return '—';
    const parsed = new Date(epoch ? Number(value) : value);
    return Number.isNaN(parsed.getTime()) ? '—' : new Intl.DateTimeFormat('en-KE', {
      day: 'numeric', month: 'short', year: 'numeric',
    }).format(parsed);
  };
  const icon = (path) => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;

  function responsivePageSize(isGrid) {
    const width = window.innerWidth || document.documentElement.clientWidth || 1400;
    const height = window.innerHeight || document.documentElement.clientHeight || 800;
    if (isGrid) {
      const availableWidth = Math.max(340, width - 320);
      const columns = Math.max(1, Math.min(5, Math.floor(availableWidth / 320)));
      return Math.max(8, columns * (height >= 950 ? 3 : 2));
    }
    if (height >= 1100) return 30;
    if (height >= 880) return 25;
    if (height >= 700) return 20;
    return 15;
  }

  async function request(path, options = {}, authToken = token) {
    const headers = { accept: 'application/json', ...(options.headers || {}) };
    if (authToken) headers.authorization = `Bearer ${authToken}`;
    if (options.body) headers['content-type'] = 'application/json';
    const response = await fetch(`${API}${path}`, { ...options, headers, cache: 'no-store' });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.message || `Request failed (${response.status}).`);
      error.status = response.status;
      throw error;
    }
    return body;
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('show'), 3200);
  }

  function showAuth(message = '') {
    authScreen.hidden = false;
    if (message) {
      authError.textContent = message;
      authError.hidden = false;
    } else {
      authError.textContent = '';
      authError.hidden = true;
    }
    document.getElementById('email').focus();
  }

  function hideAuth() {
    authScreen.hidden = true;
    authError.textContent = '';
    authError.hidden = true;
  }

  function setAdmin(value) {
    admin = value || admin;
    if (!admin) return;
    document.getElementById('user-name').textContent = admin.name || 'JengaBiz Admin';
    document.getElementById('user-email').textContent = admin.email || '';
    document.getElementById('user-avatar').textContent = (admin.name || 'A').trim().slice(0, 1).toUpperCase();
  }

  function setPageChrome(page) {
    const labels = {
      overview: 'Overview', users: 'User accounts', shops: 'Shops & counties',
      inventory: 'Inventory', referrals: 'Referrals', devices: 'App installs',
      messaging: 'Messaging & push', media: 'Media & TeleDrive',
      security: 'Security & sessions', exports: 'Data exports',
      admins: 'Admin access', system: 'System & releases',
    };
    document.getElementById('breadcrumb-current').textContent = labels[page] || 'Overview';
    document.querySelectorAll('.nav-item').forEach((button) => {
      const selected = button.dataset.page === page;
      button.classList.toggle('active', selected);
      if (selected) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    sidebar.classList.remove('open');
    scrim.classList.remove('open');
  }

  function clearBlobUrls() {
    while (blobImageUrls.length) {
      URL.revokeObjectURL(blobImageUrls.pop());
    }
    mediaBlobByPath.clear();
  }

  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  async function fetchProtectedBlobUrl(apiPath) {
    if (!apiPath || !token) return '';
    if (mediaBlobByPath.has(apiPath)) return mediaBlobByPath.get(apiPath) || '';
    const res = await fetch(`${API}${apiPath}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: 'no-store',
    });
    if (!res.ok) return '';
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    blobImageUrls.push(url);
    mediaBlobByPath.set(apiPath, url);
    return url;
  }

  function hydrateProtectedImages(root = pageContent) {
    if (!root || !token) return;
    root.querySelectorAll('img[data-auth-img]').forEach((img) => {
      const apiPath = img.getAttribute('data-auth-img');
      if (!apiPath) return;
      const cached = mediaBlobByPath.get(apiPath);
      if (cached) {
        img.src = cached;
        return;
      }
      void fetchProtectedBlobUrl(apiPath).then((url) => {
        if (!url || !img.isConnected) return;
        img.src = url;
      }).catch(() => {});
    });
  }

  function setPage(page) {
    currentPage = page;
    requestNumber += 1;
    clearBlobUrls();
    setPageChrome(page);
    if (page === 'overview') return void renderOverview();
    if (page === 'users') return void renderUsers();
    if (page === 'shops') return void renderShops();
    if (page === 'inventory') return void renderInventory();
    if (page === 'referrals') return void renderReferrals();
    if (page === 'devices') return void renderDevices();
    if (page === 'messaging') return void renderMessaging();
    if (page === 'media') return void renderMedia();
    if (page === 'security') return void renderSecurity();
    if (page === 'exports') return renderExports();
    if (page === 'admins') return void renderAdmins();
    if (page === 'system') return void renderSystem();
  }

  function heading(title, subtitle, updated = false) {
    const timestamp = new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
    return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div>${updated ? `<span class="date-caption">Updated ${timestamp}</span>` : ''}</div>`;
  }

  function panel(title, subtitle, body, tools = '') {
    return `<section class="panel"><header class="panel-header"><div><h2>${title}</h2>${subtitle ? `<span class="panel-subtitle">${subtitle}</span>` : ''}</div>${tools}</header>${body}</section>`;
  }

  function emptyRow(columns, text) {
    return `<tr><td colspan="${columns}" class="table-empty">${text}</td></tr>`;
  }

  function tableShell(headers, rows, emptyMessage = 'No records found.') {
    return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows || emptyRow(headers.length, emptyMessage)}</tbody></table></div>`;
  }

  function statusPill(status) {
    const cls = status === 'suspended' ? 'suspended' : status === 'Out of stock' ? 'out' : status === 'Low stock' ? 'low' : '';
    return `<span class="status-pill ${cls}">${escapeHtml(status || 'active')}</span>`;
  }

  function pagination(total, offset, limit) {
    const totalPages = Math.ceil(total / limit);
    if (totalPages <= 1) return '';
    const start = total ? offset + 1 : 0;
    const end = Math.min(total, offset + limit);
    const current = Math.floor(offset / limit) + 1;
    const candidates = new Set([1, totalPages, current - 1, current, current + 1]
      .filter((page) => page >= 1 && page <= totalPages));
    const pages = [...candidates].sort((a, b) => a - b);
    let previous = 0;
    const buttons = pages.map((page) => {
      const ellipsis = page - previous > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : '';
      previous = page;
      return `${ellipsis}<button class="page-number ${page === current ? 'active' : ''}" data-page-offset="${(page - 1) * limit}" ${page === current ? 'aria-current="page"' : ''} type="button">${page}</button>`;
    }).join('');
    return `<div class="pagination-row"><span>Showing ${number(start)}–${number(end)} of ${number(total)}</span><div class="pagination-actions"><button class="small-button" data-page-offset="${Math.max(0, offset - limit)}" ${offset <= 0 ? 'disabled' : ''} type="button">Previous</button>${buttons}<button class="small-button" data-page-offset="${offset + limit}" ${end >= total ? 'disabled' : ''} type="button">Next</button></div></div>`;
  }

  function viewToggle(kind, selected) {
    const listIcon = '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>';
    const gridIcon = '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>';
    return `<div class="view-toggle"><button class="view-button ${selected === 'list' ? 'active' : ''}" data-view="list" data-kind="${kind}" type="button">${icon(listIcon)} List</button><button class="view-button ${selected === 'grid' ? 'active' : ''}" data-view="grid" data-kind="${kind}" type="button">${icon(gridIcon)} Grid</button></div>`;
  }

  function searchToolbar(placeholder, pageKey, statusFilter = false) {
    const searchIcon = '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>';
    const state = recordState[pageKey];
    return `<div class="table-toolbar"><label class="search-box">${icon(searchIcon)}<input id="record-search" type="search" value="${escapeHtml(state.query)}" placeholder="${placeholder}" autocomplete="off" /></label>${statusFilter ? `<select class="filter-select" id="status-filter" aria-label="Filter customers by status"><option value="all" ${state.status === 'all' ? 'selected' : ''}>All customers</option><option value="active" ${state.status === 'active' ? 'selected' : ''}>Active</option><option value="suspended" ${state.status === 'suspended' ? 'selected' : ''}>Suspended</option></select>` : ''}</div>`;
  }

  function attachSearch(load, pageKey) {
    const state = recordState[pageKey];
    const input = document.getElementById('record-search');
    input?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      state.query = input.value;
      state.offset = 0;
      searchTimer = window.setTimeout(load, 260);
    });
    document.getElementById('status-filter')?.addEventListener('change', (event) => {
      state.status = event.target.value;
      state.offset = 0;
      void load();
    });
  }

  function attachPagination(pageKey, load) {
    const root = document.getElementById('records-pagination');
    root?.querySelectorAll('[data-page-offset]').forEach((button) => button.addEventListener('click', () => {
      recordState[pageKey].offset = Number(button.dataset.pageOffset) || 0;
      void load();
    }));
  }

  async function renderOverview({ showLoading = true } = {}) {
    if (showLoading) {
      pageContent.innerHTML = '<div class="loading-state"><span class="spinner"></span><span>Loading business data…</span></div>';
    }
    try {
      const params = new URLSearchParams({ range: overviewFilter.range });
      if (overviewFilter.range === 'custom' && overviewFilter.from && overviewFilter.to) {
        params.set('from', overviewFilter.from);
        params.set('to', overviewFilter.to);
      }
      const data = await request(`/overview?${params.toString()}`);
      if (currentPage !== 'overview') return;
      const scrollY = window.scrollY;
      renderOverviewFromResult(data);
      window.scrollTo(0, scrollY);
    } catch (error) {
      handleRequestError(error);
    }
  }

  function phoneCell(phone) {
    const clean = String(phone || '').trim();
    if (!clean) return '—';
    const telHref = clean.replace(/[^+\d]/g, '');
    return telHref ? `<a href="tel:${escapeHtml(telHref)}">${escapeHtml(clean)}</a>` : escapeHtml(clean);
  }

  function marketingPill(optedIn) {
    return optedIn === false
      ? '<span class="status-pill out">Opted out</span>'
      : '<span class="status-pill">Opted in</span>';
  }

  function installPill(user) {
    const status = user?.installStatus || 'unknown';
    const ver = user?.appVersionCode ? `v${escapeHtml(String(user.appVersionCode))}` : '';
    const seen = user?.lastSeenAt ? `Seen ${date(user.lastSeenAt)}` : '';
    const checked = user?.installCheckedAt ? `Checked ${date(user.installCheckedAt, true)}` : '';
    const subParts = [ver, seen || checked].filter(Boolean);
    const sub = subParts.length ? `<small>${subParts.join(' · ')}</small>` : '<small>No active check</small>';
    if (status === 'installed') {
      return `<span class="status-pill">Installed</span>${sub}`;
    }
    if (status === 'uninstalled') {
      return `<span class="status-pill out">Uninstalled</span><small>${user?.uninstalledAt ? `Detected ${date(user.uninstalledAt)}` : (ver || 'Token unregistered')}</small>`;
    }
    return `<span class="status-pill low">No push token</span>${sub}`;
  }

  async function runInstallCheck(accountId = null, button = null) {
    const original = button ? button.textContent : '';
    if (button) {
      button.disabled = true;
      button.textContent = 'Checking…';
    }
    try {
      const result = await request('/check-installs', {
        method: 'POST',
        body: JSON.stringify(accountId ? { accountId } : {}),
      });
      showToast(`Checked ${number(result.checked)} device(s): ${number(result.installed)} installed, ${number(result.uninstalled)} uninstalled.`);
      if (accountId && detailUserId === accountId) {
        await renderUserDetails(accountId);
      } else if (currentPage === 'users') {
        await loadUserRows();
      } else if (currentPage === 'overview') {
        await renderOverview({ showLoading: false });
      }
    } catch (error) {
      showToast(error.message || 'Could not check app install status.');
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  }

  function referralSummaryCell(user) {
    const code = user.referralCode ? `<strong>${escapeHtml(user.referralCode)}</strong>` : '—';
    const notes = [];
    if (Number(user.referralCount) > 0) {
      notes.push(`${number(user.referralCount)} invited · ${number(user.referralPoints)} pts`);
    }
    if (user.referredBy) {
      const inviter = user.referredBy.shopName || user.referredBy.email || user.referredBy.referralCode || 'Referred';
      notes.push(`Invited by ${escapeHtml(inviter)}`);
    }
    const sub = notes.length ? `<small>${notes.join(' · ')}</small>` : '<small>No referrals yet</small>';
    return `${code}${sub}`;
  }

  function userRows(rows) {
    return rows.map((user) => `<tr><td><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.shopName)}</small></td><td>${escapeHtml(user.email)}</td><td>${phoneCell(user.phone || user.phoneMasked)}</td><td>${escapeHtml([user.county, user.country].filter(Boolean).join(', ') || '—')}</td><td>${installPill(user)}</td><td>${referralSummaryCell(user)}</td><td>${marketingPill(user.marketingOptIn)}</td><td class="number-cell">${number(user.productCount)}</td><td>${number(user.unitsOnHand)} / ${number(user.unitsSold)}</td><td>${statusPill(user.status)}</td><td><button class="small-button" data-open-user="${escapeHtml(user.id)}" type="button">Manage</button></td></tr>`).join('');
  }

  function userCards(rows) {
    const mailIcon = '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>';
    const phoneIcon = '<path d="M7 3H4a1 1 0 0 0-1 1c0 9.4 7.6 17 17 17a1 1 0 0 0 1-1v-3l-4-2-2 2a14 14 0 0 1-6-6l2-2-2-4-2-2z"/>';
    const placeIcon = '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2"/>';
    return rows.map((user) => {
      const initials = String(user.name || 'U').trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
      const location = [user.county, user.country].filter(Boolean).join(', ') || 'Location not set';
      const refLine = user.referredBy
        ? `Code ${escapeHtml(user.referralCode || '—')} · Invited by ${escapeHtml(user.referredBy.shopName || user.referredBy.email)}`
        : `Code ${escapeHtml(user.referralCode || '—')} · ${number(user.referralCount)} invited (${number(user.referralPoints)} pts)`;
      const installLabel = user.installStatus === 'installed' ? 'Installed' : user.installStatus === 'uninstalled' ? 'Uninstalled' : 'No push token';
      return `<article class="record-card account-card">
        <div class="card-topline"><div class="card-identity"><span class="record-avatar">${escapeHtml(initials)}</span><div class="card-heading"><h3 title="${escapeHtml(user.shopName)}">${escapeHtml(user.shopName)}</h3><p>${escapeHtml(user.name)}</p></div></div>${statusPill(user.status)}</div>
        <div class="card-contact"><div>${icon(mailIcon)}<span title="${escapeHtml(user.email)}">${escapeHtml(user.email)}</span></div><div>${icon(phoneIcon)}<span>${phoneCell(user.phone || user.phoneMasked) === '—' ? 'No phone' : phoneCell(user.phone || user.phoneMasked)}</span></div><div>${icon(placeIcon)}<span>${escapeHtml(location)}</span></div></div>
        <div class="card-metrics"><div><strong>${number(user.productCount)}</strong><span>Products</span></div><div><strong>${number(user.unitsOnHand)}</strong><span>On hand</span></div><div><strong>${escapeHtml(installLabel)}</strong><span>App status</span></div></div>
        <footer class="card-footer"><span>${refLine} · ${user.marketingOptIn === false ? 'Opt-out' : 'Opt-in'}</span><button class="card-action" data-open-user="${escapeHtml(user.id)}" type="button">Manage account ${icon('<path d="M5 12h14M13 6l6 6-6 6"/>')}</button></footer>
      </article>`;
    }).join('');
  }

  async function renderUsers() {
    currentPage = 'users';
    setPageChrome('users');
    pageContent.innerHTML = `${heading('Customer accounts', 'Full merchant contact details, live app install checks, referral attribution, and marketing preferences.')}${searchToolbar('Search name, shop, email, full phone, county, or referral code…', 'users', true)}<div class="page-tools">${viewToggle('users', userView)}<button class="small-button" id="check-all-installs" type="button">Check installed apps</button><button class="small-button" id="quick-export-users" type="button">Export contacts CSV</button><span class="result-count" id="row-count">Loading customers…</span></div><div id="records-view"></div><div id="records-pagination"></div>`;
    attachSearch(loadUserRows, 'users');
    document.getElementById('check-all-installs')?.addEventListener('click', (e) => void runInstallCheck(null, e.currentTarget));
    document.getElementById('quick-export-users')?.addEventListener('click', () => void exportData('users', 'csv'));
    pageContent.querySelectorAll('[data-kind="users"]').forEach((button) => button.addEventListener('click', () => {
      if (userView === button.dataset.view) return;
      userView = button.dataset.view;
      recordState.users.offset = 0;
      pageContent.querySelectorAll('[data-kind="users"]').forEach((candidate) => candidate.classList.toggle('active', candidate.dataset.view === userView));
      void loadUserRows();
    }));
    await loadUserRows();
  }

  async function loadUserRows() {
    const serial = ++requestNumber;
    const state = recordState.users;
    const limit = responsivePageSize(userView === 'grid');
    const params = new URLSearchParams({ q: state.query, status: state.status, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/users?${params}`);
      if (currentPage !== 'users' || serial !== requestNumber) return;
      currentRows = result.items || [];
      currentTotal = Number(result.total) || 0;
      currentLimit = Number(result.limit) || limit;
      paintUserRows();
    } catch (error) { handleRequestError(error); }
  }

  function paintUserRows() {
    const container = document.getElementById('records-view');
    if (!container) return;
    if (userView === 'grid') {
      container.innerHTML = `<div class="record-grid">${userCards(currentRows) || '<div class="table-empty">No customer accounts found.</div>'}</div>`;
    } else {
      const rows = userRows(currentRows);
      container.innerHTML = panel('All customers', 'Full customer contact details, app install checks, referrals, and marketing status', tableShell(['Customer / shop', 'Email', 'Phone', 'Location', 'App install', 'Referrals', 'Marketing', 'Items', 'On hand / sold', 'Status', 'Manage'], rows, 'No customer accounts found.'));
    }
    const count = document.getElementById('row-count');
    if (count) count.textContent = `${number(currentTotal)} customers`;
    const paginationRoot = document.getElementById('records-pagination');
    if (paginationRoot) paginationRoot.innerHTML = pagination(currentTotal, recordState.users.offset, currentLimit);
    container.querySelectorAll('[data-open-user]').forEach((button) => button.addEventListener('click', () => void renderUserDetails(button.dataset.openUser)));
    attachPagination('users', loadUserRows);
  }

  async function renderUserDetails(id) {
    detailUserId = id;
    pageContent.innerHTML = '<div class="loading-state"><span class="spinner"></span><span>Loading customer records…</span></div>';
    try {
      const result = await request(`/users/${encodeURIComponent(id)}`);
      if (currentPage !== 'users' || detailUserId !== id) return;
      const user = result.user;
      const stockRows = (result.stock || []).map((item) => `<tr><td><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.sku || 'No SKU')}</small></td><td>${escapeHtml(item.category)}</td><td>${number(item.stockRemaining)}</td><td>${number(item.unitsSold)}</td><td>${number(item.price)}</td><td>${item.hasImage ? 'Image saved' : '—'}</td></tr>`).join('');
      const referralRows = (result.referrals || []).map((ref) => `<tr><td>${escapeHtml(ref.direction)}</td><td><strong>${escapeHtml(ref.otherShop)}</strong><small>${escapeHtml(ref.otherName)} · ${escapeHtml(ref.otherEmail)} · ${phoneCell(ref.otherPhone)}</small></td><td>${escapeHtml(ref.otherReferralCode || '—')}<small>${escapeHtml(ref.otherCounty || '—')}</small></td><td>${number(ref.points)}</td><td>${date(ref.createdAt, true)}</td></tr>`).join('');
      const isSuspended = user.status === 'suspended';
      pageContent.innerHTML = `${heading(user.shopName, `${user.name} · Customer account`)}<div class="detail-toolbar"><button class="small-button" id="back-users" type="button">← All customers</button><span>${statusPill(user.status)}</span><button class="small-button" id="check-user-install" type="button">Check app installed</button><button class="${isSuspended ? 'success-button' : 'danger-button'}" id="change-customer-status" type="button">${isSuspended ? 'Reactivate account' : 'Suspend account'}</button></div>
        <div class="detail-grid"><section class="panel detail-panel"><header class="panel-header"><div><h2>Customer profile</h2><span class="panel-subtitle">Sensitive contact information shown to administrators</span></div></header><dl class="detail-fields"><div><dt>Name</dt><dd>${escapeHtml(user.name)}</dd></div><div><dt>Email</dt><dd>${escapeHtml(user.email)}</dd></div><div><dt>Phone</dt><dd>${phoneCell(user.phone) === '—' ? 'Not provided' : phoneCell(user.phone)}</dd></div><div><dt>App install status</dt><dd>${installPill(user)}</dd></div><div><dt>Last active in app</dt><dd>${user.lastSeenAt ? date(user.lastSeenAt, true) : 'Not recorded yet'}</dd></div><div><dt>Marketing updates</dt><dd>${marketingPill(user.marketingOptIn)}</dd></div><div><dt>Location</dt><dd>${escapeHtml([user.county, user.country].filter(Boolean).join(', ') || 'Not set')}</dd></div><div><dt>Joined</dt><dd>${date(user.createdAt)}</dd></div><div><dt>Referral code</dt><dd>${escapeHtml(user.referralCode || '—')}</dd></div><div><dt>Cookies &amp; storage accepted</dt><dd>${user.cookiesAcceptedAt ? date(user.cookiesAcceptedAt, true) : 'Accepted via app terms'}</dd></div><div><dt>Account ID</dt><dd class="hash-value">${escapeHtml(user.id)}</dd></div></dl></section>
        <section class="panel detail-panel"><header class="panel-header"><div><h2>Account activity</h2><span class="panel-subtitle">No session or push tokens are exposed</span></div></header><div class="activity-grid"><div><strong>${number(result.activity?.sessionCount)}</strong><span>Sessions</span></div><div><strong>${number(result.activity?.installedDeviceCount ?? result.activity?.deviceCount)}</strong><span>Installed devices</span></div><div><strong>${number(result.activity?.uninstalledDeviceCount)}</strong><span>Uninstalled</span></div><div><strong>${number(result.activity?.imageCount)}</strong><span>Product images</span></div></div></section></div>
        ${panel('Inventory records', `${number((result.stock || []).length)} products`, tableShell(['Product', 'Category', 'On hand', 'Units sold', 'Price', 'Image'], stockRows, 'No products saved.'))}
        ${panel('Referral records', `${number((result.referrals || []).length)} related referrals`, tableShell(['Direction', 'Other account & contact', 'Code / County', 'Points', 'Date'], referralRows, 'No referral records.'))}`;
      document.getElementById('back-users').addEventListener('click', () => void renderUsers());
      document.getElementById('check-user-install').addEventListener('click', (e) => void runInstallCheck(user.id, e.currentTarget));
      document.getElementById('change-customer-status').addEventListener('click', () => void changeStatus(user.id, isSuspended ? 'active' : 'suspended'));
    } catch (error) { handleRequestError(error); }
  }

  async function changeStatus(id, status) {
    const action = status === 'suspended' ? 'suspend' : 'reactivate';
    if (!window.confirm(`Confirm ${action} for this customer account?`)) return;
    try {
      await request(`/users/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify({ status }) });
      showToast(status === 'suspended' ? 'Customer suspended; their app sessions were revoked.' : 'Customer account reactivated.');
      await renderUserDetails(id);
    } catch (error) { showToast(error.message || 'Could not update account status.'); }
  }

  function inventoryRows(rows) {
    return rows.map((item) => `<tr><td><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.sku || 'No SKU')}</small></td><td>${escapeHtml(item.shopName)}<small>${escapeHtml(item.accountEmail)}</small></td><td>${escapeHtml(item.category)}</td><td>${number(item.stockRemaining)}</td><td>${number(item.unitsSold)}</td><td>${number(item.price)}</td><td>${statusPill(item.status)}</td></tr>`).join('');
  }

  function inventoryCards(rows) {
    return rows.map((item) => `<article class="record-card inventory-card">
      <div class="card-topline"><span class="category-chip">${escapeHtml(item.category || 'General')}</span>${statusPill(item.status)}</div>
      <div class="inventory-title-row"><div><h3 title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</h3><p class="item-sku">${item.sku ? `SKU ${escapeHtml(item.sku)}` : 'No SKU recorded'}</p></div><strong class="item-price">KES ${number(item.price)}</strong></div>
      <div class="stock-overview"><div class="stock-on-hand"><span>AVAILABLE</span><strong>${number(item.stockRemaining)}</strong></div><div class="stock-secondary"><div><span>Units sold</span><strong>${number(item.unitsSold)}</strong></div><div><span>Restock at</span><strong>${number(item.reorderLevel)}</strong></div></div></div>
      <footer class="card-footer inventory-footer"><span class="shop-label">${escapeHtml(item.shopName)}</span><span title="${escapeHtml(item.accountEmail)}">${escapeHtml(item.accountEmail)}</span></footer>
    </article>`).join('');
  }

  async function renderInventory() {
    currentPage = 'inventory';
    setPageChrome('inventory');
    pageContent.innerHTML = `${heading('Inventory', 'Review customer products, pricing, quantities, and reorder status.')}${searchToolbar('Search product, category, SKU, shop, or email…', 'inventory')}<div class="page-tools">${viewToggle('inventory', inventoryView)}<span class="result-count" id="row-count">Loading inventory…</span></div><div id="records-view"></div><div id="records-pagination"></div>`;
    attachSearch(loadInventoryRows, 'inventory');
    pageContent.querySelectorAll('[data-kind="inventory"]').forEach((button) => button.addEventListener('click', () => {
      if (inventoryView === button.dataset.view) return;
      inventoryView = button.dataset.view;
      recordState.inventory.offset = 0;
      pageContent.querySelectorAll('[data-kind="inventory"]').forEach((candidate) => candidate.classList.toggle('active', candidate.dataset.view === inventoryView));
      void loadInventoryRows();
    }));
    await loadInventoryRows();
  }

  async function loadInventoryRows() {
    const serial = ++requestNumber;
    const state = recordState.inventory;
    const limit = responsivePageSize(inventoryView === 'grid');
    const params = new URLSearchParams({ q: state.query, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/inventory?${params}`);
      if (currentPage !== 'inventory' || serial !== requestNumber) return;
      currentRows = result.items || [];
      currentTotal = Number(result.total) || 0;
      currentLimit = Number(result.limit) || limit;
      paintInventoryRows();
    } catch (error) { handleRequestError(error); }
  }

  function paintInventoryRows() {
    const container = document.getElementById('records-view');
    if (!container) return;
    container.innerHTML = inventoryView === 'grid'
      ? `<div class="record-grid">${inventoryCards(currentRows) || '<div class="table-empty">No inventory records found.</div>'}</div>`
      : panel('All inventory records', 'Live product data across customer accounts', tableShell(['Product / SKU', 'Customer shop', 'Category', 'On hand', 'Sold', 'Selling price', 'Status'], inventoryRows(currentRows), 'No inventory records found.'));
    const count = document.getElementById('row-count');
    if (count) count.textContent = `${number(currentTotal)} products`;
    const paginationRoot = document.getElementById('records-pagination');
    if (paginationRoot) paginationRoot.innerHTML = pagination(currentTotal, recordState.inventory.offset, currentLimit);
    attachPagination('inventory', loadInventoryRows);
  }

  function referralRows(rows) {
    return rows.map((row) => `<tr><td><strong>${escapeHtml(row.referrerShop)}</strong><small>${escapeHtml(row.referrerName)} · ${escapeHtml(row.referrerEmail)} · ${phoneCell(row.referrerPhone)}</small><small>Code ${escapeHtml(row.referrerCode || '—')} · ${escapeHtml(row.referrerCounty || 'No county')}</small></td><td><strong>${escapeHtml(row.referredShop)}</strong><small>${escapeHtml(row.referredName)} · ${escapeHtml(row.referredEmail)} · ${phoneCell(row.referredPhone)}</small><small>${escapeHtml(row.referredCounty || 'No county')} · ${row.referredMarketingOptIn === false ? 'Marketing opt-out' : 'Marketing opt-in'}</small></td><td><span class="points-pill">${number(row.points)}</span></td><td>${date(row.createdAt, true)}</td></tr>`).join('');
  }

  function referralCards(rows) {
    return rows.map((row) => `<article class="record-card referral-card">
      <header class="card-topline"><span class="referral-label">COMPLETED REFERRAL</span><span class="points-pill">+${number(row.points)} pts</span></header>
      <div class="referral-party"><span>REFERRED BY (${escapeHtml(row.referrerCode || '—')})</span><strong title="${escapeHtml(row.referrerShop)}">${escapeHtml(row.referrerShop)}</strong><small>${escapeHtml(row.referrerName)} · ${escapeHtml(row.referrerEmail)} · ${phoneCell(row.referrerPhone)}</small><small>${escapeHtml(row.referrerCounty || 'No county')}</small></div>
      <div class="referral-connector"><span></span><b>${icon('<path d="M5 12h14M13 6l6 6-6 6"/>')}</b><span></span></div>
      <div class="referral-party referral-recipient"><span>NEW ACCOUNT</span><strong title="${escapeHtml(row.referredShop)}">${escapeHtml(row.referredShop)}</strong><small>${escapeHtml(row.referredName)} · ${escapeHtml(row.referredEmail)} · ${phoneCell(row.referredPhone)}</small><small>${escapeHtml(row.referredCounty || 'No county')} · ${row.referredMarketingOptIn === false ? 'Marketing opt-out' : 'Marketing opt-in'}</small></div>
      <footer class="card-footer"><span>Recorded ${date(row.createdAt, true)}</span><span class="referral-earned">${number(row.points)} points awarded</span></footer>
    </article>`).join('');
  }

  async function renderReferrals() {
    currentPage = 'referrals';
    setPageChrome('referrals');
    pageContent.innerHTML = `${heading('Referrals', 'Full inviter and referred merchant contacts, codes, counties, and points for follow-up.')}${searchToolbar('Search shop, name, email, phone, county, or referral code…', 'referrals')}<div class="page-tools">${viewToggle('referrals', referralView)}<button class="small-button" id="quick-export-referrals" type="button">Export referrals CSV</button><span class="result-count" id="row-count">Loading referrals…</span></div><div id="records-view"></div><div id="records-pagination"></div>`;
    attachSearch(loadReferralRows, 'referrals');
    document.getElementById('quick-export-referrals')?.addEventListener('click', () => void exportData('referrals', 'csv'));
    pageContent.querySelectorAll('[data-kind="referrals"]').forEach((button) => button.addEventListener('click', () => {
      if (referralView === button.dataset.view) return;
      referralView = button.dataset.view;
      recordState.referrals.offset = 0;
      pageContent.querySelectorAll('[data-kind="referrals"]').forEach((candidate) => candidate.classList.toggle('active', candidate.dataset.view === referralView));
      void loadReferralRows();
    }));
    await loadReferralRows();
  }

  async function loadReferralRows() {
    const serial = ++requestNumber;
    const state = recordState.referrals;
    const limit = responsivePageSize(referralView === 'grid');
    const params = new URLSearchParams({ q: state.query, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/referrals?${params}`);
      if (currentPage !== 'referrals' || serial !== requestNumber) return;
      currentRows = result.referrals || [];
      currentTotal = Number(result.total) || 0;
      currentLimit = Number(result.limit) || limit;
      paintReferralRows();
    } catch (error) { handleRequestError(error); }
  }

  function paintReferralRows() {
    const container = document.getElementById('records-view');
    if (!container) return;
    container.innerHTML = referralView === 'grid'
      ? `<div class="record-grid">${referralCards(currentRows) || '<div class="table-empty">No referral records found.</div>'}</div>`
      : panel('Referral records', 'All completed referrals', tableShell(['Referring customer', 'New customer', 'Points', 'Date'], referralRows(currentRows), 'No referral records found.'));
    const count = document.getElementById('row-count');
    if (count) count.textContent = `${number(currentTotal)} referrals`;
    const paginationRoot = document.getElementById('records-pagination');
    if (paginationRoot) paginationRoot.innerHTML = pagination(currentTotal, recordState.referrals.offset, currentLimit);
    attachPagination('referrals', loadReferralRows);
  }

  function renderExports() {
    pageContent.innerHTML = `${heading('Data exports', 'Download customer and business records for reporting or backup.')}
      <div class="export-grid">
        <article class="export-card"><span class="export-icon">${icon('<path d="M12 3v12M7 10l5 5 5-5M4 17v4h16v-4"/>')}</span><h2>Customer accounts</h2><p>Profiles, protected phone details, status, and account activity totals.</p><button class="primary-button" data-export="users" type="button">Export customers</button></article>
        <article class="export-card"><span class="export-icon">${icon('<path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10"/>')}</span><h2>Inventory</h2><p>Product categories, quantities, selling and buying prices, SKU, and image flags.</p><button class="primary-button" data-export="inventory" type="button">Export inventory</button></article>
        <article class="export-card"><span class="export-icon">${icon('<path d="M7 17 17 7M8 7h9v9M5 12v7h7"/>')}</span><h2>Referral records</h2><p>Inviter, new account, points, and referral dates.</p><button class="primary-button" data-export="referrals" type="button">Export referrals</button></article>
        <article class="export-card export-card-featured"><span class="export-icon">${icon('<path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/>')}</span><h2>Full data bundle</h2><p>All customer, inventory, and referral records in one JSON file.</p><button class="primary-button" data-export="all" data-format="json" type="button">Download full JSON</button></article>
      </div>
      <div class="export-note"><strong>Credential safety</strong><span>Passwords, password hashes, admin sessions, customer sessions, and push notification tokens are never included. Customer phone numbers are encrypted in the database and are revealed only through this authenticated admin interface.</span></div>`;
    pageContent.querySelectorAll('[data-export]').forEach((button) => button.addEventListener('click', () => void exportData(button.dataset.export, button.dataset.format || 'csv')));
  }

  async function exportData(dataset, format) {
    try {
      const response = await fetch(`${API}/export?dataset=${encodeURIComponent(dataset)}&format=${encodeURIComponent(format)}`, {
        headers: { authorization: `Bearer ${token}`, accept: format === 'csv' ? 'text/csv' : 'application/json' },
        cache: 'no-store',
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw Object.assign(new Error(payload.message || `Export failed (${response.status}).`), { status: response.status });
      }
      const blob = await response.blob();
      const filename = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/i)?.[1] || `jengabiz-${dataset}.${format}`;
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(objectUrl);
      showToast(`${dataset === 'all' ? 'Full data bundle' : dataset} export downloaded.`);
    } catch (error) { handleRequestError(error); }
  }

  async function renderAdmins({ showLoading = true } = {}) {
    if (showLoading) {
      pageContent.innerHTML = '<div class="loading-state"><span class="spinner"></span><span>Loading administrator access…</span></div>';
    }
    try {
      const result = await request('/admins');
      const rows = (result.admins || []).map((entry) => `<tr><td><strong>${escapeHtml(entry.name)}</strong></td><td>${escapeHtml(entry.email)}</td><td>${escapeHtml(entry.role)}</td><td>${statusPill(entry.status)}</td><td>${date(entry.createdAt)}</td><td>${date(entry.lastLoginAt)}</td></tr>`).join('');
      pageContent.innerHTML = `${heading('Admin access', 'Administrator identities are separate from customer accounts.')}${panel('Administrator accounts', 'Only administrator records can sign in here.', tableShell(['Administrator', 'Email', 'Role', 'Status', 'Created', 'Last sign-in'], rows, 'No administrator account is configured.'))}<div class="export-note"><strong>Role separation</strong><span>Customer credentials cannot open admin routes. Administrator passwords are stored as scrypt hashes and admin sessions are stored as token hashes.</span></div>`;
    } catch (error) { handleRequestError(error); }
  }

  function metricCard(label, value, foot, iconPath) {
    return `<article class="kpi-card"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon">${icon(iconPath)}</span></div><strong class="kpi-value">${typeof value === 'number' ? number(value) : escapeHtml(String(value))}</strong><span class="kpi-foot">${escapeHtml(foot)}</span></article>`;
  }

  async function renderShops() {
    currentPage = 'shops';
    setPageChrome('shops');
    pageContent.innerHTML = `${heading('Shops & counties', 'Merchant footprints across Kenya, catalog valuations, and regional performance.')}<div id="shops-kpis" class="loading-state"><span class="spinner"></span><span>Loading shops directory…</span></div>`;
    await loadShopsData();
  }

  async function loadShopsData() {
    const serial = ++requestNumber;
    const state = recordState.shops;
    const limit = responsivePageSize(false);
    const params = new URLSearchParams({ q: state.query, county: state.county, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/shops?${params}`);
      if (currentPage !== 'shops' || serial !== requestNumber) return;
      const s = result.summary || {};
      const shopIcon = '<path d="M3 10h18l-1 11H4L3 10zM2 10l2-7h16l2 7M9 21v-7h6v7"/>';
      const pinIcon = '<path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0z"/><circle cx="12" cy="10" r="2"/>';
      const moneyIcon = '<path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>';
      const itemIcon = '<path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10"/>';
      const chips = [{ county: 'all', label: 'All counties', shops: s.totalShops || 0 }, ...(result.countyBreakdown || []).map((c) => ({ county: c.county, label: c.county, shops: c.shops }))];
      const chipHtml = chips.map((c) => `<button class="county-chip ${state.county.toLowerCase() === c.county.toLowerCase() ? 'active' : ''}" data-county="${escapeHtml(c.county)}" type="button"><span>${escapeHtml(c.label)}</span><small>${number(c.shops)}</small></button>`).join('');
      const rows = (result.items || []).map((shop) => `<tr><td><strong>${escapeHtml(shop.shopName)}</strong><small>${escapeHtml(shop.name)} · ${escapeHtml(shop.email)}</small></td><td>${escapeHtml([shop.county, shop.country].filter(Boolean).join(', ') || 'Unspecified')}</td><td>${phoneCell(shop.phone)}</td><td>${installPill(shop)}</td><td class="number-cell">${number(shop.productCount)}</td><td>${number(shop.imageCount)} / ${number(shop.productCount)}</td><td>KES ${number(shop.stockValue)}</td><td>${number(shop.unitsSold)}</td><td>${statusPill(shop.status)}</td><td><button class="small-button" data-open-shop-user="${escapeHtml(shop.id)}" type="button">Manage</button></td></tr>`).join('');
      pageContent.innerHTML = `${heading('Shops & counties', 'Live merchant directory, Kenyan county distribution, and inventory valuation.')}
        <div class="kpi-grid compact">${metricCard('Registered shops', s.totalShops || 0, 'Active + suspended merchants', shopIcon)}${metricCard('Counties reached', s.countiesActive || 0, 'Identified merchant counties', pinIcon)}${metricCard('Inventory value', `KES ${number(s.totalStockValue || 0)}`, 'Stock remaining × selling price', moneyIcon)}${metricCard('Products synced', s.totalProducts || 0, 'Total SKUs across shops', itemIcon)}</div>
        ${panel('County breakdown', 'Filter merchant shops by county', `<div class="county-chips">${chipHtml}</div>`)}
        ${searchToolbar('Search shop, owner, email, phone, or county…', 'shops')}
        ${panel('Merchant shops', `${number(result.total)} shops matching filter`, tableShell(['Shop & merchant', 'County', 'Phone', 'App install', 'Products', 'Photos', 'Stock value', 'Units sold', 'Status', 'Action'], rows, 'No shops match your filter.'))}
        <div id="records-pagination">${pagination(Number(result.total) || 0, state.offset, Number(result.limit) || limit)}</div>`;
      attachSearch(loadShopsData, 'shops');
      attachPagination('shops', loadShopsData);
      pageContent.querySelectorAll('[data-county]').forEach((btn) => btn.addEventListener('click', () => {
        state.county = btn.dataset.county || 'all';
        state.offset = 0;
        void loadShopsData();
      }));
      pageContent.querySelectorAll('[data-open-shop-user]').forEach((btn) => btn.addEventListener('click', () => {
        currentPage = 'users';
        setPageChrome('users');
        void renderUserDetails(btn.dataset.openShopUser);
      }));
    } catch (error) { handleRequestError(error); }
  }

  async function renderDevices() {
    currentPage = 'devices';
    setPageChrome('devices');
    pageContent.innerHTML = `${heading('App installs & devices', 'Live Android fleet status, version adoption, FCM install verification, and update pushes.')}<div class="loading-state"><span class="spinner"></span><span>Loading registered devices…</span></div>`;
    await loadDevicesData();
  }

  async function loadDevicesData() {
    const serial = ++requestNumber;
    const state = recordState.devices;
    const limit = responsivePageSize(false);
    const params = new URLSearchParams({ q: state.query, status: state.status, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/devices?${params}`);
      if (currentPage !== 'devices' || serial !== requestNumber) return;
      const s = result.summary || {};
      const latest = result.latestRelease;
      const phoneIcon = '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>';
      const checkIcon = '<path d="M20 6 9 17l-5-5"/>';
      const warnIcon = '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>';
      const versionBadges = (result.versionSummary || []).map((v) => `<span class="county-chip"><strong>${escapeHtml(v.label)}</strong><small>${number(v.installed)} installed · ${number(v.uninstalled)} uninstalled</small></span>`).join('');
      const rows = (result.items || []).map((dev) => {
        const badge = dev.status === 'installed'
          ? (dev.isOutdated ? '<span class="status-pill low">Outdated</span>' : '<span class="status-pill">Installed</span>')
          : '<span class="status-pill out">Uninstalled</span>';
        return `<tr><td><strong>${escapeHtml(dev.shopName)}</strong><small>${escapeHtml(dev.name)} · ${escapeHtml(dev.email)}</small></td><td>${phoneCell(dev.phone)}<small>${escapeHtml(dev.county || '—')}</small></td><td><strong>${dev.appVersionCode ? `v${number(dev.appVersionCode)}` : 'Unknown'}</strong><small>${escapeHtml(dev.platform)} · token ${escapeHtml(dev.tokenHint)}</small></td><td>${badge}<small>${dev.lastCheckedAt ? `Checked ${date(dev.lastCheckedAt, true)}` : 'Unchecked'}</small></td><td>${date(dev.updatedAt, true)}</td><td><button class="small-button" data-probe-account="${escapeHtml(dev.accountId)}" type="button">Check live</button></td></tr>`;
      }).join('');
      const searchIcon = '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>';
      pageContent.innerHTML = `${heading('App installs & devices', latest ? `Latest release: v${escapeHtml(latest.versionName)} (build ${number(latest.versionCode)}). Probe FCM tokens and push updates.` : 'Android device fleet install tracking and FCM verification.')}
        <div class="kpi-grid compact">${metricCard('Registered devices', s.totalDevices || 0, 'FCM push tokens tracked', phoneIcon)}${metricCard('Active installs', s.installedCount || 0, 'Verified reachable via FCM', checkIcon)}${metricCard('Uninstalled', s.uninstalledCount || 0, 'Detected UNREGISTERED tokens', warnIcon)}${metricCard('Outdated builds', s.outdatedCount || 0, latest ? `Below build v${number(latest.versionCode)}` : 'Waiting for manifest', phoneIcon)}</div>
        ${panel('Version rollout breakdown', 'Installed vs uninstalled counts per build number', `<div class="county-chips">${versionBadges || '<span class="panel-subtitle">No registered device versions yet.</span>'}</div>`)}
        <div class="table-toolbar"><label class="search-box">${icon(searchIcon)}<input id="record-search" type="search" value="${escapeHtml(state.query)}" placeholder="Search shop, owner, email, county, or v48…" autocomplete="off" /></label><select class="filter-select" id="device-status-filter" aria-label="Filter devices by install status"><option value="all" ${state.status === 'all' ? 'selected' : ''}>All devices</option><option value="installed" ${state.status === 'installed' ? 'selected' : ''}>Installed</option><option value="uninstalled" ${state.status === 'uninstalled' ? 'selected' : ''}>Uninstalled</option><option value="outdated" ${state.status === 'outdated' ? 'selected' : ''}>Outdated build</option></select></div>
        <div class="page-tools"><div><button class="small-button" id="probe-all-devices" type="button">Check all installs via FCM</button> <button class="small-button" id="push-outdated-devices" type="button">Push update alert to outdated</button></div><span class="result-count">${number(result.total)} device(s)</span></div>
        ${panel('Registered devices', 'Live FCM status per merchant device', tableShell(['Merchant / shop', 'Phone & county', 'Build & token hint', 'Install status', 'Last seen', 'Probe'], rows, 'No registered notification devices found.'))}
        <div id="records-pagination">${pagination(Number(result.total) || 0, state.offset, Number(result.limit) || limit)}</div>`;
      attachSearch(loadDevicesData, 'devices');
      attachPagination('devices', loadDevicesData);
      document.getElementById('device-status-filter')?.addEventListener('change', (e) => {
        state.status = e.target.value;
        state.offset = 0;
        void loadDevicesData();
      });
      document.getElementById('probe-all-devices')?.addEventListener('click', (e) => void runDeviceInstallProbe(null, e.currentTarget));
      document.getElementById('push-outdated-devices')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        if (!window.confirm('Send an update notification to all installed outdated devices?')) return;
        btn.disabled = true;
        btn.textContent = 'Sending…';
        try {
          const res = await request('/devices/push-update', { method: 'POST', body: '{}' });
          showToast(`Pushed v${res.versionName} alert: ${number(res.sent)} sent, ${number(res.unregistered)} uninstalled, ${number(res.errors)} errors.`);
          await loadDevicesData();
        } catch (err) {
          showToast(err.message || 'Could not send update pushes.');
        } finally {
          btn.disabled = false;
          btn.textContent = 'Push update alert to outdated';
        }
      });
      pageContent.querySelectorAll('[data-probe-account]').forEach((btn) => btn.addEventListener('click', (e) => void runDeviceInstallProbe(btn.dataset.probeAccount, e.currentTarget)));
    } catch (error) { handleRequestError(error); }
  }

  async function runDeviceInstallProbe(accountId, button) {
    const orig = button ? button.textContent : '';
    if (button) { button.disabled = true; button.textContent = 'Checking…'; }
    try {
      const res = await request('/check-installs', { method: 'POST', body: JSON.stringify(accountId ? { accountId } : {}) });
      showToast(`Checked ${number(res.checked)} device(s): ${number(res.installed)} installed, ${number(res.uninstalled)} uninstalled.`);
      await loadDevicesData();
    } catch (err) {
      showToast(err.message || 'Install probe failed.');
    } finally {
      if (button) { button.disabled = false; button.textContent = orig; }
    }
  }

  async function renderMedia() {
    currentPage = 'media';
    setPageChrome('media');
    pageContent.innerHTML = `${heading('Media & TeleDrive', 'Audit synced stock images, missing product photos, profile photos, and TeleDrive disk storage.')}<div class="loading-state"><span class="spinner"></span><span>Loading TeleDrive media inventory…</span></div>`;
    await loadMediaData();
  }

  function mediaKeyOf(item) {
    return `${item.accountId || ''}:${item.itemId || ''}`;
  }

  function mediaApiPath(item) {
    return `/media/stock/${encodeURIComponent(item.accountId)}/${encodeURIComponent(item.itemId)}`;
  }

  function mediaSyncPill(item) {
    if (!item.hasImage) return '<span class="status-pill out">Missing photo</span>';
    return item.teledriveSaved
      ? '<span class="status-pill">TeleDrive + DB</span>'
      : '<span class="status-pill low">DB only</span>';
  }

  function bindMediaGalleryControls() {
    const state = recordState.media;
    const selectItem = (nextKey, switchToGallery = false) => {
      if (!nextKey) return;
      state.selectedKey = nextKey;
      if (switchToGallery) state.view = 'gallery';
      renderMediaShell(lastMediaItems, state.lastSummary || {}, state.lastTotal || lastMediaItems.length, state.lastLimit || 20);
      const activeTile = pageContent.querySelector('.macos-film-tile.active');
      activeTile?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    };

    pageContent.querySelectorAll('[data-media-view]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view = btn.dataset.mediaView || 'gallery';
        renderMediaShell(lastMediaItems, state.lastSummary || {}, state.lastTotal || lastMediaItems.length, state.lastLimit || 20);
      });
    });

    pageContent.querySelectorAll('[data-select-media]').forEach((el) => {
      el.addEventListener('click', () => {
        const key = el.dataset.selectMedia;
        const switchGallery = el.dataset.openGallery === '1';
        selectItem(key, switchGallery);
      });
    });

    const step = (delta) => {
      if (!lastMediaItems.length) return;
      const idx = Math.max(0, lastMediaItems.findIndex((it) => mediaKeyOf(it) === state.selectedKey));
      const nextIdx = (idx + delta + lastMediaItems.length) % lastMediaItems.length;
      selectItem(mediaKeyOf(lastMediaItems[nextIdx]), false);
    };

    pageContent.querySelector('[data-media-prev]')?.addEventListener('click', () => step(-1));
    pageContent.querySelector('[data-media-next]')?.addEventListener('click', () => step(1));

    pageContent.querySelectorAll('[data-media-lightbox]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const selected = lastMediaItems.find((it) => mediaKeyOf(it) === state.selectedKey);
        if (!selected || !selected.hasImage) return;
        const apiPath = mediaApiPath(selected);
        const url = await fetchProtectedBlobUrl(apiPath);
        if (!url) return;
        const overlay = document.createElement('div');
        overlay.className = 'macos-lightbox';
        overlay.innerHTML = `<div class="macos-lightbox-inner"><div class="macos-lightbox-bar"><div><strong>${escapeHtml(selected.itemName)}</strong> · <span>${escapeHtml(selected.shopName)} · ${formatBytes(selected.bytes || 0)}</span></div><button class="macos-stage-btn" data-close-lb type="button">Close</button></div><img src="${url}" alt="${escapeHtml(selected.itemName)}" /></div>`;
        overlay.addEventListener('click', (e) => {
          if (e.target === overlay || e.target.closest('[data-close-lb]')) overlay.remove();
        });
        document.body.appendChild(overlay);
      });
    });

    pageContent.querySelector('[data-media-download]')?.addEventListener('click', async () => {
      const selected = lastMediaItems.find((it) => mediaKeyOf(it) === state.selectedKey);
      if (!selected || !selected.hasImage) return;
      const url = await fetchProtectedBlobUrl(mediaApiPath(selected));
      if (!url) return;
      const a = document.createElement('a');
      a.href = url;
      a.download = `${(selected.itemName || selected.itemId || 'stock-photo').replace(/[^a-zA-Z0-9_-]+/g, '-')}.jpg`;
      document.body.appendChild(a);
      a.click();
      a.remove();
    });

    if (!mediaKeyListenerBound) {
      mediaKeyListenerBound = true;
      window.addEventListener('keydown', (e) => {
        if (currentPage !== 'media') return;
        if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        if (e.key === 'Escape') {
          document.querySelector('.macos-lightbox')?.remove();
          return;
        }
        if (e.key === 'ArrowLeft') step(-1);
        if (e.key === 'ArrowRight') step(1);
      });
    }
  }

  function renderMediaShell(items, s, total, limit) {
    const state = recordState.media;
    state.lastSummary = s;
    state.lastTotal = total;
    state.lastLimit = limit;
    lastMediaItems = items;
    const validSelected = items.find((it) => mediaKeyOf(it) === state.selectedKey) || items[0] || null;
    state.selectedKey = validSelected ? mediaKeyOf(validSelected) : '';

    const photoIcon = '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 16-5-5-11 9"/>';
    const diskIcon = '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>';
    const warnIcon = '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>';
    const searchIcon = '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>';
    const galleryIcon = '<rect x="3" y="3" width="18" height="12" rx="2"/><rect x="3" y="17" width="4" height="4" rx="1"/><rect x="10" y="17" width="4" height="4" rx="1"/><rect x="17" y="17" width="4" height="4" rx="1"/>';
    const gridIcon = '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>';
    const listIcon = '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><path d="M3 6h.01M3 12h.01M3 18h.01"/>';
    const prevIcon = '<polyline points="15 18 9 12 15 6"/>';
    const nextIcon = '<polyline points="9 18 15 12 9 6"/>';
    const expandIcon = '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>';

    const selectedIdx = validSelected ? items.findIndex((it) => mediaKeyOf(it) === state.selectedKey) : -1;
    let bodyHtml = '';

    if (!items.length) {
      bodyHtml = '<div class="table-empty">No stock media records match your search.</div>';
    } else if (state.view === 'gallery' && validSelected) {
      const stageImg = validSelected.hasImage
        ? `<img class="macos-stage-img" alt="${escapeHtml(validSelected.itemName)}" data-auth-img="${mediaApiPath(validSelected)}" />`
        : `<div class="macos-stage-empty">${icon(photoIcon)}<span>No uploaded image<br/>${escapeHtml(validSelected.itemName)}</span></div>`;
      const inspectorThumb = validSelected.hasImage
        ? `<img class="macos-inspector-thumb" alt="" data-auth-img="${mediaApiPath(validSelected)}" />`
        : '<div class="macos-inspector-thumb-empty">NONE</div>';
      const filmstripHtml = items.map((item) => {
        const key = mediaKeyOf(item);
        const isActive = key === state.selectedKey;
        const inner = item.hasImage
          ? `<img alt="${escapeHtml(item.itemName)}" data-auth-img="${mediaApiPath(item)}" />`
          : `<span class="macos-film-empty">${escapeHtml(item.itemName)}</span>`;
        return `<button class="macos-film-tile ${isActive ? 'active' : ''}" data-select-media="${escapeHtml(key)}" title="${escapeHtml(item.itemName)}" type="button">${inner}</button>`;
      }).join('');
      bodyHtml = `
        <div class="macos-gallery-layout">
          <div class="macos-stage">
            <div class="macos-stage-topbar">
              <span class="macos-stage-counter">${selectedIdx + 1} of ${items.length}</span>
              <button class="macos-stage-btn" data-media-lightbox="1" ${validSelected.hasImage ? '' : 'disabled'} type="button">${icon(expandIcon)} Quick Look</button>
            </div>
            <div class="macos-stage-canvas">
              <button class="macos-nav-arrow prev" data-media-prev="1" ${items.length <= 1 ? 'disabled' : ''} aria-label="Previous photo" type="button">${icon(prevIcon)}</button>
              ${stageImg}
              <button class="macos-nav-arrow next" data-media-next="1" ${items.length <= 1 ? 'disabled' : ''} aria-label="Next photo" type="button">${icon(nextIcon)}</button>
            </div>
            <div class="macos-stage-caption">
              <div><strong>${escapeHtml(validSelected.itemName)}</strong><span>${escapeHtml(validSelected.category)} · ${escapeHtml(validSelected.shopName)}</span></div>
              <span>${validSelected.bytes ? formatBytes(validSelected.bytes) : '0 B'}</span>
            </div>
          </div>
          <aside class="macos-inspector">
            <div class="macos-inspector-head">
              ${inspectorThumb}
              <div class="macos-inspector-title">
                <h3>${escapeHtml(validSelected.itemName)}</h3>
                <p>${escapeHtml(validSelected.itemId)}</p>
              </div>
            </div>
            <div>${mediaSyncPill(validSelected)}</div>
            <dl class="macos-meta-list">
              <div><dt>Shop</dt><dd>${escapeHtml(validSelected.shopName)}</dd></div>
              <div><dt>Merchant</dt><dd>${escapeHtml(validSelected.accountEmail)}</dd></div>
              <div><dt>Kind</dt><dd>${validSelected.mimeType ? escapeHtml(validSelected.mimeType) : '—'}</dd></div>
              <div><dt>Size</dt><dd>${validSelected.bytes ? formatBytes(validSelected.bytes) : '0 B'}</dd></div>
              <div><dt>Updated</dt><dd>${validSelected.updatedAt ? date(validSelected.updatedAt, true) : '—'}</dd></div>
            </dl>
            <div class="macos-meta-path">${validSelected.storagePath ? escapeHtml(validSelected.storagePath) : 'No TeleDrive file recorded'}</div>
            <div class="macos-inspector-actions">
              <button class="macos-btn-blue" data-media-lightbox="1" ${validSelected.hasImage ? '' : 'disabled'} type="button">Quick Look</button>
              <button class="macos-btn-black" data-media-download="1" ${validSelected.hasImage ? '' : 'disabled'} type="button">Download</button>
            </div>
          </aside>
        </div>
        <div class="macos-filmstrip">${filmstripHtml}</div>`;
    } else if (state.view === 'grid') {
      const cardsHtml = items.map((item) => {
        const key = mediaKeyOf(item);
        const isActive = key === state.selectedKey;
        const inner = item.hasImage
          ? `<img alt="${escapeHtml(item.itemName)}" data-auth-img="${mediaApiPath(item)}" /><span class="macos-photo-badge">${item.teledriveSaved ? 'TeleDrive' : 'DB'}</span>`
          : `<div class="macos-photo-missing">No Photo</div><span class="macos-photo-badge missing">Missing</span>`;
        return `<button class="macos-photo-card ${isActive ? 'active' : ''}" data-select-media="${escapeHtml(key)}" data-open-gallery="1" type="button"><div class="macos-photo-frame">${inner}</div><div class="macos-photo-caption"><strong>${escapeHtml(item.itemName)}</strong><small>${escapeHtml(item.shopName)} · ${item.bytes ? formatBytes(item.bytes) : '0 B'}</small></div></button>`;
      }).join('');
      bodyHtml = `<div class="macos-grid">${cardsHtml}</div>`;
    } else {
      const rows = items.map((item) => {
        const thumb = item.hasImage
          ? `<img class="media-thumb" alt="" data-auth-img="${mediaApiPath(item)}" />`
          : '<div class="media-thumb-empty">NONE</div>';
        return `<tr class="macos-table-row-btn" data-select-media="${escapeHtml(mediaKeyOf(item))}" data-open-gallery="1"><td>${thumb}</td><td><strong>${escapeHtml(item.itemName)}</strong><small>${escapeHtml(item.itemId)} · ${escapeHtml(item.category)}</small></td><td>${escapeHtml(item.shopName)}<small>${escapeHtml(item.accountEmail)}</small></td><td>${mediaSyncPill(item)}<small>${item.storagePath ? escapeHtml(item.storagePath) : 'No uploaded image recorded'}</small></td><td>${item.mimeType ? escapeHtml(item.mimeType) : '—'}<small>${item.bytes ? formatBytes(item.bytes) : '0 B'}</small></td><td>${item.updatedAt ? date(item.updatedAt, true) : '—'}</td></tr>`;
      }).join('');
      bodyHtml = tableShell(['Preview', 'Product', 'Shop', 'Storage status', 'Format & size', 'Updated'], rows, 'No stock media records found.');
    }

    pageContent.innerHTML = `${heading('Media & TeleDrive', 'Browse product images stored in TeleDrive and SQLite across merchant accounts.')}
      <div class="kpi-grid compact">${metricCard('Synced stock photos', s.withPhotos || 0, `Out of ${number(s.totalItems || 0)} catalog products`, photoIcon)}${metricCard('Missing photos', s.missingPhotos || 0, 'Items showing fallback sample icon', warnIcon)}${metricCard('TeleDrive usage', formatBytes(s.teledriveBytes || 0), `${number(s.teledriveFiles || 0)} files on TeleDrive mount`, diskIcon)}${metricCard('Profile & security files', (s.profilePhotos || 0) + (s.securityCaptures || 0), `${number(s.profilePhotos)} profile · ${number(s.securityCaptures)} security`, photoIcon)}</div>
      <section class="macos-gallery-window">
        <header class="macos-titlebar">
          <div class="macos-titlebar-left">
            <span class="macos-traffic" aria-hidden="true"><span class="macos-dot black"></span><span class="macos-dot blue"></span><span class="macos-dot white"></span></span>
            <div class="macos-window-title">TeleDrive Gallery <span class="macos-count">${number(total)}</span></div>
          </div>
          <div class="macos-titlebar-right">
            <label class="search-box macos-search">${icon(searchIcon)}<input id="record-search" type="search" value="${escapeHtml(state.query)}" placeholder="Search photo, shop, ID…" autocomplete="off" /></label>
            <select class="filter-select macos-filter" id="media-filter" aria-label="Filter media items"><option value="all" ${state.filter === 'all' ? 'selected' : ''}>All products</option><option value="synced" ${state.filter === 'synced' ? 'selected' : ''}>Synced only</option><option value="missing" ${state.filter === 'missing' ? 'selected' : ''}>Missing only</option></select>
            <div class="macos-segmented" role="tablist" aria-label="TeleDrive view mode">
              <button class="macos-seg-btn ${state.view === 'gallery' ? 'active' : ''}" data-media-view="gallery" type="button">${icon(galleryIcon)} Gallery</button>
              <button class="macos-seg-btn ${state.view === 'grid' ? 'active' : ''}" data-media-view="grid" type="button">${icon(gridIcon)} Grid</button>
              <button class="macos-seg-btn ${state.view === 'list' ? 'active' : ''}" data-media-view="list" type="button">${icon(listIcon)} List</button>
            </div>
          </div>
        </header>
        ${bodyHtml}
      </section>
      <div id="records-pagination">${pagination(Number(total) || 0, state.offset, Number(limit) || 20)}</div>`;
    attachSearch(loadMediaData, 'media');
    attachPagination('media', loadMediaData);
    document.getElementById('media-filter')?.addEventListener('change', (e) => {
      state.filter = e.target.value;
      state.offset = 0;
      void loadMediaData();
    });
    bindMediaGalleryControls();
    hydrateProtectedImages(pageContent);
  }

  async function loadMediaData() {
    const serial = ++requestNumber;
    clearBlobUrls();
    const state = recordState.media;
    const limit = state.view === 'list' ? responsivePageSize(false) : 30;
    const params = new URLSearchParams({ q: state.query, filter: state.filter, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/media?${params}`);
      if (currentPage !== 'media' || serial !== requestNumber) return;
      renderMediaShell(result.items || [], result.summary || {}, Number(result.total) || 0, Number(result.limit) || limit);
    } catch (error) { handleRequestError(error); }
  }

  async function renderSecurity() {
    currentPage = 'security';
    setPageChrome('security');
    pageContent.innerHTML = `${heading('Security & sessions', 'Monitor active customer/admin sessions, revoke compromised sessions, and inspect security captures.')}<div class="loading-state"><span class="spinner"></span><span>Loading security telemetry…</span></div>`;
    await loadSecurityData();
  }

  async function loadSecurityData() {
    const serial = ++requestNumber;
    clearBlobUrls();
    const state = recordState.security;
    const limit = responsivePageSize(true);
    const params = new URLSearchParams({ q: state.query, limit: String(limit), offset: String(state.offset) });
    try {
      const result = await request(`/security?${params}`);
      if (currentPage !== 'security' || serial !== requestNumber) return;
      const s = result.summary || {};
      const lockIcon = '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 1 1 8 0v4"/>';
      const shieldIcon = '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>';
      const camIcon = '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>';
      const sessionRows = (result.activeAccountSessions || []).map((row) => `<tr><td><strong>${escapeHtml(row.shopName)}</strong><small>${escapeHtml(row.name)} · ${escapeHtml(row.email)}</small></td><td class="number-cell">${number(row.sessionCount)}</td><td>${row.lastSeenAt ? date(row.lastSeenAt, true) : '—'}</td><td>${date(row.maxExpiresAt, true)}</td><td>${statusPill(row.status)}</td><td><button class="danger-button" data-revoke-account="${escapeHtml(row.accountId)}" type="button">Revoke sessions</button></td></tr>`).join('');
      const captureCards = (result.captures || []).map((cap) => `<article class="capture-card"><img alt="Security capture" data-auth-img="/media/security/${encodeURIComponent(cap.accountId)}/${encodeURIComponent(cap.id)}" /><div class="capture-meta"><strong>${escapeHtml(cap.shopName)}</strong><small>${escapeHtml(cap.email)}</small><small>${date(cap.capturedAt, true)} · #${number(cap.seq)}</small></div></article>`).join('');
      pageContent.innerHTML = `${heading('Security & sessions', 'Live customer session controls and encrypted TeleDrive security capture audit.')}
        <div class="kpi-grid compact">${metricCard('Customer sessions', s.activeCustomerSessions || 0, 'Active unexpired tokens', lockIcon)}${metricCard('Admin sessions', s.activeAdminSessions || 0, 'Signed-in administrator sessions', shieldIcon)}${metricCard('Suspended shops', s.suspendedAccounts || 0, 'Accounts currently blocked', lockIcon)}${metricCard('Security captures', s.totalCaptures || 0, 'Saved app-open captures', camIcon)}</div>
        ${panel('Active merchant sessions', 'Force sign-out for any merchant account immediately', tableShell(['Merchant / shop', 'Sessions', 'Last seen', 'Expires', 'Status', 'Action'], sessionRows, 'No active merchant sessions.'))}
        ${searchToolbar('Filter security captures by shop, name, or email…', 'security')}
        ${panel('Recent security captures', `${number(result.total)} capture(s) stored`, `<div class="capture-grid">${captureCards || '<div class="table-empty">No security captures recorded.</div>'}</div>`)}
        <div id="records-pagination">${pagination(Number(result.total) || 0, state.offset, Number(result.limit) || limit)}</div>`;
      attachSearch(loadSecurityData, 'security');
      attachPagination('security', loadSecurityData);
      pageContent.querySelectorAll('[data-revoke-account]').forEach((btn) => btn.addEventListener('click', async () => {
        const accountId = btn.dataset.revokeAccount;
        if (!window.confirm('Revoke all active login sessions for this merchant?')) return;
        btn.disabled = true;
        try {
          const res = await request(`/users/${encodeURIComponent(accountId)}/revoke-sessions`, { method: 'POST', body: '{}' });
          showToast(`Revoked ${number(res.revoked)} active session(s).`);
          await loadSecurityData();
        } catch (err) {
          showToast(err.message || 'Could not revoke sessions.');
          btn.disabled = false;
        }
      }));
      hydrateProtectedImages(pageContent);
    } catch (error) { handleRequestError(error); }
  }

  async function renderMessaging() {
    currentPage = 'messaging';
    setPageChrome('messaging');
    pageContent.innerHTML = `${heading('Messaging & push campaigns', 'Reach opted-in merchants via email or target installed/outdated devices via Firebase push.')}<div class="loading-state"><span class="spinner"></span><span>Loading audience segments…</span></div>`;
    try {
      const data = await request('/messaging');
      if (currentPage !== 'messaging') return;
      const mailIcon = '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>';
      const pushIcon = '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>';
      const warnIcon = '<circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>';
      const channelSegments = {
        email: [
          { value: 'opted_in', label: `All opted-in merchants (${number(data.optedInAccounts)})` },
          { value: 'uninstalled_opted_in', label: `Uninstalled app — opted-in recovery (${number(data.uninstalledOptedInCount)})` },
        ],
        push: [
          { value: 'outdated_app', label: `Outdated app installs (${number(data.outdatedPushDevices)})` },
          { value: 'installed_all', label: `All installed devices (${number(data.installedPushDevices)})` },
        ],
      };
      const formBody = `<form class="compose-form" id="campaign-form">
        <div class="compose-row">
          <div class="field-group"><label for="campaign-channel">DELIVERY CHANNEL</label><select id="campaign-channel"><option value="email">Email (Resend · respects marketing opt-in)</option><option value="push">Push notification (Firebase FCM)</option></select></div>
          <div class="field-group"><label for="campaign-segment">RECIPIENT SEGMENT</label><select id="campaign-segment"></select></div>
        </div>
        <div class="field-group"><label for="campaign-subject">SUBJECT / NOTIFICATION TITLE</label><input id="campaign-subject" type="text" maxlength="140" required placeholder="e.g. New JengaBiz app update ready — better photo sync" /></div>
        <div class="field-group"><label for="campaign-message">MESSAGE BODY</label><textarea id="campaign-message" maxlength="2000" required placeholder="Write a clear message for merchants..."></textarea></div>
        <div class="compose-actions"><span class="panel-subtitle" id="campaign-config-note">${data.emailConfigured ? 'Email ready' : 'Email not configured'} · ${data.pushConfigured ? 'FCM ready' : 'FCM not configured'}</span><button class="primary-button" id="campaign-submit" type="submit">Send campaign</button></div>
      </form>`;
      pageContent.innerHTML = `${heading('Messaging & push campaigns', 'Broadcast announcements or re-engage uninstalled merchants who opted in to marketing updates.')}
        <div class="kpi-grid compact">${metricCard('Opted-in merchants', data.optedInAccounts || 0, `${number(data.optedOutAccounts || 0)} opted out`, mailIcon)}${metricCard('Uninstalled (opted in)', data.uninstalledOptedInCount || 0, 'Eligible for win-back emails', warnIcon)}${metricCard('Installed push devices', data.installedPushDevices || 0, 'Active Android FCM targets', pushIcon)}${metricCard('Outdated app devices', data.outdatedPushDevices || 0, data.latestRelease ? `Below v${escapeHtml(data.latestRelease.versionName)}` : 'Update target devices', pushIcon)}</div>
        ${panel('Compose broadcast', 'Messages are sent only to active eligible accounts/devices', formBody)}
        <div class="export-note"><strong>Compliance &amp; consent</strong><span>Email campaigns strictly filter to active accounts with <code>marketing_opt_in = true</code>. Push notifications update device install state automatically if FCM returns <code>UNREGISTERED</code>.</span></div>`;
      const channelSelect = document.getElementById('campaign-channel');
      const segmentSelect = document.getElementById('campaign-segment');
      const syncSegments = () => {
        const opts = channelSegments[channelSelect.value] || [];
        segmentSelect.innerHTML = opts.map((o) => `<option value="${o.value}">${escapeHtml(o.label)}</option>`).join('');
      };
      syncSegments();
      channelSelect.addEventListener('change', syncSegments);
      document.getElementById('campaign-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const channel = channelSelect.value;
        const segment = segmentSelect.value;
        const subject = document.getElementById('campaign-subject').value.trim();
        const message = document.getElementById('campaign-message').value.trim();
        if (!subject || !message) return showToast('Enter both subject and message.');
        if (!window.confirm(`Send ${channel.toUpperCase()} campaign "${subject}" to ${segmentSelect.selectedOptions[0]?.textContent}?`)) return;
        const submit = document.getElementById('campaign-submit');
        submit.disabled = true;
        submit.textContent = 'Sending…';
        try {
          const res = await request('/messaging/broadcast', {
            method: 'POST',
            body: JSON.stringify({ channel, segment, subject, message }),
          });
          showToast(`Campaign complete: ${number(res.sent)} sent, ${number(res.failed)} failed (out of ${number(res.targeted)} targeted).`);
          await renderMessaging();
        } catch (err) {
          showToast(err.message || 'Campaign failed.');
          submit.disabled = false;
          submit.textContent = 'Send campaign';
        }
      });
    } catch (error) { handleRequestError(error); }
  }

  async function renderSystem() {
    currentPage = 'system';
    setPageChrome('system');
    pageContent.innerHTML = `${heading('System & releases', 'Live service readiness, latest Android APK manifest, SQLite table totals, and TeleDrive health.')}<div class="loading-state"><span class="spinner"></span><span>Inspecting live runtime…</span></div>`;
    try {
      const data = await request('/system');
      if (currentPage !== 'system') return;
      const t = data.tables || {};
      const s = data.storage || {};
      const integ = data.integrations || {};
      const rel = data.release;
      const runtime = data.runtime || {};
      const checkIcon = '<path d="M20 6 9 17l-5-5"/>';
      const diskIcon = '<ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>';
      const pkgIcon = '<path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10"/>';
      const pill = (ok, onText = 'Configured', offText = 'Not set') => `<span class="status-pill ${ok ? '' : 'out'}">${ok ? onText : offText}</span>`;
      const tableRows = [
        ['Accounts', t.accounts], ['Active/total sessions', t.sessions], ['Admin accounts', t.adminUsers],
        ['Admin sessions', t.adminSessions], ['Stock items', t.stockItems], ['Stock images', t.stockImages],
        ['Profile photos', t.profileImages], ['Security captures', t.securityCaptures],
        ['Notification devices', t.notificationDevices], ['Referral rewards', t.referralRewards],
      ].map(([k, v]) => `<tr><td><strong>${escapeHtml(k)}</strong></td><td class="number-cell">${number(v)}</td></tr>`).join('');
      pageContent.innerHTML = `${heading('System & releases', 'Live server diagnostics, release manifest, and storage infrastructure.')}
        <div class="kpi-grid compact">${metricCard('Latest APK release', rel ? `v${rel.versionName}` : 'Unavailable', rel ? `Build ${number(rel.versionCode)}` : 'Manifest unreachable', pkgIcon)}${metricCard('TeleDrive files', s.fileCount || 0, formatBytes(s.totalBytes || 0), diskIcon)}${metricCard('DB records total', (t.accounts || 0) + (t.stockItems || 0) + (t.stockImages || 0), `${number(t.accounts)} accounts · ${number(t.stockItems)} items`, checkIcon)}${metricCard('Backend uptime', `${number(runtime.uptimeSeconds || 0)}s`, runtime.nodeVersion || 'Node.js', checkIcon)}</div>
        <div class="dashboard-grid equal">
          ${panel('Release manifest & integrations', 'Current OTA Android APK and provider readiness', `<dl class="detail-fields">
            <div><dt>Version</dt><dd>${rel ? `v${escapeHtml(rel.versionName)} (build ${number(rel.versionCode)})` : 'Unavailable'}</dd></div>
            <div><dt>Released</dt><dd>${rel?.releasedAt ? date(rel.releasedAt) : '—'}</dd></div>
            <div><dt>APK URL</dt><dd class="hash-value">${escapeHtml(rel?.apkUrl || '—')}</dd></div>
            <div><dt>SHA-256</dt><dd class="hash-value">${escapeHtml(rel?.sha256 || '—')}</dd></div>
            <div><dt>Resend email OTP &amp; campaigns</dt><dd>${pill(integ.emailConfigured)}</dd></div>
            <div><dt>Firebase FCM push &amp; install probe</dt><dd>${pill(integ.pushConfigured)}</dd></div>
            <div><dt>SQLite at-rest encryption</dt><dd>${pill(integ.encryptionConfigured)}</dd></div>
            <div><dt>TeleDrive storage mount</dt><dd>${pill(s.exists, 'Mounted & ready', s.teledriveConfigured ? 'Directory missing' : 'DB-only mode')}</dd></div>
          </dl>`)}
          ${panel('SQLite database table counts', 'Live record counts across core tables', tableShell(['Table', 'Rows'], tableRows))}
        </div>`;
    } catch (error) { handleRequestError(error); }
  }

  function handleRequestError(error) {
    if (error.status === 401 || error.status === 403) {
      token = '';
      sessionStorage.removeItem(TOKEN_KEY);
      showAuth(error.status === 403 ? 'This administrator does not have access to this view.' : 'Administrator sign-in is required.');
      return;
    }
    pageContent.innerHTML = `<div class="error-banner"><div><strong>Could not load JengaBiz data</strong>${escapeHtml(error.message || 'Check your connection and try again.')}</div></div>`;
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    authError.hidden = true;
    loginButton.disabled = true;
    loginButton.textContent = 'Signing in…';
    const form = new FormData(loginForm);
    try {
      const result = await request('/login', {
        method: 'POST',
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      }, '');
      token = result.sessionToken || result.adminToken || '';
      setAdmin(result.admin);
      const overview = await request('/overview');
      sessionStorage.setItem(TOKEN_KEY, token);
      hideAuth();
      currentPage = 'overview';
      setPageChrome('overview');
      await paintOverviewFromData(overview);
    } catch (error) {
      const rejectedToken = token;
      token = '';
      sessionStorage.removeItem(TOKEN_KEY);
      if (rejectedToken) void request('/logout', { method: 'POST', body: '{}' }, rejectedToken).catch(() => {});
      authError.textContent = error.status === 401 ? 'Administrator email or password is incorrect.' : error.message || 'Could not connect. Try again.';
      authError.hidden = false;
    } finally {
      loginButton.disabled = false;
      loginButton.innerHTML = 'Sign in securely <span aria-hidden="true">→</span>';
    }
  });

  function paintOverviewFromData(data) {
    currentPage = 'overview';
    setPageChrome('overview');
    renderOverviewFromResult(data);
  }

  function renderOverviewFromResult(data) {
    const t = data.totals;
    const allT = data.allTimeTotals || t;
    const period = data.period || { range: overviewFilter.range, label: 'Last 6 months', fromDate: '', toDate: '' };
    if (!overviewFilter.from && period.fromDate) overviewFilter.from = period.fromDate;
    if (!overviewFilter.to && period.toDate) overviewFilter.to = period.toDate;
    const shopIcon = '<path d="M3 10h18l-1 11H4L3 10zM2 10l2-7h16l2 7M9 21v-7h6v7"/>';
    const itemIcon = '<path d="M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10"/>';
    const qtyIcon = '<path d="M4 19V9M10 19V5M16 19v-7M22 19H2"/>';
    const referralIcon = '<path d="M7 17 17 7M8 7h9v9M5 12v7h7"/>';
    const activeIcon = '<path d="M20 6 9 17l-5-5"/>';
    const kpi = (label, value, sub, path) => `<article class="kpi-card"><div class="kpi-top"><span class="kpi-label">${label}</span><span class="kpi-icon">${icon(path)}</span></div><strong class="kpi-value">${number(value)}</strong><span class="kpi-foot">${sub}</span></article>`;
    const signupRows = data.signups || [];
    const max = Math.max(...signupRows.map((row) => Number(row.count)), 1);
    const barColsClass = `cols-${Math.max(1, Math.min(14, signupRows.length || 6))}`;
    const signupChart = signupRows.map((row) => {
      const level = Math.max(0, Math.min(100, Math.ceil((Number(row.count) / max) * 10) * 10));
      return `<div class="bar-column"><span class="bar-count">${number(row.count)}</span><div class="bar-track"><div class="bar h${level}"></div></div><span class="bar-label">${escapeHtml(row.label)}</span></div>`;
    }).join('');
    const recentRows = (data.recentShops || []).map((user) => `<tr><td><strong>${escapeHtml(user.name)}</strong><small>${escapeHtml(user.shopName)}</small></td><td>${escapeHtml(user.email)}<small>${phoneCell(user.phone)}</small></td><td>${installPill(user)}</td><td>${escapeHtml(user.referralCode || '—')}</td><td>${marketingPill(user.marketingOptIn)}</td><td>${statusPill(user.status || 'active')}</td><td>${number(user.productCount)}</td><td>${date(user.createdAt)}</td></tr>`).join('');
    const lowRows = (data.lowStockItems || []).slice(0, 5).map((item) => `<div class="attention-row"><div><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.shopName)} · ${escapeHtml(item.category)}</small></div><span class="attention-quantity ${Number(item.stockRemaining) === 0 ? 'empty' : ''}">${number(item.stockRemaining)} left</span></div>`).join('');
    const presetOptions = [
      ['today', 'Today'],
      ['7d', 'Last 7 days'],
      ['30d', 'Last 30 days'],
      ['3m', 'Last 3 months'],
      ['6m', 'Last 6 months'],
      ['12m', 'Last 12 months'],
      ['ytd', 'Year to date'],
      ['all', 'All time'],
      ['custom', 'Custom range'],
    ].map(([value, label]) => `<option value="${value}" ${overviewFilter.range === value ? 'selected' : ''}>${label}</option>`).join('');
    const spanText = period.fromDate && period.toDate
      ? `${date(period.fromDate)} – ${date(period.toDate)}`
      : period.label;
    const isAllTime = overviewFilter.range === 'all';
    const customInputs = overviewFilter.range === 'custom'
      ? `<div class="custom-date-group"><input class="date-input" id="overview-from" type="date" aria-label="Start date" value="${escapeHtml(overviewFilter.from || period.fromDate || '')}" /><span class="date-separator">–</span><input class="date-input" id="overview-to" type="date" aria-label="End date" value="${escapeHtml(overviewFilter.to || period.toDate || '')}" /><button class="small-button" id="overview-apply" type="button">Apply</button></div>`
      : '';
    const timestamp = new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date());
    pageContent.innerHTML = `<div class="page-heading"><div><h1>Platform overview</h1><p>Manage customer accounts and review analytics for <strong>${escapeHtml(period.label)}</strong> (${escapeHtml(spanText)}).</p></div><div class="overview-heading-right"><div class="overview-filter-bar"><select class="filter-select" id="overview-range-filter" aria-label="Filter dashboard analytics by date range">${presetOptions}</select>${customInputs}</div><span class="date-caption">Updated ${timestamp}</span></div></div>
      <div class="kpi-grid">${kpi('Customer accounts', t.shops, isAllTime ? 'All registered shops' : `Joined in period · ${number(allT.shops)} total`, shopIcon)}${kpi('Active accounts', t.activeUsers, isAllTime ? `${number(t.suspendedUsers)} suspended` : `${number(t.suspendedUsers)} suspended · ${number(allT.activeUsers)} active total`, activeIcon)}${kpi('Products tracked', t.products, isAllTime ? 'Across all customers' : `From joined shops · ${number(allT.products)} total`, itemIcon)}${kpi('Units on hand', t.unitsOnHand, isAllTime ? `${number(t.unitsSold)} recorded sold` : `${number(t.unitsSold)} sold · ${number(allT.unitsOnHand)} total`, qtyIcon)}${kpi('Referral points', t.referralPoints, isAllTime ? `${number(t.referrals)} completed referrals` : `${number(t.referrals)} referrals in range · ${number(allT.referralPoints)} total`, referralIcon)}</div>
      <div class="dashboard-grid"><section class="panel"><header class="panel-header"><div><h2>Customer signups</h2><span class="panel-subtitle">${escapeHtml(period.label)} · ${escapeHtml(spanText)}</span></div><span class="chart-legend"><i></i> New accounts</span></header><div class="chart-wrap"><div class="bar-chart ${barColsClass}">${signupChart}</div></div></section>
      ${panel('Inventory attention', isAllTime ? 'Low and out-of-stock products' : `Low stock (${number(t.outOfStock)} out, ${number(t.lowStock)} low)`, `<div class="stock-summary">${lowRows || '<div class="attention-empty">No low stock records in this window.</div>'}</div>`, '<button class="text-link" data-go="inventory" type="button">View inventory</button>')}</div>
      ${panel('Recently joined customers', `Accounts created in ${period.label}`, tableShell(['Customer / shop', 'Email & full phone', 'App install', 'Referral code', 'Marketing', 'Status', 'Products', 'Joined'], recentRows, 'No customers registered in this date window.'), '<button class="text-link" data-go="users" type="button">Manage users</button>')}`;
    pageContent.querySelectorAll('[data-go]').forEach((button) => button.addEventListener('click', () => setPage(button.dataset.go)));
    document.getElementById('overview-range-filter')?.addEventListener('change', (event) => {
      overviewFilter.range = event.target.value;
      if (overviewFilter.range === 'custom') {
        if (!overviewFilter.from) overviewFilter.from = period.fromDate || '';
        if (!overviewFilter.to) overviewFilter.to = period.toDate || '';
        renderOverviewFromResult(data);
        if (overviewFilter.from && overviewFilter.to) {
          void renderOverview({ showLoading: false });
        }
        return;
      }
      overviewFilter.from = '';
      overviewFilter.to = '';
      void renderOverview({ showLoading: false });
    });
    document.getElementById('overview-apply')?.addEventListener('click', () => {
      const fromInput = document.getElementById('overview-from')?.value || '';
      const toInput = document.getElementById('overview-to')?.value || '';
      if (!fromInput || !toInput) {
        showToast('Choose both a start date and end date.');
        return;
      }
      overviewFilter.range = 'custom';
      overviewFilter.from = fromInput;
      overviewFilter.to = toInput;
      void renderOverview({ showLoading: false });
    });
  }

  document.querySelectorAll('.nav-item').forEach((button) => button.addEventListener('click', () => setPage(button.dataset.page)));
  async function refreshCurrentPage() {
    const button = document.getElementById('refresh-button');
    if (button.disabled) return;
    button.disabled = true;
    button.classList.add('refreshing');
    button.setAttribute('aria-busy', 'true');
    try {
      if (currentPage === 'overview') await renderOverview({ showLoading: false });
      else if (currentPage === 'users') await loadUserRows();
      else if (currentPage === 'shops') await loadShopsData();
      else if (currentPage === 'inventory') await loadInventoryRows();
      else if (currentPage === 'referrals') await loadReferralRows();
      else if (currentPage === 'devices') await loadDevicesData();
      else if (currentPage === 'messaging') await renderMessaging();
      else if (currentPage === 'media') await loadMediaData();
      else if (currentPage === 'security') await loadSecurityData();
      else if (currentPage === 'admins') await renderAdmins({ showLoading: false });
      else if (currentPage === 'system') await renderSystem();
      else showToast('Your export options are up to date.');
    } finally {
      button.disabled = false;
      button.classList.remove('refreshing');
      button.removeAttribute('aria-busy');
    }
  }
  document.getElementById('refresh-button').addEventListener('click', () => void refreshCurrentPage());
  document.getElementById('menu-button').addEventListener('click', () => {
    sidebar.classList.toggle('open');
    scrim.classList.toggle('open');
  });
  scrim.addEventListener('click', () => {
    sidebar.classList.remove('open');
    scrim.classList.remove('open');
  });
  document.getElementById('logout-button').addEventListener('click', () => {
    const oldToken = token;
    token = '';
    sessionStorage.removeItem(TOKEN_KEY);
    showAuth();
    showToast('You have signed out.');
    void request('/logout', { method: 'POST', body: '{}' }, oldToken).catch(() => {});
  });

  async function start() {
    if (!token) return showAuth();
    try {
      const result = await request('/me');
      setAdmin(result.admin);
      hideAuth();
      await renderOverview();
    } catch (error) { handleRequestError(error); }
  }

  void start();
})();
