// Public metadata stays in memory. User choices are merged into a separate copy.
(() => {
    let catalog;
    function companyName(game, key) {
        const company = game[key];
        const field = key + '_name';
        return (typeof company === 'string' ? company : company?.[field] || company?.name)
            || game[field] || '';
    }

    function statusValue(status) {
        const value = (status || 'not_started').toLowerCase();
        if (value === 'backlog') return 'play_later';
        if (value === 'dropped') return 'wont_play';
        return value;
    }

    function ratingLabel(game) {
        if (game.rating == null || game.rating === '') return 'Unrated';
        const rating = Number(game.rating);
        return Number.isFinite(rating) ? rating.toFixed(1) + '/10' : 'Unrated';
    }

    async function load() {
        const games = [];
        for (let page = 1; ; page++) {
            const result = await apiGet('/games?compact=true&limit=500&page=' + page);
            const rows = result.games || result;
            for (const g of rows) {
                games.push({ ...g, id: g.game_id ?? g.id, name: g.game_name || g.name,
                    developer: g.developer ?? g.developer_name, publisher: g.publisher ?? g.publisher_name,
                    engine: g.game_engine || g.engine });
            }
            if (!rows.length || games.length >= (result.total ?? games.length)) return games;
        }
    }
    function getCatalog() {
        return catalog ??= load().catch(error => { catalog = null; throw error; });
    }

    const normalize = value => String(value || '').normalize('NFKD').toLowerCase()
        .replace(/[\u0300-\u036f'’]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const labels = values => (values || []).filter(Boolean).map(v =>
        typeof v === 'string' ? v : v.genre_name || v.platform_name || v.name).filter(Boolean);
    const index = new WeakMap();
    function fields(game) {
        if (!index.has(game)) {
            const title = normalize(game.game_name || game.name);
            const tags = normalize([...labels(game.genres), ...labels(game.platforms),
                companyName(game, 'developer'), companyName(game, 'publisher')].join(' '));
            index.set(game, { title, words: title.split(' '), tags, text: normalize(game.description) });
        }
        return index.get(game);
    }

    // Allow one insertion, deletion, substitution or adjacent transposition.
    function near(a, b) {
        if (a.length < 3 || b.length < 4 || Math.abs(a.length - b.length) > 1) return false;
        let i = 0;
        while (i < a.length && a[i] === b[i]) i++;
        if (a.length !== b.length) {
            return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i);
        }
        return a.slice(i + 1) === b.slice(i + 1) ||
            (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2));
    }

    function search(games, raw) {
        const q = normalize(raw);
        if (!q) return games.slice();
        const terms = q.split(' ');
        const matches = [];
        for (const game of games) {
            const { title, words, tags, text } = fields(game);
            let score = title === q ? 100 : title.startsWith(q) ? 90 : title.includes(q) ? 80 : 0;
            if (!score) {
                score = 70;
                for (const term of terms) {
                    if (title.includes(term)) continue;
                    if (words.some(word => near(term, word))) score = Math.min(score, 60);
                    else if (tags.includes(term)) score = Math.min(score, 40);
                    else if (text.includes(term)) score = Math.min(score, 20);
                    else { score = 0; break; }
                }
            }
            if (score) matches.push({ game, score, length: title.length });
        }
        return matches.sort((a, b) => b.score - a.score || a.length - b.length).map(m => m.game);
    }

    function recommend(games, current = null, limit = 4) {
        const weights = new Map();
        const candidates = [];
        const id = g => String(g.id ?? g.game_id);
        for (const g of games) {
            const weight = (g.is_favorited ? 3 : 0) + (['play_later', 'backlog'].includes(g.play_status) ? 2 : 0);
            if (weight) for (const tag of labels(g.genres)) weights.set(tag, (weights.get(tag) || 0) + weight);
            if (!current || id(g) !== id(current)) candidates.push(g);
        }
        const genres = new Set(labels(current?.genres));
        const max = Math.max(1, ...weights.values());
        const ranked = candidates.map(game => {
            const tags = labels(game.genres);
            const overlap = tags.filter(tag => genres.has(tag)).length;
            const affinity = tags.reduce((n, tag) => n + (weights.get(tag) || 0) / max, 0);
            const seen = game.is_favorited || ['playing', 'completed', 'play_later', 'backlog'].includes(game.play_status);
            const score = 10 * overlap / Math.max(1, genres.size + tags.length - overlap)
                + 4 * affinity / Math.max(1, tags.length) + Number(game.rating || 0) / 10
                - (seen && weights.size ? 5 : 0);
            return { game, score };
        });
        return ranked.sort((a, b) => b.score - a.score).slice(0, limit).map(r => r.game);
    }

    const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    function priceLabel(game) {
        const price = Number(game.price);
        if (game.is_free_to_play) return price > 0 ? 'Pricing unconfirmed' : 'Free to play';
        if (price > 0) return 'Paid · ' + usd.format(price);
        return 'Price unavailable';
    }

    window.GameCatalog = { getCatalog, search, recommend, priceLabel, companyName, statusValue, ratingLabel };
})();
