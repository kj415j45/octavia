// Common utilities for Octavia

const baseUrl = "";
const TURNSTILE_SITE_KEY = '0x4AAAAAAGZeP9FYEgHiwE_F';
const AUTO_DETECT_REGION = 'auto';
let regionMap = {};
let $Stages = [];
let activities = [];

// Storage utilities
function createMemoryStorage() {
    const map = new Map();
    return {
        get length() {
            return map.size;
        },
        key(index) {
            return Array.from(map.keys())[index] ?? null;
        },
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(String(key), String(value));
        },
        removeItem(key) {
            map.delete(String(key));
        },
        clear() {
            map.clear();
        },
    };
}

function isStorageAvailable(storage) {
    if (!storage) {
        return false;
    }
    try {
        const probeKey = '__octavia_storage_probe__';
        storage.setItem(probeKey, '1');
        storage.removeItem(probeKey);
        return true;
    } catch {
        return false;
    }
}

function createScopedStorage(namespace = 'octavia') {
    const local = typeof window !== 'undefined' ? window.localStorage : null;
    const backend = isStorageAvailable(local) ? local : createMemoryStorage();
    const prefix = `${namespace}:`;

    function scopedKey(key) {
        return `${prefix}${key}`;
    }

    function has(key) {
        return backend.getItem(scopedKey(key)) !== null;
    }

    function getRaw(key, fallback = null) {
        const value = backend.getItem(scopedKey(key));
        return value === null ? fallback : value;
    }

    function setRaw(key, value) {
        backend.setItem(scopedKey(key), String(value));
        return value;
    }

    function get(key, fallback = null) {
        const raw = backend.getItem(scopedKey(key));
        if (raw === null) {
            return fallback;
        }
        try {
            return JSON.parse(raw);
        } catch {
            return fallback;
        }
    }

    function set(key, value) {
        backend.setItem(scopedKey(key), JSON.stringify(value));
        return value;
    }

    function remove(key) {
        backend.removeItem(scopedKey(key));
    }

    function keys() {
        const result = [];
        for (let i = 0; i < backend.length; i += 1) {
            const fullKey = backend.key(i);
            if (fullKey && fullKey.startsWith(prefix)) {
                result.push(fullKey.slice(prefix.length));
            }
        }
        return result;
    }

    function clear() {
        keys().forEach((key) => {
            backend.removeItem(scopedKey(key));
        });
    }

    return {
        namespace,
        available: isStorageAvailable(local),
        has,
        get,
        set,
        getRaw,
        setRaw,
        remove,
        keys,
        clear,
    };
}

window.OctaviaStorage = {
    createStore: createScopedStorage,
    settings: createScopedStorage('octavia:settings'),
};

const SETTINGS_KEYS = {
    DATA_SAVER_MODE: 'dataSaverMode',
    STAGE_MARKERS: 'stageMarkers',
    AWARD_INFO: 'awardInfo',
};

function isDataSaverModeEnabled() {
    return window.OctaviaStorage.settings.get(SETTINGS_KEYS.DATA_SAVER_MODE, false) === true;
}

function setDataSaverModeEnabled(enabled) {
    return window.OctaviaStorage.settings.set(SETTINGS_KEYS.DATA_SAVER_MODE, Boolean(enabled));
}

function isStageMarkersEnabled() {
    return window.OctaviaStorage.settings.get(SETTINGS_KEYS.STAGE_MARKERS, true) === true;
}

function setStageMarkersEnabled(enabled) {
    return window.OctaviaStorage.settings.set(SETTINGS_KEYS.STAGE_MARKERS, Boolean(enabled));
}

function isAwardInfoEnabled() {
    return window.OctaviaStorage.settings.get(SETTINGS_KEYS.AWARD_INFO, false) === true;
}

function setAwardInfoEnabled(enabled) {
    return window.OctaviaStorage.settings.set(SETTINGS_KEYS.AWARD_INFO, Boolean(enabled));
}

window.OctaviaSettings = {
    keys: SETTINGS_KEYS,
    isDataSaverModeEnabled,
    setDataSaverModeEnabled,
    isStageMarkersEnabled,
    setStageMarkersEnabled,
    isAwardInfoEnabled,
    setAwardInfoEnabled,
};

// Stage cache
const STAGE_CACHE_TTL = 30 * 60 * 1000; // 30 minutes
const STAGE_CACHE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days

const _stageCacheStore = createScopedStorage('octavia:stage-cache');

function cleanupStageCache() {
    const now = Date.now();
    _stageCacheStore.keys().forEach(key => {
        const entry = _stageCacheStore.get(key);
        if (!entry || (now - entry.cachedAt) > STAGE_CACHE_MAX_AGE) {
            _stageCacheStore.remove(key);
        }
    });
}

function getStageCacheStats() {
    const keys = _stageCacheStore.keys();
    const now = Date.now();
    let totalSize = 0;
    let freshCount = 0;
    let staleCount = 0;
    keys.forEach(key => {
        const raw = _stageCacheStore.getRaw(key);
        if (raw) totalSize += raw.length;
        const entry = _stageCacheStore.get(key);
        if (entry) {
            if ((now - entry.cachedAt) < STAGE_CACHE_TTL) {
                freshCount++;
            } else {
                staleCount++;
            }
        }
    });
    return { count: keys.length, freshCount, staleCount, totalSize };
}

function clearStageCache() {
    _stageCacheStore.clear();
}

window.OctaviaCache = {
    getStats: getStageCacheStats,
    clear: clearStageCache,
    cleanup: cleanupStageCache,
};

// Auto-cleanup expired cache entries on load
cleanupStageCache();

// Region map utilities
async function getRegionMap() {
    const response = await fetch(`${baseUrl}/data/regions.json`);
    const regions = await response.json();
    for (const [id, info] of Object.entries(regions)) {
        regionMap[id] = info;
    }
}

async function populateRegionDropdown(currentRegion = 'cn_gf01') {
    await getRegionMap();
    const select = document.getElementById('regionSelect');
    if (!select) return;
    
    select.innerHTML = '';

    for (const [id, data] of Object.entries(regionMap)) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = data.name;
        select.appendChild(option);
    }

    const autoDetectOption = document.createElement('option');
    autoDetectOption.value = AUTO_DETECT_REGION;
    autoDetectOption.textContent = '自动检测';
    select.appendChild(autoDetectOption);

    const regionFromUrl = new URLSearchParams(window.location.search).get('region');
    if (regionFromUrl === AUTO_DETECT_REGION) {
        select.value = AUTO_DETECT_REGION;
        return AUTO_DETECT_REGION;
    } else if (regionFromUrl && regionMap[regionFromUrl]) {
        select.value = regionFromUrl;
        return regionFromUrl;
    } else {
        select.value = currentRegion;
        return currentRegion;
    }
}

async function loadActivities() {
    const response = await fetch(`${baseUrl}/data/activities.json`);
    activities = await response.json();

    if (!isStageMarkersEnabled()) {
        return;
    }

    const activityLoads = activities.flatMap(activity => [activity, ...(activity.sub || [])]).map(async (activity) => {
        activity.guidIds = new Set(Array.isArray(activity.match?.guid) ? activity.match.guid.map(String) : []);

        if (!activity.match?.list) {
            return;
        }

        try {
            const response = await fetch(`${baseUrl}/api/activity?id=${encodeURIComponent(activity.match.list)}`);
            if (!response.ok) {
                throw new Error(`Activity request failed: ${response.status}`);
            }
            activity.stageIds = new Set(await response.json());
        } catch (error) {
            console.warn(`Failed to load activity list ${activity.match.list}:`, error);
            activity.stageIds = new Set();
        }
    });
    const awardLoads = activities.filter(activity => isAwardInfoEnabled() && activity.award).map(async (activity) => {
        const data = await loadAwardData(activity.title);
        if (data) {
            activity.awardGroups = new Map();
            data.groups.forEach(group => {
                group.items.forEach(item => {
                    const key = `${item.region}:${item.guid}`;
                    if (!activity.awardGroups.has(key)) {
                        activity.awardGroups.set(key, new Map());
                    }
                    activity.awardGroups.get(key).set(group.name, item.note);
                });
            });
        }
    });
    await Promise.all([...activityLoads, ...awardLoads]);
}

async function loadAwardData(title) {
    try {
        const response = await fetch(`${baseUrl}/data/awards/${encodeURIComponent(title)}.json`);
        if (!response.ok) {
            throw new Error(`Award request failed: ${response.status}`);
        }
        const data = await response.json();
        if (!Array.isArray(data.groups) || data.groups.some(group => !Array.isArray(group.items))) {
            throw new Error('Invalid award data');
        }
        return data;
    } catch (error) {
        console.error(`Failed to load award data for ${title}:`, error);
        return null;
    }
}

// API utilities
async function getRandomStageGuid() {
    const response = await fetch(`${baseUrl}/api/random`, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) {
        throw new Error(data?.error || `Random stage request failed with status ${response.status}`);
    }
    if (typeof data?.guid !== 'string' || !/^\d{10,}$/.test(data.guid)) {
        throw new Error('Invalid random stage response');
    }
    return data.guid;
}

async function getStageInfo(region, id) {
    const normalizedRegion = region || '';
    const cacheKey = `${normalizedRegion}:${id}`;
    const cached = _stageCacheStore.get(cacheKey);
    const now = Date.now();

    // Return fresh cache immediately without a backend call
    if (cached && (now - cached.cachedAt) < STAGE_CACHE_TTL) {
        return cached.data;
    }

    // Cache expired or missing — call backend
    try {
        const params = new URLSearchParams({ id });
        if (normalizedRegion) {
            params.set('region', normalizedRegion);
        }
        const response = await fetch(`${baseUrl}/api/stage?${params.toString()}`);
        if (!response.ok) {
            const error = new Error(`Stage request failed: ${response.status}`);
            error.httpStatus = response.status;
            throw error;
        }
        const data = await response.json();
        _stageCacheStore.set(cacheKey, { data, cachedAt: now });
        cleanupStageCache();
        return data;
    } catch (err) {
        // For network / timeout failures (no HTTP status), fall back to stale cache
        if (cached && err.httpStatus === undefined) {
            return Object.assign({}, cached.data, { _staleCache: true });
        }
        throw err;
    }
}

async function getAuthorInfo(uid) {
    const response = await fetch(`${baseUrl}/api/author?id=${uid}`);
    return await response.json();
}

async function searchStageDatabase(keyword = '', page = 1, fields = ['name'], token = '') {
    const params = new URLSearchParams({
        q: keyword,
        page: `${page}`,
        fields: fields.join(','),
    });
    const response = await fetch(`${baseUrl}/api/search/stage?${params.toString()}`, {
        headers: { Authorization: `Bearer ${token}` },
    });
    const data = await response.json();
    if (!response.ok) {
        const error = new Error(data?.error || `Search request failed with status ${response.status}`);
        error.httpStatus = response.status;
        throw error;
    }
    return data;
}

// GUID <-> UID conversion utilities
// stage_id（guid）的低 32 位减去魔数得到作者游戏内 uid（非账号 uid/aid），高 32 位为 seq
const GUID_MAGIC_NUMBER = 0x9C2BFB7Bn;

function guidToUid(guid) {
    const value = BigInt(guid);
    const low32 = value & 0xFFFFFFFFn;
    const uid = BigInt.asUintN(32, low32 - GUID_MAGIC_NUMBER);
    const seq = value >> 32n;
    return { uid: Number(uid), seq: Number(seq) };
}

function uidToGuid(uid, seq) {
    const low32 = (BigInt(uid) + GUID_MAGIC_NUMBER) & 0xFFFFFFFFn;
    const guid = (BigInt(seq) << 32n) | low32;
    return guid.toString();
}

// 根据游戏内 UID 前缀推断所属服务器（见 https://genshin-impact.fandom.com/wiki/UID）
// 1/2/3 → 天空岛(国服官服) 5 → 世界树(国服B服) 6 → 美服 7 → 欧服 8/18 → 亚服 9 → 港澳台
// 0 开头为内部服务器，无对应公开区域，返回 null
function uidToRegion(uid) {
    const s = String(uid).trim();
    if (!/^\d{9,10}$/.test(s)) return null;
    if (s.length === 10) {
        if(s.startsWith('18')) {
            return 'os_asia';
        }
        return null;
    }
    switch (s[0]) {
        case '1':
        case '2':
        case '3':
            return 'cn_gf01';
        case '5':
            return 'cn_qd01';
        case '6':
            return 'os_usa';
        case '7':
            return 'os_euro';
        case '8':
            return 'os_asia';
        case '9':
            return 'os_cht';
        default:
            return null;
    }
}

function guidToRegion(guid) {
    const uidInfo = guidToUid(guid);
    if (uidInfo) {
        return uidToRegion(uidInfo.uid);
    }
    return null;
}

function getStageKey(stage) {
    return `${stage.level.region}:${stage.level.id}`;
}

function pushStage(stage) {
    const stageKey = getStageKey(stage);
    if (!$Stages.find(s => getStageKey(s) === stageKey)) {
        $Stages.push(stage);
    }
}

function attachTooltip(element, text) {
    if (!element || !text) {
        return;
    }

    element.setAttribute('title', text);
    element.setAttribute('data-bs-toggle', 'tooltip');
    element.setAttribute('data-bs-title', text);

    if (window.bootstrap?.Tooltip) {
        window.bootstrap.Tooltip.getOrCreateInstance(element, {
            trigger: 'hover focus',
        });
    }
}

function formatVersionDate(ts) {
    if (ts === undefined || ts === null || Number.isNaN(Number(ts))) {
        return '?';
    }

    const date = new Date(Number(ts) * 1000);
    if (Number.isNaN(date.getTime())) {
        return '?';
    }

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

function getVersionTimeMeta(entry) {
    if (!entry || typeof entry !== 'object') {
        return null;
    }

    const { start_at: startAt, end_at: endAt } = entry;
    if (startAt == null && endAt == null) {
        return null;
    }

    return `${formatVersionDate(startAt)} ~ ${formatVersionDate(endAt)}`;
}

function compareVersionDisplay(a, b) {
    const parse = (version) => {
        const normalized = String(version || '').replace(/^[^\d]*/, '').trim();
        const parts = normalized.split('.').filter(Boolean).map((part) => Number(part) || 0);
        return {
            major: parts[0] ?? 0,
            minor: parts[1] ?? 0,
        };
    };

    const left = parse(a);
    const right = parse(b);
    if (left.major !== right.major) {
        return left.major - right.major;
    }
    return left.minor - right.minor;
}

// Changelog modal
function showChangelogModal(versionInfo) {
    const modal = document.createElement('div');
    modal.style.position = 'fixed';
    modal.style.top = '0';
    modal.style.left = '0';
    modal.style.width = '100vw';
    modal.style.height = '100vh';
    modal.style.backgroundColor = 'rgba(0, 0, 0, 0.5)';
    modal.style.display = 'flex';
    modal.style.alignItems = 'center';
    modal.style.justifyContent = 'center';
    modal.style.zIndex = '9999';
    modal.style.cursor = 'default';

    const modalContent = document.createElement('div');
    modalContent.className = 'bg-white rounded p-4';
    modalContent.style.maxWidth = '90vw';
    modalContent.style.maxHeight = '90vh';
    modalContent.style.width = '600px';
    modalContent.style.overflowY = 'auto';

    let hideEmptyVersions = true;
    const versionEntries = Array.isArray(versionInfo.changelog)
        ? [...versionInfo.changelog].sort((a, b) => compareVersionDisplay(b.version, a.version))
        : [];

    const renderModal = () => {
        modalContent.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'd-flex justify-content-between align-items-center mb-3 border-bottom pb-2';
        
        const titleWrap = document.createElement('div');
        titleWrap.className = 'd-flex align-items-center gap-2 flex-wrap';

        const title = document.createElement('h4');
        title.className = 'mb-0';
        title.textContent = '更新日志';

        const titleHint = document.createElement('small');
        titleHint.className = 'text-muted';
        titleHint.textContent = '时间为猜测，仅供参考';

        titleWrap.appendChild(title);
        titleWrap.appendChild(titleHint);

        const headerControls = document.createElement('div');
        headerControls.className = 'd-flex align-items-center gap-2';

        const toggleLabel = document.createElement('label');
        toggleLabel.className = 'd-flex align-items-center gap-2 small text-muted mb-0';
        toggleLabel.style.cursor = 'pointer';

        const hideToggle = document.createElement('input');
        hideToggle.type = 'checkbox';
        hideToggle.checked = hideEmptyVersions;
        hideToggle.setAttribute('aria-label', '隐藏无更新日志版本');
        hideToggle.addEventListener('change', () => {
            hideEmptyVersions = hideToggle.checked;
            renderModal();
        });

        const toggleText = document.createElement('span');
        toggleText.textContent = '隐藏无更新日志版本';
        toggleLabel.appendChild(hideToggle);
        toggleLabel.appendChild(toggleText);
        headerControls.appendChild(toggleLabel);
        
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'btn-close';
        closeBtn.setAttribute('aria-label', 'Close');
        closeBtn.addEventListener('click', () => {
            document.body.removeChild(modal);
        });

        header.appendChild(titleWrap);
        header.appendChild(headerControls);
        header.appendChild(closeBtn);
        modalContent.appendChild(header);

        const latestSection = document.createElement('div');
        latestSection.className = 'mb-3 p-3 bg-light rounded';

        const latestTitleRow = document.createElement('div');
        latestTitleRow.className = 'd-flex justify-content-between align-items-center gap-3 mb-2';
        
        const latestTitle = document.createElement('h5');
        latestTitle.className = 'text-primary mb-0';
        latestTitle.innerHTML = `<span class="badge bg-primary me-2">最新</span>版本 ${versionInfo.latest}`;

        const latestEntry = versionEntries.find((entry) => String(entry.version) === String(versionInfo.latest)) || { start_at: versionInfo.start_at, end_at: versionInfo.end_at };
        const latestTime = document.createElement('small');
        latestTime.className = 'text-muted ms-auto text-end';
        latestTime.textContent = formatVersionDate(latestEntry.start_at);

        latestTitleRow.appendChild(latestTitle);
        latestTitleRow.appendChild(latestTime);
        
        const latestContent = document.createElement('p');
        latestContent.className = 'mb-0';
        latestContent.style.cursor = 'text';
        latestContent.innerHTML = (versionInfo.updateInfo || '').replace(/\n/g, '<br>');
        
        latestSection.appendChild(latestTitleRow);
        latestSection.appendChild(latestContent);
        modalContent.appendChild(latestSection);

        const visibleEntries = hideEmptyVersions
            ? versionEntries.filter((entry) => entry && String(entry.content || '').trim() !== '')
            : versionEntries;

        if (visibleEntries.length > 0) {
            visibleEntries.forEach((entry, index) => {
                if (String(entry.version) === String(versionInfo.latest)) return;
                const entryDiv = document.createElement('div');
                entryDiv.className = 'mb-3 pb-3';
                if (index < visibleEntries.length - 1) {
                    entryDiv.className += ' border-bottom';
                }

                const titleRow = document.createElement('div');
                titleRow.className = 'd-flex justify-content-between align-items-center gap-3 mb-2';
                
                const entryTitle = document.createElement('h6');
                entryTitle.className = 'text-secondary mb-0';
                entryTitle.textContent = `版本 ${entry.version}`;

                const timeMeta = getVersionTimeMeta(entry);
                const timeText = document.createElement('small');
                timeText.className = 'text-muted ms-auto text-end';
                timeText.textContent = timeMeta || '';
                titleRow.appendChild(entryTitle);
                titleRow.appendChild(timeText);

                const entryContent = document.createElement('p');
                entryContent.className = 'mb-0';
                entryContent.style.cursor = 'text';
                entryContent.innerHTML = (entry.content || '').replace(/\n/g, '<br>');
                
                entryDiv.appendChild(titleRow);
                entryDiv.appendChild(entryContent);
                modalContent.appendChild(entryDiv);
            });
        } else {
            const noChangelog = document.createElement('p');
            noChangelog.className = 'text-muted text-center my-4';
            noChangelog.textContent = '暂无历史版本记录';
            modalContent.appendChild(noChangelog);
        }
    };

    renderModal();
    modal.appendChild(modalContent);

    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });

    document.body.appendChild(modal);
}

function extractSpecialTag(stage, activities) {
    if (!isStageMarkersEnabled()) {
        return [];
    }

    const meta = stage.level.meta;
    const stageId = String(stage.level.id);
    const specialTags = [];
    const matchesActivity = activity => (
        (activity.match?.description && meta.description.includes(activity.match.description))
        || activity.guidIds?.has(stageId)
        || activity.stageIds?.has(stageId)
    );
    activities.forEach(activity => {
        const awardGroups = isAwardInfoEnabled()
            ? activity.awardGroups?.get(`${stage.level.region}:${stageId}`)
            : null;
        if (awardGroups?.size) {
            awardGroups.forEach((note, groupName) => {
                specialTags.push({
                    title: activity.title,
                    label: `${activity.title}·${groupName}`,
                    awarded: true,
                    link: activity.list === false ? activity.link : null,
                    note,
                });
            });
        } else {
            const matchedSubs = (activity.sub || []).filter(matchesActivity);
            if (matchedSubs.length) {
                matchedSubs.forEach(sub => {
                    specialTags.push({
                        title: activity.title,
                        label: `${activity.title}·${sub.title}`,
                        awarded: false,
                        link: activity.list === false ? sub.link || activity.link : null,
                    });
                });
            } else if (matchesActivity(activity)) {
                specialTags.push({
                    title: activity.title,
                    label: activity.title,
                    awarded: false,
                    link: activity.list === false ? activity.link : null,
                });
            }
        }
    });
    return specialTags;
}

// Card creation
function setHighlightedText(element, text, keyword) {
    element.textContent = '';
    if (!keyword) {
        element.textContent = text;
        return;
    }
    const pattern = new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    let start = 0;
    for (const match of text.matchAll(pattern)) {
        element.appendChild(document.createTextNode(text.slice(start, match.index)));
        const mark = document.createElement('mark');
        mark.textContent = match[0];
        element.appendChild(mark);
        start = match.index + match[0].length;
    }
    element.appendChild(document.createTextNode(text.slice(start)));
}

function makeStageCard(stage, options = {}) {
    pushStage(stage);
    const level = stage.level;
    const meta = level.meta;
    const author = stage.author;
    const status = stage.status;
    const removed = status.removed;
    const region = level.region;

    const linkToPlatform = options.linkToPlatform || false;
    const stageEndpointBase = regionMap[region]?.stage || 'https://act.miyoushe.com/ys/ugc_community/mx/#/pages/level-detail/index';
    const authorEndpointBase = regionMap[region]?.author || 'https://www.miyoushe.com/ys/accountCenter';

    // Create card container
    const card = document.createElement('div');
    card.className = 'card h-100 w-100 mx-1';
    
    // Add warning border for removed stages
    if (removed) {
        if (status.upstream === null) {
            // Cache records deleted but upstream timed out — orange-yellow
            card.style.border = '4px solid #fd7e14';
        } else {
            // Upstream confirmed deletion — red
            card.style.border = '4px solid #dc3545';
        }
    } else if (stage._staleCache || options.fromStaleCache) {
        // Data served from expired local cache because backend was unreachable — blue
        card.style.border = '4px solid #0d6efd';
    }

    // Add preview image with click-to-fullscreen functionality
    if (!isDataSaverModeEnabled()) {
        const previewContainer = document.createElement('div');
        previewContainer.className = 'position-relative';
        previewContainer.style.backgroundColor = '#f0f0f0';

        const img = document.createElement('img');
        img.src = meta.cover.images[0];
        img.className = 'card-img-top';
        img.alt = meta.name;
        img.style.cursor = 'pointer';

    // Handle image load error
    img.addEventListener('error', () => {
        img.style.display = 'none';
        const placeholder = document.createElement('div');
        placeholder.className = 'justify-content-center align-items-center d-flex flex-column';
        placeholder.style.width = '100%';
        placeholder.style.aspectRatio = '16 / 9';
        placeholder.innerHTML = `
            <svg width="64" height="64" fill="currentColor" viewBox="0 0 16 16">
                <path d="M6.002 5.5a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0z"/>
                <path d="M2.002 1a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V3a2 2 0 0 0-2-2h-12zm12 1a1 1 0 0 1 1 1v6.5l-3.777-1.947a.5.5 0 0 0-.577.093l-3.71 3.71-2.66-1.772a.5.5 0 0 0-.63.062L1.002 12V3a1 1 0 0 1 1-1h12z"/>
            </svg>
            <div class="mt-2" style="font-size: 0.875rem;">图片加载失败</div>
        `;
        previewContainer.appendChild(placeholder);
    });

    img.addEventListener('click', () => {
        const modal = document.createElement('div');
        modal.style.position = 'fixed';
        modal.style.top = '0';
        modal.style.left = '0';
        modal.style.width = '100vw';
        modal.style.height = '100vh';
        modal.style.backgroundColor = 'rgba(0, 0, 0, 0.9)';
        modal.style.display = 'flex';
        modal.style.alignItems = 'center';
        modal.style.justifyContent = 'center';
        modal.style.zIndex = '9999';
        modal.style.cursor = 'default';

        const modalContent = document.createElement('div');
        modalContent.style.position = 'relative';
        modalContent.style.maxWidth = '90vw';
        modalContent.style.maxHeight = '90vh';
        modalContent.style.display = 'flex';
        modalContent.style.alignItems = 'center';
        modalContent.style.justifyContent = 'center';

        const fullImg = document.createElement('img');
        fullImg.className = 'img-fluid';
        fullImg.style.maxWidth = '100%';
        fullImg.style.maxHeight = '90vh';
        fullImg.style.objectFit = 'contain';
        fullImg.style.cursor = 'default';

        const images = meta.cover.images;
        let currentIndex = 0;
        fullImg.src = images[currentIndex];

        const closeBtn = document.createElement('button');
        closeBtn.textContent = '✕';
        closeBtn.className = 'btn btn-danger position-fixed';
        closeBtn.style.top = '20px';
        closeBtn.style.right = '20px';
        closeBtn.style.zIndex = '10001';
        closeBtn.style.width = '50px';
        closeBtn.style.height = '50px';
        closeBtn.style.fontSize = '1.5rem';

        closeBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            document.body.removeChild(modal);
        });

        if (images.length > 1) {
            const isMobile = window.innerWidth < 768;
            
            const prevBtn = document.createElement('button');
            prevBtn.textContent = '<';
            prevBtn.className = 'btn btn-light position-fixed';
            prevBtn.style.zIndex = '10001';
            
            const nextBtn = document.createElement('button');
            nextBtn.textContent = '>';
            nextBtn.className = 'btn btn-light position-fixed';
            nextBtn.style.zIndex = '10001';
            
            if (isMobile) {
                // 移动端：按钮在底部并排显示
                prevBtn.style.left = '50%';
                prevBtn.style.bottom = '20px';
                prevBtn.style.transform = 'translateX(-70px)';
                prevBtn.style.fontSize = '1.5rem';
                prevBtn.style.width = '50px';
                prevBtn.style.height = '50px';
                prevBtn.style.opacity = '0.9';
                
                nextBtn.style.left = '50%';
                nextBtn.style.bottom = '20px';
                nextBtn.style.transform = 'translateX(20px)';
                nextBtn.style.fontSize = '1.5rem';
                nextBtn.style.width = '50px';
                nextBtn.style.height = '50px';
                nextBtn.style.opacity = '0.9';
            } else {
                // 桌面端：按钮在左右两侧
                prevBtn.style.left = '20px';
                prevBtn.style.top = '50%';
                prevBtn.style.transform = 'translateY(-50%)';
                prevBtn.style.fontSize = '2.5rem';
                prevBtn.style.width = '60px';
                prevBtn.style.height = '60px';
                
                nextBtn.style.right = '20px';
                nextBtn.style.top = '50%';
                nextBtn.style.transform = 'translateY(-50%)';
                nextBtn.style.fontSize = '2.5rem';
                nextBtn.style.width = '60px';
                nextBtn.style.height = '60px';
            }

            prevBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                currentIndex = (currentIndex - 1 + images.length) % images.length;
                fullImg.src = images[currentIndex];
            });

            nextBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                currentIndex = (currentIndex + 1) % images.length;
                fullImg.src = images[currentIndex];
            });

            modal.appendChild(prevBtn);
            modal.appendChild(nextBtn);
        }

        modalContent.appendChild(fullImg);
        modal.appendChild(modalContent);
        modal.appendChild(closeBtn);

        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                document.body.removeChild(modal);
            }
        });

        document.body.appendChild(modal);

        const lazyImages = modal.querySelectorAll('img');
        const observer = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) {
                    const img = entry.target;
                    img.src = img.dataset.src || img.src;
                    observer.unobserve(img);
                }
            });
        });
        lazyImages.forEach(img => observer.observe(img));
    });

        previewContainer.appendChild(img);
        card.appendChild(previewContainer);
    }

    // Create card body
    const cardBody = document.createElement('div');
    cardBody.className = 'card-body d-flex flex-column';

    // Add name and hot score/good rate
    const titleRow = document.createElement('div');
    titleRow.className = 'd-flex justify-content-between align-items-start';

    const name = document.createElement('h5');
    name.className = 'card-title mb-0 flex-grow-1';
    setHighlightedText(name, meta.name, options.highlightFields?.includes('name') ? options.highlightKeyword : '');

    // Add version number if available (as inline element)
    if (stage.level?.version?.latest) {
        const versionBadge = document.createElement('small');
        versionBadge.className = 'text-muted ms-2';
        versionBadge.style.cursor = 'pointer';
        versionBadge.style.fontSize = '0.7rem';
        versionBadge.style.display = 'inline';
        versionBadge.textContent = `v${stage.level.version.latest}`;
        versionBadge.title = '查看更新日志';

        // Add click event to show changelog modal
        versionBadge.addEventListener('click', () => {
            showChangelogModal(stage.level.version);
        });

        name.appendChild(versionBadge);
    }

    titleRow.appendChild(name);

    const stats = document.createElement('small');
    stats.className = 'text-muted text-nowrap ms-2';
    stats.textContent = `${meta.hotScore} | ${meta.goodRate} (${meta.comments})`;
    titleRow.appendChild(stats);

    cardBody.appendChild(titleRow);

    const textContainer = document.createElement('ul');
    textContainer.className = 'list-group';

    // Add intro
    const intro = document.createElement('li');
    intro.className = 'list-group-item';
    if (options.highlightKeyword) {
        setHighlightedText(intro, meta.intro, options.highlightFields?.includes('intro') ? options.highlightKeyword : '');
        intro.style.whiteSpace = 'pre-line';
    } else {
        intro.innerHTML = meta.intro.replace(/\n/g, '<br>');
    }
    intro.style.height = '5em';
    intro.style.overflowY = 'auto';
    textContainer.appendChild(intro);

    // Add description
    const description = document.createElement('li');
    description.className = 'list-group-item';
    if (options.highlightKeyword) {
        setHighlightedText(description, meta.description, options.highlightFields?.includes('description') ? options.highlightKeyword : '');
        description.style.whiteSpace = 'pre-line';
    } else {
        description.innerHTML = meta.description.replace(/\n/g, '<br>');
    }
    description.style.height = '7em';
    description.style.overflowY = 'auto';
    textContainer.appendChild(description);

    cardBody.appendChild(textContainer);

    // Add tags as badges
    const tagsContainer = document.createElement('div');
    tagsContainer.className = 'd-flex justify-content-between my-2 row';

    const leftTags = document.createElement('div');
    leftTags.className = 'col-6';

    const playerNumTag = document.createElement('span');
    playerNumTag.className = 'badge me-1';
    if (meta.players.str.startsWith('1')) {
        if (meta.players.str.startsWith('1-')) {
            playerNumTag.classList.add('bg-info');
        } else {
            playerNumTag.classList.add('bg-success');
        }
    } else {
        playerNumTag.classList.add('bg-warning');
    }
    playerNumTag.textContent = `[${meta.players.min}, ${meta.players.max}] ${meta.players.str}人`;

    const typeBadge = document.createElement('span');
    typeBadge.className = 'badge bg-secondary me-1';
    typeBadge.textContent = meta.type;
    leftTags.appendChild(typeBadge);

    const categoryBadge = document.createElement('span');
    categoryBadge.className = 'badge me-1';
    if (meta.category == '轻量趣味') {
        categoryBadge.classList.add('bg-success');
    } else if (meta.category == '长线游玩') {
        categoryBadge.classList.add('bg-warning');
    } else {
        categoryBadge.classList.add('bg-secondary');
    }
    categoryBadge.textContent = meta.category;
    leftTags.appendChild(categoryBadge);

    leftTags.appendChild(document.createElement('br'));
    leftTags.appendChild(playerNumTag);

    const specialTags = extractSpecialTag(stage, activities);
    specialTags.forEach(tag => {
        const specialTag = document.createElement('a');
        specialTag.className = `badge ${tag.awarded ? 'bg-danger' : 'bg-accent'} me-1`;
        specialTag.href = tag.link || `/award/${encodeURIComponent(tag.title)}`;
        specialTag.target = '_blank';
        specialTag.rel = 'noopener';
        specialTag.style.textDecoration = 'none';
        specialTag.textContent = tag.label;
        if (tag.note != null && tag.note !== '') {
            specialTag.title = String(tag.note);
            specialTag.setAttribute('data-bs-toggle', 'tooltip');
            specialTag.setAttribute('aria-label', `${tag.label}：${tag.note}`);
            new bootstrap.Tooltip(specialTag, { container: 'body' });
        }
        leftTags.appendChild(specialTag);
    });

    const rightTags = document.createElement('div');
    rightTags.className = 'col-6 text-end';
    meta.tags.forEach(tag => {
        const badge = document.createElement('span');
        badge.className = 'badge bg-primary me-1';
        badge.textContent = tag;
        rightTags.appendChild(badge);
    });

    tagsContainer.appendChild(leftTags);
    tagsContainer.appendChild(rightTags);
    cardBody.appendChild(tagsContainer);

    // Add author and level ID section
    const footer = document.createElement('div');
    footer.className = 'card-footer mt-auto d-flex flex-wrap justify-content-between align-items-center gap-2';

    // Author info
    const authorInfo = document.createElement('div');
    authorInfo.className = 'd-flex align-items-center';
    authorInfo.style.minWidth = '0';
    authorInfo.style.flexShrink = '1';
    authorInfo.style.overflow = 'hidden';

    const mysUid = author.mys?.aid ? `m${author.mys.aid}` : null;
    const hylUid = author.hyl?.aid ? `h${author.hyl.aid}` : null;
    const authorUid = author.mys?.aid || author.hyl?.aid || "0";
    const gameUid = author.game?.uid != null ? String(author.game.uid) : String(guidToUid(level.id).uid);
    // 没有aid（未采集到平台账号）时，跳转到我们自己按游戏内uid查询的作者页
    const authorLinkHref = authorUid !== "0"
        ? (linkToPlatform ? `${authorEndpointBase}?id=${authorUid}` : `/author/${mysUid ?? hylUid ?? authorUid}`)
        : `/author/x${gameUid}`;

    const authorLink = document.createElement('a');
    authorLink.href = authorLinkHref;
    authorLink.className = 'd-flex align-items-center text-decoration-none';
    authorLink.target = '_blank';
    authorLink.rel = 'noopener';

    // Create avatar container to hold avatar and pendant
    const avatarContainer = document.createElement('div');
    avatarContainer.className = 'position-relative me-2';
    avatarContainer.style.width = '40px';
    avatarContainer.style.height = '40px';

    const avatar = document.createElement('img');
    const fallbackAvatar = "https://bbs-static.miyoushe.com/upload/op_manual_upload/ugc_community/1769653604473developer_default_avatar.png"
    avatar.src = author.game.avatar ?? author.mys?.avatar ?? author.hyl?.avatar ?? fallbackAvatar;
    avatar.alt = author.game.name ?? author.mys?.name ?? author.hyl?.name ?? "";
    avatar.className = 'rounded-circle';
    avatar.style.width = '40px';
    avatar.style.height = '40px';

    avatarContainer.appendChild(avatar);

    // Add pendant (avatar frame) if available
    if (author.hyl && author.hyl.pendant) {
        const pendant = document.createElement('img');
        pendant.src = author.hyl.pendant;
        pendant.className = 'position-absolute top-0 start-0';
        pendant.style.width = '40px';
        pendant.style.height = '40px';
        pendant.style.pointerEvents = 'none';
        avatarContainer.appendChild(pendant);
    }

    const authorName = document.createElement('span');
    authorName.className = 'text-truncate';
    authorName.textContent = author.game.name ?? author.mys?.name ?? author.hyl?.name ?? "";

    authorLink.appendChild(avatarContainer);
    authorLink.appendChild(authorName);

    if (gameUid) {
        attachTooltip(authorLink, `UID：${gameUid}`);
    }

    authorInfo.appendChild(authorLink);

    // Level ID and copy button
    const levelInfo = document.createElement('div');
    levelInfo.className = 'd-flex align-items-center ms-auto';
    levelInfo.style.flexShrink = '0';

    const levelId = document.createElement('a');
    levelId.className = 'me-2';
    levelId.href = `${stageEndpointBase}?id=${level.id}&region=${level.region}`;
    levelId.target = '_blank';
    levelId.rel = 'noopener';
    levelId.textContent = `${level.id}`;

    const { seq } = guidToUid(level.id);
    attachTooltip(levelId, `作者的第 ${seq} 个奇域`);

    const copyButton = document.createElement('button');
    copyButton.className = 'btn btn-sm btn-outline-secondary text-nowrap';
    copyButton.textContent = '复制';
    copyButton.addEventListener('click', () => {
        navigator.clipboard.writeText(level.id).then(() => {
            copyButton.textContent = '已复制';
            copyButton.classList.remove('btn-outline-secondary');
            copyButton.classList.add('btn-success');
            setTimeout(() => {
                copyButton.textContent = '复制';
                copyButton.classList.remove('btn-success');
                copyButton.classList.add('btn-outline-secondary');
            }, 2000);
        });
    });

    levelInfo.appendChild(levelId);
    levelInfo.appendChild(copyButton);

    footer.appendChild(authorInfo);
    footer.appendChild(levelInfo);
    cardBody.appendChild(footer);

    card.appendChild(cardBody);

    const regionBadge = document.createElement('div');
    regionBadge.className = 'card-footer bg-info text-white text-center py-1';
    regionBadge.style.fontSize = '0.875rem';
    regionBadge.textContent = regionMap[level.region]?.name || level.region;
    card.appendChild(regionBadge);

    return card;
}

// Export for debugging
window.$Stages = $Stages;
