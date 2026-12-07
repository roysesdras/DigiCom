/**
 * DigiCom SuperAdmin Control Dashboard Module
 * Fully adapted for both Mobile & Desktop devices.
 * Mobile-First Responsive Card View + Desktop Tabular View.
 * ZERO Emojis - Clean SVG Icons & Professional Typography.
 */

(function () {
  'use strict';

  if (window.AdminDashboard) return;

  const state = {
    metrics: null,
    users: [],
    onlineUsersList: [],
    activeAnnouncement: null,
    broadcastImageUrl: '',
    isUploadingBroadcastImage: false,
    searchQuery: '',
    activeTab: 'metrics', // 'metrics' | 'users' | 'broadcast'
    isLoading: false
  };

  // SVG Icons (Zero Emojis)
  const icons = {
    shield: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
    users: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M23 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>`,
    activity: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>`,
    bell: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>`,
    trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`,
    slash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>`,
    close: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`,
    refresh: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"></polyline><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>`,
    search: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>`,
    key: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-1.5 1.5L14 9l-1.5-1.5L11 9l-1.5-1.5L8 9 3 14a4.24 4.24 0 0 0 6 6l5-5 1.5 1.5L17 20l1.5-1.5L20 20l2-2-4.5-4.5z"></path></svg>`,
    calendar: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line></svg>`,
    check: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>`
  };

  function escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function injectAdminStyles() {
    if (document.getElementById('admin-dashboard-styles')) return;
    const style = document.createElement('style');
    style.id = 'admin-dashboard-styles';
    style.textContent = `
      .admin-modal-overlay {
        position: fixed;
        top: 0; left: 0; right: 0; bottom: 0;
        background: rgba(11, 20, 26, 0.92);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        z-index: 99999;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 1.25rem;
        animation: adminFadeIn 0.2s cubic-bezier(0.16, 1, 0.3, 1);
        box-sizing: border-box;
      }
      @keyframes adminFadeIn {
        from { opacity: 0; transform: scale(0.97); }
        to { opacity: 1; transform: scale(1); }
      }
      .admin-modal-card {
        background: #111b21;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 16px;
        width: 100%;
        max-width: 1080px;
        max-height: 90vh;
        height: 90vh;
        display: flex;
        flex-direction: column;
        box-shadow: 0 25px 60px rgba(0, 0, 0, 0.7);
        overflow: hidden;
        color: #e9edef;
        font-family: inherit;
        box-sizing: border-box;
      }
      .admin-header {
        padding: 1rem 1.25rem;
        background: #202c33;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-shrink: 0;
        gap: 0.75rem;
      }
      .admin-title-box {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        min-width: 0;
      }
      .admin-title-box svg {
        color: #00a884;
        flex-shrink: 0;
      }
      .admin-title-box h2 {
        font-size: 1.1rem;
        font-weight: 700;
        margin: 0;
        color: #f1f5f9;
        letter-spacing: 0.02em;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .admin-badge-role {
        padding: 0.2rem 0.55rem;
        background: rgba(16, 185, 129, 0.15);
        border: 1px solid rgba(16, 185, 129, 0.3);
        color: #10b981;
        font-size: 0.7rem;
        font-weight: 700;
        border-radius: 99px;
        text-transform: uppercase;
        letter-spacing: 0.04em;
        flex-shrink: 0;
      }
      .admin-badge-role.role-admin {
        background: rgba(244, 63, 94, 0.15);
        border-color: rgba(244, 63, 94, 0.3);
        color: #fb7185;
      }
      .admin-badge-role.role-member {
        background: rgba(56, 189, 248, 0.15);
        border-color: rgba(56, 189, 248, 0.3);
        color: #38bdf8;
      }
      .admin-header-actions {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        flex-shrink: 0;
      }
      .admin-header-btn {
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.08);
        color: #94a3b8;
        cursor: pointer;
        width: 38px;
        height: 38px;
        border-radius: 10px;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        transition: all 0.15s ease;
        padding: 0;
      }
      .admin-header-btn:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #f1f5f9;
      }
      .admin-header-btn:active {
        transform: scale(0.94);
      }
      .admin-header-btn.spinning svg {
        animation: adminSpin 0.6s linear infinite;
      }
      @keyframes adminSpin {
        100% { transform: rotate(360deg); }
      }
      .admin-nav-tabs {
        display: flex;
        background: #111b21;
        padding: 0.4rem 1.25rem 0 1.25rem;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        gap: 0.5rem;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
        scrollbar-width: none;
        flex-shrink: 0;
      }
      .admin-nav-tabs::-webkit-scrollbar {
        display: none;
      }
      .admin-tab-btn {
        background: transparent;
        border: none;
        color: #94a3b8;
        padding: 0.75rem 0.95rem;
        font-size: 0.85rem;
        font-weight: 600;
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 0.45rem;
        border-bottom: 2.5px solid transparent;
        white-space: nowrap;
        flex-shrink: 0;
        transition: all 0.15s ease;
        border-radius: 6px 6px 0 0;
      }
      .admin-tab-btn:hover {
        color: #e2e8f0;
        background: rgba(255, 255, 255, 0.03);
      }
      .admin-tab-btn.active {
        color: #00a884;
        border-bottom-color: #00a884;
      }
      .admin-tab-btn svg {
        flex-shrink: 0;
      }
      .admin-content {
        padding: 1.25rem;
        overflow-y: auto;
        flex: 1;
        -webkit-overflow-scrolling: touch;
        box-sizing: border-box;
      }
      .admin-grid-metrics {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
        gap: 0.9rem;
        margin-bottom: 1.25rem;
      }
      .metric-card {
        background: #1f2c34;
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 12px;
        padding: 1rem;
        display: flex;
        flex-direction: column;
        gap: 0.35rem;
        box-shadow: 0 2px 6px rgba(0,0,0,0.15);
      }
      .metric-label {
        font-size: 0.75rem;
        color: #94a3b8;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.03em;
      }
      .metric-val {
        font-size: 1.5rem;
        font-weight: 700;
        color: #f8fafc;
        line-height: 1.2;
      }
      .metric-sub {
        font-size: 0.75rem;
        color: #94a3b8;
        line-height: 1.35;
      }
      .metric-online-tags {
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem;
        margin-top: 0.35rem;
        max-height: 70px;
        overflow-y: auto;
      }
      .online-tag {
        font-size: 0.7rem;
        font-weight: 600;
        background: rgba(16, 185, 129, 0.15);
        color: #10b981;
        padding: 2px 7px;
        border-radius: 4px;
        border: 1px solid rgba(16, 185, 129, 0.25);
        white-space: nowrap;
      }
      .metrics-channels-card {
        margin-top: 1.25rem;
        padding: 1.15rem;
        background: #1f2c34;
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 12px;
      }
      .metrics-section-title {
        margin: 0 0 0.85rem 0;
        font-size: 0.95rem;
        font-weight: 700;
        color: #f8fafc;
      }
      .metrics-channels-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
        gap: 0.85rem;
      }
      .channel-stat-box {
        background: rgba(0, 0, 0, 0.2);
        border: 1px solid rgba(255, 255, 255, 0.04);
        border-radius: 8px;
        padding: 0.75rem;
      }
      .stat-label {
        font-size: 0.78rem;
        color: #94a3b8;
        display: block;
      }
      .stat-value {
        color: #f8fafc;
        display: block;
        font-size: 1.1rem;
        margin-top: 0.25rem;
      }
      .stat-value.stat-sos {
        color: #f43f5e;
      }
      .admin-users-header-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.75rem;
        margin-bottom: 1rem;
        flex-wrap: wrap;
      }
      .admin-search-box {
        display: flex;
        align-items: center;
        gap: 0.65rem;
        background: #192734;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 10px;
        padding: 0.5rem 0.85rem;
        flex: 1;
        min-width: 220px;
      }
      .admin-search-box svg {
        color: #94a3b8;
        flex-shrink: 0;
      }
      .admin-search-box input {
        background: transparent;
        border: none;
        color: #f8fafc;
        font-size: 1rem;
        outline: none;
        width: 100%;
      }
      .admin-search-box input::placeholder {
        color: #64748b;
      }
      .btn-clear-search {
        background: transparent;
        border: none;
        color: #94a3b8;
        cursor: pointer;
        padding: 0;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .btn-clear-search:hover {
        color: #f8fafc;
      }
      .admin-users-count-badge {
        font-size: 0.78rem;
        color: #94a3b8;
        background: rgba(255, 255, 255, 0.05);
        padding: 0.35rem 0.7rem;
        border-radius: 8px;
        white-space: nowrap;
      }
      .admin-desktop-view {
        display: block;
      }
      .admin-mobile-cards-view {
        display: none;
      }
      .admin-table-wrapper {
        background: #1f2c34;
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 12px;
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
      }
      .admin-table {
        width: 100%;
        border-collapse: collapse;
        text-align: left;
        font-size: 0.85rem;
      }
      .admin-table th {
        background: #111b21;
        padding: 0.8rem 0.95rem;
        color: #94a3b8;
        font-weight: 600;
        text-transform: uppercase;
        font-size: 0.72rem;
        letter-spacing: 0.04em;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        white-space: nowrap;
      }
      .admin-table td {
        padding: 0.8rem 0.95rem;
        border-bottom: 1px solid rgba(255, 255, 255, 0.04);
        color: #e2e8f0;
        vertical-align: middle;
      }
      .admin-table tr:hover td {
        background: rgba(255, 255, 255, 0.02);
      }
      .admin-table tr:last-child td {
        border-bottom: none;
      }
      .status-pill {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        padding: 0.2rem 0.55rem;
        border-radius: 99px;
        font-size: 0.72rem;
        font-weight: 600;
        white-space: nowrap;
      }
      .status-pill.online {
        background: rgba(16, 185, 129, 0.15);
        color: #10b981;
        border: 1px solid rgba(16, 185, 129, 0.3);
      }
      .status-pill.offline {
        background: rgba(148, 163, 184, 0.12);
        color: #94a3b8;
        border: 1px solid rgba(148, 163, 184, 0.2);
      }
      .status-pill.banned {
        background: rgba(239, 68, 68, 0.15);
        color: #ef4444;
        border: 1px solid rgba(239, 68, 68, 0.3);
      }
      .admin-btn-action {
        padding: 0.42rem 0.75rem;
        border-radius: 8px;
        border: 1px solid transparent;
        font-size: 0.78rem;
        font-weight: 600;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        gap: 0.4rem;
        white-space: nowrap;
        transition: all 0.15s ease;
        user-select: none;
      }
      .admin-btn-action svg {
        flex-shrink: 0;
      }
      .btn-temp-code {
        background: rgba(245, 158, 11, 0.14);
        color: #fbbf24;
        border-color: rgba(245, 158, 11, 0.3);
      }
      .btn-temp-code:hover {
        background: rgba(245, 158, 11, 0.25);
        border-color: rgba(245, 158, 11, 0.45);
      }
      .btn-ban {
        background: rgba(239, 68, 68, 0.14);
        color: #f87171;
        border-color: rgba(239, 68, 68, 0.3);
      }
      .btn-ban:hover {
        background: rgba(239, 68, 68, 0.25);
        border-color: rgba(239, 68, 68, 0.45);
      }
      .btn-unban {
        background: rgba(16, 185, 129, 0.14);
        color: #34d399;
        border-color: rgba(16, 185, 129, 0.3);
      }
      .btn-unban:hover {
        background: rgba(16, 185, 129, 0.25);
        border-color: rgba(16, 185, 129, 0.45);
      }
      .btn-nuke {
        background: rgba(239, 68, 68, 0.2);
        color: #fca5a5;
        border-color: rgba(239, 68, 68, 0.4);
        margin-left: 0.35rem;
      }
      .btn-nuke:hover {
        background: rgba(239, 68, 68, 0.35);
        border-color: rgba(239, 68, 68, 0.6);
      }

      /* Mobile User Cards */
      .admin-mobile-user-card {
        background: #1f2c34;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px;
        padding: 0.95rem;
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        box-shadow: 0 3px 10px rgba(0,0,0,0.2);
        transition: transform 0.15s ease, border-color 0.15s ease;
      }
      .admin-mobile-user-card.is-banned {
        border-color: rgba(239, 68, 68, 0.35);
        background: rgba(239, 68, 68, 0.04);
      }
      .card-mobile-header {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .card-mobile-avatar {
        width: 40px;
        height: 40px;
        border-radius: 50%;
        background: #111b21;
        color: #00a884;
        font-weight: 700;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 1rem;
        border: 1.5px solid rgba(0, 168, 132, 0.35);
        flex-shrink: 0;
      }
      .card-mobile-info {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 0.2rem;
      }
      .card-mobile-top-line {
        display: flex;
        align-items: center;
        gap: 0.45rem;
        flex-wrap: wrap;
      }
      .card-mobile-username {
        font-weight: 700;
        color: #f1f5f9;
        font-size: 0.95rem;
        word-break: break-all;
      }
      .card-mobile-fullname {
        font-size: 0.82rem;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .card-mobile-status {
        flex-shrink: 0;
      }
      .card-mobile-meta {
        display: flex;
        align-items: center;
        justify-content: space-between;
        font-size: 0.75rem;
        color: #64748b;
        padding-top: 0.35rem;
        border-top: 1px solid rgba(255, 255, 255, 0.05);
      }
      .meta-item {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
      }
      .meta-item svg {
        color: #94a3b8;
      }
      .card-mobile-actions {
        display: flex;
        gap: 0.5rem;
        width: 100%;
      }
      .card-mobile-actions .admin-btn-action {
        flex: 1;
        justify-content: center;
        min-height: 42px;
        font-size: 0.82rem;
        margin-left: 0;
      }

      /* Broadcast Form */
      .broadcast-card {
        background: #1f2c34;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px;
        padding: 1.25rem;
        max-width: 680px;
      }
      .broadcast-header {
        display: flex;
        gap: 0.85rem;
        margin-bottom: 1.1rem;
      }
      .broadcast-icon-box {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: rgba(0, 168, 132, 0.15);
        color: #00a884;
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
        border: 1px solid rgba(0, 168, 132, 0.3);
      }
      .broadcast-title {
        margin: 0 0 0.35rem 0;
        font-size: 1.05rem;
        color: #f8fafc;
        font-weight: 700;
      }
      .broadcast-desc {
        font-size: 0.84rem;
        color: #94a3b8;
        margin: 0;
        line-height: 1.4;
      }
      .broadcast-input-box {
        margin-bottom: 1rem;
      }
      .broadcast-input-box textarea {
        width: 100%;
        box-sizing: border-box;
        background: #111b21;
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 10px;
        padding: 0.95rem;
        color: #f8fafc;
        font-size: 1rem;
        resize: vertical;
        min-height: 120px;
        outline: none;
        font-family: inherit;
        transition: border-color 0.15s ease;
      }
      .broadcast-input-box textarea:focus {
        border-color: #00a884;
      }
      .broadcast-actions {
        display: flex;
        gap: 0.75rem;
      }
      .btn-send-broadcast {
        background: #00a884;
        color: #111b21;
        border: none;
        border-radius: 10px;
        padding: 0.8rem 1.35rem;
        font-weight: 700;
        font-size: 0.9rem;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        flex: 1.2;
        min-height: 44px;
        transition: background 0.15s ease, transform 0.1s ease;
      }
      .btn-send-broadcast:hover {
        background: #029474;
      }
      .btn-send-broadcast:active {
        transform: scale(0.98);
      }
      .btn-clear-broadcast {
        background: rgba(239, 68, 68, 0.15);
        border: 1px solid rgba(239, 68, 68, 0.35);
        color: #fca5a5;
        border-radius: 10px;
        padding: 0.8rem 1.15rem;
        font-weight: 600;
        font-size: 0.85rem;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        min-height: 44px;
        transition: background 0.15s ease, transform 0.1s ease;
      }
      .btn-clear-broadcast:hover {
        background: rgba(239, 68, 68, 0.28);
      }
      .btn-clear-broadcast:active {
        transform: scale(0.98);
      }

      /* Responsive Breakpoints */
      @media (max-width: 768px) {
        .admin-modal-overlay {
          padding: 0 !important;
          align-items: stretch !important;
          justify-content: stretch !important;
        }
        .admin-modal-card {
          width: 100vw !important;
          height: 100% !important;
          height: 100dvh !important;
          max-height: 100dvh !important;
          border-radius: 0 !important;
          border: none !important;
          box-shadow: none !important;
        }
        .admin-header {
          padding-top: max(0.85rem, env(safe-area-inset-top)) !important;
          padding-left: max(1rem, env(safe-area-inset-left)) !important;
          padding-right: max(1rem, env(safe-area-inset-right)) !important;
          padding-bottom: 0.75rem !important;
        }
        .admin-title-box h2 {
          font-size: 0.98rem !important;
        }
        .admin-badge-role {
          font-size: 0.65rem !important;
          padding: 0.15rem 0.45rem !important;
        }
        .admin-nav-tabs {
          padding-left: max(0.65rem, env(safe-area-inset-left)) !important;
          padding-right: max(0.65rem, env(safe-area-inset-right)) !important;
          padding-top: 0.25rem !important;
          gap: 0.25rem !important;
        }
        .admin-tab-btn {
          padding: 0.65rem 0.75rem !important;
          font-size: 0.8rem !important;
          min-height: 42px !important;
        }
        .admin-content {
          padding-left: max(0.85rem, env(safe-area-inset-left)) !important;
          padding-right: max(0.85rem, env(safe-area-inset-right)) !important;
          padding-bottom: max(1.5rem, env(safe-area-inset-bottom)) !important;
          padding-top: 0.85rem !important;
        }
        .admin-grid-metrics {
          grid-template-columns: repeat(2, 1fr) !important;
          gap: 0.6rem !important;
        }
        .metric-card {
          padding: 0.8rem !important;
        }
        .metric-val {
          font-size: 1.3rem !important;
        }
        .metrics-channels-grid {
          grid-template-columns: 1fr !important;
        }
        .admin-desktop-view {
          display: none !important;
        }
        .admin-mobile-cards-view {
          display: flex !important;
          flex-direction: column !important;
          gap: 0.75rem !important;
          width: 100% !important;
        }
        .broadcast-actions {
          flex-direction: column !important;
          width: 100% !important;
        }
        .btn-send-broadcast, .btn-clear-broadcast {
          width: 100% !important;
        }
      }

      @media (max-width: 420px) {
        .admin-grid-metrics {
          grid-template-columns: 1fr !important;
        }
        .card-mobile-actions {
          flex-wrap: wrap !important;
        }
        .card-mobile-actions .admin-btn-action {
          min-width: 45% !important;
        }
      }
    `;
    document.head.appendChild(style);
  }

  async function adminFetch(url, options = {}) {
    const token = localStorage.getItem('digicom_token');
    const headers = { ...(options.headers || {}) };
    if (token && !headers['Authorization']) {
      headers['Authorization'] = `Bearer ${token}`;
    }
    return fetch(url, {
      ...options,
      headers,
      credentials: 'include'
    });
  }

  async function fetchMetrics() {
    try {
      const res = await adminFetch('/api/admin/metrics', { headers: { 'Accept': 'application/json' } });
      const data = await res.json();
      if (data.success) {
        state.metrics = data.metrics;
        state.onlineUsersList = data.online_users_list || [];
      }
    } catch (e) {
      console.error('[Admin] Error fetching metrics:', e);
    }
  }

  async function fetchUsers() {
    try {
      const res = await adminFetch('/api/admin/users', { headers: { 'Accept': 'application/json' } });
      const data = await res.json();
      if (data.success) {
        state.users = data.users || [];
      }
    } catch (e) {
      console.error('[Admin] Error fetching users:', e);
    }
  }

  async function toggleBanUser(userId, currentBanState) {
    const actionName = currentBanState ? 'débannir' : 'bannir';
    const ok = window.showConfirmDialog
      ? await window.showConfirmDialog({
        title: `${currentBanState ? 'Débannir' : 'Bannir'} cet utilisateur ?`,
        message: `Voulez-vous vraiment ${actionName} cet utilisateur ?`,
        confirmText: currentBanState ? 'Débannir' : 'Bannir',
        danger: !currentBanState
      })
      : false;
    if (!ok) return;

    try {
      const res = await adminFetch('/api/admin/users/ban', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, banState: !currentBanState })
      });
      const data = await res.json();
      if (data.success) {
        if (window.showToast) {
          window.showToast(
            currentBanState ? 'Utilisateur débanni avec succès.' : 'Utilisateur suspendu et déconnecté.',
            'success'
          );
        }
        await fetchUsers();
        await fetchMetrics();
        renderAdminContent();
      } else {
        if (window.showToast) window.showToast(data.error || 'Erreur lors du bannissement', 'error');
      }
    } catch (e) {
      if (window.showToast) window.showToast('Erreur réseau', 'error');
    }
  }

  async function nukeUser(userId, username) {
    const ok = window.showConfirmDialog
      ? await window.showConfirmDialog({
        title: `Purger @${username} ?`,
        message: `ATTENTION: Voulez-vous TOUT SUPPRIMER pour @${username} ?\n\nCela effacera définitivement le compte, TOUS ses messages envoyés/reçus et ses fichiers joints.`,
        confirmText: 'Continuer',
        danger: true
      })
      : false;
    if (!ok) {
      return;
    }
    const confirmPrompt = window.showPromptDialog
      ? await window.showPromptDialog({
        title: 'Confirmation de purge totale',
        message: `Saisissez le nom d'utilisateur "${username}" pour confirmer la suppression définitive :`,
        placeholder: username,
        confirmText: 'Purger définitivement',
        danger: true
      })
      : null;
    if (confirmPrompt === null) {
      return;
    }
    const normalizeUname = (s) => String(s || '').trim().replace(/^@+/, '').toLowerCase();
    if (normalizeUname(confirmPrompt) !== normalizeUname(username)) {
      if (window.showToast) window.showToast('Confirmation incorrecte. Annulation de la suppression.', 'error');
      return;
    }

    try {
      const res = await adminFetch(`/api/admin/users/nuke/${userId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        if (window.showToast) window.showToast('Utilisateur et historique purgés avec succès.', 'success');
        await fetchUsers();
        await fetchMetrics();
        renderAdminContent();
      } else {
        if (window.showToast) window.showToast(data.error || 'Erreur lors de la purge', 'error');
      }
    } catch (e) {
      if (window.showToast) window.showToast('Erreur réseau', 'error');
    }
  }

  async function fetchActiveAnnouncement() {
    try {
      const res = await adminFetch('/api/announcements/latest', { headers: { 'Accept': 'application/json' } });
      const data = await res.json();
      if (data.success) {
        state.activeAnnouncement = data.announcement || null;
      }
    } catch (e) { }
  }

  async function sendBroadcast({ title, message, imageUrl }) {
    try {
      const res = await adminFetch('/api/admin/broadcast', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, message, imageUrl })
      });
      const data = await res.json();
      if (data.success) {
        if (window.showToast) window.showToast('Annonce diffusée en direct et par notification Push à tous les appareils !', 'success');
        state.broadcastImageUrl = '';
        await fetchActiveAnnouncement();
        renderAdminContent();
      } else {
        if (window.showToast) window.showToast(data.error || 'Erreur lors de l\'envoi', 'error');
      }
    } catch (e) {
      if (window.showToast) window.showToast('Erreur réseau', 'error');
    }
  }

  async function clearBroadcast() {
    const ok = window.showConfirmDialog
      ? await window.showConfirmDialog({
        title: 'Désactiver l\'annonce ?',
        message: 'Voulez-vous vraiment désactiver et archiver l\'annonce active pour tous les nouveaux arrivants ?',
        confirmText: 'Désactiver',
        danger: true
      })
      : false;
    if (!ok) return;
    try {
      const res = await adminFetch('/api/admin/announcements/clear', {
        method: 'POST'
      });
      const data = await res.json();
      if (data.success) {
        state.activeAnnouncement = null;
        if (window.showToast) window.showToast('L\'annonce active a été désactivée avec succès.', 'success');
        renderAdminContent();
      } else {
        if (window.showToast) window.showToast(data.error || 'Erreur lors de la désactivation', 'error');
      }
    } catch (e) {
      if (window.showToast) window.showToast('Erreur réseau', 'error');
    }
  }

  function renderAdminContent() {
    const container = document.getElementById('admin-dashboard-body');
    if (!container) return;

    if (state.activeTab === 'metrics') {
      const m = state.metrics || {};
      const onlineList = state.onlineUsersList || [];

      container.innerHTML = `
        <div class="admin-grid-metrics">
          <div class="metric-card">
            <span class="metric-label">Connectés Direct</span>
            <div style="display: flex; align-items: baseline; gap: 0.5rem;">
              <span class="metric-val" style="color: #10b981;">${m.online_users_count || 0}</span>
              <span style="font-size: 0.75rem; color: #94a3b8;">(${m.online_sockets || 0} sockets)</span>
            </div>
            ${onlineList.length > 0 ? `
              <div class="metric-online-tags">
                ${onlineList.map(u => `<span class="online-tag">@${escapeHtml(u.username || u.displayName)}</span>`).join('')}
              </div>
            ` : `<span class="metric-sub">Aucun membre en ligne</span>`}
          </div>

          <div class="metric-card">
            <span class="metric-label">Tickets Support SOS</span>
            <span class="metric-val" style="color: #f43f5e;">${m.sos_tickets_count || 0}</span>
            <span class="metric-sub">${m.support_messages || 0} messages SOS échangés</span>
          </div>

          <div class="metric-card">
            <span class="metric-label">Salons Actifs</span>
            <span class="metric-val">${m.total_salons || 0}</span>
            <span class="metric-sub">Groupes de discussion officiels</span>
          </div>

          <div class="metric-card">
            <span class="metric-label">Utilisateurs Enregistrés</span>
            <span class="metric-val">${m.total_users || 0}</span>
            <span class="metric-sub">${m.banned_users || 0} membre(s) banni(s)</span>
          </div>

          <div class="metric-card">
            <span class="metric-label">Messages Aujourd'hui</span>
            <span class="metric-val" style="color: #38bdf8;">${m.today_messages || 0}</span>
            <span class="metric-sub">${m.total_messages || 0} messages au total</span>
          </div>

          <div class="metric-card">
            <span class="metric-label">Mémoire Serveur VPS</span>
            <span class="metric-val">${m.server_memory_mb || 0} MB</span>
            <span class="metric-sub">Uptime: ${m.server_uptime_hours || 0} heures</span>
          </div>
        </div>

        <div class="metrics-channels-card">
          <h4 class="metrics-section-title">Répartition des Échanges & Canaux</h4>
          <div class="metrics-channels-grid">
            <div class="channel-stat-box">
              <span class="stat-label">Discussions 1-à-1 :</span>
              <strong class="stat-value">${m.direct_messages || 0} messages</strong>
            </div>
            <div class="channel-stat-box">
              <span class="stat-label">Messages de Salons :</span>
              <strong class="stat-value">${m.salon_messages || 0} messages</strong>
            </div>
            <div class="channel-stat-box">
              <span class="stat-label">Assistance Support SOS :</span>
              <strong class="stat-value stat-sos">${m.support_messages || 0} messages</strong>
            </div>
          </div>
        </div>
      `;
    } else if (state.activeTab === 'users') {
      const query = (state.searchQuery || '').trim().toLowerCase();
      let filteredUsers = state.users;
      if (query) {
        filteredUsers = filteredUsers.filter(u => 
          (u.username || '').toLowerCase().includes(query) ||
          (u.display_name || '').toLowerCase().includes(query) ||
          (u.role || '').toLowerCase().includes(query)
        );
      }

      // Desktop table rows
      const rowsHtml = filteredUsers.map(u => {
        const isBanned = Boolean(u.is_banned);
        const isOnline = Boolean(u.is_online);
        return `
          <tr>
            <td><strong>@${escapeHtml(u.username)}</strong></td>
            <td>${escapeHtml(u.display_name || u.username)}</td>
            <td><span class="admin-badge-role ${u.role === 'admin' ? 'role-admin' : 'role-member'}">${escapeHtml(u.role)}</span></td>
            <td>
              ${isBanned 
                ? `<span class="status-pill banned">Banni</span>`
                : isOnline 
                  ? `<span class="status-pill online">En ligne</span>` 
                  : `<span class="status-pill offline">Hors ligne</span>`}
            </td>
            <td>${u.created_at ? new Date(u.created_at).toLocaleDateString('fr-FR') : '-'}</td>
            <td style="text-align: right;">
              <button type="button" class="admin-btn-action btn-temp-code" data-user-id="${u.id}" data-username="${escapeHtml(u.username)}" title="Générer un code d'assistance temporaire de 15 min">
                ${icons.key} Code de secours
              </button>
              <button type="button" class="admin-btn-action ${isBanned ? 'btn-unban' : 'btn-ban'}" data-user-id="${u.id}" data-banned="${isBanned ? '1' : '0'}">
                ${isBanned ? icons.check : icons.slash} ${isBanned ? 'Débannir' : 'Bannir'}
              </button>
              ${u.role !== 'admin' ? `
                <button type="button" class="admin-btn-action btn-nuke" data-nuke-id="${u.id}" data-username="${escapeHtml(u.username)}" title="Suppression totale du compte">
                  ${icons.trash} Nuke
                </button>
              ` : ''}
            </td>
          </tr>
        `;
      }).join('');

      // Mobile cards
      const cardsHtml = filteredUsers.map(u => {
        const isBanned = Boolean(u.is_banned);
        const isOnline = Boolean(u.is_online);
        const initial = (u.display_name || u.username || '?').charAt(0).toUpperCase();
        const dateStr = u.created_at ? new Date(u.created_at).toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' }) : '-';
        return `
          <div class="admin-mobile-user-card ${isBanned ? 'is-banned' : ''}">
            <div class="card-mobile-header">
              <div class="card-mobile-avatar">${escapeHtml(initial)}</div>
              <div class="card-mobile-info">
                <div class="card-mobile-top-line">
                  <span class="card-mobile-username">@${escapeHtml(u.username)}</span>
                  <span class="admin-badge-role ${u.role === 'admin' ? 'role-admin' : 'role-member'}">${escapeHtml(u.role)}</span>
                </div>
                <div class="card-mobile-fullname">${escapeHtml(u.display_name || u.username)}</div>
              </div>
              <div class="card-mobile-status">
                ${isBanned 
                  ? `<span class="status-pill banned">Banni</span>`
                  : isOnline 
                    ? `<span class="status-pill online">En ligne</span>` 
                    : `<span class="status-pill offline">Hors ligne</span>`}
              </div>
            </div>

            <div class="card-mobile-meta">
              <span class="meta-item">${icons.calendar} Inscrit le ${dateStr}</span>
            </div>

            <div class="card-mobile-actions">
              <button type="button" class="admin-btn-action btn-temp-code" data-user-id="${u.id}" data-username="${escapeHtml(u.username)}" title="Générer un code d'assistance temporaire de 15 min">
                ${icons.key} <span>Secours</span>
              </button>
              <button type="button" class="admin-btn-action ${isBanned ? 'btn-unban' : 'btn-ban'}" data-user-id="${u.id}" data-banned="${isBanned ? '1' : '0'}">
                ${isBanned ? icons.check : icons.slash} <span>${isBanned ? 'Débannir' : 'Bannir'}</span>
              </button>
              ${u.role !== 'admin' ? `
                <button type="button" class="admin-btn-action btn-nuke" data-nuke-id="${u.id}" data-username="${escapeHtml(u.username)}" title="Suppression irréversible du compte">
                  ${icons.trash} <span>Nuke</span>
                </button>
              ` : ''}
            </div>
          </div>
        `;
      }).join('');

      container.innerHTML = `
        <div class="admin-users-header-bar">
          <div class="admin-search-box">
            ${icons.search}
            <input type="search" id="admin-search-input" name="admin_user_search"
              placeholder="Rechercher par pseudo, nom ou rôle..." value="${escapeHtml(state.searchQuery)}"
              autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" inputmode="search" enterkeyhint="search"
              data-form-type="other" data-1p-ignore="true" data-lpignore="true" data-bwignore="true" aria-autocomplete="none">
            ${state.searchQuery ? `<button type="button" id="btn-clear-search" class="btn-clear-search" title="Effacer">${icons.close}</button>` : ''}
          </div>
          <div class="admin-users-count-badge">
            ${filteredUsers.length} contact${filteredUsers.length > 1 ? 's' : ''}
          </div>
        </div>

        <!-- Desktop Tabular View -->
        <div class="admin-table-wrapper admin-desktop-view">
          <table class="admin-table">
            <thead>
              <tr>
                <th>Identifiant</th>
                <th>Nom d'affichage</th>
                <th>Rôle</th>
                <th>Statut</th>
                <th>Date d'inscription</th>
                <th style="text-align: right;">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="6" style="text-align:center; padding: 2.5rem; color: #94a3b8;">Aucun utilisateur trouvé.</td></tr>'}
            </tbody>
          </table>
        </div>

        <!-- Mobile Cards View -->
        <div class="admin-mobile-cards-view">
          ${cardsHtml || '<div style="text-align:center; padding: 2.5rem 1rem; color: #94a3b8; font-size: 0.9rem;">Aucun utilisateur trouvé.</div>'}
        </div>
      `;

      const searchInput = document.getElementById('admin-search-input');
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          state.searchQuery = e.target.value;
          renderAdminContent();
          const nextInput = document.getElementById('admin-search-input');
          if (nextInput) {
            nextInput.focus();
            nextInput.selectionStart = nextInput.selectionEnd = nextInput.value.length;
          }
        });
      }

      const clearSearchBtn = document.getElementById('btn-clear-search');
      if (clearSearchBtn) {
        clearSearchBtn.addEventListener('click', () => {
          state.searchQuery = '';
          renderAdminContent();
        });
      }

      // Attach button events (works automatically for both desktop and mobile views)
      container.querySelectorAll('.btn-ban, .btn-unban').forEach(btn => {
        btn.addEventListener('click', () => {
          const uid = btn.dataset.userId;
          const isBanned = btn.dataset.banned === '1';
          toggleBanUser(uid, isBanned);
        });
      });

      container.querySelectorAll('.btn-nuke').forEach(btn => {
        btn.addEventListener('click', () => {
          const uid = btn.dataset.nukeId;
          const uname = btn.dataset.username;
          nukeUser(uid, uname);
        });
      });

      container.querySelectorAll('.btn-temp-code').forEach(btn => {
        btn.addEventListener('click', async () => {
          const uid = btn.dataset.userId;
          const uname = btn.dataset.username;
          try {
            const res = await adminFetch(`/api/admin/users/${uid}/generate-reset-code`, { method: 'POST' });
            const data = await res.json();
            if (data.success) {
              if (window.showPromptDialog) {
                await window.showPromptDialog({
                  title: `Code temporaire (@${uname})`,
                  message: 'Ce code à 6 chiffres est valable 15 minutes. Transmettez-le en privé à l\'utilisateur :',
                  defaultValue: data.tempCode,
                  readOnly: true,
                  isCode: true,
                  copyOnConfirm: true,
                  confirmText: 'Copier le code',
                  cancelText: 'Fermer'
                });
              }
            } else {
              if (window.showToast) window.showToast(data.error || 'Erreur lors de la génération du code', 'error');
            }
          } catch (e) {
            if (window.showToast) window.showToast('Erreur réseau', 'error');
          }
        });
      });
    } else if (state.activeTab === 'broadcast') {
      const activeAnn = state.activeAnnouncement;
      container.innerHTML = `
        ${activeAnn ? `
          <div class="broadcast-card" style="margin-bottom: 1rem; border: 1px solid rgba(16, 185, 129, 0.28) !important; background: rgba(16, 185, 129, 0.06);">
            <div style="display:flex; align-items:center; justify-content:space-between; gap:0.75rem; margin-bottom:0.5rem;">
              <span style="font-size:0.76rem; font-weight:700; color:#34d399; text-transform:uppercase; letter-spacing:0.04em;">● Annonce actuellement active</span>
              <span style="font-size:0.74rem; color:#94a3b8;">${activeAnn.created_at ? new Date(activeAnn.created_at).toLocaleString('fr-FR') : ''}</span>
            </div>
            <div style="font-weight:700; color:#f8fafc; font-size:0.98rem; margin-bottom:0.35rem;">${escapeHtml(activeAnn.title || 'Annonce')}</div>
            <div style="font-size:0.85rem; color:#cbd5e1; white-space:pre-wrap; max-height:110px; overflow-y:auto;">${escapeHtml(activeAnn.content || '')}</div>
            ${activeAnn.image_url ? `<div style="margin-top:0.5rem;"><img src="${escapeHtml(activeAnn.image_url)}" alt="Image d'annonce" style="max-height:90px; border-radius:8px; object-fit:cover;"></div>` : ''}
          </div>
        ` : ''}

        <div class="broadcast-card">
          <div class="broadcast-header">
            <div class="broadcast-icon-box">${icons.bell}</div>
            <div>
              <h3 class="broadcast-title">Diffusion d'une annonce générale système</h3>
              <p class="broadcast-desc">Affiche une fiche officielle structurée à tous les membres (en direct ou à leur prochaine ouverture) et envoie une notification Push sur tous les smartphones Android et ordinateurs.</p>
            </div>
          </div>

          <div class="broadcast-input-box" style="margin-bottom: 0.75rem;">
            <label for="broadcast-title-input" style="display:block; font-size:0.78rem; font-weight:600; color:#94a3b8; margin-bottom:0.35rem;">Titre de l'annonce</label>
            <input type="text" id="broadcast-title-input" placeholder="Ex : Mise à jour DigiCom v1.0.3.5 disponible !" maxlength="140"
              style="width:100%; padding:0.72rem 0.9rem; border-radius:10px; background:rgba(15,23,42,0.85); color:#f8fafc; border:1px solid rgba(255,255,255,0.12) !important; font-size:0.92rem;">
          </div>

          <div class="broadcast-input-box">
            <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.5rem; margin-bottom:0.4rem;">
              <label for="broadcast-text" style="display:block; font-size:0.78rem; font-weight:600; color:#94a3b8; margin:0;">Contenu structuré (sauts de ligne, **gras**, listes "- ", titres "## ", liens, images ![Légende](url))</label>
              <div style="display:inline-flex; align-items:center; gap:0.45rem;">
                <input type="file" id="broadcast-inline-image-input" accept="image/jpeg,image/png,image/webp,image/gif" style="display:none;">
                <button type="button" id="btn-insert-broadcast-inline-image" class="admin-btn-action" style="padding:0.38rem 0.72rem; font-size:0.76rem; gap:0.35rem;" title="Insérer une image à l'endroit du curseur (ou collez une capture avec Ctrl+V)">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
                  <span id="label-insert-broadcast-inline-image">Insérer une image dans le texte</span>
                </button>
              </div>
            </div>
            <textarea id="broadcast-text" placeholder="Bonjour à tous,\n\nVoici les nouveautés de cette version :\n- **Notes vocales HD** avec écoute discrète à l'oreille\n- **Ouverture hors-ligne** instantanée de vos PDF et documents\n\nAstuce : cliquez sur « Insérer une image dans le texte » ou collez une capture (Ctrl+V) à l'endroit souhaité." rows="7"></textarea>
          </div>

          <div style="margin: 0.85rem 0; display:flex; flex-wrap:wrap; align-items:center; gap:0.75rem;">
            <input type="file" id="broadcast-image-input" accept="image/jpeg,image/png,image/webp,image/gif" style="display:none;">
            <button type="button" id="btn-pick-broadcast-image" class="admin-btn-action" style="padding:0.55rem 0.9rem; font-size:0.82rem;">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><polyline points="21 15 16 10 5 21"></polyline></svg>
              <span>${state.isUploadingBroadcastImage ? 'Envoi de l\'image...' : (state.broadcastImageUrl ? 'Changer l\'image jointe' : 'Joindre une image / capture (optionnel)')}</span>
            </button>
            ${state.broadcastImageUrl ? `
              <div style="display:inline-flex; align-items:center; gap:0.5rem; background:rgba(15,23,42,0.8); padding:4px 10px 4px 6px; border-radius:10px;">
                <img src="${escapeHtml(state.broadcastImageUrl)}" alt="Aperçu" style="width:42px; height:42px; object-fit:cover; border-radius:6px;">
                <span style="font-size:0.76rem; color:#34d399; font-weight:600;">Image prête</span>
                <button type="button" id="btn-remove-broadcast-image" style="background:none; border:none; color:#f87171; cursor:pointer; font-weight:700; padding:2px 4px;" title="Retirer l'image">✕</button>
              </div>
            ` : ''}
          </div>

          <div class="broadcast-actions">
            <button type="button" class="btn-send-broadcast" id="btn-submit-broadcast">
              ${icons.bell} <span>Diffuser l'annonce à tous</span>
            </button>
            <button type="button" class="btn-clear-broadcast" id="btn-clear-broadcast">
              ${icons.trash} <span>Désactiver l'annonce active</span>
            </button>
          </div>
        </div>
      `;

      const btnInsertInlineImg = document.getElementById('btn-insert-broadcast-inline-image');
      const inlineImgInput = document.getElementById('broadcast-inline-image-input');
      const broadcastTextarea = document.getElementById('broadcast-text');

      async function uploadAndInsertInlineBroadcastImage(file) {
        if (!file || !broadcastTextarea) return;
        const labelEl = document.getElementById('label-insert-broadcast-inline-image');
        if (btnInsertInlineImg) btnInsertInlineImg.disabled = true;
        if (labelEl) labelEl.textContent = 'Envoi de l\'image...';

        const startPos = typeof broadcastTextarea.selectionStart === 'number' ? broadcastTextarea.selectionStart : broadcastTextarea.value.length;
        const endPos = typeof broadcastTextarea.selectionEnd === 'number' ? broadcastTextarea.selectionEnd : startPos;

        try {
          const fd = new FormData();
          fd.append('file', file);
          const upRes = await adminFetch('/api/upload', { method: 'POST', body: fd });
          const upData = await upRes.json();
          if (upRes.ok && upData && upData.url) {
            const val = broadcastTextarea.value;
            const before = val.slice(0, startPos);
            const after = val.slice(endPos);
            const prefix = before && !before.endsWith('\n') ? '\n' : '';
            const suffix = after && !after.startsWith('\n') ? '\n' : '';
            const captionPlaceholder = 'Légende';
            const token = `${prefix}![${captionPlaceholder}](${upData.url})${suffix}`;
            broadcastTextarea.value = before + token + after;
            broadcastTextarea.focus();
            const selStart = (before + prefix).length + 2;
            broadcastTextarea.setSelectionRange(selStart, selStart + captionPlaceholder.length);
            if (window.showToast) window.showToast('Image insérée dans le texte de l\'annonce.', 'success');
          } else {
            if (window.showToast) window.showToast((upData && upData.error) || 'Échec de l\'envoi de l\'image', 'error');
          }
        } catch (err) {
          if (window.showToast) window.showToast('Erreur réseau lors de l\'envoi de l\'image', 'error');
        } finally {
          if (btnInsertInlineImg) btnInsertInlineImg.disabled = false;
          if (labelEl) labelEl.textContent = 'Insérer une image dans le texte';
        }
      }

      if (btnInsertInlineImg && inlineImgInput) {
        btnInsertInlineImg.addEventListener('click', () => {
          inlineImgInput.value = '';
          inlineImgInput.click();
        });
        inlineImgInput.addEventListener('change', async (e) => {
          const file = e.target.files && e.target.files[0];
          if (file) await uploadAndInsertInlineBroadcastImage(file);
        });
      }

      if (broadcastTextarea) {
        broadcastTextarea.addEventListener('paste', async (e) => {
          const files = e.clipboardData && e.clipboardData.files ? Array.from(e.clipboardData.files) : [];
          const imageFile = files.find(f => f && f.type && f.type.startsWith('image/'));
          if (imageFile) {
            e.preventDefault();
            await uploadAndInsertInlineBroadcastImage(imageFile);
          }
        });
      }

      const imgInput = document.getElementById('broadcast-image-input');
      const btnPickImg = document.getElementById('btn-pick-broadcast-image');
      if (btnPickImg && imgInput) {
        btnPickImg.addEventListener('click', () => {
          if (!state.isUploadingBroadcastImage) imgInput.click();
        });
        imgInput.addEventListener('change', async (e) => {
          const file = e.target.files && e.target.files[0];
          if (!file) return;
          const savedTitle = (document.getElementById('broadcast-title-input') || {}).value || '';
          const savedText = (document.getElementById('broadcast-text') || {}).value || '';
          state.isUploadingBroadcastImage = true;
          renderAdminContent();
          if (document.getElementById('broadcast-title-input')) document.getElementById('broadcast-title-input').value = savedTitle;
          if (document.getElementById('broadcast-text')) document.getElementById('broadcast-text').value = savedText;

          try {
            const fd = new FormData();
            fd.append('file', file);
            const upRes = await adminFetch('/api/upload', { method: 'POST', body: fd });
            const upData = await upRes.json();
            if (upRes.ok && upData && upData.url) {
              state.broadcastImageUrl = upData.url;
              if (window.showToast) window.showToast('Image jointe à l\'annonce avec succès.', 'success');
            } else {
              if (window.showToast) window.showToast((upData && upData.error) || 'Échec de l\'envoi de l\'image', 'error');
            }
          } catch (err) {
            if (window.showToast) window.showToast('Erreur réseau lors de l\'envoi de l\'image', 'error');
          } finally {
            state.isUploadingBroadcastImage = false;
            renderAdminContent();
            if (document.getElementById('broadcast-title-input')) document.getElementById('broadcast-title-input').value = savedTitle;
            if (document.getElementById('broadcast-text')) document.getElementById('broadcast-text').value = savedText;
          }
        });
      }

      const btnRemoveImg = document.getElementById('btn-remove-broadcast-image');
      if (btnRemoveImg) {
        btnRemoveImg.addEventListener('click', () => {
          const savedTitle = (document.getElementById('broadcast-title-input') || {}).value || '';
          const savedText = (document.getElementById('broadcast-text') || {}).value || '';
          state.broadcastImageUrl = '';
          renderAdminContent();
          if (document.getElementById('broadcast-title-input')) document.getElementById('broadcast-title-input').value = savedTitle;
          if (document.getElementById('broadcast-text')) document.getElementById('broadcast-text').value = savedText;
        });
      }

      const btn = document.getElementById('btn-submit-broadcast');
      if (btn) {
        btn.addEventListener('click', () => {
          const titleVal = (document.getElementById('broadcast-title-input') || {}).value || '';
          const text = (document.getElementById('broadcast-text') || {}).value || '';
          if (!text.trim()) {
            if (window.showToast) window.showToast('Veuillez saisir le texte de votre annonce.', 'error');
            return;
          }
          sendBroadcast({
            title: titleVal.trim(),
            message: text,
            imageUrl: state.broadcastImageUrl || null
          });
        });
      }

      const clearBtn = document.getElementById('btn-clear-broadcast');
      if (clearBtn) {
        clearBtn.addEventListener('click', () => {
          clearBroadcast();
        });
      }
    }
  }

  function openModal() {
    injectAdminStyles();

    let overlay = document.getElementById('admin-modal-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'admin-modal-overlay';
      overlay.className = 'admin-modal-overlay';
      overlay.innerHTML = `
        <div class="admin-modal-card" role="dialog" aria-modal="true" aria-label="Console SuperAdmin">
          <div class="admin-header">
            <div class="admin-title-box">
              ${icons.shield}
              <h2>Console SuperAdmin</h2>
              <span class="admin-badge-role">Admin</span>
            </div>
            <div class="admin-header-actions">
              <button type="button" id="btn-admin-refresh" class="admin-header-btn" title="Actualiser" aria-label="Actualiser">
                ${icons.refresh}
              </button>
              <button type="button" id="btn-admin-close" class="admin-header-btn admin-close-btn" title="Fermer la console" aria-label="Fermer">
                ${icons.close}
              </button>
            </div>
          </div>
          <div class="admin-nav-tabs">
            <button class="admin-tab-btn active" data-tab="metrics">
              ${icons.activity} Métriques & Serveur
            </button>
            <button class="admin-tab-btn" data-tab="users">
              ${icons.users} Utilisateurs & Modération
            </button>
            <button class="admin-tab-btn" data-tab="broadcast">
              ${icons.bell} Annonce Générale
            </button>
          </div>
          <div class="admin-content" id="admin-dashboard-body">
            <div style="text-align:center; padding: 3rem 1rem; color: #94a3b8;">
              Chargement des télémétries en temps réel...
            </div>
          </div>
        </div>
      `;
      document.body.appendChild(overlay);

      document.getElementById('btn-admin-close').addEventListener('click', closeModal);
      
      const refreshBtn = document.getElementById('btn-admin-refresh');
      if (refreshBtn) {
        refreshBtn.addEventListener('click', async () => {
          refreshBtn.classList.add('spinning');
          await Promise.all([fetchMetrics(), fetchUsers()]);
          renderAdminContent();
          setTimeout(() => refreshBtn.classList.remove('spinning'), 500);
        });
      }

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeModal();
      });

      overlay.querySelectorAll('.admin-tab-btn').forEach(tabBtn => {
        tabBtn.addEventListener('click', () => {
          overlay.querySelectorAll('.admin-tab-btn').forEach(b => b.classList.remove('active'));
          tabBtn.classList.add('active');
          state.activeTab = tabBtn.dataset.tab;
          renderAdminContent();
        });
      });

      // Escape key to close
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && overlay.style.display !== 'none') {
          closeModal();
        }
      });
    }

    document.body.style.overflow = 'hidden';
    overlay.style.display = 'flex';
    Promise.all([fetchMetrics(), fetchUsers(), fetchActiveAnnouncement()]).then(() => {
      renderAdminContent();
    });
  }

  function closeModal() {
    const overlay = document.getElementById('admin-modal-overlay');
    if (overlay) overlay.style.display = 'none';
    document.body.style.overflow = '';
  }

  window.AdminDashboard = {
    open: openModal,
    close: closeModal
  };
})();
