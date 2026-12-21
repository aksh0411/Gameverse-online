const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const script = name => readFileSync(require.resolve('../public/js/' + name + '.js'), 'utf8');

for (const [role, hours] of [['admin', 2], ['user', 5]]) {
    test(role + ' deadline is absolute across refreshes and scoped to the tab', () => {
        let now = 1000;
        const storage = values => ({ getItem: key => values[key] ?? null });
        const values = {gv_role:role, gv_login_time: String(now), gv_access_token: 'original'};
        const open = tab => {
            const app = { sessionStorage: storage(tab), localStorage: storage({
                gv_remember_me:'true', gv_access_token:'obsolete', admin_token:'obsolete'
            }), window: {location:{protocol:'https:'}, addEventListener(){}}, Date:{now:()=>now} };
            vm.runInNewContext(script('api'), app);
            return app;
        };
        const session = open(values);
        assert.equal(session.getAuthToken(), 'original');
        now += hours * 3600000 - 1;
        values.gv_access_token = 'refreshed';
        assert.equal(open(values).getAuthToken(), 'refreshed');
        assert.equal(open({}).getAuthToken(), null);
        now++;
        assert.equal(session.getAuthToken(), null);
        assert.equal(open(values).getAuthToken(), null);
    });
}

test('search ranks titles and handles accents, transpositions and partial terms', () => {
    const window = {};
    vm.runInNewContext(script('catalog'), {window});
    const {search} = window.GameCatalog;
    const games = [{name:'Other',description:'Elden Ring'}, {name:'Elden Ring'}, {name:'Ragnarök',genres:['Adventure']}];
    for (const term of ['elden', 'eldne ring', 'elden rng', 'ellden ring', 'elden ring']) {
        assert.equal(search(games,term)[0].name, 'Elden Ring');
    }
    assert.equal(search(games, 'ragnarok adventure')[0].name, 'Ragnarök');
    assert.equal(search(games, 'xyz123').length, 0);
});

test('catalog and detail records expose the same names and searchable tags', async () => {
    const window = {};
    const rows = [
        {game_id:1, game_name:'One', developer_name:'FromSoftware', publisher_name:'Bandai'},
        {id:2, name:'Two', developer:'FromSoftware', publisher:'Bandai'},
        {id:3, name:'Three', developer:{developer_name:'FromSoftware'}, publisher:{name:'Bandai'}}
    ];
    vm.runInNewContext(script('catalog'), {window, apiGet:async () => rows});
    const {getCatalog, companyName, search} = window.GameCatalog;
    const games = await getCatalog();
    for (const game of games) {
        assert.equal(companyName(game,'developer'), 'FromSoftware');
        assert.equal(companyName(game,'publisher'), 'Bandai');
    }
    assert.equal(search(games,'fromsoftware bandai').length, 3);
    assert.equal(companyName({},'developer'), '');
});

test('ratings use one scale and legacy statuses select the correct controls', () => {
    const window = {};
    vm.runInNewContext(script('catalog'), {window});
    const {statusValue, ratingLabel} = window.GameCatalog;
    assert.equal(statusValue('dropped'), 'wont_play');
    assert.equal(statusValue('backlog'), 'play_later');
    assert.equal(ratingLabel({rating:5}), '5.0/10');
    assert.equal(ratingLabel({rating:'9.5'}), '9.5/10');
    assert.equal(ratingLabel({rating:0}), '0.0/10');
    assert.equal(ratingLabel({rating:null}), 'Unrated');
});

test('recommendations use favorites and backlog without changing catalog order', () => {
    const window = {};
    vm.runInNewContext(script('catalog'), {window});
    const {recommend} = window.GameCatalog;
    for (const pref of [{is_favorited:true}, {play_status:'play_later'}, {play_status:'backlog'}]) {
        const games = [{id:1, genres:['RPG'], ...pref}, {id:2,genres:['Action'],rating:10},
            {id:3,genres:['RPG'],rating:8}];
        assert.equal(recommend(games)[0].id,3);
        assert.equal(recommend(games,games[2]).some(g=>g.id===3),false);
        assert.equal(games[0].id,1);
    }
});
