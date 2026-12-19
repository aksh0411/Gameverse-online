function openProfileOrLogin(e) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof isLoggedIn === 'function' && isLoggedIn()) {
        if (typeof openUserProfileModal === 'function') openUserProfileModal();
    } else if (typeof openLoginModal === 'function') {
        openLoginModal();
    }
}

function triggerCollectionTransition(e) {
    if (e.metaKey || e.ctrlKey || e.shiftKey || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    e.preventDefault();
    if (document.getElementById('pageTransitionOverlay')) return;

    const accent = '#e5e6e9';
    const overlay = document.createElement('div');
    overlay.id = 'pageTransitionOverlay';
    overlay.className = 'transition-overlay';
    overlay.style.background = `radial-gradient(circle at 50% 50%, ${accent}25 0%, rgba(10, 11, 13, 0.92) 60%, rgba(10, 11, 13, 0.98) 100%)`;

    const radialGlow = document.createElement('div');
    radialGlow.className = 'transition-radial-glow';
    radialGlow.style.background = `radial-gradient(circle, ${accent}35 0%, transparent 70%)`;
    overlay.appendChild(radialGlow);

    const panel = document.createElement('div');
    panel.className = 'transition-expanding-panel glass-panel';
    panel.style.background = `linear-gradient(135deg, ${accent}20, rgba(10, 11, 13, 0.96))`;
    panel.style.borderColor = `${accent}40`;
    panel.style.boxShadow = `0 0 60px ${accent}35, 0 25px 60px rgba(0, 0, 0, 0.85)`;

    const textWrap = document.createElement('div');
    textWrap.className = 'transition-title-wrap';
    textWrap.innerHTML = `
        <span style="font-family: var(--font-heading); font-size: 0.85rem; letter-spacing: 6px; color: ${accent}; text-transform: uppercase; margin-bottom: 8px; text-shadow: 0 0 16px ${accent}; font-weight: 600;">ENTERING</span>
        <h1 style="font-family: var(--font-heading); font-size: clamp(2rem, 5.5vw, 4rem); font-weight: 800; color: #ffffff; letter-spacing: -0.02em; margin: 0; text-shadow: 0 0 35px ${accent}80, 0 4px 20px rgba(0,0,0,0.9); line-height: 1.1;">The Collection</h1>
    `;
    panel.appendChild(textWrap);

    const particlesContainer = document.createElement('div');
    particlesContainer.className = 'transition-particles-container';
    panel.appendChild(particlesContainer);

    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    requestAnimationFrame(() => {
        requestAnimationFrame(() => {
            panel.classList.add('expanded');
        });
    });

    setTimeout(() => {
        textWrap.classList.add('visible');
        const numParticles = 12;
        for (let i = 0; i < numParticles; i++) {
            const dot = document.createElement('div');
            dot.className = 'transition-particle-dot';
            dot.style.background = accent;
            dot.style.boxShadow = `0 0 10px ${accent}, 0 0 20px ${accent}`;
            const angle = (i / numParticles) * Math.PI * 2;
            const distance = 160 + (i % 3) * 50;
            const tx = Math.cos(angle) * distance;
            const ty = Math.sin(angle) * distance;
            particlesContainer.appendChild(dot);
            requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                    dot.style.transform = `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(0.3)`;
                    dot.style.opacity = '0';
                });
            });
        }
    }, 230);

    setTimeout(() => {
        overlay.style.opacity = '0';
        window.location.href = 'library.html';
    }, 650);
}

function initHeroPage() {
    window.refreshStats = async function() {};

    if (typeof window.initHeroScene === 'function') {
        requestAnimationFrame(() => window.initHeroScene());
    }

    ['avatarBtn', 'modalNavProfile'].forEach((id) => {
        const btn = document.getElementById(id);
        if (btn) btn.addEventListener('click', openProfileOrLogin);
    });

    const exploreBtn = document.getElementById('exploreCollectionBtn');
    if (exploreBtn) exploreBtn.addEventListener('click', triggerCollectionTransition);
}

document.addEventListener('DOMContentLoaded', initHeroPage);

// Use the bundled artwork index so the landing page works before the API responds.
function initFeaturedGames() {
    const reel = document.getElementById('gameReel');
    if (!reel) return;
    const picks = [
        [2, 'Elden Ring'], [6, 'Cyberpunk 2077'], [20, 'Ghost of Tsushima'],
        [9, 'Hollow Knight'], [4, 'Red Dead Redemption 2'], [10, 'Hades'],
        [64, 'Alan Wake 2'], [98, 'It Takes Two'], [8, 'Black Myth: Wukong'],
        [117, 'Clair Obscur: Expedition 33'], [19, 'God of War Ragnarök'], [95, 'Nine Sols']
    ];
    for (const [id, name] of picks) {
        const link = document.createElement('a');
        link.href = 'library.html?game=' + id;
        const image = new Image();
        const file = Object.values(window.gameCardFiles || {}).find(name => name.startsWith('game_' + id + '.'));
        image.src = file ? 'static/images/cards/' + file : 'static/images/card-placeholder.svg';
        image.alt = name;
        image.width = 616;
        image.height = 353;
        link.append(image);
        reel.append(link);
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    document.querySelectorAll('[data-slide]').forEach(button => {
        button.addEventListener('click', () => {
            const dir = Number(button.dataset.slide);
            const end = reel.scrollWidth - reel.clientWidth;
            const step = reel.children[1].offsetLeft - reel.children[0].offsetLeft;
            let left = reel.scrollLeft + dir * step * Math.max(1, Math.round(reel.clientWidth / step));
            if (dir > 0 && reel.scrollLeft >= end - 2) left = 0;
            if (dir < 0 && reel.scrollLeft < 2) left = end;
            reel.scrollTo({ left, behavior: reduced.matches ? 'instant' : 'smooth' });
        });
    });
    document.getElementById('shuffleGame').addEventListener('click', () => {
        const files = Object.values(window.gameCardFiles || {});
        const file = files[Math.floor(Math.random() * files.length)];
        const id = file?.match(/^game_(\d+)\./)?.[1];
        location.href = id ? 'library.html?game=' + id : 'library.html';
    });
}
document.addEventListener('DOMContentLoaded', initFeaturedGames);
