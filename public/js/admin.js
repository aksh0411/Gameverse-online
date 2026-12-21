function initAdminModule() {
    if (window.__gvAdminInitialized) return;
    window.__gvAdminInitialized = true;

    const addGameModal = document.getElementById('addGameModal');
    const addGameFab = document.getElementById('addGameFab');
    const gameModalClose = document.getElementById('gameModalClose');
    const gameModalCancel = document.getElementById('gameModalCancel');
    const gameForm = document.getElementById('gameForm');
    const imagePreview = document.getElementById('imagePreview');
    const coverImageInput = document.getElementById('coverImageInput');
    const price = document.getElementById('f_price');
    const free = document.getElementById('f_is_free_to_play');
    const priceNote = document.getElementById('priceNote');
    let preservePricing = false;

    if (!addGameModal || !addGameFab || !gameForm) return; // Only execute if elements exist

    // ── Lazy-loaded form options (fetched once on first need) ──
    let _formOptionsLoaded = false;
    let _formOptionsPromise = null;
    let _isSubmitting = false;

    async function loadFormOptions() {
        if (_formOptionsLoaded) return;
        if (_formOptionsPromise) return _formOptionsPromise;

        _formOptionsPromise = (async () => {
            try {
                const {developers: devs, publishers: pubs, genres, platforms, modes, stories} =
                    await apiGet('/games/form-options');

                const devSelect = document.getElementById('developerSelect');
                const pubSelect = document.getElementById('publisherSelect');
                devSelect.innerHTML = '<option value="">Select...</option>';
                pubSelect.innerHTML = '<option value="">Select...</option>';
                // escHtml on developer and publisher names to prevent stored XSS
                devs.forEach(d => devSelect.insertAdjacentHTML('beforeend', `<option value="${d.id}">${escHtml(d.name)}</option>`));
                pubs.forEach(p => pubSelect.insertAdjacentHTML('beforeend', `<option value="${p.id}">${escHtml(p.name)}</option>`));

                const makeCheckboxes = (containerId, items, name) => {
                    const container = document.getElementById(containerId);
                    container.innerHTML = '';
                    items.forEach(item => {
                        const label = document.createElement('label');
                        label.className = 'checkbox-pill';
                        label.innerHTML = `<input type="checkbox" name="${name}" value="${item.id}"> ${escHtml(item.name)}`;
                        label.addEventListener('change', (e) => {
                            if(e.target.checked) label.classList.add('selected');
                            else label.classList.remove('selected');
                        });
                        container.appendChild(label);
                    });
                };

                makeCheckboxes('genreCheckboxes', genres, 'genre_ids');
                makeCheckboxes('platformCheckboxes', platforms, 'platform_ids');
                makeCheckboxes('modeCheckboxes', modes, 'mode_ids');

                makeCheckboxes('storyCheckboxes', stories, 'story_type_ids');
                _formOptionsLoaded = true;

            } catch (e) {
                alert("Game options could not load. Please try again.");
                _formOptionsPromise = null; // Allow retry on next attempt
            }
        })();

        return _formOptionsPromise;
    }

    function syncPrice() {
        if (free.checked) price.value = '';
        price.disabled = free.checked;
        price.required = !free.checked;
        price.placeholder = free.checked ? 'Free to play' : '0.01 or more';
        priceNote.hidden = !preservePricing;
    }

    free.addEventListener('change', () => {
        preservePricing = false;
        syncPrice();
    });

    async function openAddGameModal() {
        if (typeof requireAdmin === 'function' && !requireAdmin('add a game')) return;
        await loadFormOptions();
        if (!_formOptionsLoaded) return;
        gameForm.reset();
        preservePricing = false;
        syncPrice();
        originalCover = '';
        showError('');
        document.getElementById('editGameId').value = '';
        document.getElementById('gameFormTitle').textContent = 'Add New Game';
        document.querySelectorAll('.checkbox-pill').forEach(l => l.classList.remove('selected'));
        imagePreview.innerHTML = 'No image selected';
        addGameModal.classList.remove('hidden');
        title.focus();
    }
    window.openAddGameModal = openAddGameModal;

    // ── FAB click: load options on first open, then show modal ──
    addGameFab.addEventListener('click', openAddGameModal);

    const closeModal = () => addGameModal.classList.add('hidden');
    if (gameModalClose) gameModalClose.addEventListener('click', closeModal);
    if (gameModalCancel) gameModalCancel.addEventListener('click', closeModal);

    const title = document.getElementById('f_name');
    const error = document.getElementById('gameFormError');
    const normalize = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
    function showError(message) {
        error.textContent = message;
        error.hidden = !message;
        if (message) error.scrollIntoView({block: 'nearest'});
    }
    function duplicate() {
        const id = document.getElementById('editGameId').value;
        return (window.__ALL_GAMES__ || []).some(g =>
            String(g.game_id ?? g.id) !== id && normalize(g.game_name || g.name || '') === normalize(title.value));
    }
    title.addEventListener('input', () => showError(duplicate() ? 'A game with this title already exists.' : ''));
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape' && !_isSubmitting && !addGameModal.classList.contains('hidden')) closeModal();
    });

    const coverUrlInput = document.getElementById('f_cover_image_url');
    let originalCover = '';
    function preview(src) {
        imagePreview.textContent = 'No image selected';
        if (!src) return;
        const img = new Image();
        img.alt = 'Cover preview';
        img.onerror = () => { if (img.parentNode) imagePreview.textContent = 'Unable to preview cover'; };
        img.src = src;
        imagePreview.replaceChildren(img);
    }
    coverImageInput.addEventListener('change', () => {
        const file = coverImageInput.files[0];
        if (!file) return preview(originalCover);
        coverUrlInput.value = '';
        const reader = new FileReader();
        reader.onload = () => { if (file === coverImageInput.files[0]) preview(reader.result); };
        reader.readAsDataURL(file);
    });
    coverUrlInput.addEventListener('input', () => {
        coverImageInput.value = '';
        const url = coverUrlInput.value.trim();
        preview(url ? (/^https?:\/\//i.test(url) ? url : '') : originalCover);
    });

    // Handle Form Submit (guarded against double submits)
    gameForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (_isSubmitting) return;

        const gameName = document.getElementById('f_name').value.trim();
        if (!gameName || duplicate()) {
            title.focus();
            return showError(gameName ? 'A game with this title already exists.' : 'Game name is required.');
        }
        const detail = document.getElementById('f_detailed_description').value.trim();
        _isSubmitting = true;
        const submitBtn = gameForm.querySelector('button[type="submit"]');
        const prevBtnText = submitBtn ? submitBtn.textContent : '';
        if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = 'Saving…'; }
        
        const editId = document.getElementById('editGameId').value;
        const formData = new FormData();

        formData.append('game_name', gameName);
        formData.append('description', document.getElementById('f_description').value || '');
        formData.append('release_date', document.getElementById('f_release_date').value || '');
        formData.append('rating', document.getElementById('f_rating').value || '');
        if (!preservePricing) {
            formData.append('is_free_to_play', String(free.checked));
            if (!free.checked) formData.append('price', price.value);
        }
        formData.append('game_engine', document.getElementById('f_engine').value || '');
        formData.append('play_status', document.getElementById('f_play_status').value || 'not_started');
        formData.append('is_bookmarked', document.getElementById('f_is_bookmarked').checked ? 'true' : 'false');
        formData.append('is_favorited', document.getElementById('f_is_favorited').checked ? 'true' : 'false');
        
        const devVal = document.getElementById('developerSelect').value;
        if (devVal) formData.append('developer_id', devVal);
        const pubVal = document.getElementById('publisherSelect').value;
        if (pubVal) formData.append('publisher_id', pubVal);

        const getCheckedValues = (name) => Array.from(document.querySelectorAll(`input[name="${name}"]:checked`))
            .map(cb => parseInt(cb.value))
            .filter(n => !isNaN(n));

        formData.append('genre_ids', JSON.stringify(getCheckedValues('genre_ids')));
        formData.append('platform_ids', JSON.stringify(getCheckedValues('platform_ids')));
        formData.append('mode_ids', JSON.stringify(getCheckedValues('mode_ids')));
        formData.append('story_type_ids', JSON.stringify(getCheckedValues('story_type_ids')));

        formData.append('detailed_description', detail);
        if (editId && !detail) formData.append('clear_detailed_description', 'true');
        const sysReq = {
            operating_system: document.getElementById('f_os')?.value || '',
            minimum_cpu: document.getElementById('f_min_cpu')?.value || '',
            minimum_gpu: document.getElementById('f_min_gpu')?.value || '',
            minimum_ram: document.getElementById('f_min_ram')?.value || '',
            minimum_storage: document.getElementById('f_min_storage')?.value || '',
            recommended_cpu: document.getElementById('f_rec_cpu')?.value || '',
            recommended_gpu: document.getElementById('f_rec_gpu')?.value || '',
            recommended_ram: document.getElementById('f_rec_ram')?.value || '',
            recommended_storage: document.getElementById('f_rec_storage')?.value || ''
        };
        formData.append('sys_req', JSON.stringify(sysReq));

        const urlInput = document.getElementById('f_cover_image_url');
        if (urlInput && urlInput.value.trim()) {
            formData.append('cover_image_url', urlInput.value.trim());
        }

        const fileInput = document.getElementById('coverImageInput');
        if (fileInput && fileInput.files && fileInput.files[0]) {
            formData.append('cover_image', fileInput.files[0]);
        }
        
        try {
            if (editId) {
                // Update
                await apiPut(`/games/${editId}`, formData, true);
                alert("Game updated successfully!");
            } else {
                // Create
                await apiPost('/games', formData, true);
                alert("Game added successfully!");
            }
            closeModal();
            window.location.reload();
        } catch (err) {
            showError(err.message || 'Unable to save this game.');
        } finally {
            _isSubmitting = false;
            if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = prevBtnText || 'Save Game'; }
        }
    });

    // Check if we arrived from edit redirect
    (async function handleEditQueryParam() {
        const urlParams = new URLSearchParams(window.location.search);
        const editId = urlParams.get('edit');
        if (!editId || typeof isAdmin !== 'function' || !isAdmin()) return;
        try {
            const game = await apiGet(`/games/${editId}`);

            document.getElementById('editGameId').value = game.id;
            document.getElementById('gameFormTitle').textContent = 'Edit Game';

            document.getElementById('f_detailed_description').value = game.detailed_description || '';
            document.getElementById('f_name').value = game.name || '';
            document.getElementById('f_release_date').value = game.release_date || '';
            document.getElementById('f_rating').value = game.rating ?? '';
            price.value = game.price ?? '';
            document.getElementById('f_engine').value = game.game_engine || game.engine || '';
            document.getElementById('f_description').value = game.description || '';
            free.checked = Boolean(game.is_free_to_play);
            preservePricing = free.checked && Number(game.price) > 0;
            if (preservePricing) {
                priceNote.textContent = 'Also listed at $' + Number(game.price).toFixed(2) +
                    '. Change Free to Play to resolve this conflict. Other edits preserve both values.';
            }
            syncPrice();

            // System requirements
            const requirements = game.system_requirements || game;
            document.getElementById('f_os').value = requirements.operating_system || '';
            document.getElementById('f_min_cpu').value = requirements.minimum_cpu || '';
            document.getElementById('f_min_gpu').value = requirements.minimum_gpu || '';
            document.getElementById('f_min_ram').value = requirements.minimum_ram || '';
            document.getElementById('f_min_storage').value = requirements.minimum_storage || '';
            document.getElementById('f_rec_cpu').value = requirements.recommended_cpu || '';
            document.getElementById('f_rec_gpu').value = requirements.recommended_gpu || '';
            document.getElementById('f_rec_ram').value = requirements.recommended_ram || '';
            document.getElementById('f_rec_storage').value = requirements.recommended_storage || '';

            // Statuses
            document.getElementById('f_play_status').value = GameCatalog.statusValue(game.play_status);
            document.getElementById('f_is_bookmarked').checked = Boolean(game.is_bookmarked);
            document.getElementById('f_is_favorited').checked = Boolean(game.is_favorited);

            // Await form options (replaces blind 500ms setTimeout)
            await loadFormOptions();
            if (!_formOptionsLoaded) return;

            document.getElementById('developerSelect').value = game.developer_id ?? game.developer?.developer_id ?? game.developer?.id ?? '';
            document.getElementById('publisherSelect').value = game.publisher_id ?? game.publisher?.publisher_id ?? game.publisher?.id ?? '';

            // Select checkboxes (genres, platforms, modes) by ID or display name
            const selectPills = (items, name) => {
                if (!items) return;
                const keys = items.map(i => (typeof i === 'object' && i !== null ? (i.id || i.genre_id || i.platform_id || i.mode_id || i.name) : i).toString().trim().toLowerCase());
                const inputs = document.querySelectorAll(`input[name="${name}"]`);
                inputs.forEach(input => {
                    const labelText = (input.parentElement?.textContent || '').trim().toLowerCase();
                    if (keys.includes(input.value.toLowerCase()) || (labelText && keys.includes(labelText))) {
                        input.checked = true;
                        input.parentElement.classList.add('selected');
                    }
                });
            };
            selectPills(game.genres, 'genre_ids');
            selectPills(game.platforms, 'platform_ids');
            selectPills(game.modes, 'mode_ids');

            selectPills(game.story_types, 'story_type_ids');
            originalCover = game.cover_image ? getImageUrl(game.cover_image) : '';
            preview(originalCover);
            addGameModal.classList.remove('hidden');
            title.focus();

            // Remove param from URL
            window.history.replaceState({}, document.title, window.location.pathname);

        } catch (e) {
            console.error("Failed to load game for editing", e);
        }
    })();
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAdminModule);
} else {
    initAdminModule();
}
