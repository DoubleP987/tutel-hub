import { searchTracks } from './search.js';
import { randomGenre, randomGenres } from './genres.js';

// Rotate a shuffled bag so one style cannot dominate consecutive searches.
const searches = [
  ['thai-pop', 'เพลงไทยฮิต official music video'],
  ['thai-rock', 'เพลงไทย ร็อค official audio'],
  ['thai-country', 'เพลงลูกทุ่ง ยอดนิยม official mv'],
  ['thai-indie', 'เพลงไทย อินดี้ official music video'],
  ['thai-classics', 'เพลงไทย ยุค90 official audio'],
  ['thai-hiphop', 'เพลงไทย hip hop official music video'],
  ['thai-pop', 'เพลงไทย tpop official mv'],
  ['thai-country', 'เพลงลูกทุ่ง หมอลำ official audio'],
  ['thai-rock', 'เพลงเพื่อชีวิต official audio'],
  ['thai-classics', 'เพลงไทย ยุค2000 official music video'],
  ['international-pop', 'popular pop song official music video'],
  ['international-rock', 'popular rock song official music video'],
  ['international-rnb', 'popular rnb song official audio'],
  ['international-hiphop', 'popular hip hop song official music video'],
];
const sessions = new Map();
const compilations =
  /playlist|long\s?play|full\s?album|compilation|non[ -]?stop|medley|รวมเพลง|รวมฮิต|เพลงรวม|ยาวๆ|ยาว ๆ|ต่อเนื่อง|อัลบั้มเต็ม|\b\d+\s*(hours?|ชั่วโมง)\b/i;

function shuffle(items) {
  const copy = [...items];

  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }

  return copy;
}

function youtubeId(url) {
  const match = String(url || '').match(
    /(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/)|youtu\.be\/)([\w-]{11})/,
  );
  return match?.[1] || null;
}

async function mixTracks(id, session, signal) {
  const mixUrl = `https://www.youtube.com/watch?v=${id}&list=RD${id}`;
  let cached = session.cache.get(mixUrl);

  if (!cached || Date.now() - cached.at > 30 * 60000) {
    const tracks = await searchTracks(mixUrl, { flat: true, signal, playlistEnd: 25 });
    cached = { at: Date.now(), tracks };

    if (session.cache.size >= 20) {
      session.cache.delete(session.cache.keys().next().value);
    }

    session.cache.set(mixUrl, cached);
  }

  return cached.tracks;
}

// YouTube autoplay: play through the Mix ("RD" list) of the last song a person asked
// for, so the style stays put. Once that Mix is used up, follow the song playing now.
async function autoplayTrack(seed, excluded, session, signal) {
  const seedId = youtubeId(seed?.url);

  if (seedId && (seed.requestedBy || !session.anchor)) {
    session.anchor = { id: seedId, title: seed.title };
  }

  const anchors = [session.anchor?.id, seedId].filter(Boolean);

  for (const id of [...new Set(anchors)]) {
    const candidates = (await mixTracks(id, session, signal)).filter(
      (track) =>
        !anchors.includes(youtubeId(track.url)) &&
        !excluded.has(track.url) &&
        !track.live &&
        (!track.duration || (track.duration >= 90 && track.duration <= 600)) &&
        !compilations.test(track.title),
    );
    // Closest matches first; avoid the same artist three times running when possible.
    const varied = candidates.filter(
      (track) => !track.artist || !session.artists.slice(-2).includes(track.artist.toLowerCase()),
    );
    const track = shuffle((varied.length ? varied : candidates).slice(0, 3))[0];

    if (!track) {
      // This Mix is used up: let the current song become the new anchor.
      if (seedId && id === session.anchor?.id) {
        session.anchor = { id: seedId, title: seed.title };
      }

      continue;
    }

    if (track.artist) {
      session.artists.push(track.artist.toLowerCase());
      session.artists = session.artists.slice(-10);
    }

    console.log(`[random] autoplay ${track.title} (${track.duration}s; mix of ${id})`);
    return track;
  }

  return null;
}

export function clearRandomSession(guildId) {
  sessions.delete(guildId);
}

export async function resolveRandomTrack(
  excludedUrls = [],
  source = 'youtube',
  { guildId = 'default', signal, genre = 'all', seed = null } = {},
) {
  let session = sessions.get(guildId);

  if (!session || session.source !== source || session.genre !== genre) {
    session = { source, genre, bag: [], artists: [], styles: [], cache: new Map() };
    sessions.set(guildId, session);
  }

  const excluded = new Set(
    genre === 'all' || genre === 'autoplay' ? excludedUrls : excludedUrls.slice(-30),
  );

  if (genre === 'autoplay' && source !== 'soundcloud') {
    try {
      const track = await autoplayTrack(seed, excluded, session, signal);

      if (track) {
        return track;
      }
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }

      console.warn('[random] autoplay unavailable:', error.message.slice(0, 200));
    }
    // No YouTube song to follow yet: fall back to mixed genres for this pick.
  }
  const genreSearches = randomGenre(genre).searches || [
    ...searches,
    ...randomGenres.filter((item) => item.searches).flatMap((item) => item.searches.slice(0, 2)),
  ];

  for (let attempt = 0; attempt < 4; attempt++) {
    if (signal?.aborted) {
      throw new Error('Music search cancelled');
    }

    if (!session.bag.length) {
      session.bag = shuffle(genreSearches);
    }

    const index = session.bag.findIndex(([style]) => !session.styles.slice(-2).includes(style));
    const [style, query] = session.bag.splice(index < 0 ? 0 : index, 1)[0];
    let cached = session.cache.get(query);

    if (!cached || Date.now() - cached.at > 10 * 60000) {
      try {
        const tracks = await searchTracks(
          source === 'soundcloud'
            ? 'scsearch12:' + query.replace(/\bofficial (?:audio|music video|mv)\b/gi, '').trim()
            : 'ytsearch12:' + query,
          { flat: true, signal },
        );
        cached = { at: Date.now(), tracks };

        if (session.cache.size >= 20) {
          session.cache.delete(session.cache.keys().next().value);
        }

        session.cache.set(query, cached);
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }

        console.warn('[random] search failed:', error.message.slice(0, 200));
        continue;
      }
    }

    const candidates = cached.tracks.filter(
      (track) =>
        ((track.duration >= randomGenre(genre).minDuration && track.duration <= 600) ||
          (source === 'soundcloud' && !track.duration)) &&
        !track.live &&
        !compilations.test(track.title) &&
        !excluded.has(track.url),
    );
    const varied = candidates.filter(
      (track) => !track.artist || !session.artists.slice(-5).includes(track.artist.toLowerCase()),
    );
    // Try another style rather than immediately repeating a recent artist/channel.
    if (!varied.length && (attempt < 3 || !candidates.length)) {
      continue;
    }

    let track = shuffle(varied.length ? varied : candidates)[0];

    if (source === 'soundcloud' && !track.duration) {
      try {
        const [details] = await searchTracks(track.url, { signal });

        if (
          !details ||
          details.duration < randomGenre(genre).minDuration ||
          details.duration > 600 ||
          details.live ||
          compilations.test(details.title)
        ) {
          continue;
        }

        track = details;
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }

        continue;
      }
    }

    if (track.artist) {
      session.artists.push(track.artist.toLowerCase());
    }

    session.styles.push(style);
    session.artists = session.artists.slice(-10);
    session.styles = session.styles.slice(-5);
    console.log(`[random] selected ${track.title} (${track.duration}s; ${style}; ${source})`);
    return track;
  }

  throw new Error('ยังไม่พบเพลงเดี่ยวที่เหมาะสม ระบบจะเปลี่ยนคำค้นแล้วลองต่อ');
}
