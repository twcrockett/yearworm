# app.py

import hashlib
import logging
import os
import json
import random
import time
import requests
from datetime import datetime, timezone
from functools import wraps
from flask import Flask, render_template, request, jsonify, session

# Load .env file in development (no-op if python-dotenv is absent or .env missing)
try:
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:
    pass

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__, static_folder="static", static_url_path="/static")

_secret = os.environ.get("SECRET_KEY")
if not _secret:
    if os.environ.get("FLASK_ENV") == "development" or os.environ.get("FLASK_DEBUG"):
        _secret = "dev-insecure-key-do-not-use-in-production"
        logger.warning("No SECRET_KEY set — using insecure dev key")
    else:
        raise RuntimeError("SECRET_KEY environment variable is required")
app.secret_key = _secret


# ---------------------------------------------------------------------------
# Security headers
# ---------------------------------------------------------------------------


@app.after_request
def add_security_headers(response):
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline' https://unpkg.com; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "font-src 'self' https://fonts.gstatic.com; "
        "media-src 'self' https://*.mzstatic.com https://audio-ssl.itunes.apple.com; "
        "img-src 'self' data:; "
        "connect-src 'self'"
    )
    return response


# ---------------------------------------------------------------------------
# Data loading — singletons loaded once at startup
# ---------------------------------------------------------------------------


def _load_json_file(path):
    """Load a JSON file, trying UTF-8 then Latin-1."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except UnicodeDecodeError:
        with open(path, "r", encoding="latin-1") as f:
            return json.load(f)


_SONGS = None
_CURATED_SONGS = None


def _data_path(filename):
    return os.path.join(app.root_path, filename)


def _init_songs():
    global _SONGS
    path = _data_path("songs.json")
    if os.path.exists(path):
        _SONGS = _load_json_file(path)
    else:
        _SONGS = [
            {"title": "Bohemian Rhapsody", "artist": "Queen", "year": 1975},
            {"title": "Billie Jean", "artist": "Michael Jackson", "year": 1983},
            {"title": "Smells Like Teen Spirit", "artist": "Nirvana", "year": 1991},
            {"title": "Rolling in the Deep", "artist": "Adele", "year": 2011},
            {"title": "Hey Jude", "artist": "The Beatles", "year": 1968},
            {"title": "Sweet Child O' Mine", "artist": "Guns N' Roses", "year": 1987},
            {"title": "Don't Stop Believin'", "artist": "Journey", "year": 1981},
            {"title": "Hotel California", "artist": "Eagles", "year": 1976},
            {"title": "Imagine", "artist": "John Lennon", "year": 1971},
            {"title": "Thriller", "artist": "Michael Jackson", "year": 1982},
        ]
        with open(path, "w", encoding="utf-8") as f:
            json.dump(_SONGS, f, ensure_ascii=False)
    logger.info("Loaded %d songs", len(_SONGS))


def _init_curated_songs():
    global _CURATED_SONGS
    path = _data_path("curated_songs.json")
    if os.path.exists(path):
        _CURATED_SONGS = _load_json_file(path)
    else:
        _CURATED_SONGS = {}
    logger.info("Loaded curated songs for %d date(s)", len(_CURATED_SONGS))


def get_songs():
    if _SONGS is None:
        _init_songs()
    return _SONGS


def get_curated_songs():
    if _CURATED_SONGS is None:
        _init_curated_songs()
    return _CURATED_SONGS


# Load at startup
_init_songs()
_init_curated_songs()


# ---------------------------------------------------------------------------
# iTunes API (with in-memory cache)
# ---------------------------------------------------------------------------

_itunes_cache = {}
_CACHE_TTL = 3600


def _cache_key(title, artist):
    return f"{title.lower().strip()}|{artist.lower().strip()}"


def _get_cached(title, artist):
    key = _cache_key(title, artist)
    entry = _itunes_cache.get(key)
    if entry and (time.time() - entry["ts"]) < _CACHE_TTL:
        return entry["data"]
    return None


def _set_cached(title, artist, data):
    _itunes_cache[_cache_key(title, artist)] = {"data": data, "ts": time.time()}


def get_preview_url(title, artist):
    """
    Fetch song preview and Apple Music link from iTunes API.
    Returns {'previewUrl': str|None, 'trackViewUrl': str|None} or None on failure.
    Uses multiple strategies to find the correct original version.
    """
    cached = _get_cached(title, artist)
    if cached is not None:
        return cached

    primary_artist = artist.split("ft.")[0].split("feat.")[0].strip()
    logger.info("Searching iTunes for: '%s' by '%s'", title, primary_artist)

    # Strategy 1: Direct search with artist and title combined
    combined_term = f"{title} {primary_artist}".replace(" ", "+")
    url = f"https://itunes.apple.com/search?term={combined_term}&media=music&limit=25&entity=song"

    try:
        response = requests.get(url, timeout=10)
        if response.status_code != 200:
            logger.warning("iTunes API error: %s", response.status_code)
            return None

        data = response.json()
        results = data.get("results", [])

        if results:
            logger.info("Found %d results in combined search", len(results))

            scored_results = []
            for result in results:
                # Skip non-track results (e.g. music videos, podcasts)
                if result.get("wrapperType") != "track":
                    continue

                score = 0

                if primary_artist.lower() == result["artistName"].lower():
                    score += 100
                elif primary_artist.lower() in result["artistName"].lower():
                    score += 50
                else:
                    continue

                if title.lower() == result["trackName"].lower():
                    score += 100
                elif title.lower() in result["trackName"].lower():
                    score += 50
                else:
                    title_words = set(title.lower().split())
                    track_words = set(result["trackName"].lower().split())
                    common_words = title_words.intersection(track_words)
                    if len(common_words) >= len(title_words) * 0.5:
                        score += 25

                track_lower = result["trackName"].lower()
                if "cover" in track_lower:
                    score -= 50
                if "tribute" in track_lower:
                    score -= 50
                if "karaoke" in track_lower:
                    score -= 100
                if "kidz bop" in track_lower or "kidzbop" in track_lower:
                    score -= 200
                if "live" in track_lower:
                    score -= 30
                if "acoustic" in track_lower:
                    score -= 20
                if "instrumental" in track_lower:
                    score -= 40
                if "remix" in track_lower:
                    score -= 30

                if result.get("isStreamable"):
                    score += 10

                if "trackPopularity" in result:
                    score += min(result["trackPopularity"] / 5, 20)

                if result.get("collectionName"):
                    if title.lower() in result["collectionName"].lower():
                        score += 30
                    else:
                        score += 10

                logger.debug(
                    "  Candidate: %s by %s — Score: %d",
                    result["trackName"],
                    result["artistName"],
                    score,
                )
                scored_results.append((score, result))

            scored_results.sort(reverse=True, key=lambda x: x[0])

            if scored_results and scored_results[0][0] > 0:
                best = scored_results[0][1]
                logger.info(
                    "Best match: %s by %s (score %d)",
                    best["trackName"],
                    best["artistName"],
                    scored_results[0][0],
                )
                result = {
                    "previewUrl": best.get("previewUrl"),
                    "trackViewUrl": best.get("trackViewUrl"),
                }
                _set_cached(title, artist, result)
                return result

        # Strategy 2: exact artist search
        logger.info("Trying artist-specific search...")
        artist_query = primary_artist.replace(" ", "+")
        url2 = (
            f"https://itunes.apple.com/search?term={title.replace(' ', '+')}"
            f"&attribute=songTerm&media=music&entity=song&limit=10&artistTerm={artist_query}"
        )
        response2 = requests.get(url2, timeout=10)
        if response2.status_code == 200:
            results2 = response2.json().get("results", [])
            if results2:
                exact = [r for r in results2 if title.lower() == r["trackName"].lower()]
                hit = exact[0] if exact else results2[0]
                result = {
                    "previewUrl": hit.get("previewUrl"),
                    "trackViewUrl": hit.get("trackViewUrl"),
                }
                _set_cached(title, artist, result)
                return result

        # Strategy 3: look up by album
        logger.info("Trying album lookup...")
        url3 = f"https://itunes.apple.com/search?term={primary_artist.replace(' ', '+')}&entity=album&limit=10&media=music"
        response3 = requests.get(url3, timeout=10)
        if response3.status_code == 200:
            albums = [
                a
                for a in response3.json().get("results", [])
                if a.get("collectionType") == "Album"
                and "live" not in a.get("collectionName", "").lower()
            ]
            for album in albums[:3]:
                url4 = f"https://itunes.apple.com/lookup?id={album['collectionId']}&entity=song"
                response4 = requests.get(url4, timeout=10)
                if response4.status_code == 200:
                    for song in response4.json().get("results", []):
                        if (
                            song.get("wrapperType") == "track"
                            and title.lower() in song["trackName"].lower()
                        ):
                            logger.info(
                                "Found in album '%s': %s",
                                album["collectionName"],
                                song["trackName"],
                            )
                            result = {
                                "previewUrl": song.get("previewUrl"),
                                "trackViewUrl": song.get("trackViewUrl"),
                            }
                            _set_cached(title, artist, result)
                            return result

        logger.warning("All iTunes strategies failed for '%s' by '%s'", title, artist)
        _set_cached(title, artist, None)
        return None

    except Exception:
        logger.exception(
            "Error fetching iTunes preview for '%s' by '%s'", title, artist
        )
        return None


# ---------------------------------------------------------------------------
# Daily song helpers
# ---------------------------------------------------------------------------


def _today_utc():
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def get_daily_seed():
    return _seed_for_date(_today_utc())


def _seed_for_date(date_str):
    return int(hashlib.md5(date_str.encode()).hexdigest(), 16) % 1000000


def _has_preview(song):
    result = get_preview_url(song["title"], song["artist"])
    return result is not None and result.get("previewUrl") is not None


def _validate_daily_songs(songs):
    """Swap out any songs that have no iTunes preview."""
    all_songs = get_songs()
    validated = []
    used_keys = {(s["title"], s["artist"]) for s in songs}
    for song in songs:
        if _has_preview(song):
            validated.append(song)
        else:
            logger.warning("No preview for daily song '%s' — swapping", song["title"])
            replacement = None
            for candidate in random.sample(all_songs, min(50, len(all_songs))):
                key = (candidate["title"], candidate["artist"])
                if key not in used_keys and _has_preview(candidate):
                    replacement = candidate
                    used_keys.add(key)
                    break
            validated.append(replacement if replacement else song)
    return validated


def get_daily_songs_for_date(date_str):
    curated = get_curated_songs()
    if date_str in curated:
        return _validate_daily_songs(curated[date_str])

    all_songs = get_songs()
    if len(all_songs) < 5:
        all_songs = all_songs * (5 // len(all_songs) + 1)

    random.seed(_seed_for_date(date_str))
    selection = random.sample(all_songs, 5)
    random.seed()
    return _validate_daily_songs(selection)


def get_daily_songs():
    return get_daily_songs_for_date(_today_utc())


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.route("/")
def index():
    return render_template("index.html")


@app.route("/daily")
def daily_challenge():
    mode = request.args.get("mode", "competitive")
    if mode not in ("competitive", "casual"):
        mode = "competitive"

    session_mode_key = f"daily_{mode}"
    if session.get("game_mode") == session_mode_key:
        logger.info(
            "Resuming daily %s at round %d with score %d",
            mode,
            session.get("current_round", 0),
            session.get("score", 100),
        )
    else:
        session.clear()
        session["game_mode"] = session_mode_key
        session["daily_mode"] = mode
        session["score"] = 100
        session["current_round"] = 0
        session["hints_enabled"] = mode == "casual"
        session["unlimited_guesses"] = mode == "casual"
        logger.info("Starting new daily challenge (%s)", mode)

    session["daily_songs"] = get_daily_songs()
    return render_template("daily.html", daily_mode=mode)


@app.route("/archive")
def daily_archive():
    return render_template("archive.html")


@app.route("/api/archive-dates")
def api_archive_dates():
    from datetime import timedelta
    curated = get_curated_songs()
    today = _today_utc()
    today_dt = datetime.strptime(today, "%Y-%m-%d")

    dates = {}
    for i in range(1, 31):
        d = (today_dt - timedelta(days=i)).strftime("%Y-%m-%d")
        dates[d] = {"date": d, "curated": d in curated}

    for d in curated:
        if d < today and d not in dates:
            dates[d] = {"date": d, "curated": True}

    return jsonify(sorted(dates.values(), key=lambda x: x["date"], reverse=True))


@app.route("/daily/archive/<date>")
def daily_archive_play(date):
    today = _today_utc()
    if date >= today:
        return render_template("archive.html", error="Can't play today's or future dates from archive")

    mode = request.args.get("mode", "casual")
    if mode not in ("competitive", "casual"):
        mode = "casual"

    session.clear()
    session["game_mode"] = f"archive_{mode}"
    session["daily_mode"] = mode
    session["score"] = 100
    session["current_round"] = 0
    session["hints_enabled"] = mode == "casual"
    session["unlimited_guesses"] = mode == "casual"
    session["daily_songs"] = get_daily_songs_for_date(date)

    return render_template("daily.html", daily_mode=mode, archive_date=date)


@app.route("/free")
def free_play():
    mode = request.args.get("mode", "normal")
    if mode not in ("normal", "unlimited"):
        mode = "normal"

    session.clear()
    session["game_mode"] = "free"
    session["free_mode"] = mode
    session["score"] = 0 if mode == "unlimited" else 100
    session["current_round"] = 0

    hints_enabled = request.args.get("hints", "false").lower() == "true"
    unlimited_guesses = request.args.get("unlimited_guesses", "false").lower() == "true"
    session["hints_enabled"] = hints_enabled
    session["unlimited_guesses"] = mode == "unlimited" or unlimited_guesses
    session["unlimited_mode"] = mode == "unlimited"

    return render_template(
        "free.html",
        free_mode=mode,
        hints_enabled=hints_enabled,
    )


@app.route("/free_options")
def free_options():
    mode = request.args.get("mode", "normal")
    if mode not in ("normal", "unlimited"):
        mode = "normal"
    return render_template("free_options.html", free_mode=mode)


# ---------------------------------------------------------------------------
# API endpoints
# ---------------------------------------------------------------------------


def _require_admin(f):
    @wraps(f)
    def decorated(*args, **kwargs):
        admin_pw = os.environ.get("ADMIN_PASSWORD")
        if not admin_pw:
            return jsonify({"error": "Admin access not configured"}), 403
        auth = request.headers.get("Authorization", "")
        if auth != f"Bearer {admin_pw}":
            return jsonify({"error": "Unauthorized"}), 401
        return f(*args, **kwargs)

    return decorated


@app.route("/api/refresh", methods=["POST"])
@_require_admin
def api_refresh():
    """Reload song data from disk without restarting. Useful after admin edits."""
    _init_songs()
    _init_curated_songs()
    _itunes_cache.clear()
    return jsonify(
        {"songs": len(get_songs()), "curated_dates": len(get_curated_songs())}
    )


_HINT_COSTS = {"decade": 10, "title": 15, "artist": 15}


@app.route("/get-hint", methods=["GET"])
def get_hint():
    """Return a hint for the current song. Deducts points from session score."""
    current_song = session.get("current_song", {})
    if not current_song:
        return jsonify({"error": "No active song"}), 400

    hint_type = request.args.get("type", "")
    cost = _HINT_COSTS.get(hint_type, 0)

    if cost:
        session["score"] = session.get("score", 100) - cost

    if hint_type == "decade":
        decade = (current_song.get("year", 2000) // 10) * 10
        return jsonify(
            {
                "decade": f"{decade}s",
                "cost": cost,
                "new_score": session.get("score", 100),
            }
        )
    if hint_type == "title":
        return jsonify(
            {
                "title": current_song.get("title", ""),
                "cost": cost,
                "new_score": session.get("score", 100),
            }
        )
    if hint_type == "artist":
        return jsonify(
            {
                "artist": current_song.get("artist", ""),
                "cost": cost,
                "new_score": session.get("score", 100),
            }
        )
    return jsonify({"error": "Unknown hint type. Use: decade, title, artist"}), 400


@app.route("/get-song-count", methods=["GET"])
def get_song_count():
    return jsonify({"count": len(get_songs())})


@app.route("/get-song", methods=["GET"])
def get_song():
    try:
        game_mode = session.get("game_mode", "free")
        current_round = session.get("current_round", 0)

        is_daily = game_mode.startswith("daily") or game_mode.startswith("archive")
        logger.info("GET /get-song — mode: %s, round: %d", game_mode, current_round + 1)

        if is_daily:
            daily_songs = session.get("daily_songs", [])
            if not daily_songs:
                logger.warning("No daily songs in session — regenerating")
                all_songs = get_songs()
                if len(all_songs) < 5:
                    all_songs = all_songs * (5 // len(all_songs) + 1)
                daily_songs = random.sample(all_songs, 5)
                session["daily_songs"] = daily_songs

            if current_round >= len(daily_songs) or current_round >= 5:
                logger.info("Game over — final score: %d", session.get("score", 0))
                return jsonify(
                    {"gameOver": True, "finalScore": session.get("score", 0)}
                )

            song = daily_songs[current_round]
        else:
            songs = get_songs()
            if not songs:
                return jsonify({"error": "No songs available"}), 400
            song = None
            for _attempt in range(10):
                candidate = random.choice(songs)
                itunes_check = get_preview_url(candidate["title"], candidate["artist"])
                if itunes_check and itunes_check.get("previewUrl"):
                    song = candidate
                    break
            if not song:
                song = random.choice(songs)

        logger.info("Selected song: %s by %s", song["title"], song["artist"])

        itunes = get_preview_url(song["title"], song["artist"])
        preview_url = itunes["previewUrl"] if itunes else None
        track_view_url = itunes["trackViewUrl"] if itunes else None

        session["current_song"] = {
            "title": song["title"],
            "artist": song["artist"],
            "year": song["year"],
            "trackViewUrl": track_view_url,
        }

        return jsonify(
            {
                "title": None,
                "artist": None,
                "year": song["year"],
                "previewUrl": preview_url,
                "trackViewUrl": track_view_url,
                "round": current_round + 1,
                "totalRounds": 5 if is_daily else "unlimited",
                "score": session.get("score", 100),
            }
        )

    except Exception:
        logger.exception("Error in /get-song")
        songs = get_songs()
        if songs:
            fallback = random.choice(songs)
            fallback_itunes = get_preview_url(fallback["title"], fallback["artist"])
            return jsonify(
                {
                    "title": None,
                    "artist": None,
                    "year": fallback["year"],
                    "previewUrl": fallback_itunes["previewUrl"]
                    if fallback_itunes
                    else None,
                    "trackViewUrl": fallback_itunes["trackViewUrl"]
                    if fallback_itunes
                    else None,
                    "round": 1,
                    "totalRounds": 5
                    if session.get("game_mode", "").startswith("daily") or session.get("game_mode", "").startswith("archive")
                    else "unlimited",
                    "score": 100,
                    "recovered": True,
                }
            )
        return jsonify({"error": "Failed to get song"}), 500


@app.route("/check-guess", methods=["POST"])
def check_guess():
    try:
        data = request.get_json() or {}

        try:
            guess = int(data.get("guess", 0))
        except (ValueError, TypeError):
            guess = 0

        is_skip = data.get("is_skip", False)

        current_song = session.get("current_song", {})
        if not current_song:
            return jsonify(
                {
                    "error": "No active song. Please start a new game.",
                    "restart_needed": True,
                }
            ), 400

        actual_year = current_song.get("year", 0)
        year_difference = abs(guess - actual_year)
        game_mode = session.get("game_mode", "free")
        score = session.get("score", 100)

        logger.info(
            "check_guess — mode: %s, round: %d, score: %d",
            game_mode,
            session.get("current_round", 0),
            score,
        )

        is_daily = game_mode.startswith("daily") or game_mode.startswith("archive")
        points_lost = 100 if is_skip else year_difference

        if is_daily:
            new_score = score - points_lost
            session["score"] = new_score
            current_round = session.get("current_round", 0) + 1
            session["current_round"] = current_round
            game_over = current_round >= 5

            if "guess_history" not in session:
                session["guess_history"] = []
            session["guess_history"].append(
                {
                    "artist": current_song.get("artist", ""),
                    "title": current_song.get("title", ""),
                    "actual_year": actual_year,
                    "guessed_year": guess,
                    "year_difference": year_difference,
                    "is_skip": is_skip,
                }
            )

            return jsonify(
                {
                    "result": "correct" if year_difference == 0 else "incorrect",
                    "year_difference": year_difference,
                    "actual_year": actual_year,
                    "points_lost": points_lost,
                    "new_score": new_score,
                    "game_over": game_over,
                    "round": current_round,
                    "artist": current_song.get("artist", ""),
                    "title": current_song.get("title", ""),
                }
            )
        else:
            is_unlimited = session.get("unlimited_mode", False)

            if is_unlimited:
                if is_skip:
                    delta = -10
                elif year_difference == 0:
                    delta = 20
                elif year_difference <= 3:
                    delta = 10
                elif year_difference <= 10:
                    delta = 5
                elif year_difference <= 20:
                    delta = -5
                else:
                    delta = -15
                new_score = max(0, score + delta)
                points_lost = -delta
            else:
                new_score = score - points_lost

            session["score"] = new_score
            game_over = not is_unlimited and new_score < 0

            if year_difference == 0 or is_skip or game_over or not session.get("unlimited_guesses", False):
                session["current_round"] = session.get("current_round", 0) + 1
                return jsonify(
                    {
                        "result": "correct" if year_difference == 0 else "incorrect",
                        "year_difference": year_difference,
                        "actual_year": actual_year,
                        "points_lost": points_lost,
                        "new_score": new_score,
                        "next_round": True,
                        "game_over": game_over,
                        "artist": current_song.get("artist", ""),
                        "title": current_song.get("title", ""),
                        "total_rounds": session.get("current_round", 0),
                    }
                )
            else:
                hint = "Too " + ("high" if guess > actual_year else "low")
                return jsonify(
                    {
                        "result": "try_again",
                        "year_difference": year_difference,
                        "hint": hint,
                        "next_round": False,
                    }
                )

    except Exception:
        logger.exception("Error in /check-guess")
        return jsonify({"error": "Something went wrong. Please try again."}), 500
