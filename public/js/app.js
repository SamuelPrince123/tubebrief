/**
 * TubeBrief frontend controller.
 * Plain ES modules, no build step. All untrusted text (titles, captions,
 * summaries) is escaped before it reaches innerHTML.
 */

import { extractLinks, formatTimestamp, watchUrlAt, thumbnailUrl, canonicalWatchUrl } from './links.js';
import { summarizeTranscript } from './summarizer.js';
import { fetchTranscript, fetchChannelVideos, saveApiBase, getSavedApiBase } from './api.js';
import { summarizeWithAI, GEMINI_DEFAULT_MODEL, OPENAI_DEFAULT_MODEL } from './ai.js';
import { icon } from './icons.js';
import {
  escapeHtml,
  groupTranscript,
  formatViews,
  formatNumber,
  languageLabel,
  slugify,
  transcriptPlainText,
  buildSummaryText,
  buildBriefMarkdown,
  buildBatchMarkdown,
  buildBatchJson,
  buildAllSummariesText,
} from './format.js';

const SETTINGS_KEY = 'tubebrief.v1.settings';
const DRAFT_KEY = 'tubebrief.v1.draft';
const CONCURRENCY = 2;
const SAMPLE_LINKS = [
  'https://www.youtube.com/watch?v=aircAruvnKk',
  'https://www.youtube.com/watch?v=8S0FDjFBj8o',
  'https://www.youtube.com/watch?v=jNQXAC9IVRw',
];

const DEFAULT_SETTINGS = {
  engine: 'local',
  provider: 'gemini',
  apiKey: '',
  geminiModel: '',
  openaiModel: '',
  openaiBaseUrl: '',
  length: 'balanced',
};

const state = {
  settings: { ...DEFAULT_SETTINGS },
  jobs: [],
  running: false,
  currentBatchId: 0,
  batchSeq: 0,
  jobSeq: 0,
  channel: {
    loading: false,
    data: null,
    videos: [],
    filter: '',
    error: '',
  },
};

const $ = (id) => document.getElementById(id);

const els = {
  openSettingsTop: $('openSettingsTop'),
  engineLabelTop: $('engineLabelTop'),
  tabLinks: $('tabLinks'),
  tabChannel: $('tabChannel'),
  linkPanel: $('linkForm'),
  channelPanel: $('channelPanel'),
  linkForm: $('linkForm'),
  linkInput: $('linkInput'),
  inputCount: $('inputCount'),
  inputFeedback: $('inputFeedback'),
  pasteBtn: $('pasteBtn'),
  clearInputBtn: $('clearInputBtn'),
  lengthControl: $('lengthControl'),
  engineChip: $('engineChip'),
  engineChipText: $('engineChipText'),
  sampleBtn: $('sampleBtn'),
  analyzeBtn: $('analyzeBtn'),
  analyzeBtnText: $('analyzeBtnText'),
  channelInput: $('channelInput'),
  clearChannelBtn: $('clearChannelBtn'),
  loadChannelBtn: $('loadChannelBtn'),
  loadChannelBtnText: $('loadChannelBtnText'),
  channelCount: $('channelCount'),
  channelFeedback: $('channelFeedback'),
  channelStatus: $('channelStatus'),
  channelResults: $('channelResults'),
  channelMeta: $('channelMeta'),
  channelFilter: $('channelFilter'),
  channelList: $('channelList'),
  channelListFoot: $('channelListFoot'),
  resultsSection: $('resultsSection'),
  resultsTitle: $('resultsTitle'),
  resultsSub: $('resultsSub'),
  copyAllBtn: $('copyAllBtn'),
  exportMdBtn: $('exportMdBtn'),
  exportJsonBtn: $('exportJsonBtn'),
  clearAllBtn: $('clearAllBtn'),
  batchBar: $('batchBar'),
  batchStatusText: $('batchStatusText'),
  batchCounts: $('batchCounts'),
  retryFailedBtn: $('retryFailedBtn'),
  progressBar: $('progressBar'),
  progressFill: $('progressFill'),
  resultsList: $('resultsList'),
  settingsDialog: $('settingsDialog'),
  settingsForm: $('settingsForm'),
  closeSettingsBtn: $('closeSettingsBtn'),
  cancelSettingsBtn: $('cancelSettingsBtn'),
  aiSettings: $('aiSettings'),
  aiProvider: $('aiProvider'),
  geminiModelField: $('geminiModelField'),
  openaiModelField: $('openaiModelField'),
  openaiBaseField: $('openaiBaseField'),
  geminiModel: $('geminiModel'),
  openaiModel: $('openaiModel'),
  openaiBaseUrl: $('openaiBaseUrl'),
  aiKey: $('aiKey'),
  toggleKeyBtn: $('toggleKeyBtn'),
  aiKeyHelpLink: $('aiKeyHelpLink'),
  settingsError: $('settingsError'),
  advancedDetails: $('advancedDetails'),
  apiBaseInput: $('apiBaseInput'),
  toastRegion: $('toastRegion'),
};

/* ------------------------------------------------------------------ */
/* Small helpers                                                       */
/* ------------------------------------------------------------------ */

function hydrateStaticIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.getAttribute('data-icon');
    el.innerHTML = icon(name);
    el.removeAttribute('data-icon');
  });
}

const reduceMotion = () =>
  typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function cleanErrorMessage(error) {
  const raw = error && typeof error.message === 'string' ? error.message : String(error ?? '');
  return raw.replace(/\s+/g, ' ').trim().slice(0, 420);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nextFrame() {
  return new Promise((resolve) => {
    requestAnimationFrame(() => setTimeout(resolve, 0));
  });
}

function findJob(id) {
  return state.jobs.find((job) => job.id === id) || null;
}

function cardEl(job) {
  return document.getElementById(job.id);
}

function toast(message, tone = 'success') {
  const el = document.createElement('div');
  el.className = `toast${tone === 'error' ? ' toast-error' : ''}`;
  el.setAttribute('role', tone === 'error' ? 'alert' : 'status');
  const iconName = tone === 'error' ? 'alertCircle' : tone === 'info' ? 'info' : 'check';
  el.innerHTML = `${icon(iconName)}<span>${escapeHtml(message)}</span>`;
  els.toastRegion.appendChild(el);
  while (els.toastRegion.children.length > 3) els.toastRegion.firstElementChild.remove();
  setTimeout(() => {
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 260);
  }, 3600);
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-2000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function fileStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function flashButton(button, iconName, duration = 1500) {
  if (!button.dataset.originalIcon) button.dataset.originalIcon = button.innerHTML;
  button.innerHTML = icon(iconName);
  button.classList.add('is-done');
  clearTimeout(button._flashTimer);
  button._flashTimer = setTimeout(() => {
    button.innerHTML = button.dataset.originalIcon;
    delete button.dataset.originalIcon;
    button.classList.remove('is-done');
  }, duration);
}

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

function loadSettings() {
  let saved = {};
  try {
    saved = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) || '{}') || {};
  } catch {
    saved = {};
  }
  const merged = { ...DEFAULT_SETTINGS, ...saved };
  merged.engine = merged.engine === 'ai' ? 'ai' : 'local';
  merged.provider = merged.provider === 'openai' ? 'openai' : 'gemini';
  merged.length = ['concise', 'balanced', 'detailed'].includes(merged.length) ? merged.length : 'balanced';
  for (const key of ['apiKey', 'geminiModel', 'openaiModel', 'openaiBaseUrl']) {
    merged[key] = typeof merged[key] === 'string' ? merged[key] : '';
  }
  // An AI engine without a key would only fail, so fall back to local silently.
  if (merged.engine === 'ai' && !merged.apiKey.trim()) merged.engine = 'local';
  state.settings = merged;
}

function persistSettings() {
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  } catch {
    /* private mode or storage disabled: settings simply won't persist */
  }
}

function engineDisplay() {
  const s = state.settings;
  const ai = s.engine === 'ai';
  if (!ai) return { chip: 'Local engine', pill: 'Local', ai: false };
  const model = s.provider === 'openai' ? s.openaiModel || OPENAI_DEFAULT_MODEL : s.geminiModel || GEMINI_DEFAULT_MODEL;
  return {
    chip: `AI · ${s.provider === 'openai' ? 'OpenAI-compatible' : 'Gemini'} · ${model}`,
    pill: 'AI',
    ai: true,
  };
}

function updateEngineUI() {
  const d = engineDisplay();
  els.engineChipText.textContent = d.chip;
  els.engineChip.classList.toggle('is-ai', d.ai);
  els.engineChip.title = d.ai
    ? `AI summaries: ${state.settings.provider === 'openai' ? 'OpenAI-compatible' : 'Gemini'}. Click to change.`
    : 'Local summaries need no API key. Click to change.';
  els.engineLabelTop.textContent = d.pill;
  els.engineLabelTop.classList.toggle('is-ai', d.ai);
}

function applyLengthUI() {
  const length = state.settings.length;
  els.lengthControl.querySelectorAll('[data-length]').forEach((btn) => {
    const active = btn.dataset.length === length;
    btn.classList.toggle('is-active', active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}

function setLength(length) {
  if (!['concise', 'balanced', 'detailed'].includes(length) || state.settings.length === length) return;
  state.settings.length = length;
  applyLengthUI();
  persistSettings();
}

function syncAiFields() {
  const form = els.settingsForm;
  const engine = form.querySelector('input[name="engine"]:checked')?.value || 'local';
  const provider = els.aiProvider.value === 'openai' ? 'openai' : 'gemini';
  els.aiSettings.hidden = engine !== 'ai';
  els.geminiModelField.hidden = provider !== 'gemini';
  els.openaiModelField.hidden = provider === 'gemini';
  els.openaiBaseField.hidden = provider === 'gemini';
  els.geminiModel.placeholder = GEMINI_DEFAULT_MODEL;
  els.openaiModel.placeholder = OPENAI_DEFAULT_MODEL;
  els.openaiBaseUrl.placeholder = 'https://api.openai.com/v1';
  els.aiKey.placeholder = provider === 'gemini' ? 'AIza…' : 'sk-…';
  const gemini = provider === 'gemini';
  els.aiKeyHelpLink.href = gemini
    ? 'https://aistudio.google.com/app/apikey'
    : 'https://platform.openai.com/api-keys';
  els.aiKeyHelpLink.innerHTML = gemini
    ? `Get a free Gemini key ${icon('externalLink')}`
    : `Get an API key ${icon('externalLink')}`;
}

function openSettings() {
  const s = state.settings;
  els.settingsForm.querySelectorAll('input[name="engine"]').forEach((radio) => {
    radio.checked = radio.value === s.engine;
  });
  els.aiProvider.value = s.provider;
  els.geminiModel.value = s.geminiModel;
  els.openaiModel.value = s.openaiModel;
  els.openaiBaseUrl.value = s.openaiBaseUrl;
  els.aiKey.value = s.apiKey;
  els.aiKey.type = 'password';
  els.toggleKeyBtn.setAttribute('aria-pressed', 'false');
  els.toggleKeyBtn.setAttribute('aria-label', 'Show API key');
  els.toggleKeyBtn.innerHTML = icon('eye');

  const savedApiBase = getSavedApiBase();
  els.apiBaseInput.value = savedApiBase;
  els.advancedDetails.open = Boolean(savedApiBase);
  els.settingsError.hidden = true;
  els.settingsError.textContent = '';
  syncAiFields();

  document.body.classList.add('modal-open');
  if (typeof els.settingsDialog.showModal === 'function') {
    els.settingsDialog.showModal();
  } else {
    els.settingsDialog.setAttribute('open', '');
  }
  els.closeSettingsBtn.focus();
}

function closeSettings() {
  if (typeof els.settingsDialog.close === 'function' && els.settingsDialog.open) {
    els.settingsDialog.close();
  } else {
    els.settingsDialog.removeAttribute('open');
    document.body.classList.remove('modal-open');
  }
}

function handleSaveSettings(event) {
  event.preventDefault();
  const showError = (message, focusEl) => {
    els.settingsError.textContent = message;
    els.settingsError.hidden = false;
    if (focusEl) focusEl.focus();
  };

  const engine = els.settingsForm.querySelector('input[name="engine"]:checked')?.value === 'ai' ? 'ai' : 'local';
  const provider = els.aiProvider.value === 'openai' ? 'openai' : 'gemini';
  const apiKey = els.aiKey.value.trim();
  const geminiModelValue = els.geminiModel.value.trim().slice(0, 80);
  const openaiModelValue = els.openaiModel.value.trim().slice(0, 120);
  const openaiBaseValue = els.openaiBaseUrl.value.trim().replace(/\/+$/, '').slice(0, 300);
  const apiBaseValue = els.apiBaseInput.value.trim().replace(/\/+$/, '').slice(0, 300);

  if (engine === 'ai' && !apiKey) {
    showError('Add an API key for your AI provider, or switch back to Local summaries (no key needed).', els.aiKey);
    return;
  }
  if (engine === 'ai' && provider === 'openai' && openaiBaseValue) {
    if (!/^https?:\/\//i.test(openaiBaseValue)) {
      showError('The AI base URL must start with http:// or https:// (or leave it empty for OpenAI).', els.openaiBaseUrl);
      return;
    }
    try {
      new URL(openaiBaseValue);
    } catch {
      showError('That AI base URL does not look valid. Check it and try again.', els.openaiBaseUrl);
      return;
    }
  }
  if (apiBaseValue) {
    if (!/^https?:\/\//i.test(apiBaseValue)) {
      showError('The API server URL must start with http:// or https:// — or leave it empty to use this site.', els.apiBaseInput);
      return;
    }
    try {
      const parsed = new URL(apiBaseValue);
      if (!/^https?:$/.test(parsed.protocol)) throw new Error('bad protocol');
    } catch {
      showError('That API server URL does not look valid. Example: https://my-tubebrief.onrender.com', els.apiBaseInput);
      return;
    }
  }

  state.settings = {
    ...state.settings,
    engine,
    provider,
    apiKey,
    geminiModel: geminiModelValue,
    openaiModel: openaiModelValue,
    openaiBaseUrl: openaiBaseValue,
  };
  persistSettings();
  saveApiBase(apiBaseValue);
  closeSettings();
  updateEngineUI();

  if (engine === 'ai') {
    const model = provider === 'openai' ? openaiModelValue || OPENAI_DEFAULT_MODEL : geminiModelValue || GEMINI_DEFAULT_MODEL;
    const hasBriefs = state.jobs.some((job) => job.status === 'done');
    toast(
      hasBriefs
        ? `AI summaries on (${model}) for your next links. Existing briefs keep their summary.`
        : `AI summaries enabled · ${model}`,
    );
  } else {
    toast('Local summaries enabled — no key needed.');
  }
}

/* ------------------------------------------------------------------ */
/* Composer input                                                      */
/* ------------------------------------------------------------------ */

let draftTimer = 0;

function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    try {
      const value = els.linkInput.value;
      if (value.trim()) window.localStorage.setItem(DRAFT_KEY, value);
      else window.localStorage.removeItem(DRAFT_KEY);
    } catch {
      /* storage unavailable */
    }
  }, 300);
}

function looksLikeChannelInput(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.includes('\n')) return '';
  if (/^@[A-Za-z0-9._-]{2,100}$/.test(raw)) return raw;
  let candidate = raw;
  if (!/^https?:\/\//i.test(candidate)) candidate = `https://${candidate}`;
  let url;
  try { url = new URL(candidate); } catch { return ''; }
  const host = url.hostname.replace(/^www\.|^m\./i, '').toLowerCase();
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return '';
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (/^\/(watch|shorts|embed|live|playlist)$/.test(path) || /^\/shorts\//.test(path) || /^\/embed\//.test(path) || /^\/live\//.test(path)) return '';
  if (/^\/@[A-Za-z0-9._-]{2,100}(?:\/.*)?$/.test(path)) return raw;
  if (/^\/channel\/UC[A-Za-z0-9_-]{22}(?:\/.*)?$/.test(path)) return raw;
  if (/^\/(user|c)\/[A-Za-z0-9._-]+(?:\/.*)?$/.test(path)) return raw;
  return '';
}

function updateInputState({ keepHint = false } = {}) {
  const raw = els.linkInput.value;
  const parsed = extractLinks(raw);
  const count = parsed.videos.length;

  els.inputCount.textContent = `${count} link${count === 1 ? '' : 's'}`;
  els.inputCount.classList.toggle('has-links', count > 0);
  els.clearInputBtn.hidden = raw.length === 0;

  const parts = [];
  const channelCandidate = count === 0 ? looksLikeChannelInput(raw) : '';
  if (raw.trim() === '') {
    if (!keepHint) {
      parts.push('<span>Works with youtube.com, youtu.be, Shorts, live and embed links — or just paste video IDs.</span>');
    }
  } else {
    if (count > 0) {
      parts.push(`<span class="fb-ok">${icon('check')} ${count} video${count === 1 ? '' : 's'} ready</span>`);
    } else if (channelCandidate) {
      parts.push(`<span class="fb-warn">${icon('info')} This looks like a channel link. Switch to <strong>Channel videos</strong> to load all its videos.</span>`);
      parts.push('<button type="button" class="btn btn-small btn-outline" data-action="switch-to-channel" style="margin-left:8px;vertical-align:middle;">Load channel videos</button>');
    } else {
      parts.push(`<span class="fb-error">${icon('alertCircle')} No valid YouTube links found yet</span>`);
    }
    if (parsed.duplicates > 0) {
      parts.push(`<span>${parsed.duplicates} duplicate${parsed.duplicates === 1 ? '' : 's'} skipped</span>`);
    }
    if (parsed.invalid.length > 0 && !channelCandidate) {
      const labels = parsed.invalid.slice(0, 3).map((item) => {
        const text = String(item.raw).replace(/\s+/g, ' ').trim();
        const short = text.length > 30 ? `${text.slice(0, 30)}…` : text;
        return `<span class="fb-chip" title="${escapeHtml(text)}">${escapeHtml(short)}</span>`;
      });
      if (parsed.invalid.length > 3) labels.push(`<span class="fb-chip">+${parsed.invalid.length - 3} more</span>`);
      parts.push(`<span class="fb-warn">${icon('alert')} ${parsed.invalid.length} line${parsed.invalid.length === 1 ? '' : 's'} ignored</span>`);
      parts.push(`<span class="fb-chips">${labels.join('')}</span>`);
    }
  }

  els.inputFeedback.innerHTML = parts.join('');
  els.linkInput.classList.toggle('is-invalid', raw.trim() !== '' && count === 0 && !channelCandidate);
  return parsed;
}

function restoreDraft() {
  try {
    const draft = window.localStorage.getItem(DRAFT_KEY);
    if (draft) els.linkInput.value = draft;
  } catch {
    /* ignore */
  }
  updateInputState();
}

function clearInput() {
  els.linkInput.value = '';
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
  updateInputState();
  els.linkInput.focus();
}

/* ------------------------------------------------------------------ */
/* Channel mode                                                        */
/* ------------------------------------------------------------------ */

function setMode(mode) {
  const isChannel = mode === 'channel';
  els.tabLinks.classList.toggle('is-active', !isChannel);
  els.tabChannel.classList.toggle('is-active', isChannel);
  els.tabLinks.setAttribute('aria-selected', String(!isChannel));
  els.tabChannel.setAttribute('aria-selected', String(isChannel));
  els.linkPanel.hidden = isChannel;
  els.channelPanel.hidden = !isChannel;
  if (isChannel) {
    els.channelInput?.focus({ preventScroll: true });
  } else {
    els.linkInput?.focus({ preventScroll: true });
  }
}

function setChannelLoading(loading) {
  state.channel.loading = loading;
  els.loadChannelBtn.disabled = loading;
  els.loadChannelBtn.classList.toggle('is-loading', loading);
  els.loadChannelBtn.setAttribute('aria-busy', loading ? 'true' : 'false');
  els.loadChannelBtnText.textContent = loading ? 'Loading…' : 'Load videos';
  els.channelInput.disabled = loading;
}

function showChannelStatus(message, tone = 'info') {
  els.channelStatus.hidden = false;
  els.channelStatus.className = `channel-status${tone === 'error' ? ' is-error' : tone === 'loading' ? ' is-loading' : ''}`;
  if (tone === 'loading') {
    els.channelStatus.innerHTML = `<span class="spin" aria-hidden="true"></span><span>${escapeHtml(message)}</span>`;
  } else {
    els.channelStatus.textContent = message;
  }
}

function hideChannelStatus() {
  els.channelStatus.hidden = true;
  els.channelStatus.className = 'channel-status';
  els.channelStatus.innerHTML = '';
}

function channelVideoIsAnalyzed(videoId) {
  return state.jobs.some((job) => job.videoId === videoId && (job.status === 'done' || job.status === 'fetching' || job.status === 'summarizing' || job.status === 'queued'));
}

function refreshChannelListIfNeeded() {
  if (state.channel.data && !els.channelPanel.hidden) {
    // Update action labels without full re-render jank by re-rendering; list is small enough.
    renderChannelList();
  } else if (state.channel.data) {
    // keep state in sync; cheap
    renderChannelList();
  }
}

function renderChannelList() {
  const { data, filter } = state.channel;
  const videos = Array.isArray(state.channel.videos) ? state.channel.videos : [];
  const q = String(filter || '').trim().toLowerCase();
  const filtered = q
    ? videos.filter((v) => (v.title || '').toLowerCase().includes(q) || (v.videoId || v.id || '').toLowerCase().includes(q))
    : videos;

  els.channelCount.textContent = `${videos.length} video${videos.length === 1 ? '' : 's'}`;
  els.channelCount.classList.toggle('has-links', videos.length > 0);

  if (!data) {
    els.channelResults.hidden = true;
    els.channelList.innerHTML = '';
    els.channelListFoot.textContent = '';
    return;
  }

  els.channelResults.hidden = false;

  const channel = data.channel || {};
  const name = escapeHtml(channel.name || 'YouTube channel');
  const pageUrl = escapeHtml(channel.url || channel.pageUrl || '#');
  const avatar = channel.avatar
    ? `<img class="channel-avatar" src="${escapeHtml(channel.avatar)}" alt="" loading="lazy" referrerpolicy="no-referrer" />`
    : `<span class="channel-avatar" aria-hidden="true"></span>`;
  const subParts = [];
  if (channel.handle) subParts.push(escapeHtml(channel.handle.startsWith('@') ? channel.handle : `@${channel.handle}`));
  subParts.push(`${videos.length} video${videos.length === 1 ? '' : 's'} loaded`);
  if (data.truncated) subParts.push('showing first results');

  els.channelMeta.innerHTML = `
    ${avatar}
    <div class="channel-meta-text">
      <a class="channel-name" href="${pageUrl}" target="_blank" rel="noopener noreferrer">${name}</a>
      <span class="channel-sub">${subParts.join(' · ')}</span>
    </div>`;

  if (!filtered.length) {
    els.channelList.innerHTML = `<div class="channel-empty">${q ? 'No videos match this filter.' : 'No videos found on this channel.'}</div>`;
    els.channelListFoot.textContent = q ? `0 of ${videos.length} videos shown.` : '';
    return;
  }

  const rows = filtered.map((video, i) => {
    const id = escapeHtml(video.id);
    const title = escapeHtml(video.title || 'Untitled video');
    const thumb = escapeHtml(video.thumbnail || thumbnailUrl(video.id));
    const dur = video.duration ? escapeHtml(video.duration) : '';
    const analyzed = channelVideoIsAnalyzed(video.id);
    const metaBits = [];
    if (video.published) metaBits.push(`<span>${escapeHtml(video.published)}</span>`);
    if (video.viewText) metaBits.push(`<span>${escapeHtml(video.viewText)}</span>`);
    else if (video.views) metaBits.push(`<span>${escapeHtml(formatViews(video.views))}</span>`);
    const meta = metaBits.length ? `<span class="cv-meta">${metaBits.join('')}</span>` : '';
    const actionLabel = analyzed ? 'Open brief' : 'Analyze';
    const actionIcon = analyzed ? 'check' : 'sparkles';
    const index = i + 1;
    return `
      <button type="button" class="channel-video${analyzed ? ' is-analyzed' : ''}" role="listitem" data-action="analyze-channel-video" data-video-id="${id}" data-title="${title}" aria-label="Analyze ${title}">
        <span class="cv-index" aria-hidden="true">${index}</span>
        <span class="cv-thumb">
          <img src="${thumb}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
          ${dur ? `<span class="cv-dur">${dur}</span>` : ''}
        </span>
        <span class="cv-body">
          <span class="cv-title">${title}</span>
          ${meta}
        </span>
        <span class="cv-action">${icon(actionIcon)} <span>${actionLabel}</span></span>
      </button>`;
  }).join('');

  els.channelList.innerHTML = rows;
  const shown = filtered.length;
  const total = videos.length;
  const note = data.truncated ? ' (channel has more videos; showing the first loaded batch)' : '';
  els.channelListFoot.textContent = q
    ? `Showing ${shown} of ${total} videos${note}. Click a video to generate its summary and script.`
    : `${total} videos${note}. Click a video to generate its summary and script.`;
}

async function loadChannel() {
  if (state.channel.loading) return;
  const raw = String(els.channelInput.value || '').trim();
  if (!raw) {
    showChannelStatus('Paste a YouTube channel link or @handle first.', 'error');
    els.channelInput.focus();
    return;
  }

  setChannelLoading(true);
  hideChannelStatus();
  els.channelResults.hidden = true;
  showChannelStatus('Loading channel videos… This can take a moment for large channels.', 'loading');

  try {
    const data = await fetchChannelVideos(raw, { limit: 500 });
    const videos = Array.isArray(data.videos) ? data.videos : [];
    // normalize id field
    state.channel.data = data;
    state.channel.videos = videos.map((v) => ({
      id: v.id,
      title: v.title || 'Untitled video',
      thumbnail: v.thumbnail || thumbnailUrl(v.id),
      duration: v.duration || '',
      lengthSeconds: v.lengthSeconds || 0,
      views: v.views || 0,
      viewText: v.viewText || '',
      published: v.published || '',
      url: v.url || canonicalWatchUrl(v.id),
    }));
    state.channel.filter = '';
    els.channelFilter.value = '';
    hideChannelStatus();
    renderChannelList();
    if (state.channel.videos.length) {
      toast(`Loaded ${state.channel.videos.length} videos from ${data.channel?.name || 'channel'}.`);
    }
  } catch (error) {
    state.channel.data = null;
    state.channel.videos = [];
    renderChannelList();
    const msg = cleanErrorMessage(error) || 'Could not load this channel.';
    showChannelStatus(msg, 'error');
  } finally {
    setChannelLoading(false);
  }
}

function handleAnalyzeChannelVideo(videoId) {
  const video = state.channel.videos.find((v) => v.id === videoId);
  if (!video) return;

  // If already analyzed or in progress, scroll to the existing card.
  const existing = state.jobs.find((job) => job.videoId === videoId);
  if (existing) {
    const card = cardEl(existing);
    if (card) {
      card.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
      card.classList.add('is-flash');
      setTimeout(() => card.classList.remove('is-flash'), 1200);
      if (existing.status === 'done') {
        toast('This video already has a brief below.', 'info');
      } else if (existing.status === 'error') {
        // retry
        if (!state.running) {
          const batchId = state.currentBatchId || existing.batchId || ++state.batchSeq;
          existing.batchId = batchId;
          existing.status = 'queued';
          existing.error = null;
          mountCard(existing, skeletonHtml(existing, 'Queued for retry…'));
          els.batchBar.hidden = false;
          updateResultsHeader();
          updateBatchUI(batchId);
          void runBatch(batchId);
        }
      } else {
        toast('This video is already being analyzed.', 'info');
      }
      return;
    }
  }

  // Create a single-job batch for this video.
  const batchId = state.currentBatchId && state.running ? state.currentBatchId : ++state.batchSeq;
  state.currentBatchId = batchId;
  const job = {
    id: `job-${++state.jobSeq}`,
    batchId,
    url: video.url || canonicalWatchUrl(video.id),
    videoId: video.id,
    startSeconds: 0,
    status: 'queued',
    result: null,
    summary: null,
    localSummary: null,
    warning: '',
    error: null,
    query: '',
    createdAt: Date.now(),
  };
  state.jobs.push(job);
  els.resultsSection.hidden = false;
  els.batchBar.hidden = false;
  mountCard(job, skeletonHtml(job, 'Queued…'));
  updateResultsHeader();
  updateBatchUI(batchId);

  // Update the channel list row state
  renderChannelList();

  // Scroll to the new card
  requestAnimationFrame(() => {
    const card = cardEl(job);
    if (card) card.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
  });

  // If a batch is already running, the worker will not pick this up automatically
  // because runBatch captured its queue. So we handle it: if not running, start; if running, run a single-job runner.
  if (!state.running) {
    void runBatch(batchId);
  } else {
    void runSingleJob(job);
  }
}

async function runSingleJob(job) {
  // Run one job without interfering with the main batch scheduler.
  // We mark running only if nothing else is; but main batch owns running flag.
  // Just process it directly; processJob updates UI/batch counts.
  updateBatchUI(job.batchId);
  await processJob(job);
  updateBatchUI(job.batchId, !state.running);
  updateResultsHeader();
  renderChannelList();
}

/* ------------------------------------------------------------------ */
/* Scheduler                                                           */
/* ------------------------------------------------------------------ */

function setComposerBusy(busy) {
  els.analyzeBtn.disabled = busy;
  els.analyzeBtn.classList.toggle('is-loading', busy);
  els.analyzeBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
  els.analyzeBtnText.textContent = busy ? 'Analyzing…' : 'Analyze links';
  els.sampleBtn.disabled = busy;
  els.lengthControl.querySelectorAll('button').forEach((btn) => {
    btn.disabled = busy;
  });
  els.engineChip.disabled = busy;
  els.clearAllBtn.disabled = busy || state.jobs.length === 0;
  if (busy) els.retryFailedBtn.hidden = true;
}

async function handleSubmit(event) {
  event.preventDefault();
  if (state.running) return;
  const parsed = updateInputState({ keepHint: true });
  if (!parsed.videos.length) {
    els.inputFeedback.innerHTML = `<span class="fb-error">${icon('alertCircle')} Add at least one valid YouTube link to analyze.</span>`;
    els.linkInput.classList.add('is-invalid');
    els.linkInput.focus();
    return;
  }
  startBatch(parsed.videos);
}

function startBatch(videos) {
  const batchId = ++state.batchSeq;
  state.currentBatchId = batchId;
  const newJobs = videos.map((video) => ({
    id: `job-${++state.jobSeq}`,
    batchId,
    url: video.url,
    videoId: video.id,
    startSeconds: video.startSeconds || 0,
    status: 'queued',
    result: null,
    summary: null,
    localSummary: null,
    warning: '',
    error: null,
    query: '',
    createdAt: Date.now(),
  }));
  state.jobs.push(...newJobs);

  // Consume the input: the links now live in the result cards.
  els.linkInput.value = '';
  try {
    window.localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
  updateInputState();
  els.linkInput.classList.remove('is-invalid');

  els.resultsSection.hidden = false;
  els.batchBar.hidden = false;

  for (const job of newJobs) {
    mountCard(job, skeletonHtml(job, 'Queued…'));
  }
  updateResultsHeader();
  updateBatchUI(batchId);

  requestAnimationFrame(() => {
    els.resultsSection.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'start' });
    setTimeout(() => els.resultsTitle.focus({ preventScroll: true }), reduceMotion() ? 0 : 350);
  });

  void runBatch(batchId);
}

async function runBatch(batchId) {
  const queue = state.jobs.filter((job) => job.batchId === batchId && job.status === 'queued');
  if (!queue.length) {
    updateBatchUI(batchId, true);
    return;
  }
  state.running = true;
  setComposerBusy(true);
  updateBatchUI(batchId);

  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const job = queue[cursor++];
      if (!state.jobs.includes(job) || job.status !== 'queued') continue;
      await processJob(job);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, () => worker()));

  state.running = false;
  setComposerBusy(false);
  updateBatchUI(batchId, true);
  updateResultsHeader();

  const done = queue.filter((job) => state.jobs.includes(job) && job.status === 'done').length;
  const failed = queue.filter((job) => state.jobs.includes(job) && job.status === 'error').length;
  if (done && !failed) {
    toast(done === 1 ? 'Your brief is ready.' : `All ${done} briefs are ready.`);
  } else if (done && failed) {
    toast(`${done} brief${done === 1 ? '' : 's'} ready · ${failed} link${failed === 1 ? '' : 's'} could not be analyzed.`, 'info');
  } else if (failed) {
    toast(`No briefs were created. See the messages under each link for details.`, 'error');
  }
}

async function processJob(job) {
  job.status = 'fetching';
  job.error = null;
  job.warning = '';
  renderLoading(job, 'Fetching the video’s captions…');
  updateBatchUI(job.batchId);

  try {
    const data = await fetchTranscript(job.url);
    if (!state.jobs.includes(job)) return;

    job.result = { video: data.video, transcript: data.transcript };
    job.status = 'summarizing';
    setLoadingStatus(job, 'Reading the transcript and building your brief…');
    updateBatchUI(job.batchId);
    await nextFrame();
    if (!state.jobs.includes(job)) return;

    const local = summarizeTranscript({
      segments: data.transcript.segments,
      text: data.transcript.text,
      title: data.video.title,
      duration: data.video.lengthSeconds,
      length: state.settings.length,
    });
    job.localSummary = local;

    let summary = local;
    let warning = '';
    if (state.settings.engine === 'ai' && state.settings.apiKey) {
      try {
        const aiSummary = await summarizeWithAI({
          video: data.video,
          transcript: data.transcript,
          length: state.settings.length,
          ai: {
            provider: state.settings.provider,
            apiKey: state.settings.apiKey,
            geminiModel: state.settings.geminiModel,
            openaiModel: state.settings.openaiModel,
            openaiBaseUrl: state.settings.openaiBaseUrl,
          },
          localFallback: local,
        });
        summary = {
          ...aiSummary,
          actionItems: Array.isArray(aiSummary.actionItems) ? aiSummary.actionItems : [],
          audience: typeof aiSummary.audience === 'string' ? aiSummary.audience : '',
          stats: local.stats,
        };
      } catch (error) {
        if (error?.name === 'AbortError') throw error;
        warning = `AI summary failed, so the local summary is shown instead. ${cleanErrorMessage(error)}`;
      }
    }
    if (!state.jobs.includes(job)) return;

    job.summary = summary;
    job.warning = warning;
    job.status = 'done';
    job.finishedAt = Date.now();
    renderDone(job);
    updateBatchUI(job.batchId);
    updateResultsHeader();
    refreshChannelListIfNeeded();
  } catch (error) {
    if (!state.jobs.includes(job)) return;
    if (error?.name === 'AbortError') return;
    job.status = 'error';
    job.error = {
      code: error?.code || 'UNKNOWN',
      message: cleanErrorMessage(error) || 'Something went wrong while analyzing this video. Please try again.',
    };
    renderError(job);
    updateBatchUI(job.batchId);
    updateResultsHeader();
    refreshChannelListIfNeeded();
  }
}

function retryFailed() {
  if (state.running) return;
  const failed = state.jobs.filter((job) => job.status === 'error');
  if (!failed.length) return;
  const batchId = ++state.batchSeq;
  state.currentBatchId = batchId;
  for (const job of failed) {
    job.batchId = batchId;
    job.status = 'queued';
    job.error = null;
    job.warning = '';
    job.result = null;
    job.summary = null;
    mountCard(job, skeletonHtml(job, 'Queued for retry…'));
  }
  els.batchBar.hidden = false;
  updateResultsHeader();
  updateBatchUI(batchId);
  void runBatch(batchId);
}

/* ------------------------------------------------------------------ */
/* Rendering: cards                                                    */
/* ------------------------------------------------------------------ */

function mountCard(job, html) {
  const existing = cardEl(job);
  if (existing) {
    existing.outerHTML = html;
  } else {
    els.resultsList.insertAdjacentHTML('beforeend', html);
  }
}

function skeletonHtml(job, message) {
  const id = escapeHtml(job.id);
  return `
    <article class="brief is-loading" id="${id}" data-job-id="${id}" aria-busy="true" aria-label="Analyzing ${escapeHtml(job.videoId)}">
      <div class="sk-status">
        <span class="sk-dot" aria-hidden="true"></span>
        <span class="sk-status-text">${escapeHtml(message)}</span>
        <span class="brief-title-mini">${escapeHtml(job.videoId)}</span>
      </div>
      <div class="brief-head">
        <div class="sk sk-thumb" aria-hidden="true"></div>
        <div class="sk-heading" aria-hidden="true">
          <div class="sk sk-line-lg"></div>
          <div class="sk sk-line-md"></div>
          <div class="sk sk-line-sm"></div>
        </div>
      </div>
      <div class="sk-body" aria-hidden="true">
        <div class="sk-panel">
          <div class="sk sk-block"></div>
          <div class="sk sk-p w-95"></div>
          <div class="sk sk-p w-80"></div>
          <div class="sk sk-p w-95"></div>
          <div class="sk sk-p w-60"></div>
        </div>
        <div class="sk-panel">
          <div class="sk sk-p w-60"></div>
          <div class="sk sk-p w-95"></div>
          <div class="sk sk-p w-95"></div>
          <div class="sk sk-p w-80"></div>
          <div class="sk sk-p w-95"></div>
          <div class="sk sk-p w-60"></div>
        </div>
      </div>
    </article>`;
}

function renderLoading(job, message) {
  mountCard(job, skeletonHtml(job, message));
}

function setLoadingStatus(job, message) {
  const card = cardEl(job);
  const target = card?.querySelector('.sk-status-text');
  if (target) target.textContent = message;
}

function renderDone(job) {
  mountCard(job, buildBriefHtml(job));
}

function renderError(job) {
  const error = job.error || { code: 'UNKNOWN', message: 'Something went wrong while analyzing this video.' };
  const titles = {
    NO_CAPTIONS: 'No captions available',
    PRIVATE_VIDEO: 'This video is private',
    AGE_RESTRICTED: 'Age-restricted video',
    LIVE_STREAM: 'Live stream not supported',
    LOGIN_REQUIRED: 'YouTube wants a sign-in',
    VIDEO_UNAVAILABLE: 'Video unavailable',
    INVALID_URL: 'That link did not work',
    UPSTREAM_BLOCKED: 'YouTube is blocking this server',
    TRANSCRIPT_UNAVAILABLE: 'Transcript not available',
    FETCH_TIMEOUT: 'YouTube took too long to respond',
    RATE_LIMITED: 'Too many requests',
    NETWORK_ERROR: 'Could not reach the server',
    NO_BACKEND: 'Analysis server not connected',
    MIRRORS_UNAVAILABLE: 'Transcript mirrors are not responding',
    BAD_RESPONSE: 'Unexpected server response',
  };
  const title = titles[error.code] || 'Could not analyze this video';
  const id = escapeHtml(job.id);
  const html = `
    <article class="brief is-error" id="${id}" data-job-id="${id}">
      <div class="error-wrap">
        <span class="error-icon" aria-hidden="true">${icon('alert')}</span>
        <div class="error-content">
          <p class="error-kicker">${escapeHtml(job.videoId)}</p>
          <h3 class="error-title">${escapeHtml(title)}</h3>
          <p class="error-msg">${escapeHtml(error.message)}</p>
          <p class="error-url">${escapeHtml(job.url)}</p>
          <div class="error-actions">
            <button type="button" class="btn btn-outline btn-small" data-action="retry-job" data-job="${id}">${icon('refresh')} Retry</button>
            <a class="btn btn-quiet btn-small" href="${escapeHtml(canonicalWatchUrl(job.videoId))}" target="_blank" rel="noopener noreferrer">${icon('external')} Open on YouTube</a>
            <button type="button" class="btn btn-danger-ghost btn-small" data-action="remove-job" data-job="${id}">${icon('trash')} Remove</button>
          </div>
        </div>
      </div>
    </article>`;
  mountCard(job, html);
}

/* -------------------------- Done card ----------------------------- */

function highlightText(text, query) {
  if (!query) return escapeHtml(text);
  let result = '';
  let last = 0;
  let match;
  const re = new RegExp(escapeRegExp(query), 'gi');
  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    result += escapeHtml(text.slice(last, match.index));
    result += `<mark>${escapeHtml(match[0])}</mark>`;
    last = match.index + match[0].length;
  }
  return result + escapeHtml(text.slice(last));
}

function buildTranscriptView(job) {
  const { video, transcript } = job.result;
  const paragraphs = groupTranscript(transcript.segments);
  const query = String(job.query || '').trim().slice(0, 80);
  if (!paragraphs.length) {
    return {
      html: '<p class="transcript-empty">No transcript text was returned for this video.</p>',
      matches: 0,
      query,
    };
  }
  let matches = 0;
  let html = '';
  for (const paragraph of paragraphs) {
    let count = 0;
    if (query) {
      try {
        const found = paragraph.text.match(new RegExp(escapeRegExp(query), 'gi'));
        count = found ? found.length : 0;
      } catch {
        count = 0;
      }
    }
    matches += count;
    const url = watchUrlAt(video.id, paragraph.start);
    html += `<p class="t-para" data-start="${paragraph.start}"><a class="t-time" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="Open ${escapeHtml(formatTimestamp(paragraph.start))} on YouTube">${escapeHtml(formatTimestamp(paragraph.start))}</a><span class="t-text">${highlightText(paragraph.text, query)}</span></p>`;
  }
  return { html, matches, query };
}

function searchCountLabel(view) {
  if (!view.query) return '';
  return view.matches ? `${view.matches} match${view.matches === 1 ? '' : 'es'}` : 'No matches';
}

function buildBriefHtml(job) {
  const { video, transcript } = job.result;
  const summary = job.summary;
  const id = escapeHtml(job.id);
  const title = escapeHtml(video.title || 'Untitled video');
  const watch = canonicalWatchUrl(video.id);
  const isAi = summary.engine === 'ai';

  const metaItems = [];
  if (video.viewCount) metaItems.push(escapeHtml(formatViews(video.viewCount)));
  if (video.lengthSeconds) metaItems.push(`${icon('clock')} ${escapeHtml(formatTimestamp(video.lengthSeconds))}`);
  const lang = languageLabel(transcript.language);
  if (lang) metaItems.push(escapeHtml(lang));
  if (transcript.kind === 'auto-generated') metaItems.push('Auto-generated captions');
  const metaHtml = metaItems
    .map((item, index) => `${index ? '<span class="meta-dot" aria-hidden="true"></span>' : ''}<span class="meta-item">${item}</span>`)
    .join('');

  const keyPoints = Array.isArray(summary.keyPoints) ? summary.keyPoints : [];
  const actionItems = Array.isArray(summary.actionItems) ? summary.actionItems : [];
  const chapters = Array.isArray(summary.chapters) ? summary.chapters : [];
  const keywords = Array.isArray(summary.keywords) ? summary.keywords : [];

  const keyPointsHtml = keyPoints.length
    ? `<div class="sum-block">
        <h4 class="sum-heading">${icon('list')} Key points</h4>
        <ol class="key-points">${keyPoints
          .map((point, index) => `<li><span class="kp-num" aria-hidden="true">${index + 1}</span><span>${escapeHtml(point)}</span></li>`)
          .join('')}</ol>
      </div>`
    : '';

  const actionsHtml = actionItems.length
    ? `<div class="sum-block">
        <h4 class="sum-heading">${icon('check')} Action items</h4>
        <ul class="action-list">${actionItems
          .map((item) => `<li>${icon('arrowRight')}<span>${escapeHtml(item)}</span></li>`)
          .join('')}</ul>
      </div>`
    : '';

  const audienceHtml =
    isAi && summary.audience
      ? `<p class="audience-line">${icon('users')}<span><strong>Who it’s for:</strong> ${escapeHtml(summary.audience)}</span></p>`
      : '';

  const outlineHtml = chapters.length
    ? `<div class="sum-block">
        <h4 class="sum-heading">${icon('clock')} Outline</h4>
        <ol class="outline-list">${chapters
          .map((chapter) => {
            const start = Math.max(0, Math.floor(Number(chapter.start) || 0));
            return `<li class="outline-item"><button type="button" class="outline-time" data-action="jump" data-job="${id}" data-start="${start}" title="Jump to ${escapeHtml(formatTimestamp(start))} in the script">${escapeHtml(formatTimestamp(start))}</button><span><span class="outline-title">${escapeHtml(chapter.title || 'Section')}</span>${
              chapter.summary ? `<span class="outline-sum">${escapeHtml(chapter.summary)}</span>` : ''
            }</span></li>`;
          })
          .join('')}</ol>
      </div>`
    : '';

  const keywordsHtml = keywords.length
    ? `<div class="sum-block">
        <h4 class="sum-heading">${icon('quote')} Keywords</h4>
        <div class="keywords">${keywords.map((word) => `<span class="kw">${escapeHtml(word)}</span>`).join('')}</div>
      </div>`
    : '';

  const warningHtml = job.warning
    ? `<p class="warning-note">${icon('alert')}<span>${escapeHtml(job.warning)}</span></p>`
    : '';

  const view = buildTranscriptView(job);
  const countText = searchCountLabel(view);

  return `
    <article class="brief" id="${id}" data-job-id="${id}">
      <header class="brief-head">
        <a class="brief-thumb" href="${escapeHtml(watch)}" target="_blank" rel="noopener noreferrer" aria-label="Watch ${title} on YouTube" tabindex="-1">
          <span class="brief-thumb-fallback" aria-hidden="true">${icon('play')}</span>
          <img src="${escapeHtml(thumbnailUrl(video.id))}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" />
          <span class="brief-play" aria-hidden="true">${icon('play')}</span>
          ${video.lengthSeconds ? `<span class="brief-dur">${escapeHtml(formatTimestamp(video.lengthSeconds))}</span>` : ''}
        </a>
        <div class="brief-heading">
          <h3 class="brief-title"><a href="${escapeHtml(watch)}" target="_blank" rel="noopener noreferrer">${title}</a></h3>
          <p class="brief-channel">${escapeHtml(video.author || 'Unknown channel')}</p>
          <div class="brief-meta">${metaHtml}</div>
        </div>
        <div class="brief-actions" role="group" aria-label="Actions for ${title}">
          <button type="button" class="icon-btn" data-action="copy-summary" data-job="${id}" title="Copy summary" aria-label="Copy summary">${icon('copy')}</button>
          <button type="button" class="icon-btn" data-action="copy-script" data-job="${id}" title="Copy full script" aria-label="Copy full script">${icon('fileText')}</button>
          <button type="button" class="icon-btn" data-action="export-md" data-job="${id}" title="Download brief as Markdown" aria-label="Download brief as Markdown">${icon('download')}</button>
          <a class="icon-btn" href="${escapeHtml(watch)}" target="_blank" rel="noopener noreferrer" title="Open on YouTube" aria-label="Open on YouTube">${icon('external')}</a>
          <button type="button" class="icon-btn" data-action="remove-job" data-job="${id}" title="Remove from results" aria-label="Remove from results">${icon('x')}</button>
        </div>
      </header>
      <div class="brief-body">
        <section class="summary-panel" aria-label="Summary of ${title}">
          <div class="panel-head">
            <span class="panel-label">${icon('sparkles')} Summary</span>
            <span class="badge ${isAi ? 'badge-ai' : 'badge-local'}">${isAi ? escapeHtml(summary.model || 'AI summary') : 'Local summary'}</span>
          </div>
          ${warningHtml}
          <div class="tldr-card">
            <span class="tldr-label">TL;DR</span>
            <p class="tldr-text">${escapeHtml(summary.tldr || '')}</p>
          </div>
          ${keyPointsHtml}
          ${actionsHtml}
          ${audienceHtml}
          ${outlineHtml}
          ${keywordsHtml}
        </section>
        <section class="transcript-panel" aria-label="Full script of ${title}">
          <div class="transcript-head">
            <span class="panel-label"><i aria-hidden="true"></i> Full script</span>
            <span class="search-count" data-role="search-count" aria-live="polite">${escapeHtml(countText)}</span>
            <label class="script-search">
              ${icon('search')}
              <input type="text" placeholder="Find in script" aria-label="Find in script" data-role="script-search" data-job="${id}" value="${escapeHtml(job.query || '')}" maxlength="80" autocomplete="off" spellcheck="false" />
              <button type="button" class="script-search-clear" data-action="clear-search" data-job="${id}" aria-label="Clear search" ${job.query ? '' : 'hidden'}>${icon('x')}</button>
            </label>
          </div>
          <div class="transcript-scroll" data-role="transcript-scroll" tabindex="0" role="region" aria-label="Transcript text, scrollable">${view.html}</div>
          <div class="transcript-foot">
            <span>${escapeHtml(formatNumber(transcript.wordCount))} words · ${transcript.kind === 'auto-generated' ? 'auto-generated captions' : 'manual captions'}</span>
            <a href="${escapeHtml(watch)}" target="_blank" rel="noopener noreferrer">Watch on YouTube ${icon('externalLink')}</a>
          </div>
        </section>
      </div>
    </article>`;
}

/* ------------------------------------------------------------------ */
/* Results header, batch bar, toolbar                                  */
/* ------------------------------------------------------------------ */

function updateResultsHeader() {
  const jobs = state.jobs;
  const total = jobs.length;
  els.resultsSection.hidden = total === 0;

  const done = jobs.filter((job) => job.status === 'done').length;
  const failed = jobs.filter((job) => job.status === 'error').length;
  const working = jobs.filter((job) => job.status === 'queued' || job.status === 'fetching' || job.status === 'summarizing').length;

  const parts = [`${total} link${total === 1 ? '' : 's'}`];
  if (done) parts.push(`${done} brief${done === 1 ? '' : 's'} ready`);
  if (failed) parts.push(`${failed} failed`);
  if (working) parts.push(`${working} working`);
  els.resultsSub.textContent = total
    ? `${parts.join(' · ')}. Every link keeps its own script and summary.`
    : 'Each link gets its own script and summary.';

  els.copyAllBtn.disabled = done === 0;
  els.exportMdBtn.disabled = done === 0;
  els.exportJsonBtn.disabled = total === 0;
  els.clearAllBtn.disabled = state.running || total === 0;
  els.retryFailedBtn.hidden = !(failed > 0 && !state.running);
}

function updateBatchUI(batchId, final = false) {
  const jobs = state.jobs.filter((job) => job.batchId === batchId);
  if (!jobs.length) {
    els.batchBar.hidden = true;
    els.batchCounts.innerHTML = '';
    els.progressFill.style.width = '0%';
    els.progressBar.setAttribute('aria-valuenow', '0');
    return;
  }
  els.batchBar.hidden = false;

  const n = jobs.length;
  const done = jobs.filter((job) => job.status === 'done').length;
  const failed = jobs.filter((job) => job.status === 'error').length;
  const active = jobs.filter((job) => job.status === 'fetching' || job.status === 'summarizing').length;
  const queued = jobs.filter((job) => job.status === 'queued').length;
  const busy = active + queued;
  const completed = done + failed;
  const settled = completed === n;

  const weights = { queued: 0, fetching: 0.18, summarizing: 0.7, done: 1, error: 1 };
  const progress = n ? jobs.reduce((sum, job) => sum + (weights[job.status] ?? 0), 0) / n : 0;
  const percent = Math.round(progress * 100);
  els.progressFill.style.width = `${percent}%`;
  els.progressBar.setAttribute('aria-valuenow', String(percent));

  let statusHtml;
  let iconName = 'sparkles';
  if (!settled && !final) {
    const current = Math.min(n, completed + 1);
    statusHtml = `Analyzing ${current} of ${n} link${n === 1 ? '' : 's'}…`;
  } else if (failed && done) {
    statusHtml = `${done} of ${n} brief${n === 1 ? '' : 's'} ready · ${failed} failed`;
    iconName = 'alert';
  } else if (failed) {
    statusHtml = n === 1 ? 'This link could not be analyzed.' : `None of the ${n} links could be analyzed.`;
    iconName = 'alert';
  } else {
    statusHtml = n === 1 ? 'Your brief is ready.' : `All ${n} briefs are ready.`;
    iconName = 'check';
  }
  els.batchStatusText.innerHTML = `${icon(iconName)} <span>${escapeHtml(statusHtml)}</span>`;

  const counts = [];
  if (done) counts.push(`<span class="bcount bcount-done">${done} ready</span>`);
  if (busy) counts.push(`<span class="bcount bcount-busy">${busy} working</span>`);
  if (failed) counts.push(`<span class="bcount bcount-err">${failed} failed</span>`);
  els.batchCounts.innerHTML = counts.join('');

  const anyFailed = state.jobs.some((job) => job.status === 'error');
  els.retryFailedBtn.hidden = !(anyFailed && !state.running);
}

function removeJob(jobId) {
  const job = findJob(jobId);
  if (!job) return;
  if (job.status === 'fetching' || job.status === 'summarizing') return;
  state.jobs = state.jobs.filter((item) => item.id !== jobId);
  cardEl(job)?.remove();
  updateResultsHeader();
  updateBatchUI(state.currentBatchId, !state.running);
  if (!state.jobs.length) {
    els.batchBar.hidden = true;
    els.linkInput.focus();
  }
}

function clearAll() {
  if (state.running) {
    toast('A batch is still running — clear the results once it finishes.', 'info');
    return;
  }
  const count = state.jobs.length;
  state.jobs = [];
  els.resultsList.innerHTML = '';
  els.batchCounts.innerHTML = '';
  els.batchBar.hidden = true;
  els.resultsSection.hidden = true;
  updateResultsHeader();
  if (count) toast('Results cleared.');
  els.linkInput.focus();
}

async function copyAllSummaries() {
  const done = state.jobs.filter((job) => job.status === 'done');
  if (!done.length) {
    toast('No finished briefs to copy yet.', 'info');
    return;
  }
  const ok = await copyText(buildAllSummariesText(state.jobs));
  if (ok) toast(`Copied ${done.length} summar${done.length === 1 ? 'y' : 'ies'}.`);
  else toast('Your browser blocked copying. Open a brief and select the text instead.', 'error');
}

function exportAllMarkdown() {
  const done = state.jobs.filter((job) => job.status === 'done');
  if (!done.length) {
    toast('No finished briefs to export yet.', 'info');
    return;
  }
  downloadFile(`tubebrief-${fileStamp()}.md`, buildBatchMarkdown(state.jobs), 'text/markdown');
  toast(`Exported ${done.length} brief${done.length === 1 ? '' : 's'} as Markdown.`);
}

function exportAllJson() {
  if (!state.jobs.length) {
    toast('Nothing to export yet.', 'info');
    return;
  }
  downloadFile(`tubebrief-${fileStamp()}.json`, buildBatchJson(state.jobs), 'application/json');
  toast('Exported results as JSON.');
}

/* ------------------------------------------------------------------ */
/* Transcript search + jumps                                           */
/* ------------------------------------------------------------------ */

function applySearch(job, card, { scrollToMatch = false } = {}) {
  if (!job || !card) return;
  const scroll = card.querySelector('[data-role="transcript-scroll"]');
  const countEl = card.querySelector('[data-role="search-count"]');
  const clearBtn = card.querySelector('[data-action="clear-search"]');
  const view = buildTranscriptView(job);
  if (scroll) {
    scroll.innerHTML = view.html;
    if (view.query) {
      const first = scroll.querySelector('mark');
      const paragraph = first?.closest('.t-para');
      if (paragraph) scroll.scrollTop = Math.max(0, paragraph.offsetTop - 12);
      else scroll.scrollTop = 0;
    } else {
      scroll.scrollTop = 0;
    }
  }
  if (countEl) countEl.textContent = searchCountLabel(view);
  if (clearBtn) clearBtn.hidden = !view.query;
  if (scrollToMatch && view.query) {
    const firstPara = scroll?.querySelector('mark')?.closest('.t-para');
    if (firstPara) flashParagraph(firstPara);
  }
}

function flashParagraph(paragraph) {
  if (!paragraph) return;
  paragraph.classList.add('is-flash');
  clearTimeout(paragraph._flashTimer);
  paragraph._flashTimer = setTimeout(() => paragraph.classList.remove('is-flash'), 1500);
}

function jumpToTime(job, start) {
  const card = cardEl(job);
  if (!card) return;
  const scroll = card.querySelector('[data-role="transcript-scroll"]');
  if (!scroll) return;
  const paragraphs = Array.from(scroll.querySelectorAll('.t-para'));
  if (!paragraphs.length) return;
  let target = paragraphs[0];
  for (const paragraph of paragraphs) {
    const value = Number(paragraph.dataset.start);
    if (value <= start + 0.5) target = paragraph;
    else break;
  }
  scroll.scrollTo({ top: Math.max(0, target.offsetTop - 12), behavior: reduceMotion() ? 'auto' : 'smooth' });
  flashParagraph(target);
  const time = card.querySelector(`.outline-time[data-start="${Math.floor(start)}"]`);
  if (time) time.blur();
}

/* ------------------------------------------------------------------ */
/* Event wiring                                                        */
/* ------------------------------------------------------------------ */

function bindEvents() {
  // Mode tabs
  els.tabLinks.addEventListener('click', () => setMode('links'));
  els.tabChannel.addEventListener('click', () => setMode('channel'));

  // Channel
  els.loadChannelBtn.addEventListener('click', loadChannel);
  els.channelInput.addEventListener('input', () => {
    els.clearChannelBtn.hidden = !els.channelInput.value;
  });
  els.channelInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      loadChannel();
    }
  });
  els.clearChannelBtn.addEventListener('click', () => {
    els.channelInput.value = '';
    els.clearChannelBtn.hidden = true;
    els.channelInput.focus();
  });
  els.channelFilter.addEventListener('input', () => {
    state.channel.filter = els.channelFilter.value || '';
    renderChannelList();
  });
  els.channelList.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action="analyze-channel-video"]');
    if (!btn) return;
    const videoId = btn.getAttribute('data-video-id');
    if (videoId) handleAnalyzeChannelVideo(videoId);
  });

  // Input box
  els.inputFeedback.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-action="switch-to-channel"]');
    if (!btn) return;
    const raw = els.linkInput.value.trim();
    setMode('channel');
    if (raw) {
      els.channelInput.value = raw;
      els.clearChannelBtn.hidden = false;
      loadChannel();
    }
  });
  els.linkInput.addEventListener('input', () => {
    updateInputState();
    saveDraftSoon();
  });
  els.linkInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!state.running) els.linkForm.requestSubmit();
    }
  });
  els.linkForm.addEventListener('submit', handleSubmit);
  els.clearInputBtn.addEventListener('click', clearInput);
  els.pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (!text || !text.trim()) {
        toast('Your clipboard is empty.', 'info');
        return;
      }
      const current = els.linkInput.value.trim();
      els.linkInput.value = current ? `${current}\n${text.trim()}` : text.trim();
      updateInputState();
      saveDraftSoon();
      els.linkInput.focus();
    } catch {
      toast('Clipboard access was blocked — click the box and press Ctrl+V instead.', 'error');
      els.linkInput.focus();
    }
  });
  els.sampleBtn.addEventListener('click', () => {
    if (state.running) return;
    els.linkInput.value = SAMPLE_LINKS.join('\n');
    updateInputState();
    els.linkForm.requestSubmit();
  });

  // Summary length
  els.lengthControl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-length]');
    if (btn && !btn.disabled) setLength(btn.dataset.length);
  });

  // Settings
  els.openSettingsTop.addEventListener('click', openSettings);
  els.engineChip.addEventListener('click', openSettings);
  els.closeSettingsBtn.addEventListener('click', closeSettings);
  els.cancelSettingsBtn.addEventListener('click', closeSettings);
  els.settingsDialog.addEventListener('close', () => {
    document.body.classList.remove('modal-open');
    els.settingsError.hidden = true;
  });
  els.settingsDialog.addEventListener('click', (event) => {
    if (event.target === els.settingsDialog) closeSettings();
  });
  els.settingsForm.addEventListener('submit', handleSaveSettings);
  els.settingsForm.querySelectorAll('input[name="engine"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      els.settingsError.hidden = true;
      syncAiFields();
    });
  });
  els.aiProvider.addEventListener('change', () => {
    els.settingsError.hidden = true;
    syncAiFields();
  });
  els.toggleKeyBtn.addEventListener('click', () => {
    const showing = els.aiKey.type === 'text';
    els.aiKey.type = showing ? 'password' : 'text';
    els.toggleKeyBtn.setAttribute('aria-pressed', showing ? 'false' : 'true');
    els.toggleKeyBtn.setAttribute('aria-label', showing ? 'Show API key' : 'Hide API key');
    els.toggleKeyBtn.innerHTML = icon(showing ? 'eye' : 'eyeOff');
    els.aiKey.focus();
  });

  // Toolbar
  els.copyAllBtn.addEventListener('click', copyAllSummaries);
  els.exportMdBtn.addEventListener('click', exportAllMarkdown);
  els.exportJsonBtn.addEventListener('click', exportAllJson);
  els.clearAllBtn.addEventListener('click', clearAll);
  els.retryFailedBtn.addEventListener('click', retryFailed);

  // Delegated actions inside the results list
  els.resultsList.addEventListener('click', async (event) => {
    const actionEl = event.target.closest('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    const job = findJob(actionEl.dataset.job);
    if (!job) return;

    if (action === 'copy-summary') {
      const ok = await copyText(buildSummaryText(job));
      if (ok) {
        flashButton(actionEl, 'check');
        toast('Summary copied.');
      } else {
        toast('Your browser blocked copying. Select the summary text and copy it manually.', 'error');
      }
    } else if (action === 'copy-script') {
      const { video } = job.result;
      const script = `${video.title}\n${canonicalWatchUrl(video.id)}\n\n${transcriptPlainText(job)}`;
      const ok = await copyText(script);
      if (ok) {
        flashButton(actionEl, 'check');
        toast('Full script copied.');
      } else {
        toast('Your browser blocked copying. Open the script and copy it manually.', 'error');
      }
    } else if (action === 'export-md') {
      downloadFile(`${slugify(job.result.video.title)}-brief.md`, buildBriefMarkdown(job), 'text/markdown');
      toast('Brief downloaded as Markdown.');
    } else if (action === 'remove-job') {
      removeJob(job.id);
      toast('Removed from results.', 'info');
    } else if (action === 'retry-job') {
      if (state.running) {
        toast('Hold on — the current batch is still running.', 'info');
        return;
      }
      const batchId = state.currentBatchId || job.batchId;
      job.batchId = batchId;
      job.status = 'queued';
      job.error = null;
      mountCard(job, skeletonHtml(job, 'Queued for retry…'));
      els.batchBar.hidden = false;
      updateResultsHeader();
      updateBatchUI(batchId);
      void runBatch(batchId);
    } else if (action === 'clear-search') {
      const card = cardEl(job);
      const input = card?.querySelector('[data-role="script-search"]');
      job.query = '';
      if (input) {
        input.value = '';
        input.focus();
      }
      applySearch(job, card);
    } else if (action === 'jump') {
      jumpToTime(job, Number(actionEl.dataset.start) || 0);
    }
  });

  els.resultsList.addEventListener('input', (event) => {
    const input = event.target.closest?.('[data-role="script-search"]');
    if (!input) return;
    const job = findJob(input.dataset.job);
    if (!job) return;
    job.query = input.value.slice(0, 80);
    applySearch(job, cardEl(job));
  });

  els.resultsList.addEventListener('keydown', (event) => {
    const input = event.target.closest?.('[data-role="script-search"]');
    if (!input) return;
    const job = findJob(input.dataset.job);
    if (!job) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      applySearch(job, cardEl(job), { scrollToMatch: true });
    } else if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      job.query = '';
      input.value = '';
      applySearch(job, cardEl(job));
    }
  });

  // Warn before accidentally closing the tab while a batch is running.
  window.addEventListener('beforeunload', (event) => {
    if (!state.running) return;
    event.preventDefault();
    event.returnValue = '';
  });

  // Hide broken thumbnails so the fallback tile shows cleanly.
  document.addEventListener(
    'error',
    (event) => {
      const target = event.target;
      if (target instanceof HTMLImageElement && target.closest('.brief-thumb')) {
        target.remove();
      }
    },
    true,
  );
}

/* ------------------------------------------------------------------ */
/* Init                                                                */
/* ------------------------------------------------------------------ */

function init() {
  hydrateStaticIcons();
  loadSettings();
  applyLengthUI();
  updateEngineUI();
  bindEvents();
  restoreDraft();
  updateResultsHeader();
  els.batchBar.hidden = true;
}

init();
