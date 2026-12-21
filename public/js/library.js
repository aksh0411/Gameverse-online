// =========================================================================
// GAMEVERSE DEDICATED LIBRARY CONTROLLER (library.js)
// State management, live filtering, URL sync, 16:9 widescreen card grid,
// genre-bundle Collections view, compact Dimensional Radar mounting, and
// shared-element detail view integration.
// =========================================================================

document.addEventListener('DOMContentLoaded', () => {
    let allGames = [];
    let currentFilter = {
        type: 'all',       // 'all', 'favorites', 'collections', 'playing', 'backlog', 'completed', 'masterpieces'
        genre: null,
        platform: null,
        minRating: '',
        year: '',
        sort: 'recently_played',
        searchQuery: '',
        viewMode: 'grid'   // 'grid', 'list', or 'bundles' while type === 'collections'
    };

    // DOM Elements
    const gamesContainer = document.getElementById('gamesCatalogContainer');
    const catalogTitle = document.getElementById('catalogSectionTitle');
    const catalogCount = document.getElementById('catalogCountIndicator');
    const breadcrumbCurrent = document.getElementById('breadcrumbCurrent');
    const searchInput = document.getElementById('topbarSearchInput');
    const sortSelect = document.getElementById('catalogSortSelect');
    const filterBtn = document.getElementById('catalogFilterBtn');
    const filterPopover = document.getElementById('filterPopover');
    const viewGridBtn = document.getElementById('viewGridBtn');
    const viewListBtn = document.getElementById('viewListBtn');

    // Sidebar / shell elements
    const sidebarItems = document.querySelectorAll('.sidebar-nav-item[data-filter]');
    const dashboardSidebar = document.getElementById('dashboardSidebar');
    const sidebarToggle = document.getElementById('sidebarToggle');
    const sidebarBackdrop = document.getElementById('sidebarBackdrop');
    const aboutBtn = document.getElementById('aboutBtn');
    const loginBtn = document.getElementById('loginBtn');

    // Immediately restore sidebar state to prevent any layout shift before loading
    if (window.innerWidth > 1024 && localStorage.getItem('gv-sidebar-collapsed') === 'true' && dashboardSidebar) {
        dashboardSidebar.classList.add('collapsed');
    }

    // Badges
    const badgeAll = document.getElementById('badgeCountAll');
    const badgeFav = document.getElementById('badgeCountFav');
    const badgeCollections = document.getElementById('badgeCountCollections');
    const badgePlaying = document.getElementById('badgeCountPlaying');
    const badgeBacklog = document.getElementById('badgeCountBacklog');
    const badgeCompleted = document.getElementById('badgeCountCompleted');
    const badgeBookmarked = document.getElementById('badgeCountBookmarked');

    // ── 1. Fetch & Initialize Collection ──
    const skeleton = gamesContainer.querySelector('.skeleton-grid').cloneNode(true);
    let catalogReady = false;
    let loading = false;
    async function loadLibrary() {
        if (loading) return;
        loading = true;
        window.removeEventListener('online', loadLibrary);
        gamesContainer?.setAttribute('aria-busy', 'true');
        gamesContainer.replaceChildren(skeleton.cloneNode(true));
        gamesContainer.classList.toggle('loading-list', currentFilter.viewMode === 'list');
        catalogCount.textContent = '…';
        filterBtn.disabled = true;
        try {
            const restoring = getAuthToken() || location.hash.includes('access_token=');
            const [catalog] = await Promise.all([window.GameCatalog.getCatalog(), restoring && window.authReady]);
            allGames = catalog.map(g => ({ ...g }));
            if (typeof applyVisitorPreferences === 'function') {
                await applyVisitorPreferences(allGames);
            }
            window.__ALL_GAMES__ = allGames;

            updateStatistics(allGames);
            initSpotlightCard(allGames);
            initDimensionalRadar(allGames);
            populateFilterOptions(allGames);
            catalogReady = true;
            filterBtn.disabled = false;
            readUrlState();
            syncRadarWithFilter(currentFilter.type);
            applyFilters();
        } catch (err) {
            catalogCount.textContent = '—';
            console.error('Failed to load library data:', err);
            if (gamesContainer) {
                gamesContainer.innerHTML = `
                    <div class="catalog-empty-state">
                        <p role="alert">Couldn’t load your games. Check your connection and try again.</p>
                        <button type="button" class="catalog-btn" data-retry>Try again</button>
                    </div>
                `;
                gamesContainer.querySelector('[data-retry]').addEventListener('click', loadLibrary);
                window.addEventListener('online', loadLibrary, { once: true });
            }
        } finally {
            loading = false;
            gamesContainer?.removeAttribute('aria-busy');
        }
    }

    // ── 2. Update Live Badges ──
    function updateStatistics(games) {
        const total = games.length;
        const favCount = games.filter(g => Boolean(g.is_favorited)).length;
        const playingCount = games.filter(g => (g.play_status || '').toLowerCase() === 'playing').length;
        // Backlog = play later / backlog games
        const backlogCount = games.filter(g => {
            const st = (g.play_status || '').toLowerCase();
            return st === 'play_later' || st === 'backlog';
        }).length;
        const completedCount = games.filter(g => (g.play_status || '').toLowerCase() === 'completed').length;
        const bookmarkedCount = games.filter(g => Boolean(g.is_bookmarked)).length;
        // Bundle count = games grouped by their primary (first) genre, matching the Collections view
        // (games without genres land in the same "Uncategorized" bundle the view renders)
        const genreSet = new Set();
        games.forEach(g => {
            if (Array.isArray(g.genres) && g.genres.length > 0) {
                const first = g.genres[0];
                genreSet.add(typeof first === 'object' ? (first.genre_name || first.name) : first);
            } else {
                genreSet.add('Uncategorized');
            }
        });

        if (badgeAll) badgeAll.textContent = total;
        if (badgeFav) badgeFav.textContent = favCount;
        if (badgeCollections) badgeCollections.textContent = genreSet.size;
        if (badgePlaying) badgePlaying.textContent = playingCount;
        if (badgeBacklog) badgeBacklog.textContent = backlogCount;
        if (badgeCompleted) badgeCompleted.textContent = completedCount;
        if (badgeBookmarked) badgeBookmarked.textContent = bookmarkedCount;
    }

    // Shared image fallback handler (replaces inline onerror strings)
    function attachImageFallback(imgEl, fallbackUrl = 'static/images/card-placeholder.svg') {
        if (!imgEl) return;
        imgEl.addEventListener('error', function () {
            if (!this.dataset.retry && !this.src.includes('/images/cards/') && this.src.endsWith('.webp')) {
                this.dataset.retry = '1';
                this.src = this.src.replace(/\.webp$/, '.jpg');
            } else if (!this.src.endsWith('/' + fallbackUrl) && !this.dataset.fallbackApplied) {
                this.dataset.fallbackApplied = '1';
                this.src = fallbackUrl;
            }
        });
    }

    // ── 2B. Bento Spotlight Tile ──
    let spotlightPool = [];
    let currentSpotlightGame = null;

    function initSpotlightCard(games) {
        const card = document.getElementById('bentoSpotlightCard');
        const shuffleBtn = document.getElementById('bentoShuffleBtn');
        const openBtn = document.getElementById('bentoSpotlightOpenBtn');
        if (!card || !Array.isArray(games) || games.length === 0) return;

        spotlightPool = window.GameCatalog.recommend(games, null, 24);
        renderSpotlightGame(spotlightPool[0]);

        if (shuffleBtn && !shuffleBtn.dataset.wired) {
            shuffleBtn.dataset.wired = 'true';
            shuffleBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                if (spotlightPool.length <= 1) return;
                const candidates = spotlightPool.filter(g => (g.id || g.game_id) !== (currentSpotlightGame?.id || currentSpotlightGame?.game_id));
                const next = candidates[Math.floor(Math.random() * candidates.length)] || spotlightPool[0];
                renderSpotlightGame(next);
            });
        }

        const triggerOpen = (e) => {
            if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
            if (currentSpotlightGame) openDetail(card, currentSpotlightGame);
        };

        if (!card.dataset.wired) {
            card.dataset.wired = 'true';
            card.addEventListener('click', triggerOpen);
        }
        if (openBtn && !openBtn.dataset.wired) {
            openBtn.dataset.wired = 'true';
            openBtn.addEventListener('click', triggerOpen);
        }
    }

    function renderSpotlightGame(game) {
        if (!game) return;
        currentSpotlightGame = game;

        const imgEl = document.getElementById('bentoSpotlightImg');
        const tagEl = document.getElementById('bentoSpotlightTag');
        const genreEl = document.getElementById('bentoSpotlightGenre');
        const titleEl = document.getElementById('bentoSpotlightTitle');
        const descEl = document.getElementById('bentoSpotlightDesc');
        const ratingEl = document.getElementById('bentoSpotlightRating');

        const title = game.name || game.game_name || 'Untitled';
        const rawCover = game.cover_image || 'static/images/card-placeholder.svg';
        const coverUrl = typeof getImageUrl === 'function' ? getImageUrl(rawCover, true) : rawCover;

        if (imgEl) {
            delete imgEl.dataset.retry;
            delete imgEl.dataset.fallbackApplied;
            imgEl.src = coverUrl;
            imgEl.alt = title;
            if (!imgEl.dataset.fallbackBound) {
                imgEl.dataset.fallbackBound = 'true';
                attachImageFallback(imgEl);
            }
        }
        if (tagEl) tagEl.textContent = statusLabel(displayStatus(game));
        if (genreEl) genreEl.textContent = gameGenres(game, 2, ' · ');
        if (titleEl) titleEl.textContent = title;
        if (descEl) descEl.textContent = game.description ? game.description.slice(0, 110) : 'Personal archive highlight.';
        if (ratingEl) {
            const span = ratingEl.querySelector('span');
            if (span) span.textContent = starScore(game);
        }
    }

    // Shims so shared-transition.js modal toggles (favorite/bookmark/status) instantly
    // refresh the library badges and the visible cards without a page reload.
    window.refreshStats = () => updateStatistics(allGames);
    window.refreshGrids = () => applyFilters();

    // ── 3. Dimensional Radar 3D Core Mounting (same orbital scene as home, compact) ──
    function initDimensionalRadar(games) {
        const radarCanvas = document.getElementById('radarCore3d');
        const radarPills = document.getElementById('radarPillsLayer');
        if (!radarCanvas || !radarPills) return;

        if (typeof createRadarCoreScene === 'function') {
            // Radar widget mode: collection-core.js centers/scales the scene down and
            // always orbits ALL games; pills open the shared-element detail view.
            try {
                createRadarCoreScene(radarCanvas, radarPills, games);
            } catch (error) {
                console.warn('Radar unavailable', error);
                radarCanvas.textContent = '3D preview unavailable. Browse your games below.';
            }
        } else if (typeof initCollectionCore === 'function') {
            initCollectionCore(games);
        }
    }

    // ── 4. URL State Sync (history.pushState) ──
    function readUrlState() {
        const params = new URLSearchParams(window.location.search);
        const filterParam = params.get('filter') || params.get('status') || 'all';
        const searchParam = params.get('q') || '';
        const sortParam = params.get('sort') || 'recently_played';

        currentFilter.type = filterParam;
        currentFilter.searchQuery = searchParam;
        for (const [key, select] of Object.entries(filterFields)) {
            const value = (params.get(key) || '').toLowerCase();
            const match = Array.from(select.options).find(option => option.value.toLowerCase() === value);
            currentFilter[key] = select.value = match?.value || '';
        }
        currentFilter.sort = sortParam;

        if (searchInput) searchInput.value = searchParam;
        if (sortSelect) sortSelect.value = sortParam;
        updateFilterButtonIndicator();
        updateActiveSidebarVisual(filterParam);
    }

    function setUrlState(filterType, isReplace = false) {
        currentFilter.type = filterType;
        const url = new URL(window.location.href);
        if (filterType === 'all') {
            url.searchParams.delete('filter');
            url.searchParams.delete('status');
        } else if (['playing', 'not_started', 'completed'].includes(filterType)) {
            url.searchParams.delete('filter');
            url.searchParams.set('status', filterType);
        } else {
            url.searchParams.delete('status');
            url.searchParams.set('filter', filterType);
        }

        if (isReplace) {
            window.history.replaceState({}, '', url);
        } else {
            window.history.pushState({}, '', url);
        }

        updateActiveSidebarVisual(filterType);
        syncRadarWithFilter(filterType);
        applyFilters();
    }

    function updateActiveSidebarVisual(filterType) {
        sidebarItems.forEach(item => {
            item.classList.toggle('active', item.dataset.filter === filterType);
        });

        const titleMap = {
            'all': 'All games',
            'favorites': 'Favorites',
            'collections': 'Collections',
            'playing': 'Currently Playing',
            'backlog': 'Backlog',
            'completed': 'Completed',
            'bookmarked': 'Bookmarked'
        };
        const title = titleMap[filterType] || 'All games';
        if (catalogTitle) catalogTitle.textContent = title;
        if (breadcrumbCurrent) breadcrumbCurrent.textContent = title;
    }

    // Keep the 3D Collection Core in sync with the active sidebar view
    // (Collections shows genre bundles, so the radar keeps orbiting everything there;
    //  the radar's internal name for the favorites filter is 'favorited')
    function syncRadarWithFilter(filterType) {
        if (typeof window.setRadarFilter === 'function') {
            const radarFilter = filterType === 'collections' ? 'all'
                : filterType === 'favorites' ? 'favorited'
                : filterType;
            window.setRadarFilter(radarFilter);
        }
    }

    // Listen for browser Back/Forward buttons
    window.addEventListener('popstate', () => {
        readUrlState();
        syncRadarWithFilter(currentFilter.type);
        applyFilters();
    });

    // ── 5. Filtering & Sorting Engine ──
    function applyFilters() {
        if (!catalogReady) {
            gamesContainer.classList.toggle('loading-list', currentFilter.viewMode === 'list');
            return;
        }
        let results = [...allGames];

        // 1. Sidebar Category Filter
        switch (currentFilter.type) {
            case 'favorites':
                results = results.filter(g => Boolean(g.is_favorited));
                break;
            case 'playing':
                results = results.filter(g => (g.play_status || '').toLowerCase() === 'playing');
                break;
            case 'backlog':
            case 'play_later':
                results = results.filter(g => {
                    const st = (g.play_status || '').toLowerCase();
                    return st === 'play_later' || st === 'backlog';
                });
                break;
            case 'completed':
                results = results.filter(g => (g.play_status || '').toLowerCase() === 'completed');
                break;
            case 'bookmarked':
                results = results.filter(g => Boolean(g.is_bookmarked));
                break;
            default:
                break;
        }

        // 2. Genre Filter (from Popover / URL)
        if (currentFilter.genre) {
            results = results.filter(g => {
                const genres = Array.isArray(g.genres)
                    ? g.genres.map(x => (typeof x === 'object' ? x.genre_name || x.name : x).toLowerCase())
                    : [];
                return genres.includes(currentFilter.genre.toLowerCase());
            });
        }

        // 3. Platform Filter (from Popover / URL)
        if (currentFilter.platform) {
            const pTarget = currentFilter.platform.toLowerCase();
            results = results.filter(g => {
                const platforms = Array.isArray(g.platforms)
                    ? g.platforms.map(x => (typeof x === 'object' ? x.platform_name || x.name : x).toLowerCase())
                    : [];
                return platforms.includes(pTarget);
            });
        }

        if (currentFilter.minRating) {
            results = results.filter(game => Number(game.rating) >= Number(currentFilter.minRating));
        }
        if (currentFilter.year) {
            results = results.filter(game => releaseYear(game) === currentFilter.year);
        }

        const query = currentFilter.searchQuery.trim();
        if (query) results = window.GameCatalog.search(results, query);

        // 5. Sorting
        switch (currentFilter.sort) {
            case 'rating':
                results.sort((a, b) => (Number(b.rating) || 0) - (Number(a.rating) || 0));
                break;
            case 'az':
                results.sort((a, b) => (a.name || a.game_name || '').localeCompare(b.name || b.game_name || ''));
                break;
            case 'release_date':
                results.sort((a, b) => new Date(b.release_date || 0) - new Date(a.release_date || 0));
                break;
            case 'recently_played':
            default:
                if (query) break;
                // No last_played column exists — newest added (highest game_id) first
                results.sort((a, b) => (b.id || b.game_id || 0) - (a.id || a.game_id || 0));
                break;
        }

        if (catalogCount) catalogCount.textContent = results.length;
        filterDone.textContent = 'Show ' + results.length + (results.length === 1 ? ' game' : ' games');
        renderCatalog(results);
    }

    // ── 6. Render (Grid / Genre Bundles / List) ──
    let pageObserver;
    let renderKey;
    let rendered = 0;
    function renderCatalog(games) {
        pageObserver?.disconnect();
        const key = JSON.stringify(currentFilter);
        const initial = key === renderKey ? Math.max(24, rendered) : 24;
        renderKey = key;
        rendered = 0;
        if (!gamesContainer) return;
        gamesContainer.innerHTML = '';

        if (games.length === 0) {
            const filtered = activeFilterCount() > 0 || currentFilter.searchQuery.trim();
            const empty = document.createElement('div');
            empty.className = 'catalog-empty-state';
            empty.setAttribute('role', 'status');
            const message = document.createElement('p');
            message.textContent = filtered ? 'No games match your search or filters.' : 'No games in this view yet.';
            empty.append(message);
            if (filtered || currentFilter.type !== 'all') {
                const button = document.createElement('button');
                button.className = 'catalog-btn';
                button.textContent = filtered ? 'Clear search and filters' : 'Browse all games';
                button.onclick = () => filtered ? resetFilters(true) : setUrlState('all');
                empty.append(button);
            }
            gamesContainer.append(empty);
            return;
        }

        const listMode = currentFilter.viewMode === 'list';
        const grouped = !listMode && currentFilter.type === 'collections';
        const groups = new Map();
        if (grouped) {
            for (const game of games) {
                const name = gameGenres(game, 1, ',');
                if (!groups.has(name)) groups.set(name, []);
                groups.get(name).push(game);
            }
            games = [...groups.values()].sort((a, b) => b.length - a.length).flat();
        }
        const wrap = document.createElement('div');
        wrap.className = grouped ? 'genre-bundles-wrap' : listMode ? 'compact-list-view' : 'wide-cards-grid';
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'catalog-btn';
        more.style.margin = '24px auto';
        more.textContent = 'Load more games';
        gamesContainer.append(wrap, more);
        let target = wrap;
        let lastGroup;
        function append(count) {
            if (!more.isConnected) return;
            const end = Math.min(rendered + count, games.length);
            for (; rendered < end; rendered++) {
                const game = games[rendered];
                if (grouped) {
                    const genre = gameGenres(game, 1, ',');
                    if (genre !== lastGroup) {
                        lastGroup = genre;
                        target = createBundle(wrap, genre, groups.get(genre));
                    }
                }
                target.appendChild(listMode ? buildListRow(game) : buildWideCard(game));
            }
            if (rendered >= games.length) {
                pageObserver?.disconnect();
                more.remove();
            }
        }
        more.addEventListener('click', () => append(24));
        append(initial);
        if (more.isConnected && 'IntersectionObserver' in window) {
            pageObserver = new IntersectionObserver(entries => {
                if (entries.some(entry => entry.isIntersecting)) append(24);
            }, { rootMargin: '320px' });
            pageObserver.observe(more);
        }
    }

    // Shared status label mapping for cards & list rows.
    // "Backlog" is reserved for play_later games; not_started shows as "Not Started".
    function statusLabel(rawStatus) {
        const map = {
            'playing': 'Playing',
            'not_started': 'Not Started',
            'play_later': 'Backlog',
            'backlog': 'Backlog',
            'completed': 'Completed',
            'wont_play': "Won't Play"
        };
        return map[rawStatus] || 'Not Started';
    }

    // Pill color grouping per raw status (play_later / backlog keeps its own amber dot)
    function displayStatus(game) {
        return GameCatalog.statusValue(game.play_status);
    }

    function gameGenres(game, max, joiner) {
        if (Array.isArray(game.genres) && game.genres.length > 0) {
            return game.genres.map(g => (typeof g === 'object' ? g.genre_name || g.name : g)).slice(0, max).join(joiner);
        }
        return 'Uncategorized';
    }

    function starScore(game) {
        return GameCatalog.ratingLabel(game);
    }

    // 6A. Wide Card factory (used by grid view and genre bundles)
    function buildWideCard(game) {
        const card = document.createElement('div');
        card.className = 'wide-game-card';
        card.dataset.gameId = game.id || game.game_id;

        const rawCover = game.cover_image || 'static/images/card-placeholder.svg';
        const coverUrl = typeof getImageUrl === 'function' ? getImageUrl(rawCover, true) : rawCover;
        const rawStatus = displayStatus(game);
        const subtitle = game.description ? game.description.slice(0, 48) + '...' : 'Curated archive entry';
        const isFav = Boolean(game.is_favorited);

        card.innerHTML = `
            <img class="wide-card-bg" src="${escHtml(coverUrl)}" alt="${escHtml(game.name || game.game_name)}" loading="lazy" decoding="async">
            <div class="wide-card-gradient"></div>
            <div class="wide-card-overlay">
                <div class="wide-card-top">
                    <span class="wide-status-pill status-${rawStatus}">
                        <span class="pill-dot"></span>
                        ${statusLabel(rawStatus)}
                    </span>
                    <button class="wide-card-fav-btn ${isFav ? 'active' : ''}" title="Favorite" data-id="${game.id || game.game_id}" aria-label="Toggle Favorite">
                        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path>
                        </svg>
                    </button>
                </div>
                <div class="wide-card-bottom">
                    <h3 class="wide-card-title">${escHtml(game.name || game.game_name)}</h3>
                    <p class="wide-card-subtitle">${escHtml(subtitle)}</p>
                    <div class="wide-card-footer">
                        <span class="catalog-price">${GameCatalog.priceLabel(game)}</span>
                        <span class="wide-card-genre">${escHtml(gameGenres(game, 2, ' · '))}</span>
                        <span class="wide-card-rating">
                            <svg viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                            ${starScore(game)}
                        </span>
                    </div>
                </div>
            </div>
        `;

        attachImageFallback(card.querySelector('.wide-card-bg'));
        wireFavoriteButton(card.querySelector('.wide-card-fav-btn'), game);
        card.addEventListener('click', () => openDetail(card, game));
        return card;
    }

    // Favorite toggle: optimistic UI → visitor localStorage (and Supabase PATCH if admin)
    function wireFavoriteButton(favBtn, game) {
        if (!favBtn) return;
        favBtn.addEventListener('click', async (e) => {
            e.stopPropagation();
            const newFav = !game.is_favorited;
            game.is_favorited = newFav;
            favBtn.classList.toggle('active', newFav);
            updateStatistics(allGames);

            if (typeof window.showToast === 'function') {
                window.showToast(newFav ? 'Added to your favorites ⭐' : 'Removed from favorites', newFav ? 'favorite' : 'info');
            }

            const gid = game.id || game.game_id;
            if (typeof saveVisitorPreference === 'function') {
                saveVisitorPreference('favorites', gid, newFav);
            }

            // Sync to remote database only if currently logged in as admin
            if (typeof isAdmin === 'function' && isAdmin()) {
                try {
                    await apiPatch(`/games/${gid}/status`, { is_favorited: newFav });
                } catch (err) {
                    console.error('Failed to sync favorite to server:', err);
                }
            }
        });
    }

    function openDetail(element, game) {
        if (typeof openGameDetail === 'function') {
            openGameDetail(element, game);
        } else {
            window.location.href = `library.html?game=${game.id || game.game_id}`;
        }
    }

    // 6B. Grid View (16:9 Widescreen Cards)
    function createBundle(wrap, genre, bundleGames) {
        const bundle = document.createElement('div');
        bundle.className = 'genre-bundle';

        const header = document.createElement('div');
        header.className = 'genre-bundle-header';
        header.innerHTML = `
            <span class="genre-bundle-diamond">◈</span>
            <h3 class="genre-bundle-name">${escHtml(genre)}</h3>
            <span class="genre-bundle-count">${bundleGames.length} game${bundleGames.length === 1 ? '' : 's'}</span>
        `;
        bundle.appendChild(header);

        const grid = document.createElement('div');
        grid.className = 'wide-cards-grid bundle-grid';

        bundle.appendChild(grid);

        wrap.appendChild(bundle);
        return grid;
    }

    function buildListRow(game) {
        const row = document.createElement('div');
        row.className = 'list-row-item';
        row.dataset.gameId = game.id || game.game_id;

        const rawCover = game.cover_image || 'static/images/card-placeholder.svg';
        const coverUrl = typeof getImageUrl === 'function' ? getImageUrl(rawCover, true) : rawCover;
        const rawStatus = displayStatus(game);

        row.innerHTML = `
            <img class="list-thumb" src="${escHtml(coverUrl)}" alt="${escHtml(game.name || game.game_name)}" loading="lazy">
            <span class="list-title">${escHtml(game.name || game.game_name)}<span class="catalog-price">${GameCatalog.priceLabel(game)}</span></span>
            <span class="list-meta">${escHtml(gameGenres(game, 2, ', '))}</span>
            <span class="list-meta wide-status-pill status-${rawStatus}" style="font-size: 0.7rem; padding: 2px 8px;">
                ${statusLabel(rawStatus)}
            </span>
            <span class="wide-card-rating" style="font-size: 0.82rem;">★ ${starScore(game)}</span>
            <button class="wide-card-fav-btn ${game.is_favorited ? 'active' : ''}" style="width: 28px; height: 28px;" aria-label="Toggle Favorite">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
            </button>
        `;

        attachImageFallback(row.querySelector('.list-thumb'));
        wireFavoriteButton(row.querySelector('.wide-card-fav-btn'), game);
        row.addEventListener('click', () => openDetail(row, game));
        return row;
    }

    // ── 7. Sidebar Click Handlers ──
    sidebarItems.forEach(item => {
        item.addEventListener('click', () => {
            closeMobileSidebar();
            setUrlState(item.dataset.filter);
        });
    });

    // ── 8. Search Input Handling (+ live suggestions on name / genre / platform) ──
    const suggestionsBox = document.getElementById('topbarSuggestions');
    const topbarSearchBox = document.getElementById('topbarSearchBox');
    let currentSuggestionMatches = [];
    let selectedSuggestionIndex = -1;

    function hideSearchSuggestions() {
        if (suggestionsBox) suggestionsBox.classList.add('hidden');
        selectedSuggestionIndex = -1;
    }

    function updateSuggestionHighlight() {
        if (!suggestionsBox) return;
        const items = suggestionsBox.querySelectorAll('.spotlight-result-item');
        items.forEach((item, idx) => {
            item.classList.toggle('selected', idx === selectedSuggestionIndex);
        });
    }

    function renderSearchSuggestions(rawQuery) {
        if (!suggestionsBox) return;
        const q = (rawQuery || '').trim().toLowerCase();
        if (!q) {
            hideSearchSuggestions();
            return;
        }

        const matches = window.GameCatalog.search(allGames, q).slice(0, 6);

        currentSuggestionMatches = matches;
        selectedSuggestionIndex = -1;
        suggestionsBox.innerHTML = '';

        if (matches.length === 0) {
            suggestionsBox.innerHTML = '<div class="spotlight-result-item" style="justify-content:center; color:var(--gv-text-muted); cursor:default;">No matching worlds found.</div>';
        } else {
            matches.forEach((game, idx) => {
                const item = document.createElement('div');
                item.className = 'spotlight-result-item';
                const gameName = game.name || game.game_name || 'Untitled';
                const rawCover = game.cover_image;
                const coverUrl = typeof getImageUrl === 'function' ? getImageUrl(rawCover) : rawCover;
                const playStatus = (game.play_status || 'not_started').replace('_', ' ').toUpperCase();

                const fallbackPoster = '<div class="spotlight-item-poster" style="display:flex;align-items:center;justify-content:center;color:#fbbf24;"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4M15 11h.01M18 13h.01"/></svg></div>';
                const poster = coverUrl
                    ? `<img class="spotlight-item-poster" src="${escHtml(coverUrl)}" alt="${escHtml(gameName)}" loading="lazy" decoding="async">`
                    : fallbackPoster;

                item.innerHTML = `
                    ${poster}
                    <div class="spotlight-item-info">
                        <span class="spotlight-item-title">${escHtml(gameName)}</span>
                        <span class="spotlight-item-meta">${escHtml(gameGenres(game, 2, ', '))} · <span style="color:#ffb074">${playStatus}</span></span>
                    </div>
                    <span style="color:rgba(254,215,170,0.45); font-size:0.8rem;" title="Press Enter to open">↵</span>
                `;

                const posterImg = item.querySelector('img.spotlight-item-poster');
                if (posterImg) {
                    posterImg.addEventListener('error', function () {
                        if (!this.dataset.retry && !this.src.includes('/images/cards/') && this.src.endsWith('.webp')) {
                            this.dataset.retry = '1';
                            this.src = this.src.replace(/\.webp$/, '.jpg');
                        } else {
                            this.outerHTML = fallbackPoster;
                        }
                    });
                }

                item.addEventListener('mouseenter', () => {
                    selectedSuggestionIndex = idx;
                    updateSuggestionHighlight();
                });

                item.addEventListener('click', () => {
                    hideSearchSuggestions();
                    openDetail(item, game);
                });
                suggestionsBox.appendChild(item);
            });
        }
        suggestionsBox.classList.remove('hidden');
    }

    if (searchInput) {
        searchInput.addEventListener('input', (e) => {
            currentFilter.searchQuery = e.target.value;
            const url = new URL(window.location.href);
            if (currentFilter.searchQuery.trim()) {
                url.searchParams.set('q', currentFilter.searchQuery.trim());
            } else {
                url.searchParams.delete('q');
            }
            window.history.replaceState({}, '', url);
            applyFilters();
            renderSearchSuggestions(e.target.value);
        });
        searchInput.addEventListener('focus', () => renderSearchSuggestions(searchInput.value));

        // Keyboard navigation and Enter key handling for search input
        searchInput.addEventListener('keydown', (e) => {
            const isSuggestionsVisible = suggestionsBox && !suggestionsBox.classList.contains('hidden') && currentSuggestionMatches.length > 0;

            if (e.key === 'ArrowDown' && isSuggestionsVisible) {
                e.preventDefault();
                selectedSuggestionIndex = (selectedSuggestionIndex + 1) % currentSuggestionMatches.length;
                updateSuggestionHighlight();
            } else if (e.key === 'ArrowUp' && isSuggestionsVisible) {
                e.preventDefault();
                selectedSuggestionIndex = (selectedSuggestionIndex - 1 + currentSuggestionMatches.length) % currentSuggestionMatches.length;
                updateSuggestionHighlight();
            } else if (e.key === 'Enter') {
                e.preventDefault();
                hideSearchSuggestions();

                // If user navigated suggestions with arrows, open that specific game card
                if (isSuggestionsVisible && selectedSuggestionIndex >= 0 && currentSuggestionMatches[selectedSuggestionIndex]) {
                    const targetGame = currentSuggestionMatches[selectedSuggestionIndex];
                    openDetail(null, targetGame);
                } else {
                    // Filter the cards down below and smoothly scroll to the game cards grid
                    currentFilter.searchQuery = searchInput.value;
                    applyFilters();
                    searchInput.blur();
                    if (gamesContainer) {
                        gamesContainer.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                }
            } else if (e.key === 'Escape') {
                hideSearchSuggestions();
            }
        });
    }

    // Close suggestions when clicking anywhere outside the search box
    document.addEventListener('click', (e) => {
        if (topbarSearchBox && !topbarSearchBox.contains(e.target)) {
            hideSearchSuggestions();
        }
    });

    // ── 9. Sort Dropdown Handling ──
    if (sortSelect) {
        sortSelect.addEventListener('change', (e) => {
            currentFilter.sort = e.target.value;
            const url = new URL(window.location.href);
            if (currentFilter.sort && currentFilter.sort !== 'recently_played') {
                url.searchParams.set('sort', currentFilter.sort);
            } else {
                url.searchParams.delete('sort');
            }
            window.history.replaceState({}, '', url);
            applyFilters();
        });
    }

    // ── 10. View Mode Switcher ──
    if (viewGridBtn && viewListBtn) {
        viewGridBtn.addEventListener('click', () => {
            currentFilter.viewMode = 'grid';
            viewGridBtn.classList.add('active');
            viewListBtn.classList.remove('active');
            applyFilters();
        });
        viewListBtn.addEventListener('click', () => {
            currentFilter.viewMode = 'list';
            viewListBtn.classList.add('active');
            viewGridBtn.classList.remove('active');
            applyFilters();
        });
    }

    const filterFields = {
        genre: document.getElementById('filterGenre'),
        platform: document.getElementById('filterPlatform'),
        minRating: document.getElementById('filterRating'),
        year: document.getElementById('filterYear')
    };
    const filterDone = document.getElementById('filterDone');

    function releaseYear(game) {
        return String(game.release_date || '').match(/^\d{4}/)?.[0];
    }

    function populateFilterOptions(games) {
        function populate(select, values) {
            select.length = 1;
            for (const value of values) select.add(new Option(value, value));
        }
        for (const key of ['genre', 'platform']) {
            const values = games.flatMap(game => game[key + 's'] || [])
                .map(item => item[key + '_name'] || item.name || item);
            populate(filterFields[key], [...new Set(values.filter(Boolean))].sort());
        }
        const years = new Set(games.map(releaseYear).filter(Boolean));
        populate(filterFields.year, [...years].sort().reverse());
        const rating = filterFields.minRating;
        rating.length = 1;
        for (let score = 10; score >= 1; score -= 0.5) {
            rating.add(new Option(score + ' / 10', String(score)));
        }
    }

    function activeFilterCount() {
        return Object.keys(filterFields).filter(key => currentFilter[key]).length;
    }

    function updateFilterButtonIndicator() {
        const count = activeFilterCount();
        const label = count ? 'Filters (' + count + ')' : 'Filters';
        filterBtn.querySelector('span').textContent = label;
        filterBtn.setAttribute('aria-label', label);
        filterBtn.classList.toggle('has-filters', count > 0);
    }

    function commitFilters(clearSearch = false) {
        const url = new URL(location.href);
        for (const [key, select] of Object.entries(filterFields)) {
            currentFilter[key] = select.value;
            if (select.value) url.searchParams.set(key, select.value);
            else url.searchParams.delete(key);
        }
        if (clearSearch) {
            currentFilter.searchQuery = searchInput.value = '';
            hideSearchSuggestions();
            url.searchParams.delete('q');
        }
        history.replaceState(history.state, '', url);
        updateFilterButtonIndicator();
        applyFilters();
    }

    function resetFilters(clearSearch = false) {
        for (const field of Object.values(filterFields)) field.value = '';
        commitFilters(clearSearch);
    }

    function toggleFilters(open) {
        filterPopover.classList.toggle('hidden', !open);
        filterBtn.classList.toggle('active', open);
        filterBtn.setAttribute('aria-expanded', String(open));
    }

    filterPopover.addEventListener('change', () => commitFilters());
    document.getElementById('resetPopoverFiltersBtn').onclick = () => resetFilters();
    filterBtn.onclick = () => toggleFilters(filterPopover.classList.contains('hidden'));
    filterDone.onclick = () => {
        toggleFilters(false);
        filterBtn.focus();
    };
    document.addEventListener('click', event => {
        if (!filterPopover.contains(event.target) && !filterBtn.contains(event.target)) toggleFilters(false);
    });

    // ── Mobile 3D Radar Accordion Toggle (<768px, 7.2 C) ──
    const radarMobileToggle = document.getElementById('radarMobileToggle');
    const radarCard = document.getElementById('radarCard');
    if (radarMobileToggle && radarCard) {
        radarMobileToggle.addEventListener('click', () => {
            const isExpanded = radarCard.classList.toggle('expanded');
            radarMobileToggle.classList.toggle('expanded', isExpanded);
            radarMobileToggle.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
            const toggleText = radarMobileToggle.querySelector('.radar-toggle-text');
            if (toggleText) {
                toggleText.textContent = isExpanded ? 'Tap to collapse' : 'Tap to view';
            }
            if (isExpanded) {
                setTimeout(() => {
                    window.dispatchEvent(new Event('resize'));
                }, 60);
            }
        });
    }

    // ── 12. About / Avatar / Profile Buttons ──
    function openProfileUI(e) {
        if (e && typeof e.stopPropagation === 'function') e.stopPropagation();
        if (typeof isLoggedIn === 'function' && isLoggedIn()) {
            if (typeof openUserProfileModal === 'function') {
                openUserProfileModal();
                return;
            }
        }
        if (typeof openLoginModal === 'function') {
            openLoginModal();
        }
    }

    if (aboutBtn) {
        aboutBtn.addEventListener('click', () => {
            closeMobileSidebar();
            const aboutModal = document.getElementById('aboutModal');
            if (aboutModal) {
                aboutModal.classList.remove('hidden');
                if (typeof lockBodyScroll === 'function') lockBodyScroll();
                const inner = aboutModal.querySelector('.about-modal-inner');
                if (inner) inner.scrollTop = 0;
            }
        });
    }

    if (loginBtn) {
        loginBtn.addEventListener('click', openProfileUI);
    }

    // Profile icon inside the game detail modal navbar — same behavior as the topbar avatar
    const modalNavProfile = document.getElementById('modalNavProfile');
    if (modalNavProfile) {
        modalNavProfile.addEventListener('click', openProfileUI);
    }

    // ── 13. Sidebar Collapse / Expand (Desktop Rail) ──
    const collapseToggle = document.getElementById('sidebarCollapseToggle');

    // Update tooltips and accessibility attributes
    function updateSidebarTooltips() {
        const isCollapsed = dashboardSidebar && dashboardSidebar.classList.contains('collapsed');
        document.querySelectorAll('.sidebar-nav-item').forEach(item => {
            const labelEl = item.querySelector('.sidebar-nav-left > span:last-child');
            if (labelEl && labelEl.textContent.trim()) {
                const labelText = labelEl.textContent.trim();
                item.setAttribute('data-tooltip', labelText);
                if (isCollapsed) {
                    item.setAttribute('title', labelText);
                } else {
                    item.removeAttribute('title');
                }
            }
        });
        if (collapseToggle) {
            collapseToggle.setAttribute('title', isCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
            collapseToggle.setAttribute('aria-label', isCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
        }
    }

    // Restore sidebar state from localStorage (desktop only)
    function restoreSidebarState() {
        if (window.innerWidth <= 1024) return; // Don't apply on mobile
        const saved = localStorage.getItem('gv-sidebar-collapsed');
        if (saved === 'true' && dashboardSidebar) {
            dashboardSidebar.classList.add('collapsed');
        }
        updateSidebarTooltips();
    }
    restoreSidebarState();

    function toggleSidebarCollapse() {
        if (!dashboardSidebar) return;
        const willCollapse = !dashboardSidebar.classList.contains('collapsed');
        dashboardSidebar.classList.toggle('collapsed', willCollapse);
        localStorage.setItem('gv-sidebar-collapsed', willCollapse ? 'true' : 'false');
        updateSidebarTooltips();

        // Animate canvas dimensions smoothly across the 360ms transition
        const startTime = performance.now();
        const duration = 380;
        function stepResize(now) {
            window.dispatchEvent(new Event('resize'));
            if (now - startTime < duration) {
                requestAnimationFrame(stepResize);
            }
        }
        requestAnimationFrame(stepResize);
    }

    if (collapseToggle) {
        collapseToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            toggleSidebarCollapse();
        });
    }

    // ── 14. Mobile Sidebar Toggle ──
    function closeMobileSidebar() {
        if (dashboardSidebar) dashboardSidebar.classList.remove('mobile-open');
        if (sidebarBackdrop) sidebarBackdrop.classList.remove('visible');
    }

    if (sidebarToggle && dashboardSidebar) {
        sidebarToggle.addEventListener('click', (e) => {
            e.stopPropagation();
            const willOpen = !dashboardSidebar.classList.contains('mobile-open');
            dashboardSidebar.classList.toggle('mobile-open', willOpen);
            if (sidebarBackdrop) sidebarBackdrop.classList.toggle('visible', willOpen);
        });
    }
    if (sidebarBackdrop) {
        sidebarBackdrop.addEventListener('click', closeMobileSidebar);
    }

    // Reset collapsed state on resize to mobile (avoid stuck collapsed state on mobile)
    let lastInnerWidth = window.innerWidth;
    window.addEventListener('resize', () => {
        if (window.innerWidth <= 1024 && lastInnerWidth > 1024) {
            // Entered mobile: sidebar is an overlay drawer, no collapsed rail
        } else if (window.innerWidth > 1024 && lastInnerWidth <= 1024) {
            // Entered desktop: restore collapsed state
            restoreSidebarState();
        }
        lastInnerWidth = window.innerWidth;
    });

    // ── 15. Keyboard Shortcuts ──
    // Ctrl/Cmd+K opens the shared spotlight search (search.js owns the overlay;
    // it also serves the game detail modal navbar). Escape still closes the
    // filter popover and the mobile sidebar.
    document.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
            e.preventDefault();
            if (typeof window.openSpotlightSearch === 'function') {
                window.openSpotlightSearch();
            } else if (searchInput) {
                searchInput.focus();
            }
        } else if (e.key === 'Escape') {
            hideSearchSuggestions();
            if (filterPopover && !filterPopover.classList.contains('hidden')) {
                toggleFilters(false);
                filterBtn.focus();
            }
            closeMobileSidebar();
        }
    });

    // Start loading
    loadLibrary();
});
