const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const source = readFileSync(require.resolve('../public/js/search.js'), 'utf8');

function harness() {
    const element = () => ({
        addEventListener(event, fn) { this[event] = fn; },
        querySelector() {}, appendChild(child) { this.last = child; },
        classList: { add() {}, remove() {} }, style: {}, focus() {}
    });
    const searchInput = element(), searchResults = element(), searchOverlay = element();
    const document = { ...element(), createElement: element,
        getElementById: id => ({ searchInput, searchResults, searchOverlay })[id] };
    const calls = [], opened = [];
    let run;
    vm.runInNewContext(source, {
        window: { openGameDetail: (_, game) => opened.push(game.name) },
        document, AbortController, escHtml: String, clearTimeout() {},
        setTimeout(fn) { run = fn; },
        apiGet(url, { signal }) {
            const request = Promise.withResolvers();
            calls.push({ ...request, signal });
            return request.promise;
        }
    });
    document.DOMContentLoaded();
    return { calls, opened, searchResults,
        query(value) { searchInput.value = value; searchInput.input(); if (value) return run(); },
        enter() { searchInput.keydown({ key: 'Enter', preventDefault() {} }); }
    };
}

test('older searches cannot replace the newest result or its server total', async () => {
    const h = harness();
    const old = h.query('earlier'), current = h.query('latest');
    assert.equal(h.calls[0].signal.aborted, true);
    h.calls[1].resolve({ total: 120, games: [{ name: 'latest' }] });
    await current;
    h.calls[0].resolve([{ name: 'earlier' }]);
    await old;
    assert.match(h.searchResults.last.innerHTML, /120/);
    h.enter();
    assert.deepEqual(h.opened, ['latest']);
});

test('clearing input resets keyboard selection', async () => {
    const h = harness(), result = h.query('first');
    h.calls[0].resolve([{ name: 'first' }]);
    await result;
    h.query('');
    h.enter();
    assert.deepEqual(h.opened, []);
});

test('unavailable search is distinct from no matches', async () => {
    const h = harness(), result = h.query('test');
    h.calls[0].reject(new Error('offline'));
    await result;
    assert.match(h.searchResults.textContent, /unavailable/);
});
