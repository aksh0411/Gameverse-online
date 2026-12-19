const API_BASE = (() => {
    if (window.location.protocol.startsWith('http')) {
        return `${window.location.origin}/api`;
    }
    // Local development fallback (file:// protocol)
    return 'http://localhost:8000/api';
})();

// HTML-escape any string that came from the database before it goes into
// innerHTML (element text, attribute values). Prevents stored XSS.
function escHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
}
window.escHtml = escHtml;

// Bound requests, and retry only safe reads on transient failures.
async function fetchWithTimeout(url, options = {}) {
    const timeout = AbortSignal.timeout(15000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    return fetch(url, { ...options, signal });
}

let refreshingSession;
async function refreshAccessToken(token) {
    const owner = libraryOwner(token);
    if (!owner || !window.supabaseClient?.auth || getAuthToken() !== token) return null;
    if (refreshingSession?.token === token) return refreshingSession.promise;
    const pending = { token };
    pending.promise = (async () => {
        const { data, error } = await window.supabaseClient.auth.refreshSession();
        if (error && (!error.status || error.status >= 500 || error.status === 429)) {
            throw new Error('Session refresh unavailable');
        }
        const next = data?.session?.access_token;
        if (!next || libraryOwner(next) !== owner) return null;
        const current = getAuthToken();
        if (current !== token && current !== next) return null;
        sessionStorage.setItem('gv_access_token', next);
        if (localStorage.getItem('gv_remember_me') === 'true') localStorage.setItem('gv_access_token', next);
        return next;
    })();
    refreshingSession = pending;
    try { return await pending.promise; }
    finally { if (refreshingSession === pending) refreshingSession = null; }
}

async function apiRequest(endpoint, options = {}) {
    let token = getAuthToken();
    const send = () => {
        const headers = { ...options.headers };
        if (token) headers.Authorization = 'Bearer ' + token;
        return fetchWithTimeout(API_BASE + endpoint, { ...options, headers });
    };
    let res;
    const read = !options.method || options.method === 'GET';
    try {
        res = await send();
    } catch (err) {
        if (!read || options.signal?.aborted || !['TypeError', 'TimeoutError'].includes(err.name)) throw err;
    }
    if (read && (!res || [502, 503, 504].includes(res.status))) {
        if (getAuthToken() !== token) throw new Error('Session changed');
        options.signal?.throwIfAborted();
        res = await send();
    }
    if (res.status === 401 && token && libraryOwner(token)) {
        const current = getAuthToken();
        const next = current === token ? await refreshAccessToken(token) : current;
        if (next && next !== token && libraryOwner(next) === libraryOwner(token)) {
            token = next;
            res = await send();
        }
    }
    if (!res.ok) {
        if (getAuthToken() !== token) throw new Error('Session changed');
        await handleAuthError(res);
    }
    return res.json();
}

function apiGet(endpoint, { signal } = {}) {
    return apiRequest(endpoint, { signal });
}

function getAuthToken() {
    const isRemembered = localStorage.getItem('gv_remember_me') === 'true';
    const maxDurationMs = isRemembered ? (30 * 24 * 3600 * 1000) : (3 * 3600 * 1000);

    // 1. Primary Token (sessionStorage first, then remembered localStorage, then Supabase SDK key)
    let userToken = sessionStorage.getItem('gv_access_token') || (isRemembered ? localStorage.getItem('gv_access_token') : null);
    if (!userToken) {
        try {
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
                    const parsed = JSON.parse(localStorage.getItem(k));
                    if (parsed && parsed.access_token) {
                        userToken = parsed.access_token;
                        sessionStorage.setItem('gv_access_token', userToken);
                        break;
                    }
                }
            }
        } catch (e) {}
    }

    if (userToken) {
        const loginTime = parseInt(sessionStorage.getItem('gv_login_time') || (isRemembered ? localStorage.getItem('gv_login_time') : ''), 10);
        const expiry = parseInt(sessionStorage.getItem('gv_token_expiry') || (isRemembered ? localStorage.getItem('gv_token_expiry') : ''), 10);
        if ((loginTime && (Date.now() - loginTime) >= maxDurationMs) || (expiry && Date.now() >= expiry)) {
            if (typeof clearAuthSession === 'function') {
                clearAuthSession();
            } else {
                sessionStorage.removeItem('gv_access_token');
                sessionStorage.removeItem('gv_token_expiry');
                sessionStorage.removeItem('gv_login_time');
                sessionStorage.removeItem('admin_token');
                sessionStorage.removeItem('admin_token_expiry');
                localStorage.removeItem('gv_access_token');
                localStorage.removeItem('gv_token_expiry');
                localStorage.removeItem('gv_login_time');
                localStorage.removeItem('admin_token');
                localStorage.removeItem('admin_token_expiry');
            }
            return null;
        }
        return userToken;
    }

    // 2. Admin Token fallback
    const token = sessionStorage.getItem('admin_token') || (isRemembered ? localStorage.getItem('admin_token') : null);
    if (!token) return null;
    const expiry = parseInt(sessionStorage.getItem('admin_token_expiry') || (isRemembered ? localStorage.getItem('admin_token_expiry') : ''), 10);
    if (expiry && Date.now() >= expiry) {
        if (typeof clearAuthSession === 'function') {
            clearAuthSession();
        } else {
            sessionStorage.removeItem('admin_token');
            sessionStorage.removeItem('admin_token_expiry');
            localStorage.removeItem('admin_token');
            localStorage.removeItem('admin_token_expiry');
        }
        if (typeof hideAdminControls === 'function') hideAdminControls();
        return null;
    }
    return token;
}

async function handleAuthError(res) {
    if (res.status === 401) {
        if (typeof clearAuthSession === 'function') {
            clearAuthSession();
        } else {
            sessionStorage.removeItem('admin_token');
            sessionStorage.removeItem('admin_token_expiry');
            sessionStorage.removeItem('gv_access_token');
            localStorage.removeItem('admin_token');
            localStorage.removeItem('admin_token_expiry');
            localStorage.removeItem('gv_access_token');
        }
        if (typeof hideAdminControls === 'function') hideAdminControls();
        if (typeof updateNavbarUserState === 'function') updateNavbarUserState(null);
        if (typeof openLoginModal === 'function') {
            openLoginModal('Your session has expired. Please sign in again.', 'signin');
        } else {
            const loginModal = document.getElementById('loginModal');
            if (loginModal) loginModal.classList.remove('hidden');
        }
        throw new Error('Your session has expired or is not logged in. Please sign in again.');
    }
    const err = await res.json().catch(() => ({}));
    const error = new Error(err.detail || `API Error: ${res.status}`);
    error.permanent = [400, 403, 404, 422].includes(res.status);
    throw error;
}

function sendData(method, endpoint, data, isFormData = false, keepalive = false) {
    return apiRequest(endpoint, {
        method,
        headers: isFormData ? {} : { 'Content-Type': 'application/json' },
        body: isFormData ? data : JSON.stringify(data),
        keepalive: Boolean(keepalive && !isFormData)
    });
}

function apiPost(endpoint, data, isFormData = false) {
    return sendData('POST', endpoint, data, isFormData);
}

function apiPut(endpoint, data, isFormData = false, keepalive = false) {
    return sendData('PUT', endpoint, data, isFormData, keepalive);
}

function apiPatch(endpoint, data) {
    return sendData('PATCH', endpoint, data);
}

function apiDelete(endpoint) {
    return apiRequest(endpoint, { method: 'DELETE' });
}

// Universal Image URL resolver for Live Server, FastAPI, and file protocols
// Prefers .webp when available (generated by batch optimization); .jpg is the fallback.
const _supportsWebP = (() => {
    try {
        const canvas = document.createElement('canvas');
        return canvas.toDataURL('image/webp').indexOf('data:image/webp') === 0;
    } catch (e) { return false; }
})();

function getImageUrl(imgUrl, wide = false) {
    if (!imgUrl || typeof imgUrl !== 'string') return '';
    const trimmed = imgUrl.trim();
    if (!trimmed) return '';
    // Keep original portraits for narrow slots. Store URLs have a local copy.
    const cards = window.gameCardFiles;
    if (cards && Object.hasOwn(cards, trimmed) && (wide || trimmed.startsWith('https://'))) {
        const prefix = window.location.protocol === 'file:' ? './' : '/';
        return prefix + 'static/images/cards/' + cards[trimmed];
    }
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('data:')) {
        return trimmed;
    }
    
    // Normalize path by stripping leading slashes
    let cleanPath = trimmed.replace(/^\/+/, ''); // e.g. "static/images/game_1.png" or "far_cry_3.jpg"
    if (cleanPath.startsWith('frontend/')) {
        cleanPath = cleanPath.replace(/^frontend\//, '');
    }
    // Automatically route naked filenames into static/images/
    if (!cleanPath.startsWith('static/') && !cleanPath.startsWith('assets/')) {
        cleanPath = `static/images/${cleanPath}`;
    }

    // Prefer .webp for local .jpg images when the browser supports it
    if (_supportsWebP && /\.jpe?g$/i.test(cleanPath)) {
        cleanPath = cleanPath.replace(/\.jpe?g$/i, '.webp');
    }

    const relPath = cleanPath;

    // For any HTTP/HTTPS environment (Vercel, production, local server)
    if (window.location.protocol.startsWith('http')) {
        return `/${relPath}`;
    }

    // Relative to current html file (file:// protocol)
    return `./${relPath}`;
}

// =========================================================================
// Personal library sync
// =========================================================================
// Use the Supabase subject only to partition the browser cache. The server
// authenticates every request independently. Legacy admins use catalog edits.
function libraryOwner(token = getAuthToken()) {
    if (!token) return null;
    try {
        const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        const { sub } = JSON.parse(atob(payload));
        return /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(sub) ? sub : null;
    } catch { return null; }
}

function getUserPrefKey() {
    const owner = libraryOwner();
    if (owner) return 'gv_library_' + owner;
    if (!getAuthToken()) return 'gv_visitor_preferences';
    const name = sessionStorage.getItem('gv_username') || localStorage.getItem('gv_username');
    return 'gv_user_prefs_' + (name || 'admin').toLowerCase();
}

const emptyLibrary = () => ({ favorites: {}, bookmarks: {}, statuses: {}, ratings: {} });
const preferenceFields = {
    favorites: 'is_favorite', bookmarks: 'is_bookmarked', statuses: 'status', ratings: 'rating'
};
const memoryWrites = new Map();
const saving = new Map();
const activeReads = new Set();
const libraryRequests = new Map();

function loadLibrarySnapshot(owner) {
    if (!libraryRequests.has(owner)) {
        const request = apiGet('/me/games').finally(() => {
            if (libraryRequests.get(owner) === request) libraryRequests.delete(owner);
        });
        libraryRequests.set(owner, request);
    }
    return libraryRequests.get(owner);
}
let retryTimer;

function getVisitorPreferences() {
    try {
        return { ...emptyLibrary(), ...JSON.parse(localStorage.getItem(getUserPrefKey())) };
    } catch { return emptyLibrary(); }
}

function cacheLibrary(key, prefs) {
    try { localStorage.setItem(key, JSON.stringify(prefs)); }
    catch (err) { console.warn('Library cache unavailable', err); }
}

function pendingWrite(key) {
    if (memoryWrites.has(key)) return memoryWrites.get(key);
    try { return JSON.parse(localStorage.getItem(key)); }
    catch { return null; }
}

function storeWrite(key, item) {
    try {
        if (item) localStorage.setItem(key, JSON.stringify(item));
        else localStorage.removeItem(key);
        memoryWrites.delete(key);
    } catch {
        memoryWrites.set(key, item);
    }
}

function pendingGames(owner) {
    const prefix = 'gv_pending_' + owner + '_';
    const keys = new Set(memoryWrites.keys());
    try { Object.keys(localStorage).forEach(key => keys.add(key)); } catch {}
    return [...keys].filter(key => key.startsWith(prefix) && /^\d+$/.test(key.slice(prefix.length)));
}

function flushGame(owner, key) {
    if (saving.has(key)) return saving.get(key);
    const gid = key.split('_').pop();
    const drain = async () => {
        while (libraryOwner() === owner) {
            const item = pendingWrite(key);
            if (!item) return;
            try {
                const result = await apiPut('/me/games/' + gid, item.patch, false, true);
                if (!result.success || String(result.entry?.game_id) !== gid) throw new Error('Save not confirmed');
            } catch (err) {
                // Leave unsent changes for the same account after reconnect or login.
                if (libraryOwner() === owner && !retryTimer && !err.permanent) {
                    retryTimer = setTimeout(() => {
                        retryTimer = null;
                        retryLibraryWrites();
                    }, 15000);
                }
                console.warn('Game save pending', err);
                return;
            }
            libraryRequests.delete(owner);
            if (pendingWrite(key)?.version === item.version) storeWrite(key, null);
        }
    };
    // Coordinate tabs as well as rapid clicks in this page.
    const task = navigator.locks ? navigator.locks.request(key, drain) : drain();
    saving.set(key, task.finally(() => saving.delete(key)));
    return saving.get(key);
}

function retryLibraryWrites() {
    const owner = libraryOwner();
    if (owner) pendingGames(owner).forEach(key => flushGame(owner, key));
}
window.addEventListener('online', retryLibraryWrites);

function saveVisitorPreference(type, gameId, value) {
    const field = preferenceFields[type];
    const gid = String(gameId);
    if (!field || !/^\d+$/.test(gid)) return;
    const owner = libraryOwner();
    const prefs = getVisitorPreferences();
    if (value == null || value === false) delete prefs[type][gid];
    else prefs[type][gid] = value;
    cacheLibrary(getUserPrefKey(), prefs);
    if (!owner) return;

    const key = 'gv_pending_' + owner + '_' + gid;
    const patch = { ...pendingWrite(key)?.patch };
    patch[field] = type === 'statuses' ? value || 'not_started'
        : type === 'ratings' ? value : Boolean(value);
    for (const read of activeReads) {
        if (read.owner === owner) read.changes.set(gid, { ...read.changes.get(gid), ...patch });
    }
    storeWrite(key, { patch, version: Date.now() + '-' + Math.random() });
    return flushGame(owner, key);
}

function mergeLibraryRow(prefs, gid, row) {
    for (const [type, field] of Object.entries(preferenceFields)) {
        if (!(field in row)) continue;
        const value = row[field];
        if (value == null || value === false || value === 'not_started') delete prefs[type][gid];
        else prefs[type][gid] = value;
    }
}

function applyLibraryCache(games, prefs, catalogDefaults) {
    for (const game of games) {
        const id = String(game.id || game.game_id);
        game.is_favorited = game.favorited = Boolean(prefs.favorites[id] ||
            (catalogDefaults && (game.is_favorited || game.favorited)));
        game.is_bookmarked = game.bookmarked = Boolean(prefs.bookmarks[id] ||
            (catalogDefaults && (game.is_bookmarked || game.bookmarked)));
        game.play_status = prefs.statuses[id] || (catalogDefaults && game.play_status) || 'not_started';
        game.personal_rating = prefs.ratings[id] ?? null;
    }
}

async function applyVisitorPreferences(games) {
    if (!Array.isArray(games) || !games.length) return;
    const owner = libraryOwner();
    const key = getUserPrefKey();
    applyLibraryCache(games, getVisitorPreferences(), !owner && typeof isAdmin === 'function' && isAdmin());
    if (!owner) return;

    // Preserve only fields changed during a read. Other games and unrelated
    // fields still need the server snapshot, especially on a fresh login.
    const read = { owner, changes: new Map() };
    for (const pending of pendingGames(owner)) {
        const item = pendingWrite(pending);
        if (item) read.changes.set(pending.split('_').pop(), item.patch);
    }
    activeReads.add(read);
    retryLibraryWrites();
    try {
        const res = await loadLibrarySnapshot(owner);
        if (libraryOwner() !== owner || !Array.isArray(res?.games)) return;
        const prefs = emptyLibrary();
        for (const row of res.games) mergeLibraryRow(prefs, String(row.game_id || row.id), row);
        for (const [gid, patch] of read.changes) mergeLibraryRow(prefs, gid, patch);
        for (const pending of pendingGames(owner)) {
            const item = pendingWrite(pending);
            if (item) mergeLibraryRow(prefs, pending.split('_').pop(), item.patch);
        }
        cacheLibrary(key, prefs);
        applyLibraryCache(games, prefs, false);
    } catch (err) {
        console.warn('Using cached game library', err);
    } finally {
        activeReads.delete(read);
    }
}

window.getUserPrefKey = getUserPrefKey;
window.getVisitorPreferences = getVisitorPreferences;
window.saveVisitorPreference = saveVisitorPreference;
window.applyVisitorPreferences = applyVisitorPreferences;

