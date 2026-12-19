// Run with node --test tests/library-sync.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const source = readFileSync(require.resolve('../public/js/api.js'), 'utf8');

function storage() {
    return {
        getItem(k) { return this[k] ?? null; },
        setItem(k, v) { this[k] = v; },
        removeItem(k) { delete this[k]; }
    };
}

function client(fetch, localStorage = storage(), sub = randomUUID()) {
    const sessionStorage = storage();
    const login = id => {
        sessionStorage.gv_login_time = String(Date.now());
        sessionStorage.gv_access_token = 'fixture.' +
            Buffer.from(JSON.stringify({ sub: id })).toString('base64url') + '.fixture';
    };
    login(sub);
    const window = { location: { protocol: 'https:', origin: 'https://fixture.invalid' },
        addEventListener(name, handler) { this[name] = handler; } };
    vm.runInNewContext(source, { window, localStorage, sessionStorage, fetch, atob, AbortSignal,
        navigator: {}, setTimeout: () => 1, console: { warn() {} } });
    return { ...window, window, login, localStorage, sub };
}

const saved = () => Response.json({ success: true, entry: { game_id: 1 } });

test('repeated saves share the same in-flight write', async () => {
    const gate = Promise.withResolvers();
    let calls = 0;
    const app = client(() => {
        calls++;
        return gate.promise;
    });
    const first = app.saveVisitorPreference('bookmarks', 1, true);
    const second = app.saveVisitorPreference('bookmarks', 1, true);
    gate.resolve(saved());
    await Promise.all([first, second]);
    assert.equal(calls, 1);
});

test('a permanently rejected save is not replayed after reconnect', async () => {
    let calls = 0;
    const app = client(() => {
        calls++;
        return Response.json({detail:'Invalid status'}, {status:422});
    });
    await app.saveVisitorPreference('statuses', 1, 'invalid');
    app.online();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls, 1);
    assert.equal(Object.keys(app.localStorage).some(k=>k.startsWith('gv_pending_')), false);
});

test('an offline reload shows pending changes only for their owner', async () => {
    const unavailable = () => { throw new TypeError('offline'); };
    const first = client(unavailable);
    await first.saveVisitorPreference('statuses', 1, 'play_later');
    const next = client(unavailable, first.localStorage, first.sub);
    const games = [{id:1}];
    await next.applyVisitorPreferences(games);
    assert.equal(games[0].play_status, 'play_later');
    next.login(randomUUID());
    await next.applyVisitorPreferences(games);
    assert.equal(games[0].play_status, 'not_started');
});

test('a late read keeps the latest edit and loads other server fields', async () => {
    const read = Promise.withResolvers();
    const app = client((url, opts) => opts.method === 'PUT' ? saved() : read.promise);
    const games = [{ id: 1 }, { id: 2 }];
    const loading = app.applyVisitorPreferences(games);
    await app.saveVisitorPreference('statuses', 1, 'play_later');
    read.resolve(Response.json({ games: [
        { game_id: 1, status: 'playing', is_favorite: true }, { game_id: 2, rating: 9 }
    ] }));
    await loading;
    assert.equal(games[0].play_status, 'play_later');
    assert.equal(games[0].is_favorited, true);
    assert.equal(games[1].personal_rating, 9);
});

test('rapid updates serialize and keep explicit false values', async () => {
    const first = Promise.withResolvers();
    const writes = [];
    const app = client((url, opts) => {
        writes.push(JSON.parse(opts.body));
        return writes.length === 1 ? first.promise : saved();
    });
    const saving = app.saveVisitorPreference('favorites', 1, true);
    app.saveVisitorPreference('favorites', 1, false);
    app.saveVisitorPreference('statuses', 1, 'play_later');
    assert.equal(writes.length, 1);
    first.resolve(saved());
    await saving;
    assert.deepEqual(writes[1], { is_favorite: false, status: 'play_later' });
});

test('offline writes survive a reload and retry only for the same account', async () => {
    const app = client(() => { throw Error('offline'); });
    await app.saveVisitorPreference('bookmarks', 1, true);
    const writes = [];
    const next = client((url, opts) => {
        writes.push(JSON.parse(opts.body));
        return saved();
    }, app.localStorage);
    next.online();
    assert.equal(writes.length, 0);
    next.login(app.sub);
    next.online();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(writes, [{ is_bookmarked: true }]);
    assert.equal(Object.keys(app.localStorage).some(k => k.startsWith('gv_pending_')), false);
});

test('a response from the previous account cannot populate the new cache', async () => {
    const read = Promise.withResolvers();
    const app = client(() => read.promise);
    const games = [{ id: 1 }];
    const loading = app.applyVisitorPreferences(games);
    app.login(randomUUID());
    read.resolve(Response.json({ games: [{ game_id: 1, status: 'completed' }] }));
    await loading;
    assert.equal(games[0].play_status, 'not_started');
    assert.equal(app.getVisitorPreferences().statuses[1], undefined);
});

test('simultaneous reads share a request and retry one transient error', async () => {
    let count = 0;
    const app = client(() => ++count === 1 ? new Response(null, { status: 503 })
        : Response.json({ games: [{ game_id: 1, status: 'backlog' }] }));
    const a = [{ id: 1 }], b = [{ id: 1 }];
    await Promise.all([app.applyVisitorPreferences(a), app.applyVisitorPreferences(b)]);
    assert.equal(count, 2);
    assert.equal(a[0].play_status, 'backlog');
    assert.equal(b[0].play_status, 'backlog');
});

test('expired access token refreshes once before retrying the same account', async () => {
    let count = 0;
    const app = client((url, opts) => {
        count++;
        return opts.headers.Authorization.endsWith('.new') ? saved() : new Response(null, { status: 401 });
    });
    const payload = Buffer.from(JSON.stringify({ sub: app.sub })).toString('base64url');
    app.window.supabaseClient = { auth: { refreshSession: async () => ({
        data: { session: { access_token: 'fixture.' + payload + '.new' } }
    }) } };
    await app.saveVisitorPreference('bookmarks', 1, true);
    assert.equal(count, 2);
    assert.equal(Object.keys(app.localStorage).some(k => k.startsWith('gv_pending_')), false);
});
