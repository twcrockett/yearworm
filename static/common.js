/**
 * Yearworm — Game Logic Module
 */

// ── Global audio management ────────────────────────────────────────────────

let _currentAudio = null;

function stopAllAudio() {
    if (_currentAudio) {
        try { _currentAudio.pause(); _currentAudio.currentTime = 0; } catch (_) {}
        _currentAudio = null;
    }
    document.querySelectorAll('audio').forEach(a => {
        try { a.pause(); a.currentTime = 0; } catch (_) {}
    });
}

window.addEventListener('beforeunload', stopAllAudio);

// ── Timeline constants ─────────────────────────────────────────────────────

const TIMELINE_MIN = 1950;
const TIMELINE_MAX = 2024;

function yearToPercent(year) {
    const clamped = Math.max(TIMELINE_MIN, Math.min(TIMELINE_MAX, year));
    return ((clamped - TIMELINE_MIN) / (TIMELINE_MAX - TIMELINE_MIN)) * 100;
}

function distClass(diff) {
    if (diff === 0) return 'exact';
    if (diff <= 2)  return 'close';
    if (diff <= 10) return 'warm';
    if (diff <= 25) return 'cold';
    return 'far';
}

// ── YearwormGame class ─────────────────────────────────────────────────────

class YearwormGame {
    constructor(options = {}) {
        this.options = {
            mode: 'free',
            dailyMode: null,
            freeMode: null,
            hintsEnabled: false,
            unlimitedGuesses: false,
            unlimitedMode: false,
            timerEnabled: false,
            timerSeconds: 30,
            ...options,
        };

        this.state = {
            currentRound:        1,
            score:               100,
            totalYearsDifference: 0,
            totalRounds:         0,
            songResults:         [],
            trackViewUrl:        null,
            submitting:          false,
            roundActive:         false,
            isCompleted:         false,
            timerInterval:       null,
            timerRemaining:      0,
        };

        this.elements = {};
    }

    // ── Lifecycle ──────────────────────────────────────────────────────────

    initialize(elements) {
        this.elements = elements;

        this._renderWormSegments(10);
        this._updateWormBar(100);

        if (this.options.hintsEnabled) {
            this._injectHintButtons();
        }

        this._setupListeners();
    }

    start() {
        if (this.options.mode === 'daily') {
            const completed = this._checkDailyCompletion();
            if (completed) return;
            this._checkDailyProgress();
        }
        this.loadNewSong();
    }

    // ── View switching ─────────────────────────────────────────────────────

    showView(name) {
        const app = document.getElementById('game-app');
        if (app) app.dataset.view = name;
    }

    // ── Song loading ───────────────────────────────────────────────────────

    loadNewSong() {
        stopAllAudio();
        this._stopTimer();
        this._clearGuessForm();

        const wrapper = this.elements.audioWrapper;
        if (wrapper) {
            wrapper.innerHTML = '<div class="no-preview-player">Loading song...</div>';
        }

        this.showView('game');

        fetch('/get-song')
            .then(r => r.json())
            .then(song => {
                if (song.gameOver) {
                    this._showResults(song.finalScore);
                    return;
                }

                this.state.currentRound = song.round;
                this.state.trackViewUrl = song.trackViewUrl || null;

                if (this.elements.freeRoundSpan) {
                    this.elements.freeRoundSpan.textContent = song.round;
                }

                if (this.options.mode === 'daily') {
                    this._updateProgressDots(song.round);
                }

                this.state.roundActive = true;
                this._buildAudioPlayer(song.previewUrl);

                if (this.options.timerEnabled) {
                    this._startTimer();
                }
            })
            .catch(err => {
                console.error('Error loading song:', err);
                if (this.elements.audioWrapper) {
                    this.elements.audioWrapper.innerHTML = '<div class="no-preview-player">Error loading song. Try refreshing.</div>';
                }
            });
    }

    // ── Custom audio player ────────────────────────────────────────────────

    _buildAudioPlayer(previewUrl) {
        const wrapper = this.elements.audioWrapper;
        if (!wrapper) return;

        if (!previewUrl) {
            wrapper.innerHTML = '<div class="no-preview-player">No preview available — give it your best guess!</div>';
            _currentAudio = null;
            return;
        }

        wrapper.innerHTML = `
            <div class="custom-player" id="custom-player">
                <button class="play-pause-btn" id="play-pause-btn" aria-label="Play">▶</button>
                <div class="player-right">
                    <div class="player-label">30-second preview</div>
                    <div class="progress-bar" id="progress-bar">
                        <div class="progress-fill" id="progress-fill"></div>
                    </div>
                    <div class="time-row">
                        <span id="current-time">0:00</span>
                        <span id="total-time">0:30</span>
                    </div>
                </div>
            </div>
            <audio id="hidden-audio" preload="auto" style="display:none">
                <source src="${previewUrl}" type="audio/mpeg">
                <source src="${previewUrl}" type="audio/mp4">
            </audio>
        `;

        const audio    = document.getElementById('hidden-audio');
        const playBtn  = document.getElementById('play-pause-btn');
        const fill     = document.getElementById('progress-fill');
        const bar      = document.getElementById('progress-bar');
        const curTime  = document.getElementById('current-time');
        const totTime  = document.getElementById('total-time');

        _currentAudio = audio;

        const fmt = s => {
            const m = Math.floor(s / 60);
            const sec = Math.floor(s % 60);
            return m + ':' + String(sec).padStart(2, '0');
        };

        audio.addEventListener('timeupdate', () => {
            if (!audio.duration) return;
            const pct = (audio.currentTime / audio.duration) * 100;
            fill.style.width = pct + '%';
            curTime.textContent = fmt(audio.currentTime);
        });

        audio.addEventListener('loadedmetadata', () => {
            totTime.textContent = fmt(audio.duration);
        });

        audio.addEventListener('ended', () => {
            playBtn.textContent = '▶';
        });

        playBtn.addEventListener('click', () => {
            if (audio.paused) {
                audio.play().catch(() => {});
                playBtn.textContent = '⏸';
            } else {
                audio.pause();
                playBtn.textContent = '▶';
            }
        });

        bar.addEventListener('click', e => {
            if (!audio.duration) return;
            const rect = bar.getBoundingClientRect();
            const pct  = (e.clientX - rect.left) / rect.width;
            audio.currentTime = pct * audio.duration;
        });

        const savedVol = localStorage.getItem('yearworm_volume');
        audio.volume = savedVol !== null ? parseFloat(savedVol) : 0.6;
        audio.addEventListener('volumechange', () => {
            localStorage.setItem('yearworm_volume', audio.volume);
        });

        audio.play()
            .then(() => { playBtn.textContent = '⏸'; })
            .catch(() => {});
    }

    // ── Timer (competitive mode) ───────────────────────────────────────────

    _startTimer() {
        this._stopTimer();
        this.state.timerRemaining = this.options.timerSeconds;

        const { timerFill, timerText } = this.elements;
        if (timerFill) timerFill.style.width = '100%';
        if (timerText) timerText.textContent = this.state.timerRemaining;

        this.state.timerInterval = setInterval(() => {
            this.state.timerRemaining--;
            const pct = (this.state.timerRemaining / this.options.timerSeconds) * 100;
            if (timerFill) timerFill.style.width = pct + '%';
            if (timerText) timerText.textContent = Math.max(0, this.state.timerRemaining);

            if (timerFill) {
                timerFill.classList.toggle('timer-warning', this.state.timerRemaining <= 10);
                timerFill.classList.toggle('timer-danger', this.state.timerRemaining <= 5);
            }

            if (this.state.timerRemaining <= 0) {
                this._onTimerExpired();
            }
        }, 1000);
    }

    _stopTimer() {
        if (this.state.timerInterval) {
            clearInterval(this.state.timerInterval);
            this.state.timerInterval = null;
        }
    }

    _onTimerExpired() {
        this._stopTimer();
        if (!this.state.submitting) {
            this._skipSong();
        }
    }

    // ── Listeners ──────────────────────────────────────────────────────────

    _setupListeners() {
        const { guessBtn, skipBtn, yearInput, nextRoundBtn, copyBtn } = this.elements;

        if (guessBtn)    guessBtn.addEventListener('click', () => this._checkGuess());
        if (skipBtn)     skipBtn.addEventListener('click',  () => this._skipSong());
        if (yearInput)   yearInput.addEventListener('keydown', e => {
            if (e.key === 'Enter') this._checkGuess();
        });
        if (nextRoundBtn) nextRoundBtn.addEventListener('click', () => this._onNextRound());
        if (copyBtn)      copyBtn.addEventListener('click', () => this.copyResults());
    }

    _setupHintListener(type, btn) {
        btn.addEventListener('click', () => this._revealHint(type, btn));
    }

    _injectHintButtons() {
        const { titleItem, artistItem } = this.elements;

        const makeBtn = (id, label) => {
            const btn = document.createElement('button');
            btn.className = 'hint-btn';
            btn.textContent = label;
            btn.id = id;
            return btn;
        };

        if (titleItem) {
            const decadeBtn = makeBtn('decade-hint-btn', '🔍 decade (−10pts)');
            titleItem.appendChild(decadeBtn);
            this._setupHintListener('decade', decadeBtn);

            const titleBtn = makeBtn('title-hint-btn', '🔍 title (−15pts)');
            titleItem.appendChild(titleBtn);
            this._setupHintListener('title', titleBtn);
        }
        if (artistItem) {
            const btn = makeBtn('artist-hint-btn', '🔍 artist (−15pts)');
            artistItem.appendChild(btn);
            this._setupHintListener('artist', btn);
        }
    }

    // ── Guess handling ─────────────────────────────────────────────────────

    _checkGuess() {
        if (this.state.submitting || !this.state.roundActive) return;

        const input  = this.elements.yearInput;
        const msgEl  = this.elements.validationMsg;
        if (!input) return;

        const raw   = input.value.trim();
        const guess = parseInt(raw, 10);
        const currentYear = new Date().getFullYear();

        if (isNaN(guess) || guess < 1900 || guess > currentYear) {
            if (msgEl) {
                msgEl.textContent = 'Enter a year between 1900 and ' + currentYear;
                msgEl.classList.add('visible');
            }
            input.classList.add('shake');
            setTimeout(() => input.classList.remove('shake'), 400);
            return;
        }
        if (msgEl) {
            msgEl.textContent = '';
            msgEl.classList.remove('visible');
        }

        this.state.submitting = true;
        this._stopTimer();
        this._disableGuessForm();

        fetch('/check-guess', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ guess, is_skip: false }),
        })
        .then(r => r.json())
        .then(data => {
            this.state.submitting = false;
            this._handleGuessResponse(data, guess, false);
        })
        .catch(err => {
            console.error('check-guess error:', err);
            this.state.submitting = false;
            this._enableGuessForm();
        });
    }

    _skipSong() {
        if (this.state.submitting || !this.state.roundActive) return;
        this.state.submitting = true;
        this._stopTimer();
        this._disableGuessForm();

        fetch('/check-guess', {
            method:  'POST',
            headers: { 'Content-Type': 'application/json' },
            body:    JSON.stringify({ guess: 0, is_skip: true }),
        })
        .then(r => r.json())
        .then(data => {
            this.state.submitting = false;
            this._handleGuessResponse(data, null, true);
        })
        .catch(err => {
            console.error('skip error:', err);
            this.state.submitting = false;
            this._enableGuessForm();
        });
    }

    _handleGuessResponse(data, guess, isSkip) {
        if (data.error) {
            console.error('Server error:', data.error);
            this._enableGuessForm();
            return;
        }

        this.state.score = data.new_score ?? this.state.score;

        if (data.title && data.artist) {
            const result = {
                title:          data.title,
                artist:         data.artist,
                actualYear:     data.actual_year,
                guessedYear:    isSkip ? null : guess,
                yearDifference: data.year_difference,
                isSkip,
                trackViewUrl:   this.state.trackViewUrl,
            };
            this.state.songResults.push(result);

            if (this.options.mode === 'daily') {
                this._saveDailyProgress();
            }
        }

        if (this.options.unlimitedMode) {
            this.state.totalRounds++;
            if (this.elements.wormScoreNum) this.elements.wormScoreNum.textContent = data.new_score ?? 0;
        } else {
            this._updateWormBar(data.new_score ?? this.state.score);
        }

        if (this.options.mode === 'daily') {
            const dots = this.elements.progressDots;
            const dotIdx = (this.state.currentRound || 1) - 1;
            if (dots && dots[dotIdx]) {
                dots[dotIdx].classList.remove('active');
                dots[dotIdx].classList.add(isSkip ? 'skipped' : 'correct');
            }
        }

        if (data.result === 'try_again') {
            this._enableGuessForm();
            const msgEl = this.elements.validationMsg;
            if (msgEl) {
                msgEl.textContent = data.hint || 'Try again';
                msgEl.classList.add('visible');
            }
            return;
        }

        this._showRoundResult(data, guess, isSkip);
    }

    // ── Round result view ──────────────────────────────────────────────────

    _showRoundResult(data, guess, isSkip) {
        this.state.roundActive = false;
        stopAllAudio();
        this._stopTimer();

        const e = this.elements;
        const diff = isSkip ? null : data.year_difference;

        if (e.resultTitle)  e.resultTitle.textContent  = data.title  || '—';
        if (e.resultArtist) e.resultArtist.textContent = data.artist || '—';
        if (e.resultYear)   e.resultYear.textContent   = data.actual_year || '—';

        this._renderTimeline(guess, data.actual_year, isSkip);

        if (e.resultFeedback) {
            const cls = isSkip ? 'skipped' : distClass(diff);
            e.resultFeedback.className = 'result-feedback-text ' + cls;
            e.resultFeedback.textContent = isSkip
                ? 'Skipped — the song was from ' + data.actual_year
                : _feedbackText(diff, guess, data.actual_year);
        }

        if (e.appleMusicLink) {
            const url = this.state.trackViewUrl;
            e.appleMusicLink.innerHTML = url
                ? '🎵 <a href="' + url + '" target="_blank" rel="noopener">Listen on Apple Music →</a>'
                : '';
        }

        if (e.nextRoundBtn) {
            const isDaily = this.options.mode === 'daily';
            const isLast = isDaily && this.state.currentRound >= 5;
            const isGameOver = !isDaily && data.game_over;
            const showSeeResults = isLast || isGameOver;
            e.nextRoundBtn.textContent = showSeeResults ? 'See Results →' : 'Next →';
            e.nextRoundBtn.className = 'btn-primary next-btn';
        }

        this.showView('round-result');
    }

    _renderTimeline(guess, actualYear, isSkip) {
        const { timelineTrack, timelineDist, markerGuess, markerGuessLbl, markerActual } = this.elements;
        if (!timelineTrack) return;

        const actualPct = yearToPercent(actualYear) + '%';
        if (markerActual) markerActual.style.left = actualPct;

        if (isSkip || guess === null) {
            if (markerGuess) markerGuess.style.display = 'none';
            if (timelineDist) timelineDist.style.display = 'none';
            return;
        }

        if (markerGuess) markerGuess.style.display = '';
        const guessPct  = yearToPercent(guess);
        const guessLeft = guessPct + '%';

        if (markerGuess)    markerGuess.style.left    = guessLeft;
        if (markerGuessLbl) markerGuessLbl.textContent = String(guess);

        if (timelineDist) {
            timelineDist.style.display = '';
            const left  = Math.min(guessPct, yearToPercent(actualYear));
            const right = Math.max(guessPct, yearToPercent(actualYear));
            timelineDist.style.left  = left + '%';
            timelineDist.style.width = (right - left) + '%';
            const cls = distClass(Math.abs(guess - actualYear));
            timelineDist.className = 'timeline-distance ' + cls;
            requestAnimationFrame(() => timelineDist.classList.add('visible'));
        }
    }

    _onNextRound() {
        const isDaily = this.options.mode === 'daily';
        const isLast = isDaily && this.state.currentRound >= 5;
        const isGameOver = !isDaily && this.state.score < 0 && !this.options.unlimitedMode;

        if (isLast || isGameOver) {
            this._showResults(this.state.score);
        } else {
            this.loadNewSong();
        }
    }

    // ── Hint reveal ────────────────────────────────────────────────────────

    _revealHint(type, btn) {
        fetch('/get-hint?type=' + type)
            .then(r => r.json())
            .then(data => {
                if (data.error) return;

                if (type === 'decade') {
                    if (this.elements.titleDisplay) {
                        const existing = this.elements.titleDisplay.textContent;
                        if (existing === '?') {
                            this.elements.titleDisplay.textContent = data.decade;
                            this.elements.titleDisplay.className = 'info-value revealed';
                        }
                    }
                }
                if (type === 'title' && data.title && this.elements.titleDisplay) {
                    this.elements.titleDisplay.textContent = data.title;
                    this.elements.titleDisplay.className   = 'info-value revealed';
                }
                if (type === 'artist' && data.artist && this.elements.artistDisplay) {
                    this.elements.artistDisplay.textContent = data.artist;
                    this.elements.artistDisplay.className   = 'info-value revealed';
                }

                if (data.new_score !== undefined) {
                    this.state.score = data.new_score;
                    this._updateWormBar(data.new_score);
                }

                if (btn) btn.disabled = true;
            })
            .catch(err => console.error('hint error:', err));
    }

    // ── Results screen ─────────────────────────────────────────────────────

    _showResults(finalScore) {
        stopAllAudio();
        this._stopTimer();

        const e       = this.elements;
        const score   = typeof finalScore === 'number' ? finalScore : 0;
        const message = generateGameOverMessage(score);

        if (e.resultsScore) e.resultsScore.textContent = score;
        if (e.resultsMessage) e.resultsMessage.textContent = message;

        if (e.resultsWorm) {
            const face = _wormFace(score);
            e.resultsWorm.textContent = face.emoji;
        }

        if (e.alreadyBanner && this.state.isCompleted) {
            e.alreadyBanner.classList.add('visible');
        }

        if (e.roundsList) {
            e.roundsList.innerHTML = this._renderRoundCards();
        }

        if (this.options.mode === 'daily') {
            this._saveDailyCompletion(score);
        }

        this.showView('results');
    }

    _renderRoundCards() {
        if (!this.state.songResults || this.state.songResults.length === 0) {
            return '<p class="no-rounds-msg">No rounds recorded.</p>';
        }

        return this.state.songResults.map((r, i) => {
            const isSkip  = r.isSkip;
            const diff    = isSkip ? null : r.yearDifference;
            const cls     = isSkip ? 'skipped' : distClass(diff);
            const diffTxt = isSkip
                ? 'skip'
                : (diff === 0 ? 'exact!' : (r.guessedYear > r.actualYear ? '+' : '−') + Math.abs(diff) + (Math.abs(diff) === 1 ? 'yr' : 'yrs'));
            const yearsTxt = isSkip
                ? '— → ' + r.actualYear
                : r.guessedYear + ' → ' + r.actualYear;

            let appleLinkHtml = '';
            if (r.trackViewUrl) {
                appleLinkHtml = `<a href="${_esc(r.trackViewUrl)}" target="_blank" rel="noopener" class="round-card-apple">🎵</a>`;
            }

            return `
                <div class="round-card">
                    <div class="round-card-num">${i + 1}</div>
                    <div class="round-card-song">
                        <div class="round-card-title">${_esc(r.title)}</div>
                        <div class="round-card-artist">${_esc(r.artist)}</div>
                    </div>
                    <div class="round-card-right">
                        <div class="round-card-diff ${cls}">${diffTxt}</div>
                        <div class="round-card-years">${yearsTxt}</div>
                        ${appleLinkHtml}
                    </div>
                </div>`;
        }).join('');
    }

    // ── Worm health bar ────────────────────────────────────────────────────

    _renderWormSegments(count) {
        const container = this.elements.wormSegments;
        if (!container) return;
        container.innerHTML = '';
        for (let i = 0; i < count; i++) {
            const seg = document.createElement('div');
            seg.className = 'worm-segment';
            seg.dataset.index = i;
            container.appendChild(seg);
        }
    }

    _updateWormBar(score) {
        if (this.options.mode === 'free' && !this.options.unlimitedMode) {
            if (this.elements.wormScoreNum) this.elements.wormScoreNum.textContent = score;
            return;
        }

        const segments = document.querySelectorAll('.worm-segment');
        const active   = Math.max(0, Math.min(10, Math.ceil(Math.max(0, score) / 10)));

        segments.forEach((seg, i) => {
            seg.classList.toggle('lost', i >= active);
        });

        const face = _wormFace(score);
        const faceEl = this.elements.wormFace;
        if (faceEl) {
            faceEl.textContent = face.emoji;
            faceEl.className   = 'worm-face state-' + face.state;
        }

        if (this.elements.wormScoreNum) this.elements.wormScoreNum.textContent = score;
    }

    // ── Progress dots (daily) ──────────────────────────────────────────────

    _updateProgressDots(currentRound) {
        const dots = this.elements.progressDots;
        if (!dots) return;
        dots.forEach((dot, i) => {
            dot.classList.toggle('active', i < currentRound);
        });
    }

    // ── Form helpers ───────────────────────────────────────────────────────

    _clearGuessForm() {
        const { yearInput, guessBtn, skipBtn, validationMsg, titleDisplay, artistDisplay } = this.elements;
        if (yearInput)     { yearInput.value = ''; yearInput.disabled = false; }
        if (guessBtn)      guessBtn.disabled  = false;
        if (skipBtn)       skipBtn.disabled   = false;
        if (validationMsg) { validationMsg.textContent = ''; validationMsg.classList.remove('visible'); }
        if (titleDisplay)  { titleDisplay.textContent = '?'; titleDisplay.className = 'info-value unknown'; }
        if (artistDisplay) { artistDisplay.textContent = '?'; artistDisplay.className = 'info-value unknown'; }

        const hintBtns = document.querySelectorAll('.hint-btn');
        hintBtns.forEach(b => b.disabled = false);

        const { timelineDist, markerGuess } = this.elements;
        if (timelineDist) { timelineDist.className = 'timeline-distance'; timelineDist.style.display = 'none'; }
        if (markerGuess)  markerGuess.style.display = '';
    }

    _disableGuessForm() {
        const { yearInput, guessBtn, skipBtn } = this.elements;
        if (yearInput) yearInput.disabled = true;
        if (guessBtn)  guessBtn.disabled  = true;
        if (skipBtn)   skipBtn.disabled   = true;
    }

    _enableGuessForm() {
        const { yearInput, guessBtn, skipBtn } = this.elements;
        if (yearInput) yearInput.disabled = false;
        if (guessBtn)  guessBtn.disabled  = false;
        if (skipBtn)   skipBtn.disabled   = false;
    }

    // ── localStorage — daily (mode-aware keys) ─────────────────────────────

    _storageKey(suffix) {
        const modeTag = this.options.dailyMode || 'competitive';
        return `daily_${modeTag}_${suffix}`;
    }

    _saveDailyCompletion(finalScore) {
        try {
            const record = {
                date:        new Date().toISOString().split('T')[0],
                score:       parseInt(finalScore),
                mode:        this.options.dailyMode || 'competitive',
                results:     this.state.songResults,
                completedAt: new Date().toISOString(),
            };
            localStorage.setItem(this._storageKey('completed'), JSON.stringify(record));
            localStorage.removeItem(this._storageKey('progress'));
            // Same songs for both modes — mark the other as completed too
            const otherMode = this.options.dailyMode === 'competitive' ? 'casual' : 'competitive';
            const otherKey = `daily_${otherMode}_completed`;
            if (!localStorage.getItem(otherKey)) {
                localStorage.setItem(otherKey, JSON.stringify(record));
            }
        } catch (e) {
            console.error('Error saving daily completion:', e);
        }
    }

    _saveDailyProgress() {
        if (this.options.mode !== 'daily') return;
        try {
            localStorage.setItem(this._storageKey('progress'), JSON.stringify({
                date:         new Date().toISOString().split('T')[0],
                currentRound: this.state.currentRound,
                score:        this.state.score,
                results:      this.state.songResults,
            }));
        } catch (e) {
            console.error('Error saving daily progress:', e);
        }
    }

    _checkDailyProgress() {
        try {
            const raw = localStorage.getItem(this._storageKey('progress'));
            if (!raw) return;
            const progress = JSON.parse(raw);
            if (progress.date !== new Date().toISOString().split('T')[0]) return;
            if (progress.currentRound > 0 && progress.currentRound < 5) {
                this.state.currentRound  = progress.currentRound;
                this.state.score         = progress.score ?? 100;
                this.state.songResults   = progress.results ?? [];
                this._updateWormBar(this.state.score);
                this._updateProgressDots(this.state.currentRound);
            }
        } catch (e) {
            console.error('Error checking daily progress:', e);
        }
    }

    _checkDailyCompletion() {
        if (this.options.mode !== 'daily') return false;
        try {
            const raw = localStorage.getItem(this._storageKey('completed'));
            if (!raw) return false;
            const record = JSON.parse(raw);
            if (record.date !== new Date().toISOString().split('T')[0]) return false;

            this.state.songResults = record.results ?? [];
            this.state.score       = record.score ?? 0;
            this.state.isCompleted = true;
            this._showResults(record.score);
            return true;
        } catch (e) {
            console.error('Error checking daily completion:', e);
            return false;
        }
    }

    // ── Copy results (daily) ───────────────────────────────────────────────

    copyResults() {
        if (this.options.mode !== 'daily') return;

        const today = new Date().toISOString().split('T')[0].replace(/-/g, '/');
        const modeLabel = this.options.dailyMode === 'casual' ? '☕' : '⚡';
        const diffs = this.state.songResults.map(r => {
            if (r.isSkip) return 'SKIP';
            if (r.yearDifference === 0) return '✓';
            return (r.guessedYear > r.actualYear ? '+' : '-') + r.yearDifference;
        }).join(' | ');

        const score  = this.state.score;
        const text   = `Yearworm ${modeLabel} ${today}\n\n${diffs}\n\nFinal Score: ${score}`;

        navigator.clipboard.writeText(text)
            .then(() => {
                const el = this.elements.copySuccess;
                if (el) {
                    el.textContent = 'Copied!';
                    setTimeout(() => { el.textContent = ''; }, 2000);
                }
            })
            .catch(() => {
                alert('Could not copy — try manually selecting the text.');
            });
    }
}

// ── Module-level helpers ───────────────────────────────────────────────────

function _wormFace(score) {
    if (score >= 70) return { emoji: '😊', state: 'happy' };
    if (score >= 40) return { emoji: '😐', state: 'neutral' };
    if (score >= 20) return { emoji: '😟', state: 'worried' };
    if (score >   0) return { emoji: '😱', state: 'panicked' };
    return { emoji: '💀', state: 'dead' };
}

function _feedbackText(diff) {
    if (diff === 0) return 'Exact year! Perfect!';
    const unit = diff === 1 ? 'year' : 'years';
    if (diff <= 2)  return 'Only ' + diff + ' ' + unit + ' off — almost there!';
    if (diff <= 5)  return diff + ' ' + unit + ' off — pretty close!';
    if (diff <= 10) return diff + ' ' + unit + ' off — getting warm.';
    if (diff <= 20) return diff + ' ' + unit + ' off — not quite.';
    return diff + ' ' + unit + ' off — not even the same era!';
}

function _esc(str) {
    if (!str) return '';
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function generateGameOverMessage(score) {
    const expert = [
        "You're a bona fide music historian!",
        "You've got the ear of a decade-hopper!",
        "The worm is impressed.",
    ];
    const good = [
        "Solid ear — you know your stuff!",
        "Not bad at all. The worm nods approvingly.",
        "A few decades off here and there, but strong!",
    ];
    const avg = [
        "Every miss is a song worth discovering.",
        "The worm believes in you. Try again?",
        "A mixed bag — but that's how you learn!",
    ];
    const low = [
        "The worm has seen better days… and so have you.",
        "Music spans a lot of years. Keep exploring!",
        "Rough round — but there's always tomorrow.",
    ];
    const pool = score >= 90 ? expert : score >= 70 ? good : score >= 50 ? avg : low;
    return pool[Math.floor(Math.random() * pool.length)];
}

// ── Screen-reader-only utility ─────────────────────────────────────────────

// .sr-only class is defined in CSS

// CommonJS export (for any test runner)
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { YearwormGame, generateGameOverMessage };
}
