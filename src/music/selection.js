// A typed name is a request to hear a song, not to watch a documentary about it.
// Score search results for "is this a playable song?" while keeping YouTube's own
// ranking as a tie-breaker. A direct link always preserves the user's choice.

const nonMusic = [
  /ประวัติ/,
  /สารคดี/,
  /ข่าว/,
  /สัมภาษณ์/,
  /รีวิว/,
  /วิธี/,
  /สอน/,
  /เล่าเรื่อง/,
  /ตอนที่\s*\d/,
  /\bep\.?\s*\d+/i,
  /podcast/i,
  /documentary/i,
  /\bhistory\b/i,
  /biography/i,
  /interview/i,
  /reaction/i,
  /\breview\b/i,
  /tutorial/i,
  /explained/i,
  /trailer/i,
  /gameplay/i,
  /\bnews\b/i,
];
const musicWords =
  /เพลง|เนื้อเพลง|คาราโอเกะ|official|\bm\/?v\b|music video|\baudio\b|lyrics?|\bost\b|\bsong\b|\bfeat\.?|\bft\.|karaoke/i;
const compilation =
  /รวมเพลง|รวมฮิต|เพลงรวม|non[ -]?stop|full\s?album|compilation|\b\d+\s*(hours?|ชั่วโมง)\b/i;

export function musicScore(track, query = '') {
  const title = String(track.title || '');
  const channel = String(track.artist || '');
  const asked = String(query).toLowerCase();
  const duration = Number(track.duration) || 0;
  let score = 0;

  if (track.live) score -= 5;

  if (!duration) score += 0;
  else if (duration <= 30) score -= 4;
  else if (duration < 60) score -= 1;
  else if (duration <= 600) score += 2;
  else if (duration <= 900) score -= 1;
  else score -= 4;

  // Words the user typed themselves are never held against a result.
  for (const pattern of nonMusic) {
    const match = title.match(pattern);

    if (match && !asked.includes(match[0].toLowerCase())) {
      score -= 4;
      break;
    }
  }

  if (musicWords.test(title)) score += 2;
  if (/ - Topic$|VEVO$/i.test(channel)) score += 2;

  const merged = title.match(compilation);

  if (merged && !asked.includes(merged[0].toLowerCase())) score -= 2;

  return score;
}

// Below this, the best result probably is not a song; search again with "เพลง".
export const MUSIC_CONFIDENT = 2;

export function selectRequestedTrack(tracks, { direct = false, query = '' } = {}) {
  if (direct) {
    return tracks[0] || null;
  }

  let best = null;
  let bestScore = -Infinity;

  tracks.forEach((track, index) => {
    // Small rank bonus keeps YouTube's relevance order among equally song-like results.
    const score = musicScore(track, query) + (tracks.length - index) * 0.3;

    if (score > bestScore) {
      best = track;
      bestScore = score;
    }
  });

  return best;
}

export function bestMusicScore(tracks, query = '') {
  return Math.max(-Infinity, ...tracks.map((track) => musicScore(track, query)));
}
