const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('the card lookup and shipped artwork match', () => {
    const root = path.join(__dirname, '..', 'public');
    const window = {};
    vm.runInNewContext(fs.readFileSync(path.join(root, 'js/card-art.js'), 'utf8'), { window });
    const files = Object.values(window.gameCardFiles);
    assert.ok(files.length > 0);
    const shipped = fs.readdirSync(path.join(root, 'static/images/cards'))
        .filter(name => /\.(webp|jpe?g|png)$/i.test(name));
    assert.deepEqual(new Set(files), new Set(shipped));
});
