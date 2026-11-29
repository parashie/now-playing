/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run `npm run dev` in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run `npm run deploy` to publish your worker
 *
 * Learn more at https://developers.cloudflare.com/workers/
 */

// Sites allowed to call this Worker from the browser.
const ALLOWED_ORIGINS = [
  "https://parashie.github.io", // my GitHub Pages site
  "http://127.0.0.1:5500",      // local testing (VS Code Live Server)
  "http://localhost:5500",
];

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");

    try {
      const token = await getAccessToken(env);

      let song = await getCurrentlyPlaying(token);
      if (!song) song = await getLastPlayed(token);

      if (!song) return json({ error: "no song found" }, 404, origin);
      return json(song, 200, origin);
    } catch (err) {
      console.error(err); // shows up in the wrangler terminal
      return json({ error: "unavailable" }, 502, origin);
    }
  },
};

// Reused between requests while this copy of the Worker stays running.
let cachedToken = null;
let tokenExpiresAt = 0;

// Swap the long-lived refresh token for a short-lived access token,
// or reuse the one we already have if it hasn't expired.
async function getAccessToken(env) {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;

  const res = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: "Basic " + btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`),
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: env.SPOTIFY_REFRESH_TOKEN,
    }),
  });

  if (!res.ok) throw new Error(`Token refresh failed: ${res.status}`);
  const data = await res.json();

  cachedToken = data.access_token;
  tokenExpiresAt = Date.now() + (data.expires_in - 60) * 1000; // renew a minute early
  return cachedToken;
}

async function getCurrentlyPlaying(token) {
  const res = await fetch("https://api.spotify.com/v1/me/player/currently-playing", {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 204) return null;  // no active session: fall back to recently played
  if (!res.ok) throw new Error(`currently-playing failed: ${res.status}`);

  const data = await res.json();
  if (!data.item || data.currently_playing_type !== "track") return null;  // ad or podcast

  // A paused song still comes back here, with is_playing: false. That's the
  // real "last played" song, so use it instead of the recently-played list,
  // which only adds songs after they've been listened to for a while.
  return formatTrack(data.item, data.is_playing);
}

async function getLastPlayed(token) {
  const res = await fetch("https://api.spotify.com/v1/me/player/recently-played?limit=1", {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) throw new Error(`recently-played failed: ${res.status}`);

  const data = await res.json();
  const track = data.items?.[0]?.track;
  if (!track) return null;

  return formatTrack(track, false);
}

// Pick out only the fields the website needs.
function formatTrack(track, isPlaying) {
  const images = track.album?.images ?? [];

  return {
    isPlaying,
    title: track.name,
    artist: track.artists.map((a) => a.name).join(", "),
    albumArt: (images[1] ?? images[0])?.url ?? null,  // 300px if it exists, else whatever there is
    url: track.external_urls.spotify,
  };
}

function json(data, status, origin) {
  const headers = {
    "Content-Type": "application/json",
    // The website polls every few seconds and asks for a fresh answer each time.
    "Cache-Control": "no-store",
    Vary: "Origin",
  };

  if (ALLOWED_ORIGINS.includes(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }

  return new Response(JSON.stringify(data), { status, headers });
}